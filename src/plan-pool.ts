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

/** Where plans run, for warapp_session_status and the one log line: workers or this thread, and why. */
export type PlanPoolMode = { mode: 'worker'; heapMb: number; workers: number } | { mode: 'main-thread'; reason: 'off' | 'no-worker-file' };

/** The worker's file beside this module, as tsc emits it (dist/) and as the bundle (dist/bundle.js) finds it. */
export function planWorkerFile(base: string = import.meta.url): string | undefined {
  const p = fileURLToPath(new URL('./plan-worker.js', base));
  return existsSync(p) ? p : undefined;
}

export interface PlanPool {
  run<K extends PlanJobKind>(kind: K, input: PlanJobInput<K>, opts?: { signal?: AbortSignal }): Promise<PlanJobResult<K>>;
  /** Jobs waiting for a worker. */
  readonly queued: number;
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
}

/** Both signals given: the job's own and the tool call's (undefined outside a call). */
function signalsOf(own: AbortSignal | undefined): AbortSignal | undefined {
  const call = currentCallSignal();
  if (own && call) return AbortSignal.any([own, call]);
  return own ?? call;
}

/** One worker of the pool: its thread (made on first use) and the job it runs. */
interface Lane {
  worker: Worker | undefined;
  running: (Pending & { id: number }) | undefined;
}

/** A pool over `workers` worker threads running `file` (the plan-worker protocol), each taking the next job asked. */
export function workerPlanPool(file: string, opts: { maxHeapMb?: number; workers?: number } = {}): PlanPool {
  const maxHeapMb = opts.maxHeapMb ?? PLAN_MAX_HEAP_MB;
  const lanes: Lane[] = Array.from({ length: Math.max(1, opts.workers ?? 1) }, () => ({ worker: undefined, running: undefined }));
  const waiting: Pending[] = [];
  let nextId = 1;

  const spawn = (lane: Lane): Worker => {
    const w = new Worker(file, { resourceLimits: { maxOldGenerationSizeMb: maxHeapMb } });
    w.unref();
    w.on('message', (m: { id: number; ok: boolean; result?: unknown; message?: string }) => {
      if (lane.worker !== w || !lane.running || m.id !== lane.running.id) return;
      const job = lane.running;
      settle(lane);
      if (m.ok) job.resolve(m.result);
      else job.reject(new Error(m.message));
    });
    w.on('error', (e: Error & { code?: string }) => failWorker(lane, w, e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? new Error(`The plan ran out of memory (its limit is ${maxHeapMb} MB; WARAPP_PLAN_MAX_HEAP_MB sets it).`) : e));
    w.on('exit', (code) => failWorker(lane, w, new Error(`The plan worker exited (code ${code}) before it finished.`)));
    return w;
  };

  /** A worker died or was stopped: its running job fails with `e`, and its next job gets a new worker. */
  const failWorker = (lane: Lane, w: Worker, e: Error) => {
    if (lane.worker !== w) return;
    lane.worker = undefined;
    const job = lane.running;
    settle(lane);
    job?.reject(e);
  };

  const settle = (lane: Lane) => {
    const r = lane.running;
    if (r?.onAbort) r.signal?.removeEventListener('abort', r.onAbort);
    lane.running = undefined;
    queueMicrotask(pump);
  };

  /** Give each free worker the next job waiting, in the order asked. */
  const pump = () => {
    for (const lane of lanes) {
      if (lane.running) continue;
      let job = waiting.shift();
      while (job) {
        if (job.onAbort) job.signal?.removeEventListener('abort', job.onAbort);
        if (!job.signal?.aborted) break;
        job.reject(new PlanWorkStopped());
        job = waiting.shift();
      }
      if (!job) return;
      start(lane, job);
    }
  };

  const start = (lane: Lane, job: Pending) => {
    const id = nextId++;
    const current: Pending & { id: number } = { ...job, id };
    lane.running = current;
    current.onAbort = () => {
      if (lane.running !== current) return;
      // Stop the work now: terminate this worker; its exit is ignored (it is no longer the lane's).
      const w = lane.worker;
      lane.worker = undefined;
      settle(lane);
      void w?.terminate();
      current.reject(new PlanWorkStopped());
    };
    current.signal?.addEventListener('abort', current.onAbort, { once: true });
    lane.worker ??= spawn(lane);
    lane.worker.postMessage({ id, kind: job.kind, payload: job.input });
  };

  return {
    run(kind, input, o = {}) {
      const signal = signalsOf(o.signal);
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new PlanWorkStopped());
        const job: Pending = { kind, input, signal, resolve: resolve as (v: unknown) => void, reject };
        job.onAbort = () => {
          const i = waiting.indexOf(job);
          if (i >= 0) {
            waiting.splice(i, 1);
            reject(new PlanWorkStopped());
          }
        };
        signal?.addEventListener('abort', job.onAbort, { once: true });
        waiting.push(job);
        pump();
      });
    },
    get queued() {
      return waiting.length;
    },
    close() {
      for (const lane of lanes) {
        const w = lane.worker;
        const job = lane.running;
        if (job?.onAbort) job.signal?.removeEventListener('abort', job.onAbort);
        lane.worker = undefined;
        lane.running = undefined;
        void w?.terminate();
        job?.reject(new PlanWorkStopped());
      }
      for (const j of waiting.splice(0)) j.reject(new PlanWorkStopped());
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
      const signal = signalsOf(o.signal);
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
  shared = sharedMode.mode === 'worker' && file ? workerPlanPool(file, { maxHeapMb: sharedMode.heapMb, workers: sharedMode.workers }) : inProcessPlanPool();
  if (isHosted(env) || readEnvVar('WARAPP_CALL_LOG', { env })?.trim().toLowerCase() === 'on') log(planPoolLine(sharedMode));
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
