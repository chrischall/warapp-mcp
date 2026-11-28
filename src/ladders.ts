// war.app ladders (#637): the seasons, a season's standings and games, one player's ladder page, the signed-in
// account's own standings, and the join/leave results. Replies are decoded by the client bundle's own readers by stable
// type name — `GetLadderSeasonsReturn`, `GetLadderSeasonReturn`, `GetLadderPlayersReturn`, `GetLadderGamesReturn`,
// `GetLadderPlayerReturn`, `LadderStat`, `LadderSeason`, `LadderPlayer`, `LadderGameInfo` / `LadderGame` /
// `LadderGamePlayer`, `GetLadderPlayerNotableWin`, `LadderHistoryReturnItem` and `PlayerInfo2` — fields by read order,
// checked by type, never by their minified names (docs/WEB-PROTOCOL.md, "Ladders"). UNVERIFIED live: read from the 6.09
// bundle, nothing here has been checked against a real reply.
//
// Personal fields never leave this file. Like scouting's profile allowlist (src/scout.ts), a player is projected to an
// ALLOWLIST: the in-game id, the name, and the ladder's own figures (rank, rating, best rank and rating, league, games
// at once, when they joined, TrueSkill mean and deviation) — never the clan, colour or anything else a PlayerInfo2
// carries, and of a player's metadata JSON only the two TrueSkill numbers (any other key is never read out). A game
// player's metadata is never read.

import { McpToolError } from '@chrischall/mcp-utils';
import type { ClassReader } from './live.js';
import type { Reader } from './protocol/codec.js';
import { fields, isObj, type DecodedRecord } from './protocol/decoded.js';

const T = 'warlight.shared.';
export const LADDER_STAT = `${T}LadderStat`;
export const LADDER_SEASON = `${T}LadderSeason`;
export const LADDER_PLAYER = `${T}LadderPlayer`;
export const GET_LADDER_SEASONS_RETURN = `${T}GetLadderSeasonsReturn`;
export const GET_LADDER_SEASON_RETURN = `${T}GetLadderSeasonReturn`;
export const GET_LADDER_PLAYERS_RETURN = `${T}GetLadderPlayersReturn`;
export const GET_LADDER_GAMES_RETURN = `${T}GetLadderGamesReturn`;
export const GET_LADDER_PLAYER_RETURN = `${T}GetLadderPlayerReturn`;
const LADDER_GAME_INFO = `${T}LadderGameInfo`;
const LADDER_GAME = `${T}LadderGame`;
const LADDER_GAME_PLAYER = `${T}LadderGamePlayer`;
const NOTABLE_WIN = `${T}GetLadderPlayerNotableWin`;
const HISTORY_ITEM = `${T}LadderHistoryReturnItem`;
const PLAYER_INFO = `${T}PlayerInfo2`;

/** The rank war.app sends for a player who is not ranked. */
export const NOT_RANKED = 2_000_000_000;

/** The most list entries read from one reply (a page is 50; a season's history can run long). */
const MAX_ENTRIES = 2000;
/** The newest rating-history points a player read returns. */
export const MAX_HISTORY_POINTS = 30;

export type LadderKey = '1v1' | '2v2' | '3v3' | 'seasonal';

interface LadderInfo {
  key: LadderKey;
  /** war.app's `LadderEnum` id (what JoinLadder and LeaveLadder send). */
  id: number;
  name: string;
  /** The standing ladder's one season id (its season page), or null for the seasonal ladder (a new season each time). */
  seasonId: number | null;
  teamSize: number;
  /** The games-at-once choices the client offers; null for the seasonal ladder (war.app paces those games itself). */
  gamesAtOnce: { min: number; max: number } | null;
  /** The level war.app's own help gives for joining it. */
  minLevel: number;
}

/** The four ladders, as the client describes them (values read from the bundle, worded here). */
export const LADDERS: Readonly<Record<LadderKey, LadderInfo>> = {
  '1v1': { key: '1v1', id: 0, name: '1 v 1', seasonId: 0, teamSize: 1, gamesAtOnce: { min: 3, max: 5 }, minLevel: 48 },
  '2v2': { key: '2v2', id: 1, name: '2 v 2', seasonId: 1, teamSize: 2, gamesAtOnce: { min: 2, max: 5 }, minLevel: 51 },
  '3v3': { key: '3v3', id: 4, name: '3 v 3', seasonId: 4, teamSize: 3, gamesAtOnce: { min: 2, max: 5 }, minLevel: 54 },
  seasonal: { key: 'seasonal', id: 2, name: 'Seasonal', seasonId: null, teamSize: 1, gamesAtOnce: null, minLevel: 52 },
};
export const LADDER_KEYS = Object.keys(LADDERS) as [LadderKey, ...LadderKey[]];

