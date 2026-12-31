// Game templates and creating a game from one (#635): the GetTemplate reply's layout, a byte-exact walk
// of it, and the GameStartSettings a CreateGame sends, built from the template's own bytes.
//
// READ FROM THE CLIENT BUNDLE (protocol 244, client 6.09), UNVERIFIED live (docs/WEB-PROTOCOL.md "Templates
// and creating games"). A `warlight.shared.GameTemplate` and a `warlight.shared.GameStartSettings` are both
// a `GameSettingsBase`: a type byte (3 a template, 2 start settings), the subclass's own fields, then the
// base's 59 settings fields in one shared order (the client sorts them by name; its writer and reader
// agree field for field). So the settings a template carries are already the bytes a CreateGame sends:
// this server never re-encodes a setting. It copies the template's settings run as it is, with only the
// game name (a plain string inside it) replaced, and refuses rather than guess:
//   - the template's own fields and the settings are walked field by field here, every nested record
//     (cards, mods, a custom scenario, open-seat rules, invites, the owner) read by the bundle's own reader
//     by type name, so the walk knows where the name sits and where the settings end;
//   - the walk must agree with the bundle's own GameTemplate reader (same field count, same values), and
//   - the built GameStartSettings is decoded again by the bundle's own reader: it must read to the last
//     byte, every setting equal to the template's, the name the new one.
// Custom settings (anything but the name) are not offered: each would need its own writer, and a setting
// written wrong is a game created wrong. A template whose settings need what this server does not send
// (a custom scenario's start slots, a coin entry fee, a single-player level) is refused.

import { McpToolError } from '@chrischall/mcp-utils';
import { cardTypeName } from './cards.js';
import type { ClassReader } from './live.js';
import { normalizeSettings, type GameSettings } from './normalize.js';
import { Reader, Writer } from './protocol/codec.js';
import { fields, isObj } from './protocol/decoded.js';
import type { ReadBudget } from './protocol/interp.js';
import { finiteNum } from './scalars.js';

export const GAME_TEMPLATE = 'warlight.shared.GameTemplate';
export const GAME_START_SETTINGS = 'warlight.shared.GameStartSettings';
export const GAME_TEMPLATE_INFO = 'warlight.shared.GameTemplateInfo';
const PLAYER_INVITE = 'warlight.shared.PlayerInvite';
const PLAYER_INFO = 'warlight.shared.PlayerInfo2';
const SINGLE_PLAYER_LEVEL = 'warlight.shared.SinglePlayerLevelData';
const CARD_GAME = 'warlight.shared.CardGame';
const CUSTOM_SCENARIO = 'warlight.shared.CustomScenario';
const MOD_GAME = 'warlight.shared.mods.ModGame';
const OPEN_SEAT_PREREQUISITE = 'warlight.shared.OpenSeatPrerequisite';

/** The GameSettingsBase type byte of each subclass (the base reader switches on it). */
export const SETTINGS_TAG = { GameStartSettings: 2, GameTemplate: 3 } as const;

/** How a field is written: a primitive, an optional one (a present flag first), or a nested record. */
export type FieldKind =
  | 'bool'
  | 'int32'
  | 'string'
  | 'date'
  | 'u8'
  | 'float64'
  | 'optInt32'
  | 'optFloat64'
  /** A present flag, then an int32 count of int32 key → (present flag, record of this type). */
  | { dictOf: string }
  /** A present flag, then an int32 count of int32 key → int32 value. */
  | 'dictIntInt'
  /** A present flag, then an int32 count of (present flag, record of this type). */
  | { listOf: string }
  /** A present flag, then a record of this type. */
  | { record: string };

interface Field {
  name: string;
  kind: FieldKind;
}

