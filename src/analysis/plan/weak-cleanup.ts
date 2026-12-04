// #870 (opt-in, off by default: `PlanOptions.experiments: ['weak-cleanup']` only, so every plan without it is
// byte-identical): cleaning up a weak opponent in a free-for-all, measured in the FFA arena (`playArenaFfa`,
// scripts/arena-ffa.mjs). Two further switches were measured and dropped: acting on a #818 route wholly in view (never
// fired under fog) and weighing a weak opponent's bonus break as a 1v1's (no gain, fewer eliminations in 4p).
//
// - `weak-cleanup`: a weak opponent's territory beside mine with at most CLEANUP_MAX_ARMIES armies is a pass 3
//   capture on a par with a neutral of the same cost (#281's empty-enemy machinery, guard on or off), sized for its
//   defenders plus what its owner can add before my attack lands — its stacks beside it moving in first and its
//   deploy estimate shared over its territories beside mine (strikes.ts's `needIfReinforced` model). Taken at that
//   size or not at all (no bare-cost fallback).
//
// "Weak" is `weakestNeighbours`: a player beside my land my armies in view plus income beat by OUTLOOK_RATIO at its
// armies in view plus its deploy estimate, none of its land in view hiding its armies. Only in a free-for-all with two or more opponents. Never a teammate, a truce
// partner (`truce.partners`), a player an enforced truce makes no foe, nor a territory `truce.noTarget` covers (part 4).
import { weakestNeighbours, type WeakNeighbour } from '../elimination-route.js';
import { neighborsOf } from '../graph.js';
import type { PlanCtx } from './state.js';

export const WEAK_CLEANUP = 'weak-cleanup';
/** The most armies a weak opponent's territory may stand on to be a clean-up capture. */
export const CLEANUP_MAX_ARMIES = 2;

/** Whether the experiment `name` is on. */
export const weakOn = (pc: Pick<PlanCtx, 'opts'>, name: string): boolean => pc.opts.experiments?.includes(name) === true;

/**
 * The weak opponents beside my land, weakest first, by player (empty unless `weak-cleanup` is on and the game is a
 * free-for-all with two or more opponents). Truce partners and players an enforced truce makes no foe are never weak.
 */
export function weakOpponents(pc: PlanCtx): Map<number, WeakNeighbour> {
  const out = new Map<number, WeakNeighbour>();
  if (!weakOn(pc, WEAK_CLEANUP) || pc.profile.format !== 'ffa' || pc.profile.opponents < 2) return out;
  const friends = new Set<number>([...pc.allies, ...pc.truce.partners, ...pc.truce.enforced]);
  const incomes = new Map<number, { estimate: number }>();
  for (const p of pc.estimates.keys()) {
    if (!pc.foe(p)) friends.add(p);
    else incomes.set(p, { estimate: pc.deployOf(p) });
  }
  // A player with land in view whose armies are hidden is never weak: weakestNeighbours counts a hidden count as 0
  // (right for #818's report, which says so), which made a mostly-fogged player read weaker than it is.
  const hidden = new Set<number>();
  for (const t of pc.board.territories) if (t.owner.kind === 'player' && t.armies === null) hidden.add(t.owner.playerId);
  const rows = weakestNeighbours({ graph: pc.g, board: pc.board, me: pc.me, friends, income: pc.income, incomes });
  for (const r of rows) if (!friends.has(r.player) && !hidden.has(r.player)) out.set(r.player, r);
  return out;
}

/**
 * The clean-up capture's size: what `t`'s owner can add before my attack lands — its stacks beside `t` moving in first (each less its
 * guard, in view only) plus its deploy estimate shared over its territories beside mine (#774).
 */
export function weakExtraAt(pc: PlanCtx, reinforcementAt: (t: number) => number, t: number): number {
  const st = pc.territories.get(t);
  if (st?.owner.kind !== 'player') return 0;
  const p = st.owner.playerId;
  let gather = 0;
  for (const n of neighborsOf(pc.g, t)) {
    const x = pc.territories.get(n);
    if (x?.owner.kind === 'player' && x.owner.playerId === p && x.armies !== null) gather += Math.max(0, x.armies - pc.guard);
  }
  let fronts = 0;
  for (const [id, x] of pc.territories)
    if (x.owner.kind === 'player' && x.owner.playerId === p && neighborsOf(pc.g, id).some((m) => pc.mineSet.has(m))) fronts++;
  return gather + Math.ceil(reinforcementAt(t) / Math.max(1, fronts));
}
