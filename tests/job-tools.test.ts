// #1048: warapp_turn_queue / warapp_plan_turn with `background: true`, warapp_job_status and warapp_cancel_job, through
// the served tools. Synthetic boards only; no war.app traffic beyond the stubs.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpToolError } from '@chrischall/mcp-utils';
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame, Writer } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { BackgroundJobs } from '../src/background-jobs.js';
import { startJob } from '../src/tools/jobs.js';
import { resetPlanPool } from '../src/plan-pool.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';
import { writeGameDetailsAndChat } from './protocol/chat-bundle.js';
import { writeMyGamesReturn, type SyntheticGame } from './protocol/my-games-bundle.js';

let h: Harness | undefined;
let release: (() => void) | undefined;
afterEach(async () => {
  release?.();
  release = undefined;
  resetPlanPool();
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const SOON = 12345679;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const HOUR = 3_600_000;

function feedGame(id: number): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  return { ...f, id: String(id), state: 'Playing', numberOfTurns: '2', players };
}
const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
];
const seat = { id: ANN.inGame, name: 'Ann', state: 2, committed: false };
const bob = { id: BOB.inGame, name: 'Bob', state: 2, committed: true };
const LIST: SyntheticGame[] = [
  { id: GAME, name: 'Long clock', lastTurn: 6, state: 3, players: [seat, bob], bootTimeMs: 72 * HOUR },
  { id: SOON, name: 'Short clock', lastTurn: 9, state: 3, players: [seat, bob], bootTimeMs: 2 * HOUR },
];

