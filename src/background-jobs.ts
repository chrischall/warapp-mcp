// #1048: background jobs, so a long turn queue or plan need not hold a tool call open (a client gives up on a silent
// call after a minute or so; mcp-host ends any call after 30 minutes). The call that starts one returns its id at once;
// warapp_job_status reads it and warapp_cancel_job stops it (src/tools/jobs.ts).
//
// One job runs at a time per connection, the rest wait in order: plans share the same threads and the same war.app
// session, so two at once finish no sooner. A job runs OUTSIDE the call that started it (mcp-utils `withCallSignal`),
// so that call's end or cancel does not stop it, and its own signal stands in for the call's: every checkpoint, bridge
// request and plan pool job that heeds a cancelled call heeds a cancelled job the same way.
//
// Memory only, on purpose: the plans' own logs are on disk already, and a half-done job is not worth resuming after a
// restart. A hosted child is stopped once no call has come for 10 minutes, which takes its jobs with it.
import { randomUUID } from 'node:crypto';
import { withCallSignal } from '@chrischall/mcp-utils';

/** Finished jobs kept to be read, the oldest dropped first. */
export const JOBS_KEPT = 10;
/** The most jobs that may wait behind the running one. */
export const JOBS_QUEUED_MAX = 10;
/** A job is stopped after this long. */
export const JOB_LIMIT_MS = 30 * 60 * 1000;
/** How long stopped work gets to settle before the next job starts without it. */
export const JOB_GRACE_MS = 30_000;

export type JobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface JobProgress {
  done: number;
  total: number;
  /** The game being worked on. */
  game?: number;
}

/** What a job's work is given: its stop signal, and where to report how far it is. */
export interface JobHandle {
  signal: AbortSignal;
  progress: (p: JobProgress) => void;
  /** A finished part of the result, readable while the rest runs. */
  part: (part: unknown) => void;
}

export interface JobView {
  id: string;
  kind: string;
  state: JobState;
  /** 1 = next to run; only while queued. */
  position?: number;
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
  /** A cancel was asked for and the work has not stopped yet. */
  stopping?: true;
  progress?: JobProgress;
  parts: readonly unknown[];
  result?: unknown;
  error?: string;
}

interface Job extends Omit<JobView, 'position' | 'parts'> {
  key: string;
  run: (h: JobHandle) => Promise<unknown>;
  abort: AbortController;
  parts: unknown[];
  /** Calls waiting for the job to end or for its next part ({@link BackgroundJobs.settled}). */
  waiters: Set<() => void>;
}

export type CancelOutcome = 'dropped' | 'stopping' | 'already-over' | 'unknown';

export class TooManyJobs extends Error {}

const isOver = (j: { state: JobState }) => j.state !== 'queued' && j.state !== 'running';

export class BackgroundJobs {
  /** Oldest first; the queued ones run in this order. */
  private jobs: Job[] = [];
  private readonly keep: number;
  private readonly maxQueued: number;
  private readonly limitMs: number;
  private readonly graceMs: number;

  constructor(opts: { keep?: number; maxQueued?: number; limitMs?: number; graceMs?: number } = {}) {
    this.keep = opts.keep ?? JOBS_KEPT;
    this.maxQueued = opts.maxQueued ?? JOBS_QUEUED_MAX;
    this.limitMs = opts.limitMs ?? JOB_LIMIT_MS;
    this.graceMs = opts.graceMs ?? JOB_GRACE_MS;
  }

  /**
   * Queue `run` (it starts at once when nothing else runs) and return without waiting for it. The same `kind` and `key`
   * still waiting or running is that job (`existing`), so a repeated call starts no second one. Throws
   * {@link TooManyJobs} when too many wait.
   */
  start(kind: string, key: string, run: Job['run']): { job: JobView; existing: boolean } {
    const same = this.jobs.find((j) => !isOver(j) && !j.abort.signal.aborted && j.kind === kind && j.key === key);
    if (same) return { job: this.view(same), existing: true };
    if (this.jobs.some((j) => j.state === 'running') && this.jobs.filter((j) => j.state === 'queued').length >= this.maxQueued)
      throw new TooManyJobs(`${this.maxQueued} jobs are already waiting.`);
    const job: Job = { id: randomUUID().slice(0, 8), kind, key, run, state: 'queued', queuedAt: Date.now(), abort: new AbortController(), parts: [], waiters: new Set() };
    this.jobs.push(job);
    this.next();
    return { job: this.view(job), existing: false };
  }

