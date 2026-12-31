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
import type { SeenDeploys, TurnBoard } from './analysis/opponents.js';
import { loggedSeenDeploys, withSeenDeploys, type SeenDeploysGame } from './seen-deploys.js';
import { playerRecordSalt } from './player-record-store.js';
import { gamesDir, loadReplay } from './replay.js';
import { readCachedOrders } from './trend.js';
import { buildGraph } from './analysis/graph.js';
import { cardVision, fogView, type VisionPlay } from './analysis/fog-view.js';
import { fogBoards, readFogHistory, wallMultipliers } from './fog-history.js';
import { exactBoards, ordersOfSent, readDecisionLog, type LoggedSent } from './decision-log.js';
export { ordersOfSent };
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readHead, readStoredText } from './packed-file.js';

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
  /**
   * #722: my card plays as this server sent them (the board cache's orders, else the decision log's), by the turn
   * played, and the turns whose plays were recorded at all (empty: none known). The history keeps no card play.
   */
  myCards: MyCardPlays;
}

/** #722: my card plays by the turn played, and the turns whose card plays were recorded. */
export interface MyCardPlays {
  /** With the target when it was recorded, for what a vision card shows (`cardVision`). */
  plays: VisionPlay[];
  turns: number[];
}

/** #722: my card plays from the board cache's orders, and from the decision log's sent orders on a turn the cache lacks (or where it kept no target). Pure. */
export function myCardPlaysOf(
  cached: ReadonlyMap<number, { cards?: readonly PlayedCard[] }>,
  logged: ReadonlyMap<number, { sent?: { cards?: readonly PlayedCard[] } }>,
): MyCardPlays {
  const byTurn = new Map<number, readonly PlayedCard[]>();
  for (const [turn, o] of cached) {
    if (!o.cards) continue;
    const left = [...(logged.get(turn)?.sent?.cards ?? [])];
    byTurn.set(
      turn,
      o.cards.map((c) => {
        const at = left.findIndex((l) => l.card === c.card);
        const [same] = at < 0 ? [] : left.splice(at, 1);
        return same && c.target === undefined && c.player === undefined && c.bonus === undefined ? same : c;
      }),
    );
  }
  for (const [turn, l] of logged) if (!byTurn.has(turn) && l.sent?.cards) byTurn.set(turn, l.sent.cards);
  const turns = [...byTurn.keys()].sort((a, b) => a - b);
  const play = (turn: number, { card, target, player, bonus }: PlayedCard): VisionPlay => ({
    turn,
    card,
    ...(target !== undefined ? { target } : {}),
    ...(player !== undefined ? { player } : {}),
    ...(bonus !== undefined ? { bonus } : {}),
  });
  return { plays: turns.flatMap((turn) => byTurn.get(turn)!.map((c) => play(turn, c))), turns };
}
type PlayedCard = Omit<VisionPlay, 'turn'>;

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
  /** #722: my card plays and the settings their durations are read from, for what they show on a rebuilt board. */
  vision?: { plays: readonly VisionPlay[]; settings: Pick<GameSettings, 'raw'> };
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
  const cached = input.history.boards.map((b) => {
    const turn = b.turn + 1;
    const cards = input.vision && cardVision({ graph, ...input.vision, players: input.history.players, turn });
    return withOrders(turn, fogView(graph, b.board, input.history.me, input.fog, allies, cards));
  });
  return { cached, boards: 'rebuilt', capturedTurns: 0 };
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

/**
 * The boards a game's decision log kept, as `playerId`, by turn, each with its sent orders, and (#1079) the deploy
 * orders in view it kept of each turn (`seen`). Never throws.
 */
async function loggedBoards(dir: string, gameId: number, playerId: number, game: SeenDeploysGame): Promise<{ boards: Map<number, { board: TurnBoard['board']; sent?: LoggedSent }>; seen: Map<number, SeenDeploys[]> }> {
  const boards = new Map<number, { board: TurnBoard['board']; sent?: LoggedSent }>();
  let seen = new Map<number, SeenDeploys[]>();
  try {
    const log = await readDecisionLog(dir, gameId, playerId);
    if (!log) return { boards, seen };
    seen = loggedSeenDeploys(log, game);
    for (const [turn, board] of exactBoards(log)) {
      const sent = log.turns[String(turn)]?.sent;
      boards.set(turn, { board, ...(sent ? { sent } : {}) });
    }
  } catch {
    // none
  }
  return { boards, seen };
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
        const v = await headerOf(join(dir, sub, n));
        const o = v as { gameId?: unknown; playerId?: unknown };
        if (o && o.gameId === id && typeof o.playerId === 'number') out.set(id, o.playerId);
      } catch {
        // unreadable: names nothing
      }
    }
  }
  return [...out].map(([gameId, playerId]) => ({ gameId, playerId }));
}

/** Bytes read from the head of a cache file for its header. */
const HEADER_BYTES = 4096;

/**
 * A per-game cache file's top-level fields before `turns` (the board cache, the outlook log and the decision log all
 * write their header first), read from the head only: the audit of 2026-12-01 found every file parsed whole for two
 * fields. The whole file is parsed when the head holds no such header (no numeric `gameId` and `playerId` before
 * `turns`). Throws when neither parses.
 */
