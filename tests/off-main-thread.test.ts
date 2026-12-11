// #1065: the heavy computations of warapp_check_plan (with prepare_submit), warapp_plan_turn's `strategy: true` and
// warapp_advise_diplomacy run as plan pool jobs (a worker thread in production), never on the main thread.
// Synthetic fixtures only; no war.app traffic.
import { afterEach, describe, expect, it } from 'vitest';
import { inProcessPlanPool, resetPlanPool, type PlanPool } from '../src/plan-pool.js';
import { payload, type Harness } from './helpers.js';
import { GAME, GOOD, harness as start } from './turn-calls-fixture.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
  resetPlanPool();
});

/** A pool that runs every job on this thread (structured-cloned both ways) and records each job's kind. */
function recordingPool(): { pool: PlanPool; kinds: string[] } {
  const inner = inProcessPlanPool();
  const kinds: string[] = [];
  const pool: PlanPool = {
    run: (kind, input, opts) => {
      kinds.push(kind);
      return inner.run(kind, input, opts);
    },
    get queued() {
      return inner.queued;
    },
    close: () => inner.close(),
  };
  return { pool, kinds };
}

describe('#1065: heavy work goes through the plan pool', () => {
  it('warapp_check_plan with prepare_submit: the stress test, the comparison with the default plan and the submit checks', async () => {
    const rec = recordingPool();
    resetPlanPool(rec.pool);
    const s = await start();
    h = s.h;
    const p = payload<{ safe: boolean | null; submit: { status: string } }>(
      await h.call('warapp_check_plan', { game_id: GAME, orders: GOOD, prepare_submit: true }),
    );
    expect(p.submit.status).toBe('confirmation-required');
    expect(rec.kinds).toContain('stressPlan');
    expect(rec.kinds).toContain('belowPlan');
    expect(rec.kinds).toContain('submitChecks');
    expect(s.sent).toEqual([]);
  });

  it('warapp_plan_turn with strategy: true makes its options and alternatives in the pool', async () => {
    const rec = recordingPool();
    resetPlanPool(rec.pool);
    const s = await start();
    h = s.h;
    const p = payload<{ strategy?: { alternatives: unknown[] } }>(
      await h.call('warapp_plan_turn', { game_id: GAME, structured: false, view: 'full', strategy: true }),
    );
    expect(p.strategy?.alternatives.length).toBeGreaterThan(0);
    expect(rec.kinds).toContain('strategy');
  });
});
