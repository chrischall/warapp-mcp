// #1048: planner work off the main thread. Planning is synchronous CPU work; on the main thread a long plan held every
// other tool call of the process (hosted on 2026-12-11 a healthcheck waited past 120 s, and a timer — a timeout, the
// client's cancel — could not stop it). The pool runs each job (src/plan-jobs.ts) in one worker thread, one job at a
// time in the order asked (so plans never compete for the CPU); stopping a job (its signal, or the tool call's own
// signal that mcp-host forwards on a client cancel) terminates the worker at once, and the next job gets a fresh one.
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

export function planHeapMb(env: NodeJS.ProcessEnv = process.env): number {
  const raw = readEnvVar('WARAPP_PLAN_MAX_HEAP_MB', { env })?.trim() ?? '';
  const mb = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  return mb >= 32 ? mb : isHosted(env) ? HOSTED_PLAN_MAX_HEAP_MB : PLAN_MAX_HEAP_MB;
}

/** Where plans run, for warapp_session_status and the one log line: a worker or this thread, and why. */
export type PlanPoolMode = { mode: 'worker'; heapMb: number } | { mode: 'main-thread'; reason: 'off' | 'no-worker-file' };

/** The worker's file beside this module, as tsc emits it (dist/) and as the bundle (dist/bundle.js) finds it. */
export function planWorkerFile(base: string = import.meta.url): string | undefined {
  const p = fileURLToPath(new URL('./plan-worker.js', base));
  return existsSync(p) ? p : undefined;
}

export interface PlanPool {
  run<K extends PlanJobKind>(kind: K, input: PlanJobInput<K>, opts?: { signal?: AbortSignal }): Promise<PlanJobResult<K>>;
  /** Jobs waiting behind the running one. */
  readonly queued: number;
  /** Terminate the worker and refuse every job waiting. */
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

/** A pool over a worker thread running `file` (the plan-worker protocol). */
export function workerPlanPool(file: string, opts: { maxHeapMb?: number } = {}): PlanPool {
  const maxHeapMb = opts.maxHeapMb ?? PLAN_MAX_HEAP_MB;
  const waiting: Pending[] = [];
  let worker: Worker | undefined;
  let running: (Pending & { id: number }) | undefined;
  let nextId = 1;

  const spawn = (): Worker => {
    const w = new Worker(file, { resourceLimits: { maxOldGenerationSizeMb: maxHeapMb } });
    w.unref();
    w.on('message', (m: { id: number; ok: boolean; result?: unknown; message?: string }) => {
      if (!running || m.id !== running.id) return;
      const job = running;
      settle();
      if (m.ok) job.resolve(m.result);
      else job.reject(new Error(m.message));
    });
    w.on('error', (e: Error & { code?: string }) => failWorker(w, e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? new Error(`The plan ran out of memory (its limit is ${maxHeapMb} MB; WARAPP_PLAN_MAX_HEAP_MB sets it).`) : e));
    w.on('exit', (code) => failWorker(w, new Error(`The plan worker exited (code ${code}) before it finished.`)));
    return w;
  };

  /** The worker died or was stopped: the running job fails with `e`, and the next job gets a new worker. */
  const failWorker = (w: Worker, e: Error) => {
    if (worker !== w) return;
    worker = undefined;
    const job = running;
    settle();
    job?.reject(e);
  };

  const settle = () => {
    if (running?.onAbort) running.signal?.removeEventListener('abort', running.onAbort);
    running = undefined;
    queueMicrotask(pump);
  };

  const pump = () => {
    if (running) return;
    const job = waiting.shift();
    if (!job) return;
    if (job.onAbort) job.signal?.removeEventListener('abort', job.onAbort);
    if (job.signal?.aborted) {
      job.reject(new PlanWorkStopped());
      return pump();
    }
    const id = nextId++;
    running = { ...job, id };
    const current = running;
    current.onAbort = () => {
      if (running !== current) return;
      // Stop the work now: terminate the worker; its exit is ignored (it is no longer `worker`).
      const w = worker;
      worker = undefined;
      settle();
      void w?.terminate();
      current.reject(new PlanWorkStopped());
    };
    current.signal?.addEventListener('abort', current.onAbort, { once: true });
    worker ??= spawn();
    worker.postMessage({ id, kind: job.kind, payload: job.input });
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
      const w = worker;
      worker = undefined;
      const job = running;
      running = undefined;
      void w?.terminate();
      job?.reject(new PlanWorkStopped());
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
  return file ? { mode: 'worker', heapMb: planHeapMb(env) } : { mode: 'main-thread', reason: 'no-worker-file' };
}

/** The one stderr line saying where plans run (hosted, a missing worker file must not pass unseen). */
export function planPoolLine(m: PlanPoolMode): string {
  return m.mode === 'worker'
    ? `[warapp] plans run in a worker thread (heap limit ${m.heapMb} MB)`
    : `[warapp] plans run on the main thread (${m.reason === 'off' ? 'WARAPP_PLAN_WORKER=off' : 'the worker file plan-worker.js was not found'}): other calls wait while a plan runs`;
}

/**
 * The process's plan pool, made on first use. Hosted, or with WARAPP_CALL_LOG=on, its mode is logged once to stderr.
 */
export function planPool(env: NodeJS.ProcessEnv = process.env, log: (line: string) => void = (l) => process.stderr.write(`${l}\n`)): PlanPool {
  if (shared) return shared;
  const file = planWorkerFile();
  sharedMode = planPoolModeFor(env, file);
  shared = sharedMode.mode === 'worker' && file ? workerPlanPool(file, { maxHeapMb: sharedMode.heapMb }) : inProcessPlanPool();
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
