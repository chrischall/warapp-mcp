// The client-build archive: every war.app client build this server has seen, kept apart from the working cache.
//
// Why: war.app's CDN serves only the current build (docs/CLIENT-RELEASES.md), so a build not kept is gone, and the
// working cache (<dataDir>/bundle, bundle.ts) is not durable when hosted: mcp-host saves the data directory as one
// snapshot, and when that is refused (over its size limit) the child goes back to an older one. On 2026-12-31 the
// hosted server then met a client it could not read with no older build to stand in.
//
// Where: hosted, mcp-host's blob store, which is not part of that snapshot; locally, <dataDir>/client-builds. Each
// build is one gzip object named <version>.<sha256 of the unpacked bytes>.js.gz, with an empty-ish `.decoded` marker
// beside it once a live board decoded with it. There is no index file, so two processes cannot overwrite each other's.
// A build is given back only when its bytes hash to the digest in its name.
//
// mcp-utils' BlobStore writes objects that expire (30 days by default) and cannot list, so the permanent write and the
// listing are signed here, in the gateway's own payload shapes (mcp-host docs/BLOB-STORE.md).
//
// Every method may throw: bundle.ts calls them so that a failure never reaches a live call.
import { createHash, createHmac } from 'node:crypto';
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { McpToolError, readEnvVar, type EnvSource } from '@chrischall/mcp-utils';
import { createBlobStore, type BlobStore } from '@chrischall/mcp-utils/export';
import { isHosted } from '../hosted.js';
import { ensurePrivateDir, writePrivateAtomic } from './private-files.js';

const pack = promisify(gzip);
const unpack = promisify(gunzip);

/** The folder of the archive, in the blob store and under the data directory. */
const ARCHIVE_DIR = 'client-builds';
export const ARCHIVE_PREFIX = `${ARCHIVE_DIR}/`;
/** The most builds kept. */
export const MAX_ARCHIVED_BUILDS = 8;
/** How many of the newest builds that decoded a live board are always kept. */
export const KEEP_DECODED_BUILDS = 3;
/** The most the kept builds may take, compressed (a ~17 MB build packs to about a quarter). */
export const MAX_ARCHIVE_BYTES = 48 * 1024 * 1024;
/** The most one build may unpack to (the download's own cap). */
const MAX_BUILD_BYTES = 64 * 1024 * 1024;
/** How long one exchange with the blob store may take. */
const STORE_TIMEOUT_MS = 60_000;

const PACKED = 'application/gzip';
const SAFE_VERSION = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/;
const SAFE_DIGEST = /^[0-9a-f]{64}$/;
const ENTRY = /^([A-Za-z0-9_-][A-Za-z0-9._-]{0,63})\.([0-9a-f]{64})\.(js\.gz|decoded)$/;

export interface BuildId {
  version: string;
  /** SHA-256 of the unpacked build. */
  digest: string;
}

export interface ArchivedBuild extends BuildId {
  /** The compressed size. */
  bytes: number;
  /** A live board has decoded with it. */
  decoded: boolean;
}

/** Where a saved build can be fetched from: a signed link (hosted) or a file on this machine (local). */
export interface BuildDownload {
  url?: string;
  expiresAt?: string;
  path?: string;
}

export interface BundleArchive {
  readonly kind: 'blob' | 'disk';
  /** Every saved build, newest first. */
  list(): Promise<ArchivedBuild[]>;
  /** The build's text when it is saved and its bytes hash to `digest`, else undefined. */
  get(version: string, digest: string): Promise<string | undefined>;
  put(version: string, digest: string, src: string): Promise<void>;
  markDecoded(version: string, digest: string): Promise<void>;
  remove(version: string, digest: string): Promise<void>;
  /** How the user can fetch the compressed build; `ttlMs` bounds a link's life. */
  download(version: string, digest: string, ttlMs: number): Promise<BuildDownload>;
}

/** Newest first: a version is the build time in ticks, so a longer number is newer. */
const newestFirst = (a: BuildId, b: BuildId): number => b.version.length - a.version.length || (a.version < b.version ? 1 : a.version > b.version ? -1 : 0);
const sameBuild = (a: BuildId, b: BuildId) => a.version === b.version && a.digest === b.digest;

/** `<version>.<digest>`, refused when either is not a safe name. */
function stem(version: string, digest: string): string {
  if (!SAFE_VERSION.test(version) || !SAFE_DIGEST.test(digest)) throw new Error('A client build needs a safe version and digest for its name.');
  return `${version}.${digest}`;
}

