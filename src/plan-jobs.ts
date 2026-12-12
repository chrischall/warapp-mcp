// #1048: the planner work that may run off the main thread (src/plan-pool.ts). Each job is a pure function of
// structured-cloneable data (plain objects, arrays, Maps and Sets: the golden codec round-trips every PlanInput), so
// the worker (src/plan-worker.ts) and the in-process fallback run exactly the same code and give the same plan.
import { planAirlift, type AirliftPlanInput } from './analysis/airlift-plan.js';
import { deserialize, serialize } from 'node:v8';
import { belowPlanOn, defaultPlanOf, type BelowPlanJob, type BelowPlanOutcome } from './analysis/below-plan.js';
import { planBlockade, planWall } from './analysis/blockade-plan.js';
import { planBomb } from './analysis/bomb-plan.js';
import { decisionTruth, type TruthInput, type TruthResult } from './analysis/decision-truth.js';
import { calibrationSamples, type CalibrationInput, type CalibrationSample } from './analysis/game-lessons.js';
import { headroomTable, type HeadroomInput, type HeadroomRow } from './analysis/headroom.js';
import { priceTruce } from './analysis/relations.js';
import { strategyOptions, type StrategyJob } from './analysis/options.js';
import type { PlanInput, TurnPlan } from './analysis/planner.js';
import { stressPlan, type StressInput } from './analysis/stress.js';
import { simulateMyOrders } from './tools/bonus-cost.js';
import { commanderCheckOn, type CommanderCheckInput } from './tools/commander-check.js';
import { contentKey, lruMemo, type LruMemo, type MemoStats } from './plan-memo.js';

/**
 * A card plan's job (#1048): its search's input, and the time it must stop by (`deadline`, epoch ms on `Date.now`'s
 * clock, which the worker shares), checked between candidates. A deadline, not a duration: a job that waits behind
 * another in the pool has used its time waiting.
 */
export type CardJob<T> = Omit<T, 'stop'> & { deadline?: number };

/**
 * A stop for a search that must end by `deadline` (none without one), asked between candidates: true once the deadline
 * has passed, or when the longest stretch so far (from here to the first ask, or between two asks: one candidate) would
 * end past it (#1065: hosted, a candidate started just in time ran 11 s over a 20 s budget). One per search, since it
 * remembers. Wall-clock by design: a card plan is advice beside the plain plan, and the deadline only bounds how long
 * it may hold the worker; a search it cuts says so (`partial`).
 */
export function stopAfter(deadline: number | undefined, now: () => number = Date.now): (() => boolean) | undefined {
  if (deadline === undefined) return undefined;
  let last = now();
  let longest = 0;
  return () => {
    const t = now();
    longest = Math.max(longest, t - last);
    last = t;
    return t >= deadline || t + longest > deadline;
  };
}

const withStop = <T extends { deadline?: number }>({ deadline, ...rest }: T) => {
  const stop = stopAfter(deadline);
  return { ...rest, ...(stop ? { stop } : {}) };
};

type WallArgs = Parameters<typeof planWall>[0];

/**
 * Whether the job running now may be kept (#1069 review): a job that caught a throw and answered empty says not, since
 * a throw under memory pressure (a RangeError, the stack) is not the input's, and kept, its empty answer would stand
 * for the input for the rest of the thread's life.
 */
let keepThis = true;
const unkept = <T>(v: T): T => {
  keepThis = false;
  return v;
};

