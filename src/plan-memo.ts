// A content-keyed memo for the plan pool's pure jobs (src/plan-jobs.ts). A job is a pure function of the data it is
// handed, so the same data gives the same answer: warapp_check_plan's `prepare_submit` and the confirm that follows
// it, an `alternatives` row and the main check, a plan and the comparison with it all ask for work already done.
//
// The key is a digest of the input's structured-clone bytes (`v8.serialize`, what a worker's message carries). Equal
// bytes deserialize to equal values, so a hit can never answer for other data; the reverse does not hold (V8 writes a
// whole number kept as a double differently from the same number kept as a small integer), so two equal inputs may
// miss. A job's input has always been cloned once (the worker's message, or the in-process pool's `structuredClone`),
// which normalises those numbers: in practice equal inputs give equal keys, and a miss only costs the work again.
import { createHash } from 'node:crypto';
import { serialize } from 'node:v8';

/** The content key of `value` under `salt` (a job's name), or `undefined` when it cannot be cloned. */
export function contentKey(value: unknown, salt = ''): string | undefined {
  let bytes: Buffer;
  try {
    bytes = serialize(value);
  } catch {
    return undefined;
  }
  return createHash('sha256').update(salt).update('\0').update(bytes).digest('base64');
}

export interface MemoStats {
  hits: number;
  misses: number;
  entries: number;
  bytes: number;
}

export interface LruMemo<V> {
  /** The value kept under `key` (now the most recently used), if any. */
  get(key: string): V | undefined;
  /** Keep `value`, counted as `bytes` (0 when not given); the least recently used go once a cap is passed. */
  set(key: string, value: V, bytes?: number): void;
  clear(): void;
  stats(): MemoStats;
}

/** A least-recently-used memo bounded by a count and, when given, by the bytes its entries say they take. */
export function lruMemo<V>(o: { maxEntries: number; maxBytes?: number; maxEntryBytes?: number }): LruMemo<V> {
  const kept = new Map<string, { value: V; bytes: number }>();
  let bytes = 0;
  let hits = 0;
  let misses = 0;
  const drop = (key: string) => {
    const e = kept.get(key);
    if (!e) return;
    bytes -= e.bytes;
    kept.delete(key);
  };
  return {
    get(key) {
      const e = kept.get(key);
      if (!e) {
        misses++;
        return undefined;
      }
      hits++;
      kept.delete(key);
      kept.set(key, e);
      return e.value;
    },
    set(key, value, size = 0) {
      drop(key);
      if (o.maxEntryBytes !== undefined && size > o.maxEntryBytes) return;
      kept.set(key, { value, bytes: size });
      bytes += size;
      for (const oldest of kept.keys()) {
        if (kept.size <= o.maxEntries && (o.maxBytes === undefined || bytes <= o.maxBytes)) break;
        drop(oldest);
      }
    },
    clear() {
      kept.clear();
      bytes = 0;
      hits = 0;
      misses = 0;
    },
    stats: () => ({ hits, misses, entries: kept.size, bytes }),
  };
}
