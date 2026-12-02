// warapp_calibration's `harness: true` as a background job. The harness replays every finished game and can run
// for most of an hour on a hosted data dir; a tool call cannot wait that long: Claude Code ends a call silent for
// CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT, mcp-host ends any call after 30 minutes, and claude.ai sends no progress token,
// so per-game progress cannot keep the call alive (mcp-utils docs/CLIENT-BEHAVIOUR.md). So the first call starts
// the run and returns; later calls read its progress, then its result, which is kept at
// `<dataDir>/calibration/harness.json` (aggregates only, name-free) so a restart still has it.
//
// The run goes in a worker thread (src/tools/calibration-worker.ts): each game is synchronous planner work, and on
// the main thread a long game would hold every other tool call of the server (the play session's) until it ended.
// Without the worker's file (a test run from src/) it runs on the main thread, yielding between games.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { writeJsonAtomic } from '../map-store.js';
import { calibrationHarness, type HarnessResult } from './calibration-harness.js';

/** A run of the harness over `dir`: `done` settles with its result; `stop` ends it early. */
export type HarnessRunner = (dir: string, onProgress: (done: number, total: number, slow?: number) => void) => { done: Promise<HarnessResult>; stop: () => void };

/** A run is stopped after this long (a stuck worker must not hold the job forever). */
export const HARNESS_LIMIT_MS = 3 * 60 * 60 * 1000;

export const harnessFolder = (dir: string) => join(dir, 'calibration');
export const harnessResultPath = (dir: string) => join(harnessFolder(dir), 'harness.json');

interface Saved {
  finishedAt: string;
  result: HarnessResult;
}

type Job =
  | { state: 'running'; startedAt: number; done: number; total: number | null; slow: number; stop: () => void }
  | { state: 'failed'; error: string };

export type HarnessJobView =
  | { status: 'started'; startedAt: string; previous?: Saved }
  | { status: 'running'; done: number; total: number | null; slow?: number; startedAt: string; minutesRunning: number; previous?: Saved }
  | { status: 'done'; finishedAt: string; result: HarnessResult }
  | { status: 'failed'; error: string }
  | { status: 'none' };

const jobs = new Map<string, Job>();

/** Forget every job in memory (a restart, in tests). */
export function resetHarnessJobs(): void {
  for (const j of jobs.values()) if (j.state === 'running') j.stop();
  jobs.clear();
}

async function readSaved(dir: string): Promise<Saved | undefined> {
  try {
    const v = JSON.parse(await readFile(harnessResultPath(dir), 'utf8')) as Partial<Saved>;
    return typeof v.finishedAt === 'string' && typeof v.result === 'object' && v.result !== null ? (v as Saved) : undefined;
  } catch {
    return undefined;
  }
}

const iso = (ms: number) => new Date(ms).toISOString();
const minutes = (ms: number) => Math.round(ms / 60_000);

/**
 * The harness job over `dir`: starts a run when none is running and none is saved (or `rerun`), else reports
 * the running one or the saved result. Never waits on the run. `peek` reads the state only: it starts nothing and
 * leaves a failure to be reported (`none` when there is no run and no saved result).
 */