export const PLAN_JOBS = {
  // The plan is kept in this thread by its input's content, so the comparison with it (`belowPlan`) plans nothing again.
  planTurn: (input: PlanInput): TurnPlan => defaultPlanOf(input).plan,
  stressPlan: (input: StressInput): ReturnType<typeof stressPlan> => stressPlan(input),
  // #1066 follow-up: a board the table cannot be carried out on is an empty table here, in the job, so a rejection from
  // the pool is always the worker's own failure (out of memory, an exit), which the callers say.
  headroomTable: (input: HeadroomInput): HeadroomRow[] => {
    try {
      return headroomTable(input);
    } catch {
      return unkept([]);
    }
  },
  // #1065: the #275 pattern 3 comparison whole (the default plan, its border guess, the holds and #505's bonus delay,
  // which reads the plan's own WeakMap entry: so all in one thread).
  belowPlan: (j: BelowPlanJob): BelowPlanOutcome => belowPlanOn(j),
  // #1065: the submit preview's checks on the given orders: the headroom table (an empty one when the board cannot be
  // carried out, as `safeHeadroom`) and my orders run alone (#952; its error is the preview's, as before).
  submitChecks: (input: HeadroomInput): { rows: HeadroomRow[]; mineOnly: ReturnType<typeof simulateMyOrders> } => {
    let rows: HeadroomRow[];
    try {
      rows = headroomTable(input);
    } catch {
      rows = unkept([]);
    }
    return { rows, mineOnly: simulateMyOrders(input) };
  },
  // #1065: warapp_plan_turn's `strategy: true` options and alternatives (a whole plan per alternative goal, each stress-tested).
  strategy: (j: StrategyJob): ReturnType<typeof strategyOptions> => strategyOptions(j),
  // #1065: warapp_advise_diplomacy's price of one truce (a plan with it, and one without unless the shared one is given).
  priceTruce: (a: { input: PlanInput; player: number; terms: Parameters<typeof priceTruce>[2]; opts?: Parameters<typeof priceTruce>[3] }): ReturnType<typeof priceTruce> =>
    priceTruce(a.input, a.player, a.terms, a.opts),
  // #1065: the one commander check (#274): a stress test per opponent on my commander, and the `killedBy` search.
  commanderCheck: (a: CommanderCheckInput): ReturnType<typeof commanderCheckOn> => commanderCheckOn(a),
  // #1048: the card plans, each a whole plan per candidate: one job per card plan, so its input crosses once.
  airliftPlan: (a: CardJob<AirliftPlanInput>): ReturnType<typeof planAirlift> => planAirlift(withStop(a)),
  bombPlan: (a: CardJob<Parameters<typeof planBomb>[0]>): ReturnType<typeof planBomb> => planBomb(withStop(a)),
  wallPlan: (a: CardJob<WallArgs>): ReturnType<typeof planWall> => planWall(withStop(a)),
  // The Blockade makes no plan per candidate (one stress test, then a scoring loop): it takes no stop.
  blockadePlan: ({ deadline: _deadline, ...a }: CardJob<Parameters<typeof planBlockade>[0]>): ReturnType<typeof planBlockade> => planBlockade(a),
  // #1065: the finished-game pass (src/tools/end-of-game.ts): the tracker's estimates scored against the
  // history, and the decision log's truth (an outlook over trackers per logged turn): seconds hosted on a big map.
  calibrationSamples: (a: Omit<CalibrationInput, 'checkpoint'>): CalibrationSample[] => calibrationSamples(a),
  decisionTruth: (a: TruthInput): TruthResult => decisionTruth(a),
} as const;

export type PlanJobKind = keyof typeof PLAN_JOBS;
export type PlanJobInput<K extends PlanJobKind> = Parameters<(typeof PLAN_JOBS)[K]>[0];
export type PlanJobResult<K extends PlanJobKind> = ReturnType<(typeof PLAN_JOBS)[K]>;

/**
 * The jobs whose answer is kept by content (src/plan-memo.ts): each a pure function of its input alone. The card plans
 * are left out: their searches stop on the clock (`deadline`), so the same input may answer differently. So is the
 * finished-game pass's work: a game is processed once.
 */
const KEPT_JOBS: ReadonlySet<string> = new Set<PlanJobKind>([
  'planTurn',
  'stressPlan',
  'headroomTable',
  'belowPlan',
  'submitChecks',
  'strategy',
  'priceTruce',
  'commanderCheck',
]);

/** The kept answers' bounds, in serialized bytes: all of them, and one answer (a larger one is not kept). */
export const PLAN_MEMO_MAX_BYTES = 16 * 1024 * 1024;
export const PLAN_MEMO_MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const PLAN_MEMO_MAX_ENTRIES = 256;

const newMemo = (maxBytes: number): LruMemo<Buffer> =>
  lruMemo<Buffer>({ maxEntries: PLAN_MEMO_MAX_ENTRIES, maxBytes, maxEntryBytes: Math.min(maxBytes, PLAN_MEMO_MAX_ENTRY_BYTES) });

/** This thread's kept answers (the worker's, or the main thread's under the in-process pool), as structured-clone bytes. */
let kept = newMemo(PLAN_MEMO_MAX_BYTES);

/** What the memo has kept and answered in this thread. */
export const planMemoStats = (): MemoStats => kept.stats();

/** Test seam: forget every kept answer (`maxBytes` 0 keeps none from here on). */
export function resetPlanMemo(o: { maxBytes?: number } = {}): void {
  kept = newMemo(o.maxBytes ?? PLAN_MEMO_MAX_BYTES);
}

/**
 * One job by name: the worker and the in-process pool both call this. A kept job asked again with the same input
 * (by content: the caller read the game afresh, the data came out the same) is not worked out again. Its answer is
 * always a copy read back from the kept bytes — the first time too, so no caller holds an object this thread keeps
 * (the default plan above) — which is exactly what crossing to the caller makes of it. A job that throws is never kept,
 * nor one that caught a throw (`unkept`).
 */
export function runPlanJob(kind: string, payload: unknown): unknown {
  const job = (PLAN_JOBS as Record<string, ((p: never) => unknown) | undefined>)[kind];
  if (!job || !Object.hasOwn(PLAN_JOBS, kind)) throw new Error(`no such plan job: ${kind}`);
  const key = KEPT_JOBS.has(kind) ? contentKey(payload, kind) : undefined;
  if (key === undefined) return job(payload as never);
  const bytes = kept.get(key);
  if (bytes) return deserialize(bytes);
  // An answer that cannot be cloned throws here, as it would on its way to the caller.
  keepThis = true;
  const made = serialize(job(payload as never));
  if (keepThis) kept.set(key, made, made.length);
  return deserialize(made);
}
