// War.app tournaments (#636), through the web-client protocol: the replies of GetOpenTournaments (95), GetMyTournaments
// (90), GetTournamentDetails (104) and GetFavoriteTournaments (331), decoded by the client bundle's own readers by
// registered type name, fields by read order and checked by type and count — never by their minified names
// (docs/WEB-PROTOCOL.md, "Tournaments"). Every layout is read from the 6.09 bundle, UNVERIFIED live.
//
// Allowlists only: of a player only the account id, the name and the tournament state leave this file (a PlayerInfo2
// also carries a clan and a colour; a TournamentPlayer chat marks and who invited them). Names, the tournament's name,
// the host's description and a cancel reason are other players' words: returned raw here, cleaned by the tools.
import { McpToolError } from '@chrischall/mcp-utils';
import { cardTypeName } from './cards.js';
import type { ClassReader } from './live.js';
import { formatDuration, readSettings } from './open-games.js';
import type { Reader } from './protocol/codec.js';
import { fields, isObj } from './protocol/decoded.js';

export const TOURNAMENT_INFO = 'warlight.shared.TournamentInfo';
export const MY_TOURNAMENTS_RETURN = 'warlight.shared.MyTournamentsReturn';
export const TOURNAMENT_DETAILS_RETURN = 'warlight.shared.GetTournamentDetailsReturn';
export const TOURNAMENT = 'warlight.shared.Tournament';
export const TOURNAMENT_PLAYER = 'warlight.shared.TournamentPlayer';
export const TOURNAMENT_GAME = 'warlight.shared.TournamentGame';
export const TOURNAMENT_GAME_INFO = 'warlight.shared.TournamentGameInfo';
export const TOURNAMENT_SETTINGS = 'warlight.shared.TournamentSettings';
export const TOURNAMENT_COINS = 'warlight.shared.TournamentCoinStructure';
export const FAVORITES_RETURN = 'warlight.shared.GetFavoriteTournamentsReturn';
const PLAYER_INFO2 = 'warlight.shared.PlayerInfo2';

/** Field positions in read order, and each record's whole field count (6.09). */
const TI = {
  autoBoot: 0, unreadChat: 1, coins: 2, creator: 4, directBoot: 5, mapId: 8, name: 10, joined: 11, perGame: 12,
  myState: 13, realTime: 14, startsAt: 15, settings: 16, state: 17, teamSize: 18, rounds: 19, id: 20, type: 21,
} as const;
const TI_FIELDS = 22;
const TC = { creationCost: 0, entryFee: 1, prizes: 3 } as const;
const TC_FIELDS = 5;
const TN = {
  cancelReason: 1, games: 4, groups: 5, id: 7, perGame: 10, players: 11, settings: 16, startsAt: 17, state: 18,
  teamSize: 19, rounds: 20, type: 21,
} as const;
const TN_FIELDS = 24;
const TP = { info: 4, id: 5, state: 8, team: 9 } as const;
const TP_FIELDS = 12;
const TG = { bye: 0, gameId: 1, info: 2, id: 3 } as const;
const TG_FIELDS = 8;
const TGI_FIELDS = 2;
/**
 * TournamentSettings: its own six fields (a date, the host, a string, the creator, the template id, the template name),
 * then the 59 of the settings base (GameSettingsBase), so the base's positions are offset by 6.
 */
const TS = {
  host: 1, creator: 3, templateId: 4, templateName: 5, autoBoot: 12, banking: 14, cards: 19, entryFee: 21, commanders: 22,
  directBoot: 27, localDeployments: 38, luck: 39, mapId: 40, mods: 43, multiAttack: 45, name: 46, description: 55,
  privateMessaging: 56, ranked: 58, realTime: 59,
} as const;
const TS_FIELDS = 65;
const PI2 = { name: 4 } as const;
const PI2_FIELDS = 8;

/** TimeSpans at or beyond this many ms are war.app's "never". */
const NEVER_MS = 922_336_666_814_565;

