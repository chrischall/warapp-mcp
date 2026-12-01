// #291: what the loss of a territory of mine OPENS to the enemy. #235 counts what a loss cuts off from my own
// holdings; a gate cuts nothing off — it is the only way the enemy gets in. Its opened set is every territory of
// mine that every route from an enemy or the fog (a `source`) reaches only through it: with it taken out of the
// graph, no source reaches them, yet they lie behind it. Routes run through any territory (an enemy can take a
// neutral or one of mine on its way), so this is the map's own chokepoint, not a guess at the enemy's path.
// Pure and deterministic (neighbours as the graph lists them, ids ascending in the result).
import { bonusTerritories } from './bonuses.js';
import { neighborsOf, type MapGraph } from './graph.js';

/** What losing a territory of mine opens to the enemy ({@link opensBehind}). */
export interface Opened {
  /** My territories every route from a source reaches only through it (it left out). */
  ids: number[];
  /** The positive bonuses I hold in full with a member among them (none containing it, none in `skip`). */
  bonuses: number[];
  /** Their summed value. */
  income: number;
}

const byNum = (a: number, b: number) => a - b;

/** What losing each territory opens, for one plan's holdings and sources ({@link opensIndex}). */
export type OpensAt = (t: number, skip: ReadonlySet<number>) => Opened;

/**
 * What losing my `t` opens (see the header). `holdings`: my territories; `isSource(x)`: `x` is an enemy's or
 * hidden. A bonus already counted elsewhere — one with a member in `skip` (what losing `t` cuts off, #235; a
 * guard-off breach, #275) — and one containing `t` (its own value already counts in full) are left out, so nothing
 * is counted twice. Empty when `t` is no chokepoint. One search of the map: a caller asking about many territories
 * builds {@link opensIndex} once instead.
 */
export function opensBehind(
  g: MapGraph,
  holdings: ReadonlySet<number>,
  isSource: (x: number) => boolean,
  t: number,
  skip: ReadonlySet<number>,
): Opened {
  return opensIndex(g, holdings, isSource)(t, skip);
}

/**
 * {@link opensBehind} for every territory from one search of the map (the audit of 2026-12-01: a search per border
 * asked was ~30% of a plan on a 3,025-territory board). `holdings` and `isSource` must not change while it is used:
 * the sources, the held bonuses and the search are read once, on the first question.
 *
 * The search is a depth-first one from a root joined to every source (Tarjan's cut vertices). Taking `t` out cuts
 * off from every source exactly its children `c` whose subtree has no link above `t` (`low[c] >= disc[t]`), and
 * those subtrees are what lies behind it; a territory in a piece of the map no source reaches has the rest of its
 * piece behind it. Answers are the per-territory search's to the element (tests/analysis/opens-index.test.ts).
 */
export function opensIndex(g: MapGraph, holdings: ReadonlySet<number>, isSource: (x: number) => boolean): OpensAt {
  let built: ReturnType<typeof search> | null = null;
  return (t, skip) => {
    const ix = (built ??= search(g, holdings, isSource));
    const v = ix.index.get(t);
    // No source but `t` itself, or a territory not on the map: nothing is opened.
    if (v === undefined || !ix.sources.some((x) => x !== t)) return EMPTY();
    const behind: number[] = [];
    if (ix.disc[v]! >= 0) {
      for (const c of ix.cut[v] ?? []) for (let i = ix.disc[c]!, end = i + ix.size[c]!; i < end; i++) behind.push(ix.order[i]!);
    } else {
      // Unreached from every source: the rest of its piece lies behind it.
      for (const x of ix.pieceOf(v)) if (x !== v) behind.push(x);
    }
    const opened = behind.map((x) => ix.ids[x]!).filter((x) => holdings.has(x)).sort(byNum);
    if (!opened.length) return EMPTY();
    const set = new Set(opened);
    const bonuses: number[] = [];
    let income = 0;
    for (const b of ix.held) {
      if (b.ts.includes(t) || !b.ts.some((x) => set.has(x)) || b.ts.some((x) => skip.has(x))) continue;
      bonuses.push(b.id);
      income += b.value;
    }
    return { ids: opened, bonuses, income };
  };
}

const EMPTY = (): Opened => ({ ids: [], bonuses: [], income: 0 });

/** The one search behind {@link opensIndex}. Territories are numbered by map order; the root is number `n`. */
function search(g: MapGraph, holdings: ReadonlySet<number>, isSource: (x: number) => boolean) {
  const ids = g.map.territories.map((x) => x.id);
  const n = ids.length;
  const index = new Map(ids.map((id, i) => [id, i]));
  const sources = ids.filter((x) => isSource(x));
  const adj: number[][] = ids.map((id) => neighborsOf(g, id).map((x) => index.get(x)!));
  // The root joins every source: a link up to it is a link above every territory.
  adj.push(sources.map((x) => index.get(x)!));
  for (const x of adj[n]!) adj[x]!.push(n);
  // Positive bonuses held in full, by id: the only ones an answer can name.
  const held: { id: number; value: number; ts: readonly number[] }[] = [];
  for (const b of [...g.map.bonuses].sort((x, y) => x.id - y.id)) {
    if (b.value <= 0) continue;
    const ts = bonusTerritories(g, b.id);
    if (ts.length && ts.every((x) => holdings.has(x))) held.push({ id: b.id, value: b.value, ts });
  }
  // Iterative depth-first search from the root: discovery order, low links, subtree sizes, and for each
  // territory its children cut off from the root without it.
  const disc = new Int32Array(n + 1).fill(-1);
  const low = new Int32Array(n + 1);
  const size = new Int32Array(n + 1);
  const order: number[] = [];
  const cut: (number[] | undefined)[] = new Array(n);
  const stack: number[] = [n];
  const next = new Int32Array(n + 1);
  const parent = new Int32Array(n + 1).fill(-1);
  disc[n] = order.length - 1; // the root takes no place in `order`
  low[n] = -1;
  while (stack.length) {
    const v = stack[stack.length - 1]!;
    const nb = adj[v]!;
    if (next[v]! < nb.length) {
      const w = nb[next[v]!]!;
      next[v]!++;
      if (disc[w]! < 0 && w !== n) {
        disc[w] = low[w] = order.length;
        order.push(w);
        parent[w] = v;
        stack.push(w);
      } else if (w !== parent[v]) low[v] = Math.min(low[v]!, disc[w]!);
      continue;
    }
    stack.pop();
    size[v] = v === n ? order.length : order.length - disc[v]!;
    const p = parent[v]!;
    if (p < 0) continue;
    low[p] = Math.min(low[p]!, low[v]!);
    if (p !== n && low[v]! >= disc[p]!) (cut[p] ??= []).push(v);
  }
  let pieces: Int32Array | null = null;
  const members = new Map<number, number[]>();
  const pieceOf = (v: number): number[] => {
    if (!pieces) {
      pieces = new Int32Array(n).fill(-1);
      for (let s = 0; s < n; s++) {
        if (disc[s]! >= 0 || pieces[s]! >= 0) continue;
        const list = [s];
        pieces[s] = s;
        for (let h = 0; h < list.length; h++)
          for (const w of adj[list[h]!]!)
            if (w !== n && pieces[w]! < 0) {
              pieces[w] = s;
              list.push(w);
            }
        members.set(s, list);
      }
    }
    return members.get(pieces[v]!)!;
  };
  return { ids, index, sources, held, disc, size, order, cut, pieceOf };
}
