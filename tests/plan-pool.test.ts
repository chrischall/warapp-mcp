// #1048: the plan pool runs planner jobs in a worker thread, one at a time, and a stop terminates the worker at once —
// what a timer on the main thread could not do while a synchronous plan held it. A stub worker (the same message
// protocol as src/plan-worker.ts) stands in for the planner: echo, spin forever, throw, exit.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withCallSignal } from '@chrischall/mcp-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import {
  HOSTED_PLAN_MAX_HEAP_MB,
  HOSTED_PLAN_SHARED_HEAP_MB,
  inProcessPlanPool,
  planHeapMb,
  planJobLine,
  PLAN_MAX_HEAP_MB,
  planRetryHeapMb,
  planPool,
  planPoolLine,
  planPoolMode,
  planPoolModeFor,
  planWorkerFile,
  planWorkers,
  PlanWorkStopped,
  resetPlanPool,
  workerPlanPool,
  type PlanPool,
} from '../src/plan-pool.js';
import { runPlanJob } from '../src/plan-jobs.js';

const STUB = `
import { parentPort } from 'node:worker_threads';
parentPort.on('message', (m) => {
  if (m.kind === 'spin') { for (;;) {} }
  if (m.kind === 'exit') process.exit(3);
  if (m.kind === 'boom') return parentPort.postMessage({ id: m.id, ok: false, message: 'kaboom' });
  if (m.kind === 'hog') {
    const keep = [];
    while (keep.length * 0.8 < m.payload) keep.push(new Array(100000).fill(1.5));
    return parentPort.postMessage({ id: m.id, ok: true, result: { echo: keep.length }, heapMb: 77 });
  }
  parentPort.postMessage({ id: m.id, ok: true, result: { echo: m.payload, at: Date.now() }, heapMb: 5 });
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

describe('#1066 follow-up: more than one worker, so a small game never waits behind a big map', () => {
  const settled = async (p: Promise<unknown>, ms = 100) => Promise.race([p.then(() => 'done', () => 'failed'), new Promise((r) => setTimeout(() => r('pending'), ms))]);

  it('with two workers a job runs beside a long one instead of waiting for it', async () => {
    pool = workerPlanPool(stubFile(), { workers: 2 });
    const long = run(pool, 'spin', null);
    await expect(run(pool, 'echo', 'small')).resolves.toMatchObject({ echo: 'small' });
    expect(await settled(long)).toBe('pending');
  });

  it('with one worker the same job waits, as before', async () => {
    pool = workerPlanPool(stubFile(), { workers: 1 });
    void run(pool, 'spin', null).catch(() => undefined);
    expect(await settled(run(pool, 'echo', 'small'), 150)).toBe('pending');
  });

  it('a third job waits for the first worker free, in the order asked', async () => {
    pool = workerPlanPool(stubFile(), { workers: 2 });
    const stop = new AbortController();
    const a = run(pool, 'spin', null, stop.signal);
    const b = run(pool, 'spin', null);
    const c = run(pool, 'echo', 'third');
    expect(await settled(c)).toBe('pending');
    expect(pool.queued).toBe(1);
    stop.abort();
    await expect(a).rejects.toBeInstanceOf(PlanWorkStopped);
    await expect(c).resolves.toMatchObject({ echo: 'third' });
    expect(await settled(b)).toBe('pending');
  });

  it('stopping a job or a worker dying ends that worker alone', async () => {
    pool = workerPlanPool(stubFile(), { workers: 2 });
    const stop = new AbortController();
    const other = run(pool, 'spin', null);
    const stopped = run(pool, 'spin', null, stop.signal);
    await new Promise((r) => setTimeout(r, 30));
    stop.abort();
    await expect(stopped).rejects.toBeInstanceOf(PlanWorkStopped);
    await expect(run(pool, 'exit', null)).rejects.toThrow(/exited \(code 3\)/);
    await expect(run(pool, 'echo', 'after')).resolves.toMatchObject({ echo: 'after' });
    expect(await settled(other)).toBe('pending');
  });

  it('close stops every running job and refuses those waiting', async () => {
    pool = workerPlanPool(stubFile(), { workers: 2 });
    const jobs = [run(pool, 'spin', null), run(pool, 'spin', null), run(pool, 'echo', 1)];
    await new Promise((r) => setTimeout(r, 30));
    pool.close();
    for (const j of jobs) await expect(j).rejects.toBeInstanceOf(PlanWorkStopped);
  });

  it('how many: WARAPP_PLAN_WORKERS (1 to 4), else 2; hosted each heap is smaller so the child still fits', () => {
    expect(planWorkers({})).toBe(2);
    expect(planWorkers({ WARAPP_PLAN_WORKERS: '1' })).toBe(1);
    expect(planWorkers({ WARAPP_PLAN_WORKERS: '4' })).toBe(4);
    expect(planWorkers({ WARAPP_PLAN_WORKERS: '9' })).toBe(2);
    expect(planWorkers({ WARAPP_PLAN_WORKERS: 'x' })).toBe(2);
    const hosted = { MCP_HOST_METER_FILE: '/tmp/meter' };
    expect(planHeapMb(hosted)).toBe(HOSTED_PLAN_SHARED_HEAP_MB);
    expect(HOSTED_PLAN_SHARED_HEAP_MB * 2).toBeLessThanOrEqual(384);
    expect(planHeapMb({ ...hosted, WARAPP_PLAN_WORKERS: '1' })).toBe(HOSTED_PLAN_MAX_HEAP_MB);
    expect(planHeapMb({ ...hosted, WARAPP_PLAN_WORKERS: '4' })).toBe(96);
    expect(planHeapMb({ ...hosted, WARAPP_PLAN_MAX_HEAP_MB: '400' })).toBe(400);
    expect(planHeapMb({})).toBe(PLAN_MAX_HEAP_MB);
  });
});

describe('#1068 review: memory', () => {
  it('a stopped worker keeps its lane until the thread is gone, so two heaps never overlap in one lane', async () => {
    pool = workerPlanPool(stubFile(), { workers: 1 });
    const stop = new AbortController();
    const spinning = run(pool, 'spin', null, stop.signal);
    await new Promise((r) => setTimeout(r, 30));
    const next = run(pool, 'echo', 'next');
    stop.abort();
    // The next job would start in a microtask, before the stopped thread's exit event (a later turn of the loop).
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(pool.live).toBe(1);
    await expect(spinning).rejects.toBeInstanceOf(PlanWorkStopped);
    await expect(next).resolves.toMatchObject({ echo: 'next' });
    expect(pool.live).toBe(1);
  });

  it('a job that runs out of memory runs once more, alone, at the retry heap', async () => {
    const done: { kind: string; retried?: boolean; limitMb: number }[] = [];
    pool = workerPlanPool(stubFile(), { workers: 2, maxHeapMb: 32, retryHeapMb: 160, onJobDone: (d) => done.push(d) });
    await expect(run(pool, 'hog', 60)).resolves.toMatchObject({ echo: expect.any(Number) });
    expect(done).toEqual([expect.objectContaining({ kind: 'hog', retried: true, limitMb: 160 })]);
  });

  it('without a retry heap it fails as before, saying the limit', async () => {
    pool = workerPlanPool(stubFile(), { workers: 2, maxHeapMb: 32 });
    await expect(run(pool, 'hog', 60)).rejects.toThrow(/ran out of memory \(its limit is 32 MB/);
  });

  it('the retry waits for the other worker to finish, and nothing starts beside it', async () => {
    pool = workerPlanPool(stubFile(), { workers: 2, maxHeapMb: 32, retryHeapMb: 160 });
    const stop = new AbortController();
    const other = run(pool, 'spin', null, stop.signal);
    const hog = run(pool, 'hog', 60);
    const settled = (p: Promise<unknown>) => Promise.race([p.then(() => 'done', () => 'failed'), new Promise((r) => setTimeout(() => r('pending'), 300))]);
    expect(await settled(hog)).toBe('pending');
    stop.abort();
    await expect(other).rejects.toBeInstanceOf(PlanWorkStopped);
    await expect(hog).resolves.toMatchObject({ echo: expect.any(Number) });
    await expect(run(pool, 'echo', 'after')).resolves.toMatchObject({ echo: 'after' });
  });

  it("reports each job's duration and the worker's heap; the log line says both", async () => {
    const done: unknown[] = [];
    pool = workerPlanPool(stubFile(), { maxHeapMb: 64, onJobDone: (d) => done.push(d) });
    await run(pool, 'echo', 1);
    expect(done).toEqual([expect.objectContaining({ kind: 'echo', heapMb: 5, limitMb: 64 })]);
    expect(planJobLine({ kind: 'planTurn', ms: 61_234, heapMb: 180, limitMb: 192 })).toBe('[warapp] plan job planTurn 61.2 s, worker heap 180 MB (with external) of 192');
    expect(planJobLine({ kind: 'stressPlan', ms: 900, limitMb: 256, retried: true })).toMatch(/heap unread \(run again alone after running out of memory\)$/);
  });

  it('the retry heap: hosted with two or more workers and no heap set, the one-worker heap', () => {
    const hosted = { MCP_HOST_METER_FILE: '/tmp/meter' };
    expect(planRetryHeapMb(hosted)).toBe(HOSTED_PLAN_MAX_HEAP_MB);
    expect(planRetryHeapMb({ ...hosted, WARAPP_PLAN_WORKERS: '1' })).toBeUndefined();
    expect(planRetryHeapMb({ ...hosted, WARAPP_PLAN_MAX_HEAP_MB: '300' })).toBeUndefined();
    expect(planRetryHeapMb({})).toBeUndefined();
  });

  it('close takes the waiting jobs off their signals', async () => {
    pool = workerPlanPool(stubFile(), { workers: 1 });
    const stop = new AbortController();
    const removed: string[] = [];
    const remove = stop.signal.removeEventListener.bind(stop.signal);
    stop.signal.removeEventListener = ((t: string, l: EventListener) => {
      removed.push(t);
      remove(t, l);
    }) as typeof stop.signal.removeEventListener;
    void run(pool, 'spin', null).catch(() => undefined);
    const waiting = run(pool, 'echo', 1, stop.signal);
    pool.close();
    await expect(waiting).rejects.toBeInstanceOf(PlanWorkStopped);
    expect(removed).toContain('abort');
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

  it('hosted, the default heap is smaller: the whole child must fit the registration', () => {
    const hosted = { MCP_HOST_METER_FILE: '/tmp/meter', WARAPP_PLAN_WORKERS: '1' };
    expect(planHeapMb(hosted)).toBe(HOSTED_PLAN_MAX_HEAP_MB);
    expect(planHeapMb({ ...hosted, WARAPP_PLAN_MAX_HEAP_MB: '400' })).toBe(400);
  });

  it('finds the worker beside the bundle (dist/bundle.js beside dist/plan-worker.js)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'plan-worker-file-'));
    writeFileSync(join(dir, 'plan-worker.js'), '');
    expect(planWorkerFile(`file://${dir}/bundle.js`)).toBe(join(dir, 'plan-worker.js'));
  });

  it('the build puts the worker beside the bundle (needs a build)', () => {
    const bundle = fileURLToPath(new URL('../dist/bundle.js', import.meta.url));
    if (!existsSync(bundle)) return;
    expect(planWorkerFile(`file://${bundle}`)).toBe(fileURLToPath(new URL('../dist/plan-worker.js', import.meta.url)));
  });
});

