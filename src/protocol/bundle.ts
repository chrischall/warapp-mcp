// The war.app client bundle, fetched at runtime and cached — never vendored.
//
// A war.app page loads the client as `<script src="https://warappcdn.com/js/Release/ujs.js?v=<n>">`.
// The bundle's generated readers are the authority on every wire class layout, and those
// layouts (and the minified names) change between client releases, so this module:
//   1. fetches a war.app page and discovers the current bundle URL and version,
//   2. reuses `<dataDir>/bundle/<version>.<sha256>.js.br` if present and its unpacked bytes still hash to the
//      digest in its name, else downloads and caches it,
//   3. exposes `readClass(typeName | var, reader)` keyed by the stable registered type
//      name (e.g. `warlight.shared.LatestGameInfo`), evaluated by `BundleInterpreter`.
// Fetching is injected so the transport (and tests) decide how pages are retrieved.
//
// The cache is content-addressed, because several processes share one cache directory. A cached
// bundle is ONE brotli file whose name carries the SHA-256 of its unpacked bytes, written to a private temporary
// file and renamed into place in one step. So there is no moment at which another process can see a
// bundle without its digest (and delete it as unverified), and pruning cannot remove half of a pair:
// there is no pair. A file whose bytes do not hash to its name (a truncated write, a disk error, a
// later edit) is deleted and never loaded. A cache from before this layout (`<version>.js`, with or
// without a `<version>.js.sha256` beside it) is never read: it is downloaded again and the old files
// pruned. Pruning follows #140: an unfinished download (`….tmp-<pid>[-<random>]`) is removed only when
// this process wrote it, its writer is gone, or it is stale — never while another live process may
// still rename it into place.
//
// Packed since #1140: the host saves a hosted data directory only up to 256 MiB, and a plain build is 17 MB. Brotli at
// quality 9 made the 6.11 client 3.15 MB (gzip 4.09, zstd at 15 3.20), 0.6 s to pack once, 22 ms to unpack. A plain
// `<version>.<sha256>.js` of the layout before is still read, and packed by the first load that keeps it.

import { createHash } from 'node:crypto';
import { readdir, readFile, rm, stat, unlink, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, brotliDecompress, constants } from 'node:zlib';
import { withTimeout } from '@chrischall/mcp-utils';
import { withPathLock } from '../path-lock.js';
import { saveBuild, type BuildId, type BundleArchive } from './bundle-archive.js';
import { PROTOCOL_VERSION, type Reader } from './codec.js';
import {
  BundleInterpreter,
  InterpError,
  parseBundle,
  registersClasses,
  type DialectCheck,
  type InterpOptions,
  type ReadBudget,
} from './interp.js';
import { ensurePrivateDir, isBeingWritten, writePrivateAtomic } from './private-files.js';

/** A page that loads the game client (the homepage does not). */
const DEFAULT_PAGE_URL = 'https://war.app/MultiPlayer';
/** The only host the bundle is downloaded from (exactly this host: no subdomain, no port). */
const BUNDLE_HOST = 'warappcdn.com';
/** The only path the bundle is downloaded from; its `v` query parameter is the only variable. */
const BUNDLE_PATH = '/js/Release/ujs.js';
/** How long the bundle download may take, headers and body together. */
export const BUNDLE_FETCH_TIMEOUT_MS = 120_000;
/** The most bytes the bundle download may carry (the bundle is about 17 MB). */
export const BUNDLE_MAX_BYTES = 64 * 1024 * 1024;

type BundleErrorKind =
  | 'no-script'
  | 'bad-url'
  | 'bad-version'
  | 'bad-bundle'
  | 'dialect-mismatch'
  | 'dialect-unverified'
  | 'protocol-mismatch';

export class BundleError extends Error {
  constructor(
    readonly kind: BundleErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'BundleError';
  }
}

interface BundleSource {
  url: string;
  /** Cache key: the URL's `v` parameter. */
  version: string;
}

