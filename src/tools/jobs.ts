// #1048: warapp_job_status and warapp_cancel_job, and the shared answer of a tool started with `background: true`
// (warapp_turn_queue, warapp_plan_turn). The queue itself is src/background-jobs.ts. Neither tool reaches war.app or a
// player: they read and stop this server's own work, so neither is confirm-gated.
import { currentCallSignal, McpToolError, toolAnnotations } from '@chrischall/mcp-utils';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { BackgroundJobs, JOB_LIMIT_MS, JOBS_KEPT, TooManyJobs, type JobHandle, type JobView } from '../background-jobs.js';
import { isRecord } from '../scalars.js';
import { respond, untrustedDescription } from './common.js';
import { lookupMeta, mintMeta } from './hints.js';

/** The longest one warapp_job_status call waits: under the minute after which a client may give up on a silent call. */
export const MAX_JOB_WAIT_S = 45;

const queues = new WeakMap<object, BackgroundJobs>();

/** One job queue per browser bridge (one per process): a client that reconnects still finds the jobs it started. */
export function backgroundJobsFor(key: object): BackgroundJobs {
  let jobs = queues.get(key);
  if (!jobs) queues.set(key, (jobs = new BackgroundJobs()));
  return jobs;
}

/** What `background: true` says in a tool's arguments. */
export const backgroundArg = (what: string) =>
  z
    .boolean()
    .optional()
    .describe(`true: run ${what} as a background job and answer at once with its job id; read it with warapp_job_status. Use it when the call could outlast your client's limit.`);

const iso = (ms: number) => new Date(ms).toISOString();

/** A job's facts, its results left out. */
function jobView(j: JobView): Record<string, unknown> {
  const from = j.startedAt;
  return {
    id: j.id,
    kind: j.kind,
    state: j.state,
    ...(j.position !== undefined ? { position: j.position } : {}),
    ...(j.stopping ? { stopping: true } : {}),
    ...(j.progress ? { progress: j.progress } : {}),
    queuedAt: iso(j.queuedAt),
    ...(from !== undefined ? { secondsRunning: Math.round(((j.endedAt ?? Date.now()) - from) / 1000) } : {}),
    ...(j.endedAt !== undefined ? { endedAt: iso(j.endedAt) } : {}),
    ...(j.error !== undefined ? { error: j.error } : {}),
  };
}

const KEEP_ALIVE = 'A hosted server stops after about 10 minutes without a call, which loses its jobs: ask at least that often.';

/** A job keeps its error as one text, so a tool error's hint goes into it. */
const withHint = (e: unknown): never => {
  if (e instanceof McpToolError && e.hint) throw new Error(`${e.message} ${e.hint}`);
  throw e;
};

/** Start `run` in the background and answer with the job. */
export function startJob(jobs: BackgroundJobs, kind: string, args: unknown, run: (h: JobHandle) => Promise<unknown>): CallToolResult {
  let started: ReturnType<BackgroundJobs['start']>;
  try {
    started = jobs.start(kind, JSON.stringify(args), (h) => run(h).catch(withHint));
  } catch (e) {
    if (!(e instanceof TooManyJobs)) throw e;
    throw new McpToolError(`${e.message} Nothing was started.`, { hint: 'List them with warapp_job_status; drop one with warapp_cancel_job.' });
  }
  return respond(undefined, ['compact'], () => ({
    job: jobView(started.job),
    ...(started.existing ? { alreadyStarted: true } : {}),
    next: `warapp_job_status with job_id "${started.job.id}" (wait_seconds up to ${MAX_JOB_WAIT_S}) gives its progress and result; warapp_cancel_job stops it. ${KEEP_ALIVE}`,
  }));
}

