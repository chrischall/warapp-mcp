// A finished game's history read once into one index (src/analysis/history-index.ts). Every reader that walked the
// history on its own — historyOrdersOf, historyAttacksOf, attacksBetween, endGameStats, historyBoards,
// historyReport — now reads the index, and must read exactly what it read before: a differential test against the
// readers as they stood (tests/legacy/, src at a1330966) over seeded synthetic histories, given the raw history and
// given the index. The one intended change, the retired "+1" numbering of `standing<N>` keys, is never generated
// here; tests/history-shapes.test.ts pins it. Synthetic data only.
import { describe, expect, it } from 'vitest';
import { historyIndex, isHistoryIndex, asHistoryIndex } from '../src/analysis/history-index.js';
import { attacksBetween, historyAttacksOf, historyOrdersOf } from '../src/analysis/history-orders.js';
import { endGameStats } from '../src/analysis/end-game-stats.js';
import { historyBoards, historyReport, readHistoryBoards } from '../src/trend.js';
import * as legacyOrders from './legacy/history-orders.js';
import * as legacyStats from './legacy/end-game-stats.js';
import * as legacyTrend from './legacy/trend.js';
import type { Player } from '../src/normalize.js';
import { isRecord, isTrue, looseInt, numOrZero } from '../src/scalars.js';

/** mulberry32: a small seeded PRNG, so every failure reproduces. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FEED = [4412345677, 7176543229, 9911112288, 5533334499];
const inGame = (id: number) => Number(String(id).slice(2, -2));
const STATES = ['Playing', 'Eliminated', 'SurrenderAccepted', 'Booted', 'Won', 'EndedByVote'];

interface Synth {
  history: unknown;
  players: Array<Pick<Player, 'id' | 'name' | 'isAI' | 'humanTurnedIntoAI' | 'hasCommittedOrders'> & { state?: string }>;
  numberOfTurns: number;
}

/** A random GameFeed-shaped finished history: boards, orders of every kind, junk, odd keys and ids. */
function synth(seed: number, opts: { turns?: number; territories?: number } = {}): Synth {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const nP = 2 + Math.floor(r() * 3);
  const ids = FEED.slice(0, nP);
  const players = ids.map((id) => ({ id, name: `p${id}`, isAI: false, humanTurnedIntoAI: r() < 0.15, hasCommittedOrders: false, ...(r() < 0.7 ? { state: pick(STATES) } : {}) }));
  const turns = opts.turns ?? 1 + Math.floor(r() * 8);
  const T = opts.territories ?? 4 + Math.floor(r() * 12);
  const owner = () => {
    const x = r();
    if (x < 0.15) return 'Neutral';
    const p = pick(ids);
    return String(x < 0.75 ? inGame(p) : x < 0.95 ? p : 99999); // in-game id, GameFeed id, or someone unknown
  };
  const id = (p: number) => {
    const x = r();
    return x < 0.6 ? String(inGame(p)) : x < 0.8 ? inGame(p) : x < 0.9 ? String(p) : x < 0.95 ? ` ${inGame(p)} ` : pick(['', 'x', null, -1, 0, 1.5]);
  };
  const board = () => Array.from({ length: T }, (_, i) => ({ terrID: String(i + 1), ownedBy: owner(), armies: String(Math.floor(r() * 20)), fogLevel: 'Visible' }));
  const bool = () => pick(['True', 'False', true, false, 'true', 'TRUE', undefined, 'yes']);
  const order = (): unknown => {
    const p = pick(ids);
    const k = r();
    if (k < 0.05) return pick([null, 5, 'x', [], { type: 7 }]);
    if (k < 0.35) return { type: 'GameOrderDeploy', playerID: id(p), armies: pick([String(Math.floor(r() * 9)), Math.floor(r() * 9), '', undefined, '2.5']), deployOn: pick([String(1 + Math.floor(r() * T)), 1 + Math.floor(r() * T), undefined]) };
    if (k < 0.75) {
      const res = r() < 0.9 ? { isAttack: bool(), isSuccessful: bool(), armies: pick([String(Math.floor(r() * 9)), '0', undefined]), attackingArmiesKilled: String(Math.floor(r() * 5)), defendingArmiesKilled: pick([String(Math.floor(r() * 5)), '']), offenseLuck: String(r() - 0.5), defenseLuck: pick([String(r() - 0.5), undefined]) } : pick([undefined, 'bad']);
      return {
        type: 'GameOrderAttackTransfer',
        playerID: id(p),
        from: String(1 + Math.floor(r() * T)),
        to: pick([String(1 + Math.floor(r() * T)), 1 + Math.floor(r() * T), undefined]),
        ...(r() < 0.8 ? { numArmies: String(Math.floor(r() * 12)) } : { armies: String(Math.floor(r() * 12)) }),
        ...(r() < 0.8 ? { attackTransfer: pick(['AttackTransfer', 'AttackTransfer', 'Transfer', 'Attack']) } : {}),
        byPercent: pick(['False', 'False', 'True', false]),
        result: res,
      };
    }
    if (k < 0.82) return { type: pick(['GameOrderPlayCardReinforcement', 'GameOrderPlayCardDiplomacy', 'GameOrderPlayCardAirlift']), playerID: id(p) };
    if (k < 0.88) return { type: 'GameOrderReceiveCard', playerID: id(p), cardsMadeWhole: r() < 0.7 ? Array.from({ length: Math.floor(r() * 3) }, () => ({})) : 'none' };
    return {
      type: 'GameOrderStateTransition',
      playerID: id(p),
      newState: pick([...STATES, 'Weird state!', 7]),
      ...(r() < 0.15 ? { turningIntoAI: 'True' } : {}),
      ...(r() < 0.1 ? { TakingOverForAI: true } : {}),
    };
  };
  const h: Record<string, unknown> = {};
  if (r() < 0.4) h.distributionStanding = Array.from({ length: T }, (_, i) => ({ terrID: String(i + 1), ownedBy: pick(['AvailableForDistribution', 'Neutral']), armies: '2' }));
  for (let n = 0; n <= turns; n++) {
    if (r() > 0.05 || n === 0 || n === turns) h[r() < 0.9 ? `standing${n}` : `standing_${n}`] = board();
    if (n === turns) break;
    const orders = Array.from({ length: Math.floor(r() * 25) }, order);
    const shape = r();
    const key = r() < 0.85 ? `turn${n}` : pick([`turn_${n}`, `Turn${n}`, `TURN_${n}`]);
    h[key] = shape < 0.8 ? { date: 'x', orders } : shape < 0.9 ? orders : shape < 0.95 ? { date: 'x' } : 'garbage';
    if (r() < 0.05) h[`turn_${n}`] = { orders: Array.from({ length: 3 }, order) }; // two keys for one N
  }
  if (r() < 0.1) h.junk = { orders: [order()] };
  const history = r() < 0.2 ? { [pick(['history', 'History'])]: h } : h;
  return { history, players, numberOfTurns: turns };
}

