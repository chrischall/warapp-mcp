// The live board: a GetLatestGameInfo reply, decoded by the client bundle's own
// readers, turned into territory standings — and from there into the
// source-agnostic BoardState the analysis core takes.
//
// Field names in the bundle are minified and change between releases, so
// nothing here keys on them. Classes are found by their stable registered type
// name (`$type`), and a TerritoryStanding's fields by read order — verified
// through the bridge (docs/WEB-PROTOCOL.md): fog level, territory id, Armies,
// owner. The territory id also keys the standing's dict, which is checked, so a
// reordered layout is an error rather than a silently wrong board. An Armies
// record carries its special units (commanders, bosses) as a list; every unit
// class ends with the shared fields GUID, owner (read from the bundle, #61).

import { McpToolError } from '@chrischall/mcp-utils';
import type { BoardSpecialUnit, BoardState, TerritoryOwner, TerritoryState, TerritoryWards, UnitCombat } from './board.js';
import { modPlugin } from './mod-host/registry.js';
import type { ModWard } from './mod-sdk.js';
import type { Player } from './normalize.js';
import type { DecoderReport } from './protocol/bundle.js';
import type { Reader } from './protocol/codec.js';
import { fields, isObj, type DecodedRecord } from './protocol/decoded.js';
import { finiteNum } from './scalars.js';
import type { ReadBudget } from './protocol/interp.js';

const LATEST_GAME_INFO = 'warlight.shared.LatestGameInfo';
const GAME_STANDING = 'warlight.shared.GameStanding';
const TERRITORY_STANDING = 'warlight.shared.TerritoryStanding';
const ARMIES = 'warlight.shared.Armies';
const COMMANDER = 'warlight.shared.Commander';

/** What a special unit is: the registered unit classes, by kind. */
type SpecialUnitKind = BoardSpecialUnit['kind'];

const UNIT_KINDS: Readonly<Record<string, SpecialUnitKind>> = {
  [COMMANDER]: 'commander',
  'warlight.shared.Boss1': 'boss',
  'warlight.shared.Boss2': 'boss',
  'warlight.shared.Boss3': 'boss',
  'warlight.shared.Boss4': 'boss',
  'warlight.shared.CustomSpecialUnit': 'custom',
};

/** A special unit on a territory, as the standing has it. */
export interface LiveSpecialUnit {
  kind: SpecialUnitKind;
  /** The unit's GUID (32 hex digits). */
  id: string;
  /** In-game id of the player the unit belongs to. */
  owner: number;
  /** The registered class name, kept only when the kind is `unknown`. */
  type?: string;
  /**
   * #860, a custom unit (a mod's): its name, from the JSON metadata the client reads it from (`Name`; third-party text,
   * not cleaned here, at most {@link MAX_UNIT_NAME} characters), the mod that made it (the metadata's `ModID`) and its
   * health (the unit's optional first field, the client's `Health`). Each absent when it does not read.
   */
  name?: string;
  mod?: number;
  health?: number;
  /** A custom unit's combat numbers; absent when its metadata does not read. */
  combat?: CustomUnitCombat;
  /** Armies each territory next to its target loses in an attack it takes part in, from its mod's settings. */
  splash?: number;
  /** A custom unit's metadata as it arrived: an order that moves the unit writes it back. Never shown. */
  meta?: string;
}

/**
 * What a custom unit fights as, from its metadata, with the client's defaults for a value left out (read from the 6.10
 * bundle, UNVERIFIED live). The plan counts it ({@link unitCombatOf}) unless it multiplies its side's power.
 */
export interface CustomUnitCombat {
  attackPower: number;
  defensePower: number;
  /** What it multiplies its side's power by (`AttackPowerPercentage` / `DefensePowerPercentage`); absent at 1. */
  attackMultiplier?: number;
  defenseMultiplier?: number;
  /** The damage that kills it; absent for a unit with `health`, which that damage wears down instead. */
  damageToKill?: number;
  /** It takes damage before the armies with it (`CombatOrder` below 0). */
  fightsFirst?: true;
}

/** The longest custom unit name kept (#860). */
export const MAX_UNIT_NAME = 200;