const SCRIPT_RE = /<script\b[^>]*?\bsrc\s*=\s*["']([^"']*\/ujs\.js(?:\?[^"']*)?)["']/i;
const SAFE_VERSION = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Find the client bundle's URL and version in a war.app page. The location is pinned:
 * `https://` + exactly {@link BUNDLE_HOST} + exactly {@link BUNDLE_PATH} + `?v=<version>`,
 * nothing else — the page only gets to choose the version.
 */
export function discoverBundleUrl(html: string, pageUrl: string): BundleSource {
  const m = SCRIPT_RE.exec(html);
  if (!m) throw new BundleError('no-script', `no ujs.js script tag on ${pageUrl}`);
  const src = m[1]!.replace(/&amp;/g, '&');
  const url = new URL(src, pageUrl);
  if (url.protocol !== 'https:') throw new BundleError('bad-url', `bundle URL is not https: ${url.href}`);
  if (url.host !== BUNDLE_HOST || url.username || url.password) {
    throw new BundleError('bad-url', `bundle host not allowed: ${url.host} (only ${BUNDLE_HOST})`);
  }
  if (url.pathname !== BUNDLE_PATH) {
    throw new BundleError('bad-url', `bundle path not allowed: ${url.pathname} (only ${BUNDLE_PATH})`);
  }
  if (url.hash) throw new BundleError('bad-url', 'bundle URL must not carry a fragment');
  const keys = [...url.searchParams.keys()];
  if (keys.some((k) => k !== 'v') || keys.length > 1) {
    throw new BundleError('bad-url', `bundle URL query must be only ?v=<version>: ${url.search}`);
  }
  const version = url.searchParams.get('v');
  if (version === null) throw new BundleError('bad-version', 'bundle URL carries no version (?v=)');
  if (!SAFE_VERSION.test(version) || version === '.' || version === '..') {
    throw new BundleError('bad-version', `bundle version is not a safe file name: ${JSON.stringify(version)}`);
  }
  return { url: `https://${BUNDLE_HOST}${BUNDLE_PATH}?v=${version}`, version };
}

/** What decoded a board: the bundle version, whether a stand-in did, and its reader-helper check. */
export interface DecoderReport {
  /** The client bundle version the board was decoded with. */
  bundleVersion: string;
  /** A cached copy stood in because the current version could not be looked up (#131). */
  fallback: boolean;
  /** The reader helpers checked at load (#148): verified, and the ones that are not, with why. */
  helpers: { verified: string[]; unverified: string[]; reasons?: Record<string, string> };
  /**
   * The pinned known-good client ({@link KNOWN_GOOD_BUNDLE}) decoded the board because war.app's current
   * client was refused: its version, and why it was refused.
   */
  standInFor?: { version: string; reason: string };
  /**
   * While a stand-in decodes: the build decoding (`version`), the current client it stands in for
   * (`refusedVersion`), when that client was first refused here (`since`, ISO-8601: how long war.app has
   * kept answering the old protocol so far) and why it was refused.
   */
  standIn?: StandInWindow;
}

/** The stand-in window: a build decoding in place of a refused current client, since when. */
export interface StandInWindow {
  version: string;
  refusedVersion: string;
  since: string;
  reason: string;
}

/** What {@link WarappBundle.markDecoded} did with the build's record. */
export type RecordOutcome = 'recorded' | 'unchanged' | 'unreadable' | 'failed';

/** A loaded bundle: reads wire classes by stable type name. */
export class WarappBundle {
  private readonly interp: BundleInterpreter;

  /** Loaded from the cache because the current version could not be looked up. */
  fallback = false;

  /** Set when this is the pinned known-good client standing in for a refused current one. */
  standInFor: { version: string; reason: string } | undefined;

  /** Set while this build stands in for a refused current client: the window (see {@link StandInWindow}). */
  standIn: StandInWindow | undefined;

  /** The SHA-256 of this build's bytes (set by {@link loadBundle}); a build without one is never recorded. */
  digest: string | undefined;

  /** Records this build as one that decoded a live board (set by {@link loadBundle}). */
  recorder: (() => Promise<RecordOutcome>) | undefined;

  private recorded: Promise<RecordOutcome> | undefined;

  /**
   * A live board decoded with this build, every byte consumed: record it as a build that works, so a
   * later client this server cannot read is stood in for by it (the owner, 2026-11-17: fall back
   * gracefully). Once per loaded bundle; never throws.
   */
  markDecoded(): Promise<RecordOutcome> {
    if (this.recorded) return this.recorded.then((r) => (r === 'recorded' ? 'unchanged' : r));
    this.recorded = this.recorder ? this.recorder().catch((): RecordOutcome => 'failed') : Promise.resolve('unchanged');
    return this.recorded;
  }

  constructor(
    src: string,
    readonly version: string,
    opts: InterpOptions = {},
  ) {
    this.interp = loadRefusing(version, () => new BundleInterpreter(parseBundle(src), opts));
    // Every request is framed in this server's protocol, and war.app answers in the protocol a request
    // declares, so the replies are in PROTOCOL_VERSION's layout: a client whose readers default to another
    // protocol would read them in its own layout. Such a build (a newer release, or an old stand-in) is
    // refused here, like a client whose helpers cannot be checked (docs/CLIENT-RELEASES.md).
    const protocol = this.interp.bundleProtocol;
    if (opts.version === undefined && protocol !== undefined && protocol !== PROTOCOL_VERSION) {
      throw new BundleError(
        'protocol-mismatch',
        `war.app's client bundle ${version} speaks protocol ${protocol}, and this server speaks ${PROTOCOL_VERSION}; ` +
          'its readers would read the replies in the wrong layout, so it is not used. ' +
          (protocol > PROTOCOL_VERSION ? 'The client changed and this server needs an update.' : 'It is an older client.'),
      );
    }
    this.protocol = protocol;
    // The built-in reader helpers are pinned to one client release while the bundle floats:
    // refuse a bundle whose own helpers read differently, rather than decode it wrongly (#131).
    this.dialectCheck = loadRefusing(version, () => this.interp.verifyDialect());
    if (this.dialectCheck.mismatched.length) {
      throw new BundleError(
        'dialect-mismatch',
        `war.app's client bundle ${version} reads ${this.dialectCheck.mismatched.join(', ')} differently from this ` +
          "server's built-in readers; the client changed and this server needs an update to read it.",
      );
    }
    // Every name this server uses can verify while the classes' own reader is called something else (6.10
    // renamed it): the build would load and then decode no board, and nothing would stand in for it.
    if (this.has(BOARD_TYPE) && !this.interp.hasReader(BOARD_TYPE)) {
      throw new BundleError(
        'dialect-mismatch',
        `war.app's client bundle ${version} has no reader this server can find for the game board; the client changed ` +
          'and this server needs an update to read it.',
      );
    }
    // The count, flag and byte helpers decode every army count, fog flag and unit count: one this
    // check cannot verify could be a swapped same-width read, which no later check catches (#148).
    const unverifiedRequired = this.interp.requiredHelpers.map((n) => `${this.interp.helperClass}.${n}`).filter((k) =>
      this.dialectCheck.unverified.includes(k),
    );
    if (unverifiedRequired.length) {
      throw new BundleError(
        'dialect-unverified',
        `war.app's client bundle ${version} defines ${unverifiedRequired.join(', ')} in a way this server cannot check ` +
          `(${unverifiedRequired.map((k) => this.dialectCheck.reasons?.[k] ?? 'unverified').join('; ')}); those read every ` +
          'army count, so the board is not decoded rather than risk a wrong one. The client changed and this server needs an update.',
      );
    }
  }

  /** The built-in reader helpers checked against this bundle's own definitions at load. */
  readonly dialectCheck: DialectCheck;

  /** The protocol version the bundle's readers default to, when it can be read from the bundle. */
  readonly protocol: number | undefined;

  /** The reader names were derived from this bundle (false: the built-in v6.07 names). */
  get derivedDialect(): boolean {
    return this.interp.derived;
  }

  /** What this bundle's decoding rests on, for the tools to show (#148). */
  report(): DecoderReport {
    const { verified, unverified, reasons } = this.dialectCheck;
    return {
      bundleVersion: this.version,
      fallback: this.fallback,
      helpers: { verified: [...verified], unverified: [...unverified], ...(reasons ? { reasons: { ...reasons } } : {}) },
      ...(this.standInFor ? { standInFor: { ...this.standInFor } } : {}),
      ...(this.standIn ? { standIn: { ...this.standIn } } : {}),
    };
  }

  /** Whether a type name is registered in this bundle. */
  has(typeName: string): boolean {
    return this.interp.bundle.varOf.has(typeName);
  }

  private readonly fieldsCache = new Map<string, string[]>();

  /** The fields `ownerType`'s reader fills from `fieldType`'s reader, in read order (cached). */
  fieldsReadAs(ownerType: string, fieldType: string): string[] {
    const key = `${ownerType}\u0000${fieldType}`;
    let out = this.fieldsCache.get(key);
    if (!out) {
      out = this.interp.fieldsReadAs(ownerType, fieldType);
      this.fieldsCache.set(key, out);
    }
    return [...out];
  }

  /** Read one instance of a class, by registered type name (or minified var); `budget` spans several reads. */
  readClass(typeNameOrVar: string, reader: Reader, budget?: ReadBudget): unknown {
    return this.interp.readClass(typeNameOrVar, reader, budget);
  }
}

interface BundleLoaderOptions {
  /** The server's data directory; the bundle is cached under `<dataDir>/bundle/`. */
  dataDir: string;
  /** GET a URL as text (through whatever transport the server uses). */
  fetchText: (url: string) => Promise<string>;
  /** The war.app page whose script tag names the bundle (default {@link DEFAULT_PAGE_URL}). */
  pageUrl?: string;
  interp?: InterpOptions;
  /** Clock for {@link BundleProvider}'s fallback expiry (tests). */
  now?: () => number;
  /**
   * The client release to decode with when the current one is refused (default {@link KNOWN_GOOD_BUNDLE};
   * `null`: none, the refusal stands).
   */
  knownGood?: KnownGoodBundle | null;
  /** Where every build seen is kept, apart from the cache (src/protocol/bundle-archive.ts); none: only the cache. */
  archive?: BundleArchive | undefined;
  /** How long one read of the archive may hold up a load (default {@link ARCHIVE_TIMEOUT_MS}). */
  archiveTimeoutMs?: number;
  /** Handed each piece of work left running after the load (saving to the archive), which never rejects. */
  background?: (work: Promise<void>) => void;
  /** One line about a build that could not be saved (default stderr). */
  log?: (line: string) => void;
}

/** How long one read of the archive may hold up a load. */
const ARCHIVE_TIMEOUT_MS = 20_000;

/** The class a live board is decoded as: a build that cannot read it is refused at load. */
const BOARD_TYPE = 'warlight.shared.LatestGameInfo';

/** A client release pinned by version and the SHA-256 of its bytes. */
export interface KnownGoodBundle {
  version: string;
  digest: string;
}

/**
 * The pinned known-good client: v6.11.0.1, protocol 246, the release every hand-written encoder and
 * reader of this server is written for (before it v6.10.0.2, protocol 245). It stands in for a current client refused at load when
 * no recorded build does, only with this digest. war.app's CDN ignores `?v=` and serves the current
 * build, so it can be downloaded by version only while Cloudflare still caches that URL
 * (docs/CLIENT-RELEASES.md): the copy kept in the data dir is what a stand-in really rests on.
 */
export const KNOWN_GOOD_BUNDLE: KnownGoodBundle = {
  version: '639337824281277863',
  digest: '8662817aaba689ada2efc282929012f3c1183ecb1f288f772cff0fd3738f9fe9',
};

/** The CDN URL of a client release, by version (the location {@link discoverBundleUrl} pins). */
const bundleUrlOf = (version: string) => `https://${BUNDLE_HOST}${BUNDLE_PATH}?v=${version}`;

/** A cached bundle: `<version>.<sha256 of its unpacked bytes>.js.br`, or `.js` for a plain copy of the layout before. */
const BUNDLE_FILE = /^([A-Za-z0-9._-]{1,64})\.([0-9a-f]{64})\.js(?:\.br)?$/;
/** What the packed copy's name adds to the plain one's. */
const PACKED = '.br';
/** The most a packed copy may unpack to (a client is ~17 MB): a corrupt file cannot exhaust memory. */
const MAX_UNPACKED_BYTES = 64 * 1024 * 1024;
const compress = promisify(brotliCompress);
const decompress = promisify(brotliDecompress);
const packBundle = (bytes: Buffer): Promise<Buffer> =>
  compress(bytes, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 9,
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
      [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
    },
  });
