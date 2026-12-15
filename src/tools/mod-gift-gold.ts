// warapp_mod_gift_gold: give gold to a player in a game whose mod lets players do so (Gift Gold Ultra 3), once or every
// turn, or stop a repeated gift, as the mod's own menu does: one GameCustomMessage whose payload the mod's plugin builds
// (src/mod-sdk.ts `gifts`). Gated on the user's confirmation: the gold moves at once and cannot be taken back. The
// encoding is read from the client bundle, the messages from the mod's published source: both UNVERIFIED live.
//
// The mod answers a gift with what the other player received, or why not; that answer is the proof. A cancellation is
// read back from the mod's public list. Like a nudge, it reaches another player, so an automated one is refused unless
// WARAPP_CHAT_AUTOMATION is on.
import { CONFIRM_INJECTION_RULE, McpToolError, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { AUTOMATED_CHAT_OFF, chatAutomationMode } from '../chat-automation.js';
import { inGameOf, standingGold } from '../live.js';
import { modTableXml, parseModTable, type ModTable } from '../mod-data.js';
import { giftModOf, modPlugin, type GiftMod } from '../mod-host/registry.js';
import type { ModGift, ModGiftPlan } from '../mod-sdk.js';
import { Method, writeGameCustomMessageParams } from '../protocol/methods.js';
import { gameIdArg, shownAccount, UNTRUSTED_PREVIEW_NOTE, untrustedText } from './common.js';
import { gameInPlay, seatLabel } from './end-game-common.js';
import { mintMeta } from './hints.js';
import { readLatestBoard, requireApprovedAccount, writeAccount, type LiveContext } from './live-context.js';
import { fetchModData, modSettingsOf, settingsTable } from './mod-state.js';
import { resolvePlayer } from './resolve.js';
import { noBrowserNote } from './session.js';
import { defineGatedWrite, refuse, sendAndVerify, worded } from './write-kit.js';

const MESSAGE_ERRORS: Readonly<Record<number, string>> = {
  591: 'The mod itself failed on this message (ModFailed), so nothing should have changed.',
  594: 'This game is archived, so its mods take no messages.',
};
const CHECK = "Check your gold on warapp_get_live_board and the mod's data in warapp_get_game before sending anything again.";
const MAX_MESSAGE = 25;

interface GiftState {
  gameId: number;
  me: number;
  modId: number;
  action: 'give' | 'cancel';
  /** The message's table, as XML. */
  payload: string;
  /** Give: the other player and the gold. */
  player?: number;
  gold?: number;
  repeat?: number | 'until-cancelled';
  /** Cancel: the gift stopped, as it stood in the preview. */
  plan?: ModGiftPlan;
}

/** The repeated gifts the mod lists, read fresh. */
async function readPlans(ctx: LiveContext, gameId: number, mod: GiftMod): Promise<ModGiftPlan[]> {
  const data = await fetchModData(ctx, gameId);
  const xml = data?.public.get(mod.id);
  const table: ModTable | undefined = data && (xml === undefined ? new Map() : parseModTable(xml));
  const plans = table && mod.gifts.plans(table);
  if (!plans) throw new Error("the mod's data arrived in a shape this server does not understand");
  return plans;
}

const samePlan = (a: ModGiftPlan | undefined, b: ModGiftPlan): boolean => a !== undefined && a.from === b.from && a.to === b.to && a.gold === b.gold;

export function registerModGiftGoldTool(server: McpServer, ctx: LiveContext, opts: { env?: Record<string, string | undefined> } = {}): void {
  const title = 'Give gold to a player through a war.app mod';
  defineGatedWrite(
    server,
    { title, _meta: mintMeta('change', ['gift gold', 'send gold to a player', 'give gold every turn', 'cancel gold payment', 'gift gold mod']) },
    {
      name: 'warapp_mod_gift_gold',
      description:
        'Give some of your gold to a player in a war.app (Warzone) commerce game that runs a gold-gift mod (Gift Gold Ultra 3), as the ' +
        "signed-in account — the mod's own menu. `give` moves it AT ONCE, for good, outside your turn's orders; with `repeat`, the " +
        'same amount goes again every turn, for a number of turns (which cannot be stopped) or until you cancel it. `cancel` stops ' +
        'a gift repeated until cancelled, by its `plan` number. The host may tax a gift: the preview says what arrives. Gold your ' +
        'committed orders already spend is not free to give: give it first, then submit. Refused for more than your gold on the ' +
        "board, a player out of the game, or a game without such a mod. The mod's shared accounts work in the web client only. " +
        `UNVERIFIED live: read from the client bundle and the mod's published source.${noBrowserNote(ctx.hosted)} ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({ title, readOnly: false, destructive: true, idempotent: false, openWorld: true }),
      inputSchema: z.object({
        game_id: gameIdArg,
        action: z.enum(['give', 'cancel']).default('give').describe('`give` gold, or `cancel` a gift you repeat until cancelled.'),
        player: z.union([z.number(), z.string()]).optional().describe('give: who gets it, by name or GameFeed id.'),
        gold: z.coerce.number().int().min(1).optional().describe('give: how much (each turn, with `repeat`).'),
        repeat: z
          .union([z.literal('until-cancelled'), z.coerce.number().int().min(2)])
          .optional()
          .describe('give: again every turn, for this many turns or "until-cancelled". Leave it out for one gift.'),
        message: z.string().max(MAX_MESSAGE).optional().describe(`give: a short line kept with the gift, at most ${MAX_MESSAGE} characters.`),
        reveal: z.boolean().optional().describe('give: show every player how much it was (default: no).'),
        plan: z.coerce.number().int().min(1).optional().describe('cancel: the number of your repeated gift; needed when you have more than one.'),
        automated: z
          .boolean()
          .optional()
          .describe('True when you send this on your own, without the user asking for it: refused unless WARAPP_CHAT_AUTOMATION is on.'),
      }),
      async plan({ game_id, action, player, gold, repeat, message, reveal, plan, automated }) {
        if (automated && chatAutomationMode(opts.env) !== 'on') throw new McpToolError(AUTOMATED_CHAT_OFF);
        const { gameId, me, game, seat, meInGame } = await gameInPlay(ctx, game_id, 'a gold gift', { picking: false });
        const mod = giftModOf(game.settings?.modIds);
        if (!mod) refuse(`Game ${gameId} runs no mod that lets players give gold, so nothing was sent.`, "warapp_get_game lists the game's mods.");
        if (game.settings?.commerce !== true) refuse(`Game ${gameId} is not a commerce game, so there is no gold to give; nothing was sent.`, 'Check warapp_get_game.');
        const common = {
          account: shownAccount(seat.name, me),
          game: { id: gameId, name: game.name === undefined ? null : untrustedText(game.name), state: game.state },
          unverified: "The message is read from the client bundle and the mod's published source, and has not been sent in a live game yet.",
          untrusted: UNTRUSTED_PREVIEW_NOTE,
        };
        // `bound`: what the approval covers besides the message (a cancellation's message names only a position in a list).
        const gate = (summary: string, payload: string, willSend: Record<string, unknown>, preview: Record<string, unknown>, bound: Record<string, unknown> = {}) => ({
          action: 'warapp.mod_gift_gold',
          summary: `${summary} in war.app game ${gameId} (${mod.name})`,
          account: writeAccount(me),
          target: gameId,
          payload: { method: 'GameCustomMessage', gameId, modId: mod.id, payload, ...bound },
          willSend: { game: gameId, mod: mod.id, action, ...willSend },
          preview: { ...preview, ...common },
        });

        if (action === 'cancel') {
          const mine = (await readPlans(ctx, gameId, mod)).filter((p) => p.from === meInGame);
          const list = mine.map((p) => `${p.id} (${p.gold} gold to ${seatLabel(game, p.to)}${p.locked ? ', for a set number of turns' : ''})`).join('; ') || 'none';
          const found = plan === undefined ? (mine.length === 1 ? mine[0] : undefined) : mine.find((p) => p.id === plan);
          if (!found) refuse(`${plan === undefined ? 'Name the repeated gift to cancel with `plan`' : `You have no repeated gift ${plan} in game ${gameId}`}; nothing was sent.`, `Yours: ${list}.`);
          if (found.locked) refuse(`Repeated gift ${found.id} runs for a set number of turns, and the mod lets nobody cancel it; nothing was sent.`, `Yours: ${list}.`);
          const payload = modTableXml(mod.gifts.cancel(found.id, meInGame));
          return {
            gate: gate(
              `Stop giving ${found.gold} gold every turn to ${seatLabel(game, found.to)}`,
              payload,
              { plan: found.id },
              { effect: `The ${found.gold} gold you give ${seatLabel(game, found.to)} every turn stops. Gold already given stays given.` },
              { stops: { to: found.to, gold: found.gold } },
            ),
            state: { gameId, me, modId: mod.id, action, payload, plan: found } satisfies GiftState as GiftState,
          };
        }

        if (player === undefined || gold === undefined) refuse('A gift needs `player` and `gold`; nothing was sent.', 'Give both.');
        const target = resolvePlayer(game.players, player);
        const who = `player ${target.id}`;
        if (target.id === me) refuse('You cannot give gold to yourself; nothing was sent.', 'Name another player.');
        const to = inGameOf(target);
        if (to === undefined) refuse(`${who}'s in-game id could not be read, so nothing was sent.`, 'Check warapp_get_game.');
        if ((target.state ?? 'Playing') !== 'Playing') refuse(`${who} is no longer playing in game ${gameId} (state: ${target.state}); nothing was sent.`, 'Check warapp_get_game.');
        const read = await modSettingsOf(ctx, game);
        const settings = read && settingsTable(read, mod.id);
        if (!settings) refuse(`The settings of ${mod.name} in game ${gameId} could not be read, so a tax could not be told and nothing was sent.`, 'Retry in a moment.');
        const have = standingGold((await readLatestBoard(ctx, gameId)).info, meInGame);
        if (have === undefined) refuse(`Your gold in game ${gameId} could not be read, so nothing was sent.`, 'Retry in a moment.');
        if (gold > have) refuse(`You have ${have} gold in game ${gameId}, less than ${gold}; nothing was sent.`, 'Give less.');
        const max = mod.gifts.maxTurns(settings);
        if (typeof repeat === 'number' && repeat > max) refuse(`This game allows a repeated gift for at most ${max} turns; nothing was sent.`, 'Give fewer turns, or "until-cancelled".');
        const gift: ModGift = { settings, from: meInGame, to, gold, ...(message ? { message } : {}), ...(reveal ? { reveal } : {}) };
        const received = mod.gifts.received(gift);
        const payload = modTableXml(repeat === undefined ? mod.gifts.send(gift) : mod.gifts.repeat(gift, repeat === 'until-cancelled' ? undefined : repeat));
        const again = repeat === undefined ? '' : repeat === 'until-cancelled' ? ' now and every turn until you cancel it' : ` now and every turn, ${repeat} turns in all`;
        return {
          gate: gate(
            `Give ${gold} gold to ${who}${again}`,
            payload,
            { player: target.id, gold, ...(repeat !== undefined ? { repeat } : {}), ...(message ? { message } : {}), reveal: reveal === true },
            {
              effect:
                `${gold} of your ${have} gold goes to ${who} at once${repeat === undefined ? '' : `, and again${again.replace(' now and', '')}`}. It cannot be taken back.` +
                (received < gold ? ` The host taxes it: at most ${received} arrives, less if you already gave gold this turn.` : '') +
                (typeof repeat === 'number' ? ' A gift for a set number of turns cannot be cancelled.' : ''),
              player: { player: target.id, inGameId: to, name: untrustedText(target.name) },
              goldAfter: have - gold,
              ...(seat.hasCommittedOrders ? { warning: 'Your orders are committed: if they spend this gold, withdraw them (warapp_uncommit_turn) and submit again after the gift.' } : {}),
            },
          ),
          state: { gameId, me, modId: mod.id, action, payload, player: target.id, gold, ...(repeat !== undefined ? { repeat } : {}) } satisfies GiftState as GiftState,
        };
      },
      async execute(st: GiftState) {
        await requireApprovedAccount(ctx, writeAccount(st.me));
        const found = modPlugin(st.modId);
        if (!found?.gifts) refuse(`This server no longer has the plugin of mod ${st.modId}, so nothing was sent.`, 'Start again.');
        const mod = found as GiftMod;
        // The mod numbers its list by position: one that ended since the preview moves the rest.
        if (st.plan) {
          const now = (await readPlans(ctx, st.gameId, mod)).find((p) => p.id === st.plan!.id);
          if (!samePlan(now, st.plan)) refuse(`The mod's list of repeated gifts changed since the preview, so nothing was sent.`, 'Preview the cancellation again.');
        }
        const base = {
          game: { id: st.gameId },
          action: st.action,
          ...(st.player !== undefined ? { player: st.player, gold: st.gold } : {}),
          ...(st.repeat !== undefined ? { repeat: st.repeat } : {}),
          ...(st.plan ? { plan: st.plan.id } : {}),
        };
        let reply: ModTable | undefined;
        return sendAndVerify({
          send: async () => {
            const env = await ctx.rpc.call('GameCustomMessage', Method.GameCustomMessage, (w) =>
              writeGameCustomMessageParams(w, { gameId: st.gameId, modId: st.modId, payload: st.payload }),
            );
            try {
              const xml = env.body.string();
              reply = xml === null ? undefined : parseModTable(xml, { anyRoot: true });
            } catch {
              // An answer in another shape: said below as unconfirmed.
            }
          },
          refused: worded(MESSAGE_ERRORS),
          unanswered: (failure) => ({
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            ...base,
            warning: `war.app did not confirm the message (${failure}), so it may have gone through. ${CHECK}`,
          }),
          readBack: async () => (st.plan ? readPlans(ctx, st.gameId, mod) : undefined),
          unreadable: (failure) => ({
            status: 'unconfirmed' as const,
            outcome: 'unconfirmed' as const,
            ...base,
            warning: `war.app took the message, but the mod's data could not be read back (${failure}). ${CHECK}`,
          }),
          classify: (plans) => {
            const said = reply?.get('Message');
            const modSaid = typeof said === 'string' ? { modSaid: untrustedText(said) } : {};
            if (st.plan) {
              const still = plans?.some((p) => samePlan(p, st.plan!));
              return still
                ? { status: 'unconfirmed' as const, outcome: 'unconfirmed' as const, ...base, ...modSaid, warning: `war.app took the message, but the mod still lists a gift like it. ${CHECK}` }
                : { status: 'cancelled' as const, outcome: 'confirmed' as const, ...base, ...modSaid };
            }
            const received = reply && mod.gifts.given(reply);
            if (received !== undefined) return { status: 'given' as const, outcome: 'confirmed' as const, ...base, received, ...modSaid };
            if (reply) return { status: 'not_given' as const, outcome: 'not_applied' as const, ...base, ...modSaid, warning: 'The mod refused the gift, so no gold should have moved.' };
            return { status: 'unconfirmed' as const, outcome: 'unconfirmed' as const, ...base, warning: `war.app took the message, but the mod's answer could not be read. ${CHECK}` };
          },
        });
      },
    },
  );
}
