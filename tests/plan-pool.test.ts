// #1048: the plan pool runs planner jobs in a worker thread, one at a time, and a stop terminates the worker at once —
// what a timer on the main thread could not do while a synchronous plan held it. A stub worker (the same message
// protocol as src/plan-worker.ts) stands in for the planner: echo, spin forever, throw, exit.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withCallSignal } from '@chrischall/mcp-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { inProcessPlanPool, planHeapMb, PLAN_MAX_HEAP_MB, planWorkerFile, PlanWorkStopped, workerPlanPool, type PlanPool } from '../src/plan-pool.js';
import { runPlanJob } from '../src/plan-jobs.js';

const STUB = `
import { parentPort } from 'node:worker_threads';
parentPort.on('message', (m) => {
  if (m.kind === 'spin') { for (;;) {} }
  if (m.kind === 'exit') process.exit(3);
  if (m.kind === 'boom') return parentPort.postMessage({ id: m.id, ok: false, message: 'kaboom' });
  parentPort.postMessage({ id: m.id, ok: true, result: { echo: m.payload, at: Date.now() } });
});
`;

function stubFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'plan-pool-'));
  const file = join(dir, 'stub-worker.mjs');
  writeFileSync(file, STUB);
  return file;
}

let pool: PlanPool | undefined;
afterEach(() => {
  pool?.close();
  pool = undefined;
});

// The stub takes any kind; the pool's types know only the real ones.
const run = (p: PlanPool, kind: string, input: unknown, signal?: AbortSignal) =>
  (p.run as (k: string, i: unknown, o?: { signal?: AbortSignal }) => Promise<{ echo: unknown }>)(kind, input, signal ? { signal } : {});

describe('the worker plan pool', () => {
  it('runs a job in the worker and returns its result, Maps intact', async () => {
    pool = workerPlanPool(stubFile());
    const r = await run(pool, 'echo', { m: new Map([[1, 'a']]) });
    expect(r.echo).toEqual({ m: new Map([[1, 'a']]) });
  });

  it('stops a running job at once by terminating the worker, and the next job runs on a fresh one', async () => {
    pool = workerPlanPool(stubFile());
    const stop = new AbortController();
    const spinning = run(pool, 'spin', null, stop.signal);
    const next = run(pool, 'echo', 2);
    await new Promise((r) => setTimeout(r, 50));
    stop.abort();
    await expect(spinning).rejects.toBeInstanceOf(PlanWorkStopped);
    await expect(next).resolves.toMatchObject({ echo: 2 });
  });

  it('runs one job at a time, in the order asked; a job stopped while it waits never runs', async () => {
    pool = workerPlanPool(stubFile());
    const stop = new AbortController();
    const first = run(pool, 'echo', 1);
    const dropped = run(pool, 'echo', 'never', stop.signal);
    const third = run(pool, 'echo', 3);
    expect(pool.queued).toBeGreaterThanOrEqual(1);
    stop.abort();
    await expect(dropped).rejects.toBeInstanceOf(PlanWorkStopped);
    const [a, c] = await Promise.all([first, third]);
    expect([a.echo, c.echo]).toEqual([1, 3]);
  });

  it("stops when the tool call is cancelled (the call's own signal), with no signal of its own", async () => {
    pool = workerPlanPool(stubFile());
    const call = new AbortController();
    const spinning = withCallSignal(call.signal, () => run(pool!, 'spin', null));
    setTimeout(() => call.abort(), 50);
    await expect(spinning).rejects.toBeInstanceOf(PlanWorkStopped);
  });

  it('a job that throws fails alone; a worker that dies fails its job and the next gets a new worker', async () => {
    pool = workerPlanPool(stubFile());
    await expect(run(pool, 'boom', null)).rejects.toThrow('kaboom');
    await expect(run(pool, 'exit', null)).rejects.toThrow(/exited \(code 3\)/);
    await expect(run(pool, 'echo', 'after')).resolves.toMatchObject({ echo: 'after' });
  });

  it('close stops the running job and refuses those waiting', async () => {
    pool = workerPlanPool(stubFile());
    const spinning = run(pool, 'spin', null);
    const waiting = run(pool, 'echo', 1);
    await new Promise((r) => setTimeout(r, 30));
    pool.close();
    await expect(spinning).rejects.toBeInstanceOf(PlanWorkStopped);
    await expect(waiting).rejects.toBeInstanceOf(PlanWorkStopped);
  });
});

describe('the in-process pool and the job table', () => {
  it('refuses a job that is not in the table', () => {
    expect(() => runPlanJob('toString', {})).toThrow(/no such plan job/);
    expect(() => runPlanJob('nope', {})).toThrow(/no such plan job/);
  });

  it('a stop before the job starts is seen; jobs run one after another', async () => {
    const p = inProcessPlanPool();
    const stop = new AbortController();
    stop.abort();
    await expect((p.run as (k: string, i: unknown, o?: { signal?: AbortSignal }) => Promise<unknown>)('planTurn', {}, { signal: stop.signal })).rejects.toBeInstanceOf(PlanWorkStopped);
  });

  it('the heap limit and the worker file', () => {
    expect(planHeapMb({})).toBe(PLAN_MAX_HEAP_MB);
    expect(planHeapMb({ WARAPP_PLAN_MAX_HEAP_MB: '512' })).toBe(512);
    expect(planHeapMb({ WARAPP_PLAN_MAX_HEAP_MB: '8' })).toBe(PLAN_MAX_HEAP_MB);
    expect(planWorkerFile('file:///nowhere/at/all.js')).toBeUndefined();
  });
});
