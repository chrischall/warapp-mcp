import { createHash, createHmac } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ARCHIVE_PREFIX,
  blobArchiveFromEnv,
  buildsToDrop,
  diskArchive,
  MAX_ARCHIVED_BUILDS,
  saveBuild,
  type ArchivedBuild,
  type BundleArchive,
} from '../../src/protocol/bundle-archive.js';
import { BundleProvider, loadBundle, recordKnownGood, WarappBundle } from '../../src/protocol/bundle.js';
import { MINI_BUNDLE } from './mini-bundle.js';

const PAGE = 'https://war.app/MultiPlayer';
const cdn = (v: string) => `https://warappcdn.com/js/Release/ujs.js?v=${v}`;
const html = (v: string) => `<script src="${cdn(v)}"></script>`;
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
/** The mini bundle as another build: the same readers, other bytes. */
const build = (n: number) => `${MINI_BUNDLE}\n// build ${n}\n`;
/** A build this server refuses: its readers default to a protocol this server does not speak. */
const NEWER = MINI_BUNDLE.replaceAll(/\bd=(\d{3})\b/g, 'd=999');

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'warapp-archive-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) if (d.startsWith(tmpdir() + sep) && d.includes('warapp-archive-')) rmSync(d, { recursive: true, force: true });
});

const pages = (map: Record<string, string>) => async (url: string) => {
  if (map[url] === undefined) throw new Error(`unexpected fetch ${url}`);
  return map[url]!;
};

/** Run `loadBundle`, then let its background archive work finish. */
async function load(opts: Parameters<typeof loadBundle>[0]): Promise<WarappBundle> {
  const work: Promise<unknown>[] = [];
  try {
    return await loadBundle({ pageUrl: PAGE, knownGood: null, background: (p) => work.push(p), ...opts });
  } finally {
    await Promise.all(work);
  }
}

/** An mcp-host blob gateway in memory: checks every signature as the gateway does, and keeps what is stored. */
function gateway() {
  const KEY = 'k'.repeat(32);
  const objects = new Map<string, { bytes: Buffer; permanent: boolean }>();
  const calls: string[] = [];
  const state = { down: false };
  const env = { MCP_BLOB_BASE_URL: 'https://host.example/b/reg_1', MCP_BLOB_SIGNING_KEY: KEY };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    if (state.down) throw new TypeError('fetch failed');
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const exp = url.searchParams.get('exp')!;
    const signed = (payload: string) => createHmac('sha256', KEY).update(payload).digest('base64url') === url.searchParams.get('sig');
    if (url.pathname === '/b/reg_1/') {
      const prefix = url.searchParams.get('prefix') ?? '';
      if (!signed(`list\0${prefix}\0${exp}`)) return new Response('{}', { status: 404 });
      calls.push('LIST');
      return Response.json({ objects: [...objects].filter(([k]) => k.startsWith(prefix)).map(([key, o]) => ({ key, size: o.bytes.length })), truncated: false });
    }
    const key = url.pathname.slice('/b/reg_1/'.length);
    const full = `reg_1/${key}`;
    calls.push(`${method} ${key}`);
    if (method === 'PUT') {
      const permanent = url.searchParams.get('retain') === 'permanent';
      const type = new Headers(init?.headers).get('content-type')!;
      if (!signed(`${permanent ? 'putp' : 'put'}\0${full}\0${type}\0${exp}`)) return new Response('{}', { status: 404 });
      objects.set(key, { bytes: Buffer.from(init!.body as ArrayBuffer), permanent });
      return new Response('{}', { status: 201 });
    }
    if (method === 'DELETE') {
      if (!signed(`del\0${full}\0${exp}`)) return new Response('{}', { status: 404 });
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    if (!signed(`${full}\n${exp}`)) return new Response('{}', { status: 404 });
    const o = objects.get(key);
    return o ? new Response(new Uint8Array(o.bytes)) : new Response('{}', { status: 404 });
  }) as typeof fetch;
  return { env, fetchImpl, objects, calls, state, archive: () => blobArchiveFromEnv(env, fetchImpl)! };
}

