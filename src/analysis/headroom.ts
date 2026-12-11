// The headroom table (#275 a): for every border of mine, the smallest single deploy by a neighbouring
// opponent that takes it after my orders, and what falls with it. Pure and deterministic; ties resolve
// on ascending ids.
//
// The play session worked this out by hand every turn, and it was the most useful number it had: a
// hold sized for an estimate is only as good as the estimate, and the estimate is a floor (#275,
// pattern 1). Headroom says how wrong the estimate may be before a border goes.
//
// A border is a territory I hold after my orders, unanswered (captures included), beside a territory
// of an opponent whose armies are in view. For each such stack the opponent deploys d on it and attacks
// the border with everything the stack can move (its commander too), on the turn simulator
// (turn-sim.ts) with my deploys and orders, under both move orders unless the first mover is known, and
// at every place in the zigzag it can reach: it may hold the attack back behind filler orders (assumed
// to have them), so it lands before my first order, between two, or after my last — a border my later
// orders drain is met drained. Places where the same number of my orders touching the border or the
// stack has run are alike, and only one of each is tried.
// The border's headroom is the smallest d that leaves the opponent holding it at the end of the turn,
// over every stack beside it and both orders; 0 when a stack already takes it with no deploy. One
// opponent and one attack: two stacks together, several opponents, chains, cards and Local Deployment's
// bound on where the deploy lands are not tried (warapp_check_plan's stress test tries several).
//
// What falls with it: the bonuses I hold after my orders that it is in, and `behind` — my territories
// beside it that face no enemy, one step behind it — with `behindIncome`, the bonuses they complete
// that the border's own fall does not already break. And `breach` (#275, pattern 2): the territories
// within two steps behind it that only it shields (src/analysis/breach.ts: none faces an enemy or the
// fog, and no other front of mine is within two steps of them), with the bonuses I hold that they are
// in (the border's own left out) — what a breach walks into when the interior holds nothing: only a
// territory none of mine beside it (itself included) holds the stack that takes the border at its
// headroom counts, and with no deploy taking it the breach is empty. The
// planner counts BREACH_WEIGHT of it in the border's value with the guard off; the row gives it always.

import type { BoardState } from '../board.js';
import { bonusTerritories } from './bonuses.js';
import { breachBehind } from './breach.js';
import { neutralizeSeats } from './static-seats.js';
import { armiesToTake, COMMANDER_STRENGTH } from './combat.js';
import type { MapGraph } from './graph.js';
import { neighborsOf } from './graph.js';
import { prepareTurn, simTerritories, withOthers, type SimOrder, type SimSettings, type SimTerritory, type TurnPatch } from './turn-sim.js';

export interface HeadroomInput {
  graph: MapGraph;
  board: BoardState;
  me: number;
  deploys: readonly { territoryId: number; armies: number }[];
  /** My attacks and transfers, in the order they will be submitted. */
  moves: readonly SimOrder[];
  settings?: SimSettings;
  teams?: ReadonlyMap<number, number>;
  /** Who moves first this turn, when known; otherwise both orders are tried. */
  firstMover?: 'me' | 'opponent';
  /** I play an Order Priority card this turn. */
  orderPriority?: boolean;
  /**
   * #618: my Airlift plays, in order: after every deploy and before every move (phase 43), as the stress test
   * carries them out, so a border an Airlift lands on is met with those armies.
   */
  airlifts?: readonly { from: number; to: number; armies: number; commander?: boolean }[];
  /**
   * #270: static seats (src/analysis/static-seats.ts `staticSeats`): their territories are read as
   * neutrals, so they get no row, as the planner reads them.
   */
  staticSeats?: ReadonlySet<number> | ReadonlyMap<number, unknown>;
}