/** A server whose GameFeed reads of `holdGame` wait until `release()`; `heldRead` settles when the first one arrives. */
async function serve(holdGame?: number): Promise<{ feeds: () => number; heldRead: Promise<void> }> {
  let asked = 0;
  let arrived!: () => void;
  const heldRead = new Promise<void>((r) => {
    arrived = r;
  });
  const held = new Promise<void>((r) => {
    release = r;
  });
  h = await liveHarness({
    feed: [feedGame(GAME), feedGame(SOON)],
    feedById: true,
    pages: { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` },
    dataDir: mkdtempSync(join(tmpdir(), 'warapp-jobs-')),
    beforeFeed: async (url) => {
      asked++;
      if (holdGame !== undefined && url.includes(`GameID=${holdGame}`)) {
        arrived();
        await held;
      }
    },
    warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
      if (req.method === Method.GetMyGames) return { body: (w: Writer) => writeMyGamesReturn(w, LIST) };
      if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, BOARD, [ANN.inGame]) };
      if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, null, [{ id: ANN.inGame }, { id: BOB.inGame }]) };
      throw new Error(`unexpected method ${req.method}`);
    },
  });
  return { feeds: () => asked, heldRead };
}

interface Started { job: { id: string; kind: string; state: string; position?: number }; alreadyStarted?: boolean; next: string }
interface Status {
  job: { id: string; state: string; progress?: { done: number; total: number; game?: number }; error?: string };
  briefs?: Array<{ id: number; status: string }>;
  result?: { games?: Array<{ id: number; status: string }>; more?: number[]; cancelled?: boolean; orders?: unknown };
}
const start = async (tool: string, args: Record<string, unknown> = {}) => payload<Started>(await h!.call(tool, { ...args, background: true }));
const status = async (id: string, args: Record<string, unknown> = {}) => payload<Status>(await h!.call('warapp_job_status', { job_id: id, ...args }));
const until = async (id: string, ok: (s: Status) => boolean) => {
  for (let i = 0; i < 400; i++) {
    const s = await status(id);
    if (ok(s)) return s;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`the job did not get there: ${JSON.stringify(await status(id)).slice(0, 3000)}`);
};

describe('#1048: background jobs', () => {
  it('a background turn queue answers at once, shows its finished briefs while it runs, then the whole answer', async () => {
    await serve(GAME);
    const s = await start('warapp_turn_queue');
    expect(s.job).toMatchObject({ kind: 'turn-queue', state: 'running' });
    expect(s.next).toContain('warapp_job_status');
    // SOON is briefed first; GAME's read is held.
    const mid = await until(s.job.id, (x) => x.briefs?.length === 1);
    expect(mid.briefs![0]).toMatchObject({ id: SOON, status: 'planned' });
    expect(mid.briefs![0]).toHaveProperty('seconds', expect.any(Number));
    expect(mid.job.progress).toEqual({ done: 1, total: 2, game: GAME });
    expect(mid.result).toBeUndefined();
    expect((await status(s.job.id, { skip_briefs: 1 })).briefs).toEqual([]);
    // A wait with skip_briefs answers at a brief not read yet, though the job still runs.
    expect((await status(s.job.id, { wait_seconds: 30, skip_briefs: 0 })).job.state).toBe('running');
    const next = status(s.job.id, { wait_seconds: 30, skip_briefs: 1 });
    release!();
    const read = await next;
    expect((read.briefs ?? read.result!.games!).map((g) => g.id)).toEqual([GAME]);
    const done = await status(s.job.id, { wait_seconds: 30 });
    expect(done.job).toMatchObject({ state: 'done', endedAt: expect.any(String) });
    expect(done.result!.games!.map((g) => [g.id, g.status])).toEqual([[SOON, 'planned'], [GAME, 'planned']]);
    expect(done.briefs).toBeUndefined();
    expect((await status(s.job.id, { skip_briefs: 1 })).result!.games!.map((g) => g.id)).toEqual([GAME]);
  });

  it('a wait that ends at a new brief counts it in the progress', async () => {
    await serve(SOON);
    const s = await start('warapp_turn_queue');
    await until(s.job.id, (x) => x.job.progress?.game === SOON);
    const next = status(s.job.id, { wait_seconds: 30, skip_briefs: 0 });
    release!();
    const read = await next;
    expect(read.briefs!.map((g) => g.id)).toEqual([SOON]);
    expect(read.job.progress).toMatchObject({ done: 1, total: 2 });
  });

  it('the same call again is the same job; a plan queues behind it and runs after', async () => {
    await serve(SOON);
    const s = await start('warapp_turn_queue');
    expect(await start('warapp_turn_queue')).toMatchObject({ alreadyStarted: true, job: { id: s.job.id } });
    const p = await start('warapp_plan_turn', { game_id: GAME });
    expect(p.job).toMatchObject({ kind: 'plan-turn', state: 'queued', position: 1 });
    const all = payload<{ jobs: Array<{ id: string; state: string; result?: unknown }> }>(await h!.call('warapp_job_status', {}));
    expect(all.jobs.map((j) => [j.id, j.state])).toEqual([[s.job.id, 'running'], [p.job.id, 'queued']]);
    release!();
    const done = await until(p.job.id, (x) => x.job.state === 'done');
    expect(Array.isArray(done.result!.orders)).toBe(true);
  });

  it('a cancel drops a queued job and stops a running one, which starts no further read', async () => {
    const { feeds, heldRead } = await serve(SOON);
    const s = await start('warapp_turn_queue');
    const p = await start('warapp_plan_turn', { game_id: GAME });
    await until(s.job.id, (x) => x.job.progress?.game === SOON);
    // The job names the game before its read reaches the server: count from the read already in flight.
    await heldRead;
    expect(payload(await h!.call('warapp_cancel_job', { job_id: p.job.id }))).toMatchObject({ cancel: 'dropped', job: { state: 'cancelled' } });
    expect(payload(await h!.call('warapp_cancel_job', { job_id: s.job.id }))).toMatchObject({ cancel: 'stopping' });
    const before = feeds();
    release!();
    const done = await until(s.job.id, (x) => x.job.state === 'cancelled');
    expect(done.result).toMatchObject({ cancelled: true, games: [], count: 0, more: [SOON, GAME] });
    expect(feeds()).toBe(before);
  });

  it('a cancel while the last game is planned keeps the finished briefs and lists that game in more', async () => {
    await serve(GAME);
    const s = await start('warapp_turn_queue');
    await until(s.job.id, (x) => x.briefs?.length === 1 && x.job.progress?.game === GAME);
    await h!.call('warapp_cancel_job', { job_id: s.job.id });
    release!();
    const done = await until(s.job.id, (x) => x.job.state === 'cancelled');
    expect(done.result!.games!.map((g) => [g.id, g.status])).toEqual([[SOON, 'planned']]);
    expect(done.result).toMatchObject({ cancelled: true, more: [GAME] });
    expect(done.job.progress).toMatchObject({ done: 1, total: 2 });
  });

  it('a plan that refuses is a failed job with its reason', async () => {
    await serve();
    const p = await start('warapp_plan_turn', { game_id: GAME, player: 'Nobody' });
    const done = await until(p.job.id, (x) => x.job.state === 'failed');
    expect(done.job.error).toMatch(/Nobody/);
  });

  it("a failed job's reason keeps the tool's hint", async () => {
    const jobs = new BackgroundJobs();
    startJob(jobs, 'plan-turn', {}, async () => {
      throw new McpToolError('war.app did not answer.', { hint: 'Reload the war.app tab.' });
    });
    await jobs.settled(jobs.list()[0]!.id, 1000);
    expect(jobs.list()[0]!.error).toBe('war.app did not answer. Reload the war.app tab.');
  });

  it('an unknown job id says jobs are lost at a restart', async () => {
    await serve();
    for (const tool of ['warapp_job_status', 'warapp_cancel_job']) {
      const r = await h!.call(tool, { job_id: 'nope' });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toMatch(/restart/);
    }
  });
});
