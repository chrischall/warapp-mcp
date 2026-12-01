// The worker thread src/tools/calibration-job.ts runs the #318 harness in, so its synchronous planner work never
// holds the server's other tool calls. It posts `progress` after each game, then `done` with the result (aggregates
// only, name-free) or `error` with a message.
import { parentPort, workerData } from 'node:worker_threads';
import { calibrationHarness } from './calibration-harness.js';

const port = parentPort;
if (port) {
  const { dir } = workerData as { dir: string };
  calibrationHarness(dir, { progress: (done, total, slow) => port.postMessage({ type: 'progress', done, total, slow }) }).then(
    (result) => port.postMessage({ type: 'done', result }),
    (e: unknown) => port.postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) }),
  );
}
