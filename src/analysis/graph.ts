// Territory adjacency graph and breadth-first search over a GameMap.
//
// Pure and deterministic: adjacency lists are symmetrized, de-duplicated and
// sorted ascending, so every search visits neighbours in the same order and
// ties always resolve toward the lower territory id.

import type { Bonus, GameMap, Territory } from '../normalize.js';

export interface MapGraph {
  map: GameMap;
  territoryById: ReadonlyMap<number, Territory>;
  bonusById: ReadonlyMap<number, Bonus>;
  /** Sorted, symmetric neighbour lists; every territory has an entry. */
  neighbors: ReadonlyMap<number, readonly number[]>;
}

const EMPTY: readonly number[] = Object.freeze([]);

/**
 * Build the graph. A link is kept when either side declares it (maps are not
 * always symmetric); self-links and links to unknown territories are dropped.
 */
export function buildGraph(map: GameMap): MapGraph {
  const territoryById = new Map(map.territories.map((t) => [t.id, t]));
  const sets = new Map<number, Set<number>>();
  for (const t of map.territories) sets.set(t.id, new Set());
  for (const t of map.territories) {
    for (const n of t.connectedTo) {
      if (n === t.id || !territoryById.has(n)) continue;
      sets.get(t.id)!.add(n);
      sets.get(n)!.add(t.id);
    }
  }
  const neighbors = new Map<number, readonly number[]>();
  for (const [id, s] of sets) neighbors.set(id, [...s].sort((a, b) => a - b));
  return { map, territoryById, bonusById: new Map(map.bonuses.map((b) => [b.id, b])), neighbors };
}

export function neighborsOf(g: MapGraph, id: number): readonly number[] {
  return g.neighbors.get(id) ?? EMPTY;
}

interface BfsOptions {
  /** Territories the search may enter (sources are always included). */
  passable?: (id: number) => boolean;
}

/** Hop distance from the nearest source to every reachable territory. Unknown sources are ignored. */
export function bfsDistances(g: MapGraph, sources: Iterable<number>, opts: BfsOptions = {}): Map<number, number> {
  const dist = new Map<number, number>();
  const queue: number[] = [];
  for (const s of [...sources].sort((a, b) => a - b)) {
    if (g.territoryById.has(s) && !dist.has(s)) {
      dist.set(s, 0);
      queue.push(s);
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const v = queue[head]!;
    const d = dist.get(v)! + 1;
    for (const n of neighborsOf(g, v)) {
      if (dist.has(n) || (opts.passable && !opts.passable(n))) continue;
      dist.set(n, d);
      queue.push(n);
    }
  }
  return dist;
}

/** Shortest path (inclusive of both ends), or `null` when either end is unknown or unreachable. */
export function shortestPath(g: MapGraph, from: number, to: number): number[] | null {
  if (!g.territoryById.has(from) || !g.territoryById.has(to)) return null;
  const prev = new Map<number, number>([[from, from]]);
  const queue = [from];
  for (let head = 0; head < queue.length && !prev.has(to); head++) {
    const v = queue[head]!;
    for (const n of neighborsOf(g, v)) {
      if (prev.has(n)) continue;
      prev.set(n, v);
      queue.push(n);
    }
  }
  if (!prev.has(to)) return null;
  const path = [to];
  for (let v = to; v !== from; ) {
    v = prev.get(v)!;
    path.push(v);
  }
  return path.reverse();
}

/** Hops between two territories, or `null` when unknown or unreachable. */
export function distance(g: MapGraph, from: number, to: number): number | null {
  const p = shortestPath(g, from, to);
  return p ? p.length - 1 : null;
}

/**
 * The territories of `held` whose loss splits the rest of `held` beside them: those with neighbours in `held`
 * that, once the territory is taken out, no longer reach one another through `held` (the articulation points of
 * the land `held` makes). One walk over the land (Tarjan's low links, kept on a stack of our own so a long chain
 * of territories is no deeper than a loop), where asking each territory in turn walks the whole land every time.
 * Relies on the neighbour lists being symmetric and free of self-links, as {@link buildGraph} makes them.
 */
export function cutVertices(g: MapGraph, held: ReadonlySet<number>): Set<number> {
  const out = new Set<number>();
  /** When each territory was first reached, and the earliest such time its subtree links back to. */
  const found = new Map<number, number>();
  const low = new Map<number, number>();
  let clock = 0;
  interface Frame {
    v: number;
    parent: number | undefined;
    ns: readonly number[];
    i: number;
    children: number;
  }
  for (const root of held) {
    if (found.has(root)) continue;
    found.set(root, clock);
    low.set(root, clock++);
    const stack: Frame[] = [{ v: root, parent: undefined, ns: neighborsOf(g, root), i: 0, children: 0 }];
    while (stack.length) {
      const f = stack[stack.length - 1]!;
      if (f.i < f.ns.length) {
        const n = f.ns[f.i++]!;
        if (n === f.parent || n === f.v || !held.has(n)) continue;
        const seen = found.get(n);
        if (seen !== undefined) {
          if (seen < low.get(f.v)!) low.set(f.v, seen);
          continue;
        }
        found.set(n, clock);
        low.set(n, clock++);
        f.children++;
        stack.push({ v: n, parent: f.v, ns: neighborsOf(g, n), i: 0, children: 0 });
        continue;
      }
      stack.pop();
      const up = stack[stack.length - 1];
      if (!up) {
        // The root: a cut only when the walk had to start again from it for a second part.
        if (f.children >= 2) out.add(f.v);
        continue;
      }
      const reach = low.get(f.v)!;
      if (reach < low.get(up.v)!) low.set(up.v, reach);
      // Nothing under `f.v` links back above `up.v`: without `up.v` that subtree is cut off (the root is judged above).
      if (up.parent !== undefined && reach >= found.get(up.v)!) out.add(up.v);
    }
  }
  return out;
}