export const TOURNAMENT_TYPES = ['single-elimination', 'double-elimination', 'round-robin', 'cup'] as const;
export type TournamentType = (typeof TOURNAMENT_TYPES)[number];
/** TournamentState, as the client's own status lines name it. */
export const TOURNAMENT_STATES = ['not-started', 'in-progress', 'finished', 'cancelled'] as const;
export type TournamentState = (typeof TOURNAMENT_STATES)[number];
/** TournamentPlayerState, as the client's own status lines name it. */
export const TOURNAMENT_PLAYER_STATES = ['invited', 'joined', 'declined', 'removed'] as const;
export type TournamentPlayerState = (typeof TOURNAMENT_PLAYER_STATES)[number];

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const optStr = (v: unknown): v is string | null => v === null || typeof v === 'string';
const optInt = (v: unknown): v is number | null => v === null || isInt(v);

/** A reply in a shape this server does not understand. */
export class TournamentFormatError extends McpToolError {
  constructor(detail: string) {
    super(`war.app's tournament data arrived in an unexpected shape (${detail}).`, {
      kind: 'unknown',
      hint: 'The war.app client may have changed; the tournament can still be read in the war.app tab.',
    });
    this.name = 'TournamentFormatError';
  }
}

function record(v: unknown, type: string, count: number): unknown[] {
  if (!isObj(v) || v.$type !== type) throw new TournamentFormatError(`expected a ${type.split('.').pop()}`);
  const f = fields(v);
  if (f.length !== count) throw new TournamentFormatError(`a ${type.split('.').pop()} has ${f.length} fields, not ${count}`);
  return f;
}

const named = <T extends string>(list: readonly T[], code: unknown): T | null => (isInt(code) ? (list[code] ?? null) : null);

/** A boot time: `null` for none or war.app's "never". */
export interface Boot {
  minutes: number;
  shown: string;
}
function bootOf(v: unknown): Boot | null {
  if (!isNum(v) || v <= 0 || v >= NEVER_MS) return null;
  return { minutes: Math.round(v / 60_000), shown: formatDuration(v) };
}

const dateOf = (v: unknown): string | null => (v instanceof Date && Number.isFinite(v.getTime()) ? v.toISOString() : null);

/** A PlayerInfo2's name, nothing else of it. */
function nameOf(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const f = record(v, PLAYER_INFO2, PI2_FIELDS);
  return typeof f[PI2.name] === 'string' ? (f[PI2.name] as string) : null;
}

/** One tournament as a list shows it (TournamentInfo). Names raw. */
export interface TournamentSummary {
  id: number;
  name: string | null;
  type: TournamentType | null;
  state: TournamentState | null;
  /** The creator's name (their own words). */
  creator: string | null;
  /** My own state in it; `null` when I am not in it. */
  myState: TournamentPlayerState | null;
  realTime: boolean;
  directBoot: Boot | null;
  autoBoot: Boot | null;
  mapId: number | null;
  teamSize: number;
  /** Teams per game (single and double elimination). */
  perGame: number;
  rounds: number | null;
  joined: number;
  /** Single and double elimination: the bracket's size (teams per game ^ rounds × team size), as the client computes it. */
  size: number | null;
  startsAt: string | null;
  unreadChat: boolean;
  entryFeeCoins: number;
  /** The template's settings flags, in war.app's wording (from the record's GameInfoSettings). */
  rules: string[];
  cards?: string[];
}

function bracketSize(type: TournamentType | null, perGame: number, rounds: number | null, teamSize: number): number | null {
  if ((type !== 'single-elimination' && type !== 'double-elimination') || rounds === null || perGame < 1 || rounds < 0) return null;
  return perGame ** rounds * teamSize;
}

