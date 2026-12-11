// Per-bonus geometry: flattened membership, borders, entry points, and an
// "easiest bonus" ranking. Pure and deterministic.

import type { Bonus } from '../normalize.js';
import { neighborsOf, type MapGraph } from './graph.js';

export interface BonusAnalysis {
  bonusId: number;
  name: string;
  value: number;
  /** Every territory, superbonus members flattened, sorted. */
  territoryIds: number[];
  /** Direct member bonuses (non-empty only for a superbonus). */
  memberBonusIds: number[];
  isSuperbonus: boolean;
  /** Territories in the bonus with a neighbour outside it. */
  borderTerritoryIds: number[];
  /** Territories outside the bonus adjacent to it. */
  entryPointIds: number[];
  valuePerTerritory: number;
  /** `value / borders`, or the full value when the bonus has no border. */
  valuePerBorder: number;
  /**
   * Ease score: `value / (territories + borders)` — the cost to take it plus the
   * cost to hold it. Higher is easier. 0 for an empty bonus.
   */
  score: number;
}

const byNum = (a: number, b: number) => a - b;

/**
 * The bonuses of `ids` that pay: worth more than 0 at the values `bonuses` carries (the game's, with its overrides —
 * the tools' `mapOf`). A bonus worth 0 pays nothing and one worth less costs income, so neither is ever reported as a
 * completion. The planner's own `expected.bonusesCompleted` lists every bonus the plan leaves held in full whatever its
 * value (the golden corpus hashes it), so every report of completions goes through this. Order kept.
 */
export function paidCompletions(bonuses: { readonly bonusById: ReadonlyMap<number, { value: number }> }, ids: readonly number[]): number[] {
  return ids.filter((id) => (bonuses.bonusById.get(id)?.value ?? 0) > 0);
}

const flattened = new WeakMap<MapGraph, Map<number, readonly number[]>>();

/**
 * All territories of a bonus, flattening member bonuses (cycle-safe). Unknown bonus → `[]`.
 * Remembered per graph and frozen: the planner asks for the same bonus thousands of times in
 * one plan (it was most of a plan's time on a large map), and a graph's bonuses never change.
 */
export function bonusTerritories(g: MapGraph, bonusId: number): readonly number[] {
  let cache = flattened.get(g);
  if (!cache) flattened.set(g, (cache = new Map()));
  const hit = cache.get(bonusId);
  if (hit) return hit;
  const out = new Set<number>();
  const seen = new Set<number>();
  const visit = (id: number) => {
    const b = g.bonusById.get(id);
    if (!b || seen.has(id)) return;
    seen.add(id);
    for (const t of b.territoryIds) out.add(t);
    for (const sub of b.bonusIds) visit(sub);
  };
  visit(bonusId);
  const ts = Object.freeze([...out].sort(byNum));
  cache.set(bonusId, ts);
  return ts;
}

interface Containing {
  from: readonly Bonus[];
  count: number;
  by: Map<number, Bonus[]>;
  /** Each bonus object's (first) place in the map's list. */
  place: Map<Bonus, number>;
  /** Every id `bonusById` holds is in the map's list, so `by` finds every bonus `bonusById` has. */
  listed: boolean;
}
const containing = new WeakMap<MapGraph, Containing>();
const NO_BONUSES: readonly Bonus[] = Object.freeze([]);

function containingOf(g: MapGraph): Containing {
  const from = g.map.bonuses;
  const hit = containing.get(g);
  if (hit && hit.from === from && hit.count === from.length) return hit;
  const by = new Map<number, Bonus[]>();
  const place = new Map<Bonus, number>();
  const ids = new Set<number>();
  for (const [i, b] of from.entries()) {
    ids.add(b.id);
    if (!place.has(b)) place.set(b, i);
    for (const t of bonusTerritories(g, b.id)) {
      const list = by.get(t);
      if (list) list.push(b);
      else by.set(t, [b]);
    }
  }
  const made = { from, count: from.length, by, place, listed: [...g.bonusById.keys()].every((id) => ids.has(id)) };
  containing.set(g, made);
  return made;
}

/**
 * The bonuses whose territories ({@link bonusTerritories}, member bonuses flattened) include `territoryId`, in the
 * order the map lists them: exactly `g.map.bonuses.filter((b) => bonusTerritories(g, b.id).includes(territoryId))`.
 * Remembered per graph (built again when the map's bonus list is replaced or changes length): a territory is in a
 * handful of bonuses, and the planner asked every bonus on the map (hundreds on a large one) whether it holds this
 * territory, for every border it values. The bonus objects are the map's own, so a value is read as it is now.
 */
