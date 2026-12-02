// Scalar coercion for GameFeed's string-typed values.

/** An integer from a number or an integer string; `undefined` otherwise. */
export function asInt(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isSafeInteger(v) ? v : undefined;
  if (typeof v !== 'string' || !/^\s*-?\d+\s*$/.test(v)) return undefined;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** A finite number from a number or a numeric string; `undefined` otherwise. */
export function asNum(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v !== 'string' || v.trim() === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** A boolean from a boolean or a `True`/`False` string (any case); `undefined` otherwise. */
export function asBool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  return s === 'true' ? true : s === 'false' ? false : undefined;
}

/** A plain record (an object, not an array, not null). */
export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * An integer the loose way the history walkers read one (`Number` of a number or a non-blank string, kept when an
 * integer): unlike {@link asInt} it takes `" 5 "`, `"1e3"` and integers past the safe range. `undefined` otherwise.
 */
export function looseInt(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN;
  return Number.isInteger(n) ? n : undefined;
}

/** A finite number from a number or a string (`Number`, so `""` is 0), else 0. */
export function numOrZero(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : 0;
}

/** `true`, or a `"true"` string in any case (untrimmed); anything else is false. */
export const isTrue = (v: unknown): boolean => v === true || (typeof v === 'string' && v.toLowerCase() === 'true');

// Type guards and narrow readers for values already parsed from JSON or decoded by the interpreter. One
// definition each (tests/scalars-unique.test.ts fails on a local copy elsewhere in src/). None reads a
// number out of a string: they are for values whose type is already right or wrong.

/** An integer number (`Number.isInteger`: past the safe range included). */
export const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** A safe integer number (`Number.isSafeInteger`): unlike {@link isInt}, 2^53 and beyond are refused. */
export const isSafeInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

/** A finite number. */
export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** An integer (as {@link isInt}) or `null`. */
export const isIntOrNull = (v: unknown): v is number | null => v === null || isInt(v);

/** A string or `null`. */
export const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';

/** A count: an integer (as {@link isInt}) of 0 or more. */
export const isCount = (v: unknown): v is number => isInt(v) && v >= 0;

/** An array of integers (as {@link isInt}); `[]` included. */
export const isIntArray = (v: unknown): v is number[] => Array.isArray(v) && v.every(isInt);

/** `v` when it is an integer (as {@link isInt}), else `null`. */
export const intOrNull = (v: unknown): number | null => (isInt(v) ? v : null);

/** `v` when it is a finite number, else `undefined` (no string is read: {@link asNum} reads one). */
export const finiteNum = (v: unknown): number | undefined => (isNum(v) ? v : undefined);

/** `v` when it is a finite number, else `null`. */
export const finiteOrNull = (v: unknown): number | null => (isNum(v) ? v : null);

/**
 * A boolean, or exactly the string `true`, `True`, `false` or `False` (untrimmed; unlike {@link asBool}, no other
 * case); `null` otherwise.
 */
export const boolOrNull = (v: unknown): boolean | null =>
  v === true || v === 'true' || v === 'True' ? true : v === false || v === 'false' || v === 'False' ? false : null;