export interface HeadroomRow {
  territory: number;
  /** Armies on it after my orders, unanswered. */
  armies: number;
  /** The opponent and its stack that need the smallest deploy. */
  opponent: number;
  from: number;
  /** The smallest single deploy on `from` that takes it; `null` when none up to {@link HEADROOM_CAP} does. */
  deploy: number | null;
  /** Only when the first mover is unknown and the smallest deploy needs one order: who moves first then. */
  firstMover?: 'me' | 'opponent';
  /** My bonuses (held after my orders) it breaks, ascending by id. */
  bonuses: { id: number; value: number }[];
  /** My territories beside it that face no enemy (one step behind it), ascending. */
  behind: number[];
  /** The positive bonuses those complete that its own fall does not already break. */
  behindIncome: number;
  /**
   * #275: what a breach of it opens — my territories within two steps behind it that only it shields
   * (ascending), and the income of the bonuses I hold that they are in, its own left out.
   */
  breach: { territories: number[]; income: number };
}

/**
 * How many of my `n` orders run before the opponent's order `k` (0-based) in a two-player zigzag: its k-th order runs in
 * round k, after my k orders and, when I lead that round, one more; capped at `n`. A side leads the even rounds when it
 * moves first, the odd ones otherwise. Pure.
 */
export function myOrdersBefore(k: number, n: number, meFirst: boolean): number {
  return Math.min(n, k + ((k % 2 === 0) === meFirst ? 1 : 0));
}

/** The largest deploy searched; a border no deploy up to it takes has `deploy: null`. */
export const HEADROOM_CAP = 100_000;

const byNum = (a: number, b: number) => a - b;

