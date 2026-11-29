// Quickmatch (#638): my quickmatch settings, the templates and their votes, and the leaderboards. Read from the
// 6.09 client bundle, UNVERIFIED live (docs/WEB-PROTOCOL.md, "Quickmatch").
//
// Every reply is decoded by the client bundle's own readers by stable type name
// (`warlight.shared.quickmatch.*`, `warlight.shared.GameTemplateInfo`, `warlight.shared.PlayerInfo2`), fields by
// read order and count. Each parser projects an ALLOWLIST: ids, counts, settings and ratings, and of a player only
// the id and the name (a PlayerInfo2's other fields — its clan and the rest — never leave this file). My ratings
// are kept only for the categories the game is played in (global, real-time, multi-day, 1v1, team, free-for-all,
// per template): the client also keeps a rating per country, which says where a player is, and is dropped here.

import { McpToolError } from '@chrischall/mcp-utils';
import type { ClassReader } from './live.js';
import type { Reader } from './protocol/codec.js';
import { type DecodedRecord, fields, isObj } from './protocol/decoded.js';
import { QUICKMATCH_TEMPLATE_SETTINGS, type QuickmatchTemplateSetting } from './protocol/methods.js';

const NS = 'warlight.shared.quickmatch.';
export const GET_SETTINGS_RETURN = `${NS}GetQuickmatchSettingsReturn`;
export const PLAYER_SETTINGS = `${NS}QuickmatchPlayerSettings`;
export const GET_TEMPLATES_RETURN = `${NS}GetQuickmatchTemplatesReturn`;
export const QUICKMATCH_TEMPLATE = `${NS}QuickmatchTemplate`;
export const TEMPLATE_VOTE = `${NS}QuickmatchTemplateVote`;
export const GET_VOTES_RETURN = `${NS}GetQuickmatchTemplateVotesReturn`;
export const LEADERBOARD = `${NS}QuickmatchLeaderboard`;
export const LEADERBOARD_PLAYER = `${NS}QuickmatchLeaderboardPlayer`;
export const GAME_TEMPLATE_INFO = 'warlight.shared.GameTemplateInfo';
export const PLAYER_INFO2 = 'warlight.shared.PlayerInfo2';

/** Field counts (read order), as the 6.09 readers read them. */
export const COUNTS = {
  settingsReturn: 3,
  settings: 15,
  templatesReturn: 4,
  template: 11,
  vote: 3,
  votesReturn: 2,
  leaderboard: 3,
  leaderboardPlayer: 3,
  templateInfo: 14,
  playerInfo2: 8,
} as const;

/** QuickmatchPlayerSettings' positions read (read order). */
const PS = {
  wins: 0,
  maxCoins: 2,
  multiDayGames: 3,
  minCoins: 4,
  newTemplatesOnByDefault: 5,
  playerId: 6,
  ratings: 8,
  speed: 10,
  templateRank: 11,
  templates: 12,
  votesUnlocked: 14,
} as const;

/** QuickmatchTemplate's positions read. */
const QT = { votes: 0, created: 2, rank: 7, fixedRank: 8, templateId: 10 } as const;
/** GameTemplateInfo's positions read: the template id, its map and its name. */
const TI = { id: 4, mapId: 6, name: 8 } as const;
/** PlayerInfo2's name (as src/mail.ts reads it). */
const PI2_NAME = 4;

/** The rating categories reported; any other (the client's per-country ratings) is dropped. */
const RATING_CATEGORIES = new Set(['Global', 'RT', 'MD', '1v1', 'Team', 'FFA']);
const TEMPLATE_CATEGORY = /^Template (\d+)$/;

/** The client's names for the real-time speed (`QuickmatchSpeed`). */
export const QUICKMATCH_SPEEDS = ['normal', 'blitz', 'any'] as const;

/** A quickmatch reply arrived in a shape this server does not understand. */
export class QuickmatchFormatError extends McpToolError {
  constructor(detail: string) {
    super(`war.app's quickmatch reply arrived in an unexpected shape (${detail}).`, {
      kind: 'unknown',
      hint: 'The war.app client may have changed; quickmatch can still be read on war.app (Multiplayer → Quickmatch).',
    });
    this.name = 'QuickmatchFormatError';
  }
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const short = (type: string) => type.split('.').pop();

function record(v: unknown, type: string, count: number): unknown[] {
  if (!isObj(v) || v.$type !== type) throw new QuickmatchFormatError(`expected a ${short(type)}`);
  const f = fields(v as DecodedRecord);
  if (f.length !== count) throw new QuickmatchFormatError(`a ${short(type)} has ${f.length} fields, not ${count}`);
  return f;
}

function int(f: unknown[], i: number, what: string): number {
  const v = f[i];
  if (!isInt(v)) throw new QuickmatchFormatError(`no ${what}`);
  return v;
}

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v.filter((x) => x !== null && x !== undefined) : []);

/** A PlayerInfo2's name, and nothing else of it. */
function nameOf(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const name = record(v, PLAYER_INFO2, COUNTS.playerInfo2)[PI2_NAME];
  return typeof name === 'string' ? name : null;
}

