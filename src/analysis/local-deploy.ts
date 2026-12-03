// Local Deployment (GameFeed `LocalDeployments`): armies earned from a bonus may
// only be deployed on that bonus's territories; the rest of the income (base
// income — MinimumArmyBonus, or floor(territories / BonusArmyPer) when larger — card
// armies, cities) may go anywhere; a 0-value bonus makes no pool. Read from the client
// bundle's income and deploy check (docs/WARAPP-API.md), not yet seen live.
// Pure and deterministic.

import { bonusTerritories } from './bonuses.js';
import type { MapGraph } from './graph.js';

/** One held bonus's armies, deployable only on its own territories. */
interface DeployPool {
  bonusId: number;
  name: string;
  /** Armies in the pool (the bonus's value; trimmed only when the income is smaller than every pool together). */
  value: number;
  /** Every territory of the bonus (superbonus members flattened), sorted. */
  territoryIds: number[];
}

export interface DeployPools {
  /** Armies that may be deployed anywhere: the income minus every bonus pool. */
  anywhere: number;
  /** One pool per held bonus worth more than 0, innermost (fewest territories) first, then by id. */
  bonuses: DeployPool[];
  /** Armies cut from the pools because the income was smaller than their sum (0 normally). */
  trimmed: number;
}

/**
 * The deploy pools for a player holding `held` with this turn's `income`: one per
 * fully held bonus of positive value (a superbonus gets its own pool over all its
 * territories, beside its member bonuses' pools), and the rest anywhere.
 */
export function deployPools(g: MapGraph, held: ReadonlySet<number>, income: number): DeployPools {
  const bonuses: DeployPool[] = [];
  for (const b of g.map.bonuses) {
    if (b.value <= 0) continue;
    const ts = bonusTerritories(g, b.id);
    if (!ts.length || !ts.every((t) => held.has(t))) continue;
    bonuses.push({ bonusId: b.id, name: b.name, value: b.value, territoryIds: [...ts] });
  }
  bonuses.sort((a, b) => a.territoryIds.length - b.territoryIds.length || a.bonusId - b.bonusId);
  const total = bonuses.reduce((s, p) => s + p.value, 0);
  let trimmed = 0;
  // Never more pooled armies than the income: trim the outermost pools first.
  for (let i = bonuses.length - 1, over = total - Math.max(0, income); i >= 0 && over > 0; i--) {
    const cut = Math.min(over, bonuses[i]!.value);
    bonuses[i]!.value -= cut;
    over -= cut;
    trimmed += cut;
  }
  return { anywhere: Math.max(0, income - (total - trimmed)), bonuses, trimmed };
}

interface PoolCharge {
  /** Deployed armies no bonus pool could absorb: they draw on {@link DeployPools.anywhere}. */
  anywhereUsed: number;
  /** Armies each bonus pool absorbed, by bonus id. */
  used: Map<number, number>;
  /** #842: per deployed territory, the armies no pool absorbed (they sum to `anywhereUsed`); absent when 0. */
  outside: Map<number, number>;
}

/**
 * Charge deploys (armies by territory) to the pools so that as few armies as possible
 * draw on the anywhere pool: a maximum flow from the deployed territories to the bonus
 * pools that contain them (each pool capped at its value). The deploys are valid
 * exactly when `anywhereUsed ≤ anywhere`.
 *
 * Exact for any bonus layout — nested (member bonuses inside a superbonus) or
 * overlapping without nesting. A greedy pass (innermost pool first, lowest territory
 * first) seeds the flow; augmenting paths then move armies between pools until no
 * more can be absorbed (Ford–Fulkerson; deterministic: BFS in pool and id order).
 */
