// The `mod` orders of a turn: something a mod the game runs lets a player buy, or a card it added, as its plugin
// (src/mod-sdk.ts `actions`) writes them. Shared by warapp_submit_turn and warapp_check_plan. The checks here are the ones
// the mods' own menus make: the host enabled it, the territory is mine, I hold the card, I can pay, I am under the
// limit. The encodings are read from the client bundle and the payloads from the mods' published sources: UNVERIFIED live.
//
// A game without a `mod` order costs no request, unless one of its mods has a `check` (warnings about the orders).
import { McpToolError } from '@chrischall/mcp-utils';
import { z } from 'zod';
import type { Card } from '../cards.js';
import type { BoardState, TerritoryWards } from '../board.js';
import { addWard, type LiveTerritory } from '../live.js';
import { modPlugin } from '../mod-host/registry.js';
import type { ModAction, ModActionOrder, ModPlugin, ModTable } from '../mod-sdk.js';
import type { Game, GameMap } from '../normalize.js';
import type { GameModSettings } from '../mod-state.js';
import type { TurnOrder } from '../protocol/methods.js';
import { SERVER_ERROR_MESSAGES } from '../protocol/rpc.js';
import { untrustedText } from './common.js';
import { failureText, type LiveContext } from './live-context.js';
import { modSettingsOf, settingsTable } from './mod-state.js';
import { resolveBonus, resolveTerritory } from './resolve.js';

const ref = z.union([z.number(), z.string()]);

/** The `mod` order of the turn tools. */
export const modOrderArg = z.object({
  kind: z.literal('mod'),
  mod: z.coerce.number().int().positive().describe('The mod, by id (warapp_get_game `mods`).'),
  action: z.string().min(1).max(64).describe('What to do: an `action` that mod lists in `mods[].actions`, e.g. "buy-worker" or "play-fort".'),
  target: ref.describe('Where: a territory (or, for an action whose `target` is bonus, a bonus), by id or name.'),
  option: z.string().max(64).optional().describe("Which of the action's `options`, by id or name."),
  gold: z.coerce.number().int().min(1).optional().describe('How much gold to spend, for an action that asks.'),
});

export type ModOrderInput = Omit<z.infer<typeof modOrderArg>, 'kind'>;

/** One checked mod order. */
export interface ModOrder {
  mod: number;
  action: string;
  target: { id: number; name: string };
  option?: string;
  /** The gold it costs. */
  gold?: number;
  card?: Card;
  /** What it does to this turn's attacks on its target. */
  effect?: ModActionOrder['effect'];
  order: Extract<TurnOrder, { kind: 'custom' | 'custom-card' }>;
}

const nothingSent = (message: string, hint: string): McpToolError => new McpToolError(`${message} Nothing was sent.`, { hint });
const SEE_ACTIONS = 'warapp_get_game lists what each mod lets you do (`mods[].actions`).';

type Ctx = Pick<LiveContext, 'rpc' | 'bundle' | 'gameFacts'>;

/** The mods' settings and added cards; a failed or unreadable read is thrown. */
async function settingsFor(ctx: Ctx, game: Game): Promise<GameModSettings> {
  let why = 'they arrived in a shape this server does not understand';
  try {
    const read = await modSettingsOf(ctx, game);
    if (read) return read;
  } catch (e) {
    why = failureText(e);
  }
  throw nothingSent(`The mod settings of game ${game.id} could not be read (${why}).`, 'Retry in a moment, or leave the mod orders out.');
}

function optionOf(action: ModAction, settings: ModTable, given: string | undefined, where: string): string | undefined {
  const options = action.options?.(settings);
  if (!options) {
    if (given !== undefined) throw nothingSent(`${where} takes no \`option\`.`, 'Leave it out.');
    return undefined;
  }
  const want = given?.trim().toLowerCase();
  const found = options.find((o) => o.id.toLowerCase() === want) ?? options.find((o) => o.name.toLowerCase() === want);
  if (!found) {
    throw nothingSent(
      `${where} needs an \`option\` this game has.`,
      options.length ? `One of: ${options.map((o) => `${o.id} (${untrustedText(o.name)})`).join(', ')}.` : 'The host left none to choose from.',
    );
  }
  return found.id;
}

/**
 * The `mod` orders, checked and built; a wrong one throws, saying nothing was sent. `hand` is what I may play from, `used`
 * the cards other orders already take.
 */
