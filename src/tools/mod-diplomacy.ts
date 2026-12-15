// warapp_mod_diplomacy: propose, accept or decline an alliance in a game whose mod keeps them (Diplomacy 2, mod 191),
// as the mod's own menu does: one GameCustomMessage whose payload the mod's plugin builds (src/mod-sdk.ts). Gated on the
// user's confirmation. The encoding is read from the client bundle, the messages from the mod's published source: an accept
// is VERIFIED live 2026-12-15, the others are not (docs/WEB-PROTOCOL.md "Mods").
//
// The plan reads the mod's alliances fresh and refuses what they do not allow. An answer is read back from the same
// data. A proposal is not: it sits in the other player's private data, so one the mod took is `accepted` at most, and
// this server cannot tell whether an earlier one still waits. Breaking is an order, not a message: `break_alliance` in
// warapp_submit_turn. The agreement ledger is not touched.
//
// Like a nudge, it reaches another player, so an automated one is refused unless WARAPP_CHAT_AUTOMATION is on.
import { CONFIRM_INJECTION_RULE, McpToolError, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { AUTOMATED_CHAT_OFF, chatAutomationMode } from '../chat-automation.js';
import { inGameOf } from '../live.js';
import { modTableXml } from '../mod-data.js';
import type { Game } from '../normalize.js';
import { Method, writeGameCustomMessageParams } from '../protocol/methods.js';
import { gameIdArg, shownAccount, UNTRUSTED_PREVIEW_NOTE, untrustedText } from './common.js';
import { readChat } from './chat.js';
import { gameInPlay } from './end-game-common.js';
import { mintMeta } from './hints.js';
import { requireApprovedAccount, writeAccount, type LiveContext } from './live-context.js';
import { noAllianceMod, readModAlliances } from './mod-alliances.js';
import { resolvePlayer } from './resolve.js';
import { noBrowserNote } from './session.js';
import { defineGatedWrite, refuse, sendAndVerify, worded } from './write-kit.js';

const ACTIONS = ['propose', 'accept', 'decline'] as const;
type Action = (typeof ACTIONS)[number];

/** The refusals worded here from the codes' names (read from the bundle, UNVERIFIED live). */
const MESSAGE_ERRORS: Readonly<Record<number, string>> = {
  591: 'The mod itself failed on this message (ModFailed), so nothing should have changed.',
  594: 'This game is archived, so its mods take no messages.',
};

/** The most private messages the preview shows. */
const MAX_CHAT = 5;

/**
 * What this player and I wrote to each other privately in the game, newest {@link MAX_CHAT}, oldest first: a condition one
 * of us set ("only if you give me …") is not part of the mod's alliance, so it has to be seen before the answer.
 */
async function privateChatWith(ctx: LiveContext, game: Game, me: { token: number; inGameId: number }, them: number) {
  const read = await readChat(ctx, game, me);
  // GameFeed names no channel: its messages cannot say what was private.
  if (read?.source !== 'web') {
    return { privateChat: null, privateChatNote: 'Your private chat with this player could not be read: check warapp_get_chat (channel private) for a condition either of you set before you confirm.' };
  }
  const ours = read.lines.filter((l) => l.channel === 'private' && ((l.sender === them && l.to === me.inGameId) || (l.sender === me.inGameId && l.to === them)));
  return {
    privateChat: {
      messages: ours.slice(-MAX_CHAT).map((l) => ({
        from: l.sender === them ? ('them' as const) : ('me' as const),
        text: untrustedText(l.text),
        ...(l.time !== undefined ? { time: l.time } : {}),
        turn: l.turn,
      })),
      ...(ours.length > MAX_CHAT ? { omitted: ours.length - MAX_CHAT } : {}),
    },
    privateChatNote:
      (read.olderUnread?.includes('private') ? 'Older private messages could not be read. ' : '') +
      'Private messages between you two in this game (a group chat is not included). A condition either of you set there is not part of the ' +
      'alliance: if one is open, tell the owner before they approve.',
  };
}

const CHECK = 'Check warapp_get_mod_alliances before sending anything again.';

interface ModDiplomacyState {
  gameId: number;
  me: number;
  player: number;
  inGameId: number;
  action: Action;
  modId: number;
  /** The proposal answered (the mod's id for it). */
  proposal?: number;
  /** The message's table, as XML. */
  payload: string;
}

export function registerModDiplomacyTool(server: McpServer, ctx: LiveContext, opts: { env?: Record<string, string | undefined> } = {}): void {
  defineGatedWrite(
    server,
    {
      title: 'Propose or answer a mod alliance in a war.app game',
      _meta: mintMeta('change', ['propose alliance', 'accept alliance', 'decline alliance', 'ally with a player', 'diplomacy mod']),
    },
    {
      name: 'warapp_mod_diplomacy',
      description:
        'Propose, accept or decline an alliance with a player in a war.app (Warzone) game that runs the Diplomacy 2 mod (mod 191), ' +
        "as the signed-in account — the mod's own menu. Allied, the game skips every attack between you, both ways, until one of " +
        'you breaks it. `propose` sends that player a proposal (it cannot be withdrawn, and cannot be read back: `accepted`); ' +
        '`accept` and `decline` answer their newest proposal to you, read back from the mod\'s data (`allied`, `declined`). ' +
        'Refused in a game without such a mod, for a player already allied with you, an AI, or one out of the game. To break ' +
        'an alliance, give warapp_submit_turn a `break_alliance` order. warapp_get_mod_alliances lists alliances and proposals ' +
        'to you. The preview shows your latest private messages with them (`privateChat`): a condition either of you set there ' +
        "is not part of the alliance. It records no agreement: warapp_record_agreement keeps a deal's terms. `accept` is verified " +
        `live (2026-12-15); \`propose\` and \`decline\` are read from the client bundle and the mod's published source, UNVERIFIED live.${noBrowserNote(ctx.hosted)} ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({
        title: 'Propose or answer a mod alliance in a war.app game',
        readOnly: false,
        destructive: true,
        idempotent: false,
        openWorld: true,
      }),
      inputSchema: z.object({
        game_id: gameIdArg,
        action: z.enum(ACTIONS).describe('`propose` an alliance, or `accept` / `decline` the player\'s newest proposal to you.'),
        player: z.union([z.number(), z.string()]).describe('The other player, by name or GameFeed id.'),
        automated: z
          .boolean()
          .optional()
          .describe('True when you send this on your own, without the user asking for it: refused unless WARAPP_CHAT_AUTOMATION is on.'),
      }),
      async plan({ game_id, action, player, automated }) {
        if (automated && chatAutomationMode(opts.env) !== 'on') throw new McpToolError(AUTOMATED_CHAT_OFF);
        const { gameId, me, game, seat, meInGame } = await gameInPlay(ctx, game_id, 'an alliance');
        const read = await readModAlliances(ctx, game, seat);
        if (read.status === 'no-mod') throw noAllianceMod(gameId, ', so nothing was sent');
        const { mod } = read;
        if (read.status === 'unreadable') {
          refuse(`The ${mod.name} alliances of game ${gameId} could not be read (${read.reason}), so nothing was sent.`, 'Retry in a moment.');
        }
        const target = resolvePlayer(game.players, player);
        const who = `player ${target.id}`;
        if (target.id === me) refuse('You cannot ally with yourself; nothing was sent.', 'Name another player.');
        const inGameId = inGameOf(target);
        if (inGameId === undefined) refuse(`${who}'s in-game id could not be read, so nothing was sent.`, 'Check warapp_get_game.');
        // The newest of their proposals: the mod keeps every one until it is answered.
        const proposal = read.state.proposalsToMe.filter((p) => p.from === inGameId).sort((a, b) => b.id - a.id)[0]?.id;
        if (action !== 'decline') {
          if ((target.state ?? 'Playing') !== 'Playing') {
            refuse(`${who} is no longer playing in game ${gameId} (state: ${target.state}); nothing was sent.`, 'Check warapp_get_game.');
          }
          if (read.allies.includes(target.id)) {
            refuse(`You are already allied with ${who} in game ${gameId}; nothing was sent.`, 'warapp_get_mod_alliances lists your allies.');
          }
        }
        if (action === 'propose') {
          if (target.isAI || target.humanTurnedIntoAI) refuse(`${who} is played by an AI, which cannot answer a proposal; nothing was sent.`, 'Propose to a human player.');
          if (proposal !== undefined) refuse(`${who} has already proposed an alliance to you; nothing was sent.`, 'Use action accept to ally with them.');
        } else if (proposal === undefined) {
          refuse(`There is no alliance proposal from ${who} to you in game ${gameId}; nothing was sent.`, 'warapp_get_mod_alliances lists the proposals to you (`pending`).');
        }
        const rules = mod.alliances;
        const table = action === 'propose' ? rules.propose(inGameId) : action === 'accept' ? rules.accept(proposal!) : rules.decline(proposal!);
        const payload = modTableXml(table);
        const chat = await privateChatWith(ctx, game, { token: me, inGameId: meInGame }, inGameId);
        const effect = {
          propose:
            `${who} is asked in game ${gameId} to ally with you. A proposal cannot be withdrawn, and whether an earlier one of yours ` +
            'still waits cannot be told. If they accept, the game skips every attack between you from then on.',
          accept:
            `You and ${who} become allies at once: the game skips every attack between you, any in your orders this turn included, ` +
            'until one of you breaks the alliance (which applies at the end of that turn).',
          decline: `${who}'s proposal is dropped. The mod does not tell them.`,
        }[action];
        return {
          gate: {
            action: 'warapp.mod_diplomacy',
            summary: `${action === 'propose' ? 'Propose an alliance to' : action === 'accept' ? 'Accept the alliance proposed by' : 'Decline the alliance proposed by'} ${who} in war.app game ${gameId} (${mod.name})`,
            account: writeAccount(me),
            target: gameId,
            payload: { method: 'GameCustomMessage', gameId, modId: mod.id, payload },
            willSend: { game: gameId, mod: mod.id, action, player: target.id, ...(action === 'propose' ? {} : { proposal }) },
            preview: {
              effect,
              account: shownAccount(seat.name, me),
              game: { id: gameId, name: game.name === undefined ? null : untrustedText(game.name), state: game.state },
              player: { player: target.id, inGameId, name: untrustedText(target.name) },
              me: { inGameId: meInGame },
              ...chat,
              ...(action === 'accept'
                ? {}
                : { unverified: 'The message is read from the client bundle and the mod\'s published source, and has not been sent in a live game yet.' }),
              untrusted: UNTRUSTED_PREVIEW_NOTE,
            },
          },
          state: { gameId, me, player: target.id, inGameId, action, modId: mod.id, ...(action === 'propose' ? {} : { proposal: proposal! }), payload } satisfies ModDiplomacyState,
        };
      },
      async execute(st: ModDiplomacyState) {
        await requireApprovedAccount(ctx, writeAccount(st.me));
        const base = { game: { id: st.gameId }, action: st.action, player: st.player, ...(st.proposal !== undefined ? { proposal: st.proposal } : {}) };
        return sendAndVerify({
          send: async () => {
            // The reply is the table the mod returned, if any: no mod here returns one, so it is not read.
            await ctx.rpc.call('GameCustomMessage', Method.GameCustomMessage, (w) =>
              writeGameCustomMessageParams(w, { gameId: st.gameId, modId: st.modId, payload: st.payload }),
            );
          },
          refused: worded(MESSAGE_ERRORS),
          unanswered: (failure) => ({
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            ...base,
            warning: `war.app did not confirm the message (${failure}), so it may have gone through. ${CHECK}`,
          }),
          readBack: async () => {
            if (st.action === 'propose') return undefined;
            const game = await ctx.client.getGame(st.gameId, { map: false, settings: true });
            const seat = game.players.find((p) => p.id === st.me);
            const read = seat && (await readModAlliances(ctx, game, seat));
            if (read?.status !== 'read') throw new Error(read?.status === 'unreadable' ? read.reason : 'the game no longer shows the mod or your seat');
            return read;
          },
          unreadable: (failure) => ({
            status: 'unconfirmed' as const,
            outcome: 'unconfirmed' as const,
            ...base,
            warning: `war.app took the message, but the mod's data could not be read back (${failure}). ${CHECK}`,
          }),
          classify: (after) => {
            if (!after) {
              return {
                status: 'proposed' as const,
                outcome: 'accepted' as const,
                ...base,
                next: 'war.app took the proposal. It cannot be read back; once they accept, warapp_get_mod_alliances shows the alliance.',
              };
            }
            if (st.action === 'accept' && after.allies.includes(st.player)) {
              return {
                status: 'allied' as const,
                outcome: 'confirmed' as const,
                ...base,
                next: 'Plans now treat this player as an ally. warapp_record_agreement keeps any terms you agreed (notice, until).',
              };
            }
            if (st.action === 'decline' && !after.state.proposalsToMe.some((p) => p.id === st.proposal)) {
              return { status: 'declined' as const, outcome: 'confirmed' as const, ...base };
            }
            return {
              status: 'unconfirmed' as const,
              outcome: 'unconfirmed' as const,
              ...base,
              warning: `war.app took the message, but the mod's data does not show its effect yet. ${CHECK}`,
            };
          },
        });
      },
    },
  );
}
