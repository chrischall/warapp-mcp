// A finished game's GameFeed history read once into one index (a history can be 31 MB): the order walkers
// (history-orders.ts, end-game-stats.ts) and the boards (src/trend.ts `historyBoards`) all read from it, so the
// end-of-game pass unwraps the history, finds its `turn<N>` entries and parses its boards once instead of once per
// reader.
//
// One numbering (docs/WARAPP-API.md, VERIFIED 2026-12-01): `standing<N>` is the board after N completed turns and
// `turn<N>` holds the orders of turn N + 1, played on `standing<N>` and leading to `standing<N+1>`. So the orders of
// turn T start on board T − 1 (`boards` by completed turns), whose raw entry is `standingAt(T − 1)`.
//
// Pure; never throws. Built lazily where it costs: the boards are parsed on first use.
import type { Player } from '../normalize.js';
import { playersByInGameId } from '../live.js';
import { isRecord } from '../scalars.js';
import { readHistoryBoards, type HistoryBoardsRead, type HistoryOptions } from '../trend.js';
import type { BoardState } from '../board.js';

const BRAND: unique symbol = Symbol('warapp.historyIndex');

/** One `turn<N>` entry whose orders read as a list: the orders of turn `n + 1` played, raw. */
export interface HistoryTurn {
  /** `N` of `turn<N>`. */
  n: number;
  /** The key it came under (`turn3`, `turn_3`, …). */
  key: string;
  orders: unknown[];
}

export interface HistoryIndex {
  readonly [BRAND]: true;
  /** The history object the orders were read from (a `history` / `History` wrapper opened); `undefined` when none. */
  readonly root: Record<string, unknown> | undefined;
  /** Every `turn<N>` entry with an order list, in the history's key order (two keys for one N both kept). */
  readonly turns: readonly HistoryTurn[];
  /** The same, by `n` ascending (stable: key order within one `n`). */
  readonly sorted: readonly HistoryTurn[];
  /** The players the index was built for. */
  readonly players: readonly Pick<Player, 'id'>[];
  /** In-game id → the player (`playersByInGameId`). */
  readonly byInGame: ReadonlyMap<number, Pick<Player, 'id'>>;
  /** The GameFeed ids of the players. */
  readonly feedIds: ReadonlySet<number>;
  /** A player's in-game id (the first the map gives), by GameFeed id. */
  inGameOf(feedId: number): number | undefined;
  /** A raw owner id read as a GameFeed id: itself when a player's, else the player with that in-game id. */
  feedIdOf(n: number): number | undefined;
  /** The raw `standing<n>` (else `standing_<n>`) of the history object: the board turn `n + 1` was played on. */
  standingAt(n: number): unknown;
  /** The boards, entries and layout (parsed on first use, then kept). */
  readonly read: HistoryBoardsRead;
  /** The boards by completed turns, ascending (`historyBoards`). */
  readonly boards: HistoryBoardsRead['boards'];
  /** The same boards by completed turns. */
  readonly boardsByTurn: ReadonlyMap<number, BoardState>;
}

/** Whether `v` is a {@link HistoryIndex}. */
export const isHistoryIndex = (v: unknown): v is HistoryIndex => typeof v === 'object' && v !== null && (v as { [BRAND]?: unknown })[BRAND] === true;

const TURN_KEY = /^turn_?(\d+)$/i;

/**
 * Index a raw GameFeed history (the gathered `standing<N>` / `turn<N>` object, or a `history` wrapper of it) for
 * `players`. `opts` is what {@link readHistoryBoards} takes. Never throws: what reads before a failure stands.
 */
export function historyIndex(history: unknown, players: readonly Pick<Player, 'id'>[], opts: HistoryOptions = {}): HistoryIndex {
  let root: Record<string, unknown> | undefined;
  const turns: HistoryTurn[] = [];
  let byInGame: Map<number, Pick<Player, 'id'>> = new Map();
  const inGame = new Map<number, number>();
  try {
    byInGame = playersByInGameId(players as Player[]);
    for (const [g, p] of byInGame) if (!inGame.has(p.id)) inGame.set(p.id, g);
  } catch {
    // no in-game ids
  }
  const feedIds = new Set(players.map((p) => p.id));
  try {
    if (isRecord(history)) {
      root = ['history', 'History'].map((k) => history[k]).find(isRecord) ?? history;
      for (const key of Object.keys(root)) {
        const m = TURN_KEY.exec(key);
        if (!m) continue;
        const t = root[key];
        const orders = isRecord(t) ? t.orders : Array.isArray(t) ? t : undefined;
        if (Array.isArray(orders)) turns.push({ n: Number(m[1]), key, orders });
      }
    }
  } catch {
    // what read so far
  }
  const sorted = [...turns].sort((a, b) => a.n - b.n);
  let read: HistoryBoardsRead | undefined;
  let byTurn: Map<number, BoardState> | undefined;
  const readOnce = () => {
    read ??= readHistoryBoards(history, players as Player[], opts);
    return read;
  };
  return {
    [BRAND]: true,
    root,
    turns,
    sorted,
    players,
    byInGame,
    feedIds,
    inGameOf: (id) => inGame.get(id),
    feedIdOf: (n) => (feedIds.has(n) ? n : byInGame.get(n)?.id),
    standingAt: (n) => {
      if (!root) return undefined;
      try {
        return root[`standing${n}`] ?? root[`standing_${n}`];
      } catch {
        return undefined;
      }
    },
    get read() {
      return readOnce();
    },
    get boards() {
      return readOnce().boards;
    },
    get boardsByTurn() {
      byTurn ??= new Map(readOnce().boards.map((b) => [b.turn, b.board]));
      return byTurn;
    },
  };
}

/** `history` itself when it is an index, else the index of it for `players`. */
export const asHistoryIndex = (history: unknown, players: readonly Pick<Player, 'id'>[], opts: HistoryOptions = {}): HistoryIndex =>
  isHistoryIndex(history) ? history : historyIndex(history, players, opts);
