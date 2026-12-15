// Clans and clan wars (#639). Read from the 6.09 client bundle, UNVERIFIED live (docs/WEB-PROTOCOL.md, "Clans").
//
// Every reply is decoded by the client bundle's own readers by stable type name, fields by read order (never their
// minified names). The parsers project an ALLOWLIST and nothing else leaves them:
//   - a clan: its id, name, creator's id, creation time, whether (and until when) it is open to join, and from a
//     clan's own page its tagline, bio and link (the clan's words: third-party text, cleaned by the tool);
//   - a member: the player id, name, level, clan title (the clan's words), whether a manager, and whether
//     online now (owner decision 2026-12-15: the yes/no of the client's 6.10 green dot). A member's
//     last-seen time itself, membership flag, colour and the record's other fields are never read out;
//   - a clan war: its id, whether it has ended, the standings (clan id, name, points, wins and participants today,
//     final rank) and its games (game id, day, template, the clans and players in it, the winning clan).
// The invited players' ids are read only to say whether the signed-in account is invited (a tool reports that flag,
// never the list: whom a clan invited is the clan's business).

import { McpToolError } from '@chrischall/mcp-utils';
import type { ClassReader } from './live.js';
import type { Reader } from './protocol/codec.js';
import { type DecodedRecord, fields, isObj } from './protocol/decoded.js';
import { intOrNull, isInt, isNum } from './scalars.js';

export const CLAN = 'warlight.shared.Clan';
export const CLAN_DATA = 'warlight.shared.ClanData';
export const CLAN_FOR_CLIENT = 'warlight.shared.ClanForClient';
export const CLAN_INFO = 'warlight.shared.ClanInfo';
export const CLAN_MEMBER = 'warlight.shared.PlayerMetadataForClan';
export const CLAN_WAR = 'warlight.shared.clanwars.ClanWar';
export const CLAN_WAR_INFO = 'warlight.shared.clanwars.ClanWarInfo';
export const CLAN_WAR_CLAN = 'warlight.shared.clanwars.ClanWarClan';
export const CLAN_WAR_GAME = 'warlight.shared.clanwars.ClanWarGame';
export const GET_CLAN_WAR_RETURN = 'warlight.shared.clanwars.GetClanWarReturn';
export const GET_CLAN_WAR_GAMES_RETURN = 'warlight.shared.clanwars.GetClanWarGamesReturn';
const PLAYER_INFO_2 = 'warlight.shared.PlayerInfo2';

/** Each record's field count and the positions read (read order). */
const COUNT = {
  clan: 11,
  data: 7,
  forClient: 6,
  member: 7,
  info: 2,
  warInfo: 6,
  warReturn: 8,
  warClan: 12,
  war: 8,
  gamesReturn: 5,
  game: 8,
  playerInfo2: 8,
} as const;
const C = { creator: 1, created: 2, id: 4, name: 7, openUntil: 8 } as const;
const CD = { bio: 0, link: 3, managers: 4, titles: 5, tagline: 6 } as const;
const CFC = { clan: 0, data: 1, warRanks: 2, invited: 3, members: 4, meta: 5 } as const;
const PMC = { sinceSeen: 1, level: 3, name: 4 } as const;
/** The client's green dot (6.10): last seen under this long ago, in ms. */
const ONLINE_WITHIN_MS = 5 * 60_000;
const CI = { clan: 0, members: 1 } as const;
const CWI = { season: 2, winnerName: 4, winnerClan: 5 } as const;
const CWR = { standings: 1, clans: 2, war: 7 } as const;
const CWC = { clan: 0, participantsToday: 4, pointsToday: 5, winsToday: 6, finalRank: 8, pointsBefore: 11 } as const;
const CW = { ended: 2, id: 3 } as const;
const GCWG = { games: 1, players: 2, templates: 3, total: 4 } as const;
const CWG = { game: 0, id: 1, players: 2, day: 3, template: 5, winner: 7 } as const;
const PI2_NAME = 4;

/** A clan reply arrived in a shape this server does not understand. */
export class ClanFormatError extends McpToolError {
  constructor(detail: string) {
    super(`war.app's clan data arrived in an unexpected shape (${detail}).`, {
      kind: 'unknown',
      hint: 'The war.app client may have changed; clans can still be read in the war.app tab.',
    });
    this.name = 'ClanFormatError';
  }
}

