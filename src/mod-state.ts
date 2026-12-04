// Every mod's state in a game, read the same way for any mod (#860): its settings, the data it stores, the events it
// posts in a turn. Nothing here branches on a mod id; what one mod means is src/known-mods.ts (data) and, for the one
// mod whose rules the planner models, src/mod-alliances.ts.
//
// Where each piece lives (read from the client bundle, protocol 244):
//   - The stored data (`Mod.PublicGameData`, my `Mod.PlayerGameData`): GameRefresh (40) asked with `nonChat` answers
//     `GameDetailsAndChat`, whose fourth field (0-based 3) is MY player data of each mod and whose game (`GameWL`,
//     field 1) carries every mod's public data at field 8 — each a dict of mod id → the client's mod-table XML
//     (src/mod-data.ts). Location and format VERIFIED live 2026-11-23 on a lobby (mod 336's table).
//   - The settings (`Mod.Settings`, the host's configuration): NOT in the game details. The client builds a mod's
//     `Mod.Settings` from the game's settings (`warlight.shared.GameSettings`), whose mods are a dict of mod id →
//     `warlight.shared.mods.ModGame` { ModID, SettingsSerialized }; `SettingsSerialized` is the same mod-table XML
//     (`<Root/>` when the host saved none). GetGameSettings (49) answers that record for a game id and, as the client
//     writes it, takes no auth block. The GameSettings reader reads a type byte, then 80 fields: its own 17, the start
//     settings' 4, then the 59 settings every template shares (src/templates.ts SETTINGS_FIELDS), the mods 38th of those
//     — 58 in all. Checked OFFLINE ONLY: a synthetic reply in that layout decodes to the last byte through the cached
//     real bundle's own reader with the mods at 58; no live reply has been read (UNVERIFIED live).
//   - A mod's turn events: `warlight.shared.GameOrderEvent` among the last turn's orders (LatestGameInfo's GameTurn,
//     src/turn-orders.ts). Its reader's fields, in read order: a dict, a list, the message (2), its metadata, the mod
//     that posted it (4, optional), a list of unit GUIDs, a dict, the territory modifications (7: a list of
//     `warlight.shared.TerritoryModification` — AddArmies, units added, a dict, units removed, SetArmiesTo, SetOwner,
//     a dict, the territory id last), a list of who sees it, then the order base (the player). Read from the bundle and
//     decoded offline through it; which events a mod makes visible to me, and whether any arrive, is UNVERIFIED live.
//
// Pure. Readers never throw: a shape this server does not understand is `undefined` (unknown).

import type { ClassReader } from './live.js';
import { playersByInGameId } from './live.js';
import type { Player } from './normalize.js';
import type { Reader } from './protocol/codec.js';
import { fields, isObj, type DecodedRecord } from './protocol/decoded.js';
import { GAME_DETAILS_AND_CHAT } from './chat.js';
import { GAME_WL, GAME_WL_FIELDS } from './surrender-pending.js';
import { isInt } from './scalars.js';

export const GAME_SETTINGS = 'warlight.shared.GameSettings';
export const MOD_GAME = 'warlight.shared.mods.ModGame';
/** GameSettings: its field count (after the type byte) and where the mods are (0-based, read order). */
export const GAME_SETTINGS_FIELDS = 80;
const GS_MODS = 58;

/** GameDetailsAndChat: where my mod data is (0-based, read order). */
const GDC_PLAYER_MOD_DATA = 3;
/** GameWL: where the public mod data is (0-based, read order). */
const GW_PUBLIC_MOD_DATA = 8;

/** Every mod's stored data in one game-details read: mod id → XML text. */
export interface ModDataRead {
  /** `Mod.PublicGameData` per mod (absent mod: it stored nothing). */
  public: Map<number, string>;
  /** My `Mod.PlayerGameData` per mod. */
  mine: Map<number, string>;
}

