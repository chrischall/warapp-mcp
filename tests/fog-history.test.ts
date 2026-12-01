// #568: my fogged view of every turn kept while a game is played (GetTurns), and the harness's boards from it.
// Synthetic decoded records in the bundle's read order (field names made up), as the other decoded-reply tests build.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardsFor } from '../src/calibration-source.js';
import { cellOf, fogBoards, fogHistoryDir, fogHistoryPath, MAX_FOG_HISTORIES, mergeFogHistory, missingTurns, readFogHistory, readTurnsReturn, wallMultipliers } from '../src/fog-history.js';
import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises';
import type { GameMap } from '../src/normalize.js';

const ANN = 4412345677; // in-game 123456
const BOB = 7176543229; // in-game 765432
const players = [{ id: ANN }, { id: BOB }];
const armies = (n: number, hidden = false) => ({ $type: 'warlight.shared.Armies', h: hidden, n, u: null });
const ts = (fog: number, id: number, owner: number, n: number, hidden = false) => ({ $type: 'warlight.shared.TerritoryStanding', f: fog, i: id, a: armies(n, hidden), o: owner, r: null });
const standing = (cells: unknown[]) => ({ $type: 'warlight.shared.GameStanding', x: [], y: null, t: cells.map((c) => [(c as { i: number }).i, c]) });
const order = (updates: unknown[] | null) => ({ $type: 'warlight.shared.GameOrderAttackTransfer', at: false, m: 3, p: false, f: 1, a: armies(3), t: 2, $a: 123456, Sf: null, Yg: updates });
const gameTurn = (index: number, orders: unknown[]) => ({ $type: 'warlight.shared.GameTurn', Mi: null, ac: orders, xh: index, CY: '2026-12-01' });

