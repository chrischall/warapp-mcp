// The big per-game files (decision logs, board caches) are stored brotli-packed under their old names.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decisionLogOwner, listDecisionLogs, MAX_DECISION_BYTES, packDecisionLogs, pruneDecisionLogs, readDecisionLog, updateDecisionLog } from '../src/decision-log.js';
import { isPacked, packExisting, packText, PACK_MIN_BYTES, readHead, unpackBytes } from '../src/packed-file.js';
import { collectExport } from '../src/state-bundle.js';
import { boardCachePath, readCachedPlayer } from '../src/trend.js';

const ME = 4412345677;
const temp = () => mkdtempSync(join(tmpdir(), 'warapp-packed-'));
const log = (gameId: number, status = 'finished', turns = 60) =>
  JSON.stringify({
    version: 1,
    gameId,
    playerId: ME,
    status,
    turns: Object.fromEntries(Array.from({ length: turns }, (_, i) => [String(i + 1), { turn: i + 1, note: `turn ${i + 1} deploy attack hold expand`, board: { kind: 'full', source: 'live', verified: true, territories: [{ id: i, armies: i * 3 }] } }])),
  });
function seed(dir: string, sub: string, gameId: number, body: string, at = 1_700_000_000): string {
  mkdirSync(join(dir, sub), { recursive: true });
  const path = join(dir, sub, `${gameId}.json`);
  writeFileSync(path, body);
  utimesSync(path, at, at);
  return path;
}

describe('the packed file format', () => {
  it('gives back the exact text, is much smaller, and leaves the header readable from the first bytes', async () => {
    const text = log(5);
    const packed = await packText(text);
    expect(isPacked(packed)).toBe(true);
    expect(packed.length).toBeLessThan(text.length / 5);
    expect(unpackBytes(packed).toString('utf8')).toBe(text);
    const path = seed(temp(), 'x', 5, '');
    writeFileSync(path, packed);
    expect(await readHead(path, 512)).toBe(text.slice(0, text.indexOf('"turns":') + '"turns":'.length));
  });

  it('leaves small text and text without a header plain, and reads any plain file as it is', async () => {
    expect((await packText('{"a":1}')).toString()).toBe('{"a":1}');
    const noHeader = JSON.stringify({ a: 'x'.repeat(PACK_MIN_BYTES) });
    expect((await packText(noHeader)).toString()).toBe(noHeader);
    expect(unpackBytes(Buffer.from('{ not json')).toString()).toBe('{ not json');
  });

  it('a damaged packed file throws rather than giving back part of the text', async () => {
    const packed = await packText(log(5));
    expect(() => unpackBytes(packed.subarray(0, packed.length - 20))).toThrow();
  });

  it('packs an existing file in place with its time kept, once', async () => {
    const path = seed(temp(), 'x', 5, log(5));
    const { mtimeMs } = statSync(path);
    expect(await packExisting(path)).toBe('packed');
    expect(statSync(path).mtimeMs).toBe(mtimeMs);
    expect(unpackBytes(readFileSync(path)).toString()).toBe(log(5));
    expect(await packExisting(path)).toBe('unchanged');
    expect(await packExisting(`${path}.gone`)).toBe('failed');
  });
});

describe('decision logs', () => {
  it('are written packed and read back whole; listing and the owner read the head only', async () => {
    const dir = temp();
    const turns = JSON.parse(log(7)).turns;
    expect(await updateDecisionLog(dir, 7, ME, (l) => ({ ...l, turns }), { mode: 'on' })).toBe(true);
    const path = join(dir, 'decisions', '7.json');
    expect(isPacked(readFileSync(path))).toBe(true);
    expect(Object.keys((await readDecisionLog(dir, 7, ME))!.turns)).toHaveLength(60);
    expect(await decisionLogOwner(path, 7)).toBe(ME);
    expect(await listDecisionLogs(dir)).toMatchObject([{ gameId: 7, playerId: ME, status: 'active', bytes: statSync(path).size }]);
  });

  it('written before this change are packed after the next write, none lost, the newest order kept', async () => {
    const dir = temp();
    for (let g = 1; g <= 5; g++) seed(dir, 'decisions', g, log(g), 1_700_000_000 + g);
    const raw = 5 * log(1).length;
    await updateDecisionLog(dir, 9, ME, (l) => ({ ...l, turns: JSON.parse(log(9)).turns }), { mode: 'on', caps: { maxBytes: raw / 2 } });
    const all = await listDecisionLogs(dir);
    // Plain they were over the cap; packed first, they fit, so the prune deletes nothing.
    expect(all.map((l) => l.gameId)).toEqual([1, 2, 3, 4, 5, 9]);
    for (let g = 1; g <= 5; g++) expect(unpackBytes(readFileSync(join(dir, 'decisions', `${g}.json`))).toString()).toBe(log(g));
    expect(all[0]!.mtimeMs).toBeLessThan(all[1]!.mtimeMs);
  });

  it('a file that is not a log of ours is left exactly as it is', async () => {
    const dir = temp();
    const other = `{ not json ${'x'.repeat(PACK_MIN_BYTES)}"turns":`;
    const path = seed(dir, 'decisions', 3, other);
    expect(await packDecisionLogs(dir)).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe(other);
  });

  it('over the cap, the oldest finished go and the recent and running ones stay', async () => {
    const dir = temp();
    seed(dir, 'decisions', 1, log(1, 'active'), 1);
    for (let g = 2; g <= 5; g++) seed(dir, 'decisions', g, log(g), g);
    await packDecisionLogs(dir);
    const one = (await listDecisionLogs(dir))[1]!.bytes;
    expect(await pruneDecisionLogs(dir, { maxBytes: one * 3.5 })).toEqual([2, 3]);
    expect((await listDecisionLogs(dir)).map((l) => l.gameId)).toEqual([1, 4, 5]);
  });

  it('the cap leaves the host room: well under its 256 MiB snapshot limit', () => {
    expect(MAX_DECISION_BYTES).toBeLessThanOrEqual(64 * 1024 * 1024);
  });
});

describe('the other readers of these files', () => {
  it('an export carries them as plain JSON, so any version can import it', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'relations'), { recursive: true });
    writeFileSync(join(dir, 'relations', 'players.salt'), 'a'.repeat(32));
    seed(dir, 'decisions', 7, log(7));
    await packDecisionLogs(dir);
    const r = await collectExport(dir, { account: ME });
    expect(r.files.find((f) => f.path === 'decisions/7.json')!.bytes.toString()).toBe(log(7));
  });

  it('a packed board cache still names its player', async () => {
    const dir = temp();
    const path = seed(dir, 'boards', 7, '');
    writeFileSync(path, await packText(log(7)));
    expect(boardCachePath(dir, 7)).toBe(path);
    expect(await readCachedPlayer(dir, 7)).toBe(ME);
    expect(readdirSync(join(dir, 'boards'))).toEqual(['7.json']);
  });
});