/** A GameTemplate's own fields after its type byte, in read order (the bundle's reader). */
export const TEMPLATE_FIELDS: readonly Field[] = [
  { name: 'flag0', kind: 'bool' },
  // New in protocol 246 (client 6.11): the number of random teams, offered instead of a team size.
  { name: 'AtStartDivideIntoNumTeams', kind: 'int32' },
  { name: 'AtStartDivideIntoTeamsOf', kind: 'int32' },
  { name: 'flag2', kind: 'bool' },
  { name: 'text3', kind: 'string' },
  { name: 'date4', kind: 'date' },
  { name: 'ID', kind: 'int32' },
  { name: 'InvitedPlayers', kind: { listOf: PLAYER_INVITE } },
  { name: 'date7', kind: 'date' },
  { name: 'int8', kind: 'int32' },
  { name: 'MapVersion', kind: 'int32' },
  { name: 'date10', kind: 'date' },
  { name: 'NumberOfFixedTeams', kind: 'int32' },
  { name: 'SinglePlayerLevelData', kind: { record: SINGLE_PLAYER_LEVEL } },
  { name: 'TemplateCategory', kind: 'u8' },
  { name: 'TemplateDescription', kind: 'string' },
  { name: 'TemplateName', kind: 'string' },
  { name: 'TemplateOwner', kind: 'optInt32' },
  { name: 'TemplateOwnerInfo', kind: { record: PLAYER_INFO } },
];

/** The 59 GameSettingsBase fields, in the one order both the client's writer and its reader use. */
export const SETTINGS_FIELDS: readonly Field[] = [
  { name: 'AIsSurrenderWhenOneHumanRemains', kind: 'bool' },
  { name: 'AllowAttackOnly', kind: 'bool' },
  { name: 'AllowPercentageAttacks', kind: 'bool' },
  { name: 'AllowTransferOnly', kind: 'bool' },
  { name: 'AllowVacations', kind: 'bool' },
  { name: 'ArmyCap', kind: 'optFloat64' },
  { name: 'AutoBootTime', kind: 'float64' },
  { name: 'AutomaticTerritoryDistribution', kind: 'bool' },
  { name: 'BankingBootTimes', kind: 'optInt32' },
  { name: 'BonusArmyPer', kind: 'int32' },
  { name: 'BootedPlayersTurnIntoAIs', kind: 'bool' },
  { name: 'CardHoldingsAndReceivesFogged', kind: 'bool' },
  { name: 'CardPlayingsFogged', kind: 'bool' },
  { name: 'Cards', kind: { dictOf: CARD_GAME } },
  { name: 'CityIncome', kind: 'int32' },
  { name: 'CoinEntryFee', kind: 'int32' },
  { name: 'Commanders', kind: 'bool' },
  { name: 'CommerceArmyCostMultiplier', kind: 'optInt32' },
  { name: 'CommerceCityBaseCost', kind: 'optInt32' },
  { name: 'CustomScenario', kind: { record: CUSTOM_SCENARIO } },
  { name: 'DefenseKillRate', kind: 'float64' },
  { name: 'DirectBootTime', kind: 'float64' },
  { name: 'DistributionModeID', kind: 'int32' },
  { name: 'ExtraCoins', kind: 'int32' },
  { name: 'FogLevel', kind: 'u8' },
  { name: 'GlobalCityCostIncrease', kind: 'int32' },
  { name: 'InitialBank', kind: 'float64' },
  { name: 'InitialNeutralsInDistribution', kind: 'int32' },
  { name: 'InitialNonDistributionArmies', kind: 'int32' },
  { name: 'InitialPlayerArmiesPerTerritory', kind: 'int32' },
  { name: 'InstantSurrender', kind: 'bool' },
  { name: 'LimitDistributionTerritories', kind: 'int32' },
  { name: 'LocalDeployments', kind: 'bool' },
  { name: 'LuckModifier', kind: 'float64' },
  { name: 'MapID', kind: 'int32' },
  { name: 'MaxCardsHold', kind: 'int32' },
  { name: 'MinimumArmyBonus', kind: 'int32' },
  { name: 'Mods', kind: { dictOf: MOD_GAME } },
  { name: 'MoveOrder', kind: 'u8' },
  { name: 'MultiAttack', kind: 'bool' },
  { name: 'Name', kind: 'string' },
  { name: 'NonMembersCanUseMods', kind: 'optInt32' },
  { name: 'NoSplit', kind: 'bool' },
  { name: 'NumberOfCardsToReceiveEachTurn', kind: 'int32' },
  { name: 'NumberOfWastelands', kind: 'int32' },
  { name: 'OffenseKillRate', kind: 'float64' },
  { name: 'OneArmyStandsGuard', kind: 'bool' },
  { name: 'OpenSeatPrerequisites', kind: { listOf: OPEN_SEAT_PREREQUISITE } },
  { name: 'OverriddenBonuses', kind: 'dictIntInt' },
  { name: 'PersonalMessage', kind: 'string' },
  { name: 'PrivateMessaging', kind: 'bool' },
  { name: 'RandomSlots', kind: 'bool' },
  { name: 'RankedGame', kind: 'bool' },
  { name: 'RealTimeGame', kind: 'bool' },
  { name: 'RoundingMode', kind: 'u8' },
  { name: 'SurrenderedPlayersTurnIntoAIs', kind: 'bool' },
  { name: 'TerritoryCityCostIncrease', kind: 'int32' },
  { name: 'TimesCanComeBackFromAI', kind: 'int32' },
  { name: 'WastelandSize', kind: 'int32' },
];