/** One TournamentInfo record. */
export function readTournamentInfo(v: unknown): TournamentSummary {
  const f = record(v, TOURNAMENT_INFO, TI_FIELDS);
  const id = f[TI.id];
  const name = f[TI.name];
  const teamSize = f[TI.teamSize];
  const perGame = f[TI.perGame];
  const joined = f[TI.joined];
  const rounds = f[TI.rounds];
  const myState = f[TI.myState];
  if (!isInt(id) || !optStr(name) || !isInt(teamSize) || !isInt(perGame) || !isInt(joined) || !optInt(rounds) || !optInt(myState)) {
    throw new TournamentFormatError('a TournamentInfo lacks its id, name or sizes');
  }
  const type = named(TOURNAMENT_TYPES, f[TI.type]);
  const settings = readSettings(f[TI.settings]);
  let entryFee = 0;
  const coins = f[TI.coins];
  if (coins !== null) {
    const c = record(coins, TOURNAMENT_COINS, TC_FIELDS);
    if (isInt(c[TC.entryFee])) entryFee = c[TC.entryFee] as number;
  }
  return {
    id,
    name,
    type,
    state: named(TOURNAMENT_STATES, f[TI.state]),
    creator: nameOf(f[TI.creator]),
    myState: myState === null ? null : named(TOURNAMENT_PLAYER_STATES, myState),
    realTime: f[TI.realTime] === true,
    directBoot: bootOf(f[TI.directBoot]),
    autoBoot: bootOf(f[TI.autoBoot]),
    mapId: isInt(f[TI.mapId]) ? (f[TI.mapId] as number) : null,
    teamSize,
    perGame,
    rounds,
    joined,
    size: bracketSize(type, perGame, rounds, teamSize),
    startsAt: dateOf(f[TI.startsAt]),
    unreadChat: f[TI.unreadChat] === true,
    entryFeeCoins: entryFee,
    rules: settings?.rules ?? [],
    ...(settings?.cards ? { cards: settings.cards } : {}),
  };
}

function infoList(v: unknown): TournamentSummary[] {
  if (v === null) return [];
  if (!Array.isArray(v)) throw new TournamentFormatError('no tournament list');
  return v.filter((x) => x !== null).map(readTournamentInfo);
}

/** GetOpenTournaments' result (the body at the result-present flag): a list of TournamentInfo. */
export function readOpenTournaments(bundle: ClassReader, body: Reader): TournamentSummary[] {
  if (!body.bool()) return [];
  const list = body.list((r) => (r.bool() ? bundle.readClass(TOURNAMENT_INFO, r) : null));
  return infoList(list);
}

/** GetMyTournaments' result: my tournaments, and the open ones the reply carries beside them. */
export function readMyTournaments(bundle: ClassReader, body: Reader): { mine: TournamentSummary[]; open: TournamentSummary[]; total: number } {
  if (!body.bool()) return { mine: [], open: [], total: 0 };
  const f = record(bundle.readClass(MY_TOURNAMENTS_RETURN, body), MY_TOURNAMENTS_RETURN, 4);
  return { total: isInt(f[0]) ? (f[0] as number) : 0, open: infoList(f[1]), mine: infoList(f[3]) };
}

/** One player of a tournament: account id, name and state, nothing else. */
export interface TournamentPlayer {
  /** war.app's account id (a GameFeed id less its check digits). */
  playerId: number;
  name: string | null;
  state: TournamentPlayerState | null;
  /** The team (-1: none). */
  team: number;
}

/** One game of a tournament: the war.app game id (null before it is made, or for a bye) and who plays it. */
export interface TournamentGame {
  id: number;
  gameId: number | null;
  bye: boolean;
  /** The account ids in it, when the record lists them. */
  players: number[] | null;
  /** The GameState code the record carries. */
  stateCode: number | null;
}

/** The template's settings, where the reply carries them (an allowlist of TournamentSettings). */
export interface TournamentTemplate {
  templateId: number | null;
  templateName: string | null;
  /** The host's account id. */
  host: number | null;
  /** The creator's name (their words). */
  creator: string | null;
  /** The tournament's name as the settings carry it. */
  name: string | null;
  /** The host's description (their words). */
  description: string | null;
  realTime: boolean | null;
  directBoot: Boot | null;
  autoBoot: Boot | null;
  /** The BankingBootTimes setting as war.app sends it (its unit is not named in the client); `null` when off. */
  bankingBootTimes: number | null;
  mapId: number | null;
  entryFeeCoins: number;
  cards: string[];
  /** The mod ids the games run; joining refuses any. */
  modIds: number[];
  commanders: boolean | null;
  localDeployments: boolean | null;
  multiAttack: boolean | null;
  luck: number | null;
  ranked: boolean | null;
  privateMessaging: boolean | null;
}

/** One tournament with its players and games (GetTournamentDetails). Names raw. */
export interface TournamentDetail {
  id: number;
  type: TournamentType | null;
  state: TournamentState | null;
  teamSize: number;
  perGame: number;
  rounds: number | null;
  groups: number;
  startsAt: string | null;
  cancelReason: string | null;
  players: TournamentPlayer[];
  games: TournamentGame[] | null;
  settings: TournamentTemplate | null;
}

