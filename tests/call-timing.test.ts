// #1048: each call's start and end, its duration and the worst event-loop lag while it ran go to stderr hosted, and a
// loop blocked for BLOCKED_MS or more is logged as such: the evidence a hung hosted call never left. Tool names only.
import { afterEach, describe, expect, it } from 'vitest';
import { BLOCKED_MS, callLogEnabled, createLagMonitor, LAG_INTERVAL_MS } from '../src/call-timing.js';
import { liveHarness, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

describe('the lag monitor', () => {
  it('reads the time past the interval as lag, logs a block, and gives the worst lag inside a window', () => {
    let t = 0;
    const lines: string[] = [];
    const m = createLagMonitor({ now: () => t, log: (l) => lines.push(l) });
    t += LAG_INTERVAL_MS; // on time: no lag
    m.tick();
    t += LAG_INTERVAL_MS + 300;
    m.tick();
    expect(lines).toEqual([]);
    const blockedAt = t;
    t += LAG_INTERVAL_MS + BLOCKED_MS + 1500; // a 3.5 s synchronous block
    m.tick();
    expect(lines).toEqual([`[warapp] event loop blocked ${BLOCKED_MS + 1500} ms`]);
    expect(m.maxLag(0, t)).toBe(BLOCKED_MS + 1500);
    expect(m.maxLag(0, blockedAt)).toBe(300);
    expect(m.maxLag(t, t + 10_000)).toBe(0);
  });
});

describe('callLogEnabled', () => {
  it('is on hosted, off locally, and WARAPP_CALL_LOG overrides either way', () => {
    expect(callLogEnabled({})).toBe(false);
    expect(callLogEnabled({ MCP_BLOB_BASE_URL: 'https://blob.example.com' })).toBe(true);
    expect(callLogEnabled({ MCP_BLOB_BASE_URL: 'https://blob.example.com', WARAPP_CALL_LOG: 'off' })).toBe(false);
    expect(callLogEnabled({ WARAPP_CALL_LOG: 'ON' })).toBe(true);
  });
});

describe('withCallTiming on every tool', () => {
  it('logs the start and the end with its duration and the lag, by tool name only', async () => {
    const lines: string[] = [];
    let t = 1000;
    h = await liveHarness({ callTiming: { log: (l) => lines.push(l), now: () => (t += 250), monitor: { maxLag: () => 1234 } } });
    await h.call('warapp_strategy', { topic: 'cards' });
    expect(lines).toEqual(['[warapp] call warapp_strategy start', '[warapp] call warapp_strategy ok 250 ms, loop lag max 1234 ms']);
  });

  it('tells the watchdog each call it starts, by name', async () => {
    const noted: string[] = [];
    h = await liveHarness({ callTiming: { log: () => {}, now: () => 0, monitor: { maxLag: () => 0 }, noteCall: (n) => noted.push(n) } });
    await h.call('warapp_strategy', { topic: 'cards' });
    expect(noted).toEqual(['warapp_strategy']);
  });

  it('a tool that answers with an error result says so; arguments never appear', async () => {
    const lines: string[] = [];
    h = await liveHarness({ callTiming: { log: (l) => lines.push(l), now: () => 0, monitor: { maxLag: () => 0 } } });
    await h.call('warapp_get_game', { game_id: 424242 });
    expect(lines.at(-1)).toMatch(/^\[warapp\] call warapp_get_game (ok|error-result) 0 ms, loop lag max 0 ms$/);
    expect(lines.join('\n')).not.toContain('424242');
  });
});