async function headerOf(path: string): Promise<unknown> {
  const head = await readHead(path, HEADER_BYTES);
  const at = head.indexOf('"turns":');
  if (at > 0) {
    try {
      const h = JSON.parse(`${head.slice(0, at)}"turns":{}}`) as { gameId?: unknown; playerId?: unknown } | null;
      if (h && typeof h.gameId === 'number' && typeof h.playerId === 'number') return h;
    } catch {
      // not a header: read it whole
    }
  }
  return JSON.parse(await readStoredText(path));
}

async function settingsRecordIds(dir: string): Promise<number[]> {
  const names = await readdir(gamesDir(dir)).catch(() => [] as string[]);
  return names
    .filter((n) => /^\d+\.json$/.test(n))
    .map((n) => Number(n.slice(0, -5)))
    .sort((a, b) => a - b);
}

/**
 * Every finished game the data directory can score, one at a time, with what it cannot score counted into `counts`
 * as it goes (complete once the stream ends). Only the game being yielded is held: a hosted data dir keeps hundreds
 * of records, and reading them all up front held every history, map and board at once for the whole harness run.
 * Never throws.
 */
export async function* calibrationSourceStream(dir: string, counts: Pick<CalibrationSources, 'statuses' | 'skipped'>): AsyncGenerator<CalibrationInput> {
  const salt = await playerRecordSalt(dir).catch(() => undefined);
  // The settings records by the record path they would match: the game id only, its replay read again when scored.
  const byPath = new Map<string, number>();
  for (const id of await settingsRecordIds(dir)) {
    const replay = await loadReplay(dir, id);
    if (!salt || !replay || replay.playerId === undefined) {
      count(counts.statuses, 'missing');
      continue;
    }
    byPath.set(finishedPath(dir, salt, replay.playerId, id), id);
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
      count(counts.statuses, rec);
      continue;
    }
    count(counts.statuses, rec.status);
    if (rec.status !== 'captured') continue;
    const replayId = byPath.get(path);
    const replay = replayId !== undefined ? await loadReplay(dir, replayId) : undefined;
    const matched = replay ? historyOfRecord(rec, salt!, [replay.playerId!, ...replay.game.players.map((p) => p.id)]) : undefined;
    const history = matched && typeof matched === 'object' ? matched : anonymousHistoryOfRecord(rec);
    if (typeof history === 'string') {
      count(counts.skipped, 'captured-without-boards');
      continue;
    }
    const fromReplay = matched !== undefined && typeof matched === 'object';
    const settings = fromReplay ? replay!.settings : rec.settings ? normalizeSettings(rec.settings) : undefined;
    if (!settings) {
      count(counts.skipped, 'no-settings');
      continue;
    }
    const mapId = rec.mapId ?? settings.mapId;
    const map = (fromReplay ? replay!.map : undefined) ?? (mapId !== undefined ? await readStoredMap(dir, mapId, { maxAgeMs: Number.POSITIVE_INFINITY }) : undefined);
    if (!map) {
      count(counts.skipped, 'no-map');
      continue;
    }
    const mine = fromReplay && replay!.playerId === history.me;
    const fromCache: TurnBoard[] = mine
      ? replay!.boards.map((b) => {
          const o = replay!.orders.get(b.turn);
          return { turn: b.turn, board: b.board, ...(o ? { orders: o } : {}) };
        })
      : [];
    const { boards: logged, seen: seenDeploys } = mine
      ? await loggedBoards(dir, replay!.game.id, replay!.playerId!, { settings, players: replay!.game.players, map })
      : { boards: new Map<number, { board: TurnBoard['board']; sent?: LoggedSent }>(), seen: new Map<number, SeenDeploys[]>() };
    const { boards: seenCached, loggedTurns } = mine ? seenBoards(fromCache, logged, history) : { boards: fromCache, loggedTurns: 0 };
    const recovered = fromReplay ? undefined : named.get(path);
    const gameId = fromReplay ? replay!.game.id : recovered?.gameId;
    // #568: the fogged view captured while the game was played (real ids: only with the settings record's players).
    const fog = fromReplay && replay!.playerId === history.me ? await readFogHistory(dir, replay!.game.id, replay!.playerId!) : undefined;
    const myCards = mine ? myCardPlaysOf(replay!.orders, logged) : { plays: [], turns: [] };
    const { cached: own, boards, capturedTurns } = boardsFor({
      cached: seenCached,
      // The capture's replay restarts from a logged board after a turn it did not ask (GetTurns is asked only for gaps).
      captured: fog ? fogBoards(fog, replay!.game.players, wallMultipliers(settings.raw), new Map([...logged].map(([t, l]) => [t, l.board]))) : [],
      history,
      map,
      fog: settings.fog,
      vision: { plays: myCards.plays, settings },
    });
    // #1079: as the live tracker reads them, whichever source a turn's board came from.
    const cached = withSeenDeploys(own, seenDeploys);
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
    yield { source: fromReplay ? 'settings-record' : 'record-only', history, settings, map, cached, boards, capturedTurns, loggedTurns, opening, myCards };
  }
  // A settings record whose game has no record: its pass has not run (or the record was pruned).
  for (const path of byPath.keys()) if (!seen.has(path)) count(counts.statuses, 'missing');
}

/** Every finished game the data directory can score, and what it cannot, all at once. Never throws. */
export async function calibrationSources(dir: string): Promise<CalibrationSources> {
  const out: CalibrationSources = { inputs: [], statuses: {}, skipped: {} };
  for await (const input of calibrationSourceStream(dir, out)) out.inputs.push(input);
  return out;
}