/** A template as war.app names it (the template's name is its maker's words; raw here). */
export interface TemplateInfo {
  id: number;
  name: string | null;
  mapId: number | null;
}

function templateInfoOf(v: unknown): TemplateInfo {
  const f = record(v, GAME_TEMPLATE_INFO, COUNTS.templateInfo);
  const name = f[TI.name];
  const mapId = f[TI.mapId];
  return { id: int(f, TI.id, 'template id'), name: typeof name === 'string' ? name : null, mapId: isInt(mapId) ? mapId : null };
}

const SETTING_NAMES = new Map<number, QuickmatchTemplateSetting>(
  (Object.entries(QUICKMATCH_TEMPLATE_SETTINGS) as Array<[QuickmatchTemplateSetting, number]>).map(([k, v]) => [v, k]),
);

/** A setting's name; an unknown value reads as `null`. */
export const settingName = (v: number): QuickmatchTemplateSetting | null => SETTING_NAMES.get(v) ?? null;

/** Whether a setting plays real-time (`rt`) or multi-day games — the client's own rule. */
export const settingPlays = (v: number, rt: boolean): boolean => v === 1 || (rt ? v === 3 : v === 4);

/**
 * The templates dict the settings carry as JSON (template id → setting), read the client's way: a number is the
 * setting, `true` is on and `false` off. Anything else, or JSON that does not parse, is left out.
 */
export function parseTemplateSettings(json: unknown): Map<number, number> {
  const out = new Map<number, number>();
  if (typeof json !== 'string') return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return out;
  }
  if (!isObj(parsed)) return out;
  for (const [k, v] of Object.entries(parsed)) {
    if (!/^\d+$/.test(k)) continue;
    const setting = typeof v === 'number' ? v : v === true ? 1 : v === false ? 2 : undefined;
    if (setting !== undefined && settingName(setting)) out.set(Number(k), setting);
  }
  return out;
}

/** My ratings by category (the allowlist above; a template's under `template:<id>`), rating only. */
export function parseRatings(json: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (typeof json !== 'string') return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return out;
  }
  if (!isObj(parsed)) return out;
  for (const [k, v] of Object.entries(parsed)) {
    const r = isObj(v) ? v.r : undefined;
    if (!isNum(r)) continue;
    const t = TEMPLATE_CATEGORY.exec(k);
    if (t) out[`template:${t[1]}`] = r;
    else if (RATING_CATEGORIES.has(k)) out[k] = r;
  }
  return out;
}

/** My quickmatch settings, as the tools report and the write re-sends them. */
export interface QuickmatchSettings {
  playerId: number;
  wins: number;
  /** How many templates my wins have unlocked (the client's template rank). */
  templateRank: number;
  votesUnlocked: number;
  /** The multi-day game count (0: multi-day quickmatch is off). */
  multiDayGames: number;
  coins: { min: number; max: number };
  newTemplatesOnByDefault: boolean;
  /** The real-time speed byte (0 normal, 1 blitz, 2 any). */
  speed: number;
  /** Template id → setting, as kept (a template not listed is off). */
  templates: Map<number, number>;
  ratings: Record<string, number>;
}

function settingsOf(v: unknown): QuickmatchSettings {
  const f = record(v, PLAYER_SETTINGS, COUNTS.settings);
  const flag = f[PS.newTemplatesOnByDefault];
  return {
    playerId: int(f, PS.playerId, 'player id'),
    wins: int(f, PS.wins, 'win count'),
    templateRank: int(f, PS.templateRank, 'template rank'),
    votesUnlocked: int(f, PS.votesUnlocked, 'vote count'),
    multiDayGames: int(f, PS.multiDayGames, 'multi-day game count'),
    coins: { min: int(f, PS.minCoins, 'coin minimum'), max: int(f, PS.maxCoins, 'coin maximum') },
    newTemplatesOnByDefault: flag === true,
    speed: int(f, PS.speed, 'speed'),
    templates: parseTemplateSettings(f[PS.templates]),
    ratings: parseRatings(f[PS.ratings]),
  };
}

/** A GetQuickmatchSettings reply: my settings, and the templates I have unlocked. */
export interface QuickmatchSettingsRead {
  settings: QuickmatchSettings;
  unlocked: TemplateInfo[];
}

/** Read a GetQuickmatchSettings result (the body positioned at the result-present flag). */
export function readQuickmatchSettings(bundle: ClassReader, body: Reader): QuickmatchSettingsRead {
  if (!body.bool()) throw new QuickmatchFormatError('no result');
  const f = record(bundle.readClass(GET_SETTINGS_RETURN, body), GET_SETTINGS_RETURN, COUNTS.settingsReturn);
  if (f[1] === null || f[1] === undefined) throw new QuickmatchFormatError('no settings');
  return { settings: settingsOf(f[1]), unlocked: listOf(f[2]).map(templateInfoOf) };
}