const SEEDS = Array.from({ length: 300 }, (_, i) => i + 1);

describe('historyIndex: one read of a history, every reader identical to the walkers before it (differential)', () => {
  it.each(SEEDS)('seed %i', (seed) => {
    const { history, players, numberOfTurns } = synth(seed);
    const opts = { numberOfTurns };
    const ix = historyIndex(history, players, opts);
    // Boards and report: the legacy reader never fires its "+1" on these (no land-holding distribution, last N = numberOfTurns or a gap).
    const boards = legacyTrend.historyBoards(history, players as Player[], opts);
    expect(historyBoards(history, players as Player[], opts)).toEqual(boards);
    expect(ix.boards).toEqual(boards);
    expect([...ix.boardsByTurn]).toEqual(boards.map((b) => [b.turn, b.board]));
    const game = { history, players: players as Player[], numberOfTurns };
    const report = historyReport(game);
    expect(historyReport(game, { read: () => ix.read })).toEqual(report);
    if ('read' in report) expect(report.read.layout).not.toContain('+1');
    // Orders, attacks, stats: raw and indexed both equal the legacy readers.
    for (const me of [...players.map((p) => p.id), 12345]) {
      const o = legacyOrders.historyOrdersOf(history, players, me);
      expect([...historyOrdersOf(history, players, me)]).toEqual([...o]);
      expect([...historyOrdersOf(ix, players, me)]).toEqual([...o]);
      const a = legacyOrders.historyAttacksOf(history, players, me);
      expect([...historyAttacksOf(history, players, me)]).toEqual([...a]);
      expect([...historyAttacksOf(ix, players, me)]).toEqual([...a]);
    }
    const byTurn = new Map(boards.map((b) => [b.turn, b.board]));
    for (const a of players) {
      for (const b of players) {
        if (a === b) continue;
        for (const [from, to] of [[1, numberOfTurns], [2, 3], [0, 99]] as const) {
          const want = legacyOrders.attacksBetween(history, players, byTurn, a.id, b.id, from, to);
          expect(attacksBetween(history, players, byTurn, a.id, b.id, from, to)).toEqual(want);
          expect(attacksBetween(ix, players, ix.boardsByTurn, a.id, b.id, from, to)).toEqual(want);
        }
      }
    }
    const stats = legacyStats.endGameStats(history, players);
    expect(endGameStats(history, players)).toEqual(stats);
    expect(endGameStats(ix, players)).toEqual(stats);
  });

  it('reads a large history (60 turns, 2,000 territories) the same', () => {
    const { history, players, numberOfTurns } = synth(4242, { turns: 60, territories: 2000 });
    const ix = historyIndex(history, players, { numberOfTurns });
    expect(endGameStats(ix, players)).toEqual(legacyStats.endGameStats(history, players));
    expect(ix.boards).toEqual(legacyTrend.historyBoards(history, players as Player[], { numberOfTurns }));
    expect([...historyOrdersOf(ix, players, players[0]!.id)]).toEqual([...legacyOrders.historyOrdersOf(history, players, players[0]!.id)]);
  });
});

