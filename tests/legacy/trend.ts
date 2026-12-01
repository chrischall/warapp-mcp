// The history board reader as it stood before the history index (src/trend.ts at a1330966), kept only for
// tests/history-index.test.ts's differential test: the new reader must read every history it did, but for the
// retired "+1" numbering. Never imported by src.
import { boardFromStanding, type BoardState, type TerritoryState } from '../../src/board.js';
import { playersByInGameId } from '../../src/live.js';
import type { Player } from '../../src/normalize.js';
import { asInt } from '../../src/scalars.js';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

const STANDING_KEYS = ['standing', 'standings', 'latestStanding', 'Standing'] as const;
const NUMBER_KEYS = ['turnNumber', 'turn', 'number', 'TurnNumber'] as const;
/** Keys that wrap a history's turns (#302: GameFeed's spelling is unverified). */
const WRAPPER_KEYS = ['turns', 'Turns', 'history', 'History', 'standings', 'Standings'] as const;
const DISTRIBUTION_KEYS = ['distributionStanding', 'DistributionStanding'] as const;
const STANDING_KEY = /^standing_?(\d+)$/i;

/** How a history is read (#302). */
export interface HistoryOptions {
  /**
   * The game's completed turns (GameFeed `numberOfTurns`): with top-level `standing<N>` keys it
   * decides whether `standing0` is the start (the last N reaches it) or the board after the first
   * turn (the last N is one short), unless a distribution standing beside the keys decides (it
   * outranks this). UNVERIFIED either way.
   */
  numberOfTurns?: number;
}

function standingOf(entry: unknown): unknown {
  if (!isRec(entry)) return entry;
  for (const k of STANDING_KEYS) if (entry[k] !== undefined) return entry[k];
  return entry;
}

/** History entries as (completed turns, raw standing), with the layout they were read in. */
interface Parsed {
  entries: Array<[number, unknown]>;
  /** How the entries were found, e.g. `array`, `wrapper:turns>array`, `numbered-keys`, `standing-keys+1+distribution`. */
  layout: string;
  /** What the history was: `array`, `object`, `string` (did not parse as JSON), or another `typeof`. */
  shape: string;
}

/** Whether a raw standing shows any territory held by a player (a pre-pick board shows none). */
const playerLand = (raw: unknown): boolean =>
  boardFromStanding(standingOf(raw))?.territories.some((t) => t.owner.kind === 'player') ?? false;

const ORDER_LIST_KEYS = ['orders', 'Orders'] as const;
const ORDER_TYPE_KEYS = ['type', 'Type', 'orderType', 'OrderType'] as const;

/**
 * Whether a history entry carries a turn's orders rather than a standing: a record with an `orders`
 * list and no standing key, or a list whose records name an order type (`type` / `orderType`).
 */
function carriesOrders(entry: unknown): boolean {
  if (Array.isArray(entry)) return entry.some((e) => isRec(e) && ORDER_TYPE_KEYS.some((k) => typeof e[k] === 'string'));
  if (!isRec(entry)) return false;
  return ORDER_LIST_KEYS.some((k) => entry[k] !== undefined) && !STANDING_KEYS.some((k) => entry[k] !== undefined);
}

