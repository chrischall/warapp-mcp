// What the calibration harness (#318, scripts/calibrate.mjs) scores, read from the data directory alone:
// the end-of-game records (src/finished-store.ts), each the one history read its game had (P2). No
// request is ever made here. A record is matched to its game's settings record (src/replay.ts) when that
// is still kept: the ids put back by matching keys (`historyOfRecord`), the stored map, and my cached
// boards and orders, which the calibration (a) needs. A record whose settings record aged out (the
// newest 200 kept, 60 days) is read on its own: its own settings shape, the stored map by its map id,
// the players labelled by position (`anonymousHistoryOfRecord`, a key is never reversed) and no cached
// boards (they are found by game id, which the record does not hold), so it feeds the opening
// benchmark (b) only. #503: such a record's game id is recovered where a local per-game cache (boards,
// outlook or decision log, each naming its game and player) still names it, by recomputing the record
// path; with the record's outlook, outcome and failed attacks it gives the opening benchmark's era and
// flags (`OpeningFacts`). What could not be scored is counted by reason; the harness prints it. Never throws.
import type { GameMap, GameSettings } from './normalize.js';
import { normalizeSettings } from './normalize.js';
import { anonymousHistoryOfRecord, finishedPath, historyOfRecord, listFinishedRecords, readFinishedRecord, type RecordHistory } from './finished-store.js';
import { readStoredMap } from './map-store.js';
import type { TurnBoard } from './analysis/opponents.js';
import { playerRecordSalt } from './player-record-store.js';
import { gamesDir, loadReplay } from './replay.js';
import { readCachedOrders } from './trend.js';
import { buildGraph } from './analysis/graph.js';
import { fogView } from './analysis/fog-view.js';
import { fogBoards, readFogHistory, wallMultipliers } from './fog-history.js';
import { decodeBoards, readDecisionLog, type LoggedSent } from './decision-log.js';
import type { MyOrders } from './analysis/opponents.js';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** One finished game to score. */
export interface CalibrationInput {
  /** `settings-record`: matched to the game's settings record; `record-only`: read on its own. */
  source: 'settings-record' | 'record-only';
  history: RecordHistory;
  settings: GameSettings;
  /** The stored map (base values; the settings' overrides are applied by the caller). */
  map: GameMap;
  /**
   * My boards with the orders this server sent: cached while it played, the turns the cache lacks filled from the fogged
   * view captured while the game was played (#568, exact), or — with none of either — rebuilt from the history under the
   * fog rule (#568, an approximation).
   */
  cached: TurnBoard[];
  /** #568: where `cached` came from: `cache` (what this server saw), `cache+capture`, `capture`, or `rebuilt`. */
  boards: BoardsBasis;
  /** #568: the turns the captured fogged view gave (0 unless `boards` names it). */
  capturedTurns: number;
  /** The turns the decision log's boards added to the board cache's (the cache keeps the newest ten only). */
  loggedTurns: number;
  /** #503: what the opening benchmark's era and flags read. */
  opening: OpeningFacts;
}

/** #568: where a game's boards came from. */
export type BoardsBasis = 'cache' | 'cache+capture' | 'capture' | 'rebuilt' | 'none';

/**
 * #568: `cached` with the turns it lacks taken from the fogged view captured while the game was played (exact), and,
 * with no board at all, the history's boards seen through the fog rule (`fogView`; an approximation). Pure.
 */
export function boardsFor(input: {
  cached: TurnBoard[];
  captured: { turn: number; board: TurnBoard['board'] }[];
  history: RecordHistory;
  map: GameMap;
  fog: string | undefined;
}): { cached: TurnBoard[]; boards: BoardsBasis; capturedTurns: number } {
  const have = new Set(input.cached.map((b) => b.turn));
  const lastTruth = Math.max(-1, ...input.history.boards.map((b) => b.turn));
  // A captured board for turn T is my view of history board T − 1: none past the history's end.
  const fill = input.captured.filter((b) => !have.has(b.turn) && b.turn - 1 <= lastTruth);
  // My orders from the history ride on a board this server did not cache, as the cache keeps them: the tracker
  // measures opponents' deploys with them, and reads them low without (#568: 0.71× the seen boards in 1v1).
  const withOrders = (turn: number, board: TurnBoard['board']): TurnBoard => {
    const orders = input.history.orders?.get(turn);
    return { turn, board, ...(orders ? { orders } : {}) };
  };
  if (fill.length) {
    const cached = [...input.cached, ...fill.map((b) => withOrders(b.turn, b.board))].sort((a, b) => a.turn - b.turn);
    return { cached, boards: input.cached.length ? 'cache+capture' : 'capture', capturedTurns: fill.length };
  }
  if (input.cached.length) return { cached: input.cached, boards: 'cache', capturedTurns: 0 };
  if (!input.history.boards.length) return { cached: [], boards: 'none', capturedTurns: 0 };
  const graph = buildGraph(input.map);
  const me = input.history.players.find((p) => p.id === input.history.me);
  const allies = new Set(
    input.history.players.filter((p) => p.id !== input.history.me && typeof me?.team === 'number' && me.team >= 0 && p.team === me.team).map((p) => p.id),
  );
  const cached = input.history.boards.map((b) => withOrders(b.turn + 1, fogView(graph, b.board, input.history.me, input.fog, allies)));
  return { cached, boards: 'rebuilt', capturedTurns: 0 };
}