export async function harnessJob(
  dir: string,
  opts: { rerun?: boolean; run?: HarnessRunner; now?: () => number; limitMs?: number; peek?: boolean } = {},
): Promise<HarnessJobView> {
  const now = opts.now ?? Date.now;
  const limit = opts.limitMs ?? HARNESS_LIMIT_MS;
  const job = jobs.get(dir);
  if (job?.state === 'running') {
    const ran = now() - job.startedAt;
    if (ran > limit) {
      job.stop();
      const error = `The harness was stopped after ${minutes(limit)} minute${minutes(limit) === 1 ? '' : 's'} (${job.done} of ${job.total ?? '?'} games done).`;
      jobs.set(dir, { state: 'failed', error });
      return harnessJob(dir, opts);
    }
    const previous = await readSaved(dir);
    return { status: 'running', done: job.done, total: job.total, ...(job.slow ? { slow: job.slow } : {}), startedAt: iso(job.startedAt), minutesRunning: minutes(ran), ...(previous ? { previous } : {}) };
  }
  if (job?.state === 'failed') {
    // Reported once: the next call starts again.
    if (!opts.peek) jobs.delete(dir);
    return { status: 'failed', error: job.error };
  }
  const saved = await readSaved(dir);
  if (saved && !opts.rerun) return { status: 'done', finishedAt: saved.finishedAt, result: saved.result };
  if (opts.peek) return { status: 'none' };
  const startedAt = now();
  const running: Extract<Job, { state: 'running' }> = { state: 'running', startedAt, done: 0, total: null, slow: 0, stop: () => undefined };
  const handle = (opts.run ?? defaultRunner())(dir, (done, total, slow) => {
    running.done = done;
    running.total = total;
    running.slow = slow ?? 0;
  });
  running.stop = handle.stop;
  jobs.set(dir, running);
  handle.done.then(
    async (result) => {
      if (jobs.get(dir) !== running) return;
      try {
        await writeJsonAtomic(harnessResultPath(dir), harnessFolder(dir), { finishedAt: iso(now()), result } satisfies Saved);
        jobs.delete(dir);
      } catch (e) {
        jobs.set(dir, { state: 'failed', error: `The harness finished but its result could not be saved: ${messageOf(e)}` });
      }
    },
    (e: unknown) => {
      if (jobs.get(dir) === running) jobs.set(dir, { state: 'failed', error: messageOf(e) });
    },
  );
  return { status: 'started', startedAt: iso(startedAt), ...(saved ? { previous: saved } : {}) };
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** The worker's file beside this module, as tsc emits it (dist/tools/) or as the bundle sits (dist/). */
export function workerFile(base: string = import.meta.url): string | undefined {
  for (const rel of ['./calibration-worker.js', './tools/calibration-worker.js']) {
    const p = fileURLToPath(new URL(rel, base));
    if (existsSync(p)) return p;
  }
  return undefined;
}

/**
 * The worker's old-generation heap limit (MB). Without one the worker's heap may grow to the process's own V8 limit,
 * and V8 grows it lazily: on 13 games the harness's live heap stayed under 110 MB while the process reached 790 MB
 * RSS, and hosted (several times the games) the server was killed with it. Bounded, V8 collects sooner, and running
 * out stops the worker alone (`ERR_WORKER_OUT_OF_MEMORY`), a failed run. `WARAPP_HARNESS_MAX_HEAP_MB` sets it.
 */
export const HARNESS_MAX_HEAP_MB = 256;

/** The least `WARAPP_HARNESS_MAX_HEAP_MB` taken: below it the modules alone would not load. */
const MIN_HEAP_MB = 32;

/** The worker's heap limit: `WARAPP_HARNESS_MAX_HEAP_MB` when a whole number of at least 32, else {@link HARNESS_MAX_HEAP_MB}. */
export function harnessHeapMb(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.WARAPP_HARNESS_MAX_HEAP_MB?.trim() ?? '';
  const mb = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  return mb >= MIN_HEAP_MB ? mb : HARNESS_MAX_HEAP_MB;
}

function defaultRunner(): HarnessRunner {
  const file = workerFile();
  return file ? workerRunner(file, { maxHeapMb: harnessHeapMb() }) : inProcessRunner;
}

/** The harness in a worker thread with a bounded heap: it posts `progress`, then `done` or `error`. */
export function workerRunner(file: string, opts: { maxHeapMb?: number } = {}): HarnessRunner {
  const maxHeapMb = opts.maxHeapMb ?? HARNESS_MAX_HEAP_MB;
  return (dir, onProgress) => {
    const worker = new Worker(file, { workerData: { dir }, resourceLimits: { maxOldGenerationSizeMb: maxHeapMb } });
    let last: { done: number; total: number } | undefined;
    const done = new Promise<HarnessResult>((resolve, reject) => {
      worker.on('message', (m: { type: string; done?: number; total?: number; slow?: number; result?: HarnessResult; message?: string }) => {
        if (m.type === 'progress') {
          last = { done: m.done!, total: m.total! };
          onProgress(m.done!, m.total!, m.slow);
        } else if (m.type === 'done') resolve(m.result!);
        else if (m.type === 'error') reject(new Error(m.message));
      });
      worker.on('error', (e: Error & { code?: string }) => {
        if (e.code !== 'ERR_WORKER_OUT_OF_MEMORY') return reject(e);
        const games = last ? `${last.done} of ${last.total} games done` : 'no game done';
        reject(new Error(`The harness ran out of memory (its limit is ${maxHeapMb} MB; ${games}). Set WARAPP_HARNESS_MAX_HEAP_MB higher to give it more.`));
      });
      worker.on('exit', (code) => reject(new Error(`The harness worker exited (code ${code}) before it finished.`)));
    });
    return { done, stop: () => void worker.terminate() };
  };
}

/** The harness on this thread (no worker file): it yields between games and stops between them. */
export const inProcessRunner: HarnessRunner = (dir, onProgress) => {
  const stop = new AbortController();
  return { done: calibrationHarness(dir, { progress: onProgress, signal: stop.signal }), stop: () => stop.abort(new Error('The harness was stopped.')) };
};
