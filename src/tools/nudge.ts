// warapp_nudge_player (#641): remind a player who is holding a game up with the web client's Nudge
// (method 8), gated on the user's confirmation. Read from the client bundle, UNVERIFIED live
// (docs/WEB-PROTOCOL.md, Nudging a player).
//
// The game is read from GameFeed first, and the nudge is refused where the data says it is not owed: a
// finished game or a lobby, a seat of mine that no longer plays, the player myself, an AI seat, a seat
// no longer playing (not its turn), and a player GameFeed shows as already committed. war.app decides the
// rest (one nudge a day per player, and none early in a turn): its refusals are worded here, 227
// (`Blocklisted`) as that player having blocked me.
//
// A nudge carries one of war.app's four preset reminders, never our text; it still reaches another player,
// so an automated one (the owner did not ask for it) is refused unless WARAPP_CHAT_AUTOMATION is on, as
// warapp_send_chat's is. The reply carries no result and nothing about a nudge can be read back, so a
// nudge war.app accepted is `accepted`; no answer is `unknown`, never resent.
import { CONFIRM_INJECTION_RULE, McpToolError, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { AUTOMATED_CHAT_OFF, chatAutomationMode } from '../chat-automation.js';
import { parseGameId } from '../client.js';
import { inGameOf } from '../live.js';
import type { Game, Player } from '../normalize.js';
import { Method, NUDGE_MESSAGES, writeNudgeParams, type NudgeMessage } from '../protocol/methods.js';
import { gameIdArg, shownAccount, UNTRUSTED_PREVIEW_NOTE, untrustedText } from './common.js';
import { mintMeta } from './hints.js';
import { requireApprovedAccount, writeAccount, type LiveContext } from './live-context.js';
import { BRIDGE_NOTE } from './live.js';
import { resolvePlayer } from './resolve.js';
import { defineGatedWrite, mySeat, refuse, requireMe, requirePlaying, sendAndVerify, worded } from './write-kit.js';

const PLAYING = 'Playing';
const FINISHED = 'Finished';
const DISTRIBUTING = 'DistributingTerritories';

/** The Nudge refusals the client handles, worded here from the codes' meaning (read from the bundle, UNVERIFIED live). */
const NUDGE_ERRORS: Readonly<Record<number, string>> = {
  227: 'That player has blocked you (war.app\'s Blocklisted), so war.app refused the nudge: nothing reached them.',
  30: 'war.app would not nudge that player now (CannotNudge): they were nudged recently, the turn just advanced, or it is too early in the turn to nudge.',
  4: 'war.app says the game has ended, so there is no one to nudge.',
  7: 'You or that player are no longer in the game, so war.app refused the nudge.',
  77: 'war.app refused the reminder chosen (InvalidNudgeMessage).',
};

/** What each preset reminder says, in our words (war.app sends its own text). */
const MEANS: Readonly<Record<NudgeMessage, string>> = {
  turn: 'tells them it is their turn',
  hurry: 'a blunt hurry-up',
  polite: 'asks politely that they take their turn when they can',
  holding_up: 'says they are holding the game up',
};

const MESSAGE_KEYS = Object.keys(NUDGE_MESSAGES) as [NudgeMessage, ...NudgeMessage[]];

interface NudgeState {
  gameId: number;
  name: string;
  me: number;
  /** The player nudged: GameFeed id and in-game id. */
  player: { id: number; inGameId: number };
  message: NudgeMessage;
  automated: boolean;
}

/** The player to nudge in `game`, refused where the data says a nudge is not owed. */
function nudgeable(game: Game, me: number, input: string | number): { seat: Player; target: Player; inGameId: number } {
  if (game.state === FINISHED) refuse(`Game ${game.id} is over, so there is no one to nudge.`, 'Check warapp_get_game.');
  if (game.state !== PLAYING && game.state !== DISTRIBUTING) {
    refuse(
      `Game ${game.id} has not started (game state: ${game.state}), so it is no one's turn and there is no one to nudge.`,
      'A lobby fills on its own; check warapp_get_game.',
    );
  }
  const seat = mySeat(game, me);
  requirePlaying(game, seat);
  const target = resolvePlayer(game.players, input);
  if (target.id === me) refuse('That is you: you cannot nudge yourself (a nudge reminds another player), so nothing was sent.', 'Name the player holding the game up.');
  const who = `${untrustedText(target.name)} (${target.id})`;
  if (target.isAI || target.humanTurnedIntoAI) {
    refuse(`${who} is played by an AI in game ${game.id}, which takes its own turn: nothing was sent.`, 'Check warapp_get_game.');
  }
  if (target.state !== PLAYING) {
    refuse(
      `It is not their turn: ${who} is no longer playing game ${game.id} (state: ${target.state ?? 'unknown'}), so nothing was sent.`,
      'Check warapp_get_game.',
    );
  }
  if (target.hasCommittedOrders) {
    refuse(`${who} has already committed this turn of game ${game.id}, so there is nothing to nudge them for.`, 'Check warapp_get_game for who has not committed.');
  }
  const inGameId = inGameOf(target);
  if (inGameId === undefined) refuse(`${who} has no in-game id war.app can be told, so nothing was sent.`, 'Check warapp_get_game.');
  return { seat, target, inGameId };
}

export function registerNudgeTool(server: McpServer, ctx: LiveContext): void {
  defineGatedWrite(
    server,
    {
      title: 'Nudge a player holding up a war.app game',
      _meta: mintMeta('send', ['nudge player', 'remind player to take turn', 'hurry up opponent']),
    },
    {
      name: 'warapp_nudge_player',
      description:
        "Nudge a player who is holding up a war.app (Warzone) game (war.app's Nudge): war.app sends them a reminder " +
        'notification with one of its four preset lines (`message`: `turn`, `hurry`, `polite` (default) or ' +
        '`holding_up`); no text of ours is sent. Refuses a finished game or a lobby, a game you are not playing, yourself, ' +
        'an AI seat, a player no longer playing (it is not their turn) and a player GameFeed shows as already committed. ' +
        'war.app allows one nudge a day per player and none early in a turn, and refuses a player who has blocked you ' +
        '(said plainly). Pass `automated: true` for a nudge the owner did not ask for: refused unless ' +
        'WARAPP_CHAT_AUTOMATION is on. Always as the signed-in war.app account; nothing about a nudge can be read back, so ' +
        "a nudge war.app accepted is `nudged` (`accepted`), and no answer is `unknown` — never resend blindly. Read from " +
        `war.app's client code, UNVERIFIED live. ${BRIDGE_NOTE} ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({
        title: 'Nudge a war.app player',
        readOnly: false,
        destructive: true,
        idempotent: false,
        openWorld: true,
      }),
      inputSchema: z.object({
        game_id: gameIdArg,
        player: z.union([z.string(), z.number()]).describe('The player to nudge: a name or GameFeed id from the game.'),
        message: z
          .enum(MESSAGE_KEYS)
          .optional()
          .describe(
            "war.app's preset reminder: `turn` (it is your turn), `hurry` (a blunt hurry-up), `polite` (please take your " +
              'turn when you can; default) or `holding_up` (you are holding the game up).',
          ),
        automated: z
          .boolean()
          .optional()
          .describe('true for a nudge the owner did not tell you to send. Refused unless WARAPP_CHAT_AUTOMATION is on; default false.'),
      }),
      async plan({ game_id, player, message, automated }) {
        const auto = automated === true;
        if (auto && (ctx.chatAutomation ?? chatAutomationMode()) !== 'on') {
          throw new McpToolError(`Refused: ${AUTOMATED_CHAT_OFF}. Nothing was sent.`, {
            hint: 'Tell the owner who is holding the game up and let them nudge; or the owner turns WARAPP_CHAT_AUTOMATION on.',
          });
        }
        const gameId = parseGameId(game_id);
        const me = await requireMe(ctx);
        const game = await ctx.client.getGame(gameId, { map: false });
        const { seat, target, inGameId } = nudgeable(game, me, player);
        const chosen: NudgeMessage = message ?? 'polite';
        const index = NUDGE_MESSAGES[chosen];
        return {
          gate: {
            action: 'warapp.nudge_player',
            // By id only: the names are other players' words and go, delimited, in labelled fields.
            summary: `Nudge player ${target.id} in war.app game ${gameId} (${chosen} reminder)`,
            account: writeAccount(me),
            target: `${gameId}:${target.id}`,
            payload: { method: 'Nudge', gameId, playerId: inGameId, message: index },
            willSend: { game: gameId, player: target.id, inGameId, message: chosen },
            preview: {
              warning: `This sends player ${target.id} in game ${gameId} war.app's ${chosen} reminder: a notification only they see.`,
              account: shownAccount(seat.name, me),
              game: { id: gameId, name: game.name === undefined ? null : untrustedText(game.name), state: game.state },
              player: { id: target.id, inGameId, name: untrustedText(target.name) },
              message: { key: chosen, index, means: MEANS[chosen] },
              note: 'war.app allows one nudge a day per player and none early in a turn; it refuses a player who has blocked you.',
              ...(auto ? { automated: true, automatedNote: 'An automated nudge (WARAPP_CHAT_AUTOMATION is on): the owner did not ask for it.' } : {}),
              untrusted: UNTRUSTED_PREVIEW_NOTE,
            },
          },
          state: {
            gameId,
            name: game.name ?? `game ${gameId}`,
            me,
            player: { id: target.id, inGameId },
            message: chosen,
            automated: auto,
          } satisfies NudgeState,
        };
      },
      async execute({ gameId, name, me, player, message, automated }: NudgeState) {
        await requireApprovedAccount(ctx, writeAccount(me));
        const base = { game: { id: gameId, name }, player, message, ...(automated ? { automated: true as const } : {}) };
        return sendAndVerify({
          send: async () => {
            await ctx.rpc.call('Nudge', Method.Nudge, (w) =>
              writeNudgeParams(w, { playerId: player.inGameId, gameId, message: NUDGE_MESSAGES[message] }),
            );
          },
          refused: worded(NUDGE_ERRORS),
          unanswered: (failure) => ({
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            ...base,
            warning: `war.app did not confirm the nudge (${failure}), so it may already have gone out. Do not nudge again today.`,
          }),
          // A nudge leaves nothing in game state to read back (war.app keeps when a player was last nudged
          // in records this server does not read).
          readBack: async () => undefined,
          unreadable: (failure) => ({ status: 'unconfirmed' as const, outcome: 'unconfirmed' as const, ...base, warning: failure }),
          classify: () => ({
            status: 'nudged' as const,
            outcome: 'accepted' as const,
            ...base,
            detail: 'war.app accepted the nudge: it sends the player its reminder. Nothing about it can be read back.',
          }),
        });
      },
    },
  );
}
