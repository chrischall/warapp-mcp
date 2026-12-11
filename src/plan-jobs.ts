// #1048: the planner work that may run off the main thread (src/plan-pool.ts). Each job is a pure function of
// structured-cloneable data (plain objects, arrays, Maps and Sets: the golden codec round-trips every PlanInput), so
// the worker (src/plan-worker.ts) and the in-process fallback run exactly the same code and give the same plan.
import { planAirlift, type AirliftPlanInput } from './analysis/airlift-plan.js';
import { belowPlanOn, type BelowPlanJob, type BelowPlanOutcome } from './analysis/below-plan.js';
import { planBlockade, planWall } from './analysis/blockade-plan.js';
import { planBomb } from './analysis/bomb-plan.js';
import { headroomTable, type HeadroomInput, type HeadroomRow } from './analysis/headroom.js';
import { priceTruce } from './analysis/relations.js';
import { strategyOptions, type StrategyJob } from './analysis/options.js';
import { planTurn, type PlanInput, type TurnPlan } from './analysis/planner.js';
import { stressPlan, type StressInput } from './analysis/stress.js';
import { simulateMyOrders } from './tools/bonus-cost.js';
import { commanderCheckOn, type CommanderCheckInput } from './tools/commander-check.js';

/**
 * A card plan's job (#1048): its search's input, and the time it must stop by (`deadline`, epoch ms on `Date.now`'s
 * clock, which the worker shares), checked between candidates. A deadline, not a duration: a job that waits behind
 * another in the pool has used its time waiting.
 */
export type CardJob<T> = Omit<T, 'stop'> & { deadline?: number };

/**
 * A stop for a search that must end by `deadline` (none without one). Wall-clock by design: a card plan is advice
 * beside the plain plan, and the deadline only bounds how long it may hold the worker; a search it cuts says so
 * (`partial`).
 */
export function stopAfter(deadline: number | undefined, now: () => number = Date.now): (() => boolean) | undefined {
  if (deadline === undefined) return undefined;
  return () => now() >= deadline;
}

const withStop = <T extends { deadline?: number }>({ deadline, ...rest }: T) => {
  const stop = stopAfter(deadline);
  return { ...rest, ...(stop ? { stop } : {}) };
};

type WallArgs = Parameters<typeof planWall>[0];

export const PLAN_JOBS = {
  planTurn: (input: PlanInput): TurnPlan => planTurn(input),
  stressPlan: (input: StressInput): ReturnType<typeof stressPlan> => stressPlan(input),
  // #1066 follow-up: a board the table cannot be carried out on is an empty table here, in the job, so a rejection from
  // the pool is always the worker's own failure (out of memory, an exit), which the callers say.
  headroomTable: (input: HeadroomInput): HeadroomRow[] => {
    try {
      return headroomTable(input);
    } catch {
      return [];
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
      rows = [];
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
} as const;

export type PlanJobKind = keyof typeof PLAN_JOBS;
export type PlanJobInput<K extends PlanJobKind> = Parameters<(typeof PLAN_JOBS)[K]>[0];
export type PlanJobResult<K extends PlanJobKind> = ReturnType<(typeof PLAN_JOBS)[K]>;

/** One job by name: the worker and the in-process pool both call this. */
export function runPlanJob(kind: string, payload: unknown): unknown {
  const job = (PLAN_JOBS as Record<string, ((p: never) => unknown) | undefined>)[kind];
  if (!job || !Object.hasOwn(PLAN_JOBS, kind)) throw new Error(`no such plan job: ${kind}`);
  return job(payload as never);
}
