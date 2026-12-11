// #1048: the lag monitor can only say a block happened once it ends, so a hosted call hung for minutes showed its start
// line alone. A watchdog thread reads a heartbeat the main thread keeps and says so while the block lasts.
import { closeSync, mkdtempSync, openSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stallLine, startMainWatchdog } from '../src/main-watchdog.js';

const T = { stallMs: 5000, repeatMs: 30_000 };

describe('stallLine', () => {
  it('says nothing while the heartbeat is fresh', () => {
    expect(stallLine(10_000, 14_999, undefined, '', T.stallMs, T.repeatMs)).toEqual({});
  });

  it('says the main thread is blocked once the heartbeat is stale, naming the last call started', () => {
    expect(stallLine(10_000, 16_000, undefined, 'warapp_plan_turn', T.stallMs, T.repeatMs)).toEqual({
      line: '[warapp] main thread blocked 6 s so far (last call started: warapp_plan_turn)',
      reportedAt: 16_000,
    });
    expect(stallLine(10_000, 16_000, undefined, '', T.stallMs, T.repeatMs).line).toBe('[warapp] main thread blocked 6 s so far');
  });

  it('repeats only every repeatMs while the block lasts, and forgets the report once the heartbeat comes back', () => {
    expect(stallLine(10_000, 30_000, 16_000, 'x', T.stallMs, T.repeatMs)).toEqual({ reportedAt: 16_000 });
    expect(stallLine(10_000, 46_000, 16_000, 'x', T.stallMs, T.repeatMs).line).toMatch(/blocked 36 s so far/);
    expect(stallLine(47_000, 47_500, 16_000, 'x', T.stallMs, T.repeatMs)).toEqual({});
  });
});

describe('startMainWatchdog', () => {
  it('writes while the main thread is still blocked, from its own thread', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'watchdog-'));
    const file = join(dir, 'err.log');
    const fd = openSync(file, 'w');
    const dog = startMainWatchdog({ fd, beatMs: 50, watchMs: 50, stallMs: 300, repeatMs: 60_000 });
    try {
      await dog.ready;
      dog.noteCall('warapp_plan_turn');
      // Block this thread; the line must be written before the block ends.
      const end = Date.now() + 1500;
      let seenDuringBlock = false;
      while (Date.now() < end) if (!seenDuringBlock && readFileSync(file, 'utf8').includes('blocked')) seenDuringBlock = true;
      expect(seenDuringBlock).toBe(true);
      expect(readFileSync(file, 'utf8')).toMatch(/\[warapp\] main thread blocked \d+ s so far \(last call started: warapp_plan_turn\)/);
    } finally {
      await dog.stop();
      closeSync(fd);
    }
  });

  it('says so on its descriptor when the watchdog thread fails to start, so silence is never read as no block', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'watchdog-'));
    const file = join(dir, 'err.log');
    const fd = openSync(file, 'w');
    const dog = startMainWatchdog({ fd, script: 'throw new Error("boom")' });
    try {
      await expect(dog.ready).rejects.toThrow();
      await new Promise((r) => setTimeout(r, 20));
      expect(readFileSync(file, 'utf8')).toBe('[warapp] main-thread watchdog did not start: a hung call with no blocked line proves nothing\n');
    } finally {
      await dog.stop();
      closeSync(fd);
    }
  });
});
