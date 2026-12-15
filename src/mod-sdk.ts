// What a mod plugin is written against (docs/MODS.md). One plugin describes one war.app mod: what it changes, in
// words, and — for a mod that keeps alliances — how to read them and what to send. The server does the rest: it
// fetches the mod's tables, checks and confirms every write, names the players, and honours an alliance in a plan.
//
// The built-ins (src/mods/) import this file and nothing else, so a plugin dropped into the mods folder can do all
// they do. A change that breaks an existing plugin raises MOD_PLUGIN_API_VERSION.
import { intField, luaArray, type ModTable, type ModValue } from './mod-data.js';

export { intField, luaArray, type ModTable, type ModValue };

/** The version of this interface; a plugin written for another is skipped. */
export const MOD_PLUGIN_API_VERSION = 1;

/** One alliance as a mod keeps it. Every player id in this file is an in-game id, as the mod's tables hold them. */
export interface ModAlliance {
  /** The mod's own id for it: orders alliances and proposals by age. */
  id: number;
  /** Who proposed it. */
  proposer: number;
  /** Who accepted it. */
  accepter: number;
}

/** A proposal waiting for my answer. */
export interface ModProposal {
  id: number;
  from: number;
}

/** A notice the mod left for me (its text holds other players' names: untrusted). */
export interface ModAlert {
  id: number;
  message: string;
}

/** What I can read of a mod's alliances. */
export interface ModAllianceState {
  alliances: ModAlliance[];
  proposalsToMe: ModProposal[];
  alerts: ModAlert[];
}

/**
 * A mod under which two players can ally. A plugin that sets this says the mod works this way: the game skips every
 * attack between two players allied at the start of the turn, and a break is an order in the breaker's own turn that
 * applies at its end. A mod with other rules must not set it: the planner relies on them.
 */
export interface ModAllianceRules {
  /**
   * The alliances from the mod's public table and my own (each empty when the mod stored none yet). `undefined` when
   * a table is not understood: the server then says it could not read them, never that there are none.
   */
  read: (tables: { public: ModTable; mine: ModTable }) => ModAllianceState | undefined;
  /** The message that proposes an alliance to a player. */
  propose: (player: number) => ModTable;
  /** The message that accepts a proposal, by the proposal's id. */
  accept: (proposal: number) => ModTable;
  /** The message that declines one. */
  decline: (proposal: number) => ModTable;
  /** The custom order that breaks my alliance with a player: its line of text, and the payload the mod reads. */
  breakOrder: (other: { id: number; name: string }) => { message: string; payload: string };
  /** Whose alliance a custom order's payload breaks; `undefined` for any other payload, another mod's included. */
  breakTarget: (payload: string) => number | undefined;
  /** Whether a notice says that an ally broke with me. */
  isBreakAlert: (message: string) => boolean;
}

/**
 * What something a mod puts on a territory does to an attack on it: each fort `stops-one-attack` (no defender dies, the
 * territory holds, the fort is gone); `no-damage` (neither side loses anything); `no-capture` (its armies can die).
 */
export type ModWard = 'stops-one-attack' | 'no-damage' | 'no-capture';

/** A phase of a turn, by war.app's own number: the orders of a turn run in this order. */
export const ModPhase = {
  OrderPriorityCards: 12,
  Deploys: 25,
  Gift: 47,
  Attacks: 50,
  ReceiveCards: 100,
} as const;

/** What a player gave for one of a mod's actions. */
export interface ModActionInput {
  /** The host's settings for the mod (`Mod.Settings`). */
  settings: ModTable;
  /** The territory or bonus named, checked against the action's `target`. Its name is the map's: for the order's text only. */
  target: { id: number; name: string };
  /** Me, by in-game id. */
  me: { id: number; name: string };
  /** Which of `options`, as given (an option's id or name). */
  option?: string;
  gold?: number;
}

/** The order an action sends, as the mod's own menu builds it. */
export interface ModActionOrder {
  /** The line other players see. */
  message: string;
  /** What the mod's turn hook reads. */
  payload: string;
  /** The gold it costs (a purchase). */
  gold?: number;
  /** When it runs ({@link ModPhase}); a purchase without one runs after everything. A card needs one. */
  phase?: number;
  /** The unit it puts on the map: refused when I would then hold more than `max`. Matched by the start of its name. */
  unit?: { name: string; max?: number };
  /** What it already does to this turn's attacks, for the simulator: leave out what only counts from the next turn. */
  effect?: { ward?: ModWard; unit?: { attack: number; defence: number; toughness: number; wears?: true } };
}