/** A cache file of the earlier layouts, never read, only pruned: `<version>.js` and `<version>.js.sha256`. */
const LEGACY_FILE = /^[A-Za-z0-9._-]{1,64}\.js(?:\.sha256)?$/;
/**
 * A write that never finished: `<version>[.<sha256>].js[.br|.sha256].tmp-<pid>`, optionally followed by
 * `-<random>` (what {@link writePrivateAtomic} writes; the shorter forms are the earlier layouts').
 */
const PARTIAL_FILE = /^[A-Za-z0-9._-]{1,64}(?:\.[0-9a-f]{64})?\.js(?:\.sha256|\.br)?\.tmp-(\d+)(?:-[0-9a-f]+)?$/;

/** The cache file name of `version` with these bytes' digest. */
const bundleName = (version: string, digest: string) => `${version}.${digest}.js${PACKED}`;
/** A partial download older than this is abandoned, whoever wrote it (a pid can be reused). */
const STALE_PARTIAL_MS = 10 * 60_000;

/** Whether process `pid` is running (EPERM: it exists, owned by someone else). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * A partial download may be pruned when this process wrote it and is no longer writing it, its
 * writer is gone, or it is stale; never while a live process — another one, or a concurrent load
 * in this one — may still rename it into place (#140).
 */
