// #1048: planner work off the main thread. Planning is synchronous CPU work; on the main thread a long plan held every
// other tool call of the process (hosted on 2026-12-11 a healthcheck waited past 120 s, and a timer — a timeout, the
// client's cancel — could not stop it). The pool runs each job (src/plan-jobs.ts) in a worker thread, in the order
// asked; stopping a job (its signal, or the tool call's own signal that mcp-host forwards on a client cancel) terminates
// its worker at once, and the next job there gets a fresh one. #1066 follow-up (owner, 2026-12-11): more than one worker
// (`WARAPP_PLAN_WORKERS`, default 2), each taking the next job from one queue, so a small game's job runs beside a big
// map's stress test instead of waiting behind it (hosted 0.42.0: a small game's check_plan got no answer in 30 minutes).
// Without the worker's file (a test run from src/) or with WARAPP_PLAN_WORKER=off, jobs run on this thread, after a
// turn of the event loop, still one at a time.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { currentCallSignal, readEnvVar } from '@chrischall/mcp-utils';
import { isHosted } from './hosted.js';
import { PlanStopped as PlanWorkStopped } from './plan-checkpoint.js';
import { runPlanJob, type PlanJobInput, type PlanJobKind, type PlanJobResult } from './plan-jobs.js';

/** Thrown when a job is stopped (its signal or the call's was aborted) before it finished: the checkpoints' own error. */
export { PlanStopped as PlanWorkStopped } from './plan-checkpoint.js';

/** The worker's old-generation heap limit (MB) by default, locally; `WARAPP_PLAN_MAX_HEAP_MB` sets it (32 or more). */
export const PLAN_MAX_HEAP_MB = 512;

/**
 * Hosted, the default is smaller: the whole child (the main thread's client bundle, caches and state, plus the worker's
 * heap, young generation and code) must stay inside the registration's memory (768 MiB for war.app, 2026-12-11), and
 * past it the host kills the child, not just the plan. 256, as the calibration harness's worker.
 */
export const HOSTED_PLAN_MAX_HEAP_MB = 256;

/**
 * Hosted with more than one worker, the heaps share {@link HOSTED_PLAN_HEAP_BUDGET_MB} (each worker also carries its own
 * young generation and code, so the budget is kept below twice the one worker's): 192 each for the default two.
 */
export const HOSTED_PLAN_HEAP_BUDGET_MB = 384;
export const HOSTED_PLAN_SHARED_HEAP_MB = HOSTED_PLAN_HEAP_BUDGET_MB / 2;

/** The workers by default, and the most `WARAPP_PLAN_WORKERS` may ask for. */
export const PLAN_WORKERS = 2;
export const MAX_PLAN_WORKERS = 4;

/** How many plan workers: `WARAPP_PLAN_WORKERS` (1 to {@link MAX_PLAN_WORKERS}), else {@link PLAN_WORKERS}. */
export function planWorkers(env: NodeJS.ProcessEnv = process.env): number {
  const raw = readEnvVar('WARAPP_PLAN_WORKERS', { env })?.trim() ?? '';
  const n = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  return n >= 1 && n <= MAX_PLAN_WORKERS ? n : PLAN_WORKERS;
}

/** Each worker's heap limit: `WARAPP_PLAN_MAX_HEAP_MB`, else hosted one worker's 256 or the shared budget split, else 512. */
export function planHeapMb(env: NodeJS.ProcessEnv = process.env): number {
  const raw = readEnvVar('WARAPP_PLAN_MAX_HEAP_MB', { env })?.trim() ?? '';
  const mb = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (mb >= 32) return mb;
  if (!isHosted(env)) return PLAN_MAX_HEAP_MB;
  const workers = planWorkers(env);
  return workers === 1 ? HOSTED_PLAN_MAX_HEAP_MB : Math.floor(HOSTED_PLAN_HEAP_BUDGET_MB / workers);
}

/**
 * The heap a job that ran out of memory runs again at, alone (#1068 review): hosted with more than one worker and no
 * heap set, the one-worker heap; otherwise none (a set heap is the owner's, and locally each worker has 512).
 */
export function planRetryHeapMb(env: NodeJS.ProcessEnv = process.env): number | undefined {
  if (!isHosted(env) || planWorkers(env) === 1) return undefined;
  const raw = readEnvVar('WARAPP_PLAN_MAX_HEAP_MB', { env })?.trim() ?? '';
  return /^\d+$/.test(raw) && Number(raw) >= 32 ? undefined : HOSTED_PLAN_MAX_HEAP_MB;
}

/** Jobs this long or longer are logged with their heap (shorter ones would flood the log). */
export const PLAN_JOB_LOG_MS = 1000;