describe('where plans run, said', () => {
  afterEach(() => resetPlanPool());

  it('the mode: a worker with its heap, or the main thread and why', () => {
    expect(planPoolModeFor({}, '/x/plan-worker.js')).toEqual({ mode: 'worker', heapMb: PLAN_MAX_HEAP_MB, workers: 2 });
    expect(planPoolModeFor({ WARAPP_PLAN_WORKERS: '1' }, '/x/plan-worker.js')).toEqual({ mode: 'worker', heapMb: PLAN_MAX_HEAP_MB, workers: 1 });
    expect(planPoolModeFor({}, undefined)).toEqual({ mode: 'main-thread', reason: 'no-worker-file' });
    expect(planPoolModeFor({ WARAPP_PLAN_WORKER: 'off' }, '/x/plan-worker.js')).toEqual({ mode: 'main-thread', reason: 'off' });
    expect(planPoolLine({ mode: 'worker', heapMb: 256, workers: 1 })).toBe('[warapp] plans run in a worker thread (heap limit 256 MB)');
    expect(planPoolLine({ mode: 'worker', heapMb: 192, workers: 2 })).toBe('[warapp] plans run in 2 worker threads (heap limit 192 MB each)');
    expect(planPoolLine({ mode: 'main-thread', reason: 'no-worker-file' })).toMatch(/main thread \(the worker file plan-worker\.js was not found\): other calls wait/);
  });

  it('logs the mode once, hosted only (or with WARAPP_CALL_LOG=on)', () => {
    const lines: string[] = [];
    planPool({}, (l) => lines.push(l));
    expect(lines).toEqual([]);
    resetPlanPool();
    const hosted = { MCP_HOST_METER_FILE: '/tmp/meter' };
    planPool(hosted, (l) => lines.push(l));
    planPool(hosted, (l) => lines.push(l));
    expect(lines).toHaveLength(1);
    // Run from src/ there is no worker file beside the module: the main thread, said plainly.
    expect(lines[0]).toMatch(/main thread/);
    expect(planPoolMode()).toEqual({ mode: 'main-thread', reason: 'no-worker-file' });
  });
});