/**
 * #860: a custom unit's name, mod and health. The client's CustomSpecialUnit reader reads an optional int, then a
 * metadata string (JSON: `Name`, `AttackPower`, `ModID`, …), then the unit base (GUID, owner) — read from the bundle,
 * decoded offline through it; UNVERIFIED live. The optional int is the unit's health: the client's mod API answers
 * `Health` from that field and `ModID` from the metadata (#861 read the int as the mod id).
 */
function customUnitInfo(values: readonly unknown[]): Pick<LiveSpecialUnit, 'name' | 'mod' | 'health' | 'combat' | 'meta'> {
  const out: Pick<LiveSpecialUnit, 'name' | 'mod' | 'health' | 'combat' | 'meta'> = {};
  const [health, meta] = values;
  if (Number.isInteger(health)) out.health = health as number;
  if (typeof meta === 'string' && meta.length <= 100_000) {
    out.meta = meta;
    try {
      const parsed: unknown = JSON.parse(meta);
      const m = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
      if (typeof m?.Name === 'string' && m.Name) out.name = m.Name.slice(0, MAX_UNIT_NAME);
      if (Number.isInteger(m?.ModID)) out.mod = m!.ModID as number;
      const combat = m && customUnitCombat(m, out.health !== undefined);
      if (combat) out.combat = combat;
    } catch {
      // Not JSON: no name or mod.
    }
  }
  return out;
}

/** The client's values for a custom unit whose metadata leaves one out. */
const UNIT_POWER = 10;
const UNIT_DAMAGE_TO_KILL = 10;
const UNIT_COMBAT_ORDER = 3000;

/** A custom unit's combat numbers; `undefined` when one is present and not a number (better none than a wrong one). */
function customUnitCombat(m: Record<string, unknown>, hasHealth: boolean): CustomUnitCombat | undefined {
  const read = (key: string, absent: number) => (Object.hasOwn(m, key) ? finiteNum(m[key]) : absent);
  const attackPower = read('AttackPower', UNIT_POWER);
  const defensePower = read('DefensePower', UNIT_POWER);
  const attackMultiplier = read('AttackPowerPercentage', 1);
  const defenseMultiplier = read('DefensePowerPercentage', 1);
  const damageToKill = read('DamageToKill', UNIT_DAMAGE_TO_KILL);
  const order = read('CombatOrder', UNIT_COMBAT_ORDER);
  if (
    attackPower === undefined || defensePower === undefined || attackMultiplier === undefined ||
    defenseMultiplier === undefined || damageToKill === undefined || order === undefined
  ) {
    return undefined;
  }
  return {
    attackPower,
    defensePower,
    ...(attackMultiplier !== 1 ? { attackMultiplier } : {}),
    ...(defenseMultiplier !== 1 ? { defenseMultiplier } : {}),
    ...(hasHealth ? {} : { damageToKill }),
    ...(order < 0 ? { fightsFirst: true as const } : {}),
  };
}

/** TerritoryStanding owner values that are not players. */
export const OWNER_NEUTRAL = 0;
export const OWNER_PICKABLE = -2;

/**
 * StandingFogLevel, as the client bundle names it (verified 2026-11-12): 1 You (my own
 * territory), 2 Visible, 3 OwnerOnly (owner shown, armies hidden), 4 Fogged. The client
 * refuses a deploy on 3 or 4 as "on fogged territory"; a fully fogged standing is
 * fog level 4, owner -1 and `Armies(0, fogged)`.
 */
export const FOG_LEVEL_NAMES: Readonly<Record<number, string>> = { 1: 'You', 2: 'Visible', 3: 'OwnerOnly', 4: 'Fogged' };
export const FOG_LEVEL_YOU = 1;
export const FOG_LEVEL_VISIBLE = 2;
export const FOG_LEVEL_OWNER_ONLY = 3;
const FOG_LEVEL_FOGGED = 4;
const KNOWN_FOG_LEVELS: ReadonlySet<number> = new Set([FOG_LEVEL_YOU, FOG_LEVEL_VISIBLE, FOG_LEVEL_OWNER_ONLY, FOG_LEVEL_FOGGED]);

