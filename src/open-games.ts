// Open games: the list war.app's OpenGames page embeds, decoded by the client
// bundle's own GameInfo reader and normalized into what a player picks a game by.
//
// VERIFIED 2026-11-12 (docs/PLAN-OPEN-GAMES.md): `GET /MultiPlayer/OpenGames`
// carries `<script type="text/plain" id="AllOpenGamesData">HEX</script>`; the
// client hex-decodes it and reads an int32 count, then that many
// `warlight.shared.GameInfo` records (no present flags). Field names are
// minified, so GameInfo and its GameInfoSettings are read by registered type
// name and fields by read order (positions below, each checked for its type),
// the same as `my-games.ts`. Each record must have exactly the client's field
// count: one with a field inserted or dropped would shift every position, so it
// throws OpenGamesFormatError (#133). Otherwise the reader stays loose: a record
// whose positions do not hold their types is skipped, a payload that stops
// decoding keeps what was read, and a missing or malformed payload is an empty
// list with a note.
// Whatever the record does not carry reliably is omitted, never guessed.

import { McpToolError } from '@chrischall/mcp-utils';
import { armiesToTake } from './analysis/combat.js';
import { DEFAULT_BASE_INCOME } from './analysis/player.js';
import { cardTypeName } from './cards.js';
import { colorIndexOf } from './join-color.js';
import type { ClassReader } from './live.js';
import type { GameSettings } from './normalize.js';
import { GAME_INFO, GAME_INFO_FIELDS, GAME_INFO_PLAYER, GAME_INFO_PLAYER_FIELDS, randomTeamsText, type RandomTeams } from './my-games.js';
import { Reader } from './protocol/codec.js';
import { fields, isObj, type DecodedRecord } from './protocol/decoded.js';
import type { ReadBudget } from './protocol/interp.js';
import { holdsSeat, playerStateName } from './player-states.js';
import { carriesTeam } from './teams.js';
import { isInt, isIntArray, isNum } from './scalars.js';

export const OPEN_GAMES_URL = 'https://war.app/MultiPlayer/OpenGames';
export { GAME_INFO };
const GAME_INFO_SETTINGS = 'warlight.shared.GameInfoSettings';

/**
 * The most records an OpenGames payload may claim. The count is read from the payload, and each
 * record is a run of the downloaded bundle's reader, so it is bounded: the page lists a few hundred
 * open games at most, and this is far above that.
 */
export const MAX_OPEN_GAMES = 5_000;

/** GameInfo field positions in read order. */
const GI = {
  randomNumTeams: 0,
  randomTeamsOf: 1,
  entryFee: 4,
  prize: 5,
  bootTime: 6,
  gameId: 8,
  mapId: 11,
  maxPlayers: 13,
  name: 14,
  openSeats: 16,
  players: 17,
  realTime: 20,
  settings: 22,
  tournament: 26,
} as const;
/**
 * GameInfoTournament (#423): the coin structure, a number, and the tournament's id (verified live 2026-11-22: the id of
 * both of my tournament games was in war.app's `/API/GameIDFeed?TournamentID=` list; 54 other games held no record).
 */
const GAME_INFO_TOURNAMENT = 'warlight.shared.GameInfoTournament';
const GAME_INFO_TOURNAMENT_FIELDS = 3;
const GT = { tournamentId: 2 } as const;
/** GameInfoPlayer: the colour (an optional GameColor), the in-game id, the state (GamePlayerState) and the team. */
// `ai` is the client's IsAI (GameInfoPlayer is built from GamePlayer's get_IsAI in that place; read from the bundle).
// `name` is the player's name, the field GetMyGames reads (`src/my-games.ts`, a string or null; #769).
const GP = { color: 0, ai: 4, name: 5, id: 6, state: 7, team: 8 } as const;

/** GameInfoSettings field positions in read order. */
const GS = {
  armyCap: 0,
  autoDist: 1,
  bonusArmiesPer: 2,
  settingsString: 3,
  attackOnly: 4,
  transferOnly: 5,
  commerce: 6,
  defensiveKillRate: 7,
  distribution: 9,
  commanders: 10,
  overriddenBonuses: 11,
  bankingBoot: 12,
  localDeployments: 13,
  luck: 14,
  minArmies: 15,
  /** MoveOrderEnum (read from the bundle, #132): 0 Random, 1 Cycle, 2 NoLuckCycle. */
  moveOrder: 16,
  multiAttack: 17,
  noSplit: 18,
  wastelands: 19,
  offensiveKillRate: 20,
  oneArmyStandsGuard: 21,
  ranked: 22,
  roundingMode: 23,
} as const;
/** GameInfoSettings' whole field count (as the client's reader has it, 2026-11-14). */
const GAME_INFO_SETTINGS_FIELDS = 24;
/** The distribution mode of a custom scenario. */
const DIST_CUSTOM_SCENARIO = -3;
const DEFAULT_MIN_ARMIES = 5;
const DEFAULT_OFFENSIVE = 0.6;
const DEFAULT_DEFENSIVE = 0.7;
const DEFAULT_ROUNDING = 1;
/** MoveOrderEnum's NoLuckCycle: the first turn is a speed race (docs/WEB-PROTOCOL.md "Begin first turn"). */
const MOVE_ORDER_NO_LUCK_CYCLE = 2;
/** The rule naming a non-default base income (`Minimum armies per turn is <n>`). */
const RULE_MIN_ARMIES = 'Minimum armies per turn is';
/** #276: the rule naming a game without One Army Must Stand Guard (the guard-on rule is `One army must stand guard`). */
export const GUARD_OFF_RULE = 'One army must stand guard is off';
/** The rule naming overridden bonus values. */
const RULE_OVERRIDDEN_BONUSES = 'Overridden bonuses';
/** TimeSpans at or beyond this many ms are war.app's "never". */
const NEVER_MS = 922_336_666_814_565;

