import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { DATE_EPOCH_MS, Reader, Writer } from '../../src/protocol/codec.js';
import { BundleError, BundleProvider, discoverBundleUrl, loadBundle, WarappBundle } from '../../src/protocol/bundle.js';
import { MINI_BUNDLE } from './mini-bundle.js';

const PAGE = 'https://war.app/MultiPlayer';
const CDN = 'https://warappcdn.com/js/Release/ujs.js?v=987';
const html = (src: string) => `<html><head><script type="text/javascript" src="${src}"></script></head></html>`;

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
/** The cache file of `version` holding `body`: its digest is part of its name. */
const cacheName = (version: string, body: string = MINI_BUNDLE) => `${version}.${sha256(body)}.js.br`;
/** Write a cache file as the server stores it: packed when its name says so. */
const writeCache = (file: string, body: string) => writeFileSync(file, file.endsWith('.br') ? brotliCompressSync(body) : body);
const readCache = (file: string) => brotliDecompressSync(readFileSync(file)).toString('utf8');
/** The cache files in `<dataDir>/bundle`, sorted (none when it does not exist); the two JSON records are left out. */
const RECORDS = new Set(['known-good.json', 'stand-in.json']);
const listCache = (dataDir: string) =>
  existsSync(join(dataDir, 'bundle')) ? readdirSync(join(dataDir, 'bundle')).filter((n) => !RECORDS.has(n)).sort() : [];

const dirs: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'warapp-bundle-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) {
    // Only ever remove the directories this file created under the OS temp dir.
    if (d.startsWith(tmpdir() + sep) && d.includes('warapp-bundle-')) rmSync(d, { recursive: true, force: true });
  }
});

function fakeFetch(pages: Record<string, string>) {
  const calls: string[] = [];
  const fetchText = async (url: string) => {
    calls.push(url);
    const body = pages[url];
    if (body === undefined) throw new Error(`unexpected fetch ${url}`);
    return body;
  };
  return { calls, fetchText };
}

describe('discoverBundleUrl', () => {
  it('finds an absolute CDN script and its version', () => {
    expect(discoverBundleUrl(html(CDN), PAGE)).toEqual({ url: CDN, version: '987' });
  });

  // The location is pinned (host, path, version as the only variable): a relative source
  // (which resolves onto war.app), extra query parameters and a URL without a version used
  // to be accepted; those expectations encoded the flaw and now read as refusals.
  it('resolves a protocol-relative source', () => {
    expect(discoverBundleUrl(html('//warappcdn.com/js/Release/ujs.js?v=5'), PAGE)).toEqual({
      url: 'https://warappcdn.com/js/Release/ujs.js?v=5',
      version: '5',
    });
  });

  it('pins the bundle to the CDN host and the bundle path, with the version the only variable', () => {
    for (const src of [
      'https://www.warappcdn.com/js/Release/ujs.js?v=1', // a subdomain of the CDN
      'https://cdn.war.app/js/Release/ujs.js?v=1', // a subdomain of war.app
      'https://war.app/js/Release/ujs.js?v=1', // war.app itself
      '/js/Release/ujs.js?v=6', // relative: resolves onto war.app
      'https://warappcdn.com.evil.example/js/Release/ujs.js?v=1',
      'https://user@warappcdn.com/js/Release/ujs.js?v=1',
      'https://warappcdn.com:8443/js/Release/ujs.js?v=1',
    ]) {
      expect(() => discoverBundleUrl(html(src), PAGE), src).toThrow(/host/);
    }
    for (const src of [
      'https://warappcdn.com/js/ujs.js?v=1',
      'https://warappcdn.com/uploads/js/Release/ujs.js?v=1',
      'https://warappcdn.com/js/Release/x/../ujs.js?v=1&y=/ujs.js',
    ]) {
      expect(() => discoverBundleUrl(html(src), PAGE), src).toThrow(BundleError);
    }
    expect(() => discoverBundleUrl(html('https://warappcdn.com/js/Release/ujs.js?v=5&amp;x=1'), PAGE)).toThrow(/query/);
    expect(() => discoverBundleUrl(html('https://warappcdn.com/js/Release/ujs.js?v=5&amp;v=6'), PAGE)).toThrow(/query/);
    expect(() => discoverBundleUrl(html('https://warappcdn.com/js/Release/ujs.js?v=5#frag'), PAGE)).toThrow(/fragment|query/);
  });

  it('refuses a bundle URL that carries no version', () => {
    expect(() => discoverBundleUrl(html('https://warappcdn.com/js/Release/ujs.js'), PAGE)).toThrow(/version/);
  });

  it('rejects a page without the bundle script', () => {
    expect(() => discoverBundleUrl('<html><script src="/other.js"></script></html>', PAGE)).toThrow(BundleError);
  });

  it('rejects a bundle on another host or over http', () => {
    expect(() => discoverBundleUrl(html('https://evil.example/ujs.js?v=1'), PAGE)).toThrow(/host/);
    expect(() => discoverBundleUrl(html('http://warappcdn.com/ujs.js?v=1'), PAGE)).toThrow(/https/);
  });

  it('rejects a version that is not a safe file name', () => {
    // The path is pinned now, so this probe uses the bundle path (it used `/ujs.js`).
    expect(() => discoverBundleUrl(html('https://warappcdn.com/js/Release/ujs.js?v=../../x'), PAGE)).toThrow(/version/);
    expect(() => discoverBundleUrl(html('https://warappcdn.com/js/Release/ujs.js?v=..'), PAGE)).toThrow(/version/);
  });
});

describe('loadBundle', () => {
  it('downloads, caches under <dataDir>/bundle/<version>.<sha256>.js.br and reads by stable type name', async () => {
    const dataDir = tempDir();
    const f = fakeFetch({ [PAGE]: html(CDN), [CDN]: MINI_BUNDLE });
    const b = await loadBundle({ dataDir, fetchText: f.fetchText, pageUrl: PAGE });
    expect(f.calls).toEqual([PAGE, CDN]);
    expect(b.version).toBe('987');
    expect(listCache(dataDir)).toEqual([cacheName('987')]);
    expect(readCache(join(dataDir, 'bundle', cacheName('987')))).toBe(MINI_BUNDLE);
    const r = new Reader(new Writer().int32(12).bytes());
    expect(b.readClass('warlight.shared.LatestGameInfo', r)).toEqual({
      $type: 'warlight.shared.LatestGameInfo',
      turn: 12,
      ver: 246,
    });
    expect(b.has('warlight.shared.LatestGameInfo')).toBe(true);
    expect(b.has('warlight.shared.Nope')).toBe(false);
  });

  it('uses the cached copy without downloading again', async () => {
    const dataDir = tempDir();
    await loadBundle({ dataDir, fetchText: fakeFetch({ [PAGE]: html(CDN), [CDN]: MINI_BUNDLE }).fetchText, pageUrl: PAGE });
    const f = fakeFetch({ [PAGE]: html(CDN) });
    const b = await loadBundle({ dataDir, fetchText: f.fetchText, pageUrl: PAGE });
    expect(f.calls).toEqual([PAGE]);
    expect(b.readClass('NE', new Reader(new Writer().int32(1).bytes()))).toMatchObject({ turn: 1 });
  });

  it('refuses and does not cache something that is not a client bundle', async () => {
    const dataDir = tempDir();
    const f = fakeFetch({ [PAGE]: html(CDN), [CDN]: '<html>error</html>' });
    await expect(loadBundle({ dataDir, fetchText: f.fetchText, pageUrl: PAGE })).rejects.toThrow(BundleError);
    expect(listCache(dataDir)).toEqual([]);
  });

  it('passes interpreter options through', async () => {
    const f = fakeFetch({ [PAGE]: html(CDN), [CDN]: MINI_BUNDLE });
    const b = await loadBundle({ dataDir: tempDir(), fetchText: f.fetchText, pageUrl: PAGE, interp: { version: 200 } });
    expect(b.readClass('NE', new Reader(new Writer().int32(1).bytes()))).toMatchObject({ ver: 200 });
  });

  // war.app's homepage does not load the game client; /MultiPlayer (like every game
  // page) carries the ujs.js script tag — observed live 2026-11-12.
  it('defaults the page to war.app/MultiPlayer, which carries the client bundle', async () => {
    const f = fakeFetch({ 'https://war.app/MultiPlayer': html(CDN), [CDN]: MINI_BUNDLE });
    await loadBundle({ dataDir: tempDir(), fetchText: f.fetchText });
    expect(f.calls[0]).toBe('https://war.app/MultiPlayer');
  });
});