/** The moves the board cache keeps of what was sent (`myOrdersOf`, src/tools/turn.ts): no percentage, no Transfer or Attack Only. */
export function ordersOfSent(sent: LoggedSent): MyOrders {
  return {
    deploys: sent.deploys.map((d) => ({ territoryId: d.territoryId, armies: d.armies })),
    moves: sent.moves.filter((m) => !m.percent && !m.mode).map((m) => ({ from: m.from, to: m.to, armies: m.armies, ...(m.commander ? { commander: true as const } : {}) })),
  };
}

/**
 * My boards as this server saw them: the board cache's (the newest ten turns, with the orders it sent), every other
 * turn the decision log kept a board for (planned or observed; with its `sent` orders), and on a board with no orders
 * my orders from the history (#568: the tracker reads opponents low without them; a turn submitted by hand has none
 * cached). Pure.
 */
export function seenBoards(cached: readonly TurnBoard[], logged: ReadonlyMap<number, { board: TurnBoard['board']; sent?: LoggedSent }>, history: Pick<RecordHistory, 'orders'>): { boards: TurnBoard[]; loggedTurns: number } {
  const byTurn = new Map(cached.map((b) => [b.turn, b] as const));
  let loggedTurns = 0;
  for (const [turn, l] of logged) {
    if (byTurn.has(turn)) continue;
    byTurn.set(turn, { turn, board: l.board, ...(l.sent ? { orders: ordersOfSent(l.sent) } : {}) });
    loggedTurns++;
  }
  const boards = [...byTurn.values()]
    .map((b) => {
      if (b.orders) return b;
      const o = history.orders?.get(b.turn);
      return o ? { ...b, orders: o } : b;
    })
    .sort((a, b) => a.turn - b.turn);
  return { boards, loggedTurns };
}

/** The boards a game's decision log kept, as `playerId`, by turn, each with its sent orders. Never throws. */
async function loggedBoards(dir: string, gameId: number, playerId: number): Promise<Map<number, { board: TurnBoard['board']; sent?: LoggedSent }>> {
  const out = new Map<number, { board: TurnBoard['board']; sent?: LoggedSent }>();
  try {
    const log = await readDecisionLog(dir, gameId, playerId);
    if (!log) return out;
    for (const [turn, board] of decodeBoards(log)) {
      const sent = log.turns[String(turn)]?.sent;
      out.set(turn, { board, ...(sent ? { sent } : {}) });
    }
  } catch {
    // none
  }
  return out;
}

/** #503: a finished game's facts for the opening benchmark's era split and flags. */
export interface OpeningFacts {
  /** From its settings record, or recovered from a local per-game cache; absent when nothing local names it. */
  gameId?: number;
  /** The record keeps an outlook line: this server planned the game. */
  planned: boolean;
  /** My seat was booted: the turn being played when it left; else `null`. */
  bootedTurn: number | null;
  /** Turns with a failed attack of mine the record kept. */
  failedAttackTurns: number[];
  /** Turns this server's cached orders cover. */
  sentTurns: number[];
}

/** Why a captured record was not scored. */
export type SkipReason = 'no-settings' | 'no-map' | 'captured-without-boards';

export interface CalibrationSources {
  inputs: CalibrationInput[];
  /** Records by status (`unreadable` included), plus `missing`: settings records with no record yet. */
  statuses: Record<string, number>;
  /** Captured records left out, by reason. */
  skipped: Partial<Record<SkipReason, number>>;
}

const count = (o: Record<string, number>, k: string) => {
  o[k] = (o[k] ?? 0) + 1;
};

/** Every (game, player) a local per-game cache names: boards, outlook and decision logs. Never throws. */
async function cachedGames(dir: string): Promise<{ gameId: number; playerId: number }[]> {
  const out = new Map<number, number>();
  for (const sub of ['boards', 'outlook', 'decisions']) {
    const names = await readdir(join(dir, sub)).catch(() => [] as string[]);
    for (const n of names.filter((x) => /^\d+\.json$/.test(x)).sort()) {
      const id = Number(n.slice(0, -5));
      if (out.has(id)) continue;
      try {
        const v: unknown = JSON.parse(await readFile(join(dir, sub, n), 'utf8'));
        const o = v as { gameId?: unknown; playerId?: unknown };
        if (o && o.gameId === id && typeof o.playerId === 'number') out.set(id, o.playerId);
      } catch {
        // unreadable: names nothing
      }
    }
  }
  return [...out].map(([gameId, playerId]) => ({ gameId, playerId }));
}