export type Pace = 'multi-day' | 'real-time';

/** One open game as the tool reports it. */
export interface OpenGame {
  id: number;
  /** Written by the game's creator. */
  name: string;
  url: string;
  pace: Pace;
  /** The boot time, e.g. `3d`, `1d12h`, `5m`; absent when it is "never". */
  bootTime?: string;
  bootTimeMinutes?: number;
  /** Players holding a seat (invited, declined and removed players excluded: src/player-states.ts). */
  players: number;
  openSeats: number;
  /** players + the seats kept for invited players + openSeats. */
  seats: number;
  /** A mega game's player cap. */
  maxPlayers?: number;
  teamGame: boolean;
  /** The signed-in account already holds a seat (set by the list tool; absent otherwise). */
  joined?: boolean;
  /**
   * A lottery — pure luck, nothing to plan (#217): `true` from a tiny map, `null` when the settings
   * fit the shape (base income 0, overridden bonuses) but the map size could not be read; absent
   * otherwise. Set by the tools ({@link lotteryOf}), never from the name.
   */
  lottery?: true | null;
  /** What {@link lottery} was decided from. */
  lotteryBasis?: string;
  /** Random teams of this size. */
  randomTeamsOf?: number;
  /** This many random teams (protocol 246; the client offers it instead of a size). */
  randomNumTeams?: number;
  /** The team of each open seat (team games only). */
  openSeatTeams?: number[];
  mapId: number;
  entryFeeCoins: number;
  prizeCoins: number;
  /** Cards in play, when the settings name them. */
  cards?: string[];
  /** The settings flags read from the record, in war.app's wording. */
  rules: string[];
  /** Rules the turn planner does not model yet (only for flags read from the record). */
  plannerGaps: string[];
  /** A tournament game (#423): the tournament's id, from the record's GameInfoTournament; absent when it has none. */
  tournamentId?: number;
}

/** What a join needs from a lobby but the list does not show. */
export interface OpenLobby {
  /** The in-game ids of the players holding a seat. */
  seatedPlayerIds: number[];
  /** The GameColor indices the lobby's players hold (declined and removed players included, as the client counts them). */
  colorsTaken: number[];
  /**
   * The players holding a seat: in-game id, team (-1: none), whether the seat is an AI (C4) and, when the record
   * carries one, the name (#769) — raw, third-party text: a tool shows it only through `untrustedText`.
   */
  seated: { id: number; team: number; ai: boolean; name?: string }[];
}

interface OpenGamesPage {
  games: OpenGame[];
  /** Per game id: its seated players and the colours taken. */
  lobbies: Map<number, OpenLobby>;
  /** "N games are being hidden due to prerequisites", when the page says so. */
  hiddenByPrerequisites?: number;
  /** Why the list is empty or partial. */
  note?: string;
}

/**
 * A GameInfo (or its player or settings record) without exactly the client's field count: the
 * client added, dropped or moved a field, so every position read would be another field's (#133).
 */
export class OpenGamesFormatError extends McpToolError {
  constructor(detail: string) {
    super(`war.app's open-games list arrived in an unexpected shape (${detail}).`, {
      kind: 'unknown',
      hint: 'The war.app client may have changed. warapp_my_games and warapp_get_game still work.',
    });
    this.name = 'OpenGamesFormatError';
  }
}

/** `o`'s fields, refused unless there are exactly `count` of them. */
function fieldsOf(o: DecodedRecord, type: string, count: number): unknown[] {
  const f = fields(o);
  if (f.length !== count) throw new OpenGamesFormatError(`a ${type.replace('warlight.shared.', '')} has ${f.length} fields, not ${count}`);
  return f;
}
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';

/** A TimeSpan in ms as war.app shows it: `3d`, `1d12h`, `6h`, `2h30m`, `5m`, `45s`. */
export function formatDuration(ms: number): string {
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor(ms / 3_600_000) % 24;
  const mins = Math.floor(ms / 60_000) % 60;
  if (days > 0) return hours > 0 ? `${days}d${hours}h` : `${days}d`;
  if (hours > 5) return `${hours}h`;
  if (hours > 0) return mins > 0 ? `${hours}h${mins}m` : `${hours}h`;
  if (mins > 0) return `${mins}m`;
  return `${Math.floor(ms / 1000) % 60}s`;
}

const pct = (rate: number) => Math.round(rate * 100);

export interface SettingsRead {
  rules: string[];
  gaps: string[];
  cards?: string[];
}

