// #1048: the worker thread the plan pool (src/plan-pool.ts) runs planner jobs in, so a long plan never holds the
// server's other tool calls. One job at a time: `{ id, kind, payload }` in, `{ id, ok: true, result }` or
// `{ id, ok: false, message }` out, each with `heapMb`, the worker's heap when the job ended (#1068 review: the call log
// says it, the only measure of what a job needs). The pool terminates the worker to stop a job.
import { getHeapStatistics } from 'node:v8';
import { parentPort } from 'node:worker_threads';
import { runPlanJob } from './plan-jobs.js';

const port = parentPort;
const heapMb = (): number => Math.round(getHeapStatistics().total_heap_size / 2 ** 20);
port?.on('message', (m: { id: number; kind: string; payload: unknown }) => {
  try {
    const result = runPlanJob(m.kind, m.payload);
    port.postMessage({ id: m.id, ok: true, result, heapMb: heapMb() });
  } catch (e) {
    port.postMessage({ id: m.id, ok: false, message: e instanceof Error ? e.message : String(e), heapMb: heapMb() });
  }
});