describe('fog history (#568)', () => {
  it('reads a TerritoryStanding by read order; hidden armies are null', () => {
    expect(cellOf(ts(1, 7, 123456, 5))).toEqual([7, 1, 123456, 5]);
    expect(cellOf(ts(4, 8, -1, 0, true))).toEqual([8, 4, -1, null]);
    expect(cellOf({ $type: 'x' })).toBeUndefined();
  });

  it("reads GetTurns' reply: the start, and each turn's standing updates in order, 1-based", () => {
    const ret = {
      $type: 'warlight.shared.GetTurnsReturn',
      s: [standing([ts(1, 1, 123456, 5), ts(2, 2, 0, 2), ts(4, 3, -1, 0, true)])],
      t: [gameTurn(0, [order([ts(1, 2, 123456, 3), ts(2, 1, 123456, 1)]), order(null)])],
    };
    const { orders: _orders, ...read } = readTurnsReturn(ret)!;
    expect(Object.keys(_orders)).toEqual(['1']);
    expect(read).toEqual({
      start: [
        [1, 1, 123456, 5],
        [2, 2, 0, 2],
        [3, 4, -1, null],
      ],
      turns: { '1': [[2, 1, 123456, 3], [1, 2, 123456, 1]] },
    });
  });

  it('builds every turn\'s board: the start for turn 1, each turn\'s updates for the next; players by GameFeed id', () => {
    const h = { start: [[1, 1, 123456, 5], [2, 2, 765432, 2], [3, 4, -1, null]] as [number, number, number, number | null][], turns: { '1': [[2, 1, 123456, 3], [3, 2, 0, 2]] as [number, number, number, number | null][] } };
    const boards = fogBoards(h, players);
    expect(boards.map((b) => b.turn)).toEqual([1, 2]);
    expect(boards[0]!.board.territories).toEqual([
      { territoryId: 1, owner: { kind: 'player', playerId: ANN }, armies: 5, fogLevel: 'You' },
      { territoryId: 2, owner: { kind: 'player', playerId: BOB }, armies: 2, fogLevel: 'Visible' },
      { territoryId: 3, owner: { kind: 'unknown' }, armies: null, fogLevel: 'Fogged' },
    ]);
    expect(boards[1]!.board.territories.map((t) => [t.territoryId, t.owner.kind, t.armies])).toEqual([
      [1, 'player', 5],
      [2, 'player', 3],
      [3, 'neutral', 2],
    ]);
    // A gap stops the boards: what follows it would be wrong.
    expect(fogBoards({ ...h, turns: { ...h.turns, '3': [] } }, players).map((b) => b.turn)).toEqual([1, 2]);
    // Data audit 2026-12-01: after a gap the replay starts again from a logged board of that turn (my exact view).
    const logged = {
      source: 'browser' as const,
      verified: true,
      territories: [
        { territoryId: 1, owner: { kind: 'player' as const, playerId: ANN }, armies: 9, fogLevel: 'You' },
        { territoryId: 2, owner: { kind: 'neutral' as const }, armies: 4, fogLevel: 'Visible' },
        { territoryId: 3, owner: { kind: 'unknown' as const }, armies: null, fogLevel: 'Fogged' },
      ],
    };
    const resumed = fogBoards({ ...h, turns: { ...h.turns, '3': [[2, 1, 123456, 3]] } }, players, {}, new Map([[3, logged]]));
    expect(resumed.map((b) => b.turn)).toEqual([1, 2, 4]);
    expect(resumed[2]!.board.territories.map((t) => [t.territoryId, t.owner.kind, t.armies])).toEqual([
      [1, 'player', 9],
      [2, 'player', 3],
      [3, 'unknown', null],
    ]);
  });

  it('missingTurns asks only the turns the decision log has no resulting board for', () => {
    expect(missingTurns({ turns: { '1': [] } }, 4, new Set([3, 5]))).toEqual([3]);
    expect(missingTurns(undefined, 3)).toEqual([1, 2, 3]);
  });

  it('keeps visible deploys and board-changing card plays, and replays them as the client does', () => {
    const deploy = { $type: 'warlight.shared.GameOrderDeploy', t: 2, n: 4, $a: 765432, Sf: null, Yg: null };
    const airlift = {
      $type: 'warlight.shared.GameOrderPlayCardAirlift',
      r: armies(10),
      from: 1,
      flag: 0,
      to: 3,
      g: 'cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd',
      $a: 123456,
      Sf: { $type: 'warlight.shared.GameOrderPlayCardAirliftResult', got: armies(3), z: 0 },
      Yg: null,
    };
    const blockade = { $type: 'warlight.shared.GameOrderPlayCardBlockade', t: 2, g: 'cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd', $a: 765432, Sf: null, Yg: null };
    const got = readTurnsReturn({ $type: 'warlight.shared.GetTurnsReturn', s: [], t: [gameTurn(0, [deploy, airlift, blockade])] })!;
    expect(got.turns['1']).toEqual([
      ['d', 2, 4],
      ['a', 1, 3, 3],
      ['b', 2],
    ]);
    const start: [number, number, number, number | null][] = [
      [1, 1, 123456, 5],
      [2, 2, 765432, 2],
      [3, 1, 123456, 1],
    ];
    const after = (walls = {}) => fogBoards({ start, turns: got.turns }, players, walls)[1]!.board.territories.map((t) => [t.territoryId, t.owner.kind, t.armies]);
    // 2: 2 + 4 deployed, then walled at 3× → 18, neutral; 1 → 3 by the Airlift's 3.
    expect(after({ blockade: 3 })).toEqual([
      [1, 'player', 2],
      [2, 'neutral', 18],
      [3, 'player', 4],
    ]);
    // With no multiplier known, the wall's armies are unknown.
    expect(after()[1]).toEqual([2, 'neutral', null]);
    // A Bomb halves its target, rounding down; an Emergency Blockade walls it at its own multiplier.
    const bomb = { $type: 'warlight.shared.GameOrderPlayCardBomb', t: 1, g: 'cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd', $a: 765432, Sf: null, Yg: null };
    const abandon = { $type: 'warlight.shared.GameOrderPlayCardAbandon', t: 3, g: 'cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd', $a: 123456, Sf: null, Yg: null };
    const more = readTurnsReturn({ $type: 'warlight.shared.GetTurnsReturn', s: [], t: [gameTurn(0, [bomb, abandon])] })!;
    expect(more.turns['1']).toEqual([
      ['h', 1],
      ['e', 3],
    ]);
    expect(fogBoards({ start, turns: more.turns }, players, { abandon: 2 })[1]!.board.territories.map((t) => [t.territoryId, t.owner.kind, t.armies])).toEqual([
      [1, 'player', 2],
      [2, 'player', 2],
      [3, 'neutral', 2],
    ]);
  });

  describe('the store', () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'fog-history-'));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it('merges captures by turn, needs a start, and says which turns are still missing', async () => {
      expect(await mergeFogHistory(dir, 9, ANN, { turns: { '1': [] } })).toBe(false);
      expect(await mergeFogHistory(dir, 9, ANN, { start: [[1, 1, 123456, 5]], turns: { '1': [[1, 1, 123456, 6]] } })).toBe(true);
      expect(await mergeFogHistory(dir, 9, ANN, { turns: { '2': [] } })).toBe(true);
      const h = (await readFogHistory(dir, 9, ANN))!;
      expect(Object.keys(h.turns)).toEqual(['1', '2']);
      expect(missingTurns(h, 4)).toEqual([3, 4]);
      expect(missingTurns(undefined, 2)).toEqual([1, 2]);
    });

    it('reads a file that is not one as nothing', async () => {
      await mkdir(fogHistoryDir(dir), { recursive: true });
      await writeFile(fogHistoryPath(dir, 9, ANN), 'not json');
      expect(await readFogHistory(dir, 9, ANN)).toBeUndefined();
      await writeFile(fogHistoryPath(dir, 9, ANN), JSON.stringify({ version: 1, gameId: 8, playerId: ANN, start: [], turns: {} }));
      expect(await readFogHistory(dir, 9, ANN)).toBeUndefined();
    });

    it(`keeps at most ${MAX_FOG_HISTORIES} games, the least recently written dropped`, async () => {
      await mkdir(fogHistoryDir(dir), { recursive: true });
      const old = new Date(Date.UTC(2026, 0, 1));
      for (let g = 1; g <= MAX_FOG_HISTORIES; g++) {
        const path = fogHistoryPath(dir, g, ANN);
        await writeFile(path, '{}');
        await utimes(path, old, new Date(old.getTime() + g * 1000));
      }
      expect(await mergeFogHistory(dir, 999, ANN, { start: [[1, 1, 123456, 5]], turns: {} })).toBe(true);
      const left = await readdir(fogHistoryDir(dir));
      expect(left).toHaveLength(MAX_FOG_HISTORIES);
      expect(left).not.toContain(`1-${ANN}.json`);
      expect(left).toContain(`999-${ANN}.json`);
    });
  });
});