/** The settings string `<ver>;<f|r>;<card ids>;<p|b>;<o|p>;<m|n>`: cards and mods. */
function settingsString(s: string): { cards: number[]; mods: boolean } | undefined {
  const parts = s.split(';');
  if (!['1', '2', '3'].includes(parts[0] ?? '')) return undefined;
  const cards = (parts[2] ?? '')
    .split(',')
    .filter((c) => c.trim() !== '')
    .map(Number)
    .filter((n) => Number.isInteger(n));
  return { cards, mods: parts[0] === '3' && parts[5] === 'm' };
}

/** The flags a GameInfoSettings record carries; `undefined` when it is not one. */
export function readSettings(v: unknown): SettingsRead | undefined {
  if (!isObj(v) || v.$type !== GAME_INFO_SETTINGS) return undefined;
  const f = fieldsOf(v, GAME_INFO_SETTINGS, GAME_INFO_SETTINGS_FIELDS);
  const rules: string[] = [];
  const gaps: string[] = [];
  let cards: string[] | undefined;
  const boolField = (k: keyof typeof GS) => f[GS[k]] === true;

  const dist = f[GS.distribution];
  const scenario = isInt(dist) && dist === DIST_CUSTOM_SCENARIO;
  if (scenario) {
    rules.push('Custom scenario');
    gaps.push('Custom scenario');
  } else if (isBool(f[GS.autoDist])) {
    rules.push(f[GS.autoDist] ? 'Automatic distribution' : 'Manual distribution');
  }
  if (boolField('commanders')) {
    rules.push('Commanders');
    gaps.push('Commanders');
  }
  const ss = typeof f[GS.settingsString] === 'string' ? settingsString(f[GS.settingsString] as string) : undefined;
  if (ss?.cards.length) {
    cards = ss.cards.map(cardTypeName);
    rules.push(`Cards: ${cards.join(', ')}`);
  }
  const commerce = f[GS.commerce];
  if (isInt(commerce)) {
    rules.push(`Commerce (${commerce === 0 ? 'no army multiplier' : `army multiplier of ${commerce}`})`);
    gaps.push('Commerce');
  }
  const banking = f[GS.bankingBoot];
  if (isNum(banking) && banking > 0 && banking < NEVER_MS) rules.push(`Start with ${formatDuration(banking)} banked`);
  const waste = f[GS.wastelands];
  if (isInt(waste) && waste > 0 && !scenario) rules.push('Wastelands');
  if (boolField('oneArmyStandsGuard')) rules.push('One army must stand guard');
  else if (f[GS.oneArmyStandsGuard] === false) {
    // #276: a rule, no longer a planner gap — the planner keeps a second line inside a held bonus,
    // raids one step deeper and retakes for free with the guard off (plan/guard-off.ts).
    rules.push(GUARD_OFF_RULE);
  }
  const luck = f[GS.luck];
  const lucky = isNum(luck) && luck !== 0;
  if (lucky) rules.push(`Luck modifier ${pct(luck)}%`);
  const rounding = f[GS.roundingMode];
  const oddRounding = isInt(rounding) && rounding !== DEFAULT_ROUNDING;
  if (oddRounding) rules.push(`Non-default rounding mode (${rounding})`);
  if (lucky || oddRounding) {
    gaps.push('Luck or rounding — attacks are chances: sized for 95% with luck on (certain otherwise), holds for at most a 5% fall');
  }
  if (f[GS.ranked] === false) rules.push('Practice game');
  const minArmies = f[GS.minArmies];
  if (isInt(minArmies) && minArmies !== DEFAULT_MIN_ARMIES) rules.push(`${RULE_MIN_ARMIES} ${minArmies}`);
  const per = f[GS.bonusArmiesPer];
  if (isInt(per) && per > 0) {
    // Modelled since #38 (docs/WARAPP-API.md "Income"): a rule, not a gap.
    rules.push(`Extra army for every ${per} ${per === 1 ? 'territory' : 'territories'}`);
  }
  if (boolField('overriddenBonuses')) rules.push(RULE_OVERRIDDEN_BONUSES);
  if (boolField('attackOnly') || boolField('transferOnly')) {
    rules.push(
      boolField('attackOnly') && boolField('transferOnly')
        ? 'Can attack-only and transfer-only'
        : boolField('attackOnly')
          ? 'Can attack-only'
          : 'Can transfer-only',
    );
  }
  if (ss?.mods) {
    rules.push('Mods');
    gaps.push('Mods');
  }
  // Modelled since #29 (the planner's Local Deployment pools): a rule, not a gap.
  if (boolField('localDeployments')) rules.push('Local deployments');
  if (boolField('noSplit')) rules.push('No-split mode');
  const cap = f[GS.armyCap];
  if (isNum(cap)) {
    rules.push(`Army cap: ${cap}× income`);
    gaps.push('Army cap');
  }
  const off = f[GS.offensiveKillRate];
  const def = f[GS.defensiveKillRate];
  if (isNum(off) && isNum(def) && (pct(off) !== pct(DEFAULT_OFFENSIVE) || pct(def) !== pct(DEFAULT_DEFENSIVE))) {
    // Modelled since #28 (every capture is sized at the game's rates): a rule, not a gap.
    rules.push(`Kill rates: offensive ${pct(off)}%, defensive ${pct(def)}%`);
  }
  if (boolField('multiAttack')) rules.push('Multi-attack');
  if (f[GS.moveOrder] === MOVE_ORDER_NO_LUCK_CYCLE) {
    rules.push('Speed first turn (No-luck cycle move order)');
    gaps.push('Speed first turn — the board stays hidden until Begin (warapp_begin_turn), and whoever orders fastest moves first');
  }
  return { rules, gaps, ...(cards ? { cards } : {}) };
}