/** One thing a player can do with a mod in a turn: buy something, or play one of its cards. */
export interface ModAction {
  /** Its name in an order, such as `buy-dragon`; unique in the plugin. */
  name: string;
  /** What it does and when, in our words. */
  description: string;
  /** Where it goes: my territory, any territory or a bonus. */
  target: 'mine' | 'any' | 'bonus';
  /** Set for a card: the card's name in the game's settings. Without it the action is a purchase. */
  card?: string;
  /** The choices, for an action that has them (`id` is what the payload names). */
  options?: (settings: ModTable) => { id: string; name: string; detail: string }[];
  /** The player names the gold to spend. */
  takesGold?: boolean;
  /** Whether the host enabled it (default: yes). */
  enabled?: (settings: ModTable) => boolean;
  /** The order, or why it cannot be sent. */
  build: (input: ModActionInput) => ModActionOrder | string;
  /** Reads `build`'s payload back; `undefined` for any other payload. */
  parse: (payload: string) => { target: number; option?: string; gold?: number } | undefined;
}

/** What a turn's orders do, for {@link ModPlugin.check}. */
export interface ModTurnFacts {
  settings: ModTable;
  /** Commerce: the gold these orders leave unspent, and my income. */
  goldLeft?: number;
  income?: number;
  /** My moves into territories I do not hold: what stands there, as far as I can see. */
  attacks: { to: number; units: string[]; structures: Readonly<Record<string, number>> }[];
}

/** One of my territories, for {@link ModPlugin.advise}. */
export interface ModAdviceSite {
  id: number;
  armies: number;
  /** My commander stands here at the start of the turn. */
  commander: boolean;
  /** Every neighbour is mine. */
  interior: boolean;
  /** Something of a mod's already protects it. */
  warded: boolean;
  /** The largest enemy stack in view beside it; absent when no enemy is. */
  enemy?: number;
  /** After the plan's orders one stack beside it can still take it: the smallest deploy that does, and the enemy's estimated one. */
  falls?: { needs: number; deploy: number };
  /** The bonus income its loss costs me. */
  income: number;
}

/** The turn as {@link ModPlugin.advise} sees it: after the plan's own orders. */
export interface ModAdviceFacts {
  settings: ModTable;
  /** Commerce: my gold this turn. */
  gold?: number;
  /** The armies an amount of gold buys. */
  armiesFor: (gold: number) => number;
  /** Turns of saving everything until I hold a price (0: now); `undefined` when it would take too long. */
  turnsToSave: (price: number) => number | undefined;
  /** Commerce: the gold a city pays each turn, when the settings say. */
  cityIncome?: number;
  sites: readonly ModAdviceSite[];
  /** How many of a card I hold, by the name the mod gave it. */
  cards: (name: string) => number;
  /** How many units I have whose name starts so. */
  units: (name: string) => number;
  /** The territory in view with the most fog next to it. */
  lookout?: number;
}

/** One thing worth doing with a mod this turn. */
export interface ModAdvice {
  /** One of the plugin's `actions`. */
  action: string;
  target: number;
  option?: string;
  gold?: number;
  /** Why, in our words: territories by id. */
  why: string;
  /** Turns of saving before it can be bought; absent when it can be done now. */
  saveTurns?: number;
}

/** A player's gold gift to another, in a mod that allows them (in-game ids). */
export interface ModGift {
  settings: ModTable;
  from: number;
  to: number;
  gold: number;
  /** A line shown with it. */
  message?: string;
  /** Show every player how much it was. */
  reveal?: boolean;
}

/** A gift repeated each turn, as the mod's public table lists it. */
export interface ModGiftPlan {
  /** What `cancel` takes. */
  id: number;
  from: number;
  to: number;
  gold: number;
  /** It ends by itself, and cannot be cancelled in the mod's menu. */
  locked: boolean;
}

/** A mod whose menu sends gold to another player at once, by a message. */
export interface ModGiftRules {
  /** The most of `gold` the other player receives, after the mod's tax. */
  received: (gift: ModGift) => number;
  /** What the mod's answer says the other player received; `undefined` when it refused. */
  given: (reply: ModTable) => number | undefined;
  send: (gift: ModGift) => ModTable;
  /** The same gift now and each turn: for `turns` turns, or until cancelled. */
  repeat: (gift: ModGift, turns: number | undefined) => ModTable;
  /** The most `turns` the host allows. */
  maxTurns: (settings: ModTable) => number;
  plans: (publicData: ModTable) => ModGiftPlan[] | undefined;
  cancel: (plan: number, from: number) => ModTable;
}

