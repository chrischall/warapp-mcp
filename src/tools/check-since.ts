// A shorter answer to a repeat check (#813). Over a week of play more than half of warapp_check_plan's text was a second
// or later check in the same turn, often of the same orders (the check, then `prepare_submit`). Every single check carries
// a `checkId`; a caller that passes it back as `since_check` gets the new answer without the fields that earlier answer
// already showed, named in `unchanged.fields` (`gone`: a field it had that this check does not).
//
// It is asked for, never guessed: the server cannot tell whether two calls come from one reader (a turn agent checks, its
// parent submits), and a warning must not be withheld from somebody who never saw it. The id proves the reader has the
// earlier answer. An id this server no longer keeps, or of another game, turn or player, gives the whole answer and says so.
import { createHash, randomBytes } from 'node:crypto';
import type { LiveContext } from './live-context.js';

type Rec = Record<string, unknown>;

/** The answers kept per connection, the oldest dropped first (hashes only). */
export const MAX_KEPT_CHECKS = 50;

/** Never left out: which game and player this is, the verdict in words, and the submit with its token. */
const ALWAYS = new Set(['game', 'player', 'summary', 'submit']);

/** Fields only view "full" has: their absence from a compact answer says nothing of the orders. */
const FULL_ONLY = new Set(['assumptions', 'belowPlanBasis']);

/** A field of fewer characters than this costs no more than naming it: always shown. */
const MIN_CHARS = 40;

export const SINCE_UNKNOWN =
  'since_check names no check of this game, turn and player that is still kept (they are kept in memory only), so this is the whole answer.';

/** What a reader has of one field: the hash of all of it, the hash of what was shown, and whether that was all. */
interface Seen {
  all: string;
  shown: string;
}

interface Kept {
  key: string;
  fields: Map<string, Seen>;
}

const hash = (v: unknown): string => createHash('sha256').update(JSON.stringify(v) ?? '').digest('base64');

/** The keys that say what was cut from `k`: they come and go with it. */
const cutKeys = (k: string): string[] => [k === 'exposedNextTurn' ? 'exposedMore' : `${k}More`, `${k}Omitted`];

/** `k` of `body` with what says how much of it was cut. */
const withCuts = (body: Rec, k: string): unknown[] => [body[k], ...cutKeys(k).map((c) => body[c] ?? null)];

export class CheckSinceStore {
  readonly #kept = new Map<string, Kept>();

  /**
   * The answer to send for a check: `shown` (as folded for the client) with its `checkId`, without the fields `since`'s
   * answer showed. `all` is the same answer before the fold, so that a list whose first rows are the same but whose rest
   * changed is not called unchanged. `key` names the game, turn and player.
   */
  answer(key: string, all: Rec, shown: Rec, since?: string): Rec {
    const before = since === undefined ? undefined : this.#kept.get(since);
    const known = before?.key === key ? before : undefined;
    const fields = new Map<string, Seen>();
    const unchanged: string[] = [];
    const drop = new Set<string>();
    for (const k of Object.keys(shown)) {
      if (ALWAYS.has(k) || shown[k] === undefined) continue;
      const now: Seen = { all: hash(withCuts(k in all ? all : shown, k)), shown: hash(withCuts(shown, k)) };
      const prev = known?.fields.get(k);
      const seen = prev && prev.all === now.all && (prev.shown === now.shown || prev.shown === prev.all);
      if (seen && JSON.stringify(shown[k]).length >= MIN_CHARS) {
        unchanged.push(k);
        for (const c of [k, ...cutKeys(k)]) drop.add(c);
      }
      // What the reader has of it: the earlier copy when that was as much or more.
      fields.set(k, seen ? prev : now);
    }
    const gone = known ? [...known.fields.keys()].filter((k) => !(k in shown) && !(k in all) && !FULL_ONLY.has(k) && !/(More|Omitted)$/.test(k)) : [];
    const checkId = this.#keep({ key, fields });
    return {
      ...Object.fromEntries(Object.entries(shown).filter(([k]) => !drop.has(k))),
      checkId,
      ...(unchanged.length || gone.length ? { unchanged: { since, fields: unchanged, ...(gone.length ? { gone } : {}) } } : {}),
      ...(since !== undefined && !known ? { sinceNote: SINCE_UNKNOWN } : {}),
    };
  }

  #keep(kept: Kept): string {
    let id = randomBytes(4).toString('hex');
    while (this.#kept.has(id)) id = randomBytes(4).toString('hex');
    this.#kept.set(id, kept);
    while (this.#kept.size > MAX_KEPT_CHECKS) this.#kept.delete(this.#kept.keys().next().value!);
    return id;
  }
}

const stores = new WeakMap<LiveContext, CheckSinceStore>();

/** The connection's store (a derived context's is its origin's). */
export function checkSinceStore(ctx: LiveContext): CheckSinceStore {
  const at = ctx.origin ?? ctx;
  let s = stores.get(at);
  if (!s) stores.set(at, (s = new CheckSinceStore()));
  return s;
}