/** A dict of int → string as decoded (pairs), `null` read as empty; `undefined` when it is not one. */
function intStringDict(v: unknown): Map<number, string> | undefined {
  if (v === null) return new Map();
  if (!Array.isArray(v)) return undefined;
  const out = new Map<number, string>();
  for (const pair of v) {
    if (!Array.isArray(pair) || pair.length !== 2 || !Number.isInteger(pair[0])) return undefined;
    if (pair[1] === null) continue;
    if (typeof pair[1] !== 'string') return undefined;
    out.set(pair[0] as number, pair[1]);
  }
  return out;
}

/**
 * The mod data of a GameRefresh reply asked with `nonChat` (the body at the result-present flag);
 * `undefined` without a result or game, or in a shape this server does not know. Never throws.
 */
export function readModData(bundle: ClassReader, body: Reader): ModDataRead | undefined {
  try {
    if (!body.bool()) return undefined;
    const ret = bundle.readClass(GAME_DETAILS_AND_CHAT, body);
    if (!isObj(ret) || ret.$type !== GAME_DETAILS_AND_CHAT) return undefined;
    const rf = fields(ret);
    const game = rf[1];
    if (!isObj(game) || game.$type !== GAME_WL) return undefined;
    const gf = fields(game);
    if (gf.length !== GAME_WL_FIELDS) return undefined;
    const pub = intStringDict(gf[GW_PUBLIC_MOD_DATA]);
    const mine = rf.length > GDC_PLAYER_MOD_DATA ? intStringDict(rf[GDC_PLAYER_MOD_DATA]) : undefined;
    if (!pub || !mine) return undefined;
    return { public: pub, mine };
  } catch {
    return undefined;
  }
}

/**
 * Each mod's settings text (`SettingsSerialized`) in a GetGameSettings reply (the body at the result-present flag): mod
 * id → XML; no mods sent is an empty map, a mod sent without its record is left out. `undefined` without a result or in a
 * shape this server does not know (a field count or type that does not match). Never throws.
 */
export function readModSettings(bundle: ClassReader, body: Reader): Map<number, string> | undefined {
  try {
    if (!body.bool()) return undefined;
    const s = bundle.readClass(GAME_SETTINGS, body);
    if (!isObj(s) || s.$type !== GAME_SETTINGS) return undefined;
    const f = fields(s);
    if (f.length !== GAME_SETTINGS_FIELDS) return undefined;
    const mods = f[GS_MODS];
    if (mods === null) return new Map();
    if (!Array.isArray(mods)) return undefined;
    const out = new Map<number, string>();
    for (const pair of mods) {
      if (!Array.isArray(pair) || pair.length !== 2 || !isInt(pair[0])) return undefined;
      const m = pair[1];
      if (m === null) continue;
      if (!isObj(m) || m.$type !== MOD_GAME) return undefined;
      const [id, xml] = fields(m);
      if (id !== pair[0] || (xml !== null && typeof xml !== 'string')) return undefined;
      if (typeof xml === 'string') out.set(pair[0], xml);
    }
    return out;
  } catch {
    return undefined;
  }
}

/** The most events one view shows, and changes per event shown (all are read: a storm can post a thousand). */
export const MAX_MOD_EVENTS = 100;
export const MAX_EVENT_CHANGES = 50;
/** The most message shapes counted by name, and territories of mine described, in one view. */
export const MAX_EVENT_SHAPES = 20;
export const MAX_MINE_CHANGES = 100;
/** What stands for a territory's name, and for a number, in a message's shape. */
export const TERRITORY_PLACEHOLDER = '<territory>';
export const NUMBER_PLACEHOLDER = '<n>';

/** One territory change an event made: its id and each figure it sets (owner: a GameFeed id, `neutral`, or `null`: not a player here). */
export interface ModEventChange {
  territoryId: number;
  addArmies?: number;
  setArmiesTo?: number;
  setOwner?: number | 'neutral' | null;
}