async function settingsRecordIds(dir: string): Promise<number[]> {
  const names = await readdir(gamesDir(dir)).catch(() => [] as string[]);
  return names
    .filter((n) => /^\d+\.json$/.test(n))
    .map((n) => Number(n.slice(0, -5)))
    .sort((a, b) => a - b);
}

/** Every finished game the data directory can score, and what it cannot. Never throws. */
export async function calibrationSources(dir: string): Promise<CalibrationSources> {
  const out: CalibrationSources = { inputs: [], statuses: {}, skipped: {} };
  const salt = await playerRecordSalt(dir).catch(() => undefined);
  // The settings records by the record path they would match.
  const byPath = new Map<string, NonNullable<Awaited<ReturnType<typeof loadReplay>>>>();
  for (const id of await settingsRecordIds(dir)) {
    const replay = await loadReplay(dir, id);
    if (!salt || !replay || replay.playerId === undefined) {
      count(out.statuses, 'missing');
      continue;
    }
    byPath.set(finishedPath(dir, salt, replay.playerId, id), replay);
  }
  const paths = salt ? await listFinishedRecords(dir) : [];
  // #503: the game ids local caches still name, by the record path they would match.
  const named = new Map<string, { gameId: number; playerId: number }>();
  if (salt && paths.length) for (const c of await cachedGames(dir)) named.set(finishedPath(dir, salt, c.playerId, c.gameId), c);
  const seen = new Set<string>();
  for (const path of paths) {
    seen.add(path);
    const rec = await readFinishedRecord(path);
    if (typeof rec === 'string') {
      count(out.statuses, rec);
      continue;
    }
    count(out.statuses, rec.status);
    if (rec.status !== 'captured') continue;
    const replay = byPath.get(path);
    const matched = replay ? historyOfRecord(rec, salt!, [replay.playerId!, ...replay.game.players.map((p) => p.id)]) : undefined;
    const history = matched && typeof matched === 'object' ? matched : anonymousHistoryOfRecord(rec);
    if (typeof history === 'string') {
      count(out.skipped, 'captured-without-boards');
      continue;
    }
    const fromReplay = matched !== undefined && typeof matched === 'object';
    const settings = fromReplay ? replay!.settings : rec.settings ? normalizeSettings(rec.settings) : undefined;
    if (!settings) {
      count(out.skipped, 'no-settings');
      continue;
    }
    const mapId = rec.mapId ?? settings.mapId;
    const map = (fromReplay ? replay!.map : undefined) ?? (mapId !== undefined ? await readStoredMap(dir, mapId, { maxAgeMs: Number.POSITIVE_INFINITY }) : undefined);
    if (!map) {
      count(out.skipped, 'no-map');
      continue;
    }
    const mine = fromReplay && replay!.playerId === history.me;
    const fromCache: TurnBoard[] = mine
      ? replay!.boards.map((b) => {
          const o = replay!.orders.get(b.turn);
          return { turn: b.turn, board: b.board, ...(o ? { orders: o } : {}) };
        })
      : [];
    const { boards: seenCached, loggedTurns } = mine
      ? seenBoards(fromCache, await loggedBoards(dir, replay!.game.id, replay!.playerId!), history)
      : { boards: fromCache, loggedTurns: 0 };
    const recovered = fromReplay ? undefined : named.get(path);
    const gameId = fromReplay ? replay!.game.id : recovered?.gameId;
    // #568: the fogged view captured while the game was played (real ids: only with the settings record's players).
    const fog = fromReplay && replay!.playerId === history.me ? await readFogHistory(dir, replay!.game.id, replay!.playerId!) : undefined;
    const { cached, boards, capturedTurns } = boardsFor({
      cached: seenCached,
      captured: fog ? fogBoards(fog, replay!.game.players, wallMultipliers(settings.raw)) : [],
      history,
      map,
      fog: settings.fog,
    });
    const sentTurns = fromCache.length
      ? fromCache.flatMap((b) => (b.orders ? [b.turn] : []))
      : recovered
        ? [...(await readCachedOrders(dir, recovered.gameId, recovered.playerId)).keys()]
        : [];
    const opening: OpeningFacts = {
      ...(gameId !== undefined ? { gameId } : {}),
      planned: rec.outlook !== undefined,
      bootedTurn: rec.outcome?.result === 'booted' ? (rec.outcome.leftTurn ?? rec.outcome.outTurn ?? null) : null,
      failedAttackTurns: [...new Set((rec.failedAttacks ?? []).map((f) => f.turn))].sort((a, b) => a - b),
      sentTurns: [...new Set(sentTurns)].sort((a, b) => a - b),
    };
    out.inputs.push({ source: fromReplay ? 'settings-record' : 'record-only', history, settings, map, cached, boards, capturedTurns, loggedTurns, opening });
  }
  // A settings record whose game has no record: its pass has not run (or the record was pruned).
  for (const path of byPath.keys()) if (!seen.has(path)) count(out.statuses, 'missing');
  return out;
}