/** One template on the voting list. */
export interface VotingTemplate {
  templateId: number;
  votes: number;
  /** Its rank among the quickmatch templates, when it holds one. */
  rank: number | null;
  /** A rank set by war.app (votes do not move it, and the client offers no vote on it). */
  fixedRank: boolean;
  created: string | null;
}

/** One vote: whose, on which template, how many. */
export interface TemplateVote {
  playerId: number;
  templateId: number;
  votes: number;
}

function voteOf(v: unknown): TemplateVote {
  const f = record(v, TEMPLATE_VOTE, COUNTS.vote);
  return { votes: int(f, 0, 'vote count'), playerId: int(f, 1, 'voter id'), templateId: int(f, 2, 'template id') };
}

function votingTemplateOf(v: unknown): VotingTemplate {
  const f = record(v, QUICKMATCH_TEMPLATE, COUNTS.template);
  const rank = f[QT.rank];
  const created = f[QT.created];
  return {
    templateId: int(f, QT.templateId, 'template id'),
    votes: int(f, QT.votes, 'vote count'),
    rank: isInt(rank) ? rank : null,
    fixedRank: f[QT.fixedRank] === true,
    created: created instanceof Date && Number.isFinite(created.getTime()) ? created.toISOString() : null,
  };
}

/** A GetQuickmatchTemplates reply: the voting list, the templates' names, my settings and my votes. */
export interface QuickmatchTemplatesRead {
  templates: VotingTemplate[];
  info: Map<number, TemplateInfo>;
  settings: QuickmatchSettings | null;
  myVotes: TemplateVote[];
}

/** Read a GetQuickmatchTemplates result. */
export function readQuickmatchTemplates(bundle: ClassReader, body: Reader): QuickmatchTemplatesRead {
  if (!body.bool()) throw new QuickmatchFormatError('no result');
  const f = record(bundle.readClass(GET_TEMPLATES_RETURN, body), GET_TEMPLATES_RETURN, COUNTS.templatesReturn);
  const info = new Map(listOf(f[0]).map((t) => {
    const i = templateInfoOf(t);
    return [i.id, i] as const;
  }));
  return {
    templates: listOf(f[1]).map(votingTemplateOf),
    info,
    settings: f[2] === null || f[2] === undefined ? null : settingsOf(f[2]),
    myVotes: listOf(f[3]).map(voteOf),
  };
}

/** One voter on a template: the id, the name war.app gave (their own words; raw here) and the votes. */
export interface Voter {
  playerId: number;
  name: string | null;
  votes: number;
}

/** Read a GetQuickmatchTemplateVotes result: who voted, and how many votes each (zero votes left out). */
export function readTemplateVoters(bundle: ClassReader, body: Reader): Voter[] {
  if (!body.bool()) return [];
  const f = record(bundle.readClass(GET_VOTES_RETURN, body), GET_VOTES_RETURN, COUNTS.votesReturn);
  const names = new Map<number, string | null>();
  for (const e of Array.isArray(f[0]) ? f[0] : []) {
    if (Array.isArray(e) && e.length === 2 && isInt(e[0])) names.set(e[0], nameOf(e[1]));
  }
  return listOf(f[1])
    .map(voteOf)
    .filter((v) => v.votes !== 0)
    .map((v) => ({ playerId: v.playerId, name: names.get(v.playerId) ?? null, votes: v.votes }));
}

/** One leaderboard row. */
export interface LeaderboardRow {
  rank: number;
  playerId: number;
  name: string | null;
  rating: number;
}

/** A leaderboard page: its rows, and how many players the board holds. */
export interface LeaderboardPage {
  rows: LeaderboardRow[];
  total: number;
}

/** Read a GetQuickmatchLeaderboards result. */
export function readLeaderboard(bundle: ClassReader, body: Reader): LeaderboardPage {
  if (!body.bool()) throw new QuickmatchFormatError('no result');
  const f = record(bundle.readClass(LEADERBOARD, body), LEADERBOARD, COUNTS.leaderboard);
  const first = int(f, 0, 'start rank') + 1;
  const rows = listOf(f[1]).map((p, i) => {
    const g = record(p, LEADERBOARD_PLAYER, COUNTS.leaderboardPlayer);
    const rating = g[2];
    if (!isNum(rating)) throw new QuickmatchFormatError('a leaderboard row has no rating');
    return { rank: first + i, playerId: int(g, 1, 'player id'), name: nameOf(g[0]), rating };
  });
  return { rows, total: int(f, 2, 'player count') };
}

/**
 * Read a GetTemplateLengths result: template id → the average game length in minutes (the client shows it as
 * "Average game length"). No class: after the result-present flag, a dict of int32 → float64 (an int32 count, -1
 * for none, then the pairs).
 */
export function readTemplateLengths(body: Reader): Map<number, number> {
  const out = new Map<number, number>();
  if (!body.bool()) return out;
  const n = body.int32();
  for (let i = 0; i < n; i++) {
    const id = body.int32();
    const minutes = body.float64();
    if (Number.isFinite(minutes)) out.set(id, minutes);
  }
  return out;
}