const dictKeys = (v: unknown): number[] =>
  Array.isArray(v) ? v.map((e) => (Array.isArray(e) ? e[0] : undefined)).filter(isInt) : [];

function readTemplate(v: unknown): TournamentTemplate | null {
  if (v === null) return null;
  const f = record(v, TOURNAMENT_SETTINGS, TS_FIELDS);
  const bool = (k: keyof typeof TS) => (typeof f[TS[k]] === 'boolean' ? (f[TS[k]] as boolean) : null);
  const str = (k: keyof typeof TS) => (typeof f[TS[k]] === 'string' && (f[TS[k]] as string) !== '' ? (f[TS[k]] as string) : null);
  const int = (k: keyof typeof TS) => (isInt(f[TS[k]]) ? (f[TS[k]] as number) : null);
  const banking = int('banking');
  return {
    templateId: int('templateId'),
    templateName: str('templateName'),
    host: int('host'),
    creator: nameOf(f[TS.creator]),
    name: str('name'),
    description: str('description'),
    realTime: bool('realTime'),
    directBoot: bootOf(f[TS.directBoot]),
    autoBoot: bootOf(f[TS.autoBoot]),
    bankingBootTimes: banking,
    mapId: int('mapId'),
    entryFeeCoins: int('entryFee') ?? 0,
    cards: dictKeys(f[TS.cards]).map(cardTypeName),
    modIds: dictKeys(f[TS.mods]),
    commanders: bool('commanders'),
    localDeployments: bool('localDeployments'),
    multiAttack: bool('multiAttack'),
    luck: isNum(f[TS.luck]) ? (f[TS.luck] as number) : null,
    ranked: bool('ranked'),
    privateMessaging: bool('privateMessaging'),
  };
}

function readPlayer(v: unknown): TournamentPlayer {
  const f = record(v, TOURNAMENT_PLAYER, TP_FIELDS);
  const id = f[TP.id];
  if (!isInt(id)) throw new TournamentFormatError('a TournamentPlayer lacks its id');
  // The allowlist: only these leave the parser.
  return {
    playerId: id,
    name: nameOf(f[TP.info]),
    state: named(TOURNAMENT_PLAYER_STATES, f[TP.state]),
    team: isInt(f[TP.team]) ? (f[TP.team] as number) : -1,
  };
}

function readGame(v: unknown): TournamentGame {
  const f = record(v, TOURNAMENT_GAME, TG_FIELDS);
  const id = f[TG.id];
  const gameId = f[TG.gameId];
  if (!isInt(id) || !optInt(gameId)) throw new TournamentFormatError('a TournamentGame lacks its id');
  let players: number[] | null = null;
  let stateCode: number | null = null;
  if (f[TG.info] !== null) {
    const g = record(f[TG.info], TOURNAMENT_GAME_INFO, TGI_FIELDS);
    players = g[0] === null ? null : dictKeys(g[0]);
    stateCode = isInt(g[1]) ? (g[1] as number) : null;
  }
  return { id, gameId, bye: f[TG.bye] !== null, players, stateCode };
}

/** GetTournamentDetails' result: the tournament, or `null` when the reply carries none. */
export function readTournamentDetails(bundle: ClassReader, body: Reader): TournamentDetail | null {
  if (!body.bool()) return null;
  const ret = record(bundle.readClass(TOURNAMENT_DETAILS_RETURN, body), TOURNAMENT_DETAILS_RETURN, 3);
  const t = ret[2];
  if (t === null) return null;
  const f = record(t, TOURNAMENT, TN_FIELDS);
  const id = f[TN.id];
  const teamSize = f[TN.teamSize];
  const perGame = f[TN.perGame];
  const rounds = f[TN.rounds];
  const reason = f[TN.cancelReason];
  if (!isInt(id) || !isInt(teamSize) || !isInt(perGame) || !optInt(rounds) || !optStr(reason)) {
    throw new TournamentFormatError('a Tournament lacks its id or sizes');
  }
  const playersDict = f[TN.players];
  if (!(playersDict === null || Array.isArray(playersDict))) throw new TournamentFormatError('no player dict');
  const players = (playersDict ?? []).map((e) => (Array.isArray(e) ? e[1] : null)).filter((p) => p !== null).map(readPlayer);
  const gameList = f[TN.games];
  if (!(gameList === null || Array.isArray(gameList))) throw new TournamentFormatError('no game list');
  return {
    id,
    type: named(TOURNAMENT_TYPES, f[TN.type]),
    state: named(TOURNAMENT_STATES, f[TN.state]),
    teamSize,
    perGame,
    rounds,
    groups: isInt(f[TN.groups]) ? (f[TN.groups] as number) : 0,
    startsAt: dateOf(f[TN.startsAt]),
    cancelReason: reason === '' ? null : reason,
    players,
    games: gameList === null ? null : gameList.filter((g) => g !== null).map(readGame),
    settings: readTemplate(f[TN.settings]),
  };
}

