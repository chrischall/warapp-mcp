// The plan jobs' content memo (src/plan-memo.ts, src/plan-jobs.ts): a pure job asked again with the same input answers
// from the kept result, whatever objects carry that input, and the default plan is made once per input however many
// order sets are compared with it. Synthetic boards only.
import { deserialize, serialize } from 'node:v8';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { belowPlanOn, defaultPlanStats, resetDefaultPlans, type BelowPlanJob } from '../src/analysis/below-plan.js';
import { planTurn, type PlanInput } from '../src/analysis/planner.js';
import { plannerSettings } from '../src/analysis/planner-settings.js';
import { planMemoStats, resetPlanMemo, runPlanJob } from '../src/plan-jobs.js';
import { contentKey, lruMemo } from '../src/plan-memo.js';
import { syntheticInput } from './analysis/golden/corpus.js';

/** A golden board with a plan that moves (so a second order set differs from the plan's). */
const INPUT = 300;
const fresh = (): PlanInput => structuredClone(syntheticInput(INPUT));
const ordersOf = (input: PlanInput) => {
  const plan = planTurn(input);
  const deploys = plan.deploys.map((d) => ({ territoryId: d.territoryId, armies: d.armies }));
  const moves = plan.moves.map((m) => ({ from: m.from, to: m.to, armies: m.armies }));
  return { deploys, moves };
};
const belowJob = (given: BelowPlanJob['given']): BelowPlanJob => {
  const input = fresh();
  return { input, holds: { graph: input.graph, board: input.board, me: input.me, settings: input.settings ?? plannerSettings(undefined) }, given };
};

beforeEach(() => {
  resetPlanMemo();
  resetDefaultPlans();
});
afterEach(() => {
  resetPlanMemo();
  resetDefaultPlans();
});

describe('contentKey', () => {
  it('is the same for the same content in other objects, once cloned as a job input is', () => {
    const a = contentKey(fresh(), 'planTurn');
    expect(a).toEqual(expect.any(String));
    expect(contentKey(fresh(), 'planTurn')).toBe(a);
    expect(contentKey(structuredClone(fresh()), 'planTurn')).toBe(a);
  });

  it('differs with the content, its order and the salt', () => {
    const a = contentKey({ x: 1, m: new Map([[1, 'a'], [2, 'b']]) }, 'k');
    expect(contentKey({ x: 2, m: new Map([[1, 'a'], [2, 'b']]) }, 'k')).not.toBe(a);
    expect(contentKey({ x: 1, m: new Map([[2, 'b'], [1, 'a']]) }, 'k')).not.toBe(a);
    expect(contentKey({ m: new Map([[1, 'a'], [2, 'b']]), x: 1 }, 'k')).not.toBe(a);
    expect(contentKey({ x: 1, m: new Map([[1, 'a'], [2, 'b']]) }, 'other')).not.toBe(a);
    expect(contentKey({ x: -0 }, 'k')).not.toBe(contentKey({ x: 0 }, 'k'));
    expect(contentKey({ x: undefined }, 'k')).not.toBe(contentKey({}, 'k'));
  });

  it('is the same however V8 holds the numbers (#1065: a field once fractional writes whole numbers another way)', () => {
    // Each read of one message may hold its whole numbers differently, once the thread has met the shape with a fraction.
    const message = serialize({ rows: [{ p: 1, memoKeyShare: 1 }, { p: 2, memoKeyShare: 0.4 }, { p: 3, memoKeyShare: 0 }] });
    const keys = [1, 2, 3].map(() => contentKey(deserialize(message), 'k'));
    expect(new Set(keys).size).toBe(1);
  });

  it('tells apart values that print alike, and where one ends', () => {
    const values = [1, '1', true, 'true', null, 'null', undefined, 'undefined', Number.NaN, 'NaN', Infinity, 1n, [], {}, new Map(), new Set(), [1, 2], [[1], 2], [1, [2]], ['1,2'], ['1', '2'], [undefined], { a: 1, b: 2 }, { a: { b: 2 } }, { 'a:1,b': 2 }, new Map([[1, 2]]), new Set([1, 2]), [[1, 2]], '\ud800', '\ud801'];
    expect(new Set(values.map((v) => contentKey({ v }, 'k'))).size).toBe(values.length);
    expect(contentKey('b', 'a')).not.toBe(contentKey('', 'ab'));
  });

  it('is undefined for a value that is not plain data, or that holds itself', () => {
    expect(contentKey({ f: () => 1 }, 'k')).toBeUndefined();
    expect(contentKey({ d: new Date(0) }, 'k')).toBeUndefined();
    expect(contentKey({ b: Buffer.from('x') }, 'k')).toBeUndefined();
    const holes: number[] = [];
    holes[2] = 1;
    expect(contentKey(holes, 'k')).toBeUndefined();
    // As many extra keys as holes: the counts match, the values do not.
    const odd: unknown[] & { foo?: number } = [];
    odd.length = 1;
    odd.foo = 5;
    expect(contentKey(odd, 'k')).toBeUndefined();
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(contentKey(loop, 'k')).toBeUndefined();
  });
});