async function abandoned(file: string, pid: number): Promise<boolean> {
  if (pid === process.pid) return !isBeingWritten(file);
  if (!alive(pid)) return true;
  try {
    return Date.now() - (await stat(file)).mtimeMs > STALE_PARTIAL_MS;
  } catch {
    return false;
  }
}

/**
 * Delete every cached bundle but `keep` (one per client release), every file of an earlier cache layout and any
 * abandoned unfinished download. A kept bundle whose copy is still plain is packed first, and its plain copy goes only
 * once the packed one is written. Best effort: never throws.
 */
async function pruneBundles(dir: string, keep: readonly string[]): Promise<void> {
  try {
    const names = await readdir(dir);
    for (const name of names) {
      if (keep.includes(name)) continue;
      const kept = `${name}${PACKED}`;
      if (keep.includes(kept) && !names.includes(kept) && !(await packPlain(dir, name))) continue;
      const partial = PARTIAL_FILE.exec(name);
      if (!partial && !BUNDLE_FILE.test(name) && !LEGACY_FILE.test(name)) continue;
      if (partial && !(await abandoned(join(dir, name), Number(partial[1])))) continue;
      await unlink(join(dir, name)).catch(() => undefined);
    }
  } catch {
    // Nothing to prune.
  }
}

/** Write the packed copy of the plain bundle `name`; false when that failed (the plain copy is then the only one). */
async function packPlain(dir: string, name: string): Promise<boolean> {
  const digest = BUNDLE_FILE.exec(name)?.[2];
  if (digest === undefined) return false;
  const file = join(dir, name);
  const src = await readVerified(file, digest);
  // Gone, or rejected and deleted: there is nothing left to pack or keep.
  if (src === null) return true;
  try {
    const { atime, mtime } = await stat(file);
    await writePrivateAtomic(`${file}${PACKED}`, await packBundle(Buffer.from(src, 'utf8')));
    // The copies are ordered by age when war.app's page cannot name the current one.
    await utimes(`${file}${PACKED}`, atime, mtime);
    return true;
  } catch {
    return false;
  }
}

interface CachedBundle {
  version: string;
  digest: string;
  file: string;
}

/** Cached bundles (of `version`, when given), newest (by modification time) first. */
async function cachedNewestFirst(dir: string, version?: string): Promise<CachedBundle[]> {
  const found: (CachedBundle & { mtime: number })[] = [];
  try {
    for (const name of await readdir(dir)) {
      const m = BUNDLE_FILE.exec(name);
      if (!m || (version !== undefined && m[1] !== version)) continue;
      const file = join(dir, name);
      try {
        found.push({ version: m[1]!, digest: m[2]!, file, mtime: (await stat(file)).mtimeMs });
      } catch {
        // Gone since the listing (pruned by another process).
      }
    }
  } catch {
    return [];
  }
  return found.sort((a, b) => b.mtime - a.mtime).map(({ mtime: _, ...c }) => c);
}