const stores: [string, () => BundleArchive][] = [
  ['the blob store', () => gateway().archive()],
  ['the disk', () => diskArchive(tempDir())],
];

describe.each(stores)('a client-build archive on %s', (_name, make) => {
  it('gives back the exact bytes it saved, and lists what it holds, newest build first', async () => {
    const a = make();
    expect(await a.list()).toEqual([]);
    await a.put('100', sha(build(1)), build(1));
    await a.put('101', sha(build(2)), build(2));
    await a.markDecoded('100', sha(build(1)));
    expect(await a.get('100', sha(build(1)))).toBe(build(1));
    expect(await a.list()).toEqual([
      { version: '101', digest: sha(build(2)), bytes: expect.any(Number), decoded: false },
      { version: '100', digest: sha(build(1)), bytes: expect.any(Number), decoded: true },
    ]);
    await a.remove('100', sha(build(1)));
    expect(await a.get('100', sha(build(1)))).toBeUndefined();
    expect((await a.list()).map((b) => b.version)).toEqual(['101']);
  });

  it('never gives back bytes that do not hash to the digest asked for', async () => {
    const a = make();
    await a.put('100', sha('other'), build(1));
    expect(await a.get('100', sha('other'))).toBeUndefined();
  });

  it('refuses a version or digest that is not a safe name', async () => {
    const a = make();
    await expect(a.put('../x', sha('a'), 'a')).rejects.toThrow(/name/);
    await expect(a.get('100', '../../etc')).rejects.toThrow(/name/);
  });
});