export async function buildModOrders(
  ctx: Ctx,
  game: Game,
  inputs: readonly ModOrderInput[],
  at: { map: GameMap; board: readonly LiveTerritory[]; me: number; myName: string; hand: readonly Card[]; used: ReadonlySet<string> },
): Promise<ModOrder[]> {
  if (!inputs.length) return [];
  for (const { mod } of inputs) {
    if (!game.settings?.modIds?.includes(mod)) throw nothingSent(`Game ${game.id} does not run mod ${mod}.`, SEE_ACTIONS);
    if (!modPlugin(mod)?.actions?.length) throw nothingSent(`This server knows no action for mod ${mod}.`, `Use the mod's own menu in the web client. ${SEE_ACTIONS}`);
  }
  const read = await settingsFor(ctx, game);
  const taken = new Set(at.used);
  const boughtUnits = new Map<string, number>();
  return inputs.map((input): ModOrder => {
    const plugin = modPlugin(input.mod)!;
    const action = plugin.actions!.find((a) => a.name === input.action);
    if (!action) throw nothingSent(`${plugin.name} (mod ${plugin.id}) has no action of that name.`, `It has: ${plugin.actions!.map((a) => a.name).join(', ')}.`);
    const where = `\`${action.name}\` of ${plugin.name} (mod ${plugin.id})`;
    const settings = settingsTable(read, plugin.id);
    if (!settings) throw nothingSent(`The settings of ${plugin.name} (mod ${plugin.id}) could not be understood.`, "Use the mod's own menu in the web client.");
    if (action.enabled && !action.enabled(settings)) throw nothingSent(`The host did not enable ${where} in game ${game.id}.`, SEE_ACTIONS);

    const found = action.target === 'bonus' ? resolveBonus(at.map, input.target) : resolveTerritory(at.map, input.target);
    const target = { id: found.id, name: found.name };
    if (action.target === 'mine' && at.board.find((t) => t.territoryId === target.id)?.owner !== at.me) {
      throw nothingSent(`Territory ${target.id} is not yours on the live board, and ${where} goes on a territory of yours.`, 'warapp_get_live_board lists your territories.');
    }
    if (action.takesGold && input.gold === undefined) throw nothingSent(`${where} needs \`gold\`: how much to spend.`, SEE_ACTIONS);
    if (!action.takesGold && input.gold !== undefined) throw nothingSent(`${where} has no price for you to choose, so it takes no \`gold\`.`, 'Leave it out.');
    const option = optionOf(action, settings, input.option, where);

    const built = action.build({ settings, target, me: { id: at.me, name: at.myName }, ...(option !== undefined ? { option } : {}), ...(input.gold !== undefined ? { gold: input.gold } : {}) });
    if (typeof built === 'string') throw nothingSent(`${where}: ${built}`, SEE_ACTIONS);
    const { message, payload, gold, phase, unit, effect } = built;
    if (gold !== undefined && game.settings?.commerce !== true) throw nothingSent(`${where} costs gold, and game ${game.id} is not a commerce game.`, 'Leave it out.');
    if (unit) {
      const have = at.board.reduce((n, t) => n + (t.owner === at.me ? (t.specialUnits ?? []).filter((u) => u.name?.startsWith(unit.name)).length : 0), 0);
      const before = boughtUnits.get(unit.name) ?? 0;
      boughtUnits.set(unit.name, before + 1);
      if (unit.max !== undefined && have + before >= unit.max) {
        throw nothingSent(`${where}: you may hold ${unit.max} of that unit at a time and have ${have}${before ? `, with ${before} more in these orders` : ''}.`, 'The mod would skip the purchase.');
      }
    }
    const said = { mod: plugin.id, action: action.name, target, ...(option !== undefined ? { option } : {}), ...(gold !== undefined ? { gold } : {}), ...(effect ? { effect } : {}) };
    if (action.card === undefined) {
      return { ...said, order: { kind: 'custom', message, payload, modId: plugin.id, ...(gold !== undefined ? { gold } : {}), ...(phase !== undefined ? { phase } : {}) } };
    }
    const added = read.cards.filter((c) => c.mod === plugin.id);
    const type = added.find((c) => c.name === action.card);
    if (!type || phase === undefined) throw nothingSent(`Game ${game.id}'s settings show no card for ${where}.`, SEE_ACTIONS);
    const card = at.hand.find((c) => c.type === type.id && !taken.has(c.id));
    if (!card) {
      throw nothingSent(`You hold no card (type ${type.id}) ${at.hand.some((c) => c.type === type.id) ? 'left ' : ''}for ${where}.`, 'warapp_get_live_board shows your hand (`cards.held`).');
    }
    taken.add(card.id);
    return { ...said, card: { ...card, name: untrustedText(type.name) }, order: { kind: 'custom-card', cardId: card.id, cardType: type.id, message, payload, phase } };
  });
}