/**
 * The newest cached bundle (of `version`, when given) that passes {@link readVerified} (the digest in
 * its name and the content check), or undefined. A copy that fails is deleted by that check, never loaded.
 */
async function newestVerified(dir: string, version?: string): Promise<{ version: string; digest: string; src: string } | undefined> {
  for (const c of await cachedNewestFirst(dir, version)) {
    const src = await readVerified(c.file, c.digest);
    if (src !== null) return { version: c.version, digest: c.digest, src };
  }
  return undefined;
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/**
 * The cached bundle's text when its (unpacked) bytes still hash to `digest` (the one in its name) and it still
 * passes the content check; `null` (gone, or the copy was rejected and deleted).
 *
 * This guards against later corruption of, or tampering with, the cache — a truncated write,
 * a disk error, or anything that rewrites the file after it was downloaded — so one bad copy
 * cannot persist across restarts. It is trust on first download: it does not protect against
 * a malicious first download (the digest is computed from what was received), which only the
 * pinned location and the interpreter's own hardening limit. Deleting a rejected copy can race
 * only with another process renaming a good copy of the same bytes to the same name; the cost is
 * one extra download, never an unverified load.
 */
async function readVerified(file: string, digest: string): Promise<string | null> {
  let stored: Buffer;
  try {
    stored = await readFile(file);
  } catch {
    return null;
  }
  const bytes = file.endsWith(PACKED) ? await decompress(stored, { maxOutputLength: MAX_UNPACKED_BYTES }).catch(() => undefined) : stored;
  if (bytes && sha256(bytes) === digest) {
    const src = bytes.toString('utf8');
    if (registersClasses(src)) return src;
  }
  await rm(file, { force: true });
  return null;
}

/** The cached text of one build, packed or plain, verified; `null` when the cache has no good copy. */
async function readCached(dir: string, { version, digest }: BuildId): Promise<string | null> {
  const packed = join(dir, bundleName(version, digest));
  return (await readVerified(packed, digest)) ?? (await readVerified(packed.slice(0, -PACKED.length), digest));
}

/**
 * Run one step of loading a bundle, refusing the bundle like a client whose readers differ when it
 * names a dialect class or member after a prototype key (`forbidden`), and like one whose helpers
 * cannot be checked when its load runs past its deadline (`budget`): either way it is not used, and a
 * recorded build stands in for it.
 */
function loadRefusing<T>(version: string, step: () => T): T {
  try {
    return step();
  } catch (e) {
    if (e instanceof InterpError && e.kind === 'forbidden') {
      throw new BundleError(
        'dialect-mismatch',
        `war.app's client bundle ${version} names its reader classes in a way this server refuses (${e.message}); it is not used.`,
      );
    }
    if (e instanceof InterpError && e.kind === 'budget') {
      throw new BundleError(
        'dialect-unverified',
        `war.app's client bundle ${version} could not be checked within the load's bounds (${e.message}); it is not used.`,
      );
    }
    throw e;
  }
}

/** Whether `e` is the load-time refusal of a client this server cannot read (#131, #148). */
const isDialectRefusal = (e: unknown): e is BundleError =>
  e instanceof BundleError && (e.kind === 'dialect-mismatch' || e.kind === 'dialect-unverified' || e.kind === 'protocol-mismatch');

/**
 * Write `src` packed into the cache as `name` (`0700` directories, an atomic `0600` file). Best effort: a full or
 * unwritable disk costs the next load a download, never this one its client.
 */
async function cacheBundle(dataDir: string, dir: string, name: string, src: string): Promise<void> {
  try {
    await ensurePrivateDir(dataDir);
    await ensurePrivateDir(dir);
    await writePrivateAtomic(join(dir, name), await packBundle(Buffer.from(src, 'utf8')));
  } catch {
    // Loaded from memory this time.
  }
}

/**
 * The archive as one load reads it: each read bounded, and nothing more asked of it after a failure, so a store that
 * is down holds a live call up once at most. Never throws.
 */
class ArchiveReads {
  private readonly archive: BundleArchive | undefined;
  private readonly timeoutMs: number;
  private failed = false;

  constructor(opts: BundleLoaderOptions) {
    this.archive = opts.archive;
    this.timeoutMs = opts.archiveTimeoutMs ?? ARCHIVE_TIMEOUT_MS;
  }

  private async ask<T>(read: (a: BundleArchive) => Promise<T>): Promise<T | undefined> {
    if (!this.archive || this.failed) return undefined;
    try {
      return await withTimeout(read(this.archive), this.timeoutMs);
    } catch {
      this.failed = true;
      return undefined;
    }
  }

  /** The saved build's text, its digest checked. */
  async get({ version, digest }: BuildId): Promise<string | undefined> {
    const src = await this.ask((a) => a.get(version, digest));
    return src !== undefined && sha256(Buffer.from(src, 'utf8')) === digest && registersClasses(src) ? src : undefined;
  }

  /** The saved builds in the order they may stand in: those that decoded a board first, then newest first. */
  async candidates(): Promise<BuildId[]> {
    const all = (await this.ask((a) => a.list())) ?? [];
    return [...all.filter((b) => b.decoded), ...all.filter((b) => !b.decoded)].map(({ version, digest }) => ({ version, digest }));
  }
}

/** Leave `work` running after the load; a failure is one log line. */
function inBackground(opts: BundleLoaderOptions, what: string, work: () => Promise<void>): void {
  const log = opts.log ?? ((line: string) => void process.stderr.write(`${line}\n`));
  const p = work().catch((e: unknown) => log(`[warapp-mcp] ${what}: ${e instanceof Error ? e.message : String(e)}`));
  opts.background?.(p);
}

/** The pinned build this loader falls back to, or null for none. */
const pinOf = (opts: BundleLoaderOptions): KnownGoodBundle | null => (opts.knownGood === undefined ? KNOWN_GOOD_BUNDLE : opts.knownGood);

/** Save a build the server has just seen, used or refused, without holding up the load. */
function archiveBuild(opts: BundleLoaderOptions, id: BuildId, src: string, kg: KnownGoodBundle | null | undefined): void {
  const { archive } = opts;
  // An error page is not a build; a script that merely fails the content check may be one (2026-12-15).
  if (!archive || /^\s*</.test(src)) return;
  inBackground(opts, `client build ${id.version} was not saved to the archive`, () => saveBuild(archive, id, src, kg ? [kg] : []));
}

/** The record of client builds that decoded a live board, in `<dataDir>/bundle/`. */
export const KNOWN_GOOD_FILE = 'known-good.json';
/** The open stand-in window (the refused client and when it was first refused), in `<dataDir>/bundle/`. */
export const STAND_IN_FILE = 'stand-in.json';
/** How many recorded builds are kept, newest first (each keeps its ~3 MB packed copy on disk). */
export const MAX_KNOWN_GOOD = 3;

/** A client build that decoded a live board here: its version, the SHA-256 of its bytes, and when. */
export interface RecordedBundle {
  version: string;
  digest: string;
  verifiedAt: string;
}

const DIGEST = /^[0-9a-f]{64}$/;
const isRecorded = (v: unknown): v is RecordedBundle => {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.version === 'string' &&
    SAFE_VERSION.test(r.version) &&
    typeof r.digest === 'string' &&
    DIGEST.test(r.digest) &&
    typeof r.verifiedAt === 'string'
  );
};