interface LobbyPlayer {
  id: number;
  team: number;
  seated: boolean;
  /** An invitation not yet accepted: no seat yet, but one is kept for them. */
  invited: boolean;
  /** The GameColor index, or null when the player has none. */
  color: number | null;
  /** An AI seat (read loosely: anything but `true` is human). */
  ai: boolean;
  /** The player's name (read loosely: absent unless a non-empty string). */
  name?: string;
}

/** One GameInfoPlayer record, or `undefined` when it does not fit. */
function lobbyPlayer(p: unknown): LobbyPlayer | undefined {
  if (!isObj(p) || p.$type !== GAME_INFO_PLAYER) return undefined;
  const f = fieldsOf(p, GAME_INFO_PLAYER, GAME_INFO_PLAYER_FIELDS);
  const id = f[GP.id];
  const state = f[GP.state];
  const team = f[GP.team];
  const color = colorIndexOf(f[GP.color]);
  if (!isInt(id) || !isInt(state) || !isInt(team)) return undefined;
  const stateName = playerStateName(state);
  const name = f[GP.name];
  return {
    id,
    team,
    seated: holdsSeat(stateName),
    invited: stateName === 'Invited',
    color: color ?? null,
    ai: f[GP.ai] === true,
    ...(typeof name === 'string' && name !== '' ? { name } : {}),
  };
}

/**
 * One decoded GameInfo as an open game and its lobby; `undefined` when it is not a GameInfo or a
 * position read does not hold its type. A record without the client's field count throws.
 */
function readOpenGame(record: unknown): { game: OpenGame; lobby: OpenLobby } | undefined {
  if (!isObj(record) || record.$type !== GAME_INFO) return undefined;
  const f = fieldsOf(record, GAME_INFO, GAME_INFO_FIELDS);
  const id = f[GI.gameId];
  const name = f[GI.name];
  const mapId = f[GI.mapId];
  const realTime = f[GI.realTime];
  const seats = f[GI.openSeats];
  const players = f[GI.players];
  if (!isInt(id) || !(name === null || typeof name === 'string') || !isInt(mapId) || !isBool(realTime)) return undefined;
  if (!(seats === null || isIntArray(seats)) || !(players === null || Array.isArray(players))) return undefined;

  const openSeatTeams = seats ?? [];
  const all = (players ?? []).map(lobbyPlayer).filter((p): p is LobbyPlayer => p !== undefined);
  const seated = all.filter((p) => p.seated);
  const invited = all.filter((p) => p.invited).length;
  const randomTeamsOf = f[GI.randomTeamsOf];
  const randomNumTeams = f[GI.randomNumTeams];
  const random: RandomTeams | undefined =
    isInt(randomNumTeams) && randomNumTeams > 0
      ? { randomNumTeams }
      : isInt(randomTeamsOf) && randomTeamsOf > 0
        ? { randomTeamsOf }
        : undefined;
  // The client's own test (its "Team Game" settings icon): random teams, or any player
  // record — whatever its state — or open seat carrying a team.
  const teamGame = random !== undefined || all.some((p) => carriesTeam(p.team)) || openSeatTeams.some(carriesTeam);
  const settings = readSettings(f[GI.settings]);
  const rules = [...(settings?.rules ?? [])];
  if (teamGame) rules.push(random !== undefined ? `Team game (${randomTeamsText(random)})` : 'Team game');

  const game: OpenGame = {
    id,
    name: name ?? '',
    url: `https://war.app/MultiPlayer?GameID=${id}`,
    pace: realTime ? 'real-time' : 'multi-day',
    players: seated.length,
    openSeats: openSeatTeams.length,
    seats: seated.length + invited + openSeatTeams.length,
    teamGame,
    mapId,
    entryFeeCoins: isInt(f[GI.entryFee]) ? (f[GI.entryFee] as number) : 0,
    prizeCoins: isInt(f[GI.prize]) ? (f[GI.prize] as number) : 0,
    rules,
    plannerGaps: settings?.gaps ?? [],
  };
  const boot = f[GI.bootTime];
  if (isNum(boot) && boot > 0 && boot < NEVER_MS) {
    game.bootTime = formatDuration(boot);
    game.bootTimeMinutes = Math.round(boot / 60_000);
  }
  const max = f[GI.maxPlayers];
  if (isInt(max) && max > 0) game.maxPlayers = max;
  if (random !== undefined) Object.assign(game, random);
  if (teamGame) game.openSeatTeams = openSeatTeams;
  if (settings?.cards) game.cards = settings.cards;
  const tournamentId = tournamentOf(f[GI.tournament]);
  if (tournamentId !== undefined) game.tournamentId = tournamentId;
  const colorsTaken = [...new Set(all.map((p) => p.color).filter((c): c is number => c !== null))];
  return {
    game: orderKeys(game),
    lobby: {
      seatedPlayerIds: seated.map((p) => p.id),
      colorsTaken,
      seated: seated.map((p) => ({ id: p.id, team: p.team, ai: p.ai, ...(p.name !== undefined ? { name: p.name } : {}) })),
    },
  };
}

