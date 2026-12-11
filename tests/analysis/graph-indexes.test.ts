// The lookups the planner's hot paths read instead of scanning every bonus or walking my whole land:
// each must answer exactly what the scan it replaces answered.
import { describe, expect, it } from 'vitest';
import { benchGame } from '../../src/analysis/bench-board.js';
import { bonusesContaining, bonusesTouching, bonusesWithAny, bonusTerritories } from '../../src/analysis/bonuses.js';
import { buildGraph, cutVertices, neighborsOf, type MapGraph } from '../../src/analysis/graph.js';
import { boardIncome, incomeFrom } from '../../src/analysis/player.js';
import { fixtureMap, tinyMap } from './helpers.js';

/** A small deterministic generator (mulberry32). */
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

const graphs = (): MapGraph[] => [buildGraph(tinyMap()), buildGraph(fixtureMap()), benchGame({ seed: 3, w: 18, h: 16 }).input.graph];

describe('bonusesContaining', () => {
  it('lists, in the map’s own order, exactly the bonuses whose territories include the territory', () => {
    for (const g of graphs())
      for (const t of g.territoryById.keys())
        expect(bonusesContaining(g, t)).toEqual(g.map.bonuses.filter((b) => bonusTerritories(g, b.id).includes(t)));
  });

  it('counts a superbonus for its member bonuses’ territories, and answers nothing for an unknown territory', () => {
    const map = tinyMap();
    map.bonuses.push({ id: 900, name: 'Super', value: 3, territoryIds: [], bonusIds: [map.bonuses[0]!.id] });
    const g = buildGraph(map);
    const inside = bonusTerritories(g, map.bonuses[0]!.id)[0]!;
    expect(bonusesContaining(g, inside).map((b) => b.id)).toContain(900);
    expect(bonusesContaining(g, 123456)).toEqual([]);
  });

  it('keeps the bonus objects, so a value changed later is read', () => {
    const g = buildGraph(tinyMap());
    const t = bonusTerritories(g, g.map.bonuses[0]!.id)[0]!;
    const before = bonusesContaining(g, t)[0]!;
    expect(before).toBe(g.map.bonuses.find((b) => b === before));
  });
});

describe('bonusesWithAny', () => {
  /** What it replaces: every bonus of the map, in the map's order, with a territory among them. */
  const scan = (g: MapGraph, among: ReadonlySet<number>) =>
    g.map.bonuses.filter((b) => bonusTerritories(g, b.id).some((t) => among.has(t)));

  it('answers the map’s bonuses with a territory among them, in the map’s order', () => {
    for (const g of graphs()) {
      const ids = [...g.territoryById.keys()];
      for (let seed = 1; seed <= 8; seed++) {
        const next = rng(seed * 17 + ids.length);
        // Shuffled, so the order asked in is not the order answered in.
        const among = ids.filter(() => next() < [0.01, 0.1, 0.5, 1][seed % 4]!).sort(() => next() - 0.5);
        const got = bonusesWithAny(g, among);
        expect(got).toEqual(scan(g, new Set(among)));
        got.forEach((b, i) => expect(b).toBe(scan(g, new Set(among))[i]));
      }
      expect(bonusesWithAny(g, [])).toEqual([]);
      expect(bonusesWithAny(g, [987654])).toEqual([]);
    }
  });

  it('keeps two bonuses the map lists under one id apart, in the map’s order', () => {
    const map = tinyMap();
    const twin = { ...map.bonuses[0]!, name: 'Twin', value: 9 };
    map.bonuses.push(twin);
    const g = buildGraph(map);
    const member = bonusTerritories(g, twin.id)[0]!;
    const got = bonusesWithAny(g, [member]);
    expect(got).toEqual(scan(g, new Set([member])));
    expect(got.filter((b) => b.id === twin.id)).toEqual([map.bonuses[0], twin]);
  });
});