describe('wallMultipliers (#568)', () => {
  it("reads the Blockade and Emergency Blockade cards' MultiplyAmount, when set and usable", () => {
    expect(wallMultipliers({ BlockadeCard: { MultiplyAmount: 4 }, EmergencyBlockadeCard: { MultiplyAmount: '2.5' } })).toEqual({ blockade: 4, abandon: 2.5 });
    expect(wallMultipliers({ BlockadeCard: { MultiplyAmount: 0 }, EmergencyBlockadeCard: null })).toEqual({});
    expect(wallMultipliers(undefined)).toEqual({});
  });
});

describe('boardsFor (#568): the boards the harness replays', () => {
  const map: GameMap = { id: 1, name: 'm', territories: [1, 2, 3].map((id) => ({ id, name: `T${id}`, connectedTo: [id - 1, id + 1].filter((x) => x >= 1 && x <= 3) })), bonuses: [], distributionModes: [] };
  const b = (owner1: number) => ({ source: 'gamefeed' as const, verified: true, territories: [1, 2, 3].map((id) => ({ territoryId: id, owner: id === 1 ? { kind: 'player' as const, playerId: owner1 } : { kind: 'neutral' as const }, armies: 2 })) });
  const history = { me: 1, numberOfTurns: 2, players: [{ id: 1, isAI: false }, { id: 2, isAI: false }], boards: [0, 1, 2].map((turn) => ({ turn, board: b(1) })) };

  it('fills the turns the cache lacks from the capture, never past the history', () => {
    const r = boardsFor({ cached: [{ turn: 2, board: b(1) }], captured: [1, 2, 3, 4].map((turn) => ({ turn, board: b(1) })), history, map, fog: 'Foggy' });
    expect(r.boards).toBe('cache+capture');
    expect(r.cached.map((x) => x.turn)).toEqual([1, 2, 3]);
    expect(r.capturedTurns).toBe(2);
  });

  it('with no board at all, rebuilds my view from the history under the fog rule', () => {
    const r = boardsFor({ cached: [], captured: [], history, map, fog: 'Foggy' });
    expect(r.boards).toBe('rebuilt');
    expect(r.cached.map((x) => x.turn)).toEqual([1, 2, 3]);
    expect(r.cached[0]!.board.territories.map((t) => t.fogLevel)).toEqual(['You', 'Visible', 'Fogged']);
    expect(boardsFor({ cached: [{ turn: 1, board: b(1) }], captured: [], history, map, fog: 'Foggy' }).boards).toBe('cache');
  });
});

