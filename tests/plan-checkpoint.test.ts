// #1048: a checkpoint between planner runs gives the event loop a turn (timers, other calls) and stops a plan the
// caller gave up on — the turn queue's abandoned game (its signal) or a call the client cancelled (the call's signal).
import { withCallSignal } from '@chrischall/mcp-utils';
import { describe, expect, it } from 'vitest';
import { planCheckpoint, PlanStopped } from '../src/plan-checkpoint.js';

describe('planCheckpoint', () => {
  it('yields to the event loop: a callback queued before it runs first', async () => {
    let ran = false;
    setImmediate(() => {
      ran = true;
    });
    await planCheckpoint();
    expect(ran).toBe(true);
  });

  it("stops once the caller's signal is aborted", async () => {
    const abort = new AbortController();
    await expect(planCheckpoint(abort.signal)).resolves.toBeUndefined();
    abort.abort();
    await expect(planCheckpoint(abort.signal)).rejects.toBeInstanceOf(PlanStopped);
  });

  it('stops once the tool call itself is cancelled (the request signal mcp-host forwards)', async () => {
    const call = new AbortController();
    await withCallSignal(call.signal, async () => {
      await expect(planCheckpoint()).resolves.toBeUndefined();
      call.abort();
      await expect(planCheckpoint()).rejects.toBeInstanceOf(PlanStopped);
    });
  });
});