/** One territory as the viewer's standing has it. */
export interface LiveTerritory {
  territoryId: number;
  fogLevel: number;
  /** Hidden by fog (fog level 4): owner and armies are not evidence. An owner-only (3) standing is not fogged: its owner shows. */
  fogged: boolean;
  /** Raw owner: an in-game player id, {@link OWNER_NEUTRAL}, {@link OWNER_PICKABLE}, or negative when hidden. */
  owner: number;
  /** Army count, `null` when fogged. */
  armies: number | null;
  /** Special units (commanders, bosses) on the territory; absent when there are none or it is fogged. */
  specialUnits?: LiveSpecialUnit[];
  /**
   * #332, commerce games: the cities on it — the territory standing's structures dict (structure type, a string, →
   * count; `"1"` is a City, `StructureType2`, client 6.08.0.2). Absent when it has none, so every plain game's board
   * is unchanged.
   */
  cities?: number;
  /**
   * Structures mods built here, from the same dict (a mod's key is `c|<mod id>|<its name>`, read from the bundle,
   * UNVERIFIED live): name (third-party text, not cleaned here) → count. Absent when there are none.
   */
  structures?: Record<string, number>;
  /** What those structures, and the units mods stand here, do to an attack, as the mods' plugins say. */
  wards?: TerritoryWards;
}

/** Reads a registered class from the reply (a loaded `WarappBundle`). */
export interface ClassReader {
  /** `budget`, when given, is one step budget shared by every read of the same reply. */
  readClass(typeName: string, reader: Reader, budget?: ReadBudget): unknown;
  /** The fields a class's reader fills from another class, in read order (a loaded bundle has it). */
  fieldsReadAs?(ownerType: string, fieldType: string): string[];
  /** What the decoding rests on: version, stand-in flag, reader-helper check (a loaded bundle has it). */
  report?(): DecoderReport;
  /** A live board decoded with this bundle, every byte read: record it as a build that works (a loaded bundle has it). */
  markDecoded?(): Promise<unknown>;
}

/** On a decoded LatestGameInfo: the name of its CURRENT standing's field, from the bundle's reader. */
const CURRENT_STANDING_FIELD = Symbol('currentStandingField');

/** The live standing arrived in a shape this server does not understand. */
export class LiveBoardFormatError extends McpToolError {
  constructor(detail: string) {
    super(`war.app's live board arrived in an unexpected shape (${detail}).`, {
      kind: 'unknown',
      hint: 'The war.app client may have changed. warapp_get_map and warapp_plan_route work without a board.',
    });
    this.name = 'LiveBoardFormatError';
  }
}

type Obj = DecodedRecord;
const isType = (v: unknown, type: string): v is Obj => isObj(v) && v.$type === type;

/** `[key, value]` pairs of a decoded dict, or the items of a list. */
function entries(v: unknown): Array<{ key?: unknown; value: unknown }> | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.map((item) =>
    Array.isArray(item) && item.length === 2 ? { key: item[0], value: item[1] } : { value: item },
  );
}

const GUID = /^[0-9a-f]{32}$/i;

/** One decoded special unit: its class names the kind; GUID and owner are its last two fields. */
function specialUnitOf(u: unknown): LiveSpecialUnit {
  if (!isObj(u) || typeof u.$type !== 'string') throw new LiveBoardFormatError('a special unit is not a unit');
  // A constructor the interpreter could not run leaves a half-built record (#131, #133).
  if (typeof u.$ctorError === 'string') {
    throw new LiveBoardFormatError(`a special unit (${u.$type}): the client's constructor failed (${u.$ctorError})`);
  }
  const values = fields(u);
  const [id, owner] = values.slice(-2);
  if (typeof id !== 'string' || !GUID.test(id) || typeof owner !== 'number') {
    throw new LiveBoardFormatError(`a special unit (${u.$type}) lacks its GUID and owner`);
  }
  const kind = UNIT_KINDS[u.$type] ?? 'unknown';
  if (kind === 'custom') return { kind, id, owner, ...customUnitInfo(values) };
  return kind === 'unknown' ? { kind, type: u.$type, id, owner } : { kind, id, owner };
}