const NAME_FIELD = SETTINGS_FIELDS.findIndex((f) => f.name === 'Name');

/** The template is not one this server can create a game from, or its reply did not read as one. */
export class TemplateFormatError extends McpToolError {
  constructor(detail: string) {
    super(`war.app's template arrived in an unexpected shape (${detail}), so nothing was sent.`, {
      kind: 'unknown',
      hint: 'The war.app client may have changed; the template can still be used to create a game in war.app.',
    });
    this.name = 'TemplateFormatError';
  }
}

type Settings = Record<string, unknown>;

function readField(r: Reader, kind: FieldKind, bundle: ClassReader, budget: ReadBudget): unknown {
  const record = (type: string) => (r.bool() ? bundle.readClass(type, r, budget) : null);
  switch (kind) {
    case 'bool':
      return r.bool();
    case 'int32':
      return r.int32();
    case 'string':
      return r.string();
    case 'date':
      return r.date();
    case 'u8':
      return r.u8();
    case 'float64':
      return r.float64();
    case 'optInt32':
      return r.bool() ? r.int32() : null;
    case 'optFloat64':
      return r.bool() ? r.float64() : null;
    case 'dictIntInt':
      return r.bool() ? r.list((rr) => [rr.int32(), rr.int32()]) : null;
    default:
      if ('dictOf' in kind) return r.bool() ? r.list((rr) => [rr.int32(), record(kind.dictOf)]) : null;
      if ('listOf' in kind) return r.bool() ? r.list(() => record(kind.listOf)) : null;
      return record(kind.record);
  }
}

/** A template walked byte by byte: its own fields, its settings, and where each setting starts. */
export interface WalkedTemplate {
  template: Settings;
  settings: Settings;
  /** The raw bytes of the settings run (59 fields), exactly as war.app sent them. */
  settingsBytes: Uint8Array;
  /** The offset of the Name field within `settingsBytes`, and its length there. */
  name: { offset: number; length: number };
}

/**
 * Walk a GetTemplate reply (`body` positioned at its result-present flag): `null` when it carries no template.
 * Every nested record is read by the bundle's own reader; the walk is then checked against the bundle's own
 * GameTemplate reader (the same fields, the same values) and must end on the reply's last byte.
 */