/**
 * The recorded builds in the bundle directory `dir`, newest first: `[]` when there is no record,
 * `'unreadable'` when the file exists but does not parse (never overwritten). Malformed entries are skipped.
 */
export async function readKnownGood(dir: string): Promise<RecordedBundle[] | 'unreadable'> {
  let text: string;
  try {
    text = await readFile(join(dir, KNOWN_GOOD_FILE), 'utf8');
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? [] : 'unreadable';
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    const builds = (parsed as { builds?: unknown })?.builds;
    if (!Array.isArray(builds)) return 'unreadable';
    return builds.filter(isRecorded);
  } catch {
    return 'unreadable';
  }
}

/**
 * Record `entry` as a build that decoded a live board: newest first, one entry per version and digest, at
 * most {@link MAX_KNOWN_GOOD}; written `0600` through a temporary file and a rename, under the in-process
 * path lock. A record that does not parse is never overwritten (`'unreadable'`).
 */
export async function recordKnownGood(dataDir: string, entry: RecordedBundle): Promise<RecordOutcome> {
  if (!isRecorded(entry)) return 'failed';
  const dir = join(dataDir, 'bundle');
  const file = join(dir, KNOWN_GOOD_FILE);
  return withPathLock(file, async () => {
    const builds = await readKnownGood(dir);
    if (builds === 'unreadable') return 'unreadable';
    const rest = builds.filter((b) => !(b.version === entry.version && b.digest === entry.digest));
    const next = [entry, ...rest].slice(0, MAX_KNOWN_GOOD);
    try {
      await ensurePrivateDir(dataDir);
      await ensurePrivateDir(dir);
      await writePrivateAtomic(file, `${JSON.stringify({ builds: next }, null, 2)}\n`);
      return 'recorded';
    } catch {
      return 'failed';
    }
  });
}

/** The open stand-in window on disk, or undefined (none, or not readable). */
async function readWindow(dir: string): Promise<{ refusedVersion: string; since: string } | undefined> {
  try {
    const w = JSON.parse(await readFile(join(dir, STAND_IN_FILE), 'utf8')) as Record<string, unknown>;
    if (typeof w.refusedVersion === 'string' && typeof w.since === 'string' && !Number.isNaN(Date.parse(w.since))) {
      return { refusedVersion: w.refusedVersion, since: w.since };
    }
  } catch {
    // None yet.
  }
  return undefined;
}

/**
 * When `refusedVersion` was first refused here: the time kept on disk for that version, else `now`
 * (written, so the window survives a restart). Best effort: a write that fails still returns `now`.
 */
async function openWindow(dataDir: string, dir: string, refusedVersion: string, reason: string, now: number): Promise<string> {
  const kept = await readWindow(dir);
  if (kept?.refusedVersion === refusedVersion) return kept.since;
  const since = new Date(now).toISOString();
  try {
    await ensurePrivateDir(dataDir);
    await ensurePrivateDir(dir);
    await writePrivateAtomic(join(dir, STAND_IN_FILE), `${JSON.stringify({ refusedVersion, since, reason }, null, 2)}\n`);
  } catch {
    // The window is still reported for this load.
  }
  return since;
}

