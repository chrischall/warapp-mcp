// #732: the JSON stores that wrote through their own temp-file-and-rename now write through `writeJsonAtomic`
// (src/map-store.ts). Each keeps its rules: the file 0600 in a 0700 folder, no temp file left behind, a store
// that never threw still never throws, and `writeStoredMap` writes under the path lock its sibling takes.
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fogHistoryDir, fogHistoryPath, mergeFogHistory } from '../src/fog-history.js';
import { mapStorePath, mapsDir, readStoredMap, writeStoredMap } from '../src/map-store.js';
import type { GameMap } from '../src/normalize.js';
import { withPathLock } from '../src/path-lock.js';
import { ZERO_COUNTS } from '../src/analysis/player-record.js';
import { playerRecordPath, readPlayerRecord, updatePlayerRecord } from '../src/player-record-store.js';
import { relationsDir, relationsPath, writeLedger } from '../src/relations-store.js';
import { bonusAttemptsDir, writeBonusAttempts } from '../src/bonus-attempt-store.js';
import { siegeDir, writeSiegeMemory } from '../src/siege-store.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'warapp-writers-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const mode = async (p: string) => (await stat(p)).mode & 0o777;
const noTemps = async (folder: string) => expect((await readdir(folder)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
const privateFile = async (path: string) => {
  expect(await mode(path)).toBe(0o600);
  expect(await mode(dirname(path))).toBe(0o700);
  await noTemps(dirname(path));
};

const MAP: GameMap = {
  id: 77,
  name: 'Test Map',
  territories: [
    { id: 1, name: 'A', connectedTo: [2] },
    { id: 2, name: 'B', connectedTo: [1] },
  ],
  bonuses: [],
  distributionModes: [],
} as unknown as GameMap;

describe('writeStoredMap', () => {
  it('waits for the path lock its sibling writeStoredModeTerritories takes', async () => {
    let release!: () => void;
    const held = withPathLock(mapStorePath(dir, MAP.id), () => new Promise<void>((r) => (release = r)));
    const write = writeStoredMap(dir, MAP);
    await new Promise((r) => setTimeout(r, 20));
    await expect(readFile(mapStorePath(dir, MAP.id))).rejects.toThrow();
    release();
    await held;
    expect(await write).toBe(true);
    expect((await readStoredMap(dir, MAP.id))?.id).toBe(MAP.id);
    await privateFile(mapStorePath(dir, MAP.id));
  });

  it('still never throws: an unwritable folder is false', async () => {
    await writeFile(mapsDir(dir), 'a file where the folder goes');
    expect(await writeStoredMap(dir, MAP)).toBe(false);
  });
});

describe('the stores moved onto writeJsonAtomic', () => {
  it('fog history: 0600 in a 0700 folder, no temp left; an unwritable folder is false, never a throw', async () => {
    expect(await mergeFogHistory(dir, 9, 1001, { start: [[1, 1, 123456, 5]], turns: { '1': [] } })).toBe(true);
    await privateFile(fogHistoryPath(dir, 9, 1001));
    await rm(fogHistoryDir(dir), { recursive: true });
    await writeFile(fogHistoryDir(dir), 'x');
    expect(await mergeFogHistory(dir, 9, 1001, { start: [[1, 1, 123456, 5]], turns: { '1': [] } })).toBe(false);
  });

  it('player record: 0600 in a 0700 folder; an unparseable file is never overwritten', async () => {
    expect(await updatePlayerRecord(dir, 1001, () => ({ delta: { ...ZERO_COUNTS }, entries: [] }), {})).toBe('updated');
    await privateFile(playerRecordPath(dir));
    await writeFile(playerRecordPath(dir), '{ not json');
    expect(await updatePlayerRecord(dir, 1001, () => ({ delta: { ...ZERO_COUNTS }, entries: [] }), {})).toBe('failed');
    expect(await readFile(playerRecordPath(dir), 'utf8')).toBe('{ not json');
    expect(await readPlayerRecord(dir, 1001, {})).toBe('unreadable');
  });

  it('relations ledger: 0600 in a 0700 folder; an unwritable folder is false', async () => {
    const ledger = { version: 1, gameId: 9, playerId: 1001, agreements: [], usage: {} } as never;
    expect(await writeLedger(dir, ledger)).toBe(true);
    await privateFile(relationsPath(dir, 9, 1001));
    await rm(relationsDir(dir), { recursive: true });
    await writeFile(relationsDir(dir), 'x');
    expect(await writeLedger(dir, ledger)).toBe(false);
  });

  it('siege and bonus-attempt memory: 0600 in a 0700 folder; an unwritable folder is false', async () => {
    expect(await writeSiegeMemory(dir, 9, 1001, { target: 5, turns: [] })).toBe(true);
    expect(await writeBonusAttempts(dir, 9, 1001, { bonuses: [] })).toBe(true);
    for (const folder of [siegeDir(dir), bonusAttemptsDir(dir)]) {
      const [file] = await readdir(folder);
      await privateFile(join(folder, file!));
      await rm(folder, { recursive: true });
      await mkdir(dirname(folder), { recursive: true });
      await writeFile(folder, 'x');
    }
    expect(await writeSiegeMemory(dir, 9, 1001, { target: 5, turns: [] })).toBe(false);
    expect(await writeBonusAttempts(dir, 9, 1001, { bonuses: [] })).toBe(false);
  });
});