/** The ladder with this `LadderEnum` id. */
export function ladderOf(id: unknown): LadderInfo | undefined {
  return Object.values(LADDERS).find((l) => l.id === id);
}

/** `LadderLeague`, by its byte. */
const LEAGUES = ['none', 'bronze', 'silver', 'gold', 'sapphire', 'emerald', 'ruby', 'diamond'] as const;
/** `LadderSeasonState`, by its int. */
const SEASON_STATES: Readonly<Record<number, string>> = { 1: 'not-begun', 2: 'in-progress', 3: 'finished', 4: 'finishing' };

/** A ladder reply arrived in a shape this server does not understand. */
export class LadderFormatError extends McpToolError {
  constructor(detail: string) {
    super(`war.app's ladder reply arrived in an unexpected shape (${detail}).`, {
      kind: 'unknown',
      hint: 'The war.app client may have changed; the ladder can still be read in the war.app tab.',
    });
    this.name = 'LadderFormatError';
  }
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const dateOf = (v: unknown): string | null => (v instanceof Date && Number.isFinite(v.getTime()) ? v.toISOString() : null);

function record(v: unknown, type: string, count: number): unknown[] {
  if (!isObj(v) || v.$type !== type) throw new LadderFormatError(`expected a ${type.split('.').pop()}`);
  const f = fields(v as DecodedRecord);
  if (f.length !== count) throw new LadderFormatError(`a ${type.split('.').pop()} has ${f.length} fields, not ${count}`);
  return f;
}

function list(v: unknown, what: string): unknown[] {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) throw new LadderFormatError(`no ${what} list`);
  if (v.length > MAX_ENTRIES) throw new LadderFormatError(`${what}: ${v.length} entries`);
  return v;
}

/** The id → name map of a PlayerInfo2 dict (pairs, as the interpreter gives a dict): of each, the name only. */
function namesOf(v: unknown): Map<number, string | null> {
  const out = new Map<number, string | null>();
  for (const e of list(v, 'player')) {
    if (!Array.isArray(e) || e.length !== 2 || !isInt(e[0])) continue;
    if (e[1] === null || e[1] === undefined) {
      out.set(e[0], null);
      continue;
    }
    const name = record(e[1], PLAYER_INFO, 8)[4];
    out.set(e[0], typeof name === 'string' ? name : null);
  }
  return out;
}

/** One player on a ladder, through the allowlist. `name` is the player's own words (raw here: the tools clean it). */
export interface LadderStanding {
  /** The in-game player id (a GameFeed id without its check digits). */
  playerId: number;
  name: string | null;
  /** Null when not ranked. */
  rank: number | null;
  rating: number | null;
  bestRank: number | null;
  bestRating: number | null;
  /** The rank before the latest update; null when new or unknown. */
  previousRank: number | null;
  league: string | null;
  bestLeague: string | null;
  /** The ladder games held at once; 0 = not taking part now. */
  gamesAtOnce: number;
  participating: boolean;
  /** When they joined (war.app's rank is official only after a week on the ladder). */
  since: string | null;
  trueSkill: { mean: number; sd: number } | null;
}

const LP = { bestLeague: 0, bestRank: 1, bestRating: 2, previousRank: 3, league: 4, rank: 5, rating: 6, since: 8, gamesAtOnce: 9, metadata: 11, playerId: 12 } as const;
const LP_FIELDS = 15;

const rankOf = (v: unknown): number | null => (isInt(v) && v > 0 && v !== NOT_RANKED ? v : null);
const leagueOf = (v: unknown): string | null => (isInt(v) && v > 0 && v < LEAGUES.length ? LEAGUES[v]! : null);

function trueSkillOf(metadata: unknown): { mean: number; sd: number } | null {
  if (typeof metadata !== 'string' || metadata.length > 10_000) return null;
  try {
    const o = JSON.parse(metadata) as Record<string, unknown>;
    const mean = o?.TrueSkillMean;
    const sd = o?.TrueSkillStandardDeviation;
    return isNum(mean) && isNum(sd) ? { mean, sd } : null;
  } catch {
    return null;
  }
}

