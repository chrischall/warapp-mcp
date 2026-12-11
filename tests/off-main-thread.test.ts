// #1065: the heavy computations of warapp_check_plan (with prepare_submit), warapp_plan_turn's `strategy: true` and
// warapp_advise_diplomacy run as plan pool jobs (a worker thread in production), never on the main thread.
// Synthetic fixtures only; no war.app traffic.
import { afterEach, describe, expect, it } from 'vitest';
import { inProcessPlanPool, resetPlanPool, type PlanPool } from '../src/plan-pool.js';
import { failingPool } from './failing-plan-pool.js';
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

describe('#1066 review: a failed worker job degrades the answer, never fails the call', () => {
  it('check_plan prepare_submit: the submit preview still comes, its headroom left out with a warning', async () => {
    const f = failingPool(['submitChecks', 'headroomTable']);
    resetPlanPool(f.pool);
    const s = await start();
    h = s.h;
    const res = await h.call('warapp_check_plan', { game_id: GAME, orders: GOOD, prepare_submit: true, view: 'full' });
    expect(res.isError).toBeFalsy();
    const p = payload<{ submit: { status: string; preview: { warnings?: string[] } } }>(res);
    expect(f.failed).toContain('submitChecks');
    expect(p.submit.status).toBe('confirmation-required');
    expect((p.submit.preview.warnings ?? []).join('\n')).toMatch(/^Headroom not checked: the plan worker failed \(The plan ran out of memory/m);
    expect(s.sent).toEqual([]);
  });

  it('warapp_submit_turn: the preview still comes, saying the headroom was not checked', async () => {
    const f = failingPool(['submitChecks']);
    resetPlanPool(f.pool);
    const s = await start();
    h = s.h;
    const res = await h.call('warapp_submit_turn', { game_id: GAME, orders: GOOD });
    expect(res.isError).toBeFalsy();
    const p = payload<{ confirmToken: string; preview: { warnings?: string[] } }>(res);
    expect(p.confirmToken).toEqual(expect.any(String));
    expect((p.preview.warnings ?? []).join('\n')).toMatch(/Headroom not checked/);
  });

  it('warapp_plan_turn strategy: true: the plan stands, the strategy view left out with a warning', async () => {
    const f = failingPool(['strategy']);
    resetPlanPool(f.pool);
    const s = await start();
    h = s.h;
    const res = await h.call('warapp_plan_turn', { game_id: GAME, structured: false, view: 'full', strategy: true });
    expect(res.isError).toBeFalsy();
    const p = payload<{ strategy?: unknown; orders: unknown[]; warnings: string[] }>(res);
    expect(f.failed).toEqual(['strategy']);
    expect(p.strategy).toBeUndefined();
    expect(p.orders.length).toBeGreaterThan(0);
    expect(p.warnings.join('\n')).toMatch(/The strategy view \(strategy: true\) was left out: the plan worker failed/);
  });

  it('#1066 follow-up: check_plan and plan_turn say when their headroom table could not be made', async () => {
    const f = failingPool(['headroomTable']);
    resetPlanPool(f.pool);
    const s = await start();
    h = s.h;
    const c = payload<{ warnings: string[] }>(await h.call('warapp_check_plan', { game_id: GAME, orders: GOOD }));
    expect(c.warnings.join('\n')).toMatch(/^Headroom not checked: the plan worker failed \(The plan ran out of memory/m);
    const p = payload<{ warnings: string[] }>(await h.call('warapp_plan_turn', { game_id: GAME, structured: false, view: 'full' }));
    expect(p.warnings.join('\n')).toMatch(/^Headroom not checked: the plan worker failed/m);
    expect(f.failed.filter((k) => k === 'headroomTable').length).toBeGreaterThanOrEqual(2);
  });
});
