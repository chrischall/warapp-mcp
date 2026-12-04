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

/** The most events, and changes per event, one read keeps. */
export const MAX_MOD_EVENTS = 100;
export const MAX_EVENT_CHANGES = 50;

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
  /** Changes past {@link MAX_EVENT_CHANGES}, not kept. */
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
    if (changes.length) ev.changes = changes.slice(0, MAX_EVENT_CHANGES);
    if (changes.length > MAX_EVENT_CHANGES) ev.changesOmitted = changes.length - MAX_EVENT_CHANGES;
  }
  return ev;
}

/**
 * The events of the turn just resolved in a decoded LatestGameInfo (any mod's, or war.app's own), oldest first, players
 * by GameFeed id: `{ turn (1-based), events }`, at most {@link MAX_MOD_EVENTS} kept (`omitted` counts the rest; an event
 * that does not read counts as `unread`). `undefined` when the info carries no last turn. Pure; never throws.
 */
export function modEventsIn(
  info: unknown,
  players: readonly Player[],
): { turn: number; events: ModEvent[]; omitted?: number; unread?: number } | undefined {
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
    let omitted = 0;
    let unread = 0;
    for (const o of list) {
      if (!isObj(o) || o.$type !== GAME_ORDER_EVENT) continue;
      const ev = eventOf(o, owner);
      if (!ev) unread++;
      else if (events.length >= MAX_MOD_EVENTS) omitted++;
      else events.push(ev);
    }
    return { turn: ints[0]! + 1, events, ...(omitted ? { omitted } : {}), ...(unread ? { unread } : {}) };
  } catch {
    return undefined;
  }
}