/** The call-log line for a finished job: its duration and the worker's heap against its limit. */
export function planJobLine(d: PlanJobDone): string {
  const heap = d.heapMb === undefined ? 'worker heap unread' : `worker heap ${d.heapMb} MB (with external) of ${d.limitMb}`;
  return `[warapp] plan job ${d.kind} ${(d.ms / 1000).toFixed(1)} s, ${heap}${d.retried ? ' (run again alone after running out of memory)' : ''}`;
}

/** Where plans run, for warapp_session_status and the one log line: workers or this thread, and why. */
export type PlanPoolMode = { mode: 'worker'; heapMb: number; workers: number } | { mode: 'main-thread'; reason: 'off' | 'no-worker-file' };

/** The worker's file beside this module, as tsc emits it (dist/) and as the bundle (dist/bundle.js) finds it. */
export function planWorkerFile(base: string = import.meta.url): string | undefined {
  const p = fileURLToPath(new URL('./plan-worker.js', base));
  return existsSync(p) ? p : undefined;
}

export interface PlanJobOptions {
  /** Stops the job, beside the tool call's own signal. */
  signal?: AbortSignal;
  /** The tool call's cancel does not stop the job: work that is done once for good (the finished-game pass, #1065). */
  outlivesCall?: boolean;
}

export interface PlanPool {
  run<K extends PlanJobKind>(kind: K, input: PlanJobInput<K>, opts?: PlanJobOptions): Promise<PlanJobResult<K>>;
  /** Jobs waiting for a worker. */
  readonly queued: number;
  /** Threads alive or still being torn down, until each exits (a worker pool; absent for the in-process one). */
  readonly live?: number;
  /** Terminate every worker and refuse every job waiting. */
  close(): void;
}

interface Pending {
  kind: string;
  input: unknown;
  signal: AbortSignal | undefined;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  onAbort?: () => void;
  /** Run again alone at the retry heap, after running out of memory at the lanes' own (#1068 review). */
  retry?: boolean;
}

/** Both signals given: the job's own and the tool call's (undefined outside a call, or for a job that outlives it). */
function signalsOf({ signal: own, outlivesCall }: PlanJobOptions): AbortSignal | undefined {
  const call = outlivesCall ? undefined : currentCallSignal();
  if (own && call) return AbortSignal.any([own, call]);
  return own ?? call;
}

/** What one finished job cost, for the call log (#1068 review): the heap is the worker's at the job's end. */
export interface PlanJobDone {
  kind: string;
  ms: number;
  /** The worker's V8 total heap plus its external memory (MB) when the job ended; absent when the worker sent none. */
  heapMb?: number;
  limitMb: number;
  /** Ran alone at the retry heap after running out of memory. */
  retried?: boolean;
}

/** One worker of the pool: its thread (made on first use), the job it runs, and a thread still being torn down. */
interface Lane {
  worker: Worker | undefined;
  running: (Pending & { id: number; startedAt: number }) | undefined;
  /** A terminated thread not yet gone: the lane takes no job until it is, so heaps never overlap (#1068 review). */
  dying: Promise<void> | undefined;
  /** The thread runs at the retry heap: torn down once its job ends. */
  big: boolean;
}

export interface WorkerPoolOptions {
  maxHeapMb?: number;
  workers?: number;
  /**
   * A job that runs out of memory runs once more at this heap, alone: it waits for every other worker to be idle and
   * gone, and nothing else starts until it ends (#1068 review: two workers split the hosted heap, and a big map's plan
   * may need the one-worker heap). Only above `maxHeapMb`.
   */
  retryHeapMb?: number;
  onJobDone?: (done: PlanJobDone) => void;
}

const oomError = (mb: number) => new Error(`The plan ran out of memory (its limit is ${mb} MB; WARAPP_PLAN_MAX_HEAP_MB sets it).`);