/**
 * One GameInfo from anywhere (#633: GetMyGames' record of a game I am invited to, read as the open-games list reads
 * its own), as an open game and its lobby; `undefined` when it does not fit. A record without the client's field
 * count throws {@link OpenGamesFormatError}.
 */
export function openGameOf(record: unknown): { game: OpenGame; lobby: OpenLobby } | undefined {
  return readOpenGame(record);
}

/** GameInfoPlayer field 1: the client's ColorLockedIn (read from the bundle: the lobby sends no colour when it is set). */
const GP_COLOR_LOCKED = 1;

/** My seat in a GameInfo (#633): its state name, its colour, and whether the host locked the colour in. */
export interface InvitedSeat {
  state: string;
  color: number | null;
  /** `null` when the field does not read as a bool. */
  colorLocked: boolean | null;
}

/** The seat of in-game id `me` in a GameInfo record; `undefined` when the record holds no such player. */
export function seatIn(record: unknown, me: number): InvitedSeat | undefined {
  if (!isObj(record) || record.$type !== GAME_INFO) return undefined;
  const players = fields(record)[GI.players];
  if (!Array.isArray(players)) return undefined;
  for (const p of players) {
    const read = lobbyPlayer(p);
    if (read?.id !== me || !isObj(p)) continue;
    const locked = fields(p)[GP_COLOR_LOCKED];
    const state = fields(p)[GP.state] as number;
    return { state: playerStateName(state), color: read.color, colorLocked: isBool(locked) ? locked : null };
  }
  return undefined;
}

/** The tournament id a GameInfoTournament carries (#423); undefined for none or a shape this server does not know. */
function tournamentOf(v: unknown): number | undefined {
  if (!isObj(v) || v.$type !== GAME_INFO_TOURNAMENT) return undefined;
  const f = fields(v);
  if (f.length !== GAME_INFO_TOURNAMENT_FIELDS) return undefined;
  const id = f[GT.tournamentId];
  return isInt(id) && id > 0 ? id : undefined;
}

/** `games` with `joined: true` on each lobby where the in-game id `me` holds a seat. */
export function markJoined(games: readonly OpenGame[], lobbies: ReadonlyMap<number, OpenLobby>, me: number): OpenGame[] {
  return games.map((g) => (lobbies.get(g.id)?.seatedPlayerIds.includes(me) ? orderKeys({ ...g, joined: true }) : g));
}

/** `game` with a lottery verdict ({@link lotteryOf}) set, in the record's key order. */
export function withLottery(game: OpenGame, verdict: { lottery: true | null; lotteryBasis: string }): OpenGame {
  return orderKeys({ ...game, ...verdict });
}

const KEY_ORDER: Array<keyof OpenGame> = [
  'id', 'name', 'url', 'pace', 'bootTime', 'bootTimeMinutes', 'players', 'openSeats', 'seats', 'maxPlayers',
  'teamGame', 'joined', 'tournamentId', 'lottery', 'lotteryBasis', 'randomTeamsOf', 'randomNumTeams', 'openSeatTeams', 'mapId', 'entryFeeCoins', 'prizeCoins', 'cards', 'rules', 'plannerGaps',
];
function orderKeys(g: OpenGame): OpenGame {
  const out: Record<string, unknown> = {};
  for (const k of KEY_ORDER) if (g[k] !== undefined) out[k] = g[k];
  return out as unknown as OpenGame;
}

