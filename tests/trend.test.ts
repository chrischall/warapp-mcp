import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BoardState } from '../src/board.js';
import type { Player } from '../src/normalize.js';
import {
  BOARD_CACHE_MAX_AGE_MS,
  boardCachePath,
  boardFromHistory,
  CACHED_TURNS,
  SURVIVAL_TURNS,
  readBoardCache,
  readBoardHistory,
  readCachedOrders,
  readExpectedIncome,
  readSeenPlays,
  readSurvival,
  writeBoardCache,
  writeSeenPlays,
  writeSurvival,
  writeOrdersCache,
  dropOrdersCache,
} from '../src/trend.js';

// Synthetic GameFeed ids: the in-game id wrapped in two check digits each end.
const ANN = { id: 3312345644, name: 'Ann' } as Player;
const BOB = { id: 7176543229, name: 'Bob' } as Player;
const PLAYERS = [ANN, BOB];

const standing = (bobArmies: number) => [
  { terrID: '1', ownedBy: String(ANN.id), armies: '5', fogLevel: 'Visible' },
  { terrID: '2', ownedBy: '765432', armies: String(bobArmies), fogLevel: 'Visible' },
  { terrID: '3', ownedBy: 'Neutral', armies: '2', fogLevel: 'Fogged' },
];

describe('boardFromHistory', () => {
  it('picks the standing after the requested number of completed turns, in an array of turns', () => {
    const b = boardFromHistory([{ turn: 0, standing: standing(1) }, { turn: 1, standing: standing(3) }], 1, PLAYERS)!;
    expect(b.verified).toBe(false);
    // An in-game owner id is mapped to its GameFeed player id; a GameFeed id stays.
    expect(b.territories).toEqual([
      { territoryId: 1, owner: { kind: 'player', playerId: ANN.id }, armies: 5, fogLevel: 'Visible' },
      { territoryId: 2, owner: { kind: 'player', playerId: BOB.id }, armies: 3, fogLevel: 'Visible' },
      { territoryId: 3, owner: { kind: 'unknown' }, armies: null, fogLevel: 'Fogged' },
    ]);
  });

  it('reads positions, `turns` wrappers and turn-numbered keys', () => {
    const army = (b: BoardState | undefined) => b?.territories.find((t) => t.territoryId === 2)?.armies;
    expect(army(boardFromHistory([standing(1), standing(4)], 1, PLAYERS))).toBe(4);
    expect(army(boardFromHistory({ turns: [standing(1), { standing: standing(6) }] }, 1, PLAYERS))).toBe(6);
    expect(army(boardFromHistory({ turn0: { standing: standing(1) }, turn1: { standing: standing(7) } }, 1, PLAYERS))).toBe(7);
    expect(army(boardFromHistory({ standing2: standing(8), note: 'x' }, 2, PLAYERS))).toBe(8);
    // An owner id belonging to nobody known stays as sent.
    const odd = boardFromHistory([[{ terrID: 2, ownedBy: 99, armies: 1 }]], 0, PLAYERS)!;
    expect(odd.territories[0]!.owner).toEqual({ kind: 'player', playerId: 99 });
  });

  it('is undefined, never a throw, when the turn is missing or the payload is unusable', () => {
    for (const h of [undefined, null, 'x', 42, [], {}, [standing(1)], { turn5: 'nope' }, [[{}]]])
      expect(boardFromHistory(h, 1, PLAYERS)).toBeUndefined();
    const hostile = {};
    Object.defineProperty(hostile, 'turns', {
      get() {
        throw new Error('boom');
      },
    });
    expect(boardFromHistory(hostile, 1, PLAYERS)).toBeUndefined();
  });
});