function standingOf(v: unknown, names: Map<number, string | null>): LadderStanding {
  const f = record(v, LADDER_PLAYER, LP_FIELDS);
  const playerId = f[LP.playerId];
  const gamesAtOnce = f[LP.gamesAtOnce];
  if (!isInt(playerId) || !isInt(gamesAtOnce)) throw new LadderFormatError('a LadderPlayer lacks its id');
  const bestRating = f[LP.bestRating];
  const rating = f[LP.rating];
  // The allowlist: only these fields ever leave the parser.
  return {
    playerId,
    name: names.get(playerId) ?? null,
    rank: rankOf(f[LP.rank]),
    rating: isNum(rating) ? rating : null,
    bestRank: rankOf(f[LP.bestRank]),
    bestRating: isNum(bestRating) && bestRating > 0 ? bestRating : null,
    previousRank: rankOf(f[LP.previousRank]),
    league: leagueOf(f[LP.league]),
    bestLeague: leagueOf(f[LP.bestLeague]),
    gamesAtOnce,
    participating: gamesAtOnce > 0,
    since: dateOf(f[LP.since]),
    trueSkill: trueSkillOf(f[LP.metadata]),
  };
}

const standings = (v: unknown, names: Map<number, string | null>, what: string): LadderStanding[] =>
  list(v, what)
    .filter((p) => p !== null && p !== undefined)
    .map((p) => standingOf(p, names));

/** A ladder season. */
export interface LadderSeasonInfo {
  seasonId: number;
  ladder: LadderKey | null;
  /** The season's number (the seasonal ladder's "Season N"). */
  number: number | null;
  state: string | null;
  templateId: number | null;
  /** The template's name (war.app's words; raw here), when the reply names it. */
  template: string | null;
  start: string | null;
  end: string | null;
  lengthDays: number | null;
  /** The seasonal ladder's games per season (the most war.app gives a player). */
  gamesInSeason: number | null;
  winners?: Array<{ playerId: number; name: string | null }>;
}

const LS = { id: 0, ladder: 1, metadata: 2, number: 3, state: 4, template: 5 } as const;

function seasonOf(v: unknown, templates?: Map<number, string>): LadderSeasonInfo {
  const f = record(v, LADDER_SEASON, 6);
  const seasonId = f[LS.id];
  if (!isInt(seasonId)) throw new LadderFormatError('a LadderSeason lacks its id');
  let meta: Record<string, unknown> = {};
  if (typeof f[LS.metadata] === 'string' && (f[LS.metadata] as string).length <= 100_000) {
    try {
      const parsed = JSON.parse(f[LS.metadata] as string) as unknown;
      if (isObj(parsed)) meta = parsed;
    } catch {
      // Unreadable metadata: the dates and counts stay null.
    }
  }
  const startMs = typeof meta.StartDate === 'string' ? Date.parse(meta.StartDate) : Number.NaN;
  const lengthDays = isNum(meta.LengthInDays) ? meta.LengthInDays : null;
  const start = Number.isFinite(startMs) ? new Date(startMs) : null;
  const templateId = isInt(f[LS.template]) ? (f[LS.template] as number) : null;
  const state = f[LS.state];
  return {
    seasonId,
    ladder: ladderOf(f[LS.ladder])?.key ?? null,
    number: isInt(f[LS.number]) ? (f[LS.number] as number) : null,
    state: isInt(state) ? (SEASON_STATES[state] ?? null) : null,
    templateId,
    template: templateId !== null ? (templates?.get(templateId) ?? null) : null,
    start: start ? start.toISOString() : null,
    end: start && lengthDays !== null ? new Date(start.getTime() + lengthDays * 86_400_000).toISOString() : null,
    lengthDays,
    gamesInSeason: isInt(meta.NumberOfGamesInSeason) ? meta.NumberOfGamesInSeason : null,
  };
}

/** One ladder game: its players by team, the winners marked once it is finished. */
export interface LadderGameView {
  gameId: number;
  seasonId: number | null;
  /** When it finished; null while it is still being played. */
  finished: string | null;
  players: Array<{ playerId: number; name: string | null; team: number | null; won: boolean | null }>;
}

function gameOf(v: unknown, names: Map<number, string | null>): LadderGameView | null {
  if (v === null || v === undefined) return null;
  const [game, players] = record(v, LADDER_GAME_INFO, 2);
  if (game === null || game === undefined) return null;
  const g = record(game, LADDER_GAME, 3);
  const gameId = g[1];
  if (!isInt(gameId)) throw new LadderFormatError('a LadderGame lacks its id');
  return {
    gameId,
    seasonId: isInt(g[2]) ? g[2] : null,
    finished: dateOf(g[0]),
    players: list(players, 'game player')
      .filter((p) => p !== null && p !== undefined)
      .map((p) => {
        // A game player's metadata (its field 1) is never read.
        const r = record(p, LADDER_GAME_PLAYER, 5);
        const playerId = r[2];
        if (!isInt(playerId)) throw new LadderFormatError('a LadderGamePlayer lacks its id');
        return { playerId, name: names.get(playerId) ?? null, team: isInt(r[3]) ? r[3] : null, won: typeof r[4] === 'boolean' ? r[4] : null };
      }),
  };
}