describe('historyIndex', () => {
  const players = [{ id: FEED[0]! }, { id: FEED[1]! }];

  it('opens a history wrapper, keeps every turn key with an order list in key order, and sorts a copy by N', () => {
    const ix = historyIndex({ History: { turn2: { orders: [] }, turn_0: [], turn1: { date: 'x' }, Turn0: { orders: [1] }, standing0: [] } }, players);
    expect(ix.turns.map((t) => t.key)).toEqual(['turn2', 'turn_0', 'Turn0']);
    expect(ix.sorted.map((t) => t.key)).toEqual(['turn_0', 'Turn0', 'turn2']);
    expect(ix.standingAt(0)).toEqual([]);
    expect(ix.standingAt(5)).toBeUndefined();
  });

  it('maps ids both ways and is recognised as an index', () => {
    const ix = historyIndex({}, players);
    expect(ix.inGameOf(FEED[0]!)).toBe(inGame(FEED[0]!));
    expect(ix.inGameOf(1)).toBeUndefined();
    expect(ix.feedIdOf(inGame(FEED[1]!))).toBe(FEED[1]);
    expect(ix.feedIdOf(FEED[1]!)).toBe(FEED[1]);
    expect(ix.feedIdOf(42)).toBeUndefined();
    expect(isHistoryIndex(ix)).toBe(true);
    expect(isHistoryIndex({})).toBe(false);
    expect(isHistoryIndex(null)).toBe(false);
    expect(asHistoryIndex(ix, [])).toBe(ix);
  });

  it('never throws: not a record, a hostile getter, players that are no GameFeed ids', () => {
    for (const h of [null, 'nope', 5, []]) {
      const ix = historyIndex(h, players);
      expect(ix.root).toBeUndefined();
      expect(ix.turns).toEqual([]);
      expect(ix.standingAt(0)).toBeUndefined();
      expect(ix.boards).toEqual([]);
    }
    const hostile = Object.defineProperty({ turn0: { orders: [] } }, 'turn1', {
      enumerable: true,
      get() {
        throw new Error('no');
      },
    });
    const ix = historyIndex(hostile, players);
    expect(ix.turns.map((t) => t.n)).toEqual([0]);
    const bad = Object.defineProperty({}, 'standing0', {
      enumerable: true,
      get() {
        throw new Error('no');
      },
    });
    expect(historyIndex(bad, players).standingAt(0)).toBeUndefined();
    expect(historyIndex({}, [{ id: 7 }]).byInGame.size).toBe(0);
  });

  it('parses the boards once, on first use', () => {
    let reads = 0;
    const st = [{ terrID: '1', ownedBy: String(inGame(FEED[0]!)), armies: '2' }];
    const h = { standing0: st, get standing1() {
      reads++;
      return st;
    } };
    const ix = historyIndex(h, players);
    expect(reads).toBe(0);
    void ix.boards;
    void ix.read;
    void ix.boardsByTurn;
    expect(ix.boards.map((b) => b.turn)).toEqual([0, 1]);
    expect(reads).toBe(1);
    expect(readHistoryBoards(h, players as Player[]).layout).toBe('standing-keys');
  });

  it('readHistoryBoards never throws on a parse that throws', () => {
    const bad = Object.defineProperty({}, 'standing0', {
      enumerable: true,
      get() {
        throw new Error('no');
      },
    });
    expect(readHistoryBoards(bad, players as Player[])).toEqual({ boards: [], entries: [], layout: 'none', shape: 'object' });
  });
});

describe('the shared scalars keep the walkers\' loose readings', () => {
  it('looseInt, numOrZero, isTrue, isRecord', () => {
    expect([5, '5', ' 5 ', '1e3', '', '  ', '2.5', null, Number.NaN, 2 ** 60].map(looseInt)).toEqual([5, 5, 5, 1000, undefined, undefined, undefined, undefined, undefined, 2 ** 60]);
    expect([3, '3', '', 'x', null, Number.POSITIVE_INFINITY, '-2.5'].map(numOrZero)).toEqual([3, 3, 0, 0, 0, 0, -2.5]);
    expect([true, 'True', 'TRUE', ' true', 'false', 1, undefined].map(isTrue)).toEqual([true, true, true, false, false, false, false]);
    expect([{}, [], null, 'x'].map(isRecord)).toEqual([true, false, false, false]);
  });
});
