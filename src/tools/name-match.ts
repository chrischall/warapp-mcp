// Pure name matching for a territory input that missed (warapp_get_map's `neighbours_of`): the closest territory and
// bonus names by edit distance, a bonus named exactly, and whether an input misses every territory. The names are
// map makers' words: callers show them through `untrustedText` wherever they leave the untrusted envelope.

import type { Bonus, GameMap } from '../normalize.js';

/** The most names `suggestNames` gives. */
export const MAX_NAME_SUGGESTIONS = 5;

/** A name no closer than this (edit distance ÷ the longer length) is no suggestion. */
const MAX_NORMALIZED_DISTANCE = 0.5;

export type NameKind = 'territory' | 'bonus';

export interface NameSuggestion {
  kind: NameKind;
  id: number;
  name: string;
}

type Names = Pick<GameMap, 'territories' | 'bonuses'>;

/** The Levenshtein distance between two strings (insertions, deletions, substitutions). */
export function levenshtein(a: string, b: string): number {
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur.push(Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost));
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/**
 * The closest territory and bonus names to `query`, case-insensitive, closest first (then territories before bonuses,
 * then by id), at most `max`; a name more than half of it away is left out.
 */
export function suggestNames(map: Names, query: string, max = MAX_NAME_SUGGESTIONS): NameSuggestion[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const all: Array<NameSuggestion & { d: number; n: number }> = [];
  const add = (kind: NameKind, id: number, name: string) => {
    const d = levenshtein(q, name.toLowerCase());
    const n = d / Math.max(q.length, name.length);
    if (n <= MAX_NORMALIZED_DISTANCE) all.push({ kind, id, name, d, n });
  };
  for (const t of map.territories) add('territory', t.id, t.name);
  for (const b of map.bonuses) add('bonus', b.id, b.name);
  all.sort((x, y) => x.n - y.n || x.d - y.d || (x.kind === y.kind ? 0 : x.kind === 'territory' ? -1 : 1) || x.id - y.id);
  return all.slice(0, max).map(({ kind, id, name }) => ({ kind, id, name }));
}

/** A name lower-cased, trimmed and without a leading "the " (map names often start with one; callers drop it). */
const bare = (s: string): string => s.trim().toLowerCase().replace(/^the\s+/, '');

/** The bonus whose name is exactly `query` (case-insensitive, trimmed, a leading "the" on either side ignored), if any. */

export function bonusNamed(map: Pick<GameMap, 'bonuses'>, query: string): Bonus | undefined {
  const q = bare(query);
  return q ? map.bonuses.find((b) => bare(b.name) === q) : undefined;
}

/**
 * True when `input` names no territory at all — no id, no name containing it — as `resolveTerritory` reads it (an
 * ambiguous part of several names is not a miss).
 */
export function territoryMissed(map: Pick<GameMap, 'territories'>, input: string | number): boolean {
  const raw = String(input).trim();
  if (/^\d+$/.test(raw) && map.territories.some((t) => t.id === Number(raw))) return false;
  const q = raw.toLowerCase();
  return !map.territories.some((t) => t.name.toLowerCase().includes(q));
}
