// Overlapping read-modify-writes on one game's store, in one process, must all land (audit 2026-12-01):
// every JSON store reads, changes and writes under its path lock, through a unique temp file.
import { mkdtemp, readdir, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GameOutlook } from '../src/analysis/outlook.js';
import type { BoardState } from '../src/board.js';
import { readChatCursor, updateChatCursor } from '../src/chat-cursor.js';
import { guessSalt, guessSaltPath } from '../src/guess-salt.js';
import { updateJson } from '../src/map-store.js';
import { readFirstMover, writeFirstMover } from '../src/move-order.js';
import { readOutlookLog, recordLoss, recordOutlook, recordResult } from '../src/outlook-log.js';
import { readPickRecord, writeAward, writePickable, writePickList } from '../src/pick-list.js';
import {
  readBoardCache,
  readCachedOrders,
  readExpectedIncome,
  readSeenPlays,
  readSurvival,
  writeBoardCache,
  writeOrdersCache,
  writeSeenPlays,
  writeSurvival,
} from '../src/trend.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'warapp-locks-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const ROUNDS = 25;
const noTemps = async (folder: string) => expect((await readdir(folder)).filter((f) => f.endsWith('.tmp'))).toEqual([]);

describe('updateJson', () => {
  it('runs overlapping updates one after the other, so none is lost, 0600 in a 0700 folder', async () => {
    const path = join(dir, 'store', 'x.json');
    await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        updateJson(path, join(dir, 'store'), (raw) => {
          const list = Array.isArray(raw) ? raw : [];
          return [...list, i];
        }),
      ),
    );
    const kept = JSON.parse(await readFile(path, 'utf8')) as number[];
    expect([...kept].sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, i) => i));
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(join(dir, 'store'))).mode & 0o777).toBe(0o700);
    await noTemps(join(dir, 'store'));
  });

  it('writes nothing when the change returns undefined, and hands an unreadable file over as undefined unless asked to keep it', async () => {
    const folder = join(dir, 's');
    const path = join(folder, 'y.json');
    expect(await updateJson(path, folder, () => undefined)).toBeUndefined();
    await expect(stat(path)).rejects.toThrow();
    await mkdir(folder, { recursive: true });
    await writeFile(path, '{not json');
    expect(await updateJson(path, folder, () => ({ a: 1 }), { keepUnreadable: true })).toBeUndefined();
    expect(await readFile(path, 'utf8')).toBe('{not json');
    let seen: unknown = 'unset';
    expect(await updateJson(path, folder, (raw) => ((seen = raw), { a: 2 }))).toEqual({ a: 2 });
    expect(seen).toBeUndefined();
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ a: 2 });
  });
});

describe('board cache (src/trend.ts)', () => {
  const board = (armies: number): BoardState => ({
    source: 'browser',
    verified: true,
    territories: [{ territoryId: 1, owner: { kind: 'player', playerId: 1001 }, armies }],
  });
  const orders = { deploys: [{ territoryId: 1, armies: 3 }], moves: [] };

  it('a board, orders, a survival store and seen plays written together on one game all land', async () => {
    for (let r = 0; r < ROUNDS; r++) {
      const game = 9000 + r;
      await writeBoardCache(dir, game, 1001, 4, board(4));
      const ok = await Promise.all([
        writeBoardCache(dir, game, 1001, 5, board(5), 12),
        writeOrdersCache(dir, game, 1001, 4, orders),
        writeSurvival(dir, game, 1001, 5, {
          estimates: new Map([[2002, 7]]),
          tripwires: [{ player: 2002, since: 3, until: 6, kind: 'capture', territory: 1, observed: 9, allowed: 5, implied: 4 }],
        }),
        writeSeenPlays(dir, game, 1001, 4, [2002]),
      ]);
      expect(ok).toEqual([true, true, true, true]);
      expect((await readBoardCache(dir, game, 1001, 5))?.territories[0]?.armies).toBe(5);
      expect((await readBoardCache(dir, game, 1001, 4))?.territories[0]?.armies).toBe(4);
      expect(await readExpectedIncome(dir, game, 1001, 5)).toBe(12);
      expect((await readCachedOrders(dir, game, 1001)).get(4)).toEqual(orders);
      const survival = await readSurvival(dir, game, 1001);
      expect(survival.estimates.get(5)?.get(2002)).toBe(7);
      expect(survival.tripwires).toHaveLength(1);
      expect((await readSeenPlays(dir, game, 1001)).get(4)).toEqual([2002]);
    }
    await noTemps(join(dir, 'boards'));
  });
});

