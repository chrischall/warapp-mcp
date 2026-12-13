// #1048: the background job queue (src/background-jobs.ts): one job at a time, the rest waiting in order; a job runs
// outside the call that started it, and a cancel reaches the work through the job's own signal. Pure, no war.app.
import { currentCallSignal, withCallSignal } from '@chrischall/mcp-utils';
import { describe, expect, it } from 'vitest';
import { BackgroundJobs, type JobHandle } from '../src/background-jobs.js';

const tick = () => new Promise<void>((r) => setTimeout(r, 5));
/** Work held until `finish`; it ends early once its signal aborts. */
function held() {
  let finish!: (v: unknown) => void;
  const seen: { handle?: JobHandle; signal?: AbortSignal | undefined; started: boolean } = { started: false };
  const run = (handle: JobHandle) => {
    seen.started = true;
    seen.handle = handle;
    seen.signal = currentCallSignal();
    return new Promise<unknown>((resolve) => {
      finish = resolve;
      handle.signal.addEventListener('abort', () => resolve({ stopped: true }));
    });
  };
  return { run, seen, finish: (v: unknown) => finish(v) };
}

describe('BackgroundJobs (#1048)', () => {
  it('runs one job at a time, the rest queued in order with their position', async () => {
    const jobs = new BackgroundJobs();
    const [a, b, c] = [held(), held(), held()];
    const first = jobs.start('turn-queue', 'a', a.run).job;
    const second = jobs.start('plan-turn', 'b', b.run).job;
    const third = jobs.start('plan-turn', 'c', c.run).job;
    expect(first.id).not.toBe(second.id);
    await tick();
    expect(jobs.list().map((j) => [j.id, j.state, j.position])).toEqual([
      [first.id, 'running', undefined],
      [second.id, 'queued', 1],
      [third.id, 'queued', 2],
    ]);
    expect(b.seen.started).toBe(false);
    a.finish('one');
    await tick();
    expect(jobs.get(first.id)).toMatchObject({ state: 'done', result: 'one' });
    expect(jobs.get(second.id)).toMatchObject({ state: 'running' });
    expect(jobs.get(third.id)).toMatchObject({ state: 'queued', position: 1 });
  });

  it("runs outside the starting call: that call's cancel does not stop it, the job's does", async () => {
    const jobs = new BackgroundJobs();
    const a = held();
    const call = new AbortController();
    const { job } = withCallSignal(call.signal, () => jobs.start('turn-queue', 'a', a.run));
    await tick();
    call.abort();
    await tick();
    expect(a.seen.signal?.aborted).toBe(false);
    expect(jobs.get(job.id)?.state).toBe('running');
    expect(jobs.cancel(job.id)).toBe('stopping');
    expect(a.seen.signal?.aborted).toBe(true);
    await tick();
    expect(jobs.get(job.id)).toMatchObject({ state: 'cancelled', result: { stopped: true } });
    expect(jobs.cancel(job.id)).toBe('already-over');
    expect(jobs.cancel('nope')).toBe('unknown');
  });

  it('drops a queued job, which never runs', async () => {
    const jobs = new BackgroundJobs();
    const [a, b] = [held(), held()];
    jobs.start('turn-queue', 'a', a.run);
    const { job } = jobs.start('plan-turn', 'b', b.run);
    expect(jobs.cancel(job.id)).toBe('dropped');
    a.finish(1);
    await tick();
    expect(b.seen.started).toBe(false);
    expect(jobs.get(job.id)?.state).toBe('cancelled');
  });

  it('a failed job says why and the next one runs', async () => {
    const jobs = new BackgroundJobs();
    const b = held();
    const { job } = jobs.start('turn-queue', 'a', () => Promise.reject(new Error('no list')));
    const next = jobs.start('plan-turn', 'b', b.run).job;
    await tick();
    expect(jobs.get(job.id)).toMatchObject({ state: 'failed', error: 'no list' });
    expect(jobs.get(next.id)?.state).toBe('running');
  });

  it('reports progress and the finished parts while it runs', async () => {
    const jobs = new BackgroundJobs();
    const a = held();
    const { job } = jobs.start('turn-queue', 'a', a.run);
    await tick();
    a.seen.handle!.progress({ done: 1, total: 3, game: 12345678 });
    a.seen.handle!.part({ id: 12345679 });
    expect(jobs.get(job.id)).toMatchObject({ progress: { done: 1, total: 3, game: 12345678 }, parts: [{ id: 12345679 }] });
  });

  it('the same request while one waits or runs is that job, not a second one', async () => {
    const jobs = new BackgroundJobs();
    const a = held();
    const one = jobs.start('turn-queue', 'same', a.run);
    expect(one.existing).toBe(false);
    expect(jobs.start('turn-queue', 'same', a.run)).toMatchObject({ existing: true, job: { id: one.job.id } });
    a.finish(1);
    await tick();
    expect(jobs.start('turn-queue', 'same', a.run).existing).toBe(false);
  });

  it('a wait can end at the next part, not only at the end', async () => {
    const jobs = new BackgroundJobs();
    let part = (_: unknown) => {};
    let finish = () => {};
    const { job } = jobs.start('k', 'a', (h) => {
      part = h.part;
      return new Promise<void>((r) => {
        finish = r;
      });
    });
    await new Promise((r) => setTimeout(r, 5));
    part('one');
    await jobs.settled(job.id, 60_000, undefined, 0);
    let woke = false;
    const wait = jobs.settled(job.id, 60_000, undefined, 1).then(() => {
      woke = true;
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(woke).toBe(false);
    part('two');
    await wait;
    expect(jobs.get(job.id)).toMatchObject({ state: 'running', parts: ['one', 'two'] });
    finish();
  });

  it('a job being cancelled is not handed to a caller asking for the same work', async () => {
    const jobs = new BackgroundJobs();
    const one = jobs.start('turn-queue', 'same', () => new Promise(() => {}));
    await tick();
    jobs.cancel(one.job.id);
    expect(jobs.start('turn-queue', 'same', held().run).existing).toBe(false);
  });

  it('stops a job at its time limit, and work that ignores the stop does not hold the queue', async () => {
    const jobs = new BackgroundJobs({ limitMs: 100, graceMs: 10 });
    const b = held();
    const { job } = jobs.start('turn-queue', 'a', () => new Promise(() => {}));
    const next = jobs.start('plan-turn', 'b', b.run).job;
    await new Promise((r) => setTimeout(r, 150));
    expect(jobs.get(job.id)).toMatchObject({ state: 'failed' });
    expect(jobs.get(job.id)?.error).toMatch(/time limit/);
    expect(b.seen.started).toBe(true);
    b.finish(1);
    await tick();
    expect(jobs.get(next.id)?.state).toBe('done');
  });

  it('keeps the newest finished jobs and refuses one too many waiting', async () => {
    const jobs = new BackgroundJobs({ keep: 2, maxQueued: 1 });
    const ids: string[] = [];
    for (const k of ['a', 'b', 'c']) {
      ids.push(jobs.start('plan-turn', k, async () => k).job.id);
      await tick();
    }
    expect(jobs.list().map((j) => j.id)).toEqual(ids.slice(1));
    jobs.start('plan-turn', 'd', held().run);
    jobs.start('plan-turn', 'e', held().run);
    expect(() => jobs.start('plan-turn', 'f', held().run)).toThrow(/waiting/);
  });
});