/** A decoded special unit as {@link specialUnitOf} reads it; `undefined` when it does not read (a mod event's units, #860). */
export function specialUnitFrom(u: unknown): LiveSpecialUnit | undefined {
  try {
    return specialUnitOf(u);
  } catch {
    return undefined;
  }
}

/** The structure type of a City in a territory standing's structures dict (`StructureType2`, client 6.08.0.2). */
export const CITY_STRUCTURE = '1';

/** What a territory standing's structures dict (its only dict keyed by strings) holds: the cities, and mods' structures by name. */
function structuresOf(values: readonly unknown[]): Pick<LiveTerritory, 'cities' | 'structures' | 'wards'> {
  for (const v of values) {
    const list = entries(v);
    if (!list?.length || !list.every((e) => typeof e.key === 'string' && typeof e.value === 'number')) continue;
    const built = (list as { key: string; value: number }[]).filter((e) => e.value > 0);
    const city = built.find((e) => e.key === CITY_STRUCTURE);
    let wards: TerritoryWards | undefined;
    const custom = built.flatMap((e) => {
      const [, mod, name] = /^c\|(\d+)\|(.+)$/s.exec(e.key) ?? [];
      if (name === undefined) return [];
      const ward = modPlugin(Number(mod))?.wards?.structures?.[name];
      if (ward) wards = addWard(wards, ward, e.value);
      return [[name, e.value] as const];
    });
    return { ...(wards ? { wards } : {}), ...(city ? { cities: city.value } : {}), ...(custom.length ? { structures: Object.fromEntries(custom) } : {}) };
  }
  return {};
}

function territoryOf(key: unknown, ts: Obj): LiveTerritory {
  const values = fields(ts);
  const ints = values.filter((v): v is number => typeof v === 'number');
  const armies = values.find((v) => isType(v, ARMIES));
  if (ints.length < 3 || !armies) throw new LiveBoardFormatError('a territory standing lacks its fields');
  const [fogLevel, territoryId, owner] = ints as [number, number, number];
  if (typeof key === 'number' && key !== territoryId) {
    throw new LiveBoardFormatError(`territory standing ${key} reads as territory ${territoryId}`);
  }
  // A constructor the interpreter could not run (the client changed how it builds Armies) leaves
  // a half-built record: its count would be a default, not the territory's armies (#131).
  if (typeof armies.$ctorError === 'string') {
    throw new LiveBoardFormatError(`territory ${territoryId}'s armies: the client's Armies constructor failed (${armies.$ctorError})`);
  }
  const armyFields = fields(armies);
  const armyFogged = armyFields.find((v) => typeof v === 'boolean') === true;
  // The count is the record's one number (verified 2026-11-13: fogged flag, count, units). A second
  // number means the client added a field, and nothing here can tell which is the count: refuse,
  // rather than read the wrong one as every territory's armies (#148).
  const numbers = armyFields.filter((v) => typeof v === 'number');
  if (numbers.length > 1) {
    throw new LiveBoardFormatError(`territory ${territoryId}'s Armies record carries ${numbers.length} numbers, so its army count cannot be told`);
  }
  const count = numbers[0];
  // The fog level alone says whether the owner shows: Light Fog's owner-only standings (3) carry a
  // real owner under an Armies record marked fogged (#131). A level this server does not know
  // falls back to the Armies' flag.
  const fogged = KNOWN_FOG_LEVELS.has(fogLevel) ? fogLevel === FOG_LEVEL_FOGGED : armyFogged;
  // Owner-only: the owner shows, any army count is a placeholder (#69).
  const armiesHidden = fogged || armyFogged || fogLevel === FOG_LEVEL_OWNER_ONLY;
  if (!armiesHidden && typeof count !== 'number') {
    throw new LiveBoardFormatError(`visible territory ${territoryId} has no army count`);
  }
  const out: LiveTerritory = {
    territoryId,
    fogLevel,
    fogged,
    owner,
    armies: armiesHidden || typeof count !== 'number' ? null : count,
  };
  const units = armyFields.find((v): v is unknown[] => Array.isArray(v));
  if (!armiesHidden && units?.length) out.specialUnits = units.map(specialUnitOf);
  Object.assign(out, structuresOf(values));
  for (const u of out.specialUnits ?? []) {
    const ward = wardOfUnit(u);
    if (ward) out.wards = addWard(out.wards, ward);
  }
  return out;
}