export function headroomTable(input: HeadroomInput): HeadroomRow[] {
  const { graph, me } = input;
  const board = input.staticSeats ? neutralizeSeats(input.board, input.staticSeats) : input.board;
  const teams = input.teams;
  const start = simTerritories(board);
  const sameTeam = (a: number, b: number) => teams !== undefined && teams.get(a) !== undefined && teams.get(a) === teams.get(b);
  const enemy = (owner: SimTerritory['owner'] | undefined): owner is number => typeof owner === 'number' && owner !== me && !sameTeam(owner, me);
  const myDeploys = input.deploys.map((d) => ({ player: me, territoryId: d.territoryId, armies: d.armies }));
  const myOrders = input.moves.map((m) => ({ ...m }));
  const rates = { offensiveKillRate: input.settings?.offensiveKillRate, defensiveKillRate: input.settings?.defensiveKillRate };
  const guard = input.settings?.oneArmyStandsGuard === false ? 0 : 1;

  // The opponent may hold its attack back behind filler orders (any transfer of its own), so it can land
  // after any number of my orders: before my first, between two, or after my last. The fillers run between
  // two territories of its own outside the map (ids past the map's), which touch nothing on the board.
  const maxId = Math.max(0, ...graph.territoryById.keys(), ...start.keys());
  const FILL_A = maxId + 1;
  const FILL_B = maxId + 2;
  const fillGraph: MapGraph = {
    ...graph,
    neighbors: new Map([...graph.neighbors, [FILL_A, [FILL_B]], [FILL_B, [FILL_A]]]),
  };
  const fills = new Map<number, Map<number, SimTerritory>>();
  const fillStart = (player: number): Map<number, SimTerritory> => {
    let f = fills.get(player);
    if (!f) {
      f = new Map([
        [FILL_A, { owner: player, armies: myOrders.length + 2 + guard }],
        [FILL_B, { owner: player, armies: guard }],
      ]);
      fills.set(player, f);
    }
    return f;
  };

  // My orders are resolved once on their own; each attack tried is that turn with one opponent's orders added, which
  // runs again only the orders of mine the attack can meet (`withOthers`: exactly the whole turn's outcome).
  const prepared = prepareTurn({
    graph,
    board,
    start,
    deploys: myDeploys,
    player: me,
    orders: myOrders,
    ...(input.settings ? { settings: input.settings } : {}),
    ...(teams ? { teams } : {}),
    ...(input.orderPriority ? { orderPriority: [me] } : {}),
    ...(input.airlifts?.length ? { airlifts: input.airlifts.map((a) => ({ player: me, ...a })) } : {}),
  });
  const run = (attack: { player: number; from: number; to: number; deploy: number; fillers: number }, first: 'me' | 'opponent'): TurnPatch =>
    withOthers(prepared, {
      deploys: attack.deploy > 0 ? [{ player: attack.player, territoryId: attack.from, armies: attack.deploy }] : [],
      orders: [
        {
          player: attack.player,
          orders: [
            ...Array.from({ length: attack.fillers }, () => ({ from: FILL_A, to: FILL_B, armies: 1 })),
            {
              from: attack.from,
              to: attack.to,
              armies: (start.get(attack.from)?.armies ?? 0) + attack.deploy,
              ...(start.get(attack.from)?.commander === attack.player ? { withCommander: true } : {}),
            },
          ],
        },
      ],
      moveOrder: first === 'me' ? [me, attack.player] : [attack.player, me],
      ...(attack.fillers ? { graph: fillGraph, start: fillStart(attack.player) } : {}),
    });

  /**
   * The filler counts worth trying for an attack from `s` on `b`: the attack, as the opponent's order
   * `k` (0-based), runs after `myOrdersBefore(k)` of my orders (zigzag, every order taking its slot). Two
   * counts are alike when the same number of my orders touching `b` or `s` (from or to) ran before the
   * attack: the attack meets the same armies and the same later orders. One count per kind, fewest first.
   */
  const fillerCounts = (b: number, s: number, first: 'me' | 'opponent'): number[] => {
    const n = myOrders.length;
    const meFirst = input.orderPriority === true || first === 'me';
    const touches = myOrders.map((o) => o.from === b || o.to === b || o.from === s || o.to === s);
    // touchedBefore[m]: how many of my first m orders touch b or s.
    const touchedBefore = [0];
    for (const t of touches) touchedBefore.push(touchedBefore[touchedBefore.length - 1]! + (t ? 1 : 0));
    const seen = new Set<number>();
    const out: number[] = [];
    for (let k = 0; k <= n; k++) {
      const kind = touchedBefore[myOrdersBefore(k, n, meFirst)]!;
      if (seen.has(kind)) continue;
      seen.add(kind);
      out.push(k);
    }
    return out;
  };

  const baseline = prepared.result;
  const mineAfter = new Set([...baseline.territories].filter(([, t]) => t.owner === me).map(([id]) => id));
  const bonusIds = [...graph.bonusById.keys()].sort(byNum);
  const held = bonusIds.filter((id) => {
    const ts = bonusTerritories(graph, id);
    return ts.length > 0 && ts.every((t) => mineAfter.has(t));
  });
  const value = (id: number) => graph.bonusById.get(id)?.value ?? 0;
  /** A territory of mine beside an enemy stack (its owner shown, armies in view). */
  const facesEnemy = (id: number) => neighborsOf(graph, id).some((n) => enemy(start.get(n)?.owner));
  /** #275: a territory of mine beside an enemy stack or the fog (an owner the board does not show). */
  const front = (id: number) => neighborsOf(graph, id).some((n) => enemy(start.get(n)?.owner) || (start.get(n)?.owner ?? 'unknown') === 'unknown');

  /** What `player`'s stack on `s` sends with no deploy (its commander counted). */
  const sendsFrom = (s: number, player: number) =>
    Math.max(0, (start.get(s)?.armies ?? 0) - guard) + (start.get(s)?.commander === player ? COMMANDER_STRENGTH : 0);
  const rows: HeadroomRow[] = [];
  for (const b of [...mineAfter].sort(byNum)) {
    const stacks = neighborsOf(graph, b)
      .filter((n) => enemy(start.get(n)?.owner))
      .sort(byNum);
    if (!stacks.length) continue;
    const there = baseline.territories.get(b)!;
    let best: { opponent: number; from: number; deploy: number | null; firstMover?: 'me' | 'opponent' } | undefined;
    const orders: ('me' | 'opponent')[] = input.firstMover ? [input.firstMover] : ['me', 'opponent'];
    for (const s of stacks) {
      const player = start.get(s)!.owner as number;
      const takes = (d: number, first: 'me' | 'opponent', fills: readonly number[]) =>
        fills.some((fillers) => run({ player, from: s, to: b, deploy: d, fillers }, first).at(b)?.owner === player);
      const found = orders.map((first) => {
        // A guess from the board after my orders: what takes it, less what the stack sends.
        const defenders = there.armies + (there.commander === me ? COMMANDER_STRENGTH : 0);
        const sends = sendsFrom(s, player);
        const guess = Math.max(0, (armiesToTake(defenders, rates) ?? HEADROOM_CAP) - sends);
        const fills = fillerCounts(b, s, first);
        return { first, deploy: smallest((d) => takes(d, first, fills), Math.min(guess, HEADROOM_CAP)) };
      });
      const min = found.reduce<number | null>((m, f) => (f.deploy === null ? m : m === null ? f.deploy : Math.min(m, f.deploy)), null);
      const firstMover =
        orders.length > 1 && min !== null && found.filter((f) => f.deploy === min).length === 1 ? found.find((f) => f.deploy === min)!.first : undefined;
      if (!best || (min !== null && (best.deploy === null || min < best.deploy)))
        best = { opponent: player, from: s, deploy: min, ...(firstMover ? { firstMover } : {}) };
    }
    const bonuses = held.filter((id) => bonusTerritories(graph, id).includes(b));
    const behind = neighborsOf(graph, b)
      .filter((n) => mineAfter.has(n) && !facesEnemy(n))
      .sort(byNum);
    const behindIncome = held
      .filter((id) => !bonuses.includes(id) && bonusTerritories(graph, id).some((t) => behind.includes(t)))
      .reduce((n, id) => n + Math.max(0, value(id)), 0);
    // The stack that takes it at its headroom; a territory behind is hollow when none of mine beside
    // it (itself included) holds as many after my orders. No deploy takes it: nothing to breach.
    const taker = best!.deploy === null ? 0 : sendsFrom(best!.from, best!.opponent) + best!.deploy;
    const hollow = (x: number) =>
      [x, ...neighborsOf(graph, x)].every((y) => {
        const at = baseline.territories.get(y);
        return y === b || !mineAfter.has(y) || (at?.armies ?? 0) + (at?.commander === me ? COMMANDER_STRENGTH : 0) < taker;
      });
    const breach = taker > 0 ? breachBehind(graph, mineAfter, front, b, new Set(), hollow) : { ids: [], income: 0 };
    rows.push({
      territory: b,
      armies: there.armies,
      opponent: best!.opponent,
      from: best!.from,
      deploy: best!.deploy,
      ...(best!.firstMover ? { firstMover: best!.firstMover } : {}),
      bonuses: bonuses.map((id) => ({ id, value: value(id) })),
      behind,
      behindIncome,
      breach: { territories: breach.ids, income: breach.income },
    });
  }
  return rows.sort((a, b) => (a.deploy ?? Infinity) - (b.deploy ?? Infinity) || a.territory - b.territory);
}

/**
 * The smallest d in [0, HEADROOM_CAP] with `ok(d)`, `ok` taken to be monotone (more armies never take
 * less), starting from `guess`; `null` when even the cap fails.
 */
export function smallest(ok: (d: number) => boolean, guess: number): number | null {
  let lo: number;
  let hi: number;
  if (ok(guess)) {
    if (guess === 0) return 0;
    // Below the guess: gallop down, then bisect.
    hi = guess;
    let step = 1;
    lo = guess - step;
    while (lo > 0 && ok(lo)) {
      hi = lo;
      step *= 2;
      lo = Math.max(0, hi - step);
    }
    if (lo === 0 && ok(0)) return 0;
  } else {
    if (guess >= HEADROOM_CAP) return null;
    lo = guess;
    let step = Math.max(1, guess);
    hi = Math.min(HEADROOM_CAP, guess + step);
    while (!ok(hi)) {
      if (hi >= HEADROOM_CAP) return null;
      lo = hi;
      step *= 2;
      hi = Math.min(HEADROOM_CAP, hi + step);
    }
  }
  // ok(hi), !ok(lo)
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (ok(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}
