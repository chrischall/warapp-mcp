// #1048: the worker thread the plan pool (src/plan-pool.ts) runs planner jobs in, so a long plan never holds the
// server's other tool calls. One job at a time: `{ id, kind, payload }` in, `{ id, ok: true, result }` or
// `{ id, ok: false, message }` out. The pool terminates the worker to stop a job.
import { parentPort } from 'node:worker_threads';
import { runPlanJob } from './plan-jobs.js';

const port = parentPort;
port?.on('message', (m: { id: number; kind: string; payload: unknown }) => {
  try {
    port.postMessage({ id: m.id, ok: true, result: runPlanJob(m.kind, m.payload) });
  } catch (e) {
    port.postMessage({ id: m.id, ok: false, message: e instanceof Error ? e.message : String(e) });
  }
});