/**
 * Read a GetLatestGameInfo result (the body positioned at the result-present
 * flag). Returns the territories, or `null` when war.app sent no standing (no
 * result, or a game with no board yet).
 */
export function readLiveStanding(bundle: ClassReader, body: Reader): LiveTerritory[] | null {
  return standingFromInfo(readLatestGameInfo(bundle, body));
}

/**
 * Decode a GetLatestGameInfo result (the body positioned at the result-present
 * flag) into the bundle's LatestGameInfo object; `null` when war.app sent no result.
 */
export function readLatestGameInfo(bundle: ClassReader, body: Reader): unknown {
  if (!body.bool()) return null;
  const info = bundle.readClass(LATEST_GAME_INFO, body);
  if (!isObj(info)) throw new LiveBoardFormatError('no LatestGameInfo');
  // The result is the whole body: bytes left over mean the readers and the reply disagree
  // on the layout, so what was read cannot be trusted (#131).
  if (body.remaining !== 0) throw new LiveBoardFormatError(`${body.remaining} bytes left unread after the LatestGameInfo`);
  if (bundle.fieldsReadAs) {
    const current = bundle.fieldsReadAs(LATEST_GAME_INFO, GAME_STANDING)[0];
    // The info carries the current standing and the previous turn's. When the reader's source does
    // not show which field is the current one (read in another class, through a closure or an
    // own-class helper this check does not follow), the first one present could be last turn's:
    // refuse rather than guess (#148).
    if (current === undefined) {
      throw new LiveBoardFormatError("the client's reader does not show which field holds the current standing, so last turn's could be read in its place");
    }
    Object.defineProperty(info, CURRENT_STANDING_FIELD, { value: current });
  }
  return info;
}

/**
 * The CURRENT GameStanding of a decoded LatestGameInfo: the first field its reader fills
 * from GameStanding (verified 2026-11-12, #20 — the info also carries the previous turn's
 * standing, later in field order). When the bundle named that field, a withheld (null)
 * current standing is `undefined` — never last turn's standing in its place (#131);
 * otherwise the first GameStanding present. `undefined` when there is none; never throws.
 */
export function currentStanding(info: unknown): Obj | undefined {
  if (!isObj(info)) return undefined;
  const field = (info as { [CURRENT_STANDING_FIELD]?: string })[CURRENT_STANDING_FIELD];
  if (field !== undefined) {
    const v = info[field];
    return isType(v, GAME_STANDING) ? v : undefined;
  }
  return fields(info).find((v): v is Obj => isType(v, GAME_STANDING));
}

/** The resource type of gold (`ResourceType.Gold`, client 6.08.0.2). */
export const GOLD_RESOURCE = 1;

/**
 * #332, commerce games: the gold `inGameId` holds at the start of this turn, from the current standing's Resources —
 * its one field shaped player → (resource type → amount) (GameStanding's 7th field, client 6.08.0.2; VERIFIED live
 * 2026-11-17: 25 and 8 in two games, each the turn's income with nothing carried). Under fog it lists only my own
 * entry, so another player's gold is never read. `undefined` when there is no standing, no such field, two of them
 * (never guessed), or no gold entry for that player.
 */
export function standingGold(info: unknown, inGameId: number): number | undefined {
  const standing = currentStanding(info);
  if (!standing) return undefined;
  const isPair = (x: unknown) => Array.isArray(x) && x.length === 2 && typeof x[0] === 'number' && typeof x[1] === 'number';
  const resources = fields(standing).filter((v) => {
    const list = entries(v);
    return (
      !!list?.length &&
      list.every((e) => typeof e.key === 'number' && Array.isArray(e.value) && (e.value as unknown[]).every(isPair))
    );
  });
  if (resources.length !== 1) return undefined;
  const mine = entries(resources[0])!.find((e) => e.key === inGameId);
  const gold = (mine?.value as Array<[number, number]> | undefined)?.find(([type]) => type === GOLD_RESOURCE);
  return gold ? gold[1] : undefined;
}