export interface ModPlugin {
  /** {@link MOD_PLUGIN_API_VERSION} as the plugin was written for. */
  apiVersion: number;
  /** The mod's id, as in its war.app page and a game's settings. */
  id: number;
  name: string;
  /** Whether it changes a rule while turns are played (combat, income, orders, cards). */
  turnRules: boolean;
  /** The plan applies what it changes, so a plan need not warn that its rules may not hold. */
  modelled?: boolean;
  /** What it does, in our words, for a plan's warnings. */
  note: string;
  /** The note in one short clause, for warapp_plan_turn's default answer (`mods`). */
  short: string;
  /** Set only by a mod that keeps alliances. */
  alliances?: ModAllianceRules;
  /** What a player can do with it in a turn's orders. */
  actions?: ModAction[];
  /** Warnings about a turn's orders: territories by id, never by name. */
  check?: (facts: ModTurnFacts) => string[];
  /** Set only by a mod that lets a player give gold away. */
  gifts?: ModGiftRules;
  /** Its structures and units that change an attack on the territory they stand on, by the name the mod gives them. */
  wards?: { structures?: Readonly<Record<string, ModWard>>; units?: Readonly<Record<string, ModWard>> };
  /** Its units' extra damage: the armies each territory next to the target loses in an attack the unit takes part in. */
  splash?: (settings: ModTable, unit: string) => number;
  /** Units, by the start of their name, worth more at home than in an attack: no advice moves them. */
  homeUnits?: readonly string[];
  /** What is left of `gold` kept to the next turn. */
  keepsOf?: (settings: ModTable, gold: number, income: number) => number;
  /** What is worth doing this turn; none for nothing. Advice only: the plan adds no such order. */
  advise?: (facts: ModAdviceFacts) => ModAdvice[];
}

/** A plugin, type-checked where it is written. */
export const defineMod = (p: ModPlugin): ModPlugin => p;

/** A card played on one place whose payload is `prefix` and the place's id: what most mods' cards are. */
export function cardAction(c: {
  name: string;
  description: string;
  card: string;
  target: ModAction['target'];
  prefix: string;
  phase: number;
  text: (target: string, me: string) => string;
  enabled?: (settings: ModTable) => boolean;
  ward?: ModWard;
}): ModAction {
  return {
    name: c.name,
    description: c.description,
    card: c.card,
    target: c.target,
    ...(c.enabled ? { enabled: c.enabled } : {}),
    build: ({ target, me }) => ({ message: c.text(target.name, me.name), payload: `${c.prefix}${target.id}`, phase: c.phase, ...(c.ward ? { effect: { ward: c.ward } } : {}) }),
    parse: (payload) => {
      const id = payloadNumbers(payload, c.prefix, 1)?.[0];
      return id === undefined ? undefined : { target: id };
    },
  };
}

/** The sites an enemy can reach, the one most worth protecting first: my commander's, then one that falls, then by income and stack. */
export const exposedSites = (sites: readonly ModAdviceSite[]): ModAdviceSite[] =>
  sites
    .filter((s) => !s.warded && (s.enemy !== undefined || s.falls))
    .sort(
      (a, b) =>
        Number(b.commander) - Number(a.commander) || Number(!!b.falls) - Number(!!a.falls) || b.income - a.income || (b.enemy ?? 0) - (a.enemy ?? 0) || a.id - b.id,
    );

/** Why a site needs protecting, in words. */
export const siteRisk = (s: ModAdviceSite): string =>
  `territory ${s.id}${s.commander ? ' (your commander)' : ''} ` +
  (s.falls ? `falls to a deploy of ${s.falls.needs} (its enemy is estimated at ${s.falls.deploy})` : `faces a stack of ${s.enemy}`) +
  (s.income > 0 ? ` and holds ${s.income} bonus income` : '');

/** A number in a table, whole or not; `fallback` when it holds none. */
export function numField(t: ModTable, key: string, fallback: number): number {
  const v = t.get(key);
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** The numbers after `prefix` in a payload, split at `separator`; `undefined` unless there are exactly `count` whole ones. */
export function payloadNumbers(payload: string, prefix: string, count: number, separator = '|'): number[] | undefined {
  if (!payload.startsWith(prefix)) return undefined;
  const parts = payload.slice(prefix.length).split(separator);
  return parts.length === count && parts.every((p) => /^\d{1,9}$/.test(p)) ? parts.map(Number) : undefined;
}

/** The entries of an optional Lua array of tables; `[]` when absent, `undefined` when it is something else. */
export function records(t: ModTable, key: string): ModTable[] | undefined {
  const v: ModValue | undefined = t.get(key);
  if (v === undefined || v === null) return [];
  const list = luaArray(v);
  return list?.every((x): x is ModTable => x instanceof Map) ? list : undefined;
}
