// A prepared turn (`prepareTurn` / `withOthers`, src/analysis/turn-sim.ts): one player's orders resolved once, then
// the same turn with other players' orders added, resolved by running again only what those orders can touch. Every
// answer must be the whole turn's (`simulateTurn` on everything). Synthetic boards only.
import { describe, expect, it } from 'vitest';
import { planTurn, type PlanInput } from '../../src/analysis/planner.js';
import { neighborsOf } from '../../src/analysis/graph.js';
import {
  prepareTurn,
  setTurnReplay,
  simTerritories,
  simulateTurn,
  turnAfter,
  withOthers,
  type SimDeploy,
  type SimOrder,
  type SimSettings,
} from '../../src/analysis/turn-sim.js';
import { benchGame } from '../../src/analysis/bench-board.js';
import { syntheticInput } from './golden/corpus.js';

/** mulberry32. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Others {
  deploys: SimDeploy[];
  orders: { player: number; orders: SimOrder[] }[];
  moveOrder: number[];
}

/** Random replies to my orders: one or two opponents, each with a deploy and a few orders out of its stacks. */
function replies(input: PlanInput, mine: readonly SimOrder[], next: () => number, count: number): Others[] {
  const { graph, board, me } = input;
  const start = simTerritories(board);
  const players = [...new Set([...start.values()].flatMap((t) => (typeof t.owner === 'number' && t.owner !== me ? [t.owner] : [])))].sort((a, b) => a - b);
  if (!players.length) return [];
  const stacksOf = (p: number) => [...start].filter(([, t]) => t.owner === p).map(([id]) => id);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!;
  const out: Others[] = [];
  for (let n = 0; n < count; n++) {
    const sides = next() < 0.25 && players.length > 1 ? [pick(players), pick(players)].filter((p, i, a) => a.indexOf(p) === i) : [pick(players)];
    const deploys: SimDeploy[] = [];
    const orders: Others['orders'] = [];
    for (const p of sides) {
      const stacks = stacksOf(p);
      const list: SimOrder[] = [];
      const moves = 1 + Math.floor(next() * 4);
      for (let k = 0; k < moves; k++) {
        // Mostly where my orders go, so the replies meet them.
        const near = stacks.filter((s) => neighborsOf(graph, s).some((x) => start.get(x)?.owner === me || mine.some((o) => o.to === x || o.from === x)));
        const from = pick(next() < 0.8 && near.length ? near : stacks);
        const to = pick(neighborsOf(graph, from));
        if (to === undefined) continue;
        const armies = next() < 0.2 ? Math.floor(next() * 3) : (start.get(from)?.armies ?? 0) + Math.floor(next() * 12);
        list.push({ from, to, armies, ...(next() < 0.1 ? { mode: 'attack-only' as const } : {}), ...(next() < 0.1 ? { byPercent: true } : {}) });
      }
      if (next() < 0.8) deploys.push({ player: p, territoryId: pick(list.length && next() < 0.8 ? list.map((o) => o.from) : stacks), armies: Math.floor(next() * 15) });
      if (list.length) orders.push({ player: p, orders: list });
    }
    const seats = orders.map((o) => o.player);
    const moveOrder = next() < 0.5 ? [me, ...seats] : next() < 0.5 ? [...seats, me] : seats.length > 1 ? [seats[0]!, me, seats[1]!] : [...seats, me];
    out.push({ deploys, orders, moveOrder });
  }
  return out;
}

/** My orders: the plan's, some of them mangled so that orders fail, chain and run dry. */
function myOrders(input: PlanInput, next: () => number): { deploys: SimDeploy[]; orders: SimOrder[] } {
  const plan = planTurn(input);
  const deploys = plan.deploys.map((d) => ({ player: input.me, territoryId: d.territoryId, armies: d.armies }));
  const orders: SimOrder[] = plan.moves.map((m) => ({ from: m.from, to: m.to, armies: next() < 0.15 ? m.armies + 5 : next() < 0.1 ? 0 : m.armies }));
  // A few more out of the territories they arrive on: chains, and orders with nothing left to send.
  for (const o of [...orders]) {
    if (next() < 0.3) {
      const on = neighborsOf(input.graph, o.to);
      if (on.length) orders.push({ from: o.to, to: on[Math.floor(next() * on.length)]!, armies: 1 + Math.floor(next() * 4) });
    }
  }
  return { deploys, orders };
}

