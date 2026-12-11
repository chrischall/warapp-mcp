// warapp_react_to_message: add or remove the signed-in account's reaction on one game chat message (#634) with the web
// client's SetReaction (287) — the message's React menu: thumbs up, thumbs down, heart, laugh, angry. Other players
// see a reaction, so it is confirm-gated like a chat send, and an automated one (the owner did not ask for it) is
// behind WARAPP_CHAT_AUTOMATION as warapp_send_chat's is. The message is found in the web chat read (GameFeed's
// messages carry no id); the effect is read from the reply, the message's reactions after it. The encoding and the
// reply are read from the client bundle: UNVERIFIED live.
import { CONFIRM_INJECTION_RULE, McpToolError, toolAnnotations, type EnvSource } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { AUTOMATED_CHAT_OFF, chatAutomationMode } from '../chat-automation.js';
import { readSetReactionReply, REACTION_TYPES, type ChatReaction, type ReactionType } from '../chat.js';
import { parseGameId } from '../client.js';
import type { ReplyEnvelope } from '../protocol/codec.js';
import { Method, REACTION_REFUSED, REACTION_TIMED_OUT, writeSetReactionParams } from '../protocol/methods.js';
import { WarappServerError } from '../protocol/rpc.js';
import { chatMe, readChat } from './chat.js';
import { gameIdArg, shownAccount, UNTRUSTED_PREVIEW_NOTE, untrustedBody, untrustedText } from './common.js';
import { mintMeta } from './hints.js';
import { requireApprovedAccount, writeAccount, type LiveContext } from './live-context.js';
import { accountUnknown, defineGatedWrite, mySeat, refuse, requireMe, sendAndVerify } from './write-kit.js';

/** What every result and preview says about the method. */
const UNVERIFIED = 'SetReaction is read from the client bundle and UNVERIFIED live: its parameters and its reply.';

interface ReactState {
  gameId: number;
  messageId: string;
  reaction: ReactionType;
  add: boolean;
  /** My in-game id: the reply's reactions are matched to it. */
  meInGame: number;
  /** The account the plan read and the gate bound (its GameFeed id). */
  account: string;
  automated?: true;
}

/** The reply's reactions, name-free: how many of each kind, and mine. */
function tally(reactions: readonly ChatReaction[], meInGame: number) {
  const counts: Partial<Record<ChatReaction['type'], number>> = {};
  for (const r of reactions) counts[r.type] = (counts[r.type] ?? 0) + 1;
  const mine = [...new Set(reactions.filter((r) => r.by === meInGame).map((r) => r.type))].sort();
  return { reactions: counts, mine };
}

const hasMine = (reactions: readonly ChatReaction[] | undefined, meInGame: number, type: ReactionType) =>
  (reactions ?? []).some((r) => r.by === meInGame && r.type === type);

