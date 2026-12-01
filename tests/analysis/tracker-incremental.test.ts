// The incremental opponent tracker (`createTracker`): fed my boards one at a time, its tracks after
// boards b1..bk are exactly `trackOpponents([b1..bk])`, on every prefix of synthetic games (fog,
// captures, card plays, my orders known on some turns and not on others, history boards, gaps).
import { describe, expect, it } from 'vitest';
import type { BoardState, TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { createTracker, trackOpponents, type MyOrders, type TrackGame, type TurnBoard } from '../../src/analysis/opponents.js';
import type { PlannerSettings } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';

const ME = 10;
const OPPONENTS = [20, 30, 40];
/** A seat that surrenders midway with no AI on it (#270: its land reads as neutral). */
const STATIC = 50;

/** A w × h grid, a +3 bonus on every 2 × 2 block (one −1 block). */
function gridMap(w: number, h: number): GameMap {
  const id = (x: number, y: number) => y * w + x + 1;
  const territories = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c: number[] = [];
      if (x > 0) c.push(id(x - 1, y));
      if (x < w - 1) c.push(id(x + 1, y));
      if (y > 0) c.push(id(x, y - 1));
      if (y < h - 1) c.push(id(x, y + 1));
      territories.push({ id: id(x, y), name: `T${id(x, y)}`, connectedTo: c });
    }
  const bonuses = [];
  let b = 1000;
  for (let y = 0; y < h; y += 2)
    for (let x = 0; x < w; x += 2) {
      const members = [id(x, y), id(x + 1, y), id(x, y + 1), id(x + 1, y + 1)].filter((t) => t <= w * h);
      bonuses.push({ id: b, name: `B${b}`, value: b === 1003 ? -1 : 3, territoryIds: members, bonusIds: [] });
      b++;
    }
  return { id: 1, name: 'Grid', territories, bonuses, distributionModes: [] };
}

/** A seeded generator (a 31-bit LCG): the same seed, the same game. */
function rng(seed: number) {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
}

/**
 * A synthetic game: every player deploys, attacks and transfers each turn; I see my land and its
 * neighbours (and some more), the rest is fogged at random. Returns my boards, some turns missing,
 * some marked as history boards, my orders on about half of them (cards on some).
 */