/** The territories of a GameStanding; `null` when it lists none. Throws on a territory that does not read. */
function territoriesOf(standing: Obj): LiveTerritory[] | null {
  for (const v of fields(standing)) {
    const list = entries(v);
    if (!list?.length || !list.some((e) => isType(e.value, TERRITORY_STANDING))) continue;
    return list.filter((e) => isType(e.value, TERRITORY_STANDING)).map((e) => territoryOf(e.key, e.value as Obj));
  }
  return null;
}

/** The territories of a decoded LatestGameInfo; `null` when it carries no standing. */
export function standingFromInfo(info: unknown): LiveTerritory[] | null {
  const standing = currentStanding(info);
  if (!standing) return null;
  const territories = territoriesOf(standing);
  if (territories) checkArmies(territories);
  return territories;
}

/**
 * #860: the PREVIOUS turn's territories of a decoded LatestGameInfo — the one GameStanding field besides the current
 * one (the client's reader fills two, the current first: #20). Only when the bundle named the current field, so the
 * two can never be swapped; `null` when it did not, when there is no other standing or more than one, or when it does
 * not read. Which turn it shows (the start of the turn just resolved) is UNVERIFIED live. Never throws.
 */
export function previousStandingFromInfo(info: unknown): LiveTerritory[] | null {
  try {
    if (!isObj(info)) return null;
    const current = (info as { [CURRENT_STANDING_FIELD]?: string })[CURRENT_STANDING_FIELD];
    if (current === undefined) return null;
    const others = Object.keys(info).filter((k) => k !== current && isType(info[k], GAME_STANDING));
    return others.length === 1 ? territoriesOf(info[others[0]!] as Obj) : null;
  } catch {
    return null;
  }
}

/**
 * A board-wide sanity check on the army counts, one that a misread count cannot pass by accident
 * (#148): when every territory of mine (fog level You) reads 0 armies, the count was read from the
 * wrong field. A single empty territory of mine is possible (a commander standing alone, or a game
 * without "one army stands guard"), so it proves nothing: a territory carrying a special unit is left
 * out, and the check needs at least two of mine. Two or more all empty is not a board war.app sends.
 */
function checkArmies(territories: readonly LiveTerritory[]): void {
  const mine = territories.filter((t) => t.fogLevel === FOG_LEVEL_YOU && t.armies !== null && !t.specialUnits?.length);
  if (mine.length >= 2 && mine.every((t) => t.armies === 0)) {
    throw new LiveBoardFormatError(
      `every territory of yours reads 0 armies (${mine.length} of them), so the army count was not read from the right field (if the board in war.app really shows 0 on all of them, e.g. with one-army-stands-guard off, report it: this check assumes that cannot happen)`,
    );
  }
}

/**
 * A player's in-game id: GameFeed (and invite tokens) wrap it in two leading
 * and two trailing check digits that vary per player — `id[2:-2]`.
 */
export function inGameId(player: Pick<Player, 'id' | 'feedId'>): number {
  const text = player.feedId ?? String(player.id);
  if (!/^\d{5,}$/.test(text)) {
    throw new McpToolError(`Player id ${text} is not a GameFeed player id (expected 5 or more digits).`, {
      kind: 'unknown',
    });
  }
  return Number(text.slice(2, -2));
}

/** {@link inGameId}, or `undefined` for a player whose id is not a GameFeed id (e.g. an AI slot). */
export function inGameOf(player: Pick<Player, 'id' | 'feedId'>): number | undefined {
  try {
    return inGameId(player);
  } catch {
    return undefined;
  }
}

/** In-game id → GameFeed player, for the players whose ids can be derived. */
export function playersByInGameId(players: readonly Player[]): Map<number, Player> {
  const out = new Map<number, Player>();
  for (const p of players) {
    try {
      out.set(inGameId(p), p);
    } catch {
      // Not a wrapped id (e.g. an AI slot): it cannot own a standing entry by it.
    }
  }
  return out;
}