/** A tool's own answer as a job's result: its JSON, or a throw with its text when it is an error. */
export function resultOf(r: CallToolResult): unknown {
  const text = r.content.find((c) => c.type === 'text')?.text ?? '';
  if (r.isError) throw new Error(text || 'the tool gave no answer');
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const jobIdArg = z.string().min(1).max(40);

function found(jobs: BackgroundJobs, id: string): JobView {
  const job = jobs.get(id);
  if (job) return job;
  throw new McpToolError(`There is no job "${id}" here.`, {
    hint: `Jobs are kept in memory: a server restart loses them, and only the last ${JOBS_KEPT} finished ones stay. List them with warapp_job_status, or start the work again.`,
  });
}

export function registerJobTools(server: McpServer, jobs: BackgroundJobs): void {
  server.registerTool(
    'warapp_job_status',
    {
      title: 'Check war.app background jobs',
      description: untrustedDescription(
        'The background jobs of this war.app (Warzone) server, started with `background: true` on warapp_turn_queue or ' +
          'warapp_plan_turn. With no job_id: every job, oldest first (state queued, running, done, failed or cancelled; ' +
          'place in the queue; progress, done of total and the game being worked on; seconds running), without results. ' +
          'With job_id: that job, with `briefs` (the games a turn queue has finished so far) while it runs, then `result`: ' +
          'exactly what the tool would have answered (a cancelled turn queue keeps the briefs it finished). `wait_seconds` ' +
          'holds the answer until the job ends or that long has passed; with `skip_briefs` (how many briefs you have read) it ' +
          'also answers as soon as there is one more, so you can start on that game. One job runs at ' +
          `a time, at most ${JOB_LIMIT_MS / 60_000} minutes. ${KEEP_ALIVE} It makes no war.app request.`,
      ),
      _meta: lookupMeta(['job status', 'is my plan ready', 'background jobs', 'turn queue progress']),
      annotations: toolAnnotations({ title: 'Check war.app background jobs', readOnly: true, idempotent: true, openWorld: false }),
      inputSchema: z.object({
        job_id: jobIdArg.optional().describe('One job, with its results. Left out: every job, without results.'),
        wait_seconds: z.number().int().min(0).max(MAX_JOB_WAIT_S).optional().describe('With job_id: wait up to this long for it to end, or with skip_briefs for the next brief (default 0).'),
        skip_briefs: z.number().int().min(0).optional().describe("With job_id: leave out a turn queue's first n briefs, the ones you have already read."),
      }),
    },
    async ({ job_id, wait_seconds, skip_briefs }) => {
      if (job_id === undefined) return respond(undefined, ['compact'], () => ({ jobs: jobs.list().map(jobView) }));
      found(jobs, job_id);
      if (wait_seconds) await jobs.settled(job_id, wait_seconds * 1000, currentCallSignal(), skip_briefs);
      const job = found(jobs, job_id);
      const skip = skip_briefs ?? 0;
      const { result } = job;
      const shown = skip && isRecord(result) && Array.isArray(result.games) ? { ...result, games: result.games.slice(skip) } : result;
      const parts = result === undefined && (job.kind === 'turn-queue' || job.parts.length > 0);
      return respond(undefined, ['compact'], () => ({
        job: jobView(job),
        ...(parts ? { briefs: job.parts.slice(skip) } : {}),
        ...(shown !== undefined ? { result: shown } : {}),
      }));
    },
  );

  server.registerTool(
    'warapp_cancel_job',
    {
      title: 'Cancel a war.app background job',
      description: untrustedDescription(
        'Stop one background job of this war.app (Warzone) server (job_id from warapp_job_status). A queued job is dropped; ' +
          'a running one stops at its next step and starts no further war.app request, keeping the briefs it finished. ' +
          '`cancel` says which: dropped, stopping, or already-over. It only stops this server\'s own planning: nothing is ' +
          'sent to war.app and no orders change.',
      ),
      _meta: mintMeta('change', ['cancel job', 'stop planning', 'stop the turn queue']),
      annotations: toolAnnotations({ title: 'Cancel a war.app background job', readOnly: false, destructive: false, idempotent: true, openWorld: false }),
      inputSchema: z.object({ job_id: jobIdArg.describe('The job to stop.') }),
    },
    async ({ job_id }) => {
      found(jobs, job_id);
      const cancel = jobs.cancel(job_id);
      const job = jobs.get(job_id);
      return respond(undefined, ['compact'], () => ({ cancel, ...(job ? { job: jobView(job) } : {}) }));
    },
  );
}