function check(input: PlanInput, seed: number, count: number, settings?: SimSettings): { cone: number; compared: number } {
  const next = rng(seed);
  const { graph, board, me } = input;
  const mine = myOrders(input, next);
  const base = { graph, board, deploys: mine.deploys, ...(settings ? { settings } : {}) };
  const prepared = prepareTurn({ ...base, player: me, orders: mine.orders });
  expect(prepared.result).toEqual(simulateTurn({ ...base, orders: [{ player: me, orders: mine.orders }], moveOrder: [me] }));
  let cone = 0;
  let compared = 0;
  for (const o of replies(input, mine.orders, next, count)) {
    const full = simulateTurn({ ...base, deploys: [...mine.deploys, ...o.deploys], orders: [{ player: me, orders: mine.orders }, ...o.orders], moveOrder: o.moveOrder });
    const patch = withOthers(prepared, o);
    compared++;
    if (!patch.whole) cone++;
    for (const [id, t] of full.territories) expect(patch.at(id), `territory ${id}`).toEqual(t);
    const touched = new Set(patch.touched);
    for (const [id, t] of full.territories) if (!touched.has(id)) expect(t, `untouched ${id}`).toEqual(prepared.result.territories.get(id));
    expect(patch.eliminated).toEqual(full.eliminated);
    // The log: every other player's event, and mine wherever it differs from my orders alone.
    const others = (e: { player: number }) => e.player !== me;
    expect(patch.log.filter(others)).toEqual(full.log.filter(others));
    const alone = new Map(prepared.result.log.map((e) => [e.index, e]));
    const again = new Map(patch.log.filter((e) => e.player === me).map((e) => [e.index, e]));
    for (const e of full.log.filter((x) => x.player === me)) {
      const got = again.get(e.index);
      if (got) expect(got).toEqual(e);
      else expect(e).toEqual(alone.get(e.index));
    }
    // In order, as the whole turn logs them.
    const order = full.log.filter((e) => others(e) || again.has(e.index));
    expect(patch.log).toEqual(order);
    // Assumptions: nothing the whole turn does not rest on, and with my orders alone's, all of them.
    for (const a of patch.assumptions) expect(full.assumptions).toContain(a);
    for (const a of full.assumptions) expect([...prepared.result.assumptions, ...patch.assumptions]).toContain(a);
  }
  return { cone, compared };
}