describe('captureFogHistory (#568): one GetTurns for the turns not kept, while the game is played', async () => {
  const { captureFogHistory } = await import('../src/tools/fog-capture.js');
  const { Method } = await import('../src/protocol/methods.js');
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fog-capture-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const ret = (indexes: number[]) => ({
    $type: 'warlight.shared.GetTurnsReturn',
    s: [standing([ts(1, 1, 123456, 5)])],
    t: indexes.map((i) => gameTurn(i, [order([ts(1, 1, 123456, 5 + i)])])),
  });
  const ctxFor = (answer: () => unknown) => {
    const asked: number[][] = [];
    const ctx = {
      dataDir: dir,
      rpc: {
        call: async (_name: string, method: number, write: (w: { int32: (n: number) => unknown; bool: () => unknown; list: (l: number[]) => unknown }) => void) => {
          expect(method).toBe(Method.GetTurns);
          const w = { int32: () => w, bool: () => w, list: (l: number[]) => (asked.push([...l]), w) };
          write(w as never);
          return { body: { bool: () => true } };
        },
      },
      bundle: async () => ({ readClass: answer }),
    };
    return { ctx: ctx as never, asked };
  };

  it('asks only for the turns it lacks (0-based), keeps them, and asks nothing once all are kept', async () => {
    const { ctx, asked } = ctxFor(() => ret([0, 1]));
    expect(await captureFogHistory(ctx, { id: 5, state: 'Playing', numberOfTurns: 2, players: players as never }, ANN)).toBe(2);
    expect(asked).toEqual([[0, 1]]);
    expect(await captureFogHistory(ctx, { id: 5, state: 'Playing', numberOfTurns: 2, players: players as never }, ANN)).toBe(0);
    expect(asked).toHaveLength(1);
    const later = ctxFor(() => ret([2]));
    expect(await captureFogHistory(later.ctx, { id: 5, state: 'Playing', numberOfTurns: 3, players: players as never }, ANN)).toBe(1);
    expect(later.asked).toEqual([[2]]);
    expect(Object.keys((await readFogHistory(dir, 5, ANN))!.turns)).toEqual(['1', '2', '3']);
    // Data audit 2026-12-01: each turn read keeps its visible orders on the decision log, and mine in the board cache.
    const { readDecisionLog } = await import('../src/decision-log.js');
    const { readCachedOrders } = await import('../src/trend.js');
    const log = await readDecisionLog(dir, 5, ANN);
    expect(log?.turns['1']?.seen?.orders.map((o) => [o.player, o.kind, o.from, o.to])).toEqual([[ANN, 'move', 1, 2]]);
    expect((await readCachedOrders(dir, 5, ANN)).get(1)?.moves).toEqual([{ from: 1, to: 2, armies: 3 }]);
  });

  it("honours the configured decision-log mode: with the log off, no turn's orders are written to it", async () => {
    const { ctx } = ctxFor(() => ret([0]));
    await captureFogHistory({ ...(ctx as object), decisionLog: 'off' } as never, { id: 8, state: 'Playing', numberOfTurns: 1, players: players as never }, ANN);
    const { readDecisionLog } = await import('../src/decision-log.js');
    expect(await readDecisionLog(dir, 8, ANN)).toBeUndefined();
  });

  it('does not ask for a turn whose resulting board the decision log keeps', async () => {
    const { recordObservations } = await import('../src/decision-log.js');
    const board = { source: 'browser' as const, verified: true, territories: [{ territoryId: 1, owner: { kind: 'player' as const, playerId: ANN }, armies: 5, fogLevel: 'You' }] };
    await recordObservations(dir, 7, ANN, [2, 3].map((turn) => ({ turn, board, source: 'live' as const })));
    const { ctx, asked } = ctxFor(() => ret([2]));
    await captureFogHistory(ctx, { id: 7, state: 'Playing', numberOfTurns: 3, players: players as never }, ANN);
    expect(asked).toEqual([[2]]);
  });

  it("takes the turns the log keeps from the caller's own read instead of reading the log again", async () => {
    const { recordObservations } = await import('../src/decision-log.js');
    const board = { source: 'browser' as const, verified: true, territories: [{ territoryId: 1, owner: { kind: 'player' as const, playerId: ANN }, armies: 5, fogLevel: 'You' }] };
    // The log on disk keeps turns 2 and 3; the caller's set (read before its own write) keeps 3 and 4.
    await recordObservations(dir, 9, ANN, [2, 3].map((turn) => ({ turn, board, source: 'live' as const })));
    const { ctx, asked } = ctxFor(() => ret([0]));
    await captureFogHistory(ctx, { id: 9, state: 'Playing', numberOfTurns: 3, players: players as never }, ANN, { logged: Promise.resolve(new Set([3, 4])) });
    expect(asked).toEqual([[0]]);
  });

  it('reads nothing for a finished game (its fog is lifted), and never throws', async () => {
    const { ctx, asked } = ctxFor(() => ret([0]));
    expect(await captureFogHistory(ctx, { id: 5, state: 'Finished', numberOfTurns: 2, players: players as never }, ANN)).toBe(0);
    expect(asked).toEqual([]);
    const broken = ctxFor(() => {
      throw new Error('boom');
    });
    expect(await captureFogHistory(broken.ctx, { id: 6, state: 'Playing', numberOfTurns: 1, players: players as never }, ANN)).toBe(0);
  });
});

