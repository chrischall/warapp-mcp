// opensIndex: what losing each territory opens (#291), found from one search of the map per plan. It must answer
// exactly what the per-territory search (`reference`, below: the search opensBehind ran before) answers. Every map,
// id and name here is made up.
import { describe, expect, it } from 'vitest';
import { bonusTerritories } from '../../src/analysis/bonuses.js';
import { buildGraph, neighborsOf, type MapGraph } from '../../src/analysis/graph.js';
import { opensBehind, opensIndex, type Opened } from '../../src/analysis/opens.js';
import type { GameMap } from '../../src/normalize.js';

/** The per-territory search opensBehind ran before opensIndex: one full-map search for every territory asked. */
function reference(g: MapGraph, holdings: ReadonlySet<number>, isSource: (x: number) => boolean, t: number, skip: ReadonlySet<number>): Opened {
  const empty: Opened = { ids: [], bonuses: [], income: 0 };
  const ids = g.map.territories.map((x) => x.id);
  const sources = ids.filter((x) => x !== t && isSource(x));
  if (!sources.length) return empty;
  const reached = new Set<number>(sources);
  const queue = [...sources];
  while (queue.length) {
    const x = queue.shift()!;
    for (const n of neighborsOf(g, x))
      if (n !== t && !reached.has(n)) {
        reached.add(n);
        queue.push(n);
      }
  }
  const behind = new Set<number>();
  const q2 = neighborsOf(g, t).filter((n) => !reached.has(n));
  for (const n of q2) behind.add(n);
  while (q2.length) {
    const x = q2.shift()!;
    for (const n of neighborsOf(g, x))
      if (n !== t && !reached.has(n) && !behind.has(n)) {
        behind.add(n);
        q2.push(n);
      }
  }
  const opened = [...behind].filter((x) => holdings.has(x)).sort((a, b) => a - b);
  if (!opened.length) return empty;
  const set = new Set(opened);
  const bonuses: number[] = [];
  let income = 0;
  for (const b of [...g.map.bonuses].sort((x, y) => x.id - y.id)) {
    if (b.value <= 0) continue;
    const ts = bonusTerritories(g, b.id);
    if (!ts.length || ts.includes(t) || !ts.every((x) => holdings.has(x))) continue;
    if (!ts.some((x) => set.has(x)) || ts.some((x) => skip.has(x))) continue;
    bonuses.push(b.id);
    income += b.value;
  }
  return { ids: opened, bonuses, income };
}

/** A seeded random map: `n` territories, sparse links (so it has chokepoints and pieces cut off), small bonuses. */
function randomCase(seed: number) {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const n = 6 + Math.floor(rnd() * 40);
  const ids = Array.from({ length: n }, (_, i) => 10 + i * 3);
  const links = new Map<number, number[]>(ids.map((id) => [id, []]));
  const density = 0.6 + rnd() * 1.4;
  for (let i = 1; i < n; i++) if (rnd() < 0.9) links.get(ids[i]!)!.push(ids[Math.floor(rnd() * i)]!);
  for (let k = 0; k < Math.floor(n * (density - 0.6)); k++) links.get(ids[Math.floor(rnd() * n)]!)!.push(ids[Math.floor(rnd() * n)]!);
  const bonuses: GameMap['bonuses'] = [];
  for (let b = 0; b < Math.floor(n / 3); b++) {
    const members = ids.filter(() => rnd() < 3 / n);
    bonuses.push({ id: 900 - b, name: `B${b}`, value: Math.floor(rnd() * 7) - 1, territoryIds: members, bonusIds: [] });
  }
  // A superbonus over two of them now and then.
  if (bonuses.length > 2 && rnd() < 0.5)
    bonuses.push({ id: 950, name: 'S', value: 4, territoryIds: [], bonusIds: [bonuses[0]!.id, bonuses[1]!.id] });
  const map: GameMap = {
    id: 1,
    name: 'Synthetic',
    territories: ids.map((id) => ({ id, name: `T${id}`, connectedTo: links.get(id)! })),
    bonuses,
    distributionModes: [],
  };
  const holdings = new Set(ids.filter(() => rnd() < 0.55));
  const sourceRate = rnd() < 0.1 ? 0 : rnd() * 0.3;
  const sources = new Set(ids.filter((x) => !holdings.has(x) && rnd() < sourceRate));
  // Sometimes one of mine counts as a source too (a hidden one), and sometimes the only one.
  if (rnd() < 0.2 && holdings.size) sources.add([...holdings][0]!);
  if (rnd() < 0.1) {
    sources.clear();
    sources.add(ids[Math.floor(rnd() * n)]!);
  }
  const skip = new Set(ids.filter(() => rnd() < 0.1));
  return { g: buildGraph(map), ids, holdings, isSource: (x: number) => sources.has(x), skip };
}

describe('opensIndex (#291, one search per plan)', () => {
  it('answers exactly what the per-territory search answers, for every territory of 400 random maps', () => {
    let opened = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const { g, ids, holdings, isSource, skip } = randomCase(seed);
      const at = opensIndex(g, holdings, isSource);
      for (const t of [...ids, 99999]) {
        for (const sk of [new Set<number>(), skip]) {
          const want = reference(g, holdings, isSource, t, sk);
          expect(at(t, sk), `seed ${seed}, territory ${t}`).toEqual(want);
          expect(opensBehind(g, holdings, isSource, t, sk)).toEqual(want);
          if (want.ids.length) opened++;
        }
      }
    }
    // The maps exercise real chokepoints, not only empty answers.
    expect(opened).toBeGreaterThan(500);
  });

  it('reads the map and the sources once, however many territories are asked', () => {
    const { g, ids, holdings, isSource } = randomCase(7);
    let calls = 0;
    const counted = (x: number) => (calls++, isSource(x));
    const at = opensIndex(g, holdings, counted);
    for (const t of ids) at(t, new Set());
    for (const t of ids) at(t, new Set());
    expect(calls).toBe(ids.length);
  });
});