export function walkTemplate(bundle: ClassReader, body: Reader, budget: ReadBudget = { spent: 0 }): WalkedTemplate | null {
  if (!body.bool()) return null;
  const bytes = body.raw(body.remaining);
  const r = new Reader(bytes);
  const tag = r.u8();
  if (tag !== SETTINGS_TAG.GameTemplate) throw new TemplateFormatError(`settings type ${tag}, not a template (${SETTINGS_TAG.GameTemplate})`);
  const template: Settings = {};
  const settings: Settings = {};
  try {
    for (const f of TEMPLATE_FIELDS) template[f.name] = readField(r, f.kind, bundle, budget);
    const settingsStart = r.position;
    let name = { offset: 0, length: 0 };
    SETTINGS_FIELDS.forEach((f, i) => {
      const at = r.position;
      settings[f.name] = readField(r, f.kind, bundle, budget);
      if (i === NAME_FIELD) name = { offset: at - settingsStart, length: r.position - at };
    });
    if (r.remaining !== 0) throw new TemplateFormatError(`${r.remaining} byte(s) left after the settings`);
    const settingsBytes = bytes.slice(settingsStart, r.position);
    // The bundle's own reader, over the same bytes, must see exactly what the walk saw.
    const own = bundle.readClass(GAME_TEMPLATE, new Reader(bytes), budget);
    if (!isObj(own)) throw new TemplateFormatError('the bundle did not read a template record');
    const ownFields = fields(own);
    const walked = [...Object.values(template), ...Object.values(settings)];
    if (ownFields.length !== walked.length) {
      throw new TemplateFormatError(`the bundle reads ${ownFields.length} template fields, this server ${walked.length}`);
    }
    ownFields.forEach((v, i) => {
      if (!sameValue(v, walked[i])) throw new TemplateFormatError(`template field ${i} reads differently from the bundle's reader`);
    });
    return { template, settings, settingsBytes, name };
  } catch (e) {
    if (e instanceof TemplateFormatError) throw e;
    throw new TemplateFormatError(e instanceof Error ? e.message : String(e));
  }
}

/** Two decoded values are the same (records by their fields, dates by time, NaN as NaN). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Number.isNaN(a) && Number.isNaN(b);
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (a instanceof Uint8Array && b instanceof Uint8Array) return a.length === b.length && a.every((x, i) => x === b[i]);
  if (a instanceof Map && b instanceof Map) return sameValue([...a], [...b]);
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]));
  }
  return false;
}

/** The longest game name war.app's client writes (it cuts a rematch's name to 50 characters). */
export const MAX_GAME_NAME = 50;

/** What a CreateGame sends beside the template's settings. */
export interface StartSettingsInput {
  /** The template the settings come from (the start settings name it, as the client's do). */
  templateId: number;
  /** The game's name: replaces the template's. */
  name: string;
  /** An invite code from CreateGameInviteCode: the game is joined by that code (the client then sends no players). */
  inviteCode?: string | null;
}

/** A game name war.app can take: 1–50 characters after trimming, no control characters. */
export function checkGameName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new RangeError('The game name is empty.');
  if ([...trimmed].length > MAX_GAME_NAME) throw new RangeError(`The game name is longer than ${MAX_GAME_NAME} characters.`);
  if (/[\p{Cc}\p{Cf}]/u.test(trimmed)) throw new RangeError('The game name holds a control character.');
  return trimmed;
}

/** The template's number of random teams, which the start settings carry over (0: none). */
const numTeamsOf = (walked: WalkedTemplate): number =>
  typeof walked.template.AtStartDivideIntoNumTeams === 'number' ? walked.template.AtStartDivideIntoNumTeams : 0;

/**
 * The GameStartSettings record a CreateGame sends, with no present flag (the caller writes it): the type byte
 * (2), since protocol 246 the template's AtStartDivideIntoNumTeams (int32, copied as the client copies it), the invite code (a string, null for none), the creator's player info (absent, as the client sends it),
 * the template id (present), the template name (null, as the client sends it), then the template's settings run
 * with only its Name replaced.
 */
export function buildStartSettings(walked: WalkedTemplate, input: StartSettingsInput): Uint8Array {
  const name = checkGameName(input.name);
  const head = new Writer()
    .u8(SETTINGS_TAG.GameStartSettings)
    .int32(numTeamsOf(walked))
    .string(input.inviteCode ?? null)
    .bool(false)
    .bool(true)
    .int32(input.templateId)
    .string(null)
    .bytes();
  const nameBytes = new Writer().string(name).bytes();
  const s = walked.settingsBytes;
  const { offset, length } = walked.name;
  const out = new Uint8Array(head.length + s.length - length + nameBytes.length);
  out.set(head, 0);
  out.set(s.subarray(0, offset), head.length);
  out.set(nameBytes, head.length + offset);
  out.set(s.subarray(offset + length), head.length + offset + nameBytes.length);
  return out;
}