describe('board cache', () => {
  const board: BoardState = {
    source: 'browser',
    verified: true,
    territories: [
      { territoryId: 1, owner: { kind: 'player', playerId: ANN.id }, armies: 5 },
      { territoryId: 3, owner: { kind: 'unknown' }, armies: null, fogLevel: 'Fogged' },
    ],
  };
  it('prunes the cached boards of games not planned for a long while (#131)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    mkdirSync(join(dir, 'boards'), { recursive: true });
    const old = boardCachePath(dir, 7);
    const recent = boardCachePath(dir, 8);
    writeFileSync(old, '{}');
    writeFileSync(recent, '{}');
    writeFileSync(join(dir, 'boards', 'notes.txt'), 'keep');
    const longAgo = (Date.now() - BOARD_CACHE_MAX_AGE_MS - 86_400_000) / 1000;
    utimesSync(old, longAgo, longAgo);
    expect(await writeBoardCache(dir, 42, ANN.id, 3, board)).toBe(true);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(recent)).toBe(true);
    expect(existsSync(boardCachePath(dir, 42))).toBe(true);
    expect(existsSync(join(dir, 'boards', 'notes.txt'))).toBe(true);
  });


  it('round-trips the board for the same game, player and turn only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    expect(await writeBoardCache(dir, 42, ANN.id, 3, board)).toBe(true);
    expect(JSON.parse(readFileSync(boardCachePath(dir, 42), 'utf8'))).toEqual({
      gameId: 42,
      playerId: ANN.id,
      turns: { '3': board },
    });
    expect(await readBoardCache(dir, 42, ANN.id, 3)).toEqual(board);
    expect(await readBoardCache(dir, 42, ANN.id, 2)).toBeUndefined();
    expect(await readBoardCache(dir, 42, BOB.id, 3)).toBeUndefined();
    expect(await readBoardCache(dir, 43, ANN.id, 3)).toBeUndefined();
  });

  it("never keeps a turn's teammate orders (C1): they are this turn's entries, not the board", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    const team = { ...board, teammateOrders: [{ playerId: BOB.id, orders: null, picks: [3] }] };
    expect(await writeBoardCache(dir, 42, ANN.id, 3, team)).toBe(true);
    expect(JSON.parse(readFileSync(boardCachePath(dir, 42), 'utf8')).turns['3']).toEqual(board);
  });

  it(`keeps the newest ${CACHED_TURNS} turns, so opponent tracking has a history and re-planning a turn still finds the one before it`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    const at = (armies: number): BoardState => ({
      ...board,
      territories: [{ territoryId: 1, owner: { kind: 'player', playerId: ANN.id }, armies }],
    });
    await writeBoardCache(dir, 42, ANN.id, 3, at(3));
    await writeBoardCache(dir, 42, ANN.id, 4, at(4));
    await writeBoardCache(dir, 42, ANN.id, 4, at(44)); // turn 4 planned again
    expect(await readBoardCache(dir, 42, ANN.id, 3)).toEqual(at(3));
    expect(await readBoardCache(dir, 42, ANN.id, 4)).toEqual(at(44));
    for (let t = 5; t <= CACHED_TURNS + 3; t++) await writeBoardCache(dir, 42, ANN.id, t, at(t));
    // Turns 3 … CACHED_TURNS + 3: the oldest one is dropped.
    expect(await readBoardCache(dir, 42, ANN.id, 3)).toBeUndefined();
    expect(await readBoardCache(dir, 42, ANN.id, 4)).toEqual(at(44));
    expect(Object.keys((JSON.parse(readFileSync(boardCachePath(dir, 42), 'utf8')) as { turns: object }).turns)).toEqual(
      Array.from({ length: CACHED_TURNS }, (_, i) => String(i + 4)),
    );
    // Another player's plan replaces the file rather than mixing two views.
    await writeBoardCache(dir, 42, BOB.id, 5, at(9));
    expect(await readBoardCache(dir, 42, ANN.id, 4)).toBeUndefined();
    expect(await readBoardCache(dir, 42, BOB.id, 5)).toEqual(at(9));
  });

  it('reads the whole cached history, oldest first, below a turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    const at = (armies: number): BoardState => ({
      ...board,
      territories: [{ territoryId: 1, owner: { kind: 'player', playerId: ANN.id }, armies }],
    });
    expect(await readBoardHistory(dir, 42, ANN.id)).toEqual([]);
    for (const t of [3, 4, 5]) await writeBoardCache(dir, 42, ANN.id, t, at(t));
    expect(await readBoardHistory(dir, 42, ANN.id)).toEqual([
      { turn: 3, board: at(3) },
      { turn: 4, board: at(4) },
      { turn: 5, board: at(5) },
    ]);
    expect((await readBoardHistory(dir, 42, ANN.id, 5)).map((b) => b.turn)).toEqual([3, 4]);
    expect(await readBoardHistory(dir, 42, BOB.id)).toEqual([]);
    mkdirSync(join(dir, 'boards'), { recursive: true });
    writeFileSync(boardCachePath(dir, 9), 'not json');
    expect(await readBoardHistory(dir, 9, ANN.id)).toEqual([]);
  });

  it('reads a single-board cache from before turns were kept', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    mkdirSync(join(dir, 'boards'));
    writeFileSync(boardCachePath(dir, 7), JSON.stringify({ gameId: 7, playerId: ANN.id, turn: 2, board }));
    expect(await readBoardCache(dir, 7, ANN.id, 2)).toEqual(board);
    expect(await readBoardCache(dir, 7, ANN.id, 1)).toBeUndefined();
    await writeBoardCache(dir, 7, ANN.id, 3, board);
    expect(await readBoardCache(dir, 7, ANN.id, 2)).toEqual(board);
    expect(await readBoardCache(dir, 7, ANN.id, 3)).toEqual(board);
  });

  it('reads loosely and never throws on a damaged file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    mkdirSync(join(dir, 'boards'));
    writeFileSync(boardCachePath(dir, 1), 'not json');
    expect(await readBoardCache(dir, 1, ANN.id, 1)).toBeUndefined();
    writeFileSync(boardCachePath(dir, 4), JSON.stringify({ gameId: 4, playerId: ANN.id }));
    expect(await readBoardCache(dir, 4, ANN.id, 1)).toBeUndefined();
    writeFileSync(boardCachePath(dir, 2), JSON.stringify({ gameId: 2, playerId: ANN.id, turn: 1, board: { territories: 'x' } }));
    expect(await readBoardCache(dir, 2, ANN.id, 1)).toBeUndefined();
    writeFileSync(
      boardCachePath(dir, 3),
      JSON.stringify({
        gameId: 3,
        playerId: ANN.id,
        turn: 1,
        board: { source: 'gamefeed', territories: [{ territoryId: 1, owner: { kind: 'neutral' }, armies: 2 }, { bad: true }] },
      }),
    );
    expect(await readBoardCache(dir, 3, ANN.id, 1)).toEqual({
      source: 'gamefeed',
      verified: false,
      territories: [{ territoryId: 1, owner: { kind: 'neutral' }, armies: 2 }],
    });
  });

  it('a failed write reports false instead of throwing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    writeFileSync(join(dir, 'boards'), 'a file where the directory should be');
    expect(await writeBoardCache(dir, 1, ANN.id, 1, board)).toBe(false);
  });
});