const gamesOf = (v: unknown, names: Map<number, string | null>): LadderGameView[] =>
  list(v, 'game')
    .map((g) => gameOf(g, names))
    .filter((g): g is LadderGameView => g !== null);

/** The class a reply's result holds (after its present flag), or null when absent. */
function result(bundle: ClassReader, body: Reader, type: string): unknown[] | null {
  if (!body.bool()) return null;
  const ret = bundle.readClass(type, body);
  if (!isObj(ret) || ret.$type !== type) throw new LadderFormatError(`no ${type.split('.').pop()}`);
  return fields(ret as DecodedRecord);
}

/** The signed-in account's standing per ladder (GetLadderStats). */
export interface LadderStatView {
  ladder: LadderKey | null;
  /** The season's number (the seasonal ladder's); 0 on the standing ladders. */
  season: number | null;
  standing: LadderStanding | null;
}

/** Read a GetLadderStats result: an optional list of optional LadderStat. */
export function readLadderStats(bundle: ClassReader, body: Reader): LadderStatView[] {
  if (!body.bool()) return [];
  const n = body.int32();
  if (n === -1) return [];
  if (n < 0 || n > 64) throw new LadderFormatError(`${n} ladder stats`);
  const out: LadderStatView[] = [];
  for (let i = 0; i < n; i++) {
    if (!body.bool()) continue;
    const f = record(bundle.readClass(LADDER_STAT, body), LADDER_STAT, 3);
    out.push({
      ladder: ladderOf(f[0])?.key ?? null,
      season: isInt(f[2]) ? f[2] : null,
      standing: f[1] === null || f[1] === undefined ? null : standingOf(f[1], new Map()),
    });
  }
  return out;
}

/** Read a GetLadderSeasons result: the seasonal ladder's seasons, newest first as war.app sends them. */
export function readLadderSeasons(bundle: ClassReader, body: Reader): LadderSeasonInfo[] {
  const f = result(bundle, body, GET_LADDER_SEASONS_RETURN);
  if (!f) return [];
  if (f.length !== 4) throw new LadderFormatError(`a GetLadderSeasonsReturn has ${f.length} fields, not 4`);
  const names = namesOf(f[0]);
  const templates = new Map<number, string>();
  for (const e of list(f[2], 'template')) if (Array.isArray(e) && isInt(e[0]) && typeof e[1] === 'string') templates.set(e[0], e[1]);
  const winners = new Map<number, number[]>();
  for (const e of list(f[3], 'winner')) if (Array.isArray(e) && isInt(e[0])) winners.set(e[0], list(e[1], 'winner id').filter(isInt));
  return list(f[1], 'season')
    .filter((s) => s !== null && s !== undefined)
    .map((s) => {
      const season = seasonOf(s, templates);
      return { ...season, winners: (winners.get(season.seasonId) ?? []).map((playerId) => ({ playerId, name: names.get(playerId) ?? null })) };
    });
}

/** One season's page (GetLadderSeason). */
export interface LadderSeasonPage {
  season: LadderSeasonInfo;
  template: string | null;
  playerCount: number | null;
  top: LadderStanding[];
  /** The players ranked around me, without those already in `top`. */
  aroundMe: LadderStanding[];
  me: LadderStanding | null;
  /** The season's recent games. */
  games: LadderGameView[];
}

export function readLadderSeason(bundle: ClassReader, body: Reader): LadderSeasonPage {
  const f = result(bundle, body, GET_LADDER_SEASON_RETURN);
  if (!f) throw new LadderFormatError('no season in the reply');
  if (f.length !== 10) throw new LadderFormatError(`a GetLadderSeasonReturn has ${f.length} fields, not 10`);
  const names = namesOf(f[2]);
  if (f[6] === null || f[6] === undefined) throw new LadderFormatError('no LadderSeason');
  const template = typeof f[8] === 'string' ? f[8] : null;
  const season = seasonOf(f[6]);
  const top = standings(f[1], names, 'top player');
  const shown = new Set(top.map((p) => p.playerId));
  return {
    season: { ...season, template: season.template ?? template },
    template,
    playerCount: isInt(f[4]) ? f[4] : null,
    top,
    aroundMe: standings(f[0], names, 'player').filter((p) => !shown.has(p.playerId)),
    me: f[9] === null || f[9] === undefined ? null : standingOf(f[9], names),
    games: gamesOf(f[5], names),
  };
}