/** The owner as the analysis core sees it, players keyed by GameFeed id. */
export function ownerOf(t: LiveTerritory, players: ReadonlyMap<number, Player>): TerritoryOwner {
  if (t.fogged) return { kind: 'unknown' };
  if (t.owner === OWNER_NEUTRAL) return { kind: 'neutral' };
  if (t.owner === OWNER_PICKABLE) return { kind: 'available' };
  if (t.owner > 0) return { kind: 'player', playerId: players.get(t.owner)?.id ?? t.owner };
  return { kind: 'unknown' };
}

/** The live standing as a BoardState (verified through the bridge). */
/**
 * What a custom unit fights as, for the plan and the simulator. `undefined` for one whose numbers do not read, that
 * multiplies its side's power, or that only wards its territory: no plain sum gives its strength.
 */
export function unitCombatOf(u: LiveSpecialUnit): UnitCombat | undefined {
  const c = u.combat;
  if (!c || c.attackMultiplier !== undefined || c.defenseMultiplier !== undefined || wardOfUnit(u)) return undefined;
  const toughness = u.health ?? c.damageToKill;
  if (toughness === undefined) return undefined;
  const whole = (n: number) => Math.max(0, Math.round(n));
  return {
    attack: whole(c.attackPower),
    defence: whole(c.defensePower),
    toughness: whole(toughness),
    ...(u.health !== undefined ? { wears: true as const } : {}),
    ...(c.fightsFirst ? { first: true as const } : {}),
    ...(u.splash ? { splash: u.splash } : {}),
  };
}

/** The units of a live territory as the combat arithmetic takes them. */
export const combatUnits = (units: readonly LiveSpecialUnit[] | undefined): { kind: SpecialUnitKind; combat?: UnitCombat }[] | undefined =>
  units?.map((u) => {
    const combat = unitCombatOf(u);
    return { kind: u.kind, ...(combat ? { combat } : {}) };
  });

/** The ward a mod's unit is, when its plugin names it one: such a unit never moves and does not fight. */
export const wardOfUnit = (u: LiveSpecialUnit): ModWard | undefined =>
  u.kind === 'custom' && u.mod !== undefined && u.name !== undefined ? modPlugin(u.mod)?.wards?.units?.[u.name] : undefined;

/** `wards` with one more of `kind`. */
export const addWard = (wards: TerritoryWards | undefined, kind: ModWard, count = 1): TerritoryWards =>
  kind === 'stops-one-attack' ? { ...wards, forts: (wards?.forts ?? 0) + count } : { ...wards, ...(kind === 'no-damage' ? { noDamage: true } : { noCapture: true }) };

export function toBoardState(territories: readonly LiveTerritory[], players: readonly Player[]): BoardState {
  const byInGame = playersByInGameId(players);
  return {
    source: 'browser',
    verified: true,
    territories: territories.map((t) => {
      const out: TerritoryState = {
        territoryId: t.territoryId,
        owner: ownerOf(t, byInGame),
        // territoryOf already nulls these; kept for a LiveTerritory built elsewhere.
        armies: t.fogLevel === FOG_LEVEL_OWNER_ONLY ? null : t.armies,
        fogLevel: FOG_LEVEL_NAMES[t.fogLevel] ?? String(t.fogLevel),
      };
      if (t.specialUnits?.length) {
        out.specialUnits = t.specialUnits.map((u) => ({
          kind: u.kind,
          id: u.id,
          playerId: byInGame.get(u.owner)?.id ?? u.owner,
          ...(unitCombatOf(u) ? { combat: unitCombatOf(u)! } : {}),
        }));
      }
      if (t.cities) out.cities = t.cities;
      if (t.wards) out.wards = t.wards;
      return out;
    }),
  };
}

/**
 * The live standing as the analysis `BoardState`, seen by `me`: my territories
 * are keyed by my GameFeed id (the id the planner takes as `me`), other known
 * players by theirs, unknown players by their in-game id. Fogged territories
 * are owner `unknown` with `null` armies.
 */
export function boardStateFromLive(
  territories: readonly LiveTerritory[],
  me: Player,
  players: readonly Player[] = [],
): BoardState {
  return toBoardState(territories, [...players.filter((p) => p.id !== me.id), me]);
}