describe('loadBundle cache integrity (content-addressed)', () => {
  const bundleFile = (dataDir: string) => join(dataDir, 'bundle', cacheName('987'));
  const load = (dataDir: string, pages: Record<string, string> = { [PAGE]: html(CDN), [CDN]: MINI_BUNDLE }) => {
    const f = fakeFetch(pages);
    return loadBundle({ dataDir, fetchText: f.fetchText, pageUrl: PAGE }).then((b) => ({ b, calls: f.calls }));
  };

  it('keeps one file per bundle, its SHA-256 in its name, and no digest file beside it', async () => {
    const dataDir = tempDir();
    await load(dataDir);
    expect(listCache(dataDir)).toEqual([cacheName('987')]);
    expect(sha256(readCache(bundleFile(dataDir)))).toBe(sha256(MINI_BUNDLE));
  });

  it('does not use a cached file changed after it was written: it downloads it again', async () => {
    const dataDir = tempDir();
    await load(dataDir);
    writeCache(bundleFile(dataDir), MINI_BUNDLE.replace('turn', 'tvrn'));
    const { b, calls } = await load(dataDir);
    expect(calls).toEqual([PAGE, CDN]);
    expect(readCache(bundleFile(dataDir))).toBe(MINI_BUNDLE);
    expect(b.readClass('NE', new Reader(new Writer().int32(3).bytes()))).toMatchObject({ turn: 3 });
  });

  it('re-runs the content check on load, even when the digest matches', async () => {
    const dataDir = tempDir();
    const fake = '<html>not a bundle</html>';
    mkdirSync(join(dataDir, 'bundle'), { recursive: true });
    writeCache(join(dataDir, 'bundle', cacheName('987', fake)), fake);
    expect((await load(dataDir)).calls).toEqual([PAGE, CDN]);
    expect(listCache(dataDir)).toEqual([cacheName('987')]);
  });

  it('never interprets a cache written before this layout: it downloads the bundle again and prunes the old files', async () => {
    for (const legacy of [
      { '987.js': MINI_BUNDLE.replace('turn', 'tvrn') }, // before digests were recorded
      { '987.js': MINI_BUNDLE.replace('turn', 'tvrn'), '987.js.sha256': `${sha256(MINI_BUNDLE.replace('turn', 'tvrn'))}\n` }, // a digest beside it
    ]) {
      const dataDir = tempDir();
      mkdirSync(join(dataDir, 'bundle'), { recursive: true });
      for (const [name, body] of Object.entries(legacy)) writeCache(join(dataDir, 'bundle', name), body);
      const { b, calls } = await load(dataDir);
      expect(calls).toEqual([PAGE, CDN]);
      expect(b.readClass('NE', new Reader(new Writer().int32(3).bytes()))).toMatchObject({ turn: 3 });
      expect(listCache(dataDir)).toEqual([cacheName('987')]);
      expect((await load(dataDir, { [PAGE]: html(CDN) })).calls).toEqual([PAGE]);
    }
  });

  it('stores the bundle packed, much smaller than its text', async () => {
    const dataDir = tempDir();
    const big = `${MINI_BUNDLE}\n${'// the same line again\n'.repeat(5000)}`;
    await load(dataDir, { [PAGE]: html(CDN), [CDN]: big });
    expect(listCache(dataDir)).toEqual([cacheName('987', big)]);
    expect(statSync(join(dataDir, 'bundle', cacheName('987', big))).size).toBeLessThan(big.length / 10);
  });

  it('a plain copy from before packing is used without a download, then packed with its date kept', async () => {
    const dataDir = tempDir();
    const plain = join(dataDir, 'bundle', cacheName('987').slice(0, -'.br'.length));
    mkdirSync(join(dataDir, 'bundle'), { recursive: true });
    writeFileSync(plain, MINI_BUNDLE);
    utimesSync(plain, 1_700_000_000, 1_700_000_000);
    expect((await load(dataDir, { [PAGE]: html(CDN) })).calls).toEqual([PAGE]);
    expect(listCache(dataDir)).toEqual([cacheName('987')]);
    expect(readCache(bundleFile(dataDir))).toBe(MINI_BUNDLE);
    expect(statSync(bundleFile(dataDir)).mtimeMs).toBe(1_700_000_000_000);
    expect((await load(dataDir, { [PAGE]: html(CDN) })).calls).toEqual([PAGE]);
  });

  it('a plain copy kept for a later stand-in is packed; a changed one is deleted, never packed', async () => {
    const dataDir = tempDir();
    const { recordKnownGood } = await import('../../src/protocol/bundle.js');
    const [good, bad] = [`${MINI_BUNDLE}// good`, `${MINI_BUNDLE}// bad`];
    mkdirSync(join(dataDir, 'bundle'), { recursive: true });
    for (const [version, body, stored] of [['100', good, good], ['101', bad, `${bad} changed`]] as const) {
      writeFileSync(join(dataDir, 'bundle', cacheName(version, body).slice(0, -'.br'.length)), stored);
      await recordKnownGood(dataDir, { version, digest: sha256(body), verifiedAt: '2026-12-01T00:00:00.000Z' });
    }
    await load(dataDir);
    expect(listCache(dataDir)).toEqual([cacheName('100', good), cacheName('987')].sort());
  });

  it('a packed copy that cannot be unpacked is deleted and downloaded again', async () => {
    const dataDir = tempDir();
    await load(dataDir);
    writeFileSync(bundleFile(dataDir), 'not brotli');
    expect((await load(dataDir)).calls).toEqual([PAGE, CDN]);
    expect(readCache(bundleFile(dataDir))).toBe(MINI_BUNDLE);
  });

  it('deletes a cached file that fails verification even when the download then fails', async () => {
    const dataDir = tempDir();
    await load(dataDir);
    writeCache(bundleFile(dataDir), MINI_BUNDLE + '// changed');
    await expect(load(dataDir, { [PAGE]: html(CDN) })).rejects.toThrow(/unexpected fetch/);
    expect(listCache(dataDir)).toEqual([]);
  });

  it('loads of a new version at once all succeed and leave one verified file', async () => {
    // One load's pruning must never remove another in-flight load's unfinished write, in this process
    // or another (#140), or that load's rename fails.
    const dataDir = tempDir();
    const all = await Promise.all(Array.from({ length: 12 }, () => load(dataDir)));
    for (const { b } of all) expect(b.version).toBe('987');
    expect(listCache(dataDir)).toEqual([cacheName('987')]);
    expect((await load(dataDir, { [PAGE]: html(CDN) })).calls).toEqual([PAGE]);
  });

  it.skipIf(process.platform === 'win32')('writes the bundle 0600 in 0700 directories', async () => {
    const dataDir = join(tempDir(), 'data');
    await load(dataDir);
    const mode = (p: string) => statSync(p).mode & 0o777;
    expect(mode(dataDir)).toBe(0o700);
    expect(mode(join(dataDir, 'bundle'))).toBe(0o700);
    expect(mode(bundleFile(dataDir))).toBe(0o600);
  });

  it.skipIf(process.platform === 'win32')('tightens a data and bundle directory that already exist as 0755', async () => {
    const dataDir = tempDir();
    mkdirSync(join(dataDir, 'bundle'));
    chmodSync(dataDir, 0o755);
    chmodSync(join(dataDir, 'bundle'), 0o755);
    await load(dataDir);
    const mode = (p: string) => statSync(p).mode & 0o777;
    expect(mode(dataDir)).toBe(0o700);
    expect(mode(join(dataDir, 'bundle'))).toBe(0o700);
    expect(mode(bundleFile(dataDir))).toBe(0o600);
  });
});