/** Read a GetLadderPlayers page. */
export function readLadderPlayers(bundle: ClassReader, body: Reader): { players: LadderStanding[]; total: number | null } {
  const f = result(bundle, body, GET_LADDER_PLAYERS_RETURN);
  if (!f) return { players: [], total: null };
  if (f.length !== 3) throw new LadderFormatError(`a GetLadderPlayersReturn has ${f.length} fields, not 3`);
  return { players: standings(f[1], namesOf(f[0]), 'player'), total: isInt(f[2]) ? f[2] : null };
}

/** Read a GetLadderGames page. */
export function readLadderGames(bundle: ClassReader, body: Reader): { games: LadderGameView[]; total: number | null } {
  const f = result(bundle, body, GET_LADDER_GAMES_RETURN);
  if (!f) return { games: [], total: null };
  if (f.length !== 4) throw new LadderFormatError(`a GetLadderGamesReturn has ${f.length} fields, not 4`);
  return { games: gamesOf(f[0], namesOf(f[1])), total: isInt(f[3]) ? f[3] : null };
}

/** A player's record over the games a page lists. */
export interface LadderRecord {
  wins: number;
  losses: number;
  inProgress: number;
  /** The games counted (the page's, not the player's every game). */
  of: number;
}

export function recordOf(games: LadderGameView[], playerId: number): LadderRecord {
  const rec: LadderRecord = { wins: 0, losses: 0, inProgress: 0, of: 0 };
  for (const g of games) {
    const seat = g.players.find((p) => p.playerId === playerId);
    if (!seat) continue;
    rec.of += 1;
    if (g.finished === null) rec.inProgress += 1;
    else if (seat.won === true) rec.wins += 1;
    else if (seat.won === false || g.players.some((p) => p.won === true)) rec.losses += 1;
  }
  return rec;
}

/** One player's ladder page (GetLadderPlayer). */
export interface LadderPlayerPage {
  season: LadderSeasonInfo;
  player: LadderStanding;
  teammates: LadderStanding[];
  notableWins: Array<{ gameId: number; at: string | null; opponent: LadderStanding | null }>;
  /** The newest {@link MAX_HISTORY_POINTS} rating points, in war.app's own order key (`point`). */
  ratingHistory: Array<{ point: number; rank: number | null; rating: number | null }>;
  games: LadderGameView[];
  record: LadderRecord;
}

export function readLadderPlayer(bundle: ClassReader, body: Reader, playerId: number): LadderPlayerPage {
  const f = result(bundle, body, GET_LADDER_PLAYER_RETURN);
  if (!f) throw new LadderFormatError('no player in the reply');
  if (f.length !== 9) throw new LadderFormatError(`a GetLadderPlayerReturn has ${f.length} fields, not 9`);
  const names = namesOf(f[4]);
  const players = standings(f[2], names, 'player');
  const player = players.find((p) => p.playerId === playerId);
  if (!player) throw new LadderFormatError('the player asked is not in the reply');
  const byId = new Map(players.map((p) => [p.playerId, p]));
  if (f[6] === null || f[6] === undefined) throw new LadderFormatError('no LadderSeason');
  const games = gamesOf(f[5], names);
  const history = list(f[0], 'history')
    .map((h) => record(h, HISTORY_ITEM, 3))
    .filter((h) => isInt(h[0]))
    .map((h) => ({ point: h[0] as number, rank: rankOf(h[1]), rating: isNum(h[2]) ? h[2] : null }))
    .sort((a, b) => a.point - b.point)
    .slice(-MAX_HISTORY_POINTS);
  return {
    season: seasonOf(f[6]),
    player,
    teammates: list(f[8], 'teammate')
      .filter(isInt)
      .map((id) => byId.get(id))
      .filter((p): p is LadderStanding => p !== undefined),
    notableWins: list(f[3], 'notable win').map((n) => {
      const r = record(n, NOTABLE_WIN, 3);
      if (!isInt(r[1])) throw new LadderFormatError('a notable win lacks its game id');
      return { gameId: r[1], at: dateOf(r[0]), opponent: r[2] === null || r[2] === undefined ? null : standingOf(r[2], names) };
    }),
    ratingHistory: history,
    games,
    record: recordOf(games, playerId),
  };
}

/** A JoinLadder result: whether joining ended the account's vacation; null when the reply carries none. */
export function readJoinLadderResult(body: Reader): boolean | null {
  return body.remaining > 0 ? body.bool() : null;
}