describe('lruMemo', () => {
  it('keeps the most recently used entries within the count', () => {
    const m = lruMemo<number>({ maxEntries: 2 });
    m.set('a', 1);
    m.set('b', 2);
    expect(m.get('a')).toBe(1);
    m.set('c', 3);
    expect(m.get('b')).toBeUndefined();
    expect(m.get('a')).toBe(1);
    expect(m.get('c')).toBe(3);
    expect(m.stats()).toEqual({ hits: 3, misses: 1, entries: 2, bytes: 0 });
  });

  it('keeps within the byte cap, and never an entry over its own cap', () => {
    const m = lruMemo<string>({ maxEntries: 10, maxBytes: 10, maxEntryBytes: 6 });
    m.set('a', 'aaaa', 4);
    m.set('b', 'bbbb', 4);
    m.set('big', 'x', 7);
    expect(m.get('big')).toBeUndefined();
    m.set('c', 'cccc', 4);
    expect(m.get('a')).toBeUndefined();
    expect(m.get('b')).toBe('bbbb');
    expect(m.stats()).toMatchObject({ entries: 2, bytes: 8 });
    m.set('b', 'bb', 2);
    expect(m.stats()).toMatchObject({ entries: 2, bytes: 6 });
    m.clear();
    expect(m.stats()).toEqual({ hits: 0, misses: 0, entries: 0, bytes: 0 });
  });
});