/** One event of the last turn, as I can see it. Its message is third-party text, not yet cleaned. */
export interface ModEvent {
  /** The player the event is filed under (GameFeed id); `null` when none matches (a mod's own events use 0). */
  player: number | null;
  message: string | null;
  /** The mod that posted it, when the event says. */
  mod?: number;
  changes?: ModEventChange[];
  /** Changes past {@link MAX_EVENT_CHANGES}, not shown. */
  changesOmitted?: number;
}

const GAME_TURN = /\.GameTurn$/;
const GAME_ORDER_EVENT = 'warlight.shared.GameOrderEvent';
const TERRITORY_MODIFICATION = 'warlight.shared.TerritoryModification';
/** GameOrderEvent: its field count and positions (read order). */
const EVENT_FIELDS = 12;
const EV = { message: 2, mod: 4, changes: 7, player: 9 } as const;
/** TerritoryModification: its field count and positions (read order). */
const CHANGE_FIELDS = 8;
const TM = { addArmies: 0, setArmiesTo: 4, setOwner: 5, territory: 7 } as const;

/** One decoded territory modification; `undefined` when it does not read. */
function changeOf(v: unknown, owner: (inGame: number) => number | 'neutral' | null): ModEventChange | undefined {
  if (!isObj(v) || v.$type !== TERRITORY_MODIFICATION) return undefined;
  const f = fields(v);
  if (f.length !== CHANGE_FIELDS || !isInt(f[TM.territory])) return undefined;
  const out: ModEventChange = { territoryId: f[TM.territory] as number };
  if (isInt(f[TM.addArmies])) out.addArmies = f[TM.addArmies] as number;
  if (isInt(f[TM.setArmiesTo])) out.setArmiesTo = f[TM.setArmiesTo] as number;
  if (isInt(f[TM.setOwner])) out.setOwner = owner(f[TM.setOwner] as number);
  return out;
}

/** One decoded GameOrderEvent; `undefined` when it does not read. */
function eventOf(o: DecodedRecord, owner: (inGame: number) => number | 'neutral' | null): ModEvent | undefined {
  const f = fields(o);
  if (f.length !== EVENT_FIELDS) return undefined;
  const message = f[EV.message];
  const player = f[EV.player];
  if ((message !== null && typeof message !== 'string') || !isInt(player)) return undefined;
  const p = owner(player);
  const ev: ModEvent = { player: typeof p === 'number' ? p : null, message };
  if (isInt(f[EV.mod])) ev.mod = f[EV.mod] as number;
  const list = f[EV.changes];
  if (Array.isArray(list) && list.length) {
    const changes = list.map((c) => changeOf(c, owner)).filter((c): c is ModEventChange => c !== undefined);
    if (changes.length) ev.changes = changes;
  }
  return ev;
}

/**
 * The events of the turn just resolved in a decoded LatestGameInfo (any mod's, or war.app's own), oldest first, players
 * by GameFeed id: `{ turn (1-based), events }`, every one with every change (an event that does not read counts as
 * `unread`); {@link modTurnSummary} orders and bounds them for a view. `undefined` when the info carries no last turn.
 * Pure; never throws.
 */
export function modEventsIn(
  info: unknown,
  players: readonly Player[],
): { turn: number; events: ModEvent[]; unread?: number } | undefined {
  try {
    if (!isObj(info)) return undefined;
    const turn = fields(info).find((v): v is DecodedRecord => isObj(v) && typeof v.$type === 'string' && GAME_TURN.test(v.$type));
    if (!turn) return undefined;
    const own = fields(turn);
    const ints = own.filter(isInt);
    const list = own.filter((v): v is unknown[] => Array.isArray(v)).at(-1);
    if (ints.length !== 1 || !list) return undefined;
    const byInGame = playersByInGameId(players);
    const owner = (n: number): number | 'neutral' | null => (n === 0 ? 'neutral' : (byInGame.get(n)?.id ?? null));
    const events: ModEvent[] = [];
    let unread = 0;
    for (const o of list) {
      if (!isObj(o) || o.$type !== GAME_ORDER_EVENT) continue;
      const ev = eventOf(o, owner);
      if (ev) events.push(ev);
      else unread++;
    }
    return { turn: ints[0]! + 1, events, ...(unread ? { unread } : {}) };
  } catch {
    return undefined;
  }
}