/** History entries in any of the plausible layouts (#302). Throws only on a hostile getter (callers catch). */
function parseHistory(history: unknown, opts: HistoryOptions = {}): Parsed {
  if (typeof history === 'string') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(history);
    } catch {
      return { entries: [], layout: 'none', shape: 'string' };
    }
    const inner = parseHistory(parsed, opts);
    return { ...inner, layout: `json>${inner.layout}` };
  }
  if (Array.isArray(history)) {
    const entries: Array<[number, unknown]> = history.map((e, i) => {
      let n: number | undefined;
      if (isRec(e)) for (const k of NUMBER_KEYS) n ??= asInt(e[k]);
      return [n ?? i, standingOf(e)];
    });
    return { entries, layout: 'array', shape: 'array' };
  }
  if (!isRec(history)) return { entries: [], layout: 'none', shape: history === null ? 'null' : typeof history };
  for (const k of WRAPPER_KEYS) {
    const v = history[k];
    if (v === undefined) continue;
    const inner = parseHistory(v, opts);
    return { ...inner, layout: `wrapper:${k}>${inner.layout}`, shape: 'object' };
  }
  let dist: unknown;
  for (const k of DISTRIBUTION_KEYS) dist ??= history[k];
  const standings: Array<[number, unknown]> = [];
  for (const [k, v] of Object.entries(history)) {
    const m = STANDING_KEY.exec(k);
    if (m) standings.push([Number(m[1]), standingOf(v)]);
  }
  if (standings.length) {
    // Top-level `standing<N>` keys (#302), `turn<N>` beside them being orders: is standing0 the
    // start, or the board after the first turn? UNVERIFIED. A distribution standing beside them
    // decides: one on which no player holds land is the board before picks, so standing0 is the
    // start (the board after picks); one with player land is the start itself, so standing0 is one
    // turn on. Without one, the game's completed turns decide when the last N reaches them or
    // falls one short.
    const last = Math.max(...standings.map(([n]) => n));
    const t = opts.numberOfTurns;
    const offset =
      dist !== undefined
        ? playerLand(dist)
          ? 1
          : 0
        : t !== undefined && last === t - 1
          ? 1
          : 0;
    const entries: Array<[number, unknown]> = standings.map(([n, v]) => [n + offset, v]);
    if (dist !== undefined && !entries.some(([n]) => n === 0)) entries.push([0, standingOf(dist)]);
    return {
      entries,
      layout: `standing-keys${offset ? '+1' : ''}${dist !== undefined ? '+distribution' : ''}`,
      shape: 'object',
    };
  }
  // Turn-numbered keys (`turn<N>` / `<N>`): an entry that carries orders is never a board (the
  // Warlight-era `turn<N>` is the turn's orders). A distribution standing is entry 0 only when a
  // player holds land on it: a land-free one is the board before picks, never turn 1's previous board.
  const entries: Array<[number, unknown]> = [];
  for (const [k, v] of Object.entries(history)) {
    const m = /^(?:turn)?_?(\d+)$/i.exec(k);
    if (m && !carriesOrders(v)) entries.push([Number(m[1]), standingOf(v)]);
  }
  if (dist !== undefined && playerLand(dist) && !entries.some(([n]) => n === 0)) entries.push([0, standingOf(dist)]);
  return { entries, layout: 'numbered-keys', shape: 'object' };
}

/**
 * The standing after `completedTurns` turns from a raw `GetHistory` payload,
 * with owners keyed by GameFeed player id; `undefined` when it is absent or
 * unusable. An entry's number is read as the count of completed turns its
 * standing reflects (an assumption: the shape is unverified, #302). The first
 * entry of that number that parses wins. Never throws.
 */
export function boardFromHistory(
  history: unknown,
  completedTurns: number,
  players: readonly Player[],
  opts: HistoryOptions = {},
): BoardState | undefined {
  try {
    for (const [n, raw] of parseHistory(history, opts).entries) {
      if (n !== completedTurns) continue;
      const board = feedOwners(boardFromStanding(raw), players);
      if (board) return board;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** A parsed board with in-game owner ids mapped back to GameFeed player ids. */
function feedOwners(board: BoardState | undefined, players: readonly Player[]): BoardState | undefined {
  if (!board) return undefined;
  const byInGame = playersByInGameId(players);
  const feedIds = new Set(players.map((p) => p.id));
  return {
    ...board,
    territories: board.territories.map((t): TerritoryState => {
      if (t.owner.kind !== 'player' || feedIds.has(t.owner.playerId)) return t;
      const p = byInGame.get(t.owner.playerId);
      return p ? { ...t, owner: { kind: 'player', playerId: p.id } } : t;
    }),
  };
}

/**
 * Every usable standing in a raw `GetHistory` payload, ascending by entry
 * number (completed turns, as {@link boardFromHistory} reads it), owners keyed
 * by GameFeed player id. Entries that do not parse are left out; the first of
 * two entries with one number that parses wins. Never throws.
 */
export function historyBoards(
  history: unknown,
  players: readonly Player[],
  opts: HistoryOptions = {},
): Array<{ turn: number; board: BoardState }> {
  try {
    const seen = new Set<number>();
    const out: Array<{ turn: number; board: BoardState }> = [];
    for (const [turn, raw] of parseHistory(history, opts).entries) {
      if (seen.has(turn)) continue;
      const board = feedOwners(boardFromStanding(raw), players);
      if (!board) continue;
      seen.add(turn);
      out.push({ turn, board });
    }
    return out.sort((a, b) => a.turn - b.turn);
  } catch {
    return [];
  }
}