describe('orders cache (#119: my own orders as measurements)', () => {
  const board: BoardState = {
    source: 'browser',
    verified: true,
    territories: [{ territoryId: 1, owner: { kind: 'player', playerId: ANN.id }, armies: 5 }],
  };
  const orders = (armies: number) => ({
    deploys: [{ territoryId: 1, armies }],
    moves: [{ from: 1, to: 2, armies: armies + 1 }],
  });

  it('keeps the orders I sent by turn beside the boards, and a board write keeps them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    expect(await readCachedOrders(dir, 42, ANN.id)).toEqual(new Map());
    await writeBoardCache(dir, 42, ANN.id, 3, board);
    expect(await writeOrdersCache(dir, 42, ANN.id, 3, orders(3))).toBe(true);
    await writeBoardCache(dir, 42, ANN.id, 4, board);
    expect(await writeOrdersCache(dir, 42, ANN.id, 4, orders(4))).toBe(true);
    // Sent again for the same turn (uncommitted and re-sent): the newest wins.
    await writeOrdersCache(dir, 42, ANN.id, 4, orders(40));
    expect(await readCachedOrders(dir, 42, ANN.id)).toEqual(new Map([[3, orders(3)], [4, orders(40)]]));
    // The boards are untouched by an orders write.
    expect(await readBoardCache(dir, 42, ANN.id, 3)).toEqual(board);
    expect(await readBoardCache(dir, 42, ANN.id, 4)).toEqual(board);
    // Another player's view replaces the file, orders included; another game sees none.
    expect(await readCachedOrders(dir, 42, BOB.id)).toEqual(new Map());
    expect(await readCachedOrders(dir, 43, ANN.id)).toEqual(new Map());
    await writeBoardCache(dir, 42, BOB.id, 5, board);
    expect(await readCachedOrders(dir, 42, ANN.id)).toEqual(new Map());
  });

  it('keeps every move sent with its mode (B4), and reads it loosely', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    const sent = [{ from: 1, to: 2, transferOnly: true as const }, { from: 1, to: 3 }];
    await writeOrdersCache(dir, 42, ANN.id, 3, { ...orders(3), sent });
    expect((await readCachedOrders(dir, 42, ANN.id)).get(3)).toEqual({ ...orders(3), sent });
    writeFileSync(
      boardCachePath(dir, 42),
      JSON.stringify({ gameId: 42, playerId: ANN.id, turns: {}, orders: { '3': { ...orders(3), sent: [{ from: 1, to: 2, transferOnly: 'yes' }, { from: 'x', to: 2 }, null] } } }),
    );
    expect((await readCachedOrders(dir, 42, ANN.id)).get(3)).toEqual({ ...orders(3), sent: [{ from: 1, to: 2 }] });
  });

  it('keeps the card plays sent with the territories they touch, and reads them loosely (profiles A1)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    const cards = [{ card: 'Airlift', from: 1, to: 2, armies: 5 }, { card: 'Gift', target: 3 }, { card: 'Reinforcement' }];
    await writeOrdersCache(dir, 42, ANN.id, 3, { ...orders(3), cards });
    expect((await readCachedOrders(dir, 42, ANN.id)).get(3)).toEqual({ ...orders(3), cards });
    // None played is kept as none, not as unknown.
    await writeOrdersCache(dir, 42, ANN.id, 4, { ...orders(4), cards: [] });
    expect((await readCachedOrders(dir, 42, ANN.id)).get(4)).toEqual({ ...orders(4), cards: [] });
    writeFileSync(
      boardCachePath(dir, 42),
      JSON.stringify({ gameId: 42, playerId: ANN.id, turns: {}, orders: { '3': { ...orders(3), cards: [{ card: 'Gift', target: 'x' }, { card: 7 }, null, { card: 'Airlift', from: 1, to: 2, armies: 'x' }] } } }),
    );
    expect((await readCachedOrders(dir, 42, ANN.id)).get(3)).toEqual({ ...orders(3), cards: [{ card: 'Gift' }, { card: 'Airlift', from: 1, to: 2 }] });
  });

  it('drops one turn\'s orders (an uncommit), keeping the other turns and the boards', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    await writeBoardCache(dir, 42, ANN.id, 4, board);
    await writeOrdersCache(dir, 42, ANN.id, 3, orders(3));
    await writeOrdersCache(dir, 42, ANN.id, 4, orders(4));
    expect(await dropOrdersCache(dir, 42, ANN.id, 4)).toBe(true);
    expect(await readCachedOrders(dir, 42, ANN.id)).toEqual(new Map([[3, orders(3)]]));
    expect(await readBoardCache(dir, 42, ANN.id, 4)).toEqual(board);
    // Nothing cached for that turn, game or player: nothing to drop, and no file is written.
    expect(await dropOrdersCache(dir, 42, ANN.id, 9)).toBe(true);
    expect(await dropOrdersCache(dir, 43, ANN.id, 4)).toBe(true);
    expect(existsSync(boardCachePath(dir, 43))).toBe(false);
    expect(await dropOrdersCache(dir, 42, BOB.id, 3)).toBe(true);
    expect(await readCachedOrders(dir, 42, ANN.id)).toEqual(new Map([[3, orders(3)]]));
  });

  it(`keeps the newest ${CACHED_TURNS} turns of orders`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    for (let t = 1; t <= CACHED_TURNS + 2; t++) await writeOrdersCache(dir, 42, ANN.id, t, orders(t));
    expect([...(await readCachedOrders(dir, 42, ANN.id)).keys()]).toEqual(
      Array.from({ length: CACHED_TURNS }, (_, i) => i + 3),
    );
  });

  it('reads loosely and never throws: unusable orders and entries are dropped', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    mkdirSync(join(dir, 'boards'));
    writeFileSync(
      boardCachePath(dir, 5),
      JSON.stringify({
        gameId: 5,
        playerId: ANN.id,
        turns: {},
        orders: {
          '2': { deploys: [{ territoryId: 1, armies: 2 }, { territoryId: 'x' }], moves: [{ from: 1, to: 2, armies: 3 }, null] },
          '3': 'nope',
          x: { deploys: [], moves: [] },
        },
      }),
    );
    expect(await readCachedOrders(dir, 5, ANN.id)).toEqual(
      new Map([[2, { deploys: [{ territoryId: 1, armies: 2 }], moves: [{ from: 1, to: 2, armies: 3 }] }]]),
    );
    writeFileSync(boardCachePath(dir, 6), 'not json');
    expect(await readCachedOrders(dir, 6, ANN.id)).toEqual(new Map());
    writeFileSync(join(dir, 'blocked'), 'a file');
    expect(await writeOrdersCache(join(dir, 'blocked'), 1, ANN.id, 1, orders(1))).toBe(false);
  });
});