describe('pick list (src/pick-list.ts)', () => {
  it('a list, the pickable territories and the award written together all land', async () => {
    for (let r = 0; r < ROUNDS; r++) {
      const game = 8000 + r;
      await writePickList(dir, game, 1001, [3, 1, 2]);
      const ok = await Promise.all([
        writePickable(dir, game, 1001, [1, 2, 3, 4], [[9, 2]]),
        writeAward(dir, game, 1001, null),
      ]);
      expect(ok).toEqual([true, true]);
      const kept = await readPickRecord(dir, game, 1001);
      expect(kept?.list).toEqual([3, 1, 2]);
      expect(kept?.pickable).toEqual([1, 2, 3, 4]);
      expect(kept?.neutrals).toEqual([[9, 2]]);
      expect(kept?.award).toBeNull();
    }
    await noTemps(join(dir, 'picks'));
  });
});

describe('move order (src/move-order.ts)', () => {
  it('writes overlapping on one game leave one whole file and no temp behind', async () => {
    const seen = Array.from({ length: 20 }, (_, i) => ({ turn: i + 1, firstMover: 'me' as const, source: 'explicit' as const }));
    expect(await Promise.all(seen.map((s) => writeFirstMover(dir, 7001, 1001, s)))).toEqual(seen.map(() => true));
    const kept = await readFirstMover(dir, 7001, 1001);
    expect(kept && seen.some((s) => s.turn === kept.turn)).toBe(true);
    await noTemps(join(dir, 'move-order'));
  });
});

describe('outlook log (src/outlook-log.ts)', () => {
  const outlook = (turn: number): GameOutlook => ({
    state: 'even',
    heldTurns: 1,
    k: 3,
    threshold: 2.4,
    basis: `Turn ${turn}.`,
    turns: [{ turn, mine: 40, strongest: { playerId: 2001, low: 20, high: null }, ratio: { low: 0, high: 2 }, changed: 0, state: 'even' }],
  });

  it('a turn, the result and the loss recorded together all land', async () => {
    for (let r = 0; r < ROUNDS; r++) {
      const game = 7000 + r;
      await recordOutlook(dir, game, 1001, outlook(3));
      const [, won, lost] = await Promise.all([
        recordOutlook(dir, game, 1001, outlook(4)),
        recordResult(dir, game, 1001, 'Eliminated'),
        recordLoss(dir, game, 1001, { kind: 'surrendered' } as never),
      ]);
      expect([won, lost]).toEqual([true, true]);
      const log = await readOutlookLog(dir, game, 1001);
      expect(Object.keys(log?.turns ?? {})).toEqual(['3', '4']);
      expect(log?.result).toBe('Eliminated');
      expect(log?.loss).toEqual({ kind: 'surrendered' });
    }
    await noTemps(join(dir, 'outlook'));
  });
});

describe('chat cursor (src/chat-cursor.ts)', () => {
  it('marks on different channels made together all land', async () => {
    for (let r = 0; r < ROUNDS; r++) {
      const game = 6000 + r;
      const ok = await Promise.all(
        (['public', 'team', 'private'] as const).map((ch, i) =>
          updateChatCursor(dir, game, 1001, (c) => ({ ...c, channels: { ...c.channels, [ch]: { seen: i + 1 } } })),
        ),
      );
      expect(ok).toEqual([true, true, true]);
      expect((await readChatCursor(dir, game, 1001))?.channels).toEqual({ public: { seen: 1 }, team: { seen: 2 }, private: { seen: 3 } });
    }
    await noTemps(join(dir, 'chat'));
  });
});

describe('guess salt (src/guess-salt.ts)', () => {
  it('is created once when asked for together: every caller gets the salt kept on disk', async () => {
    for (let r = 0; r < ROUNDS; r++) {
      const d = join(dir, `d${r}`);
      const salts = await Promise.all(Array.from({ length: 6 }, () => guessSalt(d)));
      const kept = (await readFile(guessSaltPath(d), 'utf8')).trim();
      expect(new Set(salts)).toEqual(new Set([kept]));
      await noTemps(d);
    }
  });

  it('falls back to the process salt, the same for callers asking together, when it cannot be kept', async () => {
    const blocked = join(dir, 'file');
    await writeFile(blocked, 'not a folder');
    const salts = await Promise.all(Array.from({ length: 3 }, () => guessSalt(join(blocked, 'data'))));
    expect(new Set(salts).size).toBe(1);
    expect(salts[0]).toBe(await guessSalt(undefined));
  });
});
