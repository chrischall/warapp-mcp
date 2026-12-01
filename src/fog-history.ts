// #568 (owner decision 2026-12-01): my fogged view of every turn of a game, captured while it is played. war.app's
// history slider (`GetTurns`, method 83) answers, for a game in play, the starting board as I saw it and each resolved
// turn's visible orders, every one carrying the territory standings it changed or revealed for me (the base order's
// standing updates), which the client replays to show any past turn. Once the game ends war.app lifts the fog (a
// finished game's GetTurns shows every territory `Visible`), so this view can only be kept while the game is played.
// The board cache keeps the newest ten turns this server planned; this keeps every turn, so the calibration harness can
// replay the tracker over the whole game. Ids and counts only, by in-game id as war.app sends them; never a name.
// 0600 in a 0700 directory, written atomically under the path lock. Never throws.
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BoardState, TerritoryState } from './board.js';
import { inGameOf } from './live.js';
import type { Player } from './normalize.js';
import { withPathLock } from './path-lock.js';
import { fields, isObj, type DecodedRecord } from './protocol/decoded.js';
import { decodeOrder } from './team-orders.js';
import { roundHalfDown } from './analysis/turn-sim.js';

/** One territory as I saw it: id, fog level (1 mine, 2 visible, 3 owner only, 4 fogged), owner (in-game id; 0 neutral; below 0 hidden or unpicked), armies (`null` hidden). */
export type FogCell = [territory: number, fog: number, owner: number, armies: number | null];
/**
 * A visible deploy: `['d', territory, armies]`. A deploy order carries no standing update (the client adds its armies
 * itself); an order's update after it is absolute and already counts it, so it matters only where no later order
 * touches the territory (live 2026-12-01: 1 on a territory the replay left at 0).
 */
export type FogDeploy = ['d', territory: number, armies: number];
/**
 * A card play that changes the board with no standing update of its own (live 2026-12-01, a Westeros turn): an Airlift
 * `['a', from, to, armies]` (its result's armies), a Blockade `['b', territory]`, an Emergency Blockade
 * `['e', territory]` (the territory turns neutral at its armies × the game's MultiplyAmount, rounded half down), a Bomb
 * `['h', territory]` (halved, rounded down; the bundle's rule).
 */
export type FogCard = ['a', from: number, to: number, armies: number] | ['b' | 'e' | 'h', territory: number];
export type FogEntry = FogCell | FogDeploy | FogCard;

export interface FogHistory {
  version: 1;
  gameId: number;
  /** My GameFeed id. */
  playerId: number;
  /** The board before the first turn (after the picks), as I saw it. */
  start: FogCell[];
  /** Per turn played (1-based), its visible deploys and the standings its visible orders changed or revealed, in the order they ran. */
  turns: Record<string, FogEntry[]>;
}

export const FOG_HISTORY_VERSION = 1;
/** Games kept at most (the least recently written dropped). */
export const MAX_FOG_HISTORIES = 200;
/** Turns one capture asks for at most (the client asks 1,000; a turn's updates are small). */
export const FOG_CAPTURE_TURNS = 200;

export const fogHistoryDir = (dir: string) => join(dir, 'fog-history');
export const fogHistoryPath = (dir: string, gameId: number, playerId: number) => join(fogHistoryDir(dir), `${gameId}-${playerId}.json`);

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const TERRITORY_STANDING = /\.TerritoryStanding$/;
const ARMIES = /\.Armies$/;
const GAME_TURN = /\.GameTurn$/;
const GAME_STANDING = /\.GameStanding$/;

/** A TerritoryStanding record (read order: fog level, territory, Armies, owner, then an optional dict) as a cell. */
export function cellOf(v: unknown): FogCell | undefined {
  if (!isObj(v) || typeof v.$type !== 'string' || !TERRITORY_STANDING.test(v.$type)) return undefined;
  const [fog, territory, armies, owner] = fields(v);
  const level = isInt(fog) ? fog : isObj(fog) ? fields(fog).find(isInt) : undefined;
  if (level === undefined || !isInt(territory) || !isInt(owner) || !isObj(armies) || typeof armies.$type !== 'string' || !ARMIES.test(armies.$type)) return undefined;
  // Armies: a "fogged" flag, then the count (then the special units).
  const af = fields(armies);
  const hidden = af.find((x) => typeof x === 'boolean') === true;
  const count = af.find(isInt);
  return [territory, level, owner, hidden || count === undefined ? null : count];
}