/** Territory names by their first word, longest first: finds any of them in a message without a pass per name. */
export type NameIndex = ReadonlyMap<string, readonly string[]>;

const WORD = /[\p{L}\p{N}]/u;
const isWordChar = (c: string | undefined) => c !== undefined && WORD.test(c);
/** The word starting at `i` (letters and digits). */
function wordAt(s: string, i: number): string {
  let j = i;
  while (j < s.length && isWordChar(s[j])) j++;
  return s.slice(i, j);
}

/** An index of a map's territory names (names under 3 characters, or not starting with a letter or digit, are left out). */
export function nameIndex(names: Iterable<string>): NameIndex {
  const out = new Map<string, string[]>();
  for (const n of names) {
    if (n.length < 3 || !isWordChar(n[0])) continue;
    const key = wordAt(n, 0);
    const list = out.get(key) ?? [];
    list.push(n);
    out.set(key, list);
  }
  for (const list of out.values()) list.sort((a, b) => b.length - a.length);
  return out;
}

/**
 * A message's shape (#860): the names given (an event's own territories) and, with an index, any territory name of the
 * map — each a whole word — replaced by {@link TERRITORY_PLACEHOLDER}, then every run of digits by
 * {@link NUMBER_PLACEHOLDER}, so a thousand "Meteor landed on X" lines count as one kind. `null` for no message. Pure.
 */
export function messageShape(message: string | null, names: readonly string[], index: NameIndex | undefined): string | null {
  if (message === null) return null;
  let s = message;
  for (const n of [...names].filter((x) => x.length > 0).sort((a, b) => b.length - a.length)) {
    const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'gu'), TERRITORY_PLACEHOLDER);
  }
  if (index?.size) {
    let out = '';
    let i = 0;
    while (i < s.length) {
      if (isWordChar(s[i]) && !isWordChar(s[i - 1])) {
        const hit = index.get(wordAt(s, i))?.find((n) => s.startsWith(n, i) && !isWordChar(s[i + n.length]));
        if (hit) {
          out += TERRITORY_PLACEHOLDER;
          i += hit.length;
          continue;
        }
      }
      out += s[i];
      i++;
    }
    s = out;
  }
  return s.replace(/\d+/g, NUMBER_PLACEHOLDER);
}

/** What the turn's events did to one territory I held (#860), from their territory changes alone. */
export interface MineChange {
  territoryId: number;
  /** Its name on the map (third-party text, not yet cleaned), when the map is at hand. */
  name?: string;
  /** How many events changed it. */
  events: number;
  /** Its armies at the start of the turn (the previous turn's standing), when given. */
  armiesBefore?: number | null;
  /** Its armies after the events: the last SetArmiesTo, plus any AddArmies after it. */
  armiesAfter?: number;
  /** The net AddArmies, when no event set its armies outright. */
  armiesAdded?: number;
  /** The owner the last SetOwner gave it, when that is not me (a GameFeed id, `neutral`, or `null`: not a player here). */
  lostTo?: number | 'neutral' | null;
}

export interface ModTurnInput {
  /** Every event of the turn, in order (as {@link modEventsIn} reads them). */
  events: readonly ModEvent[];
  /** The territories I held before the turn (or the stand-in the caller names). */
  heldBefore: ReadonlySet<number>;
  /** My GameFeed id, or `null` when it is not known (every SetOwner then reads as a loss). */
  me: number | null;
  /** Territory names by id (the map), when at hand. */
  names?: ReadonlyMap<number, string>;
  /** Armies on my territories at the start of the turn, when read. */
  armiesBefore?: ReadonlyMap<number, number | null>;
}