export function registerReactTool(server: McpServer, ctx: LiveContext, opts: { env?: EnvSource } = {}): void {
  defineGatedWrite(
    server,
    {
      title: 'React to a war.app chat message',
      _meta: mintMeta('send', ['react to a message', 'like a chat message', 'thumbs up', 'remove my reaction']),
    },
    {
      name: 'warapp_react_to_message',
      description:
        'React to one message in a war.app (Warzone) game chat — thumbs-up, thumbs-down, heart, laugh or angry, as the ' +
        "message's React menu does — or take your reaction back (`remove: true`); war.app's SetReaction. Other players " +
        'see it. `message_id` is a message `id` from warapp_get_chat (a web read: GameFeed messages carry none). Refuses ' +
        'a reaction you already have, removing one you do not, and a message not in the chat read. `outcome` is ' +
        "`confirmed` when war.app's reply shows your reaction as asked, `unconfirmed` when it does not, `accepted` when " +
        'the reply cannot be read, `unknown` when war.app did not answer (never resent). Pass `automated: true` for a ' +
        'reaction the owner did not ask for: refused unless WARAPP_CHAT_AUTOMATION is on. UNVERIFIED live (read from ' +
        `the client bundle). ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({
        title: 'React to a war.app chat message',
        readOnly: false,
        destructive: false,
        idempotent: true,
        openWorld: true,
      }),
      inputSchema: z.object({
        game_id: gameIdArg,
        message_id: z
          .union([z.string(), z.number()])
          .transform((v) => String(v).trim())
          .pipe(z.string().regex(/^\d{1,20}$/, 'a message id is decimal digits'))
          .describe("The message's `id`, as warapp_get_chat shows it."),
        reaction: z.enum(REACTION_TYPES).describe('The reaction: thumbs-up, thumbs-down, heart, laugh or angry.'),
        remove: z.boolean().optional().describe('true: take your reaction of this kind back. Default false (add it).'),
        automated: z
          .boolean()
          .optional()
          .describe('true when the owner did not ask for this reaction. Refused unless WARAPP_CHAT_AUTOMATION is on; default false.'),
      }),
      async plan({ game_id, message_id, reaction, remove, automated }) {
        // As warapp_send_chat: an automated reaction is refused with the gate off, before any request.
        const auto = automated === true;
        if (auto && (ctx.chatAutomation ?? chatAutomationMode(opts.env ?? process.env)) !== 'on') {
          throw new McpToolError(`Refused: ${AUTOMATED_CHAT_OFF}. Nothing was sent.`, {
            hint: 'Tell the owner which message and reaction you suggest, and let them react.',
          });
        }
        const add = remove !== true;
        const game = await ctx.client.getGame(parseGameId(game_id), { chat: true, map: false });
        const token = await requireMe(ctx);
        const me = await chatMe(ctx);
        if (!me || me.token !== token) throw accountUnknown(ctx);
        const seat = mySeat(game, token);
        const read = await readChat(ctx, game, me);
        if (read?.source !== 'web' || read.feedFill?.web === 0) {
          refuse(
            `Game ${game.id}'s chat could not be read from the web client, so message ${message_id} cannot be found and nothing was sent.`,
            'Read it with warapp_get_chat: a message can be reacted to once its `source` is `web`.',
          );
        }
        const line = read.lines.find((l) => l.id === message_id);
        if (!line) {
          refuse(
            `Message ${message_id} was not found in game ${game.id}'s chat, so nothing was sent.`,
            'Take the `id` of a message from warapp_get_chat.',
          );
        }
        const has = hasMine(line.reactions, me.inGameId, reaction);
        if (add && has) refuse(`You already reacted ${reaction} to message ${message_id}, so nothing was sent.`, 'Pass `remove: true` to take it back.');
        // A removal is refused only when the read shows reactions on the message and none of this kind of mine: a
        // message read with no reactions at all may still carry mine (live 2026-12-11: a group message's reaction, set
        // and seen in the app, did not show in the read). war.app's reply says what it did.
        const noneRead = !line.reactions?.length && !line.reactionsUnread;
        if (!add && !has && !line.reactionsUnread && !noneRead) {
          refuse(`Message ${message_id} has no ${reaction} reaction of yours, so there is nothing to remove and nothing was sent.`, 'Check its `reactions` with warapp_get_chat.');
        }
        const account = writeAccount(token)!;
        const summary = add
          ? `React ${reaction} to message ${message_id} in game ${game.id}`
          : `Remove your ${reaction} reaction from message ${message_id} in game ${game.id}`;
        return {
          gate: {
            action: 'warapp.react_to_message',
            summary,
            account,
            target: game.id,
            payload: { method: 'SetReaction', gameId: game.id, messageId: message_id, reaction, add },
            willSend: { game: game.id, message: message_id, reaction, add },
            preview: {
              account: shownAccount(seat.name, seat.id),
              sends: `${summary}.`,
              note: 'Other players in the game see your reaction.',
              message: {
                id: message_id,
                channel: line.channel,
                senderInGameId: line.sender,
                text: untrustedBody(line.text),
              },
              game: { id: game.id, name: game.name === undefined ? null : untrustedText(game.name), state: game.state },
              ...(line.reactionsUnread ? { reactionsUnread: 'The message\'s current reactions could not be read.' } : {}),
              ...(!add && noneRead
                ? { reactionsNotRead: "no reactions were read on this message, so whether yours is set is not known; war.app's reply will say." }
                : {}),
              ...(auto ? { automated: true, automatedNote: 'An automated reaction (WARAPP_CHAT_AUTOMATION is on): the owner did not ask for it.' } : {}),
              unverified: UNVERIFIED,
              untrusted: UNTRUSTED_PREVIEW_NOTE,
            },
          },
          state: {
            gameId: game.id,
            messageId: message_id,
            reaction,
            add,
            meInGame: me.inGameId,
            account,
            ...(auto ? { automated: true as const } : {}),
          } satisfies ReactState,
        };
      },
      async execute({ gameId, messageId, reaction, add, meInGame, account, automated }: ReactState) {
        await requireApprovedAccount(ctx, account);
        const base = { gameId, messageId, reaction, ...(automated ? { automated: true as const } : {}) };
        const done = add ? ('reacted' as const) : ('removed' as const);
        let reply: ReplyEnvelope | undefined;
        return sendAndVerify({
          send: async () => {
            reply = await ctx.rpc.call('SetReaction', Method.SetReaction, (w) =>
              writeSetReactionParams(w, { messageId, type: REACTION_TYPES.indexOf(reaction), add }),
            );
          },
          refused: (e) => {
            if (e.code === REACTION_TIMED_OUT) return new WarappServerError(e.code, `You can't react while you're timed out (war.app error ${e.code})`);
            if (REACTION_REFUSED.includes(e.code)) return new WarappServerError(e.code, `You can't react to this message (war.app error ${e.code})`);
            return undefined;
          },
          unanswered: (failure) => ({
            ...base,
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            warning: `war.app did not answer (${failure}), so the reaction may or may not be set; it was not resent. Check warapp_get_chat.`,
            unverified: UNVERIFIED,
          }),
          readBack: async () => {
            const reactions = reply ? readSetReactionReply(await ctx.bundle(), reply.body) : undefined;
            if (!reactions) throw new Error('the reply could not be read');
            return reactions;
          },
          unreadable: () => ({ ...base, status: done, outcome: 'accepted' as const, unverified: UNVERIFIED }),
          classify: (reactions) =>
            hasMine(reactions, meInGame, reaction) === add
              ? { ...base, status: done, outcome: 'confirmed' as const, ...tally(reactions, meInGame), unverified: UNVERIFIED }
              : {
                  ...base,
                  status: 'unconfirmed' as const,
                  outcome: 'unconfirmed' as const,
                  ...tally(reactions, meInGame),
                  warning: "war.app accepted the request, but its reply does not show your reaction as asked. Check warapp_get_chat before trying again.",
                  unverified: UNVERIFIED,
                },
        });
      },
    },
  );
}