describe('bonusesTouching', () => {
  /** What it replaces: every bonus the graph knows by id, in id order, with a territory among them. */
  const scan = (g: MapGraph, among: ReadonlySet<number>) =>
    [...g.bonusById.values()].sort((a, b) => a.id - b.id).filter((b) => bonusTerritories(g, b.id).some((t) => among.has(t)));

  it('answers the bonuses of bonusById with a territory among them, in id order', () => {
    for (const g of graphs()) {
      const ids = [...g.territoryById.keys()];
      for (let seed = 1; seed <= 8; seed++) {
        const next = rng(seed * 31 + ids.length);
        const among = new Set(ids.filter(() => next() < [0.01, 0.1, 0.5, 1][seed % 4]!));
        expect(bonusesTouching(g, among)).toEqual(scan(g, among));
      }
      expect(bonusesTouching(g, [])).toEqual([]);
    }
  });

  it('answers bonusById’s own objects when the map’s list holds copies (a plan input read back from a file)', () => {
    const built = buildGraph(tinyMap());
    const g: MapGraph = { ...built, bonusById: new Map([...built.bonusById].map(([id, b]) => [id, { ...b }])) };
    const got = bonusesTouching(g, new Set([1, 4]));
    expect(got).toEqual(scan(g, new Set([1, 4])));
    expect(got.length).toBeGreaterThan(1);
    for (const b of got) expect(b).toBe(g.bonusById.get(b.id));
  });

  it('still reads a bonus bonusById holds that the map’s list does not', () => {
    const built = buildGraph(tinyMap());
    const extra = { id: 777, name: 'Extra', value: 2, territoryIds: [6, 7], bonusIds: [] };
    const g: MapGraph = { ...built, bonusById: new Map([...built.bonusById, [777, extra]]) };
    expect(bonusesTouching(g, new Set([7]))).toEqual(scan(g, new Set([7])));
    expect(bonusesTouching(g, new Set([7])).map((b) => b.id)).toContain(777);
  });
});

/** The territories of `held` whose removal splits its neighbours in `held` into two or more parts: by search. */
function cutByBfs(g: MapGraph, held: ReadonlySet<number>): Set<number> {
  const out = new Set<number>();
  for (const t of held) {
    const has = (x: number) => x !== t && held.has(x);
    const seen = new Set<number>();
    let parts = 0;
    for (const start of neighborsOf(g, t).filter(has)) {
      if (seen.has(start)) continue;
      parts++;
      const queue = [start];
      seen.add(start);
      while (queue.length) {
        const x = queue.pop()!;
        for (const n of neighborsOf(g, x))
          if (has(n) && !seen.has(n)) {
            seen.add(n);
            queue.push(n);
          }
      }
    }
    if (parts >= 2) out.add(t);
  }
  return out;
}

describe('cutVertices', () => {
  it('names exactly the held territories whose loss splits the rest of the land beside them', () => {
    let cuts = 0;
    for (const g of graphs()) {
      const ids = [...g.territoryById.keys()];
      for (let seed = 1; seed <= 12; seed++) {
        const next = rng(seed * 7919 + ids.length);
        const share = [0.05, 0.2, 0.5, 0.9][seed % 4]!;
        const held = new Set(ids.filter(() => next() < share));
        const expected = cutByBfs(g, held);
        cuts += expected.size;
        expect([...cutVertices(g, held)].sort((a, b) => a - b)).toEqual([...expected].sort((a, b) => a - b));
      }
    }
    expect(cuts).toBeGreaterThan(50);
  });

  it('reads a long chain (no recursion limit), nothing held, and a held id the map does not have', () => {
    const n = 20000;
    const map = {
      id: 1,
      name: 'chain',
      territories: Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `T${i + 1}`, connectedTo: i + 2 <= n ? [i + 2] : [] })),
      bonuses: [],
      distributionModes: [],
    };
    const g = buildGraph(map);
    const all = new Set(Array.from({ length: n }, (_, i) => i + 1));
    const cut = cutVertices(g, all);
    expect(cut.size).toBe(n - 2);
    expect(cut.has(1)).toBe(false);
    expect(cut.has(n)).toBe(false);
    expect(cutVertices(g, new Set()).size).toBe(0);
    expect(cutVertices(g, new Set([5, 6, 7, 999999])).has(6)).toBe(true);
  });
});