export function chargeDeploys(pools: DeployPools, deploys: ReadonlyMap<number, number>): PoolCharge {
  const ps = pools.bonuses;
  const left = new Map([...deploys].filter(([, n]) => n > 0).sort(([a], [b]) => a - b));
  /** flow[i]: armies from each territory charged to pool i. */
  const flow = ps.map(() => new Map<number, number>());
  const room = ps.map((p) => p.value);
  const add = (i: number, t: number, n: number) => {
    const f = (flow[i]!.get(t) ?? 0) + n;
    if (f) flow[i]!.set(t, f);
    else flow[i]!.delete(t);
    room[i]! -= n;
    left.set(t, left.get(t)! - n);
  };
  // Greedy seed: innermost pool first, its lowest territories first.
  ps.forEach((p, i) => {
    for (const t of p.territoryIds) {
      const take = Math.min(left.get(t) ?? 0, room[i]!);
      if (take > 0) add(i, t, take);
    }
  });
  const members = ps.map((p) => new Set(p.territoryIds));
  // Augment: from a territory with armies left, through pools (forward: any pool holding
  // the territory) and back (a territory already charged to that pool), to a pool with room.
  for (;;) {
    const start = [...left].filter(([, n]) => n > 0).map(([t]) => t);
    if (!start.length || room.every((r) => r <= 0)) break;
    const viaPool = new Map<number, number>(); // pool → territory it was reached from
    const viaTerr = new Map<number, number>(); // territory → pool it was reached from (-1: a start)
    for (const t of start) viaTerr.set(t, -1);
    const queue = [...start];
    let end = -1;
    while (queue.length && end < 0) {
      const t = queue.shift()!;
      for (let i = 0; i < ps.length && end < 0; i++) {
        if (viaPool.has(i) || !members[i]!.has(t)) continue;
        viaPool.set(i, t);
        if (room[i]! > 0) {
          end = i;
          break;
        }
        for (const u of [...flow[i]!.keys()].sort((a, b) => a - b)) {
          if (viaTerr.has(u)) continue;
          viaTerr.set(u, i);
          queue.push(u);
        }
      }
    }
    if (end < 0) break;
    // Walk the path back from the pool with room to its start; the bottleneck is the
    // pool's room, the start's armies left, and each reversed charge.
    const path: Array<[pool: number, terr: number]> = [];
    for (let i = end; ; ) {
      const t = viaPool.get(i)!;
      path.push([i, t]);
      const back = viaTerr.get(t)!;
      if (back < 0) break;
      i = back;
    }
    let n = Math.min(room[end]!, left.get(path[path.length - 1]![1])!);
    for (let k = 0; k < path.length - 1; k++) n = Math.min(n, flow[path[k + 1]![0]]!.get(path[k]![1])!);
    // Each step charges `terr` to `pool`; each earlier pool on the path releases the same territory.
    for (let k = 0; k < path.length; k++) {
      const [i, t] = path[k]!;
      add(i, t, n);
      if (k + 1 < path.length) add(path[k + 1]![0], t, -n);
    }
  }
  const used = new Map<number, number>();
  ps.forEach((p, i) => used.set(p.bonusId, p.value - room[i]!));
  let anywhereUsed = 0;
  const outside = new Map<number, number>();
  for (const [t, n] of left) {
    anywhereUsed += n;
    if (n > 0) outside.set(t, n);
  }
  return { anywhereUsed, used, outside };
}

/** #842: deploys that spend more outside the held bonuses' pools than may go anywhere ({@link poolOverspend}). */
export interface PoolOverspend {
  /** Armies that may go anywhere this turn, and how many the deploys draw on it. */
  anywhere: number;
  anywhereUsed: number;
  /** `anywhereUsed − anywhere`: the armies war.app refuses. */
  excess: number;
  /** The held pools not spent in full: their bonus, armies earned (`value`) and deployed inside (`used`). */
  short: { bonusId: number; name: string; value: number; used: number }[];
  /** Each deployed territory that draws on the anywhere pool: its deploy, the part no pool absorbed, its held pools. */
  territories: { territoryId: number; deployed: number; outside: number; bonuses: { bonusId: number; value: number }[] }[];
}

/**
 * #842: the Local Deployment check warapp_submit_turn refuses on (validateTurn) and warapp_check_plan warns of: the
 * deploys (armies by territory) of a player holding `held` with `income` draw more on the free armies than the
 * income leaves after its pools. `undefined` when they are allowed.
 */
export function poolOverspend(
  g: MapGraph,
  held: ReadonlySet<number>,
  income: number,
  deploys: ReadonlyMap<number, number>,
): PoolOverspend | undefined {
  const pools = deployPools(g, held, income);
  const use = chargeDeploys(pools, deploys);
  if (use.anywhereUsed <= pools.anywhere) return undefined;
  return {
    anywhere: pools.anywhere,
    anywhereUsed: use.anywhereUsed,
    excess: use.anywhereUsed - pools.anywhere,
    short: pools.bonuses
      .map((p) => ({ bonusId: p.bonusId, name: p.name, value: p.value, used: use.used.get(p.bonusId) ?? 0 }))
      .filter((p) => p.used < p.value),
    territories: [...use.outside]
      .sort(([a], [b]) => a - b)
      .map(([t, n]) => ({
        territoryId: t,
        deployed: deploys.get(t) ?? 0,
        outside: n,
        bonuses: pools.bonuses.filter((p) => p.territoryIds.includes(t)).map((p) => ({ bonusId: p.bonusId, value: p.value })),
      })),
  };
}

/**
 * #842: `deploys` cut to what the pools allow: the `excess` taken off the armies no pool absorbed, the largest such
 * part first (ties: the lower territory id). An army no pool absorbs only draws on the free armies, so each one cut
 * lowers the overspend by one. A territory cut to 0 is left out.
 */