/** A pool over `workers` worker threads running `file` (the plan-worker protocol), each taking the next job asked. */
export function workerPlanPool(file: string, opts: WorkerPoolOptions = {}): PlanPool {
  const maxHeapMb = opts.maxHeapMb ?? PLAN_MAX_HEAP_MB;
  const retryHeapMb = opts.retryHeapMb !== undefined && opts.retryHeapMb > maxHeapMb ? opts.retryHeapMb : undefined;
  const lanes: Lane[] = Array.from({ length: Math.max(1, opts.workers ?? 1) }, () => ({ worker: undefined, running: undefined, dying: undefined, big: false }));
  const waiting: Pending[] = [];
  let nextId = 1;
  let closed = false;
  /** Every thread from its start to its exit event, so `live` counts what is really there. */
  const threads = new Set<Worker>();

  /** Tear a lane's thread down; the lane is busy until it is gone. */
  const retire = (lane: Lane, w: Worker) => {
    if (lane.worker === w) lane.worker = undefined;
    lane.big = false;
    const dying = w
      .terminate()
      .catch(() => undefined)
      .then(() => {
        if (lane.dying === dying) lane.dying = undefined;
        if (!closed) pump();
      });
    lane.dying = dying;
  };

  const spawn = (lane: Lane, heapMb: number): Worker => {
    const w = new Worker(file, { resourceLimits: { maxOldGenerationSizeMb: heapMb } });
    w.unref();
    threads.add(w);
    w.once('exit', () => threads.delete(w));
    w.on('message', (m: { id: number; ok: boolean; result?: unknown; message?: string; heapMb?: number }) => {
      if (lane.worker !== w || !lane.running || m.id !== lane.running.id) return;
      const job = lane.running;
      opts.onJobDone?.({
        kind: job.kind,
        ms: Date.now() - job.startedAt,
        ...(typeof m.heapMb === 'number' ? { heapMb: m.heapMb } : {}),
        limitMb: heapMb,
        ...(job.retry ? { retried: true } : {}),
      });
      if (lane.big) retire(lane, w);
      settle(lane);
      if (m.ok) job.resolve(m.result);
      else job.reject(new Error(m.message));
    });
    w.on('error', (e: Error & { code?: string }) => failWorker(lane, w, e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? oomError(heapMb) : e, e.code === 'ERR_WORKER_OUT_OF_MEMORY'));
    w.on('exit', (code) => failWorker(lane, w, new Error(`The plan worker exited (code ${code}) before it finished.`), false));
    return w;
  };

  /** A worker died: its running job fails with `e` (or, out of memory, waits to run once more alone at the retry heap). */
  const failWorker = (lane: Lane, w: Worker, e: Error, oom: boolean) => {
    if (lane.worker !== w) return;
    const job = lane.running;
    retire(lane, w);
    settle(lane);
    if (!job) return;
    if (oom && retryHeapMb !== undefined && !job.retry && !job.signal?.aborted) {
      const again: Pending = { kind: job.kind, input: job.input, signal: job.signal, resolve: job.resolve, reject: job.reject, retry: true };
      watchWaiting(again);
      waiting.unshift(again);
      return;
    }
    job.reject(e);
  };

  const settle = (lane: Lane) => {
    const r = lane.running;
    if (r?.onAbort) r.signal?.removeEventListener('abort', r.onAbort);
    lane.running = undefined;
    queueMicrotask(pump);
  };

  /** A waiting job's stop: taken out of the queue and refused. */
  const watchWaiting = (job: Pending) => {
    job.onAbort = () => {
      const i = waiting.indexOf(job);
      if (i >= 0) {
        waiting.splice(i, 1);
        job.reject(new PlanWorkStopped());
        queueMicrotask(pump);
      }
    };
    job.signal?.addEventListener('abort', job.onAbort, { once: true });
  };

  /** The next job waiting, stopped ones refused on the way; left in the queue. */
  const head = (): Pending | undefined => {
    for (;;) {
      const job = waiting[0];
      if (!job?.signal?.aborted) return job;
      waiting.shift();
      if (job.onAbort) job.signal?.removeEventListener('abort', job.onAbort);
      job.reject(new PlanWorkStopped());
    }
  };

  /** Give each free worker the next job waiting, in the order asked; a retry runs alone. */
  const pump = () => {
    if (closed) return;
    if (lanes.some((l) => l.big)) return;
    for (const lane of lanes) {
      const job = head();
      if (!job) return;
      if (job.retry) {
        // Alone: every other lane idle and its thread gone (idle threads are torn down), then this lane at the retry heap.
        if (lanes.some((l) => l.running)) return;
        for (const l of lanes) if (l.worker) retire(l, l.worker);
        if (lanes.some((l) => l.dying)) return;
        waiting.shift();
        start(lanes[0]!, job, true);
        return;
      }
      if (lane.running || lane.dying) continue;
      waiting.shift();
      start(lane, job, false);
    }
  };

  const start = (lane: Lane, job: Pending, big: boolean) => {
    if (job.onAbort) job.signal?.removeEventListener('abort', job.onAbort);
    const id = nextId++;
    const current = { ...job, id, startedAt: Date.now() };
    delete current.onAbort;
    lane.running = current;
    current.onAbort = () => {
      if (lane.running !== current) return;
      // Stop the work now: terminate this worker; the lane takes no job until the thread is gone.
      if (lane.worker) retire(lane, lane.worker);
      settle(lane);
      current.reject(new PlanWorkStopped());
    };
    current.signal?.addEventListener('abort', current.onAbort, { once: true });
    if (big) {
      lane.big = true;
      lane.worker = spawn(lane, retryHeapMb!);
    } else lane.worker ??= spawn(lane, maxHeapMb);
    lane.worker.postMessage({ id, kind: job.kind, payload: job.input });
  };

  return {
    run(kind, input, o = {}) {
      const signal = signalsOf(o);
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new PlanWorkStopped());
        const job: Pending = { kind, input, signal, resolve: resolve as (v: unknown) => void, reject };
        watchWaiting(job);
        waiting.push(job);
        pump();
      });
    },
    get queued() {
      return waiting.length;
    },
    get live() {
      return threads.size;
    },
    close() {
      closed = true;
      for (const lane of lanes) {
        const job = lane.running;
        if (job?.onAbort) job.signal?.removeEventListener('abort', job.onAbort);
        lane.running = undefined;
        if (lane.worker) retire(lane, lane.worker);
        job?.reject(new PlanWorkStopped());
      }
      for (const j of waiting.splice(0)) {
        if (j.onAbort) j.signal?.removeEventListener('abort', j.onAbort);
        j.reject(new PlanWorkStopped());
      }
    },
  };
}