describe('expected next income (#194)', () => {
  const board: BoardState = {
    source: 'browser',
    verified: true,
    territories: [{ territoryId: 1, owner: { kind: 'player', playerId: ANN.id }, armies: 5 }],
  };

  it('keeps the plan\'s expected next income per turn beside the board; the newest plan of a turn wins', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    expect(await readExpectedIncome(dir, 42, ANN.id, 3)).toBeUndefined();
    await writeBoardCache(dir, 42, ANN.id, 3, board, 9);
    await writeBoardCache(dir, 42, ANN.id, 3, board, 11);
    await writeBoardCache(dir, 42, ANN.id, 4, board, 12);
    expect(await readExpectedIncome(dir, 42, ANN.id, 3)).toBe(11);
    expect(await readExpectedIncome(dir, 42, ANN.id, 4)).toBe(12);
    expect(await readExpectedIncome(dir, 42, ANN.id, 5)).toBeUndefined();
    // A board write without a figure (a tracked turn) keeps the figures already kept.
    await writeBoardCache(dir, 42, ANN.id, 5, board);
    expect(await readExpectedIncome(dir, 42, ANN.id, 4)).toBe(12);
    // Orders writes and drops keep them too.
    await writeOrdersCache(dir, 42, ANN.id, 4, { deploys: [], moves: [] });
    await dropOrdersCache(dir, 42, ANN.id, 4);
    expect(await readExpectedIncome(dir, 42, ANN.id, 4)).toBe(12);
    // Another player's view or game sees none.
    expect(await readExpectedIncome(dir, 42, BOB.id, 4)).toBeUndefined();
    expect(await readExpectedIncome(dir, 43, ANN.id, 4)).toBeUndefined();
  });

  it('keeps only the newest turns, and reads loosely', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    for (let t = 1; t <= CACHED_TURNS + 2; t++) await writeBoardCache(dir, 42, ANN.id, t, board, t * 2);
    expect(await readExpectedIncome(dir, 42, ANN.id, 1)).toBeUndefined();
    expect(await readExpectedIncome(dir, 42, ANN.id, CACHED_TURNS + 2)).toBe((CACHED_TURNS + 2) * 2);
    writeFileSync(
      boardCachePath(dir, 7),
      JSON.stringify({ gameId: 7, playerId: ANN.id, turns: {}, expected: { '2': 'x', '3': 4, '4': -1 } }),
    );
    expect(await readExpectedIncome(dir, 7, ANN.id, 2)).toBeUndefined();
    expect(await readExpectedIncome(dir, 7, ANN.id, 3)).toBe(4);
    expect(await readExpectedIncome(dir, 7, ANN.id, 4)).toBeUndefined();
  });
});