function game(seed: number, turns: number) {
  const W = 8;
  const H = 6;
  const map = gridMap(W, H);
  const g = buildGraph(map);
  const r = rng(seed);
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
  const owner = new Map<number, number>(); // 0: neutral
  const armies = new Map<number, number>();
  for (const t of map.territories) {
    owner.set(t.id, 0);
    armies.set(t.id, 2);
  }
  const seats = [ME, ...OPPONENTS, STATIC];
  const corners = [1, W, W * (H - 1) + 1, W * H, Math.floor(W * H / 2)];
  seats.forEach((p, i) => {
    for (const t of [corners[i]!, ...g.neighbors.get(corners[i]!)!.slice(0, 1)]) {
      owner.set(t, p);
      armies.set(t, 5);
    }
  });
  const settings: PlannerSettings = {
    offensiveKillRate: 60,
    defensiveKillRate: 70,
    oneArmyStandsGuard: true,
    ...(seed % 2 ? { bombFrom: 4 } : {}),
    ...(seed % 3 === 0 ? { localDeployments: true } : {}),
  };
  const out: TurnBoard[] = [];
  const surrenderAt = Math.floor(turns / 2);
  for (let turn = 1; turn <= turns; turn++) {
    // My view: my land and its neighbours, plus a random share of the rest.
    const mineNow = [...owner].filter(([, p]) => p === ME).map(([t]) => t);
    const near = new Set(mineNow.flatMap((t) => [t, ...g.neighbors.get(t)!]));
    const fogShare = 0.2 + r() * 0.5;
    const territories: TerritoryState[] = map.territories.map((t) => {
      if (!near.has(t.id) && r() < fogShare) return { territoryId: t.id, owner: { kind: 'unknown' }, armies: null, fogLevel: 'Fogged' };
      const p = owner.get(t.id)!;
      return { territoryId: t.id, owner: p ? { kind: 'player', playerId: p } : { kind: 'neutral' }, armies: armies.get(t.id)! };
    });
    const board: BoardState = { source: 'gamefeed', verified: false, territories };
    // The turn's moves, mine recorded.
    const orders: { deploys: { territoryId: number; armies: number }[]; moves: { from: number; to: number; armies: number }[] } = { deploys: [], moves: [] };
    for (const p of seats) {
      if (p === STATIC && turn > surrenderAt) continue;
      const land = [...owner].filter(([, q]) => q === p).map(([t]) => t);
      if (!land.length) continue;
      const income = 5 + Math.floor(r() * 6);
      for (let k = 0; k < income; k++) {
        const t = pick(land);
        armies.set(t, armies.get(t)! + 1);
        if (p === ME) {
          const d = orders.deploys.find((x) => x.territoryId === t);
          if (d) d.armies++;
          else orders.deploys.push({ territoryId: t, armies: 1 });
        }
      }
      for (const t of land) {
        if (owner.get(t) !== p) continue;
        const a = armies.get(t)! - 1;
        if (a < 3 || r() < 0.4) continue;
        const to = pick(g.neighbors.get(t)!);
        const send = Math.max(1, Math.floor(a * (0.5 + r() / 2)));
        if (p === ME) orders.moves.push({ from: t, to, armies: send });
        armies.set(t, armies.get(t)! - send);
        if (owner.get(to) === p) {
          armies.set(to, armies.get(to)! + send);
          continue;
        }
        const def = armies.get(to)!;
        const killed = Math.round(send * 0.6);
        const lost = Math.round(def * 0.7);
        if (killed >= def && send - lost > 0) {
          owner.set(to, p);
          armies.set(to, send - lost);
        } else {
          armies.set(to, Math.max(0, def - killed) || 1);
          armies.set(t, armies.get(t)! + Math.max(0, send - lost));
        }
      }
    }
    // Some turns I have no board for; some boards come from history; my orders known on about half.
    if (turn > 2 && r() < 0.12) continue;
    const known = r() < 0.5;
    const cards = r() < 0.3 ? [{ card: 'Reinforcement' }, ...(mineNow.length > 1 ? [{ card: 'Airlift', from: mineNow[0]!, to: mineNow[1]!, armies: 2 }] : [])] : [];
    const my: MyOrders | undefined = known ? { ...orders, ...(cards.length ? { cards } : r() < 0.5 ? { cards: [] } : {}) } : undefined;
    out.push({ turn, board, ...(my ? { orders: my } : {}), ...(r() < 0.15 ? { source: 'history' as const } : {}) });
  }
  const players = [
    { id: ME, name: 'me', state: 'Playing' },
    ...OPPONENTS.map((id) => ({ id, name: `p${id}`, state: 'Playing' })),
    { id: STATIC, name: 'gone', state: 'SurrenderAccepted' },
    { id: 60, name: 'never seen', state: 'Playing' },
  ];
  const tg: TrackGame = { players, staticSeats: [STATIC], start: { territories: 2, armiesPerTerritory: 5 } };
  return { g, boards: out, settings, game: tg };
}

describe('createTracker: every prefix equals trackOpponents over it', () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    it(`seed ${seed}`, () => {
      const { g, boards, settings, game: tg } = game(seed, 16);
      const tracker = createTracker(g, ME, settings, tg);
      expect(tracker.tracks()).toEqual([]);
      let observedTurns = 0;
      for (let k = 1; k <= boards.length; k++) {
        tracker.add(boards[k - 1]!);
        const got = tracker.tracks();
        expect(got).toEqual(trackOpponents(g, boards.slice(0, k), ME, settings, tg));
        observedTurns = Math.max(observedTurns, ...got.map((t) => t.turns.length));
      }
      // The series are long enough to exercise the carried readings.
      expect(observedTurns).toBeGreaterThanOrEqual(2);
    });
  }

  it('reads the same with and without a game, and a track returned earlier does not grow', () => {
    const { g, boards, settings } = game(11, 12);
    const tracker = createTracker(g, ME, settings);
    tracker.add(boards[0]!);
    tracker.add(boards[1]!);
    const early = tracker.tracks();
    const before = JSON.stringify(early);
    for (const b of boards.slice(2)) tracker.add(b);
    expect(tracker.tracks()).toEqual(trackOpponents(g, boards, ME, settings));
    expect(JSON.stringify(early)).toBe(before);
  });

  it('a board at or before the newest turn starts the series again (the last given wins)', () => {
    const { g, boards, settings, game: tg } = game(5, 12);
    const shuffled = [boards[3]!, boards[0]!, boards[5]!, boards[1]!, boards[2]!, boards[4]!];
    const replaced = { ...boards[2]!, board: boards[1]!.board };
    const tracker = createTracker(g, ME, settings, tg);
    const given: TurnBoard[] = [];
    for (const b of [...shuffled, replaced, ...boards.slice(6)]) {
      tracker.add(b);
      given.push(b);
      expect(tracker.tracks()).toEqual(trackOpponents(g, given, ME, settings, tg));
    }
  });
});
