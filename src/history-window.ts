// #709: a game's raw GameFeed history, bounded. On a 2,770-territory map, 54 turns of history serialize to ~31 MB, past
// the 10 MiB a stdio MCP client reads in one message (it then closes the connection and every later call fails). The
// full and raw views of warapp_get_game therefore carry a window of whole turns: `distributionStanding`, then per turn
// n its `standing<n>` (the board before turn n) and `turn<n>` (its orders), oldest first, from `from` (default the first)
// to `to` (default the last), kept while the serialized window stays within `maxChars`. Pure.

/** The most characters of history one result carries, compact: the raw view indents it (about twice the size) and adds the map, so a result stays near half a client's 10 MiB message. */
export const HISTORY_MAX_CHARS = 2_500_000;

export interface HistoryWindow {
  /** The turns kept (inclusive), or `null` when none fit (the distribution standing alone, at most). */
  turns: { first: number; last: number } | null;
  /** The history's turn numbers: the first and the last. */
  of: { first: number; last: number };
  /** Turns left out after `turns.last` that the range asked for: read them with `history_from` = `next`. */
  next?: number;
  /** The serialized size kept, in characters. */
  chars: number;
  note?: string;
}

const KEY = /^(standing|turn)(\d+)$/;

/** The history's turn numbers (from its `standing<n>` / `turn<n>` keys), ascending. */
function turnsOf(history: Record<string, unknown>): number[] {
  const out = new Set<number>();
  for (const k of Object.keys(history)) {
    const m = KEY.exec(k);
    if (m) out.add(Number(m[2]));
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * The window of `history` (a GameFeed history object) for turns `from`–`to`, within `maxChars`. Not an object, or no
 * turn keys: returned as it is, with no window. Keys it does not know are kept only with the first window (from the
 * first turn), so nothing is lost across pages.
 */
export function historyWindow(
  history: unknown,
  o: {
    from?: number;
    to?: number;
    maxChars?: number;
    /** Only this player's orders (its in-game id, as the history's `playerID` gives it); the boards stay whole. */
    player?: string;
    /** `false`: leave out the boards (`standing<n>`, `distributionStanding`): the orders alone. */
    boards?: boolean;
  } = {},
): { history: unknown; window?: HistoryWindow } {
  if (!history || typeof history !== 'object' || Array.isArray(history)) return { history };
  const h = history as Record<string, unknown>;
  const turns = turnsOf(h);
  if (!turns.length) return { history };
  const max = o.maxChars ?? HISTORY_MAX_CHARS;
  const first = turns[0]!;
  const last = turns[turns.length - 1]!;
  const from = Math.max(o.from ?? first, first);
  const to = Math.min(o.to ?? last, last);
  const out: Record<string, unknown> = {};
  let chars = 2;
  const add = (k: string, v: unknown): boolean => {
    const size = JSON.stringify(k).length + JSON.stringify(v ?? null).length + 2;
    if (chars + size > max) return false;
    out[k] = v;
    chars += size;
    return true;
  };
  const isBoard = (k: string) => k === 'distributionStanding' || k.startsWith('standing');
  // A turn's orders, filtered to one player when asked.
  const ordersOf = (v: unknown): unknown => {
    if (o.player === undefined || !v || typeof v !== 'object' || !Array.isArray((v as { orders?: unknown }).orders)) return v;
    const t = v as { orders: unknown[] };
    return { ...t, orders: t.orders.filter((x) => !!x && typeof x === 'object' && String((x as { playerID?: unknown }).playerID) === o.player) };
  };
  if (from === first) for (const [k, v] of Object.entries(h)) if (!KEY.test(k) && !(o.boards === false && isBoard(k))) add(k, v);
  let kept = null as { first: number; last: number } | null;
  let next: number | undefined;
  for (const n of turns) {
    if (n < from || n > to) continue;
    const pair: [string, unknown][] = [`standing${n}`, `turn${n}`]
      .filter((k) => k in h && !(o.boards === false && isBoard(k)))
      .map((k) => [k, k.startsWith('turn') ? ordersOf(h[k]) : h[k]]);
    const size = pair.reduce((s, [k, v]) => s + JSON.stringify(k).length + JSON.stringify(v ?? null).length + 2, 0);
    if (chars + size > max) {
      next = n;
      break;
    }
    for (const [k, v] of pair) add(k, v);
    kept = { first: kept?.first ?? n, last: n };
  }
  const window: HistoryWindow = {
    turns: kept,
    of: { first, last },
    ...(next !== undefined ? { next } : {}),
    chars,
    ...(next !== undefined
      ? { note: `The history is too large for one result: turns ${kept ? `${kept.first}–${kept.last}` : 'none'} of ${first}–${last} are here; read on with history_from ${next}.` }
      : {}),
  };
  return { history: out, window };
}
