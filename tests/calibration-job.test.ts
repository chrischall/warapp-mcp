// warapp_calibration's `harness: true` as a background job: the first call starts the run and returns at once,
// later calls read its progress, then its result (kept on disk, so a restart still has it). A call never waits on
// the run, so neither Claude Code's idle timeout nor mcp-host's 30-minute cap can cut it (claude.ai sends no
// progress token, so progress alone cannot keep a call alive). Synthetic only.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { harnessJob, harnessResultPath, resetHarnessJobs, workerFile, workerRunner, type HarnessRunner } from '../src/tools/calibration-job.js';
import type { HarnessResult } from '../src/tools/calibration-harness.js';

const RESULT = { counts: { histories: { captured: 2 }, skipped: {}, scored: 2, recordOnly: 0, benchmarked: 2, samples: 9 }, calibration: {}, benchmark: {}, byEra: {} } as unknown as HarnessResult;

/** A runner the test finishes by hand, reporting progress as told. */
function manual() {
  let finish!: (r: HarnessResult) => void;
  let fail!: (e: Error) => void;
  let report!: (done: number, total: number) => void;
  const started = vi.fn();
  const run: HarnessRunner = (dir, onProgress) => {
    started(dir);
    report = onProgress;
    return { done: new Promise<HarnessResult>((res, rej) => ((finish = res), (fail = rej))), stop: vi.fn() };
  };
  return { run, started, finish: (r = RESULT) => finish(r), fail: (e: Error) => fail(e), report: (d: number, t: number) => report(d, t) };
}

/** Until the job has saved or failed (the save is asynchronous after the run settles). */
const settle = (dir: string, run: HarnessRunner) =>
  vi.waitFor(async () => {
    const v = await harnessJob(dir, { run, now: () => 0, limitMs: Number.POSITIVE_INFINITY, peek: true });
    expect(v.status).not.toBe('running');
  });

describe('the calibration harness job', () => {
  it('starts on the first call, reports progress while it runs, then returns the result (and keeps it on disk)', async () => {
    resetHarnessJobs();
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-job-'));
    const m = manual();
    const now = vi.fn(() => Date.parse('2026-11-30T02:00:00Z'));
    expect(await harnessJob(dir, { run: m.run, now })).toMatchObject({ status: 'started' });
    expect(m.started).toHaveBeenCalledTimes(1);
    m.report(3, 40);
    now.mockReturnValue(Date.parse('2026-11-30T02:05:00Z'));
    expect(await harnessJob(dir, { run: m.run, now })).toEqual({ status: 'running', done: 3, total: 40, startedAt: '2026-11-30T02:00:00.000Z', minutesRunning: 5 });
    // Another call while it runs never starts a second run.
    expect(m.started).toHaveBeenCalledTimes(1);
    now.mockReturnValue(Date.parse('2026-11-30T02:40:00Z'));
    m.finish();
    await settle(dir, m.run);
    const done = await harnessJob(dir, { run: m.run, now });
    expect(done).toMatchObject({ status: 'done', finishedAt: '2026-11-30T02:40:00.000Z', result: RESULT });
    expect(JSON.parse(readFileSync(harnessResultPath(dir), 'utf8'))).toMatchObject({ result: RESULT });
    // After a restart the saved result is still there, and no run starts.
    resetHarnessJobs();
    expect(await harnessJob(dir, { run: m.run, now })).toMatchObject({ status: 'done', result: RESULT });
    expect(m.started).toHaveBeenCalledTimes(1);
  });

  it('rerun: true starts a fresh run over a saved result', async () => {
    resetHarnessJobs();
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-job-'));
    const m = manual();
    await harnessJob(dir, { run: m.run });
    m.finish();
    await settle(dir, m.run);
    expect(await harnessJob(dir, { run: m.run })).toMatchObject({ status: 'done' });
    expect(await harnessJob(dir, { run: m.run, rerun: true })).toMatchObject({ status: 'started' });
    expect(m.started).toHaveBeenCalledTimes(2);
    // While that run goes, the call says so and still offers the last result.
    expect(await harnessJob(dir, { run: m.run })).toMatchObject({ status: 'running', previous: { result: RESULT } });
  });

  it('a failed run is reported once (its message only), and the next call starts again', async () => {
    resetHarnessJobs();
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-job-'));
    const m = manual();
    await harnessJob(dir, { run: m.run });
    m.fail(new Error('out of memory'));
    await settle(dir, m.run);
    expect(await harnessJob(dir, { run: m.run })).toEqual({ status: 'failed', error: 'out of memory' });
    expect(existsSync(harnessResultPath(dir))).toBe(false);
    expect(await harnessJob(dir, { run: m.run })).toMatchObject({ status: 'started' });
    expect(m.started).toHaveBeenCalledTimes(2);
  });

  it('a run past the time limit is stopped and reported as failed', async () => {
    resetHarnessJobs();
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-job-'));
    const m = manual();
    const stop = vi.fn();
    const run: HarnessRunner = (d, p) => ({ ...m.run(d, p), stop });
    const now = vi.fn(() => 0);
    await harnessJob(dir, { run, now, limitMs: 60_000 });
    now.mockReturnValue(61_000);
    expect(await harnessJob(dir, { run, now, limitMs: 60_000 })).toMatchObject({ status: 'failed', error: expect.stringMatching(/stopped after 1 minute/) });
    expect(stop).toHaveBeenCalled();
  });
});

describe('the worker runner', () => {
  const script = (body: string) => {
    const f = join(mkdtempSync(join(tmpdir(), 'warapp-mcp-worker-')), 'w.mjs');
    writeFileSync(f, `import { parentPort, workerData } from 'node:worker_threads';\n${body}\n`);
    return f;
  };

  it('relays progress, then the result', async () => {
    const f = script("parentPort.postMessage({ type: 'progress', done: 1, total: 2 }); parentPort.postMessage({ type: 'done', result: { dir: workerData.dir } });");
    const seen: number[][] = [];
    const r = await workerRunner(f)('/some/dir', (d, t) => seen.push([d, t])).done;
    expect(r).toEqual({ dir: '/some/dir' });
    expect(seen).toEqual([[1, 2]]);
  });

  it("rejects with the worker's error, or when it exits before finishing", async () => {
    await expect(workerRunner(script("parentPort.postMessage({ type: 'error', message: 'bad record' });"))('/d', () => undefined).done).rejects.toThrow('bad record');
    await expect(workerRunner(script('process.exit(3);'))('/d', () => undefined).done).rejects.toThrow(/exited \(code 3\)/);
  });

  it('finds the worker beside the module, or none', () => {
    expect(workerFile(new URL('file:///nowhere/at/all.js').href)).toBeUndefined();
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-wf-'));
    mkdirSync(join(dir, 'tools'));
    writeFileSync(join(dir, 'tools', 'calibration-worker.js'), '');
    expect(workerFile(`file://${dir}/bundle.js`)).toBe(join(dir, 'tools', 'calibration-worker.js'));
  });
});
