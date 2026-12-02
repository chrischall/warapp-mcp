// The interpreter's deadlines (a bundle load's `maxLoadMillis`, a read's `maxMillis`) are measured in this
// thread's CPU time, not wall-clock time: on a busy or throttled machine (a calibration harness in a worker
// thread, a shared host's CPU quota) the wall clock runs on while the interpreter is not running, and a
// 15 s wall-clock load deadline refused war.app's real bundle on every call (2026-12-02).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Reader } from '../../src/protocol/codec.js';
import { BundleInterpreter, interpreterClock, parseBundle } from '../../src/protocol/interp.js';

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

afterEach(() => vi.restoreAllMocks());

describe('the interpreter clock', () => {
  it('counts this thread\'s CPU time, so time spent not running does not count', () => {
    const clock = interpreterClock();
    const c0 = clock();
    const w0 = performance.now();
    sleep(120);
    expect(performance.now() - w0).toBeGreaterThanOrEqual(110);
    expect(clock() - c0).toBeLessThan(60);
  });

  it('advances while this thread works', () => {
    const clock = interpreterClock();
    const c0 = clock();
    const w0 = performance.now();
    let x = 0;
    while (performance.now() - w0 < 80) x += Math.sqrt(x + 1);
    expect(x).toBeGreaterThan(0);
    expect(clock() - c0).toBeGreaterThan(30);
  });

  it('falls back to the wall clock where Node has no per-thread CPU time', () => {
    const clock = interpreterClock(null);
    const c0 = clock();
    sleep(60);
    expect(clock() - c0).toBeGreaterThanOrEqual(50);
  });

  it('is the default clock of a bundle load and of a read', () => {
    const spy = vi.spyOn(process, 'threadCpuUsage');
    const src = 'function Hx(){}W["h.X"]=Hx;Hx.Ha=function(a){var i;for(i=0;i<5000;i++){}return i};';
    const i = new BundleInterpreter(parseBundle(src));
    const atLoad = spy.mock.calls.length;
    expect(atLoad).toBeGreaterThan(0);
    expect(i.readClass('h.X', new Reader(new Uint8Array()))).toBe(5000);
    expect(spy.mock.calls.length).toBeGreaterThan(atLoad);
  });
});