export function bonusesContaining(g: MapGraph, territoryId: number): readonly Bonus[] {
  return containingOf(g).by.get(territoryId) ?? NO_BONUSES;
}

/**
 * The map's bonuses that have a territory among `territories`, in the map's order (each object once): what keeping
 * the bonuses of `g.map.bonuses` with a member among them gives, without reading them all.
 */
export function bonusesWithAny(g: MapGraph, territories: Iterable<number>): Bonus[] {
  const { by, place } = containingOf(g);
  const found = new Set<Bonus>();
  for (const t of territories) for (const b of by.get(t) ?? NO_BONUSES) found.add(b);
  return [...found].sort((a, b) => place.get(a)! - place.get(b)!);
}

/**
 * The bonuses `g.bonusById` holds that have a territory among `territories`, ascending by id: exactly what reading
 * every bonus on the map in id order and keeping those with a member among them gives, without reading them all.
 * The objects are `bonusById`'s (a plan input read back from a file holds copies in the map's list), and a graph
 * whose `bonusById` has an id the map's list lacks is read the long way.
 */
export function bonusesTouching(g: MapGraph, territories: Iterable<number>): Bonus[] {
  const index = containingOf(g);
  const among = territories instanceof Set ? (territories as ReadonlySet<number>) : new Set(territories);
  if (!index.listed)
    return [...g.bonusById.values()].sort((a, b) => a.id - b.id).filter((b) => bonusTerritories(g, b.id).some((t) => among.has(t)));
  const ids = new Set<number>();
  for (const t of among) for (const b of index.by.get(t) ?? NO_BONUSES) ids.add(b.id);
  const out: Bonus[] = [];
  for (const id of [...ids].sort(byNum)) {
    const b = g.bonusById.get(id);
    if (b) out.push(b);
  }
  return out;
}

export function analyzeBonus(g: MapGraph, bonusId: number): BonusAnalysis | undefined {
  const b = g.bonusById.get(bonusId);
  if (!b) return undefined;
  const territoryIds = [...bonusTerritories(g, bonusId)];
  const inside = new Set(territoryIds);
  const borders: number[] = [];
  const entries = new Set<number>();
  for (const t of territoryIds) {
    let border = false;
    for (const n of neighborsOf(g, t)) {
      if (inside.has(n)) continue;
      border = true;
      entries.add(n);
    }
    if (border) borders.push(t);
  }
  const size = territoryIds.length;
  return {
    bonusId: b.id,
    name: b.name,
    value: b.value,
    territoryIds,
    memberBonusIds: [...b.bonusIds].sort(byNum),
    isSuperbonus: b.bonusIds.length > 0,
    borderTerritoryIds: borders,
    entryPointIds: [...entries].sort(byNum),
    valuePerTerritory: size ? b.value / size : 0,
    valuePerBorder: borders.length ? b.value / borders.length : b.value,
    score: size ? b.value / (size + borders.length) : 0,
  };
}

/**
 * Each entry point of a bonus (a territory outside it next to one of its territories) with
 * the number of its territories that entry point borders, ascending by id. One that borders
 * two or more is a double border: a single stack there threatens several members at once.
 * Unknown bonus → empty.
 */
export function entryTouches(g: MapGraph, bonusId: number): Map<number, number> {
  const inside = new Set(bonusTerritories(g, bonusId));
  const touches = new Map<number, number>();
  for (const t of inside)
    for (const n of neighborsOf(g, t)) if (!inside.has(n)) touches.set(n, (touches.get(n) ?? 0) + 1);
  return new Map([...touches].sort((a, b) => a[0] - b[0]));
}

/** Every bonus on the map, in map order. */
export function analyzeBonuses(g: MapGraph): BonusAnalysis[] {
  return g.map.bonuses.map((b) => analyzeBonus(g, b.id)!);
}

interface RankOptions {
  /** Drop bonuses worth less than this (default 1: only positive bonuses). */
  minValue?: number;
  limit?: number;
}

/** Bonuses ordered easiest first: score desc, then value desc, size asc, id asc. */
export function rankBonuses(g: MapGraph, opts: RankOptions = {}): BonusAnalysis[] {
  const minValue = opts.minValue ?? 1;
  const ranked = analyzeBonuses(g)
    .filter((b) => b.value >= minValue)
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.value - a.value ||
        a.territoryIds.length - b.territoryIds.length ||
        a.bonusId - b.bonusId,
    );
  return opts.limit !== undefined ? ranked.slice(0, opts.limit) : ranked;
}