describe('runPlanJob keeps a pure job by its content', () => {
  it('answers a repeated job from the kept result, as a fresh copy', () => {
    const first = runPlanJob('planTurn', fresh()) as ReturnType<typeof planTurn>;
    expect(planMemoStats()).toMatchObject({ hits: 0, misses: 1, entries: 1 });
    const want = structuredClone(first);
    first.warnings.push('changed by the caller');
    const second = runPlanJob('planTurn', fresh()) as ReturnType<typeof planTurn>;
    expect(planMemoStats()).toMatchObject({ hits: 1, misses: 1 });
    expect(second).toEqual(want);
    second.warnings.push('changed again');
    expect(runPlanJob('planTurn', fresh())).toEqual(want);
    expect(want).toEqual(structuredClone(planTurn(fresh())));
  });

  it('tells jobs and inputs apart', () => {
    const input = fresh();
    const { deploys, moves } = ordersOf(fresh());
    const headroom = () => ({ graph: fresh().graph, board: input.board, me: input.me, deploys, moves, settings: input.settings ?? {} });
    const rows = runPlanJob('headroomTable', structuredClone(headroom()));
    const checks = runPlanJob('submitChecks', structuredClone(headroom())) as { rows: unknown };
    expect(planMemoStats()).toMatchObject({ hits: 0, misses: 2 });
    expect(checks.rows).toEqual(rows);
    runPlanJob('headroomTable', structuredClone({ ...headroom(), moves: moves.slice(1) }));
    expect(planMemoStats()).toMatchObject({ hits: 0, misses: 3 });
    expect(runPlanJob('headroomTable', structuredClone(headroom()))).toEqual(rows);
    expect(planMemoStats()).toMatchObject({ hits: 1, misses: 3 });
  });

  it('never keeps a job bound by the clock, nor one that threw', () => {
    runPlanJob('bombPlan', { cards: 0, deadline: Date.now() + 10 });
    runPlanJob('bombPlan', { cards: 0, deadline: Date.now() + 10 });
    runPlanJob('airliftPlan', { cards: 0 });
    runPlanJob('airliftPlan', { cards: 0 });
    expect(planMemoStats()).toEqual({ hits: 0, misses: 0, entries: 0, bytes: 0 });
    expect(() => runPlanJob('planTurn', { nonsense: true })).toThrow();
    expect(() => runPlanJob('planTurn', { nonsense: true })).toThrow();
    expect(planMemoStats()).toMatchObject({ hits: 0, entries: 0 });
  });

  it('a cap of 0 keeps nothing', () => {
    resetPlanMemo({ maxBytes: 0 });
    const a = runPlanJob('planTurn', fresh());
    expect(runPlanJob('planTurn', fresh())).toEqual(a);
    expect(planMemoStats()).toEqual({ hits: 0, misses: 2, entries: 0, bytes: 0 });
  });
});

describe('the comparison with the default plan makes that plan once per input', () => {
  it('shares it across order sets, each answer as without the memo', () => {
    const { deploys, moves } = ordersOf(fresh());
    const sets: BelowPlanJob['given'][] = [
      { deploys, moves },
      { deploys, moves: moves.filter((_, i) => i % 2 === 0) },
      { deploys: deploys.slice(0, 1), moves: [] },
    ];
    const cold = sets.map((given) => {
      resetDefaultPlans();
      return structuredClone(belowPlanOn(belowJob(given)));
    });
    resetDefaultPlans();
    const warm = sets.map((given) => structuredClone(belowPlanOn(belowJob(given))));
    expect(warm).toEqual(cold);
    expect(defaultPlanStats()).toMatchObject({ hits: 2, misses: 1, entries: 1 });
    // Another input is another plan.
    const other = structuredClone(syntheticInput(INPUT + 1));
    belowPlanOn({ input: other, holds: { graph: other.graph, board: other.board, me: other.me, settings: other.settings ?? {} }, given: { deploys: [], moves: [] } });
    expect(defaultPlanStats()).toMatchObject({ hits: 2, misses: 2, entries: 2 });
  });

  it('the planTurn job and the comparison share one plan', () => {
    const plan = runPlanJob('planTurn', fresh());
    expect(defaultPlanStats()).toMatchObject({ hits: 0, misses: 1 });
    const { deploys } = ordersOf(fresh());
    runPlanJob('belowPlan', structuredClone(belowJob({ deploys, moves: [] })));
    expect(defaultPlanStats()).toMatchObject({ hits: 1, misses: 1 });
    expect(plan).toEqual(structuredClone(planTurn(fresh())));
  });
});

describe('#1069 review: an answer from a caught failure is never kept', () => {
  beforeEach(() => resetPlanMemo());

  it('a headroom table or submit check whose table threw answers empty, and is worked out again next time', () => {
    // A board the table cannot be carried out on (no graph): the job catches it and answers an empty table, as before,
    // but a throw under memory pressure is not deterministic, so that empty answer must not stand for the input.
    const broken = { graph: null, board: { territories: {} }, me: 1, deploys: [], moves: [], settings: {} };
    expect(runPlanJob('headroomTable', structuredClone(broken))).toEqual([]);
    expect(runPlanJob('headroomTable', structuredClone(broken))).toEqual([]);
    expect(planMemoStats()).toMatchObject({ hits: 0, entries: 0 });
  });
});