/** The GameStartSettings' own fields before the settings (the number of random teams, the invite code, the player info, the template id and name). */
const START_SETTINGS_OWN_FIELDS = 5;

/**
 * Decode built start settings with the bundle's own reader: it must read to the last byte, carry every setting
 * the template carries (the same values), the name the new one, and the template id and invite code given.
 * Throws {@link TemplateFormatError} otherwise: nothing is then sent.
 */
export function verifyStartSettings(
  bundle: ClassReader,
  built: Uint8Array,
  walked: WalkedTemplate,
  input: StartSettingsInput,
  budget: ReadBudget = { spent: 0 },
): void {
  const r = new Reader(built);
  let own: unknown;
  try {
    own = bundle.readClass(GAME_START_SETTINGS, r, budget);
  } catch (e) {
    throw new TemplateFormatError(`the start settings do not read back (${e instanceof Error ? e.message : String(e)})`);
  }
  if (r.remaining !== 0) throw new TemplateFormatError(`${r.remaining} byte(s) of the start settings were not read back`);
  if (!isObj(own)) throw new TemplateFormatError('the start settings did not read back as a record');
  const got = fields(own);
  const want = [numTeamsOf(walked), input.inviteCode ?? null, null, input.templateId, null, ...Object.values(walked.settings)];
  want[START_SETTINGS_OWN_FIELDS + NAME_FIELD] = checkGameName(input.name);
  if (got.length !== want.length) throw new TemplateFormatError(`the start settings read back ${got.length} fields, not ${want.length}`);
  got.forEach((v, i) => {
    if (!sameValue(v, want[i])) throw new TemplateFormatError(`start settings field ${i} reads back differently`);
  });
}

// ---------------------------------------------------------------------------
// What a template shows.

const FOG = ['', 'NoFog', 'LightFog', 'ModerateFog', 'Foggy', 'VeryFoggy', 'ExtremeFog'];
const MOVE_ORDER = ['Random', 'Cycle', 'NoLuckCycle'];
const ROUNDING = ['WeightedRandom', 'StraightRound'];
const CATEGORY = ['', 'BuiltInMP', 'BuiltInSPE', 'PlayerOwnedMP', 'PlayerOwnedSPE', 'SinglePlayerLevel'];

/** A `warlight.shared.GameFogLevel` name (1 NoFog … 6 ExtremeFog), or the number when unknown. */
export const fogName = (n: unknown): string => (typeof n === 'number' && FOG[n] ? FOG[n]! : String(n));
/** A `warlight.shared.TemplateCategoryType` name, or the number when unknown. */
export const categoryName = (n: unknown): string => (typeof n === 'number' && CATEGORY[n] ? CATEGORY[n]! : String(n));
const nameOf = (names: readonly string[], n: unknown): string => (typeof n === 'number' && names[n] ? names[n]! : String(n));

const len = (v: unknown): number => (Array.isArray(v) ? v.length : 0);
const minutes = (ms: unknown): number | undefined => {
  const n = finiteNum(ms);
  return n === undefined ? undefined : Math.round(n / 60_000);
};

/** The card types a template's Cards dict turns on (keys are the card type ids). */
function cardsOf(cards: unknown): string[] {
  if (!Array.isArray(cards)) return [];
  return cards
    .map((e) => (Array.isArray(e) ? finiteNum(e[0]) : undefined))
    .filter((t): t is number => t !== undefined)
    .sort((a, b) => a - b)
    .map(cardTypeName);
}

/**
 * The template's settings in GameFeed's spelling, so the settings normalizer (`normalizeSettings`) reads them
 * as it reads a game's: kill rates as percents, fog, move order and rounding by name, the cards as `<Name>Card`
 * keys (their own settings are not read), overrides in GameFeed's `{ bonusID, value }` shape, the mods by id.
 */