describe('the survival side store (#275 b)', () => {
  const board: BoardState = { source: 'browser', verified: true, territories: [{ territoryId: 1, owner: { kind: 'player', playerId: ANN.id }, armies: 5 }] };
  const wire = { player: BOB.id, since: 4, until: 6, kind: 'capture' as const, territory: 2, observed: 16, allowed: 7, implied: 14 };

  it('keeps each turn\'s estimates and the untrusted marks beside the boards, by player id only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    expect(await readSurvival(dir, 42, ANN.id)).toEqual({ estimates: new Map(), tripwires: [] });
    await writeBoardCache(dir, 42, ANN.id, 3, board, 9);
    await writeSurvival(dir, 42, ANN.id, 3, { estimates: new Map([[BOB.id, 6]]), tripwires: [] });
    await writeSurvival(dir, 42, ANN.id, 4, { estimates: new Map([[BOB.id, 7]]), tripwires: [wire] });
    // Board, orders and expected-income writes keep it.
    await writeBoardCache(dir, 42, ANN.id, 4, board, 10);
    await writeOrdersCache(dir, 42, ANN.id, 4, { deploys: [], moves: [] });
    await dropOrdersCache(dir, 42, ANN.id, 4);
    const kept = await readSurvival(dir, 42, ANN.id);
    expect(kept.estimates).toEqual(
      new Map([
        [3, new Map([[BOB.id, 6]])],
        [4, new Map([[BOB.id, 7]])],
      ]),
    );
    expect(kept.tripwires).toEqual([wire]);
    expect(await readExpectedIncome(dir, 42, ANN.id, 3)).toBe(9);
    expect(await readBoardHistory(dir, 42, ANN.id)).toHaveLength(2);
    // No names: only ids and numbers are written.
    expect(readFileSync(boardCachePath(dir, 42), 'utf8')).not.toMatch(/Bob|Ann/);
    // Another player's view sees none.
    expect(await readSurvival(dir, 42, BOB.id)).toEqual({ estimates: new Map(), tripwires: [] });
  });

  it('reads loosely and keeps only the newest turns of estimates', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    // #275 review: every turn of a game, not only the boards' newest CACHED_TURNS: the tripwire's stock
    // bound reads every turn's kept estimate from turn 1.
    for (let t = 1; t <= CACHED_TURNS + 2; t++) await writeSurvival(dir, 42, ANN.id, t, { estimates: new Map([[BOB.id, t]]), tripwires: [] });
    expect((await readSurvival(dir, 42, ANN.id)).estimates.size).toBe(CACHED_TURNS + 2);
    for (let t = CACHED_TURNS + 3; t <= SURVIVAL_TURNS + 2; t++) await writeSurvival(dir, 42, ANN.id, t, { estimates: new Map([[BOB.id, t]]), tripwires: [] });
    const { estimates } = await readSurvival(dir, 42, ANN.id);
    expect(estimates.size).toBe(SURVIVAL_TURNS);
    expect(estimates.has(2)).toBe(false);
    expect(estimates.has(3)).toBe(true);
    writeFileSync(
      boardCachePath(dir, 7),
      JSON.stringify({ gameId: 7, playerId: ANN.id, turns: {}, estimates: { '2': { '5': 'x', '6': 3 } }, tripwires: [{ player: 'x' }, wire] }),
    );
    expect(await readSurvival(dir, 7, ANN.id)).toEqual({ estimates: new Map([[2, new Map([[6, 3]])]]), tripwires: [wire] });
  });
});

