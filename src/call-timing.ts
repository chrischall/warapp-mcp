// #1048: when the process stops answering, find out why. Hosted on 2026-12-11 a turn queue, a chat read and then a
// healthcheck all hung past 120 s while war.app answered in 0.15 s; mcp-host's runner logs nothing per call, so there was
// no evidence either way. Two lines go to stderr, which the runner keeps per instance:
// - each tool call's start and end, with its duration and the worst event-loop lag seen while it ran (the tool's name
//   only: never its arguments or result);
// - "event loop blocked N ms" whenever the loop could not run for `blockedMs` or more (synchronous work such as a plan).
// A call that starts and never ends, with blocked lines beside it, is a blocked loop; one with no lag is waiting on I/O.
// The blocked line comes only once the block ends (the sampler cannot run during it): a call still hung shows its
// start alone. A write confirmed through warapp_confirm runs inside that call, so it is logged as warapp_confirm.
// On by default hosted, off locally; WARAPP_CALL_LOG=on|off overrides.
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { readEnvVar, type EnvSource } from '@chrischall/mcp-utils';
import { isHosted } from './hosted.js';

/** How often the lag sampler wakes (ms). */
export const LAG_INTERVAL_MS = 500;
/** A lag at or above this is logged as a blocked loop (ms). */
export const BLOCKED_MS = 2000;
/** How long lag samples are kept (ms): longer than any call. */
const KEEP_MS = 40 * 60_000;

/** Whether this process logs call timing: WARAPP_CALL_LOG on/off, else on hosted only. */
export function callLogEnabled(env: EnvSource = process.env): boolean {
  const v = readEnvVar('WARAPP_CALL_LOG', { env })?.trim().toLowerCase();
  if (v === 'on') return true;
  if (v === 'off') return false;
  return isHosted(env);
}

export interface LagMonitor {
  /** One sample: the time since the last one, less the interval, is the lag (the loop could not run). */
  tick(): void;
  /** The worst lag sampled after `from` up to `to` (ms, rounded); 0 when none. */
  maxLag(from: number, to: number): number;
}

/** The lag sampler's state, driven by `tick` (tests call it; `startLagMonitor` calls it on a timer). */
export function createLagMonitor(o: { now: () => number; log: (line: string) => void; intervalMs?: number; blockedMs?: number }): LagMonitor {
  const interval = o.intervalMs ?? LAG_INTERVAL_MS;
  const blocked = o.blockedMs ?? BLOCKED_MS;
  const samples: Array<{ at: number; lag: number }> = [];
  let last = o.now();
  return {
    tick() {
      const at = o.now();
      const lag = Math.max(0, at - last - interval);
      last = at;
      // Timer jitter of under a millisecond is no lag worth keeping.
      if (lag >= 1) samples.push({ at, lag });
      while (samples.length && samples[0]!.at < at - KEEP_MS) samples.shift();
      if (lag >= blocked) o.log(`[warapp] event loop blocked ${Math.round(lag)} ms`);
    },
    maxLag(from, to) {
      let max = 0;
      for (const s of samples) if (s.at > from && s.at <= to && s.lag > max) max = s.lag;
      return Math.round(max);
    },
  };
}

/** The process's lag monitor on a timer that never keeps the process alive. */
export function startLagMonitor(log: (line: string) => void, now: () => number = () => performance.now()): LagMonitor {
  const m = createLagMonitor({ now, log });
  setInterval(() => m.tick(), LAG_INTERVAL_MS).unref();
  return m;
}

/**
 * Run `register` with every tool it registers logging its start and end (name, duration, the worst lag while it ran).
 * The server's own `registerTool` is patched and restored afterwards, as `withMinifiedJson` does.
 */
export function withCallTiming(
  server: McpServer,
  timing: { log: (line: string) => void; now: () => number; monitor: Pick<LagMonitor, 'maxLag'>; noteCall?: (name: string) => void },
  register: () => void,
): void {
  const target = server as unknown as { registerTool: (...args: unknown[]) => unknown };
  const hadOwn = Object.hasOwn(target, 'registerTool');
  const original = target.registerTool;
  target.registerTool = (...args: unknown[]) => {
    const name = typeof args[0] === 'string' ? args[0] : 'tool';
    const last = args.length - 1;
    const handler = args[last];
    if (typeof handler === 'function') {
      args[last] = async (...callArgs: unknown[]) => {
        const start = timing.now();
        timing.log(`[warapp] call ${name} start`);
        timing.noteCall?.(name);
        let outcome = 'error';
        try {
          const result = (await (handler as (...a: unknown[]) => Promise<CallToolResult>)(...callArgs)) as CallToolResult;
          outcome = result?.isError ? 'error-result' : 'ok';
          return result;
        } finally {
          const end = timing.now();
          timing.log(`[warapp] call ${name} ${outcome} ${Math.round(end - start)} ms, loop lag max ${timing.monitor.maxLag(start, end)} ms`);
        }
      };
    }
    return original.apply(server, args);
  };
  try {
    register();
  } finally {
    if (hadOwn) target.registerTool = original;
    else delete (target as { registerTool?: unknown }).registerTool;
  }
}
