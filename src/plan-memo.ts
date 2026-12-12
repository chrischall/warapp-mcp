// A content-keyed memo for the plan pool's pure jobs (src/plan-jobs.ts). A job is a pure function of the data it is
// handed, so the same data gives the same answer: warapp_check_plan's `prepare_submit` and the confirm that follows
// it, an `alternatives` row and the main check, a plan and the comparison with it all ask for work already done.
//
// The key is a digest of the input's VALUES, walked in order, never of its `v8.serialize` bytes (#1065). V8 writes a
// whole number two ways, and which one follows how the thread holds the field, not the value: once an object shape has
// carried a fraction (a frontier coverage of 0.4), every later object of that shape writes its 1 and 0 as doubles. So
// the same input hashed differently as a worker went on, and the plan warapp_check_plan compares with was made again
// for each order set. The encoding tells every value apart (types tagged, strings quoted, -0 from 0, a key set to
// undefined from one absent, keys and entries in their order), so a hit can never answer for other data. Anything but
// plain data (a function, a class instance, an array with holes, a value that holds itself) has no key: the work is
// done each time.
import { createHash } from 'node:crypto';

/** Thrown inside the walk for a value that has no key. */
class Unkeyed extends Error {}

/** Append `v`'s encoding to `out`; `above` holds the containers being walked (a value that holds itself). */
function encode(v: unknown, out: string[], above: Set<object>): void {
  switch (typeof v) {
    case 'number':
      out.push(Object.is(v, -0) ? '-0' : String(v));
      return;
    case 'string':
      // Quoted and escaped, lone surrogates too, so it ends where it ends and no two strings hash alike as UTF-8.
      out.push(JSON.stringify(v));
      return;
    case 'boolean':
      out.push(v ? 'T' : 'F');
      return;
    case 'undefined':
      out.push('U');
      return;
    case 'bigint':
      out.push(`${v}n`);
      return;
    case 'object':
      break;
    default:
      throw new Unkeyed();
  }
  if (v === null) {
    out.push('0z');
    return;
  }
  if (above.has(v)) throw new Unkeyed();
  above.add(v);
  if (Array.isArray(v)) {
    // Holes, or keys beside the indexes, are not plain data (each index is looked for: a hole and an extra key cancel out
    // in the count).
    if (Object.keys(v).length !== v.length) throw new Unkeyed();
    out.push('[');
    for (let i = 0; i < v.length; i++) {
      if (!(i in v)) throw new Unkeyed();
      encode(v[i], out, above);
      out.push(',');
    }
    out.push(']');
  } else if (v instanceof Map) {
    out.push('M(');
    for (const [k, x] of v) {
      encode(k, out, above);
      out.push(':');
      encode(x, out, above);
      out.push(',');
    }
    out.push(')');
  } else if (v instanceof Set) {
    out.push('S(');
    for (const x of v) {
      encode(x, out, above);
      out.push(',');
    }
    out.push(')');
  } else {
    const proto = Object.getPrototypeOf(v);
    if (proto !== null && proto !== Object.prototype) throw new Unkeyed();
    out.push('{');
    for (const k of Object.keys(v)) {
      out.push(JSON.stringify(k), ':');
      encode((v as Record<string, unknown>)[k], out, above);
      out.push(',');
    }
    out.push('}');
  }
  above.delete(v);
}

/** The content key of `value` under `salt` (a job's name), or `undefined` when it is not plain data. */
export function contentKey(value: unknown, salt = ''): string | undefined {
  const out: string[] = [JSON.stringify(salt), ':'];
  try {
    encode(value, out, new Set());
  } catch {
    return undefined;
  }
  return createHash('sha256').update(out.join('')).digest('base64');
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