describe('the Reinforcement plays seen in the turns\' orders (#427)', () => {
  const board: BoardState = { source: 'browser', verified: true, territories: [{ territoryId: 1, owner: { kind: 'player', playerId: ANN.id }, armies: 5 }] };

  it('keeps, by turn, who played one (an empty list: the turn was read, nobody did), beside the boards', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    expect(await readSeenPlays(dir, 42, ANN.id)).toEqual(new Map());
    await writeBoardCache(dir, 42, ANN.id, 3, board, 9);
    await writeSeenPlays(dir, 42, ANN.id, 3, []);
    await writeSeenPlays(dir, 42, ANN.id, 4, [BOB.id]);
    // Board, orders, survival writes keep them.
    await writeBoardCache(dir, 42, ANN.id, 5, board, 10);
    await writeOrdersCache(dir, 42, ANN.id, 5, { deploys: [], moves: [] });
    await writeSurvival(dir, 42, ANN.id, 5, { estimates: new Map([[BOB.id, 7]]), tripwires: [] });
    expect(await readSeenPlays(dir, 42, ANN.id)).toEqual(new Map([[3, []], [4, [BOB.id]]]));
    expect(await readBoardHistory(dir, 42, ANN.id)).toHaveLength(2);
    expect(readFileSync(boardCachePath(dir, 42), 'utf8')).not.toMatch(/Bob|Ann/);
    // Another player's view sees none.
    expect(await readSeenPlays(dir, 42, BOB.id)).toEqual(new Map());
  });

  it('reads loosely and keeps only the newest turns', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-trend-'));
    for (let t = 1; t <= SURVIVAL_TURNS + 2; t++) await writeSeenPlays(dir, 42, ANN.id, t, t % 2 ? [BOB.id] : []);
    const seen = await readSeenPlays(dir, 42, ANN.id);
    expect(seen.size).toBe(SURVIVAL_TURNS);
    expect(seen.has(2)).toBe(false);
    writeFileSync(boardCachePath(dir, 7), JSON.stringify({ gameId: 7, playerId: ANN.id, turns: {}, seenPlays: { '2': [5, 'x'], x: [1], '3': 'no' } }));
    expect(await readSeenPlays(dir, 7, ANN.id)).toEqual(new Map([[2, [5]]]));
  });
});