/**
 * The gold the mod orders cost together. Refused when it is more than my gold as the board shows it; the income model's
 * figure leaves out gold saved on earlier turns, so it only warns elsewhere.
 */
export function modOrdersGold(orders: readonly ModOrder[], gold: { source: 'standing' | 'model'; gold: number } | undefined): number {
  const cost = orders.reduce((n, o) => n + (o.gold ?? 0), 0);
  if (gold?.source === 'standing' && cost > gold.gold) {
    throw nothingSent(`The mod orders cost ${cost} gold, but you have ${gold.gold}. ${SERVER_ERROR_MESSAGES[597]}`, 'Buy less.');
  }
  return cost;
}

/** One mod order in words, its target as the caller writes it. */
export const modOrderLine = (o: { mod: number; action: string; option?: string; gold?: number }, target: string): string =>
  `${o.action} of mod ${o.mod}${o.option !== undefined ? ` (option ${o.option})` : ''} on ${target}${o.gold !== undefined ? `, ${o.gold} gold` : ''}`;

/** The board this turn's attacks meet: `board` with the units and wards `orders` put there before them. */
export function withModEffects(board: BoardState, orders: readonly ModOrder[], me: number): BoardState {
  const effects = orders.filter((o) => o.effect);
  if (!effects.length) return board;
  return {
    ...board,
    territories: board.territories.map((t) => {
      const here = effects.filter((o) => o.target.id === t.territoryId);
      if (!here.length) return t;
      const units = here.flatMap((o, i) => (o.effect!.unit ? [{ kind: 'custom' as const, id: `bought-${o.mod}-${t.territoryId}-${i}`, playerId: me, combat: o.effect!.unit }] : []));
      const wards = here.reduce<TerritoryWards | undefined>((w, o) => (o.effect!.ward ? addWard(w, o.effect!.ward) : w), t.wards);
      return { ...t, ...(units.length ? { specialUnits: [...(t.specialUnits ?? []), ...units] } : {}), ...(wards ? { wards } : {}) };
    }),
  };
}

/** What these mod orders rest on, for a preview; none for none. */
export const modOrderWarnings = (orders: readonly ModOrder[]): string[] =>
  orders.length
    ? [
        `${orders.map((o) => modOrderLine(o, `${o.target.id}`)).join('; ')}: sent as the mod's own menu sends ` +
          `${orders.length === 1 ? 'it' : 'them'}, UNVERIFIED live. The checks here count only a unit or a ward that stands before this turn's attacks. Read the board once the turn resolves.`,
      ]
    : [];

/**
 * The warnings the game's plugins give about a turn (their `check`): no request when none has one. A failed read is said,
 * never thrown.
 */
export async function modCheckWarnings(
  ctx: Ctx,
  game: Game,
  turn: {
    board: readonly LiveTerritory[];
    me: number;
    moves: readonly { to: number }[];
    /** Commerce: the gold left after everything these orders buy, when my gold was read from the board. */
    goldLeft?: number;
    income?: number;
  },
): Promise<string[]> {
  const plugins = (game.settings?.modIds ?? [])
    .map(modPlugin)
    .filter((p): p is ModPlugin & { check: NonNullable<ModPlugin['check']> } => p?.check !== undefined);
  if (!plugins.length) return [];
  let read: GameModSettings;
  try {
    read = await settingsFor(ctx, game);
  } catch (e) {
    return [`What this game's mods do to these orders was not checked: their settings could not be read (${failureText(e)}).`];
  }
  const attacks = [...new Set(turn.moves.map((m) => m.to))].flatMap((to) => {
    const t = turn.board.find((x) => x.territoryId === to);
    if (!t || t.owner === turn.me) return [];
    return [{ to, units: (t.specialUnits ?? []).flatMap((u) => (u.name !== undefined ? [u.name] : [])), structures: t.structures ?? {} }];
  });
  return plugins.flatMap((p) => {
    const settings = settingsTable(read, p.id);
    if (!settings) return [];
    return p.check({
      settings,
      attacks,
      ...(turn.goldLeft !== undefined ? { goldLeft: turn.goldLeft } : {}),
      ...(turn.income !== undefined ? { income: turn.income } : {}),
    });
  });
}