describe('incomeFrom', () => {
  /** A base holding whole bonuses and scattered land, then random changes to it, against the income rule itself. */
  const compare = (g: MapGraph, tweak?: (g: MapGraph) => void) => {
    tweak?.(g);
    const ids = [...g.territoryById.keys()];
    let checked = 0;
    let moved = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const next = rng(seed * 613 + ids.length);
      const base = new Set<number>();
      for (const b of g.map.bonuses) if (next() < 0.4) for (const t of bonusTerritories(g, b.id)) base.add(t);
      for (const t of ids) if (next() < 0.15) base.add(t);
      const rules = { base: 5, per: seed % 2 ? 0 : 4 };
      const from = incomeFrom(g, base, rules);
      expect(from.total).toBe(boardIncome(g, base, rules).total);
      for (let k = 0; k < 40; k++) {
        // A few territories added (some already held, one the map lacks) and a few given up (some never held).
        const added = ids.filter(() => next() < 4 / ids.length).concat(k % 5 === 0 ? [987654] : []);
        const removed = k % 2 ? ids.filter(() => next() < 3 / ids.length) : [];
        if (k % 7 === 0) for (const b of g.map.bonuses.slice(k, k + 2)) added.push(...bonusTerritories(g, b.id));
        const after = new Set([...base].filter((t) => !removed.includes(t)));
        for (const t of added) if (!base.has(t)) after.add(t);
        const want = boardIncome(g, after, rules).total;
        expect(from.with(added, removed)).toBe(want);
        checked++;
        if (want !== from.total) moved++;
      }
    }
    expect(checked).toBe(400);
    return moved;
  };

  it('answers the income rule’s total for the base with territories added and given up', () => {
    for (const g of graphs()) expect(compare(g)).toBeGreaterThan(20);
  });

  it('adds up values that are not whole numbers exactly as the rule does (the whole sum, in id order)', () => {
    const moved = compare(benchGame({ seed: 5, w: 14, h: 12 }).input.graph, (g) => {
      g.map.bonuses.forEach((b, i) => {
        b.value = i % 3 === 0 ? 0.1 * (i + 1) : i % 3 === 1 ? -0.7 : 1 / 3;
      });
    });
    expect(moved).toBeGreaterThan(20);
  });

  it('counts negative bonuses, never answers below 0, and with nothing changed answers the base', () => {
    const map = tinyMap();
    map.bonuses[1]!.value = -9;
    const g = buildGraph(map);
    const rules = { base: 5, per: 0 };
    const from = incomeFrom(g, new Set([1, 2, 3, 4]), rules);
    expect(from.total).toBe(8);
    expect(from.with([])).toBe(8);
    expect(from.with([5])).toBe(boardIncome(g, new Set([1, 2, 3, 4, 5]), rules).total);
    expect(from.with([5])).toBe(Math.max(0, 5 + 3 - 9 + 4));
    expect(from.with([5], [1])).toBe(0);
    expect(from.with([], [4, 4, 99])).toBe(8);
  });
});

describe('boardIncome', () => {
  it('answers what a scan of every bonus in id order answers', () => {
    for (const g of graphs()) {
      const ids = [...g.territoryById.keys()];
      const sorted = [...g.map.bonuses].sort((x, y) => x.id - y.id);
      for (let seed = 1; seed <= 12; seed++) {
        const next = rng(seed * 104729 + ids.length);
        const share = [0.1, 0.5, 0.9, 1][seed % 4]!;
        // Whole bonuses first, so some are held in full, then scattered territories; one id the map lacks.
        const held = new Set<number>([424242]);
        for (const b of sorted) if (next() < share / 2) for (const t of bonusTerritories(g, b.id)) held.add(t);
        for (const t of ids) if (next() < share / 3) held.add(t);
        const rules = { base: 5, per: seed % 3 === 0 ? 3 : 0 };
        const bonuses = sorted
          .filter((b) => bonusTerritories(g, b.id).length > 0 && bonusTerritories(g, b.id).every((t) => held.has(t)))
          .map((b) => ({ bonusId: b.id, name: b.name, value: b.value }));
        const got = boardIncome(g, held, rules);
        expect(got.bonuses).toEqual(bonuses);
        const land = [...held].filter((t) => g.territoryById.has(t)).length;
        const base = rules.per > 0 ? Math.max(rules.base, Math.floor(land / rules.per)) : rules.base;
        expect(got.total).toBe(Math.max(0, base + bonuses.reduce((s, b) => s + b.value, 0)));
      }
    }
  });
});