export function clipToPools(deploys: ReadonlyMap<number, number>, over: PoolOverspend): Map<number, number> {
  const out = new Map(deploys);
  let cut = over.excess;
  const order = [...over.territories].sort((a, b) => b.outside - a.outside || a.territoryId - b.territoryId);
  for (const t of order) {
    if (cut <= 0) break;
    const n = Math.min(cut, t.outside);
    const left = (out.get(t.territoryId) ?? 0) - n;
    if (left > 0) out.set(t.territoryId, left);
    else out.delete(t.territoryId);
    cut -= n;
  }
  return out;
}

/**
 * #433: what `needs` (armies by territory, e.g. the gates' shortfalls next turn) lack under Local Deployment, for a
 * player holding `held` with `income`: a bonus's pool deploys only on its own territories, so each need is paid
 * from the pools of the bonuses it is in ({@link chargeDeploys}, as well as they can be split) and the rest from the
 * free income. `deployable` is the part of the income that can land on any of them: the free armies plus every pool
 * holding a need. Without a held bonus it is the plain shortfall, Σ needs − income (at least 0).
 */
export function poolShortfall(
  g: MapGraph,
  held: ReadonlySet<number>,
  income: number,
  needs: ReadonlyMap<number, number>,
): { short: number; deployable: number } {
  const pools = deployPools(g, held, income);
  const wanted = new Map([...needs].filter(([, n]) => n > 0));
  const { anywhereUsed } = chargeDeploys(pools, wanted);
  const deployable =
    pools.anywhere + pools.bonuses.reduce((n, p) => n + (p.territoryIds.some((t) => wanted.has(t)) ? p.value : 0), 0);
  return { short: Math.max(0, anywhereUsed - pools.anywhere), deployable };
}

/**
 * What an opponent may deploy anywhere under Local Deployment (#293): its free income — its base
 * income (never below `floor`) plus the Reinforcement card armies its estimate counts. Bonus armies
 * land only in their own bonus.
 */
export function freeIncome(base: number, floor: number, card = 0): number {
  return Math.max(floor, base) + Math.max(0, card);
}

/**
 * An opponent's deploy under Local Deployment on `on` (#180, #293), as the planner bounds it (#128)
 * and warapp_check_plan's stress test does: its free income ({@link freeIncome}) plus the pools of the
 * bonuses it could hold ({@link couldHoldBonusPools}) that contain one of `on`, never above the
 * estimate. A total read above that (a tracked figure, the fog prior) never lands on one border.
 * With per-territory income (`perTerritory`) the income no pool can carry (per-territory income on
 * territories the fog hides) may land anywhere too: what the estimate holds beyond every bonus it
 * could hold together counts as free (with no pools, the whole estimate reaches). Without it, nothing
 * beyond the free income and those pools does.
 */
export function enemyDeployReaching(
  estimate: number,
  free: number,
  pools: readonly { value: number; members: ReadonlySet<number> }[],
  on: readonly number[],
  perTerritory: boolean,
): number {
  const pooled = pools.reduce((n, q) => n + q.value, 0);
  const here = pools.reduce((n, q) => n + (on.some((t) => q.members.has(t)) ? q.value : 0), 0);
  const anywhere = perTerritory ? Math.max(Math.min(estimate, free), estimate - pooled) : free;
  return Math.min(estimate, anywhere + here);
}

/**
 * Each player's Local Deployment pools as far as the board can tell (#293): the bonuses (value above 0)
 * it could hold — none of their territories shown with another owner (`ownerOf` gives a player id, `null`
 * for an owner shown that is no player, `undefined` when the board hides the owner). For each of
 * `players`, sorted by bonus id. A bonus it visibly holds in full is one of them; so is one the fog hides.
 */
export function couldHoldBonusPools(
  g: MapGraph,
  players: readonly number[],
  ownerOf: (territory: number) => number | null | undefined,
): Map<number, { bonusId: number; value: number; members: ReadonlySet<number> }[]> {
  const out = new Map<number, { bonusId: number; value: number; members: ReadonlySet<number> }[]>();
  for (const p of players) out.set(p, []);
  for (const b of [...g.map.bonuses].sort((x, y) => x.id - y.id)) {
    if (b.value <= 0) continue;
    const ts = bonusTerritories(g, b.id);
    if (!ts.length) continue;
    const members = new Set(ts);
    for (const p of players)
      if (ts.every((t) => {
        const o = ownerOf(t);
        return o === undefined || o === p;
      }))
        out.get(p)!.push({ bonusId: b.id, value: b.value, members });
  }
  return out;
}