/** The tournaments I may show on my profile (GetFavoriteTournaments): each with its name, whether it shows, my placing. */
export interface FavoriteTournament {
  id: number;
  name: string | null;
  favorite: boolean;
  /** My placing (1 = won), when the reply carries one. */
  placed: number | null;
}

export function readFavoriteTournaments(bundle: ClassReader, body: Reader): FavoriteTournament[] {
  if (!body.bool()) return [];
  const f = record(bundle.readClass(FAVORITES_RETURN, body), FAVORITES_RETURN, 3);
  const names = f[0];
  const favs = f[1];
  const placed = f[2];
  if (!(names === null || Array.isArray(names)) || !(favs === null || Array.isArray(favs)) || !(placed === null || Array.isArray(placed))) {
    throw new TournamentFormatError('no favourites lists');
  }
  const favSet = new Set((favs ?? []).filter(isInt));
  const placeOf = new Map<number, number>();
  for (const e of placed ?? []) if (Array.isArray(e) && isInt(e[0]) && isInt(e[1])) placeOf.set(e[0], e[1]);
  const out: FavoriteTournament[] = [];
  for (const e of names ?? []) {
    if (!Array.isArray(e) || !isInt(e[0])) continue;
    out.push({ id: e[0], name: typeof e[1] === 'string' ? e[1] : null, favorite: favSet.has(e[0]), placed: placeOf.get(e[0]) ?? null });
  }
  // A favourite the reply names without a name still shows.
  for (const id of favSet) if (!out.some((t) => t.id === id)) out.push({ id, name: null, favorite: true, placed: placeOf.get(id) ?? null });
  return out;
}

/** How many games joining commits to, from the format: our arithmetic, never war.app's figure. */
export interface GamesCommitment {
  min: number | null;
  max: number | null;
  basis: string;
}

export function gamesCommitment(t: Pick<TournamentDetail, 'type' | 'perGame' | 'rounds' | 'groups'>): GamesCommitment {
  const r = t.rounds;
  switch (t.type) {
    case 'single-elimination':
      return r === null
        ? { min: 1, max: null, basis: 'Single elimination: one game a round until you lose; the round count was not read.' }
        : { min: 1, max: r, basis: `Single elimination over ${r} rounds: one game a round until you lose (a bye skips one).` };
    case 'double-elimination':
      return r === null
        ? { min: 2, max: null, basis: 'Double elimination: out after two losses; the round count was not read.' }
        : { min: 2, max: 2 * r + 1, basis: `Double elimination over ${r} rounds: out after two losses, so at least 2 games and about ${2 * r + 1} at most (winners' and losers' brackets and the final; our estimate).` };
    case 'round-robin':
      return t.perGame > 1
        ? { min: t.perGame - 1, max: t.perGame - 1, basis: `Round robin among ${t.perGame} teams: one game against each other team.` }
        : { min: null, max: null, basis: 'Round robin: one game against each other entrant; the entrant count was not read.' };
    case 'cup': {
      const group = t.perGame > 1 ? t.perGame - 1 : null;
      const knockout = t.groups > 0 ? Math.ceil(Math.log2(2 * t.groups)) : null;
      return {
        min: group,
        max: group !== null && knockout !== null ? group + knockout : null,
        basis: `Cup: one game against each other team in a group of ${t.perGame}${t.groups > 0 ? `, then up to ${knockout} knockout rounds for the top two of ${t.groups} groups` : ''} (our estimate).`,
      };
    }
    default:
      return { min: null, max: null, basis: 'The tournament type was not read.' };
  }
}