export function feedShapedSettings(s: Settings): Record<string, unknown> {
  const pct = (v: unknown) => (finiteNum(v) === undefined ? undefined : Math.round(finiteNum(v)! * 1000) / 10);
  const out: Record<string, unknown> = {
    Map: s.MapID,
    MinimumArmyBonus: s.MinimumArmyBonus,
    BonusArmyPer: s.BonusArmyPer,
    DistributionMode: s.DistributionModeID,
    TerritoryLimit: s.LimitDistributionTerritories,
    InitialPlayerArmiesPerTerritory: s.InitialPlayerArmiesPerTerritory,
    InitialNonDistributionArmies: s.InitialNonDistributionArmies,
    InitialNeutralsInDistribution: s.InitialNeutralsInDistribution,
    OneArmyStandsGuard: s.OneArmyStandsGuard,
    MultiAttack: s.MultiAttack,
    LocalDeployments: s.LocalDeployments,
    NoSplit: s.NoSplit,
    Commanders: s.Commanders,
    AllowTransferOnly: s.AllowTransferOnly,
    AllowAttackOnly: s.AllowAttackOnly,
    AllowPercentageAttacks: s.AllowPercentageAttacks,
    PrivateMessaging: s.PrivateMessaging,
    Pace: s.RealTimeGame === true ? 'RealTime' : 'MultiDay',
    Fog: fogName(s.FogLevel),
    MoveOrder: nameOf(MOVE_ORDER, s.MoveOrder),
    RoundingMode: nameOf(ROUNDING, s.RoundingMode),
    OffensiveKillRate: pct(s.OffenseKillRate),
    DefensiveKillRate: pct(s.DefenseKillRate),
    LuckModifier: s.LuckModifier,
    ArmyCap: s.ArmyCap,
    Wastelands: { NumberOfWastelands: s.NumberOfWastelands, WastelandSize: s.WastelandSize },
    Mods: Array.isArray(s.Mods) ? s.Mods.map((e) => ({ ModID: Array.isArray(e) ? e[0] : undefined })) : [],
    OverriddenBonuses: Array.isArray(s.OverriddenBonuses)
      ? s.OverriddenBonuses.map((e) => (Array.isArray(e) ? { bonusID: e[0], value: e[1] } : e))
      : [],
    Commerce:
      s.CommerceArmyCostMultiplier === null || s.CommerceArmyCostMultiplier === undefined
        ? {}
        : {
            ArmyCostMultiplier: s.CommerceArmyCostMultiplier,
            ...(finiteNum(s.CommerceCityBaseCost) !== undefined ? { CityBaseCost: s.CommerceCityBaseCost } : {}),
            TerritoryCityCostIncrease: s.TerritoryCityCostIncrease,
            GlobalCityCostIncrease: s.GlobalCityCostIncrease,
            CityIncome: s.CityIncome,
          },
  };
  for (const card of cardsOf(s.Cards)) out[`${card.replace(/\s+/g, '')}Card`] = {};
  return out;
}

/** What `warapp_get_template` shows of a template: ids, numbers and flags, the names delimited by the caller. */
export interface TemplateView {
  id: number | undefined;
  /** The template's name (its creator's words). */
  templateName: string | null;
  /** Its description (its creator's words). */
  description: string | null;
  /** The game name a game created from it gets unless another is given (its creator's words). */
  gameName: string | null;
  category: string;
  mapId: number | undefined;
  /** Seats the template invites: players, open seats and AIs (the creator's own list). */
  invitedSeats: number;
  teamsOf: number | undefined;
  /** The number of random teams the players are dealt into (0: not dealt this way; protocol 246). */
  numTeams: number | undefined;
  fixedTeams: number | undefined;
  /** The settings, read by the same normalizer GameFeed's are. */
  settings: Omit<GameSettings, 'raw' | 'overriddenBonuses'> & { overriddenBonuses: number };
  boot: { directMinutes: number | undefined; autoMinutes: number | undefined; bankMinutes: number | undefined };
  realTime: boolean;
  ranked: boolean;
  /** Coins a player pays to join (0: none). */
  coinEntryFee: number | undefined;
  customScenario: boolean;
  openSeatRules: number;
  /** What stops this server creating a game from it (empty: it can). */
  cannotCreate: string[];
}