describe('BundleProvider', () => {
  it('loads once per process and retries after a failure', async () => {
    let fail = true;
    const calls: string[] = [];
    const fetchText = async (url: string) => {
      calls.push(url);
      if (fail) throw new Error('offline');
      return url === PAGE ? html(CDN) : MINI_BUNDLE;
    };
    const p = new BundleProvider({ dataDir: tempDir(), fetchText, pageUrl: PAGE });
    await expect(p.get()).rejects.toThrow('offline');
    fail = false;
    const [a, b] = await Promise.all([p.get(), p.get()]);
    expect(a).toBe(b);
    expect(await p.get()).toBe(a);
    expect(calls).toEqual([PAGE, PAGE, CDN]);
  });
});

describe('the built-in reader helpers are checked against the bundle at load (#131)', () => {
  // A reader that reads a one-byte field then a four-byte field through two P helpers.
  /** Matching definitions of the two count helpers READER reads through, for the tests about other helpers. */
  const COUNTS = 'P.Ya=function(a){return a.Og()};P.uq=function(a){return a.bc()};';
  const READER = 'function Dx(){}W["t.Dx"]=Dx;Dx.Ha=function(a,b,d){var e=new Dx;e.small=P.uq(a);e.big=P.Ya(a);return e};';

  it('loads a bundle whose helpers do what the built-ins do, and reports them verified', () => {
    const b = new WarappBundle(
      'var W={};var P={};P.Ya=function(a){return a.Og()};P.uq=function(a){return a.bc()};' +
        'P.wc=function(a){return a.Ua()?a.FJ():null};' +
        'P.Sd=function(a,b){a=a.Og();if(-1==a)return null;for(var d=[],e=0;e<a;)d.push(b()),++e;return d};' +
        READER,
      'same',
    );
    expect(b.dialectCheck.verified).toEqual(['P.Sd', 'P.Ya', 'P.uq', 'P.wc']);
    expect(b.dialectCheck.mismatched).toEqual([]);
    expect(b.readClass('t.Dx', new Reader(new Writer().u8(7).int32(100000).bytes()))).toEqual({ $type: 't.Dx', small: 7, big: 100000 });
  });

  it('refuses a bundle that swapped two helpers rather than mis-reading every field', () => {
    // A new minification gave the names to each other: P.Ya now reads a byte, P.uq four.
    const swapped = 'var W={};var P={};P.Ya=function(a){return a.MGb()};P.uq=function(a){return a.Og()};' + READER;
    expect(() => new WarappBundle(swapped, 'swapped')).toThrow(BundleError);
    expect(() => new WarappBundle(swapped, 'swapped')).toThrow(/P\.Ya.*P\.uq|P\.uq.*P\.Ya/);
  });

  it('the provider remembers a refused bundle for a while instead of re-reading it on every call', async () => {
    const swapped = 'var W={};var P={};P.Ya=function(a){return a.MGb()};P.uq=function(a){return a.Og()};' + READER;
    let now = 1_000_000;
    const { calls, fetchText } = fakeFetch({ [PAGE]: html(CDN), [CDN]: swapped });
    const p = new BundleProvider({ dataDir: tempDir(), fetchText, pageUrl: PAGE, now: () => now, knownGood: null });
    await expect(p.get()).rejects.toMatchObject({ kind: 'dialect-mismatch' });
    await expect(p.get()).rejects.toMatchObject({ kind: 'dialect-mismatch' });
    expect(calls).toEqual([PAGE, CDN]);
    now += 5 * 60_000;
    await expect(p.get()).rejects.toMatchObject({ kind: 'dialect-mismatch' });
    expect(calls).toEqual([PAGE, CDN, PAGE]); // looked up again; the refused version was cached on disk
  });

  it('the provider remembers an unverifiable bundle the same way (#148)', async () => {
    const opaque = 'var W={};var P={};P.Ya=function(a){return O.N3c(a)};' + READER;
    const { calls, fetchText } = fakeFetch({ [PAGE]: html(CDN), [CDN]: opaque });
    const p = new BundleProvider({ dataDir: tempDir(), fetchText, pageUrl: PAGE, now: () => 1, knownGood: null });
    await expect(p.get()).rejects.toMatchObject({ kind: 'dialect-unverified' });
    await expect(p.get()).rejects.toMatchObject({ kind: 'dialect-unverified' });
    expect(calls).toEqual([PAGE, CDN]);
  });

  it('leaves a helper it cannot evaluate unverified, not refused', () => {
    const b = new WarappBundle('var W={};var P={};P.Td=function(a){return O.N3c(a)};' + COUNTS + READER, 'opaque');
    expect(b.dialectCheck.unverified).toContain('P.Td');
    expect(b.dialectCheck.mismatched).toEqual([]);
  });

  it('verifies a date helper that returns the instant as milliseconds through a static epoch', () => {
    // The client's date is a wrapper class (unwrapped by the dialect) around Unix milliseconds: the
    // wire's milliseconds since 2000-01-01 plus an epoch the bundle keeps as a static.
    const dated = (epoch: string) =>
      `var W={};var P={};function Dt(){}Dt.Ep=${epoch};P.Td=function(a){return new fc(a.E3a()+Dt.Ep)};` + COUNTS + READER;
    const right = new WarappBundle(dated(String(DATE_EPOCH_MS)), 'dated');
    expect(right.dialectCheck.verified).toContain('P.Td');
    expect(right.dialectCheck.mismatched).toEqual([]);
    expect(() => new WarappBundle(dated('0'), 'wrong-epoch')).toThrow(/P\.Td/);
  });

  it("runs the bundle's helpers under the interpreter's step budget: a runaway helper is unverified, not a hang", () => {
    const loop = 'var W={};var P={};P.Ao=function(a){for(;;){}};' + COUNTS + READER;
    const t0 = Date.now();
    const b = new WarappBundle(loop, 'loop', { maxSteps: 50_000, maxIterations: 1e9 });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(b.dialectCheck.unverified).toContain('P.Ao');
    expect(b.dialectCheck.mismatched).toEqual([]);
    // The check's budget is its own: a read afterwards starts from a fresh count.
    expect(b.readClass('t.Dx', new Reader(new Writer().u8(7).int32(9).bytes()))).toEqual({ $type: 't.Dx', small: 7, big: 9 });
  });

  it("keeps the bundle's helpers contained during the check", () => {
    // A helper that reaches for a host member is refused inside the interpreter (unverified), never run.
    const b = new WarappBundle('var W={};var P={};P.Ao=function(a){return a.constructor};' + COUNTS + READER, 'escape');
    expect(b.dialectCheck.unverified).toContain('P.Ao');
    expect(b.dialectCheck.mismatched).toEqual([]);
  });

  it('refuses a bundle whose int32, bool or byte helper it cannot verify: those read every army count (#148)', () => {
    // Before #148 these loaded with the helper unverified, and a swapped same-width read decoded a wrong board.
    for (const def of ['P.Ya=function(a){for(;;){}};', 'P.Ya=function(a){return a.constructor};', 'P.Yc=function(a){return O.N3c(a)};']) {
      expect(() => new WarappBundle(`var W={};var P={};${def}` + READER, 'opaque', { maxSteps: 50_000, maxIterations: 1e9 })).toThrow(
        expect.objectContaining({ kind: 'dialect-unverified' }),
      );
    }
  });

  it('checks a helper defined in an object literal: a swap is refused, a match verified (#148)', () => {
    const swapped = 'var W={};var P={Ya:function(a){return a.MGb()},uq:function(a){return a.Og()}};' + READER;
    expect(() => new WarappBundle(swapped, 'literal')).toThrow(/P\.Ya.*P\.uq|P\.uq.*P\.Ya/);
    const same = new WarappBundle('var W={};var P={Ya:function(a){return a.Og()},"uq":function(a){return a.bc()}};' + READER, 'literal');
    expect(same.dialectCheck.verified).toEqual(['P.Ya', 'P.uq']);
  });

  it('checks a helper defined as an alias of another static: a swap is refused, a match verified (#148)', () => {
    const aliased = (ya: string, uq: string) =>
      `var W={};var P={};var Q={};Q.a=function(a){return a.${ya}()};Q.b=function(a){return a.${uq}()};P.Ya=Q.a;P.uq=Q.b;` + READER;
    expect(() => new WarappBundle(aliased('MGb', 'Og'), 'alias')).toThrow(/P\.Ya.*P\.uq|P\.uq.*P\.Ya/);
    expect(new WarappBundle(aliased('Og', 'bc'), 'alias').dialectCheck.verified).toEqual(['P.Ya', 'P.uq']);
    // An object-literal property aliasing a static is followed too.
    expect(() => new WarappBundle('var W={};var Q={};Q.a=function(a){return a.MGb()};var P={Ya:Q.a};' + READER, 'alias')).toThrow(/P\.Ya/);
  });

  it('refuses a bundle that reads through a count helper whose definition the check never finds (#148)', () => {
    // Forms the scan does not recognise: before, the helper never reached the check and the bundle loaded
    // with an empty dialectCheck, its swapped int32 read decoded through the built-in.
    for (const def of [
      'var P={};P["Ya"]=function(a){return a.MGb()};',
      "var P={};P['Ya']=function(a){return a.MGb()};",
      'var P={};Object.assign(P,{Ya:function(a){return a.MGb()}});',
      'var P={};', // called, never defined at all
    ]) {
      const load = () => new WarappBundle('var W={};' + def + 'P.uq=function(a){return a.bc()};' + READER, 'unseen');
      expect(load, def).toThrow(expect.objectContaining({ kind: 'dialect-unverified' }));
      expect(load, def).toThrow(/P\.Ya/);
    }
    // A reader that calls it by bracket counts as reading through it too.
    expect(
      () => new WarappBundle('var W={};var P={};Object.assign(P,{Yc:function(a){return a.bc()}});function Fl(){}W["t.Fl"]=Fl;Fl.Ha=function(a){return P["Yc"](a)};', 'bracket'),
    ).toThrow(/P\.Yc/);
    // A count helper the readers never reference is not needed, so its absence refuses nothing.
    const none = new WarappBundle('var W={};var P={};P.Ao=function(a){return a.Om()};function Fl(){}W["t.Fl"]=Fl;Fl.Ha=function(a){return P.Ao(a)};', 'none');
    expect(none.dialectCheck).toEqual({ verified: ['P.Ao'], unverified: [], mismatched: [] });
  });

  it('flags a definition it cannot follow, and refuses one of the count helpers defined that way (#148)', () => {
    const b = new WarappBundle('var W={};var P={};var f=function(a){return a.Om()};P.Ao=f;' + COUNTS + READER, 'unseen');
    expect(b.dialectCheck.unverified).toEqual(['P.Ao']);
    expect(b.dialectCheck.reasons?.['P.Ao']).toMatch(/cannot follow/);
    expect(() => new WarappBundle('var W={};var P={};var f=function(a){return a.bc()};P.uq=f;' + READER, 'unseen')).toThrow(
      expect.objectContaining({ kind: 'dialect-unverified' }),
    );
    // Every definition counts: a later reassignment it cannot follow leaves even a matching one unverified.
    expect(() => new WarappBundle('var W={};var P={};P.Ya=function(a){return a.Og()};P.Ya=g;' + READER, 'two')).toThrow(
      expect.objectContaining({ kind: 'dialect-unverified' }),
    );
  });

  it('a dictionary helper building a client object is compared by its key and value reads, not just the -1 probe (#148)', () => {
    const ef = (body: string) =>
      new WarappBundle(
        `var W={};var P={};P.ef=function(a,b,d){a=a.Og();if(-1==a)return null;for(var e=new Je,f=0;f<a;){${body}++f}return e};` + COUNTS + READER,
        'dict',
      );
    expect(ef('var g=b();e[g]=d();').dialectCheck.verified).toEqual(['P.Ya', 'P.ef', 'P.uq']);
    // Value before key, or each value read twice: the reads differ on the first probe with items.
    expect(() => ef('var g=d();e[b()]=g;')).toThrow(/P\.ef/);
    expect(() => ef('var g=b();d();e[g]=d();')).toThrow(/P\.ef/);
  });

  it('a builder whose item reads cannot be followed is unverified, not verified on the -1 probe alone (#148)', () => {
    // As the client builds its dictionaries: a method call on the collection this interpreter does not run.
    const b = new WarappBundle(
      'var W={};var P={};P.ef=function(a,b,d){a=a.Og();if(-1==a)return null;for(var e=new Sa(a),f=0;f<a;){var g=b();e.U(g,d());++f}return e};' + COUNTS + READER,
      'builder',
    );
    expect(b.dialectCheck.verified).toEqual(['P.Ya', 'P.uq']);
    expect(b.dialectCheck.unverified).toEqual(['P.ef']);
    expect(b.dialectCheck.reasons?.['P.ef']).toMatch(/never seen reading an item/);
    // The same builder reading the value first is caught on its first read, before it stops.
    expect(() =>
      new WarappBundle(
        'var W={};var P={};P.ef=function(a,b,d){a=a.Og();if(-1==a)return null;for(var e=new Sa(a),f=0;f<a;){var g=d();e.U(b(),g);++f}return e};' + COUNTS + READER,
        'builder',
      ),
    ).toThrow(/P\.ef/);
  });

  it('a large object literal assigned to P cannot spend the budget the count helpers are checked with', () => {
    // Before, its parse was charged to the probes' budget, which then ran out: P.Ya unverified, the bundle refused.
    const maxSteps = 50_000;
    const big = `P={x:[${'1,'.repeat(24_980)}1]};`;
    const b = new WarappBundle(
      'var W={};var P={};P.Ya=function(a){return a.Og()};P.uq=function(a){return a.bc()};' + big + READER,
      'big-literal',
      { maxSteps },
    );
    expect(b.dialectCheck.verified).toEqual(['P.Ya', 'P.uq']);
  });

  it('the test bundles define the count helpers they read through, as the built-ins read them', () => {
    const b = new WarappBundle(MINI_BUNDLE, 'mini');
    expect(b.dialectCheck).toEqual({ verified: ['P.Ya', 'P.Yc', 'P.uq'], unverified: [], mismatched: [] });
  });
});