describe('the stores', () => {
  it('blob objects are written to outlive the 30-day retention, compressed, under one prefix', async () => {
    const g = gateway();
    await g.archive().put('100', sha(build(1)), build(1));
    const [[key, o]] = [...g.objects] as [[string, { bytes: Buffer; permanent: boolean }]];
    expect(key.startsWith(ARCHIVE_PREFIX)).toBe(true);
    expect(o.permanent).toBe(true);
    expect(gunzipSync(o.bytes).toString('utf8')).toBe(build(1));
  });

  it('no blob store without both of its variables', () => {
    expect(blobArchiveFromEnv({})).toBeUndefined();
    expect(blobArchiveFromEnv({ MCP_BLOB_BASE_URL: 'https://host.example/b/reg_1' })).toBeUndefined();
  });

  it('a malformed store address is no archive rather than a failure', () => {
    expect(blobArchiveFromEnv({ MCP_BLOB_BASE_URL: 'nonsense', MCP_BLOB_SIGNING_KEY: 'k' })).toBeUndefined();
  });

  it('a failing store names no signed URL', async () => {
    const g = gateway();
    g.state.down = true;
    const e = await g.archive().list().catch((x: Error) => x);
    expect(String(e)).toMatch(/did not complete/);
    expect(String(e)).not.toMatch(/sig=|https?:/);
  });

  it('a download is a signed link on the blob store and a file path on disk', async () => {
    const g = gateway();
    await g.archive().put('100', sha(build(1)), build(1));
    const link = await g.archive().download('100', sha(build(1)), 60_000);
    expect(link.url).toMatch(/^https:\/\/host\.example\/b\/reg_1\/client-builds\//);
    expect(gunzipSync(Buffer.from(await (await g.fetchImpl(link.url!)).arrayBuffer())).toString('utf8')).toBe(build(1));

    const dir = tempDir();
    await diskArchive(dir).put('100', sha(build(1)), build(1));
    const file = await diskArchive(dir).download('100', sha(build(1)), 60_000);
    expect(gunzipSync(readFileSync(file.path!)).toString('utf8')).toBe(build(1));
    if (process.platform !== 'win32') expect(statSync(file.path!).mode & 0o777).toBe(0o600);
  });

  it('a corrupt disk copy is not given back', async () => {
    const dir = tempDir();
    const a = diskArchive(dir);
    await a.put('100', sha(build(1)), build(1));
    writeFileSync((await a.download('100', sha(build(1)), 1)).path!, 'not gzip');
    expect(await a.get('100', sha(build(1)))).toBeUndefined();
  });

  it('a copy that unpacks to more than a client can be is not given back', async () => {
    const dir = tempDir();
    const a = diskArchive(dir, { maxBytes: 100 });
    await a.put('100', sha(build(1)), build(1));
    expect(await a.get('100', sha(build(1)))).toBeUndefined();
  });
});

describe('what the archive keeps', () => {
  const b = (version: string, decoded = false, bytes = 10): ArchivedBuild => ({ version, digest: sha(version), decoded, bytes });
  const dropped = (all: ArchivedBuild[], keep: string[] = [], limits = {}) =>
    buildsToDrop(all, keep.map((v) => ({ version: v, digest: sha(v) })), limits).map((x) => x.version);

  it('drops the oldest builds past the count', () => {
    const all = Array.from({ length: MAX_ARCHIVED_BUILDS + 2 }, (_, i) => b(String(100 + i)));
    expect(dropped(all).sort()).toEqual(['100', '101']);
  });

  it('keeps the current build and the last ones that decoded a board, however old', () => {
    const all = [b('100', true), b('101', true), b('102', true), b('103', true), ...Array.from({ length: 8 }, (_, i) => b(String(200 + i)))];
    const gone = dropped(all, ['200']);
    for (const v of ['200', '101', '102', '103']) expect(gone).not.toContain(v);
    expect(gone).toContain('100');
    expect(all.length - gone.length).toBe(MAX_ARCHIVED_BUILDS);
  });

  it('drops by size too, never the protected ones', () => {
    expect(dropped([b('100', true, 60), b('101', false, 60), b('102', false, 60)], ['102'], { maxBytes: 100 })).toEqual(['101']);
  });

  it('orders builds by their number, not as text', () => {
    expect(dropped([b('99'), b('100')], [], { maxBuilds: 1 })).toEqual(['99']);
  });

  it('saving a build prunes the archive, and a build already there is not sent again', async () => {
    const g = gateway();
    const a = g.archive();
    for (let i = 0; i < MAX_ARCHIVED_BUILDS + 1; i++) await saveBuild(a, { version: String(100 + i), digest: sha(build(i)) }, build(i));
    expect(await a.list()).toHaveLength(MAX_ARCHIVED_BUILDS);
    const puts = g.calls.filter((c) => c.startsWith('PUT')).length;
    await saveBuild(a, { version: String(100 + MAX_ARCHIVED_BUILDS), digest: sha(build(MAX_ARCHIVED_BUILDS)) }, build(MAX_ARCHIVED_BUILDS));
    expect(g.calls.filter((c) => c.startsWith('PUT'))).toHaveLength(puts);
  });
});

describe('loading with an archive', () => {
  it('the test build is one this server refuses', () => {
    expect(NEWER).not.toBe(MINI_BUNDLE);
    expect(() => new WarappBundle(NEWER, '200')).toThrow(/protocol 999/);
  });

  it('empty disk, new client refused: the saved build is restored, checked and stands in', async () => {
    const g = gateway();
    // Before: this server decoded a live board with build 100, and the archive has it.
    const before = await load({ dataDir: tempDir(), fetchText: pages({ [PAGE]: html('100'), [cdn('100')]: build(1) }), archive: g.archive() });
    await before.markDecoded();
    // The disk is lost, war.app ships a client this server cannot read, and the CDN serves only that one.
    const dataDir = tempDir();
    const fetchText = pages({ [PAGE]: html('200'), [cdn('200')]: NEWER, [cdn('100')]: NEWER });
    const b = await load({ dataDir, fetchText, archive: g.archive() });
    expect(b.version).toBe('100');
    expect(b.report().standIn).toMatchObject({ version: '100', refusedVersion: '200' });
    // It is back on disk, and the refused build is saved too, for the next protocol diff.
    expect(readdirSync(join(dataDir, 'bundle'))).toContain(`100.${sha(build(1))}.js.br`);
    expect(await g.archive().get('200', sha(NEWER))).toBe(NEWER);
  });

  it('without the archive the same refusal stands (what happened on 2026-12-31)', async () => {
    const fetchText = pages({ [PAGE]: html('200'), [cdn('200')]: NEWER, [cdn('100')]: NEWER });
    await expect(load({ dataDir: tempDir(), fetchText })).rejects.toThrow(/protocol 999/);
  });

  it('a build that loaded but decoded no board yet stands in when nothing better is saved', async () => {
    const g = gateway();
    await g.archive().put('100', sha(build(1)), build(1));
    const b = await load({ dataDir: tempDir(), fetchText: pages({ [PAGE]: html('200'), [cdn('200')]: NEWER }), archive: g.archive() });
    expect(b.version).toBe('100');
  });

  it('a build that decoded a board stands in before a newer one that did not', async () => {
    const g = gateway();
    await g.archive().put('100', sha(build(1)), build(1));
    await g.archive().markDecoded('100', sha(build(1)));
    await g.archive().put('150', sha(build(2)), build(2));
    const b = await load({ dataDir: tempDir(), fetchText: pages({ [PAGE]: html('200'), [cdn('200')]: NEWER }), archive: g.archive() });
    expect(b.version).toBe('100');
  });

  it('a recorded build whose disk copy is gone comes from the archive', async () => {
    const g = gateway();
    const dataDir = tempDir();
    await recordKnownGood(dataDir, { version: '100', digest: sha(build(1)), verifiedAt: '2026-12-18T00:00:00.000Z' });
    await g.archive().put('100', sha(build(1)), build(1));
    const b = await load({ dataDir, fetchText: pages({ [PAGE]: html('200'), [cdn('200')]: NEWER }), archive: g.archive() });
    expect(b.version).toBe('100');
  });

  it('a saved copy whose bytes were changed is never loaded', async () => {
    const g = gateway();
    await g.archive().put('100', sha(build(1)), build(1));
    const key = [...g.objects.keys()][0]!;
    g.objects.set(key, { bytes: gzipSync(build(2)), permanent: true });
    await expect(load({ dataDir: tempDir(), fetchText: pages({ [PAGE]: html('200'), [cdn('200')]: NEWER }), archive: g.archive() })).rejects.toThrow(/protocol 999/);
  });

  it('empty disk and no page to name the version: the newest saved build that loads is used', async () => {
    const g = gateway();
    await g.archive().put('100', sha(build(1)), build(1));
    await g.archive().put('200', sha(NEWER), NEWER);
    const b = await load({ dataDir: tempDir(), fetchText: pages({}), archive: g.archive() });
    expect(b.version).toBe('100');
    expect(b.fallback).toBe(true);
  });

  it('empty disk and the CDN down: the current build comes from the archive', async () => {
    const g = gateway();
    await g.archive().put('100', sha(build(1)), build(1));
    const b = await load({ dataDir: tempDir(), fetchText: pages({ [PAGE]: html('100') }), archive: g.archive() });
    expect(b.version).toBe('100');
    expect(b.fallback).toBe(false);
  });

  it('a new build that fails the content check is saved too, but an error page is not', async () => {
    const g = gateway();
    await load({ dataDir: tempDir(), fetchText: pages({ [PAGE]: html('300'), [cdn('300')]: 'var odd=1;' }), archive: g.archive() }).catch(() => undefined);
    await load({ dataDir: tempDir(), fetchText: pages({ [PAGE]: html('301'), [cdn('301')]: ' <html>error</html>' }), archive: g.archive() }).catch(() => undefined);
    expect((await g.archive().list()).map((x) => x.version)).toEqual(['300']);
  });

  it('a build already on disk is saved when the archive lacks it', async () => {
    const g = gateway();
    const dataDir = tempDir();
    const fetchText = pages({ [PAGE]: html('100'), [cdn('100')]: build(1) });
    await load({ dataDir, fetchText });
    await load({ dataDir, fetchText: pages({ [PAGE]: html('100') }), archive: g.archive() });
    expect(await g.archive().get('100', sha(build(1)))).toBe(build(1));
  });

  it('a stand-in from the disk cache is saved when the archive lacks it (#1140)', async () => {
    const g = gateway();
    const dataDir = tempDir();
    const before = await load({ dataDir, fetchText: pages({ [PAGE]: html('100'), [cdn('100')]: build(1) }) });
    await before.markDecoded();
    const b = await load({ dataDir, fetchText: pages({ [PAGE]: html('200'), [cdn('200')]: NEWER }), archive: g.archive() });
    expect(b.version).toBe('100');
    expect(await g.archive().get('100', sha(build(1)))).toBe(build(1));
    expect(await g.archive().get('200', sha(NEWER))).toBe(NEWER);
  });

  it('a stand-in downloaded by version is saved too (#1140)', async () => {
    const g = gateway();
    const knownGood = { version: '100', digest: sha(build(1)) };
    const fetchText = pages({ [PAGE]: html('200'), [cdn('200')]: NEWER, [cdn('100')]: build(1) });
    const b = await load({ dataDir: tempDir(), fetchText, knownGood, archive: g.archive() });
    expect(b.version).toBe('100');
    expect(await g.archive().get('100', sha(build(1)))).toBe(build(1));
  });

  it('a disk copy used while no page names the version is saved too (#1140)', async () => {
    const g = gateway();
    const dataDir = tempDir();
    await load({ dataDir, fetchText: pages({ [PAGE]: html('100'), [cdn('100')]: build(1) }) });
    const b = await load({ dataDir, fetchText: pages({}), archive: g.archive() });
    expect(b.fallback).toBe(true);
    expect(await g.archive().get('100', sha(build(1)))).toBe(build(1));
  });

  it('a stand-in that came from the archive is not sent back to it (#1140)', async () => {
    const g = gateway();
    await g.archive().put('100', sha(build(1)), build(1));
    await load({ dataDir: tempDir(), fetchText: pages({ [PAGE]: html('200'), [cdn('200')]: NEWER }), archive: g.archive() });
    expect(g.calls.filter((c) => c.startsWith('PUT') && c.includes('100.'))).toHaveLength(1);
  });

  it('saved builds this server refuses are not left on disk (#1140)', async () => {
    const g = gateway();
    const older = `${NEWER}\n// older\n`;
    await g.archive().put('150', sha(older), older);
    const dataDir = tempDir();
    await expect(load({ dataDir, fetchText: pages({ [PAGE]: html('200'), [cdn('200')]: NEWER }), archive: g.archive() })).rejects.toThrow(/protocol 999/);
    expect(readdirSync(join(dataDir, 'bundle')).filter((f) => f.startsWith('150.') || f.startsWith('200.'))).toEqual([`200.${sha(NEWER)}.js.br`]);
  });
});

describe('a storage failure never breaks a live call', () => {
  const throwing: BundleArchive = {
    kind: 'blob',
    list: () => Promise.reject(new Error('down')),
    get: () => Promise.reject(new Error('down')),
    put: () => Promise.reject(new Error('down')),
    markDecoded: () => Promise.reject(new Error('down')),
    remove: () => Promise.reject(new Error('down')),
    download: () => Promise.reject(new Error('down')),
  };

  it('with the store down, a current client loads, decodes and is recorded as before', async () => {
    const dataDir = tempDir();
    const b = await load({ dataDir, fetchText: pages({ [PAGE]: html('100'), [cdn('100')]: build(1) }), archive: throwing });
    expect(b.version).toBe('100');
    expect(await b.markDecoded()).toBe('recorded');
  });

  it('with the store down, a refused client is refused with its own reason', async () => {
    await expect(load({ dataDir: tempDir(), fetchText: pages({ [PAGE]: html('200'), [cdn('200')]: NEWER }), archive: throwing })).rejects.toThrow(/protocol 999/);
  });

  it('a store that never answers holds up neither the load nor, past its limit, a restore', async () => {
    const never = () => new Promise<never>(() => undefined);
    const hung: BundleArchive = { kind: 'blob', list: never, get: never, put: never, markDecoded: never, remove: never, download: never };
    const b = await loadBundle({ dataDir: tempDir(), knownGood: null, pageUrl: PAGE, fetchText: pages({ [PAGE]: html('100'), [cdn('100')]: build(1) }), archive: hung });
    expect(b.version).toBe('100');
    await expect(
      loadBundle({ dataDir: tempDir(), knownGood: null, pageUrl: PAGE, fetchText: pages({ [PAGE]: html('200'), [cdn('200')]: NEWER }), archive: hung, archiveTimeoutMs: 20 }),
    ).rejects.toThrow(/protocol 999/);
  });

  it('a data directory that cannot be written still loads the client', async () => {
    const dataDir = join(tempDir(), 'file');
    writeFileSync(dataDir, 'a file, not a directory');
    const b = await load({ dataDir, fetchText: pages({ [PAGE]: html('100'), [cdn('100')]: build(1) }), archive: diskArchive(dataDir) });
    expect(b.version).toBe('100');
  });

  it('a restored build is used even when it cannot be written back to disk', async () => {
    const g = gateway();
    await g.archive().put('100', sha(build(1)), build(1));
    const dataDir = join(tempDir(), 'file');
    writeFileSync(dataDir, 'a file, not a directory');
    const b = await load({ dataDir, fetchText: pages({ [PAGE]: html('200'), [cdn('200')]: NEWER }), archive: g.archive() });
    expect(b.version).toBe('100');
  });

  it('a failed save is reported on one log line, and tried again by the next load', async () => {
    const g = gateway();
    const lines: string[] = [];
    const opts = { dataDir: tempDir(), fetchText: pages({ [PAGE]: html('100'), [cdn('100')]: build(1) }), archive: g.archive(), log: (l: string) => lines.push(l) };
    g.state.down = true;
    await load(opts);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/client build 100 was not saved/);
    expect(lines[0]).not.toMatch(/sig=/);
    g.state.down = false;
    await load(opts);
    expect((await g.archive().list()).map((x) => x.version)).toEqual(['100']);
  });

  it('the provider works with an archive', async () => {
    const dataDir = tempDir();
    mkdirSync(dataDir, { recursive: true });
    const p = new BundleProvider({ dataDir, pageUrl: PAGE, knownGood: null, fetchText: pages({ [PAGE]: html('100'), [cdn('100')]: build(1) }), archive: diskArchive(dataDir) });
    expect((await p.get()).version).toBe('100');
    await expect.poll(() => existsSync(join(dataDir, 'client-builds')) && readdirSync(join(dataDir, 'client-builds')).filter((n) => n.endsWith('.js.gz')).length).toBe(1);
  });
});

describe('a good copy on disk that is not in the record', () => {
  it('stands in when nothing recorded does (the record lost, the copy still there)', async () => {
    const dataDir = tempDir();
    mkdirSync(join(dataDir, 'bundle'), { recursive: true });
    writeFileSync(join(dataDir, 'bundle', `100.${sha(build(1))}.js`), build(1));
    const b = await load({ dataDir, fetchText: pages({ [PAGE]: html('200'), [cdn('200')]: NEWER }) });
    expect(b.version).toBe('100');
    expect(b.standIn?.refusedVersion).toBe('200');
  });

  it('is not used when its bytes no longer match its name', async () => {
    const dataDir = tempDir();
    mkdirSync(join(dataDir, 'bundle'), { recursive: true });
    writeFileSync(join(dataDir, 'bundle', `100.${sha(build(1))}.js`), build(2));
    await expect(load({ dataDir, fetchText: pages({ [PAGE]: html('200'), [cdn('200')]: NEWER }) })).rejects.toThrow(/protocol 999/);
  });
});