  get(id: string): JobView | undefined {
    const job = this.jobs.find((j) => j.id === id);
    return job && this.view(job);
  }

  list(): JobView[] {
    return this.jobs.map((j) => this.view(j));
  }

  /** Drop a queued job, or tell a running one to stop (it ends at its next checkpoint or war.app request). */
  cancel(id: string): CancelOutcome {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return 'unknown';
    if (isOver(job)) return 'already-over';
    if (job.state === 'queued') {
      this.end(job, 'cancelled');
      return 'dropped';
    }
    job.stopping = true;
    job.abort.abort();
    return 'stopping';
  }

  /**
   * Resolves once the job is over, after `ms`, or when `signal` aborts; with `partsRead`, also as soon as it has more
   * parts than that.
   */
  async settled(id: string, ms: number, signal?: AbortSignal, partsRead = Number.POSITIVE_INFINITY): Promise<void> {
    const job = this.jobs.find((j) => j.id === id);
    if (!job || isOver(job) || signal?.aborted || job.parts.length > partsRead) return;
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        job.waiters.delete(check);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      const check = () => {
        if (isOver(job) || job.parts.length > partsRead) finish();
      };
      const timer = setTimeout(finish, ms);
      job.waiters.add(check);
      signal?.addEventListener('abort', finish);
    });
  }

  private view({ key: _key, run: _run, abort: _abort, waiters: _waiters, parts, ...job }: Job): JobView {
    const position = job.state === 'queued' ? this.jobs.filter((j) => j.state === 'queued').findIndex((j) => j.id === job.id) + 1 : undefined;
    return { ...job, parts: [...parts], ...(position !== undefined ? { position } : {}) };
  }

  private next(): void {
    if (this.jobs.some((j) => j.state === 'running')) return;
    const job = this.jobs.find((j) => j.state === 'queued');
    if (!job) return;
    job.state = 'running';
    job.startedAt = Date.now();
    void this.work(job);
  }

  private async work(job: Job): Promise<void> {
    const { signal } = job.abort;
    let timedOut = false;
    const limit = setTimeout(() => {
      timedOut = true;
      job.abort.abort();
    }, this.limitMs);
    limit.unref();
    // Work that ignores the stop must not hold the queue for ever.
    let grace: NodeJS.Timeout | undefined;
    const abandoned = new Promise<undefined>((resolve) => {
      signal.addEventListener('abort', () => {
        grace = setTimeout(() => resolve(undefined), this.graceMs);
        grace.unref();
      });
    });
    const live = () => job.state === 'running';
    const handle: JobHandle = {
      signal,
      progress: (p) => {
        if (live()) job.progress = p;
      },
      part: (p) => {
        if (!live()) return;
        job.parts.push(p);
        for (const check of [...job.waiters]) check();
      },
    };
    try {
      const result = await Promise.race([withCallSignal(signal, async () => job.run(handle)), abandoned]);
      if (result !== undefined) job.result = result;
      if (timedOut) this.fail(job, this.limitText());
      else this.end(job, signal.aborted ? 'cancelled' : 'done');
    } catch (e) {
      if (timedOut) this.fail(job, this.limitText());
      else if (signal.aborted) this.end(job, 'cancelled');
      else this.fail(job, e instanceof Error ? e.message : String(e));
    } finally {
      clearTimeout(limit);
      clearTimeout(grace);
    }
  }

  private limitText(): string {
    return `Stopped at the time limit of ${Math.round(this.limitMs / 60_000)} minutes.`;
  }

  private fail(job: Job, error: string): void {
    job.error = error;
    this.end(job, 'failed');
  }

  private end(job: Job, state: JobState): void {
    job.state = state;
    job.endedAt = Date.now();
    delete job.stopping;
    for (const check of [...job.waiters]) check();
    const over = this.jobs.filter(isOver).sort((a, b) => a.endedAt! - b.endedAt!);
    const drop = new Set(over.slice(0, Math.max(0, over.length - this.keep)));
    if (drop.size) this.jobs = this.jobs.filter((j) => !drop.has(j));
    this.next();
  }
}