describe('boardsFor (#568): my orders from the history', () => {
  const map: GameMap = { id: 1, name: 'm', territories: [1, 2].map((id) => ({ id, name: `T${id}`, connectedTo: [3 - id] })), bonuses: [], distributionModes: [] };
  const b = () => ({ source: 'gamefeed' as const, verified: true, territories: [1, 2].map((id) => ({ territoryId: id, owner: { kind: 'player' as const, playerId: id }, armies: 2 })) });
  const mine = { deploys: [{ territoryId: 1, armies: 5 }], moves: [] };
  const history = { me: 1, numberOfTurns: 1, players: [{ id: 1, isAI: false }, { id: 2, isAI: false }], boards: [0, 1].map((turn) => ({ turn, board: b() })), orders: new Map([[1, mine]]) };

  it('rides on a rebuilt board and a captured one, as the cache keeps them (without them the tracker reads low)', () => {
    const rebuilt = boardsFor({ cached: [], captured: [], history, map, fog: 'Foggy' });
    expect(rebuilt.cached.map((x) => x.orders)).toEqual([mine, undefined]);
    const captured = boardsFor({ cached: [{ turn: 2, board: b() }], captured: [{ turn: 1, board: b() }], history, map, fog: 'Foggy' });
    expect(captured.cached.find((x) => x.turn === 1)!.orders).toEqual(mine);
    // A cached board keeps its own orders, never the history's.
    expect(boardsFor({ cached: [{ turn: 1, board: b() }], captured: [], history, map, fog: 'Foggy' }).cached[0]).not.toHaveProperty('orders');
  });
});

describe('seenBoards: the board cache, the decision log and the history orders together', async () => {
  const { seenBoards, ordersOfSent } = await import('../src/calibration-source.js');
  const b = (n: number) => ({ source: 'browser' as const, verified: true, territories: [{ territoryId: 1, owner: { kind: 'player' as const, playerId: 1 }, armies: n }] });
  const cachedOrders = { deploys: [{ territoryId: 1, armies: 5 }], moves: [] };
  const sent = { deploys: [{ territoryId: 1, armies: 4 }], moves: [{ from: 1, to: 2, armies: 3 }, { from: 1, to: 3, armies: 50, percent: true as const }, { from: 1, to: 4, armies: 2, mode: 'transfer-only' as const }] };
  const fromHistory = { deploys: [{ territoryId: 1, armies: 9 }], moves: [] };

  it('adds the turns only the log kept, keeps the cache where both did, and fills orders from the history where none were kept', () => {
    const r = seenBoards(
      [{ turn: 12, board: b(12), orders: cachedOrders }, { turn: 13, board: b(13) }],
      new Map([
        [3, { board: b(3), sent }],
        [4, { board: b(4) }],
        [12, { board: b(99), sent }],
      ]),
      { orders: new Map([[4, fromHistory], [13, fromHistory], [3, fromHistory]]) },
    );
    expect(r.loggedTurns).toBe(2);
    expect(r.boards.map((x) => [x.turn, x.board.territories[0]!.armies])).toEqual([[3, 3], [4, 4], [12, 12], [13, 13]]);
    expect(r.boards.map((x) => x.orders)).toEqual([ordersOfSent(sent), fromHistory, cachedOrders, fromHistory]);
    // What was sent, as the cache keeps it: no percentage, no Transfer or Attack Only.
    expect(ordersOfSent(sent)).toEqual({ deploys: [{ territoryId: 1, armies: 4 }], moves: [{ from: 1, to: 2, armies: 3 }] });
    // No history orders kept (a record before collector 2): a board without orders stays so.
    expect(seenBoards([{ turn: 13, board: b(13) }], new Map(), {}).boards[0]).not.toHaveProperty('orders');
  });
});