/** The territories of a GameStanding record: its dict of territory → TerritoryStanding (read as pairs or a Map). */
function standingCells(s: DecodedRecord): FogCell[] {
  const out: FogCell[] = [];
  for (const f of fields(s)) {
    const entries = f instanceof Map ? [...f.entries()] : Array.isArray(f) ? f : [];
    for (const e of entries) {
      const v = Array.isArray(e) ? e[1] : e;
      const c = cellOf(v);
      if (c) out.push(c);
    }
    if (out.length) break;
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/**
 * A decoded GetTurnsReturn as what to keep: the starting board (the last standing it sends: the client takes it as
 * turn 0's), and per turn (1-based) the standing updates of its orders, in order. `undefined` when it is not one.
 */
export function readTurnsReturn(ret: unknown): { start?: FogCell[]; turns: Record<string, FogEntry[]>; orders: Record<string, DecodedRecord[]> } | undefined {
  if (!isObj(ret)) return undefined;
  const lists = fields(ret).filter((v): v is unknown[] => Array.isArray(v));
  const standings = lists.flat().filter((v): v is DecodedRecord => isObj(v) && typeof v.$type === 'string' && GAME_STANDING.test(v.$type));
  const gameTurns = lists.flat().filter((v): v is DecodedRecord => isObj(v) && typeof v.$type === 'string' && GAME_TURN.test(v.$type));
  if (!standings.length && !gameTurns.length) return undefined;
  const turns: Record<string, FogEntry[]> = {};
  // Data audit 2026-12-01: each turn's orders as decoded, for the caller to keep as that turn's visible orders.
  const kept: Record<string, DecodedRecord[]> = {};
  for (const t of gameTurns) {
    const own = fields(t);
    const index = own.find(isInt);
    const orders = own.filter((v): v is unknown[] => Array.isArray(v)).at(-1) ?? [];
    if (index === undefined) continue;
    const cells: FogEntry[] = [];
    for (const o of orders) {
      if (!isObj(o)) continue;
      const d = decodeOrder(o);
      if (d?.kind === 'deploy') {
        cells.push(['d', d.territoryId, d.armies]);
        continue;
      }
      const card = cardEntry(o);
      if (card) {
        cells.push(card);
        continue;
      }
      // The base order's standing updates: its last list of TerritoryStanding records.
      for (const f of fields(o)) if (Array.isArray(f)) for (const x of f) { const c = cellOf(x); if (c) cells.push(c); }
    }
    turns[String(index + 1)] = cells;
    kept[String(index + 1)] = orders.filter((o): o is DecodedRecord => isObj(o));
  }
  const start = standings.length ? standingCells(standings.at(-1)!) : undefined;
  return { ...(start?.length ? { start } : {}), turns, orders: kept };
}

const CARD_PLAY = /\.GameOrderPlayCard(Airlift|Blockade|Abandon|Bomb)$/;

/** A board-changing card play with no standing update of its own, as an entry; `undefined` for any other order. */
function cardEntry(o: DecodedRecord): FogCard | undefined {
  const m = typeof o.$type === 'string' ? CARD_PLAY.exec(o.$type) : null;
  if (!m) return undefined;
  const f = fields(o);
  // The order's own fields come before its card GUID (a string), then the base's player.
  const guid = f.findIndex((v) => typeof v === 'string');
  const own = guid >= 0 ? f.slice(0, guid) : f;
  const ints = own.filter(isInt);
  if (m[1] === 'Airlift') {
    // Requested Armies, from, a flag, to; the result's first Armies is what flew.
    const result = f.find((v): v is DecodedRecord => isObj(v) && typeof v.$type === 'string' && /AirliftResult$/.test(v.$type));
    const flew = result ? fields(result).find((v): v is DecodedRecord => isObj(v) && typeof v.$type === 'string' && ARMIES.test(v.$type)) : undefined;
    const n = flew ? fields(flew).find(isInt) : undefined;
    return ints.length >= 2 && n !== undefined ? ['a', ints[0]!, ints.at(-1)!, n] : undefined;
  }
  if (!ints.length) return undefined;
  return [m[1] === 'Blockade' ? 'b' : m[1] === 'Abandon' ? 'e' : 'h', ints[0]!];
}

/** The game's wall multipliers, from the settings' card rules: `BlockadeCard` / `EmergencyBlockadeCard` `MultiplyAmount`. */
export function wallMultipliers(raw: Record<string, unknown> | undefined): { blockade?: number; abandon?: number } {
  const of = (key: string) => {
    const r = raw?.[key];
    const m = typeof r === 'object' && r !== null ? Number((r as Record<string, unknown>).MultiplyAmount) : Number.NaN;
    return Number.isFinite(m) && m > 0 ? m : undefined;
  };
  const blockade = of('BlockadeCard');
  const abandon = of('EmergencyBlockadeCard');
  return { ...(blockade !== undefined ? { blockade } : {}), ...(abandon !== undefined ? { abandon } : {}) };
}

/** Every turn's board as I saw it: the start for turn 1, then each turn's updates applied for the next. Pure. */
export function fogBoards(
  h: Pick<FogHistory, 'start' | 'turns'>,
  players: readonly Pick<Player, 'id'>[],
  walls: { blockade?: number; abandon?: number } = {},
  seeds: ReadonlyMap<number, BoardState> = new Map(),
): { turn: number; board: BoardState }[] {
  const byInGame = new Map<number, number>();
  const toInGame = new Map<number, number>();
  for (const p of players) {
    const g = inGameOf(p as Player);
    if (g !== undefined) {
      byInGame.set(g, p.id);
      toInGame.set(p.id, g);
    }
  }
  let cur: Map<number, FogCell> | undefined = new Map(h.start.map((c) => [c[0], c] as const));
  const out: { turn: number; board: BoardState }[] = [];
  const snapshot = (turn: number) =>
    cur && out.push({ turn, board: { source: 'browser', verified: true, territories: [...cur.values()].sort((a, b) => a[0] - b[0]).map((c) => stateOf(c, byInGame)) } });
  snapshot(1);
  const numbers = Object.keys(h.turns).map(Number).filter((n) => n >= 1).sort((a, b) => a - b);
  for (let n = 1; n <= (numbers.at(-1) ?? 0); n++) {
    const updates = h.turns[String(n)];
    // A gap (data audit 2026-12-01: GetTurns is asked only for turns the decision log has no board for): the replay
    // stops, and starts again from a logged board of a later turn (`seeds`, my exact view), never guessing between.
    if (!updates) {
      cur = undefined;
      continue;
    }
    if (!cur) {
      const seed = seeds.get(n);
      if (!seed) continue;
      cur = new Map(seed.territories.map((t) => [t.territoryId, cellFrom(t, toInGame)] as const));
    }
    const board = cur;
    const add = (t: number, n: number) => {
      const was = board.get(t);
      if (was && was[3] !== null) board.set(t, [was[0], was[1], was[2], Math.max(0, was[3] + n)]);
    };
    const wall = (t: number, m: number | undefined) => {
      const was = board.get(t);
      // The multiplier unknown: neutral, its armies unknown.
      if (was) board.set(t, [was[0], was[1], 0, was[3] === null || m === undefined ? null : roundHalfDown(was[3] * m)]);
    };
    for (const c of updates) {
      if (c[0] === 'd') add(c[1], c[2]);
      else if (c[0] === 'a') {
        add(c[1], -c[3]);
        add(c[2], c[3]);
      } else if (c[0] === 'b') wall(c[1], walls.blockade);
      else if (c[0] === 'e') wall(c[1], walls.abandon);
      else if (c[0] === 'h') {
        const was = board.get(c[1]);
        if (was && was[3] !== null) board.set(c[1], [was[0], was[1], was[2], Math.floor(was[3] / 2)]);
      } else if (typeof c[0] === 'number') board.set(c[0], c as FogCell);
    }
    snapshot(n + 1);
  }
  return out;
}

const FOG_NAMES: Readonly<Record<number, string>> = { 1: 'You', 2: 'Visible', 3: 'OwnerOnly', 4: 'Fogged' };
const FOG_CODES: Readonly<Record<string, number>> = { You: 1, Visible: 2, OwnerOnly: 3, Fogged: 4 };

/** A board's territory (GameFeed ids) as a cell (in-game ids): the inverse of {@link stateOf}. */
function cellFrom(t: TerritoryState, toInGame: ReadonlyMap<number, number>): FogCell {
  const fog = FOG_CODES[t.fogLevel ?? 'Visible'] ?? 2;
  const owner = t.owner.kind === 'neutral' ? 0 : t.owner.kind === 'player' ? (toInGame.get(t.owner.playerId) ?? -1) : -1;
  return [t.territoryId, fog, owner, t.armies];
}

function stateOf([territoryId, fog, owner, armies]: FogCell, byInGame: ReadonlyMap<number, number>): TerritoryState {
  const fogLevel = FOG_NAMES[fog] ?? String(fog);
  if (fog >= 4) return { territoryId, owner: { kind: 'unknown' }, armies: null, fogLevel };
  const o: TerritoryState['owner'] =
    owner === 0 ? { kind: 'neutral' } : owner > 0 && byInGame.has(owner) ? { kind: 'player', playerId: byInGame.get(owner)! } : { kind: 'unknown' };
  return { territoryId, owner: o, armies: fog >= 3 ? null : armies, fogLevel };
}

export async function readFogHistory(dir: string, gameId: number, playerId: number): Promise<FogHistory | undefined> {
  try {
    const v = JSON.parse(await readFile(fogHistoryPath(dir, gameId, playerId), 'utf8')) as FogHistory;
    return v && v.version === FOG_HISTORY_VERSION && v.gameId === gameId && v.playerId === playerId && Array.isArray(v.start) && v.turns && typeof v.turns === 'object' ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Merge a capture into the game's file (a turn read again replaces its updates). `true` when written; never throws. */
export async function mergeFogHistory(dir: string, gameId: number, playerId: number, got: { start?: FogCell[]; turns: Record<string, FogEntry[]> }): Promise<boolean> {
  const path = fogHistoryPath(dir, gameId, playerId);
  try {
    return await withPathLock(path, async () => {
      const was = await readFogHistory(dir, gameId, playerId);
      const start = got.start ?? was?.start;
      if (!start) return false;
      const next: FogHistory = { version: FOG_HISTORY_VERSION, gameId, playerId, start, turns: { ...(was?.turns ?? {}), ...got.turns } };
      await mkdir(fogHistoryDir(dir), { recursive: true, mode: 0o700 });
      const tmp = `${path}.${randomUUID()}.tmp`;
      await writeFile(tmp, JSON.stringify(next), { mode: 0o600 });
      await rename(tmp, path);
      await prune(dir);
      return true;
    });
  } catch {
    return false;
  }
}

/** Keep at most {@link MAX_FOG_HISTORIES} files, the least recently written dropped. */
async function prune(dir: string): Promise<void> {
  const names = (await readdir(fogHistoryDir(dir)).catch(() => [] as string[])).filter((n) => /^\d+-\d+\.json$/.test(n));
  if (names.length <= MAX_FOG_HISTORIES) return;
  const withTimes = await Promise.all(names.map(async (n) => ({ n, t: (await stat(join(fogHistoryDir(dir), n)).catch(() => undefined))?.mtimeMs ?? 0 })));
  withTimes.sort((a, b) => a.t - b.t);
  for (const { n } of withTimes.slice(0, names.length - MAX_FOG_HISTORIES)) await rm(join(fogHistoryDir(dir), n), { force: true });
}

/**
 * The turns (1-based) up to `completed` a capture still lacks, at most {@link FOG_CAPTURE_TURNS}, ascending. A turn
 * whose resulting board the decision log keeps (`logged` holds turn n + 1: the board turn n left) is not asked
 * (data audit 2026-12-01: the log already holds my exact view of it; the replay restarts from it).
 */
export function missingTurns(h: Pick<FogHistory, 'turns'> | undefined, completed: number, logged: ReadonlySet<number> = new Set()): number[] {
  const out: number[] = [];
  for (let n = 1; n <= completed && out.length < FOG_CAPTURE_TURNS; n++) if (!h?.turns[String(n)] && !logged.has(n + 1)) out.push(n);
  return out;
}
