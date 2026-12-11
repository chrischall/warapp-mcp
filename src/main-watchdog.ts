// #1048: the lag monitor (src/call-timing.ts) can only log a block once it ends, since it runs on the thread that is
// blocked: hosted on 2026-12-11 a warapp_plan_turn showed its start line alone for 9 minutes, and a healthcheck sent
// meanwhile left no line at all, so whether the child's main thread was blocked or the call never arrived could not be
// told apart. This watchdog runs in a thread of its own: the main thread writes a heartbeat into shared memory, and
// the watchdog writes "[warapp] main thread blocked N s so far (last call started: <tool>)" straight to the file
// descriptor (stderr) once the heartbeat goes stale, again every `repeatMs` while it stays stale. Tool names only.
// Started with the call log (WARAPP_CALL_LOG, on hosted).
import { writeSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

/** How often the main thread writes its heartbeat (ms). */
export const BEAT_MS = 500;
/** How often the watchdog reads it (ms). */
export const WATCH_MS = 1000;
/** A heartbeat this old (ms) is a blocked main thread. */
export const STALL_MS = 5000;
/** While blocked, the line is written again this often (ms). */
export const REPEAT_MS = 30_000;
/** The longest call name kept (bytes). */
const NAME_BYTES = 64;

/**
 * The watchdog's decision on one look, pure, and self-contained, since its source runs in the watchdog thread: the
 * line to write (if any) and when it last reported. A fresh heartbeat clears the report.
 */
export function stallLine(
  beatAt: number,
  now: number,
  reportedAt: number | undefined,
  call: string,
  stallMs: number,
  repeatMs: number,
): { line?: string; reportedAt?: number } {
  const stale = now - beatAt;
  if (stale < stallMs) return {};
  if (reportedAt !== undefined && now - reportedAt < repeatMs) return { reportedAt };
  const line = `[warapp] main thread blocked ${Math.round(stale / 1000)} s so far${call ? ` (last call started: ${call})` : ''}`;
  return { line, reportedAt: now };
}

export interface MainWatchdog {
  /** Resolves once the watchdog thread runs. */
  ready: Promise<void>;
  /** Records the tool a call just started, for the line. */
  noteCall(name: string): void;
  stop(): Promise<void>;
}

const WATCHER = (stallLineSource: string) => `
const { workerData, parentPort } = require('node:worker_threads');
const { writeSync } = require('node:fs');
const stallLine = (${stallLineSource});
const beat = new Float64Array(workerData.beat);
const name = new Uint8Array(workerData.name);
const decoder = new TextDecoder();
let reportedAt;
setInterval(() => {
  const end = name.indexOf(0);
  const call = decoder.decode(name.slice(0, end < 0 ? name.length : end));
  const r = stallLine(beat[0], Date.now(), reportedAt, call, workerData.stallMs, workerData.repeatMs);
  reportedAt = r.reportedAt;
  if (r.line) { try { writeSync(workerData.fd, r.line + '\\n'); } catch {} }
}, workerData.watchMs);
parentPort.postMessage('ready');
`;

/** Starts the watchdog thread and the main thread's heartbeat; neither keeps the process alive. */
export function startMainWatchdog(
  o: { fd?: number; beatMs?: number; watchMs?: number; stallMs?: number; repeatMs?: number; /** Tests only: the thread's code. */ script?: string } = {},
): MainWatchdog {
  const fd = o.fd ?? 2;
  const beatBuf = new SharedArrayBuffer(8);
  const beat = new Float64Array(beatBuf);
  const nameBuf = new SharedArrayBuffer(NAME_BYTES);
  const name = new Uint8Array(nameBuf);
  beat[0] = Date.now();
  const timer = setInterval(() => {
    beat[0] = Date.now();
  }, o.beatMs ?? BEAT_MS);
  timer.unref();
  const worker = new Worker(o.script ?? WATCHER(stallLine.toString()), {
    eval: true,
    workerData: {
      beat: beatBuf,
      name: nameBuf,
      fd,
      watchMs: o.watchMs ?? WATCH_MS,
      stallMs: o.stallMs ?? STALL_MS,
      repeatMs: o.repeatMs ?? REPEAT_MS,
    },
  });
  worker.unref();
  const ready = new Promise<void>((resolve, reject) => {
    worker.once('message', () => resolve());
    worker.once('error', reject);
  });
  // A watchdog that fails is no reason to fail the server, but it is said, or its silence would read as "not blocked".
  ready.catch(() => {
    try {
      writeSync(fd, '[warapp] main-thread watchdog did not start: a hung call with no blocked line proves nothing\n');
    } catch {}
  });
  const encoder = new TextEncoder();
  return {
    ready,
    noteCall(call) {
      name.fill(0);
      name.set(encoder.encode(call).subarray(0, NAME_BYTES - 1));
    },
    async stop() {
      clearInterval(timer);
      await worker.terminate();
    },
  };
}