const strOf = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const dateOf = (v: unknown): string | null => (v instanceof Date && Number.isFinite(v.getTime()) ? v.toISOString() : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const ints = (v: unknown): number[] => (Array.isArray(v) ? v.filter(isInt) : []);
const shortType = (type: string) => type.split('.').pop();

function record(v: unknown, type: string, count: number): unknown[] {
  if (!isObj(v) || v.$type !== type) throw new ClanFormatError(`expected a ${shortType(type)}`);
  const f = fields(v as DecodedRecord);
  if (f.length !== count) throw new ClanFormatError(`a ${shortType(type)} has ${f.length} fields, not ${count}`);
  return f;
}

/** A reply with bytes left over was not read as war.app wrote it. */
function leftover(body: Reader): void {
  if (body.remaining !== 0) throw new ClanFormatError(`${body.remaining} bytes left unread`);
}

/** The decoded dict (`[key, value]` pairs) as a map; anything else reads as empty. */
function dict(v: unknown): Map<unknown, unknown> {
  const m = new Map<unknown, unknown>();
  if (!Array.isArray(v)) return m;
  for (const e of v) if (Array.isArray(e) && e.length === 2) m.set(e[0], e[1]);
  return m;
}

/** A clan as a list names it (raw text: the tool cleans it). */
export interface ClanSummary {
  clanId: number;
  name: string | null;
  /** The player id of the clan's creator. */
  createdBy: number | null;
  createdAt: string | null;
  /** Open to anyone to join (JoinOpenClan) until this time; `null` when the clan is closed. */
  openUntil: string | null;
}

function clanOf(v: unknown): ClanSummary {
  const f = record(v, CLAN, COUNT.clan);
  const clanId = f[C.id];
  if (!isInt(clanId)) throw new ClanFormatError('a Clan has no id');
  return {
    clanId,
    name: strOf(f[C.name]),
    createdBy: intOrNull(f[C.creator]),
    createdAt: dateOf(f[C.created]),
    openUntil: dateOf(f[C.openUntil]),
  };
}

/** The most entries a list reply may carry (GetClans lists every clan war.app has). */
export const MAX_CLAN_LIST = 200_000;

/** The result-present flag, then an optional list of optional `type` records, each projected by `item`. */
function readList<T>(bundle: ClassReader, body: Reader, type: string, item: (v: unknown) => T): T[] {
  if (!body.bool()) return [];
  const n = body.int32();
  if (n === -1) return [];
  if (n < 0 || n > MAX_CLAN_LIST) throw new ClanFormatError(`a list of ${n} entries`);
  const out: T[] = [];
  for (let i = 0; i < n; i++) {
    if (!body.bool()) continue;
    out.push(item(bundle.readClass(type, body)));
  }
  leftover(body);
  return out;
}

/** A GetClans result (method 208): every clan, by id and name. */
export function readClans(bundle: ClassReader, body: Reader): ClanSummary[] {
  return readList(bundle, body, CLAN, clanOf);
}

/** An open clan (GetOpenClans, 228): the clan and its member count (war.app caps a clan at 50). */
export interface OpenClan extends ClanSummary {
  members: number | null;
}

/** A GetOpenClans result (method 226): the clans accepting new members. */
export function readOpenClans(bundle: ClassReader, body: Reader): OpenClan[] {
  return readList(
    bundle,
    body,
    CLAN_INFO,
    (v) => {
      const f = record(v, CLAN_INFO, COUNT.info);
      if (f[CI.clan] === null) throw new ClanFormatError('a ClanInfo has no clan');
      return { ...clanOf(f[CI.clan]), members: intOrNull(f[CI.members]) };
    },
  );
}

/** One member, as a clan read names it: the allowlist. */
export interface ClanMember {
  playerId: number;
  name: string | null;
  level: number | null;
  /** The clan's title for the player (the clan's words); `null` when none. */
  title: string | null;
  manager: boolean;
  /** Online now, as the client's green dot shows it; `null` when the record does not say. */
  online: boolean | null;
}

/** A clan's own page (GetClan, 213), allowlisted. */
export interface ClanDetail extends ClanSummary {
  tagline: string | null;
  bio: string | null;
  link: string | null;
  members: ClanMember[];
  managers: number[];
  /** The players invited and not yet answered (ids only; the tools report only whether I am among them). */
  invited: number[];
  /** The clan's final rank per clan-war season. */
  warRanks: Array<{ season: number; rank: number }>;
}

/** A GetClan result (method 211); `null` when war.app sent no clan. */
export function readClan(bundle: ClassReader, body: Reader): ClanDetail | null {
  if (!body.bool()) return null;
  const f = record(bundle.readClass(CLAN_FOR_CLIENT, body), CLAN_FOR_CLIENT, COUNT.forClient);
  leftover(body);
  if (f[CFC.clan] === null) throw new ClanFormatError('a ClanForClient has no clan');
  const clan = clanOf(f[CFC.clan]);
  const data = f[CFC.data] === null ? null : record(f[CFC.data], CLAN_DATA, COUNT.data);
  const managers = data ? ints(data[CD.managers]) : [];
  const titles = data ? dict(data[CD.titles]) : new Map();
  const meta = dict(f[CFC.meta]);
  const members = ints(f[CFC.members]).map((playerId): ClanMember => {
    const m = meta.get(playerId);
    const mf = m === null || m === undefined ? null : record(m, CLAN_MEMBER, COUNT.member);
    const sinceSeen = mf?.[PMC.sinceSeen];
    // The allowlist: of a member's record only the name, the level and the online flag ever leave the parser.
    return {
      playerId,
      name: mf ? strOf(mf[PMC.name]) : null,
      level: mf ? intOrNull(mf[PMC.level]) : null,
      title: strOf(titles.get(playerId)) || null,
      manager: managers.includes(playerId),
      online: isNum(sinceSeen) ? sinceSeen < ONLINE_WITHIN_MS : null,
    };
  });
  const warRanks = [...dict(f[CFC.warRanks])]
    .filter((e): e is [number, number] => isInt(e[0]) && isInt(e[1]))
    .map(([season, rank]) => ({ season, rank }))
    .sort((a, b) => a.season - b.season);
  return {
    ...clan,
    tagline: data ? strOf(data[CD.tagline]) : null,
    bio: data ? strOf(data[CD.bio]) : null,
    link: data ? strOf(data[CD.link]) : null,
    members,
    managers,
    invited: ints(f[CFC.invited]),
    warRanks,
  };
}

/** A clan-war season (GetClanWars, 326). */
export interface ClanWarSeason {
  /** The war's id, which the client shows as "Season <id>". */
  warId: number;
  inProgress: boolean;
  winner: { clanId: number | null; name: string | null } | null;
}

/** A GetClanWars result (method 324): every season, newest first. */
export function readClanWars(bundle: ClassReader, body: Reader): ClanWarSeason[] {
  return readList(
    bundle,
    body,
    CLAN_WAR_INFO,
    (v): ClanWarSeason => {
      const f = record(v, CLAN_WAR_INFO, COUNT.warInfo);
      const warId = f[CWI.season];
      if (!isInt(warId)) throw new ClanFormatError('a ClanWarInfo has no id');
      const name = strOf(f[CWI.winnerName]);
      // The client reads a season with no winner's name as in progress.
      return { warId, inProgress: name === null, winner: name === null ? null : { clanId: intOrNull(f[CWI.winnerClan]), name } };
    },
  ).sort((a, b) => b.warId - a.warId);
}

/** One clan's line in a war's standings. */
export interface ClanWarStanding {
  clanId: number;
  name: string | null;
  /** Points so far: the previous days' plus today's estimate (the client's total). */
  points: number | null;
  pointsToday: number | null;
  winsToday: number | null;
  participantsToday: number | null;
  /** Set once the war has ended. */
  finalRank: number | null;
}

/** A war (GetClanWar, 315). */
export interface ClanWarDetail {
  warId: number;
  ended: string | null;
  finished: boolean;
  /** Ranked as the client ranks them: by final rank when both have one, else by points. */
  standings: ClanWarStanding[];
}

/** A GetClanWar result (method 313); `null` when war.app sent none (no such war). */
export function readClanWar(bundle: ClassReader, body: Reader): ClanWarDetail | null {
  if (!body.bool()) return null;
  const f = record(bundle.readClass(GET_CLAN_WAR_RETURN, body), GET_CLAN_WAR_RETURN, COUNT.warReturn);
  leftover(body);
  if (f[CWR.war] === null) return null;
  const war = record(f[CWR.war], CLAN_WAR, COUNT.war);
  const warId = war[CW.id];
  if (!isInt(warId)) throw new ClanFormatError('a ClanWar has no id');
  const names = new Map<number, string | null>();
  for (const c of arr(f[CWR.clans])) {
    if (c === null) continue;
    const s = clanOf(c);
    names.set(s.clanId, s.name);
  }
  const standings = arr(f[CWR.standings])
    .filter((v) => v !== null)
    .map((v): ClanWarStanding => {
      const s = record(v, CLAN_WAR_CLAN, COUNT.warClan);
      const clanId = s[CWC.clan];
      if (!isInt(clanId)) throw new ClanFormatError('a ClanWarClan has no clan id');
      const before = s[CWC.pointsBefore];
      const today = s[CWC.pointsToday];
      return {
        clanId,
        name: names.get(clanId) ?? null,
        points: isNum(before) && isNum(today) ? before + today : null,
        pointsToday: isNum(today) ? today : null,
        winsToday: intOrNull(s[CWC.winsToday]),
        participantsToday: intOrNull(s[CWC.participantsToday]),
        finalRank: intOrNull(s[CWC.finalRank]),
      };
    })
    .sort((a, b) => {
      if (a.finalRank !== null && b.finalRank !== null) return a.finalRank - b.finalRank;
      if ((a.points ?? 0) !== (b.points ?? 0)) return (b.points ?? 0) - (a.points ?? 0);
      return a.clanId - b.clanId;
    });
  const ended = dateOf(war[CW.ended]);
  return { warId, ended, finished: ended !== null, standings };
}

/** One clan-war game. */
export interface ClanWarGame {
  id: number;
  /** The war.app game id; `null` for a free win (no game was played). */
  gameId: number | null;
  day: number | null;
  template: { id: number | null; name: string | null };
  /** Per clan, its players in the game (ids and names). */
  sides: Array<{ clanId: number; players: Array<{ playerId: number; name: string | null }> }>;
  winnerClanId: number | null;
}

export interface ClanWarGames {
  /** How many games the war (or the clan's share of it) holds in all. */
  total: number | null;
  games: ClanWarGame[];
}

/** A clan-war game's players, from its JSON (clan id → `{ Players: [ids] }`); unreadable reads as none. */
function sidesOf(json: unknown): Array<{ clanId: number; players: number[] }> {
  if (typeof json !== 'string') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  const out: Array<{ clanId: number; players: number[] }> = [];
  for (const [key, raw] of Object.entries(parsed as Record<string, unknown>)) {
    const clanId = Number(key);
    if (!Number.isInteger(clanId)) continue;
    let value = raw;
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value);
      } catch {
        continue;
      }
    }
    const players = value && typeof value === 'object' ? (value as Record<string, unknown>).Players : undefined;
    out.push({ clanId, players: Array.isArray(players) ? players.map(Number).filter(Number.isInteger) : [] });
  }
  return out;
}