/** The builds a listing of names holds (a marker without its build is ignored). */
function buildsOf(entries: readonly { name: string; size: number }[]): ArchivedBuild[] {
  const decoded = new Set<string>();
  const builds: ArchivedBuild[] = [];
  for (const { name, size } of entries) {
    const m = ENTRY.exec(name);
    if (!m) continue;
    if (m[3] === 'decoded') decoded.add(`${m[1]}.${m[2]}`);
    else builds.push({ version: m[1]!, digest: m[2]!, bytes: size, decoded: false });
  }
  return builds.map((b) => ({ ...b, decoded: decoded.has(`${b.version}.${b.digest}`) })).sort(newestFirst);
}

/** The text of a packed build when it unpacks within `maxBytes` and hashes to `digest`. */
async function verified(packed: Uint8Array, digest: string, maxBytes: number): Promise<string | undefined> {
  let bytes: Buffer;
  try {
    bytes = await unpack(packed, { maxOutputLength: maxBytes });
  } catch {
    return undefined;
  }
  return createHash('sha256').update(bytes).digest('hex') === digest ? bytes.toString('utf8') : undefined;
}

/** The archive on disk, in `<dataDir>/client-builds` (`0700`, files `0600`). */
export function diskArchive(dataDir: string, { maxBytes = MAX_BUILD_BYTES }: { maxBytes?: number } = {}): BundleArchive {
  const dir = join(dataDir, ARCHIVE_DIR);
  const write = async (name: string, data: Buffer | string) => {
    await ensurePrivateDir(dataDir);
    await ensurePrivateDir(dir);
    await writePrivateAtomic(join(dir, name), data);
  };
  return {
    kind: 'disk',
    async list() {
      const names = await readdir(dir).catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return [] as string[];
        throw e;
      });
      const entries = await Promise.all(
        names.filter((n) => ENTRY.test(n)).map(async (name) => ({ name, size: (await stat(join(dir, name)).catch(() => undefined))?.size })),
      );
      return buildsOf(entries.filter((e): e is { name: string; size: number } => e.size !== undefined));
    },
    async get(version, digest) {
      const file = join(dir, `${stem(version, digest)}.js.gz`);
      const packed = await readFile(file).catch(() => undefined);
      return packed && verified(packed, digest, maxBytes);
    },
    async put(version, digest, src) {
      const name = `${stem(version, digest)}.js.gz`;
      await write(name, await pack(Buffer.from(src, 'utf8')));
    },
    async markDecoded(version, digest) {
      await write(`${stem(version, digest)}.decoded`, '1');
    },
    async remove(version, digest) {
      const s = stem(version, digest);
      await rm(join(dir, `${s}.js.gz`), { force: true });
      await rm(join(dir, `${s}.decoded`), { force: true });
    },
    async download(version, digest) {
      return { path: join(dir, `${stem(version, digest)}.js.gz`) };
    },
  };
}