/** The current client loads: the window is closed. Best effort. */
async function closeWindow(dir: string): Promise<void> {
  await rm(join(dir, STAND_IN_FILE), { force: true }).catch(() => undefined);
}

/**
 * A build pinned by version and digest, from the cache, the archive or (unless `saved` says it is only there) a
 * download by version, used only when its bytes hash to that digest, loaded; `undefined` when it cannot be had or this server refuses it too. Only a build that loads is written to disk (a refused one would only fill the data directory), and it is
 * saved to the archive unless it came from there (#1140).
 */
async function loadPinned(
  opts: BundleLoaderOptions,
  dir: string,
  kg: KnownGoodBundle,
  reads: ArchiveReads,
  { saved = false }: { saved?: boolean } = {},
): Promise<{ bundle: WarappBundle; name: string } | undefined> {
  const name = bundleName(kg.version, kg.digest);
  const onDisk = await readCached(dir, kg);
  const archived = onDisk === null ? await reads.get(kg) : undefined;
  let src = onDisk ?? archived;
  if (src === undefined) {
    if (saved) return undefined;
    try {
      src = await opts.fetchText(bundleUrlOf(kg.version));
    } catch {
      return undefined;
    }
    if (sha256(Buffer.from(src, 'utf8')) !== kg.digest || !registersClasses(src)) return undefined;
  }
  let bundle: WarappBundle;
  try {
    bundle = new WarappBundle(src, kg.version, opts.interp);
  } catch {
    return undefined;
  }
  bundle.digest = kg.digest;
  if (onDisk === null) await cacheBundle(opts.dataDir, dir, name, src);
  if (archived === undefined) archiveBuild(opts, kg, src, pinOf(opts));
  return { bundle, name };
}

/** Wire `bundle` to record itself once a live board decodes with it. */
function withRecorder(opts: BundleLoaderOptions, bundle: WarappBundle): WarappBundle {
  const now = opts.now ?? Date.now;
  bundle.recorder = async () => {
    const { version, digest } = bundle;
    if (!digest) return 'unchanged';
    const { archive } = opts;
    if (archive) inBackground(opts, `client build ${version} was not marked in the archive`, () => archive.markDecoded(version, digest));
    return recordKnownGood(opts.dataDir, { version, digest, verifiedAt: new Date(now()).toISOString() });
  };
  return bundle;
}

/** The cache names of every recorded build (they stay on disk: a later refusal may need any of them). */
async function recordedNames(dir: string): Promise<string[]> {
  const builds = await readKnownGood(dir);
  return builds === 'unreadable' ? [] : builds.map((b) => bundleName(b.version, b.digest));
}

/**
 * The build that stands in for a refused client `version`, best first: every build that decoded a live board here
 * (newest first), then the pin, then any other copy on disk, then
 * every other build the archive holds (those that decoded a board first);
 * `undefined` when none loads. It opens the stand-in window and prunes the cache down to
 * `keep` (the refused copy, when it is kept), the stand-in in use and every recorded build.
 */
async function standInFor(
  opts: BundleLoaderOptions,
  dir: string,
  version: string,
  refusal: Error,
  now: () => number,
  kg: KnownGoodBundle | null | undefined,
  keep: readonly string[],
  reads: ArchiveReads,
): Promise<WarappBundle | undefined> {
  const recorded = await readKnownGood(dir);
  const candidates: KnownGoodBundle[] = [
    ...(recorded === 'unreadable' ? [] : recorded.map(({ version: v, digest }) => ({ version: v, digest }))),
    ...(kg ? [kg] : []),
  ].filter((c, i, all) => c.version !== version && all.findIndex((o) => o.version === c.version && o.digest === c.digest) === i);
  const use = async (c: KnownGoodBundle, saved: boolean): Promise<WarappBundle | undefined> => {
    const standIn = await loadPinned(opts, dir, c, reads, { saved });
    if (!standIn) return undefined;
    const since = await openWindow(opts.dataDir, dir, version, refusal.message, now());
    standIn.bundle.standInFor = { version, reason: refusal.message };
    standIn.bundle.standIn = { version: c.version, refusedVersion: version, since, reason: refusal.message };
    await pruneBundles(dir, [...keep, standIn.name, ...(kg ? [bundleName(kg.version, kg.digest)] : []), ...(await recordedNames(dir))]);
    return withRecorder(opts, standIn.bundle);
  };
  for (const c of candidates) {
    const b = await use(c, false);
    if (b) return b;
  }
  // A good copy whose record was lost, then the archive's.
  for (const c of [...(await cachedNewestFirst(dir)), ...(await reads.candidates())]) {
    if (c.version === version || candidates.some((o) => o.version === c.version && o.digest === c.digest)) continue;
    const b = await use(c, true);
    if (b) return b;
  }
  return undefined;
}