const PAYLOAD_RE = /<script\b[^>]*\bid=["']AllOpenGamesData["'][^>]*>([\s\S]*?)<\/script>/i;
const HIDDEN_RE = /(\d+)\s+games?\s+(?:is|are)\s+being\s+hidden\s+due\s+to\s+prerequisites/i;

function hexBytes(hex: string): Uint8Array | undefined {
  const h = hex.replace(/\s+/g, '');
  if (h.length === 0 || h.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(h)) return undefined;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
}

const UNREADABLE = "war.app's open-games data could not be read (the client may have changed).";

/**
 * The open games a signed-in OpenGames page lists. A missing, malformed or truncated payload is a
 * note; a record without the client's field count throws {@link OpenGamesFormatError}.
 */
export function parseOpenGamesPage(html: string, bundle: ClassReader): OpenGamesPage {
  const out: OpenGamesPage = { games: [], lobbies: new Map() };
  const hidden = HIDDEN_RE.exec(html);
  if (hidden) out.hiddenByPrerequisites = Number(hidden[1]);
  const m = PAYLOAD_RE.exec(html);
  if (!m) {
    out.note = 'The OpenGames page had no open-games data — war.app may have signed this session out.';
    return out;
  }
  const bytes = hexBytes(m[1] ?? '');
  if (!bytes) {
    out.note = UNREADABLE;
    return out;
  }
  const reader = new Reader(bytes);
  let count: number;
  try {
    count = reader.int32();
  } catch {
    out.note = UNREADABLE;
    return out;
  }
  if (count < 0 || count > MAX_OPEN_GAMES) {
    out.note = UNREADABLE;
    return out;
  }
  let read = 0;
  // One step budget for the whole payload, so the reader's CPU is bounded per page, not per record.
  const budget: ReadBudget = { spent: 0 };
  try {
    for (; read < count; read++) {
      const before = reader.position;
      const record = bundle.readClass(GAME_INFO, reader, budget);
      // A GameInfo always takes bytes; one that takes none means the rest would repeat it endlessly.
      if (reader.position === before) throw new Error('a GameInfo record took no bytes');
      const read = readOpenGame(record);
      if (read) {
        out.games.push(read.game);
        out.lobbies.set(read.game.id, read.lobby);
      }
    }
  } catch (e) {
    // A shifted layout is the client changing, not a damaged payload: say so loudly.
    if (e instanceof OpenGamesFormatError) throw e;
    // Records are back to back with no lengths: after a failed one the rest cannot be found.
    out.note = `${UNREADABLE} Read ${read} of ${count} games before: ${e instanceof Error ? e.message : String(e)}`;
  }
  return out;
}

interface OpenGameFilters {
  /** Default `multi-day`. */
  pace?: Pace | 'both';
  /** At most this many seats (players + open seats, or a mega game's cap). */
  max_players?: number;
  /** Only games without an entry fee (default true). */
  free_only?: boolean;
  /** Leave out team games (default true). */
  exclude_teams?: boolean;
  limit?: number;
}

/** The games matching `filters`, in war.app's order. */
export function filterOpenGames(games: readonly OpenGame[], filters: OpenGameFilters): OpenGame[] {
  const pace = filters.pace ?? 'multi-day';
  const freeOnly = filters.free_only ?? true;
  const noTeams = filters.exclude_teams ?? true;
  const out = games.filter(
    (g) =>
      (pace === 'both' || g.pace === pace) &&
      (!freeOnly || g.entryFeeCoins === 0) &&
      (!noTeams || !g.teamGame) &&
      (filters.max_players === undefined || (g.maxPlayers ?? g.seats) <= filters.max_players),
  );
  return filters.limit === undefined ? out : out.slice(0, filters.limit);
}

/** The join preview's neutral-cost screen (#132), from a lobby's GameFeed settings. */
export interface JoinScreen {
  /** The smaller of the two neutral sizes the settings name (outside and inside the distribution). */
  cheapestNeutral: number;
  /** Armies to take it at the game's kill rates (no luck margin); null when attackers cannot kill. */
  armiesToTake: number | null;
  baseIncome: number;
  /** armiesToTake / baseIncome, one decimal; null when it cannot be taken. */
  turnsOfBaseIncome: number | null;
  /** The cheapest neutral costs no more than one turn of base income. */
  passes: boolean;
}

/**
 * What a lobby's GameFeed settings add to the join preview, which the open-games record does
 * not carry (#132): the neutral-cost screen — a game whose cheapest neutral costs more than a
 * turn of base income expands slowly, and live one cost five turns of income — and Light Fog.
 * Pure; `screen` is absent when the settings name no neutral size.
 */
export function feedScreen(s: GameSettings): { screen?: JoinScreen; gaps: string[] } {
  const gaps: string[] = [];
  let screen: JoinScreen | undefined;
  const sizes = [s.initialNonDistributionArmies, s.initialNeutralsInDistribution].filter(
    (n): n is number => n !== undefined && Number.isFinite(n) && n >= 0,
  );
  if (sizes.length) {
    const cheapest = Math.min(...sizes);
    const base = s.minimumArmyBonus ?? DEFAULT_BASE_INCOME;
    const armies = armiesToTake(cheapest, {
      ...(s.offensiveKillRate !== undefined ? { offensiveKillRate: s.offensiveKillRate } : {}),
      ...(s.defensiveKillRate !== undefined ? { defensiveKillRate: s.defensiveKillRate } : {}),
    });
    const turns = armies === null || base <= 0 ? null : Math.round((armies / base) * 10) / 10;
    const passes = armies !== null && armies <= base;
    screen = { cheapestNeutral: cheapest, armiesToTake: armies, baseIncome: base, turnsOfBaseIncome: turns, passes };
    if (!passes) {
      gaps.push(
        armies === null
          ? `Costly neutrals — at these kill rates the cheapest (${cheapest}) cannot be taken`
          : `Costly neutrals — the cheapest (${cheapest}) takes ${armies} armies, ${turns ?? '∞'} turns of base income (${base}): expansion is slow`,
      );
    }
  }
  if (s.fog === 'LightFog') {
    gaps.push('Light Fog — owners show everywhere but armies only near you; the planner counts every unseen stack as unknown');
  }
  return { ...(screen ? { screen } : {}), gaps };
}

/** The owner's joining policy (#134): at most this many seats (1v1 preferred). */
const POLICY_MAX_SEATS = 4;
/** …and a boot time of at least 12 hours (owner, 2026-11-14: a 12-hour boot is fine; near-real-time means a boot in minutes). */
const POLICY_MIN_BOOT_MINUTES = 12 * 60;

/** Whether a lobby keeps the joining policy (#423: `warapp_join_game` refuses a break unless `override_policy` is given). */
interface JoinPolicy {
  /** true: keeps it; false: breaks it; null: nothing broke, but part of it could not be checked. */
  passes: boolean | null;
  /** Each rule the lobby breaks, in policy order. */
  breaks: string[];
  /** What could not be checked (the neutral cost needs the lobby's GameFeed settings). */
  unchecked?: string[];
  /** What the policy warns about but never refuses (#423, owner 2026-11-22: a tournament game). */
  warnings?: string[];
}

/**
 * The owner's joining policy (#134), checked against an open game and, when GameFeed could read
 * the lobby, its neutral-cost screen: no Commerce, mods or custom scenarios; the cheapest neutral
 * costs at most one turn of base income; at most four seats; a boot time of at least 12 hours (no
 * boot time — war.app's "never" — keeps it); no lotteries (#217: `game.lottery`; a likely one whose
 * map size went unread breaks it too). Lobbies are not counted against the game cap. Pure.
 */
export function joiningPolicy(game: OpenGame, screen?: JoinScreen | null, account?: JoinAccount): JoinPolicy {
  const breaks = policyBreaks(game, screen, account).map((b) => b.text);
  const warnings = policyWarnings(game);
  const warned = warnings.length ? { warnings } : {};
  if (breaks.length) return { passes: false, breaks, ...warned };
  const unchecked: string[] = [];
  if (!screen) unchecked.push("the cheapest neutral's cost");
  if (account && account.attendedGames === undefined) unchecked.push('how many games I am playing');
  if (account && account.negativeBonus === undefined) unchecked.push("whether the map has a negative bonus");
  return unchecked.length ? { passes: null, breaks, unchecked, ...warned } : { passes: true, breaks, ...warned };
}

/**
 * What the joining policy warns about but never refuses (#423; owner 2026-11-22: a tournament game warns, it never
 * refuses; a game from a template already running is allowed with no preference, so it is not here). Pure.
 */
export function policyWarnings(game: OpenGame): string[] {
  const out: string[] = [];
  if (game.tournamentId !== undefined) {
    out.push(
      `A tournament game (tournament ${game.tournamentId}): it counts in the tournament, a surrender or boot is a loss there, ` +
        'and a vote to end is not allowed — join only meaning to play it out',
    );
  }
  return out;
}

/**
 * The owner's cap on games played at once (2026-11-22: 15): a game being played or picked, my seat playing; lobbies
 * are not counted. Joining at the cap breaks the policy.
 */
export const ATTENDED_GAMES_LIMIT = 15;

/** What the policy needs from the account and the lobby's map, beyond the open-games record (#423; absent: not checked). */
export interface JoinAccount {
  /** Games I am playing now (`attendedGames`, src/my-games.ts); undefined: the list could not be read. */
  attendedGames?: number | undefined;
  /** The lobby's map has a bonus worth less than 0 (after the game's overrides); undefined: the map could not be read. */
  negativeBonus?: boolean | undefined;
}

/** The joining policy's checks, by code, in policy order (#437: the decision log's join context). */
export const POLICY_CHECKS = [
  'commerce',
  'mods',
  'custom-scenario',
  'neutral-cost',
  'seats',
  'boot-time',
  'lottery',
  'local-deployment',
  'commanders',
  'no-split',
  'army-cap',
  'multi-attack',
  'kill-rates',
  'attended-games',
  'negative-bonus',
] as const;
export type PolicyCheck = (typeof POLICY_CHECKS)[number];

/** Each rule `game` breaks, its code and the policy's words, in policy order. Pure. */
function policyBreaks(game: OpenGame, screen?: JoinScreen | null, account?: JoinAccount): { code: PolicyCheck; text: string }[] {
  const breaks: { code: PolicyCheck; text: string }[] = [];
  if (game.rules.some((r) => r.startsWith('Commerce'))) breaks.push({ code: 'commerce', text: 'Commerce — the policy joins no Commerce games' });
  if (game.rules.includes('Mods')) breaks.push({ code: 'mods', text: 'Mods — the policy joins no mod games' });
  if (game.rules.includes('Custom scenario')) breaks.push({ code: 'custom-scenario', text: 'Custom scenario — the policy joins no custom scenarios' });
  if (screen && !screen.passes) {
    breaks.push({
      code: 'neutral-cost',
      text:
        screen.armiesToTake === null
          ? 'Costly neutrals — the cheapest cannot be taken at these kill rates; the policy is at most one turn of base income'
          : `Costly neutrals — the cheapest takes ${screen.armiesToTake} armies, ${screen.turnsOfBaseIncome ?? '∞'} turns of base income; the policy is at most one turn`,
    });
  }
  // #423: handicap rules (12 of 26 games played under them): each one is a break, so a join needs an explicit override.
  if (game.rules.includes('Local deployments')) breaks.push({ code: 'local-deployment', text: 'Local Deployment — the policy joins no Local Deployment games' });
  if (game.rules.includes('Commanders')) breaks.push({ code: 'commanders', text: 'Commanders — the policy joins no Commanders games' });
  if (game.rules.includes('No-split mode')) breaks.push({ code: 'no-split', text: 'No-Split — the policy joins no No-Split games' });
  if (game.rules.some((r) => r.startsWith('Army cap'))) breaks.push({ code: 'army-cap', text: 'An army cap — the policy joins no capped games' });
  if (game.rules.includes('Multi-attack')) breaks.push({ code: 'multi-attack', text: 'Multi-Attack — the policy joins no Multi-Attack games' });
  if (game.rules.some((r) => r.startsWith('Kill rates'))) breaks.push({ code: 'kill-rates', text: 'Kill rates other than 60/70 — the policy joins only the default rates' });
  const seats = game.maxPlayers ?? game.seats;
  if (seats > POLICY_MAX_SEATS) breaks.push({ code: 'seats', text: `${seats} seats — the policy is 1v1 or at most four players` });
  if (game.bootTimeMinutes !== undefined && game.bootTimeMinutes < POLICY_MIN_BOOT_MINUTES) {
    breaks.push({ code: 'boot-time', text: `Boot time ${game.bootTime} — the policy wants at least 12 hours` });
  }
  if (game.lottery === true) breaks.push({ code: 'lottery', text: `Lottery (${game.lotteryBasis ?? 'a tiny map'}) — pure luck; the policy joins no lotteries` });
  // A likely lottery (the lottery shape, map size unread) breaks the policy too: a caller filtering on
  // breaks must not let one through (#217 live check).
  if (game.lottery === null) breaks.push({ code: 'lottery', text: `Likely a lottery (${game.lotteryBasis ?? 'map size not read'}) — the policy joins no lotteries` });
  if (account?.attendedGames !== undefined && account.attendedGames >= ATTENDED_GAMES_LIMIT) {
    breaks.push({ code: 'attended-games', text: `${account.attendedGames} games already being played — the policy is at most ${ATTENDED_GAMES_LIMIT} at once` });
  }
  if (account?.negativeBonus === true) breaks.push({ code: 'negative-bonus', text: 'The map has a negative bonus — the policy joins no negative-bonus maps' });
  return breaks;
}

/**
 * {@link joiningPolicy} by code (#437): the checks broken, passed and not checked (the neutral cost without
 * the lobby's screen), and the verdict. Pure.
 */
export function policyChecks(game: OpenGame, screen?: JoinScreen | null, account?: JoinAccount): { passes: boolean | null; broke: PolicyCheck[]; passed: PolicyCheck[]; unchecked: PolicyCheck[] } {
  const broke = [...new Set(policyBreaks(game, screen, account).map((b) => b.code))];
  const unchecked: PolicyCheck[] = screen ? [] : ['neutral-cost'];
  // The two account checks run only when the caller gave an account (the list tool has none: not evaluated, not unchecked).
  if (account && account.attendedGames === undefined) unchecked.push('attended-games');
  if (account && account.negativeBonus === undefined) unchecked.push('negative-bonus');
  const notEvaluated: PolicyCheck[] = account ? [] : ['attended-games', 'negative-bonus'];
  const passed = POLICY_CHECKS.filter((c) => !broke.includes(c) && !unchecked.includes(c) && !notEvaluated.includes(c));
  return { passes: broke.length ? false : unchecked.length ? null : true, broke, passed, unchecked };
}

/**
 * A map of at most this many territories makes a lottery (#217): every player starts on (or next
 * to) everything there is, so the game is decided by the luck of the distribution and the move
 * order — nothing the planner can learn from. The live case: 2 territories, base income 0, one
 * overridden +1 bonus.
 */
export const LOTTERY_MAX_TERRITORIES = 4;

/** Whether a lobby's settings fit the lottery shape read so far: base income 0 and overridden bonuses. */
export function lotteryShape(game: OpenGame): boolean {
  return game.rules.includes(`${RULE_MIN_ARMIES} 0`) && game.rules.includes(RULE_OVERRIDDEN_BONUSES);
}

/**
 * Whether an open game is a lottery (#217), from its data, never its name: a map of at most
 * {@link LOTTERY_MAX_TERRITORIES} territories (`territories`, when the map could be read) is one;
 * without the map size, settings with base income 0 and overridden bonuses make it a likely one
 * (`null`). `undefined` when it is not one. Pure.
 */
export function lotteryOf(game: OpenGame, territories?: number): { lottery: true | null; lotteryBasis: string } | undefined {
  const shape: string[] = [];
  if (game.rules.includes(`${RULE_MIN_ARMIES} 0`)) shape.push('base income 0');
  if (game.rules.includes(RULE_OVERRIDDEN_BONUSES)) shape.push('overridden bonuses');
  if (territories !== undefined) {
    if (territories > LOTTERY_MAX_TERRITORIES) return undefined;
    return { lottery: true, lotteryBasis: [`${territories}-territory map`, ...shape].join(', ') };
  }
  return lotteryShape(game) ? { lottery: null, lotteryBasis: `${shape.join(', ')}; map size not read` } : undefined;
}