export interface ModTurnSummary {
  /** At most {@link MAX_MOD_EVENTS}: those touching a territory in `heldBefore` first, then the rest in their order; changes capped. */
  events: ModEvent[];
  omitted: number;
  /** Events per message shape, most first (ties: first seen), at most {@link MAX_EVENT_SHAPES}. */
  counts: { shape: string | null; count: number }[];
  /** The shapes past that bound and their events. */
  countsOther?: { shapes: number; events: number };
  /** Each territory in `heldBefore` an event changed, by id, at most {@link MAX_MINE_CHANGES}. */
  mine: MineChange[];
  mineOmitted: number;
}

/**
 * #860: one turn's events for a view — mine first, counted by shape, and what they did to my territories. Generic:
 * nothing here reads a mod id or a message's words beyond the names it takes out. Pure; never throws on its input.
 */
export function modTurnSummary(input: ModTurnInput): ModTurnSummary {
  const { events, heldBefore, me, names } = input;
  const touchesMine = (e: ModEvent) => e.changes?.some((c) => heldBefore.has(c.territoryId)) ?? false;
  const ordered = [...events.filter(touchesMine), ...events.filter((e) => !touchesMine(e))];
  const shown = ordered.slice(0, MAX_MOD_EVENTS).map((e) => {
    if (!e.changes || e.changes.length <= MAX_EVENT_CHANGES) return e;
    return { ...e, changes: e.changes.slice(0, MAX_EVENT_CHANGES), changesOmitted: e.changes.length - MAX_EVENT_CHANGES };
  });

  const index = names ? nameIndex(names.values()) : undefined;
  const byShape = new Map<string | null, number>();
  for (const e of events) {
    const own = (e.changes ?? []).map((c) => names?.get(c.territoryId)).filter((n): n is string => n !== undefined);
    const shape = messageShape(e.message, own, index);
    byShape.set(shape, (byShape.get(shape) ?? 0) + 1);
  }
  const shapes = [...byShape.entries()].map(([shape, count], i) => ({ shape, count, i }));
  shapes.sort((a, b) => b.count - a.count || a.i - b.i);
  const counts = shapes.slice(0, MAX_EVENT_SHAPES).map(({ shape, count }) => ({ shape, count }));
  const rest = shapes.slice(MAX_EVENT_SHAPES);

  const mine = new Map<number, { events: number; set?: number; added: number; owner?: number | 'neutral' | null }>();
  for (const e of events) {
    const seen = new Set<number>();
    for (const c of e.changes ?? []) {
      if (!heldBefore.has(c.territoryId)) continue;
      const m = mine.get(c.territoryId) ?? { events: 0, added: 0 };
      if (!seen.has(c.territoryId)) m.events++;
      seen.add(c.territoryId);
      if (c.setArmiesTo !== undefined) {
        m.set = c.setArmiesTo;
        m.added = 0;
      }
      if (c.addArmies !== undefined) m.added += c.addArmies;
      if (c.setOwner !== undefined) m.owner = c.setOwner;
      mine.set(c.territoryId, m);
    }
  }
  const all = [...mine.entries()].sort(([a], [b]) => a - b);
  const described = all.slice(0, MAX_MINE_CHANGES).map(([territoryId, m]): MineChange => {
    const name = names?.get(territoryId);
    const before = input.armiesBefore?.get(territoryId);
    return {
      territoryId,
      ...(name !== undefined ? { name } : {}),
      events: m.events,
      ...(before !== undefined ? { armiesBefore: before } : {}),
      ...(m.set !== undefined ? { armiesAfter: m.set + m.added } : m.added ? { armiesAdded: m.added } : {}),
      ...(m.owner !== undefined && (me === null || m.owner !== me) ? { lostTo: m.owner } : {}),
    };
  });

  return {
    events: shown,
    omitted: ordered.length - shown.length,
    counts,
    ...(rest.length ? { countsOther: { shapes: rest.length, events: rest.reduce((n, r) => n + r.count, 0) } } : {}),
    mine: described,
    mineOmitted: all.length - described.length,
  };
}
