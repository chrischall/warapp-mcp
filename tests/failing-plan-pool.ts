// #1066 review: a plan pool whose chosen jobs fail as a worker out of memory does (src/plan-pool.ts's own message);
// every other job runs on this thread, structured-cloned both ways.
import { inProcessPlanPool, type PlanPool } from '../src/plan-pool.js';
import type { PlanJobKind } from '../src/plan-jobs.js';

export const OOM = 'The plan ran out of memory (its limit is 256 MB; WARAPP_PLAN_MAX_HEAP_MB sets it).';

export function failingPool(fail: readonly PlanJobKind[]): { pool: PlanPool; failed: string[] } {
  const inner = inProcessPlanPool();
  const failed: string[] = [];
  const pool: PlanPool = {
    run: (kind, input, opts) => {
      if (fail.includes(kind)) {
        failed.push(kind);
        return Promise.reject(new Error(OOM));
      }
      return inner.run(kind, input, opts);
    },
    get queued() {
      return inner.queued;
    },
    close: () => inner.close(),
  };
  return { pool, failed };
}