/** A GetClanWarGames result (method 316): the page of games, players named from the reply's own players. */
export function readClanWarGames(bundle: ClassReader, body: Reader): ClanWarGames {
  if (!body.bool()) return { total: null, games: [] };
  const f = record(bundle.readClass(GET_CLAN_WAR_GAMES_RETURN, body), GET_CLAN_WAR_GAMES_RETURN, COUNT.gamesReturn);
  leftover(body);
  const players = new Map<number, string | null>();
  for (const [id, p] of dict(f[GCWG.players])) {
    if (!isInt(id) || p === null || p === undefined) continue;
    // Of a PlayerInfo2 only the name is read.
    players.set(id, strOf(record(p, PLAYER_INFO_2, COUNT.playerInfo2)[PI2_NAME]));
  }
  const templates = dict(f[GCWG.templates]);
  const games = arr(f[GCWG.games])
    .filter((v) => v !== null)
    .map((v): ClanWarGame => {
      const g = record(v, CLAN_WAR_GAME, COUNT.game);
      const id = g[CWG.id];
      if (!isInt(id)) throw new ClanFormatError('a ClanWarGame has no id');
      const templateId = intOrNull(g[CWG.template]);
      return {
        id,
        gameId: intOrNull(g[CWG.game]),
        day: intOrNull(g[CWG.day]),
        template: { id: templateId, name: templateId === null ? null : strOf(templates.get(templateId)) },
        sides: sidesOf(g[CWG.players]).map((s) => ({
          clanId: s.clanId,
          players: s.players.map((playerId) => ({ playerId, name: players.get(playerId) ?? null })),
        })),
        winnerClanId: intOrNull(g[CWG.winner]),
      };
    });
  return { total: intOrNull(f[GCWG.total]), games };
}