/** Why this server will not create a game from a template (empty: it can). */
export function createRefusals(w: WalkedTemplate): string[] {
  const out: string[] = [];
  const s = w.settings;
  const t = w.template;
  if (t.SinglePlayerLevelData !== null || [2, 4, 5].includes(finiteNum(t.TemplateCategory) ?? -1)) out.push('a single-player template or level');
  if (s.CustomScenario !== null) out.push('a custom scenario (its start slots are not sent by this server)');
  if ((finiteNum(s.CoinEntryFee) ?? 0) > 0 || (finiteNum(s.ExtraCoins) ?? 0) > 0) out.push('a coin entry fee or prize');
  return out;
}

export function templateView(w: WalkedTemplate): TemplateView {
  const s = w.settings;
  const t = w.template;
  const { raw: _raw, overriddenBonuses, ...settings } = normalizeSettings(feedShapedSettings(s));
  return {
    id: finiteNum(t.ID),
    templateName: typeof t.TemplateName === 'string' ? t.TemplateName : null,
    description: typeof t.TemplateDescription === 'string' ? t.TemplateDescription : null,
    gameName: typeof s.Name === 'string' ? s.Name : null,
    category: categoryName(t.TemplateCategory),
    mapId: finiteNum(s.MapID),
    invitedSeats: len(t.InvitedPlayers),
    teamsOf: finiteNum(t.AtStartDivideIntoTeamsOf),
    numTeams: finiteNum(t.AtStartDivideIntoNumTeams),
    fixedTeams: finiteNum(t.NumberOfFixedTeams),
    settings: { ...settings, overriddenBonuses: overriddenBonuses?.size ?? 0 },
    boot: { directMinutes: minutes(s.DirectBootTime), autoMinutes: minutes(s.AutoBootTime), bankMinutes: minutes(s.InitialBank) },
    realTime: s.RealTimeGame === true,
    ranked: s.RankedGame === true,
    coinEntryFee: finiteNum(s.CoinEntryFee),
    customScenario: s.CustomScenario !== null,
    openSeatRules: len(s.OpenSeatPrerequisites),
    cannotCreate: createRefusals(w),
  };
}

/** GameTemplateInfo positions in read order (the template lists' records), and its field count. */
const TI = { category: 0, description: 1, fog: 2, id: 4, mapId: 6, name: 8 } as const;
export const GAME_TEMPLATE_INFO_FIELDS = 14;

/** One template as GetTemplates / GetTemplatesByID list it: ids and numbers, the names raw (delimited by the caller). */
export interface TemplateInfo {
  id: number;
  name: string | null;
  description: string | null;
  mapId: number | null;
  category: string;
  fog: string;
}

/**
 * Read a GetTemplates or GetTemplatesByID result (`body` at its result-present flag): a present list of optional
 * `GameTemplateInfo`, each read by the bundle's reader, fields by read order. Absent is an empty list.
 */
export function readTemplateInfos(bundle: ClassReader, body: Reader): TemplateInfo[] {
  if (!body.bool()) return [];
  const budget: ReadBudget = { spent: 0 };
  const items = body.list((r) => (r.bool() ? bundle.readClass(GAME_TEMPLATE_INFO, r, budget) : null)) ?? [];
  const out: TemplateInfo[] = [];
  for (const item of items) {
    if (item === null) continue;
    if (!isObj(item) || item.$type !== GAME_TEMPLATE_INFO) throw new TemplateFormatError('a listed template is not a GameTemplateInfo');
    const f = fields(item);
    if (f.length !== GAME_TEMPLATE_INFO_FIELDS) throw new TemplateFormatError(`a GameTemplateInfo has ${f.length} fields, not ${GAME_TEMPLATE_INFO_FIELDS}`);
    const id = finiteNum(f[TI.id]);
    if (id === undefined) throw new TemplateFormatError('a listed template has no id');
    const str = (v: unknown) => (typeof v === 'string' ? v : null);
    out.push({
      id,
      name: str(f[TI.name]),
      description: str(f[TI.description]),
      mapId: finiteNum(f[TI.mapId]) ?? null,
      category: categoryName(f[TI.category]),
      fog: fogName(f[TI.fog]),
    });
  }
  return out;
}