describe('the bundle cache is pruned and survives a failed version lookup (#131)', () => {
  /** Seed `<version>` → body as cached files (content-addressed), plus any other raw file names. */
  const seed = (dataDir: string, bundles: Record<string, string>, raw: Record<string, string> = {}, mtimeSec: Record<string, number> = {}) => {
    mkdirSync(join(dataDir, 'bundle'), { recursive: true });
    const names: Record<string, string> = {};
    for (const [version, body] of Object.entries(bundles)) names[cacheName(version, body)] = body;
    for (const [name, body] of Object.entries({ ...names, ...raw })) writeCache(join(dataDir, 'bundle', name), body);
    for (const [version, t] of Object.entries(mtimeSec)) {
      const name = Object.hasOwn(bundles, version) ? cacheName(version, bundles[version]) : version;
      utimesSync(join(dataDir, 'bundle', name), t, t);
    }
  };
  const loadCurrent = (dataDir: string) =>
    loadBundle({ dataDir, fetchText: fakeFetch({ [PAGE]: html(CDN), [CDN]: MINI_BUNDLE }).fetchText, pageUrl: PAGE });

  it('keeps only the version in use once it loads', async () => {
    const dataDir = tempDir();
    seed(dataDir, { '111': MINI_BUNDLE, '222': MINI_BUNDLE }, { [`${cacheName('987')}.tmp-2147483646`]: 'x', 'notes.txt': 'keep' });
    await loadCurrent(dataDir);
    expect(listCache(dataDir)).toEqual([cacheName('987'), 'notes.txt']);
  });

  it('prunes the files of earlier layouts (bundles, digests, unfinished writes), never the bundle in use', async () => {
    const dataDir = tempDir();
    seed(dataDir, {}, {
      '111.js': MINI_BUNDLE,
      '111.js.sha256': `${sha256(MINI_BUNDLE)}\n`,
      '333.js.sha256': 'orphan',
      '987.js.sha256.tmp-2147483646-ab12': 'x',
      '987.js.tmp-2147483646': 'x',
    });
    await loadCurrent(dataDir);
    expect(listCache(dataDir)).toEqual([cacheName('987')]);
    const f = fakeFetch({ [PAGE]: html(CDN) });
    await loadBundle({ dataDir, fetchText: f.fetchText, pageUrl: PAGE });
    expect(f.calls).toEqual([PAGE]);
  });

  it('prunes another copy of the same version whose digest is not the one loaded', async () => {
    const dataDir = tempDir();
    const other = MINI_BUNDLE + '// another build';
    seed(dataDir, { '987': MINI_BUNDLE }, { [cacheName('987', other)]: other }, { '987': 1_700_000_000 });
    utimesSync(join(dataDir, 'bundle', cacheName('987', other)), 1_600_000_000, 1_600_000_000);
    const f = fakeFetch({ [PAGE]: html(CDN) });
    await loadBundle({ dataDir, fetchText: f.fetchText, pageUrl: PAGE });
    expect(f.calls).toEqual([PAGE]);
    expect(listCache(dataDir)).toEqual([cacheName('987')]);
  });

  // #140: a partial download belongs to whichever process is writing it; pruning it under a live
  // process makes that process's rename fail.
  it("keeps another live process's partial download, prunes a dead process's or a stale one", async () => {
    const dataDir = tempDir();
    const live = `${cacheName('987')}.tmp-${process.ppid}-ab12`;
    const dead = `${cacheName('987')}.tmp-2147483646`;
    const stale = `${cacheName('988')}.tmp-${process.ppid}`;
    const oldLayoutLive = `987.js.tmp-${process.ppid}`;
    // This process's own leftover, from a write that is no longer in flight.
    const mine = `${cacheName('986')}.tmp-${process.pid}-cd34`;
    const old = Math.floor(Date.now() / 1000) - 3600;
    seed(dataDir, {}, { [live]: 'x', [dead]: 'x', [stale]: 'x', [oldLayoutLive]: 'x', [mine]: 'x' }, { [stale]: old });
    await loadCurrent(dataDir);
    expect(listCache(dataDir)).toEqual([cacheName('987'), oldLayoutLive, live].sort());
  });

  it('falls back to the newest cached copy when the page naming the version cannot be read', async () => {
    const dataDir = tempDir();
    seed(dataDir, { '111': MINI_BUNDLE, '222': MINI_BUNDLE }, {}, { '111': 1_700_000_000, '222': 1_700_000_500 });
    const fetchText = async () => {
      throw new Error('did not respond within 30000ms');
    };
    const b = await loadBundle({ dataDir, fetchText, pageUrl: PAGE });
    expect(b.version).toBe('222');
    expect(b.fallback).toBe(true);
    // Nothing is pruned on a fallback: the lookup did not say which version is current.
    expect(listCache(dataDir)).toEqual([cacheName('111'), cacheName('222')]);
  });

  it('falls back only to a copy that still hashes to its name, never to an earlier layout', async () => {
    const dataDir = tempDir();
    seed(dataDir, { '111': MINI_BUNDLE, '333': MINI_BUNDLE }, { '444.js': MINI_BUNDLE, '444.js.sha256': `${sha256(MINI_BUNDLE)}\n` }, {
      '111': 1_700_000_000,
      '333': 1_700_001_000,
      '444.js': 1_700_002_000,
    });
    // The newest copy changed after it was written: deleted, never loaded. The old-layout copy is ignored.
    writeCache(join(dataDir, 'bundle', cacheName('333')), MINI_BUNDLE + '// changed');
    utimesSync(join(dataDir, 'bundle', cacheName('333')), 1_700_001_000, 1_700_001_000);
    const fetchText = async () => {
      throw new Error('offline');
    };
    const b = await loadBundle({ dataDir, fetchText, pageUrl: PAGE });
    expect(b.version).toBe('111');
    expect(b.fallback).toBe(true);
    expect(listCache(dataDir)).toEqual([cacheName('111'), '444.js', '444.js.sha256']);
  });

  it('still fails when no cached copy verifies', async () => {
    const dataDir = tempDir();
    seed(dataDir, {}, { [cacheName('111', 'something else')]: MINI_BUNDLE, '222.js': MINI_BUNDLE });
    const fetchText = async () => {
      throw new Error('offline');
    };
    await expect(loadBundle({ dataDir, fetchText, pageUrl: PAGE })).rejects.toThrow('offline');
    expect(listCache(dataDir)).toEqual(['222.js']);
  });

  it('still fails when there is no cached copy to fall back to', async () => {
    const fetchText = async () => {
      throw new Error('offline');
    };
    await expect(loadBundle({ dataDir: tempDir(), fetchText, pageUrl: PAGE })).rejects.toThrow('offline');
  });

  it('the provider keeps a fallback copy only for a while, then looks the version up again', async () => {
    const dataDir = tempDir();
    seed(dataDir, { '111': MINI_BUNDLE });
    let now = 1_000_000;
    let up = false;
    const calls: string[] = [];
    const fetchText = async (url: string) => {
      calls.push(url);
      if (!up) throw new Error('offline');
      return url === PAGE ? html(CDN) : MINI_BUNDLE;
    };
    const p = new BundleProvider({ dataDir, fetchText, pageUrl: PAGE, now: () => now });
    expect((await p.get()).version).toBe('111');
    up = true;
    expect((await p.get()).version).toBe('111');
    now += 5 * 60_000;
    expect((await p.get()).version).toBe('987');
    expect(calls).toEqual([PAGE, PAGE, CDN]);
  });
});

