// warapp_team_surrender (#630): propose that my whole team surrenders, accept or decline a teammate's
// proposal, or withdraw my own, with the web client's TeamSurrender (71), gated on the user's
// confirmation. The encoder is read from the client bundle and golden-pinned, UNVERIFIED live
// (docs/WEB-PROTOCOL.md "Team surrender").
//
// The proposal lives only in the game details: each GamePlayer's team-surrender vote (field 31; 0 none,
// 1 proposed, 2 yes, 3 no) beside its team (30). The plan reads them and refuses what the client would not
// offer: no team of two or more still playing, a proposal already open (propose), none open or already
// voted (accept, decline), or one not mine (withdraw). If every teammate accepts, everyone on the team
// surrenders. The outcome is read back from the details and GameFeed, never from the reply (no result).
import { CONFIRM_INJECTION_RULE, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { Method, TeamSurrenderAction, writeTeamSurrenderParams, type TeamSurrenderActionName } from '../protocol/methods.js';
import { teamSurrenderOf, type TeamSurrenderState } from '../surrender-pending.js';
import { gameIdArg, shownAccount, UNTRUSTED_PREVIEW_NOTE, untrustedText } from './common.js';
import { gameInPlay, requireDetailsSeats, seatLabel, seatsView } from './end-game-common.js';
import { mintMeta } from './hints.js';
import { requireApprovedAccount, writeAccount, type LiveContext } from './live-context.js';
import { noBrowserNote } from './session.js';
import { readDetailsSeats } from './surrender-pending.js';
import { aiTakesSeatOkArg, recheckAISeat, refuseAISeat, returnsText, seatAfterSurrender, seatMayChange, UNKNOWN_SEAT_TEXT, type SeatAfter } from './surrender-seat.js';
import { defineGatedWrite, refuse, sendAndVerify, worded } from './write-kit.js';

/** The TeamSurrender refusals, worded from the client's own messages (read from the bundle, UNVERIFIED live). */
const TEAM_SURRENDER_ERRORS: Readonly<Record<number, string>> = {
  4: 'war.app says the game has ended, so a team surrender is not available.',
  7: 'war.app says you are no longer in the game, so a team surrender is not available.',
  230: 'war.app says your seat no longer takes part in the game, so a team surrender is not available.',
  758: 'war.app says a team surrender is not available right now (TeamSurrenderNotAvailable).',
  759: 'Someone on your team has already proposed that your team surrenders (TeamSurrenderAlreadyProposed).',
  760: 'That team surrender is not open any more: the player who proposed it may have withdrawn it (NoTeamSurrenderProposal).',
  761: 'Only the player who proposed the team surrender can withdraw it (OnlyProposerCanRevokeTeamSurrender).',
};

const ACTIONS = Object.keys(TeamSurrenderAction) as [TeamSurrenderActionName, ...TeamSurrenderActionName[]];

interface TeamSurrenderPlanState {
  gameId: number;
  me: number;
  meInGame: number;
  action: TeamSurrenderActionName;
  /** #1113: whether an AI takes the seats is checked again before sending ({@link seatMayChange}, no override given). */
  recheckSeat: boolean;
}

/** The actions that can end in my team surrendering (a decline or a withdrawal keeps every seat). */
const surrenders = (action: TeamSurrenderActionName): boolean => action === 'propose' || action === 'accept';

/** #1113: the seats a team surrender hands over, for the refusal's sentence. */
const TEAM_SEATS = "your seat and every teammate's seat";

type Open = Extract<TeamSurrenderState, { available: true }>;

/** Refuse an action the current vote does not allow (the client's own offers). */
function checkAction(gameId: number, ts: Open, action: TeamSurrenderActionName, meInGame: number, label: (id: number) => string): void {
  const hint = 'warapp_my_games shows the team-surrender vote of each game (`teamSurrender`).';
  if (action === 'propose') {
    if (ts.open) {
      refuse(
        ts.proposer === meInGame
          ? `You have already proposed a team surrender in game ${gameId}; nothing was sent.`
          : `${label(ts.proposer!)} has already proposed a team surrender in game ${gameId}: accept or decline it instead; nothing was sent.`,
        hint,
      );
    }
    return;
  }
  if (!ts.open) refuse(`No team surrender is open in game ${gameId}, so there is nothing to ${action}; nothing was sent.`, hint);
  if (action === 'withdraw') {
    if (ts.proposer !== meInGame) {
      refuse(`Only the player who proposed the team surrender (${label(ts.proposer!)}) can withdraw it; nothing was sent.`, 'Decline it instead.');
    }
    return;
  }
  if (ts.proposer === meInGame) refuse(`You proposed the team surrender in game ${gameId}; withdraw it instead of voting on it. Nothing was sent.`, hint);
  if (ts.myVote !== 'none') refuse(`You have already voted ${ts.myVote} on the team surrender in game ${gameId}; nothing was sent.`, hint);
}

/** What the action does here, for the preview (ids only). */
function consequence(gameId: number, ts: Open, action: TeamSurrenderActionName, meInGame: number, after: SeatAfter): string {
  // #1113: what losing means here: where AIs take the seats the game goes on without us.
  const lost =
    after.surrenderBecomes === 'AI'
      ? `an AI takes each of your team's seats and keeps playing its armies and income. ${returnsText(after.returnsFromAI)}`
      : `your team loses the game and none of you can rejoin.${after.surrenderBecomes === 'unknown' ? ` ${UNKNOWN_SEAT_TEXT}` : ''}`;
  const others = ts.team.filter((id) => id !== meInGame);
  switch (action) {
    case 'propose':
      return (
        `This proposes that your whole team surrenders in game ${gameId}: your ${others.length} teammate(s) still playing are asked, and ` +
        `if every one of them accepts, everyone on your team surrenders — ${lost}`
      );
    case 'accept': {
      const left = ts.waiting.filter((id) => id !== meInGame);
      return left.length
        ? `This votes YES to your team surrendering in game ${gameId}. ${left.length} teammate(s) have still to vote; once every one accepts, ` +
            `everyone on your team surrenders — ${lost}`
        : `This votes YES to your team surrendering in game ${gameId}, and yours is the last vote: your whole team surrenders now — ${lost}`;
    }
    case 'decline':
      return `This votes NO on the team surrender in game ${gameId}: the proposal ends and your team stays in the game.`;
    case 'withdraw':
      return `This withdraws your proposal that your team surrenders in game ${gameId}: your team stays in the game.`;
  }
}

/** The vote as a preview or result shows it: each seat by both ids, the names untrusted. */
function voteView(game: Parameters<typeof seatsView>[0], ts: Open) {
  return {
    team: seatsView(game, ts.team),
    open: ts.open,
    proposer: ts.proposer === null ? null : seatsView(game, [ts.proposer])[0]!,
    yes: seatsView(game, ts.yes),
    no: seatsView(game, ts.no),
    waiting: seatsView(game, ts.waiting),
    myVote: ts.myVote,
  };
}

export function registerTeamSurrenderTool(server: McpServer, ctx: LiveContext): void {
  defineGatedWrite(
    server,
    {
      title: 'Propose or vote on a team surrender in a war.app game',
      _meta: mintMeta('change', ['team surrender', 'surrender as a team', 'propose team surrender warzone']),
    },
    {
      name: 'warapp_team_surrender',
      description:
        'Propose that your whole team surrenders in a war.app (Warzone) team game, accept (vote yes) or decline (vote no) a ' +
        "teammate's proposal, or withdraw your own, as the signed-in account (the client's TeamSurrender). If every teammate " +
        'still playing accepts, everyone on the team surrenders: the team loses and none of you can rejoin; one no ends the ' +
        'proposal. To surrender only your own seat use warapp_surrender. The plan reads the vote from the game details and ' +
        'refuses what the client would not offer: no team of two or more still playing, a proposal already open (propose), ' +
        'none open or a vote already cast (accept, decline), or one you did not make (withdraw); finished games and games you ' +
        'are not playing are refused too, and so are propose and accept where an AI takes a surrendered seat, unless ' +
        '`ai_takes_seat_ok: true`. The preview shows the vote (proposer, yes, no, still to vote; by GameFeed and in-game ' +
        'id), what the action does, and `surrenderBecomes` (AI, neutral or unknown) with `returnsFromAI`. The outcome is read back from the details and GameFeed (`proposed`, `accepted`, ' +
        '`declined`, `withdrawn`, `surrendered`; `unconfirmed`, `unknown`). The encoding is read from the client bundle, ' +
        `UNVERIFIED live.${noBrowserNote(ctx.hosted)} ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({
        title: 'Propose or vote on a team surrender in a war.app game',
        readOnly: false,
        destructive: true,
        idempotent: false,
        openWorld: true,
      }),
      inputSchema: z.object({
        game_id: gameIdArg,
        action: z
          .enum(ACTIONS)
          .describe('propose (ask the team to surrender together), accept (vote yes), decline (vote no) or withdraw (take back your proposal).'),
        ai_takes_seat_ok: aiTakesSeatOkArg,
      }),
      async plan({ game_id, action, ai_takes_seat_ok }) {
        const { gameId, me, game, seat, meInGame } = await gameInPlay(ctx, game_id, 'a team surrender');
        const seats = await requireDetailsSeats(ctx, gameId, 'the team-surrender vote');
        const ts = teamSurrenderOf(seats, meInGame);
        if (ts === undefined) refuse(`The team-surrender vote in game ${gameId} could not be read from the game details, so nothing was sent.`, 'Retry shortly.');
        if (!ts.available) {
          refuse(`A team surrender is not available in game ${gameId}: your team has fewer than two players still playing, or the game has no teams. Nothing was sent.`, 'warapp_surrender surrenders only your own seat.');
        }
        const label = (id: number) => seatLabel(game, id);
        checkAction(gameId, ts, action, meInGame, label);
        // #1113 (owner rule 2026-12-17): never hand my seat to an AI unless the call says so.
        if (surrenders(action)) refuseAISeat(game, ai_takes_seat_ok === true, TEAM_SEATS);
        const after = seatAfterSurrender(game);
        const warning = consequence(gameId, ts, action, meInGame, after);
        return {
          gate: {
            action: `warapp.team_surrender.${action}`,
            summary: `Team surrender in war.app game ${gameId}: ${action}`,
            account: writeAccount(me),
            target: gameId,
            payload: { method: 'TeamSurrender', gameId, action: TeamSurrenderAction[action] },
            willSend: { game: gameId, action },
            preview: {
              warning,
              account: shownAccount(seat.name, me),
              game: { id: gameId, name: game.name === undefined ? null : untrustedText(game.name), state: game.state },
              vote: voteView(game, ts),
              ...after,
              unverified: 'TeamSurrender is read from the client bundle and not yet verified live; the outcome is read back from game state.',
              untrusted: UNTRUSTED_PREVIEW_NOTE,
            },
          },
          state: { gameId, me, meInGame, action, recheckSeat: surrenders(action) && ai_takes_seat_ok !== true && seatMayChange(game) } satisfies TeamSurrenderPlanState,
        };
      },
      async execute({ gameId, me, meInGame, action, recheckSeat }: TeamSurrenderPlanState) {
        await requireApprovedAccount(ctx, writeAccount(me));
        if (recheckSeat) await recheckAISeat(ctx, gameId, TEAM_SEATS);
        const game = { id: gameId };
        return sendAndVerify({
          send: async () => {
            await ctx.rpc.call('TeamSurrender', Method.TeamSurrender, (w) => writeTeamSurrenderParams(w, { gameId, action }));
          },
          refused: worded(TEAM_SURRENDER_ERRORS),
          unanswered: (failure) => ({
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            game,
            action,
            warning: `war.app did not confirm the team-surrender ${action} (${failure}), so it may already have gone through. Check warapp_my_games before doing anything else.`,
          }),
          readBack: async () => ({ after: await ctx.client.getGame(gameId, { map: false }), seats: await readDetailsSeats(ctx, gameId) }),
          unreadable: (failure) => ({
            status: 'unconfirmed' as const,
            outcome: 'unconfirmed' as const,
            game,
            action,
            warning: `war.app took the request, but GameFeed could not be read back (${failure}). Check warapp_my_games.`,
          }),
          classify: ({ after, seats }) => {
            const mine = after.players.find((p) => p.id === me);
            const state = { yourState: mine?.state ?? null, gameState: after.state };
            // #645: a surrendered seat or a finished game is evidence for a proposal or a yes only; a decline or a
            // withdraw never ends the game, so on a finished one it is read from the vote like any other.
            const ends = surrenders(action);
            if (ends && (mine?.state === 'SurrenderAccepted' || after.state === 'Finished')) {
              return { status: 'surrendered' as const, outcome: 'confirmed' as const, game, action, ...state };
            }
            // #1113: an AI plays my seat now (the plan refuses one already played by an AI), UNVERIFIED live how GameFeed shows it.
            if (ends && mine?.humanTurnedIntoAI) return { status: 'surrendered' as const, outcome: 'confirmed' as const, game, action, ...state, seatPlayedBy: 'AI' as const };
            const ts = seats ? teamSurrenderOf(seats, meInGame) : undefined;
            const done =
              ts?.available === true &&
              ((action === 'propose' && ts.myVote === 'proposed') ||
                (action === 'accept' && ts.myVote === 'yes') ||
                (action === 'decline' && (ts.myVote === 'no' || !ts.open)) ||
                (action === 'withdraw' && !ts.open));
            if (done) {
              const status = ({ propose: 'proposed', accept: 'accepted', decline: 'declined', withdraw: 'withdrawn' } as const)[action];
              return { status, outcome: 'confirmed' as const, game, action, ...state, vote: voteView(after, ts) };
            }
            return {
              status: 'unconfirmed' as const,
              outcome: 'unconfirmed' as const,
              game,
              action,
              ...state,
              warning:
                (seats ? 'war.app took the request, but the game details do not show it yet. ' : 'war.app took the request, but the game details could not be read back. ') +
                'Check warapp_my_games shortly; do not send it again blindly.',
            };
          },
        });
      },
    },
  );
}