/**
 * A pool on this thread: each job after a turn of the event loop, one at a time; a stop is seen before it starts.
 * The input and the result are structured-cloned, exactly as a worker's message would be, so a caller that relies on
 * object identity across the boundary (a WeakMap keyed by the plan, a shared graph) fails here too, in the tests.
 */
export function inProcessPlanPool(): PlanPool {
  let chain: Promise<unknown> = Promise.resolve();
  let queued = 0;
  return {
    run(kind, input, o = {}) {
      const signal = signalsOf(o);
      queued++;
      const job = chain.then(async () => {
        queued--;
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (signal?.aborted) throw new PlanWorkStopped();
        return structuredClone(runPlanJob(kind, structuredClone(input))) as PlanJobResult<typeof kind>;
      });
      chain = job.catch(() => undefined);
      return job;
    },
    get queued() {
      return queued;
    },
    close() {},
  };
}

let shared: PlanPool | undefined;
let sharedMode: PlanPoolMode | undefined;

/** The mode the process's pool would take: the worker when its file is there and WARAPP_PLAN_WORKER is not `off`. */
export function planPoolModeFor(env: NodeJS.ProcessEnv, file: string | undefined = planWorkerFile()): PlanPoolMode {
  if (readEnvVar('WARAPP_PLAN_WORKER', { env })?.trim().toLowerCase() === 'off') return { mode: 'main-thread', reason: 'off' };
  return file ? { mode: 'worker', heapMb: planHeapMb(env), workers: planWorkers(env) } : { mode: 'main-thread', reason: 'no-worker-file' };
}

/** The one stderr line saying where plans run (hosted, a missing worker file must not pass unseen). */
export function planPoolLine(m: PlanPoolMode): string {
  return m.mode === 'worker'
    ? m.workers === 1
      ? `[warapp] plans run in a worker thread (heap limit ${m.heapMb} MB)`
      : `[warapp] plans run in ${m.workers} worker threads (heap limit ${m.heapMb} MB each)`
    : `[warapp] plans run on the main thread (${m.reason === 'off' ? 'WARAPP_PLAN_WORKER=off' : 'the worker file plan-worker.js was not found'}): other calls wait while a plan runs`;
}

/**
 * The process's plan pool, made on first use. Hosted, or with WARAPP_CALL_LOG=on, its mode is logged once to stderr.
 */
export function planPool(env: NodeJS.ProcessEnv = process.env, log: (line: string) => void = (l) => process.stderr.write(`${l}\n`)): PlanPool {
  if (shared) return shared;
  const file = planWorkerFile();
  sharedMode = planPoolModeFor(env, file);
  // The call log's own switch (src/call-timing.ts reads it the same way): hosted unless off, else only when on.
  const callLog = readEnvVar('WARAPP_CALL_LOG', { env })?.trim().toLowerCase();
  const logged = callLog === 'on' || (isHosted(env) && callLog !== 'off');
  const retryHeapMb = planRetryHeapMb(env);
  shared =
    sharedMode.mode === 'worker' && file
      ? workerPlanPool(file, {
          maxHeapMb: sharedMode.heapMb,
          workers: sharedMode.workers,
          ...(retryHeapMb !== undefined ? { retryHeapMb } : {}),
          ...(logged ? { onJobDone: (d: PlanJobDone) => (d.ms >= PLAN_JOB_LOG_MS || d.retried ? log(planJobLine(d)) : undefined) } : {}),
        })
      : inProcessPlanPool();
  if (logged) log(planPoolLine(sharedMode));
  return shared;
}

/** Where plans run in this process: the pool's mode once made, else the mode it would take (no worker is started). */
export function planPoolMode(env: NodeJS.ProcessEnv = process.env): PlanPoolMode {
  return sharedMode ?? planPoolModeFor(env);
}

/** Test seam: forget the process's pool (closing it). */
export function resetPlanPool(pool?: PlanPool): void {
  shared?.close();
  shared = pool;
  sharedMode = undefined;
}
