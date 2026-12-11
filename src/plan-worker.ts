// #1048: the worker thread the plan pool (src/plan-pool.ts) runs planner jobs in, so a long plan never holds the
// server's other tool calls. One job at a time: `{ id, kind, payload }` in, `{ id, ok: true, result }` or
// `{ id, ok: false, message }` out, each with `heapMb`, the worker's heap and external memory when the job ended (#1068 review: the call log
// says it, the only measure of what a job needs). The pool terminates the worker to stop a job.
import { getHeapStatistics } from 'node:v8';
import { parentPort } from 'node:worker_threads';
import { runPlanJob } from './plan-jobs.js';

const port = parentPort;
// The V8 heap plus this isolate's external memory (Buffers: the plan memo's kept answers, #1069 review), which counts
// toward the child's memory though not toward the heap limit.
const heapMb = (): number => {
  const h = getHeapStatistics();
  return Math.round((h.total_heap_size + h.external_memory) / 2 ** 20);
};
port?.on('message', (m: { id: number; kind: string; payload: unknown }) => {
  try {
    const result = runPlanJob(m.kind, m.payload);
    port.postMessage({ id: m.id, ok: true, result, heapMb: heapMb() });
  } catch (e) {
    port.postMessage({ id: m.id, ok: false, message: e instanceof Error ? e.message : String(e), heapMb: heapMb() });
  }
});