/** mcp-host's blob store as an archive, or undefined when this server was handed none (a local install). */
export function blobArchiveFromEnv(env: EnvSource = process.env, fetchImpl: typeof fetch = fetch): BundleArchive | undefined {
  const baseUrl = readEnvVar('MCP_BLOB_BASE_URL', { env });
  const signingKey = readEnvVar('MCP_BLOB_SIGNING_KEY', { env });
  if (!baseUrl || !signingKey) return undefined;
  let store: BlobStore;
  try {
    store = createBlobStore({ baseUrl, signingKey });
  } catch {
    return undefined; // The state tools report an address that is not usable; the client loads without an archive.
  }
  const sign = (payload: string) => createHmac('sha256', signingKey).update(payload).digest('base64url');
  const opts = { fetchImpl, timeoutMs: STORE_TIMEOUT_MS };

  /** One signed exchange whose errors never carry the signed URL. */
  const exchange = async (what: string, url: string, init: RequestInit): Promise<Response> => {
    let res: Response;
    try {
      res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(STORE_TIMEOUT_MS) });
    } catch {
      throw new McpToolError(`Blob store ${what} did not complete.`, { kind: 'transport' });
    }
    if (!res.ok) throw new McpToolError(`Blob store ${what} failed (HTTP ${res.status}).`, { kind: 'http', status: res.status });
    return res;
  };

  /** A write the gateway's 30-day retention never removes (its `putp` verb). */
  const putPermanent = async (name: string, body: Uint8Array, contentType: string) => {
    const key = `${ARCHIVE_PREFIX}${name}`;
    const exp = Date.now() + STORE_TIMEOUT_MS * 5;
    const sig = sign(`putp\0${store.prefix}/${key}\0${contentType}\0${exp}`);
    await exchange('upload', `${store.baseUrl}/${key}?retain=permanent&exp=${exp}&sig=${sig}`, {
      method: 'PUT',
      headers: { 'content-type': contentType },
      // A copy of just these bytes: a small Buffer is a view of Node's shared pool.
      body: new Uint8Array(body).buffer,
    });
  };

  return {
    kind: 'blob',
    async list() {
      const exp = Date.now() + STORE_TIMEOUT_MS * 5;
      const query = new URLSearchParams({ prefix: ARCHIVE_PREFIX, limit: '1000', exp: String(exp), sig: sign(`list\0${ARCHIVE_PREFIX}\0${exp}`) });
      const res = await exchange('listing', `${store.baseUrl}/?${query}`, {});
      const body = (await res.json()) as { objects?: unknown };
      const entries = (Array.isArray(body.objects) ? body.objects : []).flatMap((o: { key?: unknown; size?: unknown }) =>
        typeof o?.key === 'string' && o.key.startsWith(ARCHIVE_PREFIX) && typeof o.size === 'number'
          ? [{ name: o.key.slice(ARCHIVE_PREFIX.length), size: o.size }]
          : [],
      );
      return buildsOf(entries);
    },
    async get(version, digest) {
      const key = `${ARCHIVE_PREFIX}${stem(version, digest)}.js.gz`;
      try {
        return await verified((await store.get(key, { ...opts, maxBytes: MAX_BUILD_BYTES })).bytes, digest, MAX_BUILD_BYTES);
      } catch (e) {
        if ((e as { status?: number }).status === 404) return undefined;
        throw e;
      }
    },
    async put(version, digest, src) {
      const name = `${stem(version, digest)}.js.gz`;
      await putPermanent(name, await pack(Buffer.from(src, 'utf8')), PACKED);
    },
    async markDecoded(version, digest) {
      await putPermanent(`${stem(version, digest)}.decoded`, Buffer.from('1'), 'text/plain');
    },
    async remove(version, digest) {
      const s = `${ARCHIVE_PREFIX}${stem(version, digest)}`;
      await store.delete(`${s}.js.gz`, opts);
      await store.delete(`${s}.decoded`, opts);
    },
    async download(version, digest, ttlMs) {
      const link = store.signGetUrl(`${ARCHIVE_PREFIX}${stem(version, digest)}.js.gz`, { ttlMs });
      return { url: link.url, expiresAt: new Date(link.expiresAtMs).toISOString() };
    },
  };
}

/**
 * The builds to delete so the archive fits its limits. `keep` (the current build, the pin) and the newest
 * {@link KEEP_DECODED_BUILDS} that decoded a board always stay; the rest stay newest first while there is room.
 */
export function buildsToDrop(
  all: readonly ArchivedBuild[],
  keep: readonly BuildId[],
  { maxBuilds = MAX_ARCHIVED_BUILDS, maxBytes = MAX_ARCHIVE_BYTES }: { maxBuilds?: number; maxBytes?: number } = {},
): ArchivedBuild[] {
  const sorted = [...all].sort(newestFirst);
  const lastDecoded = sorted.filter((b) => b.decoded).slice(0, KEEP_DECODED_BUILDS);
  const stays = (b: ArchivedBuild) => keep.some((k) => sameBuild(k, b)) || lastDecoded.includes(b);
  const kept = sorted.filter(stays);
  let bytes = kept.reduce((n, b) => n + b.bytes, 0);
  let count = kept.length;
  return sorted.filter((b) => {
    if (stays(b)) return false;
    if (count + 1 > maxBuilds || bytes + b.bytes > maxBytes) return true;
    count++;
    bytes += b.bytes;
    return false;
  });
}

/** Save a build unless it is saved already, then delete what no longer fits (never it, nor `keep`). */
export async function saveBuild(archive: BundleArchive, id: BuildId, src: string, keep: readonly BuildId[] = []): Promise<void> {
  let all = await archive.list();
  if (!all.some((b) => sameBuild(b, id))) {
    await archive.put(id.version, id.digest, src);
    all = await archive.list();
  }
  for (const b of buildsToDrop(all, [id, ...keep])) await archive.remove(b.version, b.digest);
}

/**
 * Where this server keeps the builds it sees: the host's blob store, else the data directory of a local install. A
 * hosted server with no blob store keeps none, since its data directory is the thing that can be lost.
 */
export function archiveFor(env: EnvSource, dataDir: string, fetchImpl?: typeof fetch): BundleArchive | undefined {
  return blobArchiveFromEnv(env, fetchImpl) ?? (isHosted(env) ? undefined : diskArchive(dataDir));
}
