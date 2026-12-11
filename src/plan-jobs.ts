// #1048: the planner work that may run off the main thread (src/plan-pool.ts). Each job is a pure function of
// structured-cloneable data (plain objects, arrays, Maps and Sets: the golden codec round-trips every PlanInput), so
// the worker (src/plan-worker.ts) and the in-process fallback run exactly the same code and give the same plan.
import { headroomTable, type HeadroomInput, type HeadroomRow } from './analysis/headroom.js';
import { planTurn, type PlanInput, type TurnPlan } from './analysis/planner.js';
import { stressPlan, type StressInput } from './analysis/stress.js';

export const PLAN_JOBS = {
  planTurn: (input: PlanInput): TurnPlan => planTurn(input),
  stressPlan: (input: StressInput): ReturnType<typeof stressPlan> => stressPlan(input),
  headroomTable: (input: HeadroomInput): HeadroomRow[] => headroomTable(input),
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