/** Discover, fetch (or reuse the verified cached copy of) and load the current client bundle. */
export async function loadBundle(opts: BundleLoaderOptions): Promise<WarappBundle> {
  const pageUrl = opts.pageUrl ?? DEFAULT_PAGE_URL;
  const dir = join(opts.dataDir, 'bundle');
  const kg = pinOf(opts);
  const now = opts.now ?? Date.now;
  const reads = new ArchiveReads(opts);
  let source: BundleSource;
  try {
    source = discoverBundleUrl(await opts.fetchText(pageUrl), pageUrl);
  } catch (e) {
    // The page naming the current version could not be read (a frozen tab, a signed-out page):
    // a copy already on disk still decodes, rather than failing every live read (#131).
    // Only a copy that still matches its recorded digest stands in, newest first, skipping one
    // this server refuses to read (a client it was never written for).
    for (const c of await cachedNewestFirst(dir)) {
      const src = await readVerified(c.file, c.digest);
      if (src === null) continue;
      try {
        const b = new WarappBundle(src, c.version, opts.interp);
        b.fallback = true;
        b.digest = c.digest;
        archiveBuild(opts, c, src, kg);
        return withRecorder(opts, b);
      } catch (err) {
        if (!isDialectRefusal(err)) throw err;
      }
    }
    // Nothing usable on disk (an empty data directory): the archive's copies, the same way.
    for (const c of await reads.candidates()) {
      const saved = await loadPinned(opts, dir, c, reads, { saved: true });
      if (!saved) continue;
      saved.bundle.fallback = true;
      return withRecorder(opts, saved.bundle);
    }
    throw e;
  }
  const { url, version } = source;
  const cached = await newestVerified(dir, version);
  let src: string;
  let digest: string;
  if (cached) {
    ({ src, digest } = cached);
  } else {
    try {
      src = await opts.fetchText(url);
    } catch (e) {
      const id = (await reads.candidates()).find((c) => c.version === version);
      const saved = id && (await reads.get(id));
      if (saved === undefined) throw e;
      src = saved;
    }
    if (!registersClasses(src)) {
      archiveBuild(opts, { version, digest: sha256(Buffer.from(src, 'utf8')) }, src, kg);
      const refusal = new BundleError('bad-bundle', `${url} does not look like the war.app client bundle`);
      // A client this server cannot even recognise is refused like one it cannot read (2026-12-15: a new build
      // failed this check and every live tool failed with it): the last build that worked stands in, never cached
      // over, and the current one is looked up again when the stand-in's window ends.
      const standIn = await standInFor(opts, dir, version, refusal, now, kg, [], reads);
      if (standIn) return standIn;
      throw refusal;
    }
    // One file, its digest in its name, made visible by one rename: never a bundle without its digest.
    digest = sha256(Buffer.from(src, 'utf8'));
    await cacheBundle(opts.dataDir, dir, bundleName(version, digest), src);
  }
  const name = bundleName(version, digest);
  // Saved before anything judges it: a build this server refuses is the one the next protocol diff needs.
  archiveBuild(opts, { version, digest }, src, kg);
  const keepKnownGood = kg ? [bundleName(kg.version, kg.digest)] : [];
  const keepRecorded = await recordedNames(dir);
  let bundle: WarappBundle;
  try {
    bundle = new WarappBundle(src, version, opts.interp);
  } catch (e) {
    if (!isDialectRefusal(e)) throw e;
    // The refused copy stays, so the next lookup does not download it again.
    const standIn = await standInFor(opts, dir, version, e, now, kg, [name], reads);
    if (standIn) return standIn;
    throw e;
  }
  bundle.digest = digest;
  await closeWindow(dir);
  await pruneBundles(dir, [name, ...keepKnownGood, ...keepRecorded]);
  return withRecorder(opts, bundle);
}

/**
 * How long a fallback bundle is used, or a refused (dialect-mismatch) bundle is remembered, before
 * the current version is looked up again.
 */
const FALLBACK_RETRY_MS = 5 * 60_000;

/**
 * How long the known-good stand-in is used before the current version is looked up again: re-checking
 * a refused ~16 MB bundle costs seconds of parsing, and a client release changes rarely.
 */
const STAND_IN_RETRY_MS = 60 * 60_000;

/**
 * Loads the bundle once per process; a failed load is retried on the next call, except a bundle
 * refused as a dialect mismatch, which is retried after {@link FALLBACK_RETRY_MS}.
 */
export class BundleProvider {
  private pending: Promise<WarappBundle> | null = null;

  constructor(private readonly opts: BundleLoaderOptions) {}

  private fallbackUntil: number | undefined;

  get(): Promise<WarappBundle> {
    const now = this.opts.now ?? Date.now;
    if (this.pending && this.fallbackUntil !== undefined && now() >= this.fallbackUntil) this.pending = null;
    if (!this.pending) {
      this.fallbackUntil = undefined;
      const p = loadBundle(this.opts);
      this.pending = p;
      p.then(
        (b) => {
          // A cached copy stands in only until the version can be looked up again.
          if (this.pending !== p) return;
          if (b.standInFor) this.fallbackUntil = now() + STAND_IN_RETRY_MS;
          else if (b.fallback) this.fallbackUntil = now() + FALLBACK_RETRY_MS;
        },
        (e) => {
          if (this.pending !== p) return;
          // A bundle this server cannot read stays unreadable: remember the refusal for a while
          // instead of re-reading and re-checking ~16 MB on every live call (#131).
          if (isDialectRefusal(e)) {
            this.fallbackUntil = now() + FALLBACK_RETRY_MS;
          } else this.pending = null;
        },
      );
    }
    return this.pending;
  }
}