// 2026-11-17: war.app shipped client 639304451701341657, a new minification (every reader name
// renamed) on protocol 243. This server still speaks 242 and war.app still answers 242 in 242's
// layout, so the client of that protocol (v6.07, still served by version from the CDN) decodes it
// exactly: when the current bundle is refused, the pinned known-good one stands in.
describe('a known-good bundle stands in when the current one is refused (2026-11-17)', () => {
  const REFUSED = 'var W={};var P={};P.Ya=function(a){return a.MGb()};P.uq=function(a){return a.Og()};' +
    'function Dx(){}W["t.Dx"]=Dx;Dx.Ha=function(a){var e=new Dx;e.small=P.uq(a);e.big=P.Ya(a);return e};';
  const GOOD_V = '555';
  const GOOD_URL = `https://warappcdn.com/js/Release/ujs.js?v=${GOOD_V}`;
  const knownGood = { version: GOOD_V, digest: sha256(MINI_BUNDLE) };

  it('downloads the known-good version, checks its digest, caches it and decodes with it', async () => {
    const dataDir = tempDir();
    const f = fakeFetch({ [PAGE]: html(CDN), [CDN]: REFUSED, [GOOD_URL]: MINI_BUNDLE });
    const b = await loadBundle({ dataDir, fetchText: f.fetchText, pageUrl: PAGE, knownGood });
    expect(b.version).toBe(GOOD_V);
    expect(b.standInFor?.version).toBe('987');
    expect(b.standInFor?.reason).toMatch(/P\.Ya/);
    expect(b.report().standInFor?.version).toBe('987');
    expect(f.calls).toEqual([PAGE, CDN, GOOD_URL]);
    // Both kept: the refused one is not downloaded again on the next lookup, the stand-in not either.
    expect(listCache(dataDir)).toEqual([cacheName('987', REFUSED), cacheName(GOOD_V)].sort());
    const again = fakeFetch({ [PAGE]: html(CDN) });
    const b2 = await loadBundle({ dataDir, fetchText: again.fetchText, pageUrl: PAGE, knownGood });
    expect(b2.version).toBe(GOOD_V);
    expect(again.calls).toEqual([PAGE]);
  });

  it('refuses a known-good download whose digest is not the pinned one, and keeps nothing of it', async () => {
    const dataDir = tempDir();
    const f = fakeFetch({ [PAGE]: html(CDN), [CDN]: REFUSED, [GOOD_URL]: MINI_BUNDLE + '// tampered' });
    await expect(loadBundle({ dataDir, fetchText: f.fetchText, pageUrl: PAGE, knownGood })).rejects.toMatchObject({
      kind: 'dialect-mismatch',
    });
    expect(listCache(dataDir)).toEqual([cacheName('987', REFUSED)]);
  });

  it('without a known-good pin the refusal stands, as before', async () => {
    const f = fakeFetch({ [PAGE]: html(CDN), [CDN]: REFUSED });
    await expect(loadBundle({ dataDir: tempDir(), fetchText: f.fetchText, pageUrl: PAGE, knownGood: null })).rejects.toMatchObject({
      kind: 'dialect-mismatch',
    });
  });

  // 2026-12-15: war.app's CDN served a client that failed the content check, and every live tool failed with it.
  it('a current client that does not look like a bundle is stood in for too, and never cached', async () => {
    const dataDir = tempDir();
    const notABundle = 'var $jscomp=$jscomp||{};// no class registrations';
    const f = fakeFetch({ [PAGE]: html(CDN), [CDN]: notABundle, [GOOD_URL]: MINI_BUNDLE });
    const b = await loadBundle({ dataDir, fetchText: f.fetchText, pageUrl: PAGE, knownGood });
    expect(b.version).toBe(GOOD_V);
    expect(b.standInFor).toEqual({ version: '987', reason: expect.stringMatching(/does not look like the war\.app client bundle/) });
    expect(b.standIn).toMatchObject({ version: GOOD_V, refusedVersion: '987' });
    expect(f.calls).toEqual([PAGE, CDN, GOOD_URL]);
    // Only the stand-in is kept: the unrecognised download is looked up again when the stand-in's window ends.
    expect(listCache(dataDir)).toEqual([cacheName(GOOD_V)]);
    // A recorded build that decoded a live board stands in first; the stand-in window is open.
    const again = fakeFetch({ [PAGE]: html(CDN), [CDN]: notABundle });
    const b2 = await loadBundle({ dataDir, fetchText: again.fetchText, pageUrl: PAGE, knownGood });
    expect(b2.version).toBe(GOOD_V);
    expect(again.calls).toEqual([PAGE, CDN]);
  });

  // Client 6.10 renamed every class's reader: the helpers all verified, and no board could be read (#1098).
  it('a current client whose board reader cannot be found is stood in for too', async () => {
    const unreadable = MINI_BUNDLE.replace('NE.Ha=', 'NE.Zz=');
    expect(unreadable).not.toBe(MINI_BUNDLE);
    const f = fakeFetch({ [PAGE]: html(CDN), [CDN]: unreadable, [GOOD_URL]: MINI_BUNDLE });
    const b = await loadBundle({ dataDir: tempDir(), fetchText: f.fetchText, pageUrl: PAGE, knownGood });
    expect(b.version).toBe(GOOD_V);
    expect(b.standInFor).toEqual({ version: '987', reason: expect.stringMatching(/game board/) });
  });

  it('a registration wrapped with whitespace still looks like a bundle, as the interpreter reads it', async () => {
    const wrapped = MINI_BUNDLE.replace(/W\["([\w.$]+)"\]=([\w$]+);/g, 'W["$1"] =\n$2 ;');
    expect(wrapped).not.toBe(MINI_BUNDLE);
    const f = fakeFetch({ [PAGE]: html(CDN), [CDN]: wrapped });
    const b = await loadBundle({ dataDir: tempDir(), fetchText: f.fetchText, pageUrl: PAGE, knownGood: null });
    expect(b.version).toBe('987');
    expect(b.standInFor).toBeUndefined();
  });

  it('a client whose registry table the minifier renamed still looks like a bundle (6.10: `W` became `X`)', async () => {
    const renamed = MINI_BUNDLE.replace(/(?<![\w$.])W\["/g, 'X["');
    expect(renamed).not.toBe(MINI_BUNDLE);
    const f = fakeFetch({ [PAGE]: html(CDN), [CDN]: renamed });
    const b = await loadBundle({ dataDir: tempDir(), fetchText: f.fetchText, pageUrl: PAGE, knownGood: null });
    expect(b.version).toBe('987');
    expect(b.standInFor).toBeUndefined();
  });

  it('a current client that does not look like a bundle, with no build to stand in, is still refused', async () => {
    const dataDir = tempDir();
    const f = fakeFetch({ [PAGE]: html(CDN), [CDN]: '<html>error</html>' });
    await expect(loadBundle({ dataDir, fetchText: f.fetchText, pageUrl: PAGE, knownGood: null })).rejects.toMatchObject({ kind: 'bad-bundle' });
    expect(listCache(dataDir)).toEqual([]);
  });

  it('a current bundle that loads keeps the known-good copy on disk, and is the one used', async () => {
    const dataDir = tempDir();
    mkdirSync(join(dataDir, 'bundle'), { recursive: true });
    writeCache(join(dataDir, 'bundle', cacheName(GOOD_V)), MINI_BUNDLE);
    const other = MINI_BUNDLE + '// current';
    const b = await loadBundle({ dataDir, fetchText: fakeFetch({ [PAGE]: html(CDN), [CDN]: other }).fetchText, pageUrl: PAGE, knownGood });
    expect(b.version).toBe('987');
    expect(b.standInFor).toBeUndefined();
    expect(listCache(dataDir)).toEqual([cacheName('987', other), cacheName(GOOD_V)].sort());
  });

  it('when the version cannot be looked up, a refused cached copy is skipped for one that loads', async () => {
    const dataDir = tempDir();
    mkdirSync(join(dataDir, 'bundle'), { recursive: true });
    writeCache(join(dataDir, 'bundle', cacheName('987', REFUSED)), REFUSED);
    writeCache(join(dataDir, 'bundle', cacheName(GOOD_V)), MINI_BUNDLE);
    utimesSync(join(dataDir, 'bundle', cacheName(GOOD_V)), 1_600_000_000, 1_600_000_000);
    const fetchText = async () => {
      throw new Error('offline');
    };
    const b = await loadBundle({ dataDir, fetchText, pageUrl: PAGE, knownGood });
    expect(b.version).toBe(GOOD_V);
    expect(b.fallback).toBe(true);
  });

  it('the provider keeps a stand-in for an hour before looking the version up again', async () => {
    let now = 1_000_000;
    const f = fakeFetch({ [PAGE]: html(CDN), [CDN]: REFUSED, [GOOD_URL]: MINI_BUNDLE });
    const p = new BundleProvider({ dataDir: tempDir(), fetchText: f.fetchText, pageUrl: PAGE, now: () => now, knownGood });
    expect((await p.get()).version).toBe(GOOD_V);
    now += 30 * 60_000;
    expect((await p.get()).version).toBe(GOOD_V);
    expect(f.calls).toEqual([PAGE, CDN, GOOD_URL]);
    now += 31 * 60_000;
    expect((await p.get()).version).toBe(GOOD_V);
    expect(f.calls).toEqual([PAGE, CDN, GOOD_URL, PAGE]);
  });

  it('pins the client release every encoder is written for (v6.11.0.1, protocol 246)', async () => {
    const { KNOWN_GOOD_BUNDLE } = await import('../../src/protocol/bundle.js');
    expect(KNOWN_GOOD_BUNDLE).toEqual({
      version: '639337824281277863',
      digest: '8662817aaba689ada2efc282929012f3c1183ecb1f288f772cff0fd3738f9fe9',
    });
  });
});

// The owner, 2026-11-17: "I want to fallback gracefully in the future". A pinned release is only right
// until the next client change; the build that last decoded a live board is the better stand-in, and
// how long a stand-in has been decoding (the window war.app leaves for the old protocol) is shown.
describe('the last client build that decoded a live board stands in, and the window is visible', () => {
  const REFUSED = 'var W={};var P={};P.Ya=function(a){return a.MGb()};P.uq=function(a){return a.Og()};' +
    'function Dx(){}W["t.Dx"]=Dx;Dx.Ha=function(a){var e=new Dx;e.small=P.uq(a);e.big=P.Ya(a);return e};';
  const PIN_V = '111';
  const PIN_BODY = MINI_BUNDLE + '// pinned';
  const pin = { version: PIN_V, digest: sha256(PIN_BODY) };
  const PIN_URL = `https://warappcdn.com/js/Release/ujs.js?v=${PIN_V}`;
  const LAST_V = '700';
  const LAST_BODY = MINI_BUNDLE + '// last good';
  const LAST_URL = `https://warappcdn.com/js/Release/ujs.js?v=${LAST_V}`;
  const T0 = Date.UTC(2026, 10, 17, 3, 0, 0);
  const knownGoodFile = (dataDir: string) => join(dataDir, 'bundle', 'known-good.json');
  const standInFile = (dataDir: string) => join(dataDir, 'bundle', 'stand-in.json');

  it('records a build once a live board decodes with it: version, digest and when, in a 0600 file', async () => {
    const dataDir = tempDir();
    const b = await loadBundle({ dataDir, fetchText: fakeFetch({ [PAGE]: html(CDN), [CDN]: MINI_BUNDLE }).fetchText, pageUrl: PAGE, knownGood: pin, now: () => T0 });
    expect(existsSync(knownGoodFile(dataDir))).toBe(false);
    expect(await b.markDecoded()).toBe('recorded');
    const rec = JSON.parse(readFileSync(knownGoodFile(dataDir), 'utf8'));
    expect(rec.builds).toEqual([{ version: '987', digest: sha256(MINI_BUNDLE), verifiedAt: new Date(T0).toISOString() }]);
    if (process.platform !== 'win32') expect(statSync(knownGoodFile(dataDir)).mode & 0o777).toBe(0o600);
    // Once per loaded bundle: later boards add nothing.
    expect(await b.markDecoded()).toBe('unchanged');
  });

  it('keeps the newest few builds, newest first, one entry per build', async () => {
    const { recordKnownGood, readKnownGood, MAX_KNOWN_GOOD } = await import('../../src/protocol/bundle.js');
    const dataDir = tempDir();
    for (let i = 0; i < MAX_KNOWN_GOOD + 2; i++) {
      await recordKnownGood(dataDir, { version: String(100 + i), digest: sha256(String(i)), verifiedAt: new Date(T0 + i).toISOString() });
    }
    await recordKnownGood(dataDir, { version: '102', digest: sha256('2'), verifiedAt: new Date(T0 + 99).toISOString() });
    const builds = await readKnownGood(join(dataDir, 'bundle'));
    expect(Array.isArray(builds) && builds.map((b) => b.version)).toEqual(['102', '104', '103']);
    expect(Array.isArray(builds) && builds.length).toBe(MAX_KNOWN_GOOD);
  });

  it('never overwrites a record it cannot parse', async () => {
    const { recordKnownGood, readKnownGood } = await import('../../src/protocol/bundle.js');
    const dataDir = tempDir();
    mkdirSync(join(dataDir, 'bundle'), { recursive: true });
    writeFileSync(knownGoodFile(dataDir), '{not json');
    expect(await recordKnownGood(dataDir, { version: '1', digest: sha256('x'), verifiedAt: new Date(T0).toISOString() })).toBe('unreadable');
    expect(readFileSync(knownGoodFile(dataDir), 'utf8')).toBe('{not json');
    expect(await readKnownGood(join(dataDir, 'bundle'))).toBe('unreadable');
  });

  it('a refused current client is stood in for by the last build that worked, not the pin', async () => {
    const dataDir = tempDir();
    const { recordKnownGood } = await import('../../src/protocol/bundle.js');
    await recordKnownGood(dataDir, { version: LAST_V, digest: sha256(LAST_BODY), verifiedAt: new Date(T0).toISOString() });
    const f = fakeFetch({ [PAGE]: html(CDN), [CDN]: REFUSED, [LAST_URL]: LAST_BODY, [PIN_URL]: PIN_BODY });
    const b = await loadBundle({ dataDir, fetchText: f.fetchText, pageUrl: PAGE, knownGood: pin, now: () => T0 + 1000 });
    expect(b.version).toBe(LAST_V);
    expect(f.calls).toEqual([PAGE, CDN, LAST_URL]);
    expect(b.report().standIn).toEqual({
      version: LAST_V,
      refusedVersion: '987',
      since: new Date(T0 + 1000).toISOString(),
      reason: expect.stringMatching(/P\.Ya/),
    });
    // The recorded build stays on disk beside the refused copy.
    expect(listCache(dataDir)).toEqual([cacheName('987', REFUSED), cacheName(LAST_V, LAST_BODY)].sort());
  });

  it('skips a recorded build whose download does not match its digest, and falls back to the pin', async () => {
    const dataDir = tempDir();
    const { recordKnownGood } = await import('../../src/protocol/bundle.js');
    await recordKnownGood(dataDir, { version: LAST_V, digest: sha256(LAST_BODY), verifiedAt: new Date(T0).toISOString() });
    const f = fakeFetch({ [PAGE]: html(CDN), [CDN]: REFUSED, [LAST_URL]: LAST_BODY + '// changed', [PIN_URL]: PIN_BODY });
    const b = await loadBundle({ dataDir, fetchText: f.fetchText, pageUrl: PAGE, knownGood: pin, now: () => T0 });
    expect(b.version).toBe(PIN_V);
    expect(b.report().standIn?.version).toBe(PIN_V);
    expect(listCache(dataDir)).not.toContain(cacheName(LAST_V, LAST_BODY + '// changed'));
  });

  it('the window opens when the current client is first refused and keeps that time across loads', async () => {
    const dataDir = tempDir();
    const pages = { [PAGE]: html(CDN), [CDN]: REFUSED, [PIN_URL]: PIN_BODY };
    await loadBundle({ dataDir, fetchText: fakeFetch(pages).fetchText, pageUrl: PAGE, knownGood: pin, now: () => T0 });
    const later = await loadBundle({ dataDir, fetchText: fakeFetch(pages).fetchText, pageUrl: PAGE, knownGood: pin, now: () => T0 + 3_600_000 });
    expect(later.report().standIn?.since).toBe(new Date(T0).toISOString());
    expect(JSON.parse(readFileSync(standInFile(dataDir), 'utf8'))).toMatchObject({ refusedVersion: '987', since: new Date(T0).toISOString() });
  });

  it('a newer refused client restarts the window; a client that loads closes it', async () => {
    const dataDir = tempDir();
    const pages = { [PAGE]: html(CDN), [CDN]: REFUSED, [PIN_URL]: PIN_BODY };
    await loadBundle({ dataDir, fetchText: fakeFetch(pages).fetchText, pageUrl: PAGE, knownGood: pin, now: () => T0 });
    const CDN2 = 'https://warappcdn.com/js/Release/ujs.js?v=988';
    const b2 = await loadBundle({
      dataDir,
      fetchText: fakeFetch({ [PAGE]: html(CDN2), [CDN2]: REFUSED + '//2', [PIN_URL]: PIN_BODY }).fetchText,
      pageUrl: PAGE,
      knownGood: pin,
      now: () => T0 + 5000,
    });
    expect(b2.report().standIn).toMatchObject({ refusedVersion: '988', since: new Date(T0 + 5000).toISOString() });
    const CDN3 = 'https://warappcdn.com/js/Release/ujs.js?v=989';
    const ok = await loadBundle({ dataDir, fetchText: fakeFetch({ [PAGE]: html(CDN3), [CDN3]: MINI_BUNDLE }).fetchText, pageUrl: PAGE, knownGood: pin, now: () => T0 + 9000 });
    expect(ok.report().standIn).toBeUndefined();
    expect(existsSync(standInFile(dataDir))).toBe(false);
  });

  it('a stand-in that decodes a live board refreshes its record', async () => {
    const dataDir = tempDir();
    const b = await loadBundle({ dataDir, fetchText: fakeFetch({ [PAGE]: html(CDN), [CDN]: REFUSED, [PIN_URL]: PIN_BODY }).fetchText, pageUrl: PAGE, knownGood: pin, now: () => T0 });
    expect(await b.markDecoded()).toBe('recorded');
    const rec = JSON.parse(readFileSync(knownGoodFile(dataDir), 'utf8'));
    expect(rec.builds[0]).toMatchObject({ version: PIN_V, digest: pin.digest });
  });

  it('pruning keeps every recorded build on disk', async () => {
    const dataDir = tempDir();
    const { recordKnownGood } = await import('../../src/protocol/bundle.js');
    mkdirSync(join(dataDir, 'bundle'), { recursive: true });
    writeCache(join(dataDir, 'bundle', cacheName(LAST_V, LAST_BODY)), LAST_BODY);
    await recordKnownGood(dataDir, { version: LAST_V, digest: sha256(LAST_BODY), verifiedAt: new Date(T0).toISOString() });
    await loadBundle({ dataDir, fetchText: fakeFetch({ [PAGE]: html(CDN), [CDN]: MINI_BUNDLE }).fetchText, pageUrl: PAGE, knownGood: pin, now: () => T0 });
    expect(listCache(dataDir)).toContain(cacheName(LAST_V, LAST_BODY));
  });
});
