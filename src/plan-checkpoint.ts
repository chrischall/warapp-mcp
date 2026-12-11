// #1048: planning is synchronous CPU work, and while it runs nothing else in the process can (hosted on 2026-12-11 a
// turn queue held up a healthcheck past 120 s). A checkpoint between the planner's runs gives the event loop a turn —
// timers fire (the turn queue's per-game timeout among them), other calls are answered — and stops the work when the
// caller gave up: the turn queue abandoned the game (`signal`) or the client cancelled the call (mcp-utils'
// `currentCallSignal`, the request's own AbortSignal, which mcp-host forwards).
import { currentCallSignal } from '@chrischall/mcp-utils';

/** Thrown at a checkpoint once the work is no longer wanted. */
export class PlanStopped extends Error {
  constructor() {
    super('stopped: the plan was cancelled or given up on');
  }
}

/** Yield to the event loop once, then throw {@link PlanStopped} if `signal` or the call's own signal is aborted. */
export async function planCheckpoint(signal?: AbortSignal): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
  if (signal?.aborted || currentCallSignal()?.aborted) throw new PlanStopped();
}
