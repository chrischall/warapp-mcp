// warapp_vote_to_end (#631): vote to end a war.app game, or take the vote back, with the web client's
// VoteToEndGame (71), gated on the user's confirmation. The encoder is read from the client bundle and
// golden-pinned, UNVERIFIED live (docs/WEB-PROTOCOL.md "Votes to end the game").
//
// The votes live only in the game details: GameWL's last field, a dict of in-game id → the time each voted.
// When every player still playing has voted the game ends by vote (each seat's state EndedByVote), with no
// winner. The plan refuses a vote already cast, a vote to take back that was never cast, unreadable details,
// a finished game and a game I am not playing. The outcome is read back from the details and GameFeed.
import { CONFIRM_INJECTION_RULE, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { Method, writeVoteToEndGameParams } from '../protocol/methods.js';
import { endVotesOf, type EndVotes } from '../surrender-pending.js';
import type { Game } from '../normalize.js';
import { gameIdArg, shownAccount, UNTRUSTED_PREVIEW_NOTE, untrustedText } from './common.js';
import { gameInPlay, requireDetailsSeats, seatsView } from './end-game-common.js';
import { mintMeta } from './hints.js';
import { requireApprovedAccount, writeAccount, type LiveContext } from './live-context.js';
import { noBrowserNote } from './session.js';
import { readDetailsSeats } from './surrender-pending.js';
import { defineGatedWrite, refuse, sendAndVerify, worded } from './write-kit.js';

/** The VoteToEndGame refusals, worded from the client's own messages (read from the bundle, UNVERIFIED live). */
const VOTE_ERRORS: Readonly<Record<number, string>> = {
  4: 'Could not vote because the game is already over.',
  7: 'Could not vote because you are no longer in the game.',
  230: 'Could not vote because you are no longer in the game.',
  88: 'The game has been deleted.',
};

interface VoteState {
  gameId: number;
  me: number;
  meInGame: number;
  vote: boolean;
}

/** The votes as a preview or result shows them: each seat by both ids, the names untrusted. */
export function endVotesView(game: Game, v: EndVotes) {
  return { voted: seatsView(game, v.voted), notYet: seatsView(game, v.notYet), myVote: v.myVote };
}

export function registerVoteToEndTool(server: McpServer, ctx: LiveContext): void {
  defineGatedWrite(
    server,
    {
      title: 'Vote to end a war.app game',
      _meta: mintMeta('change', ['vote to end game', 'end game by vote warzone', 'draw game']),
    },
    {
      name: 'warapp_vote_to_end',
      description:
        "Vote to end a war.app (Warzone) game as the signed-in account (the client's Vote to End), or take your vote back " +
        '(`withdraw: true`). Once every player still playing has voted, the game ends by vote at once with no winner ' +
        '(every seat EndedByVote) and cannot be resumed. The plan reads the current votes from the game details and refuses ' +
        'a vote you already cast, a vote to take back you never cast, unreadable details, finished games and games you are ' +
        'not playing; war.app refuses it in tournament games. The preview lists who voted and who has not (by GameFeed and ' +
        'in-game id) and whether yours is the last vote. The outcome is read back from the details and GameFeed (`voted`, ' +
        '`withdrawn`, `ended`; `unconfirmed`, `unknown`). The encoding is read from the client bundle, UNVERIFIED live.' +
        `${noBrowserNote(ctx.hosted)} ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({
        title: 'Vote to end a war.app game',
        readOnly: false,
        destructive: true,
        idempotent: false,
        openWorld: true,
      }),
      inputSchema: z.object({
        game_id: gameIdArg,
        withdraw: z.boolean().optional().describe('Take back your vote to end the game instead of casting it (default false).'),
      }),
      async plan({ game_id, withdraw }) {
        const vote = !(withdraw ?? false);
        const { gameId, me, game, seat, meInGame } = await gameInPlay(ctx, game_id, 'a vote to end the game');
        const seats = await requireDetailsSeats(ctx, gameId, 'the votes to end the game');
        const votes = endVotesOf(seats, meInGame);
        if (!votes || votes.myVote === null) refuse(`The votes to end game ${gameId} could not be read from the game details, so nothing was sent.`, 'Retry shortly.');
        if (vote && votes.myVote) refuse(`You have already voted to end game ${gameId}; nothing was sent.`, 'Pass `withdraw: true` to take the vote back.');
        if (!vote && !votes.myVote) refuse(`You have not voted to end game ${gameId}, so there is no vote to take back; nothing was sent.`, 'Check warapp_my_games (`endVotes`).');
        const last = vote && votes.notYet.every((id) => id === meInGame);
        const warning = !vote
          ? `This takes back your vote to end game ${gameId}: the game goes on.`
          : last
            ? `This ENDS game ${gameId}: yours is the last vote, so the game ends by vote at once with no winner, and cannot be resumed.`
            : `This votes to end game ${gameId}. ${votes.notYet.filter((id) => id !== meInGame).length} player(s) still playing have not voted; once ` +
              'every one has, the game ends by vote at once with no winner, and cannot be resumed.';
        return {
          gate: {
            action: vote ? 'warapp.vote_to_end' : 'warapp.withdraw_vote_to_end',
            summary: vote ? `Vote to end war.app game ${gameId}` : `Take back your vote to end war.app game ${gameId}`,
            account: writeAccount(me),
            target: gameId,
            payload: { method: 'VoteToEndGame', gameId, vote },
            willSend: { game: gameId, vote },
            preview: {
              warning,
              account: shownAccount(seat.name, me),
              game: { id: gameId, name: game.name === undefined ? null : untrustedText(game.name), state: game.state },
              votes: endVotesView(game, votes),
              endsGameNow: last,
              unverified: 'VoteToEndGame is read from the client bundle and not yet verified live; the outcome is read back from game state.',
              untrusted: UNTRUSTED_PREVIEW_NOTE,
            },
          },
          state: { gameId, me, meInGame, vote } satisfies VoteState,
        };
      },
      async execute({ gameId, me, meInGame, vote }: VoteState) {
        await requireApprovedAccount(ctx, writeAccount(me));
        const game = { id: gameId };
        return sendAndVerify({
          send: async () => {
            await ctx.rpc.call('VoteToEndGame', Method.VoteToEndGame, (w) => writeVoteToEndGameParams(w, { gameId, vote }));
          },
          refused: worded(VOTE_ERRORS),
          unanswered: (failure) => ({
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            game,
            vote,
            warning: `war.app did not confirm the ${vote ? 'vote' : 'take-back'} (${failure}), so it may already have gone through. Check warapp_my_games before doing anything else.`,
          }),
          readBack: async () => ({ after: await ctx.client.getGame(gameId, { map: false }), seats: await readDetailsSeats(ctx, gameId) }),
          unreadable: (failure) => ({
            status: 'unconfirmed' as const,
            outcome: 'unconfirmed' as const,
            game,
            vote,
            warning: `war.app took the request, but GameFeed could not be read back (${failure}). Check warapp_my_games.`,
          }),
          classify: ({ after, seats }) => {
            const mine = after.players.find((p) => p.id === me);
            const state = { yourState: mine?.state ?? null, gameState: after.state };
            // #645: an ended game is evidence for a vote only; taking a vote back never ends it.
            if (vote && (mine?.state === 'EndedByVote' || after.state === 'Finished')) {
              return { status: 'ended' as const, outcome: 'confirmed' as const, game, vote, ...state };
            }
            const votes = seats ? endVotesOf(seats, meInGame) : undefined;
            if (votes && votes.myVote === vote) {
              return { status: vote ? ('voted' as const) : ('withdrawn' as const), outcome: 'confirmed' as const, game, vote, ...state, votes: endVotesView(after, votes) };
            }
            return {
              status: 'unconfirmed' as const,
              outcome: 'unconfirmed' as const,
              game,
              vote,
              ...state,
              warning:
                (votes ? 'war.app took the request, but the game details do not show your vote changed yet. ' : 'war.app took the request, but the votes could not be read back. ') +
                'Check warapp_my_games shortly; do not send it again blindly.',
            };
          },
        });
      },
    },
  );
}