describe('a prepared turn with other players added is the whole turn', () => {
  // Whole-board simulations by the hundred: 6 s on CI under coverage (PR #1070), past the 5 s default.
  it('on golden boards, replies of every kind', () => {
    let cone = 0;
    let compared = 0;
    for (let i = 0; i < 2000; i += 37) {
      const r = check(syntheticInput(i), 1000 + i, 12);
      cone += r.cone;
      compared += r.compared;
    }
    expect(compared).toBeGreaterThan(400);
    // Most boards have no commander and no card play: those are replayed, not resolved whole.
    expect(cone).toBeGreaterThan(compared / 2);
  }, 60_000);

  it('on larger boards, with the guard off, Multi-Attack and other kill rates', () => {
    const boards: [NonNullable<Parameters<typeof benchGame>[0]>, SimSettings | undefined][] = [
      [{ w: 14, h: 12, players: 5, seed: 11, guard: false }, { oneArmyStandsGuard: false, offensiveKillRate: 60, defensiveKillRate: 70 }],
      [{ w: 14, h: 12, players: 5, seed: 12, guard: true }, { multiAttack: true }],
      [{ w: 12, h: 10, players: 4, seed: 13, fog: false }, { offensiveKillRate: 75, defensiveKillRate: 50 }],
      [{ w: 12, h: 10, players: 6, seed: 14, commanders: true }, undefined],
    ];
    for (const [b, settings] of boards) {
      const game = benchGame(b);
      const r = check(game.input, 77 + (b.seed ?? 0), 60, settings);
      expect(r.compared).toBe(60);
      if (b.commanders) expect(r.cone).toBe(0);
      else expect(r.cone).toBe(60);
    }
  }, 60_000);

  it('with teams, Order Priority and a Diplomacy card in force', () => {
    const game = benchGame({ w: 12, h: 10, players: 5, seed: 21 });
    const { graph, board, me } = game;
    const next = rng(5);
    const mine = myOrders(game.input, next);
    const seats = game.seats.filter((p) => p !== me);
    const teams = new Map<number, number>([[me, 0], [seats[0]!, 0], ...seats.slice(1).map((p): [number, number] => [p, 1])]);
    const base = { graph, board, deploys: mine.deploys, teams, orderPriority: [me], blockedAttacks: [{ player: seats[1]!, against: me }, { player: me, against: seats[2]! }] };
    const prepared = prepareTurn({ ...base, player: me, orders: mine.orders });
    let cone = 0;
    for (const o of replies(game.input, mine.orders, next, 80)) {
      const full = simulateTurn({ ...base, deploys: [...mine.deploys, ...o.deploys], orders: [{ player: me, orders: mine.orders }, ...o.orders], moveOrder: o.moveOrder });
      const patch = withOthers(prepared, o);
      if (!patch.whole) cone++;
      for (const [id, t] of full.territories) expect(patch.at(id), `territory ${id}`).toEqual(t);
    }
    expect(cone).toBe(80);
  });

  it('a card play of the prepared player, or territories added to the board, are resolved exactly too', () => {
    const game = benchGame({ w: 12, h: 10, players: 4, seed: 31 });
    const { graph, board, me } = game;
    const next = rng(9);
    const mine = myOrders(game.input, next);
    const start = simTerritories(board);
    const myLand = [...start].filter(([, t]) => t.owner === me).map(([id]) => id);
    const airlifts = [{ player: me, from: myLand[0]!, to: myLand[1]!, armies: 2 }];
    const base = { graph, board, deploys: mine.deploys, airlifts };
    const prepared = prepareTurn({ ...base, player: me, orders: mine.orders });
    for (const o of replies(game.input, mine.orders, next, 30)) {
      const full = simulateTurn({ ...base, deploys: [...mine.deploys, ...o.deploys], orders: [{ player: me, orders: mine.orders }, ...o.orders], moveOrder: o.moveOrder });
      const patch = withOthers(prepared, o);
      expect(patch.whole).toBe(true);
      for (const [id, t] of full.territories) expect(patch.at(id)).toEqual(t);
    }
    // Two territories off the map, as the headroom table's filler orders use.
    const plain = prepareTurn({ graph, board, deploys: mine.deploys, player: me, orders: mine.orders });
    const [a, b] = [100_001, 100_002];
    const opp = game.seats.find((p) => p !== me && [...start.values()].some((t) => t.owner === p))!;
    const stack = [...start].find(([id, t]) => t.owner === opp && neighborsOf(graph, id).some((x) => start.get(x)?.owner === me))![0];
    const target = neighborsOf(graph, stack).find((x) => start.get(x)?.owner === me)!;
    const wide = { ...graph, neighbors: new Map([...graph.neighbors, [a, [b]], [b, [a]]]) };
    const extra = new Map([[a, { owner: opp, armies: 50 }], [b, { owner: opp, armies: 1 }]]);
    for (const fillers of [0, 1, 3, 7]) {
      for (const first of [[me, opp], [opp, me]]) {
        const orders = [{ player: opp, orders: [...Array.from({ length: fillers }, () => ({ from: a, to: b, armies: 1 })), { from: stack, to: target, armies: 500 }] }];
        const deploys = [{ player: opp, territoryId: stack, armies: 40 }];
        const full = simulateTurn({ graph: wide, board, start: new Map([...start, ...extra]), deploys: [...mine.deploys, ...deploys], orders: [{ player: me, orders: mine.orders }, ...orders], moveOrder: first });
        const patch = withOthers(plain, { deploys, orders, moveOrder: first, graph: wide, start: extra });
        expect(patch.whole).toBe(false);
        for (const [id, t] of full.territories) expect(patch.at(id), `territory ${id}`).toEqual(t);
      }
    }
  });

  it('the turn after a patch is the turn simulated on the whole board it leaves', () => {
    const boards: NonNullable<Parameters<typeof benchGame>[0]>[] = [
      { w: 12, h: 10, players: 5, seed: 51 },
      { w: 12, h: 10, players: 4, seed: 52, commanders: true },
      { w: 10, h: 8, players: 4, seed: 53, guard: false },
    ];
    for (const b of boards) {
      const game = benchGame(b);
      const { graph, board, me } = game;
      const next = rng(900 + (b.seed ?? 0));
      const mine = myOrders(game.input, next);
      const base = { graph, board, deploys: mine.deploys };
      const prepared = prepareTurn({ ...base, player: me, orders: mine.orders });
      let compared = 0;
      for (const o of replies(game.input, mine.orders, next, 40)) {
        const full = simulateTurn({ ...base, deploys: [...mine.deploys, ...o.deploys], orders: [{ player: me, orders: mine.orders }, ...o.orders], moveOrder: o.moveOrder });
        const patch = withOthers(prepared, o);
        expect(patch.whole).toBe(b.commanders === true);
        // Next turn: each of their orders' targets attacks on, with a deploy, as the look-ahead does.
        for (const side of o.orders) {
          for (const first of side.orders) {
            const on = neighborsOf(graph, first.to);
            if (!on.length) continue;
            const to = on[Math.floor(next() * on.length)]!;
            const again = {
              deploys: [{ player: side.player, territoryId: first.to, armies: Math.floor(next() * 9) }],
              orders: [{ player: side.player, orders: [{ from: first.to, to, armies: (full.territories.get(first.to)?.armies ?? 0) + 9, withCommander: true }] }],
              moveOrder: [side.player],
            };
            const whole = simulateTurn({ graph, board, start: full.territories, ...again });
            const after = turnAfter(prepared, patch, again);
            for (const [id, t] of whole.territories) expect(after.at(id), `territory ${id}`).toEqual(t);
            expect(after.log).toEqual(whole.log);
            expect(after.assumptions).toEqual(whole.assumptions);
            expect(after.eliminated).toEqual(whole.eliminated);
            compared++;
          }
        }
      }
      expect(compared).toBeGreaterThan(40);
    }
  });

  it('setTurnReplay(false) resolves every turn whole, to the same answer', () => {
    const game = benchGame({ w: 10, h: 8, players: 4, seed: 41 });
    const next = rng(3);
    const mine = myOrders(game.input, next);
    const prepared = prepareTurn({ graph: game.graph, board: game.board, deploys: mine.deploys, player: game.me, orders: mine.orders });
    const all = replies(game.input, mine.orders, next, 20);
    const fast = all.map((o) => withOthers(prepared, o));
    setTurnReplay(false);
    try {
      const whole = all.map((o) => withOthers(prepareTurn({ graph: game.graph, board: game.board, deploys: mine.deploys, player: game.me, orders: mine.orders }), o));
      expect(whole.every((p) => p.whole)).toBe(true);
      expect(fast.some((p) => !p.whole)).toBe(true);
      for (const [i, p] of whole.entries()) for (const id of p.touched) expect(fast[i]!.at(id)).toEqual(p.at(id));
    } finally {
      setTurnReplay(true);
    }
  });
});
