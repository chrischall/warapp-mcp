// warapp_surrender: surrender a game (or take back a pending surrender) with
// the web client's Surrender (method 67), gated on the user's confirmation.
// The game is read from GameFeed first, so finished games and games the
// signed-in account is not playing are refused before anything is sent, and
// the outcome is read back from GameFeed afterwards — never from the reply,
// which carries no result.
import { CONFIRM_INJECTION_RULE, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { parseGameId } from '../client.js';
import { leavers, parseFeedTime, type Game, type Player } from '../normalize.js';
import { readOutlookLog } from '../outlook-log.js';
import { Method, writeSurrenderParams } from '../protocol/methods.js';
import { gameIdArg, isoAfter, shownAccount, UNTRUSTED_PREVIEW_NOTE, untrustedText } from './common.js';
import { noBrowserNote } from './session.js';
import { mintMeta } from './hints.js';
import { requireApprovedAccount, writeAccount, type LiveContext } from './live-context.js';
import { captureGameEvent, mySurrenderDetail, turnOfGame } from './decision-capture.js';
import type { MySurrenderDetail } from '../decision-log.js';
import { leaverClocks } from './leaver-clocks.js';
import { readDetailsSeats } from './surrender-pending.js';
import { aiTakesSeatOkArg, recheckAISeat, refuseAISeat, returnsText, seatAfterSurrender, seatMayChange, UNKNOWN_SEAT_TEXT } from './surrender-seat.js';
import { defineGatedWrite, mySeat, refuse, requireMe, requirePlaying, sendAndVerify, worded } from './write-kit.js';

const PLAYING = 'Playing';
const SURRENDERED = 'SurrenderAccepted';
const FINISHED = 'Finished';
const DISTRIBUTING = 'DistributingTerritories';

/** The Surrender refusals war.app answers with (verified live, issue #30). */
const SURRENDER_ERRORS: Readonly<Record<number, string>> = {
  4: 'The game is over, so there is nothing to surrender.',
  7: 'You are no longer in the game.',
  230: 'You are no longer in the game.',
};

interface SurrenderState {
  gameId: number;
  name: string;
  me: number;
  undo: boolean;
  /** #1113: whether an AI takes the seat is checked again before sending ({@link seatMayChange}, no override given). */
  recheckSeat: boolean;
  /** An AI already played my seat at the preview, so the read-back showing one is no evidence of this surrender. */
  alreadyAI: boolean;
  /**
   * #178: the others must accept the surrender (from the setting, else the player count); #228:
   * `null` when the setting is unread and more than two players are in (it may be needed).
   */
  acceptanceNeeded: boolean | null;
  /** #437: the turn and what the outlook log held at the preview, for the decision log's event. */
  logged?: { turn: number; detail: Omit<MySurrenderDetail, 'status'> };
}

/** #178: opponents close to a boot are listed when the nearest boot is this close (a day). */
const LEAVER_WINDOW_MINUTES = 24 * 60;

/**
 * #178: whether the others must accept a surrender — from `InstantSurrender` when it reads (#228:
 * the game is read with its settings, which carry it). Unread, two players: no (a surrender ends a
 * 1v1 at once); more than two: `null` — it MAY be needed (#228: two of two such surrenders went
 * through at once, so the player count no longer states it is).
 */
function acceptanceOf(game: Game, players: number): { needed: boolean | null; from: 'setting' | 'player count'; note: string } {
  const instant = game.endRules?.instantSurrender;
  if (instant === true)
    return { needed: false, from: 'setting', note: 'Surrender is instant in this game: it takes effect at once, without the others accepting it.' };
  if (instant === false)
    return {
      needed: true,
      from: 'setting',
      note:
        'Surrender is not instant in this game: the others must accept it before it ends your game, and until then ' +
        'it can be taken back (undo).' +
        (players <= 2 ? ' UNVERIFIED: whether a two-player game really waits for the opponent to accept.' : ''),
    };
  const raw = game.endRules?.instantSurrenderRaw;
  return {
    needed: players > 2 ? null : false,
    from: 'player count',
    note:
      `The InstantSurrender setting could not be read${raw !== undefined ? ` (${JSON.stringify(raw)})` : ' (not sent)'}, so this goes by the player count: ` +
      (players > 2
        ? 'with more than two players the others MAY have to accept the surrender (unknown: such surrenders have also gone through at once), so it may end your game now.'
        : 'with two players, a surrender ends the game at once.'),
  };
}

const gameLabel = (game: Game): string => game.name ?? `game ${game.id}`;

/** Players still in the game (a surrender in a game of more than two needs the others' acceptance). */
const activePlayers = (game: Game): Player[] => game.players.filter((p) => p.state === PLAYING);

/** The signed-in account's seat in `game`, refused when it cannot (or should not) be surrendered. */
function surrenderable(game: Game, me: number, undo: boolean): Player {
  if (game.state === FINISHED) {
    refuse(`Game ${game.id} is already over, so there is nothing to surrender.`, 'Check warapp_get_game.');
  }
  if (game.state !== PLAYING && game.state !== DISTRIBUTING) {
    refuse(
      `Game ${game.id} has not started (game state: ${game.state}), so there is nothing to surrender.`,
      'A lobby is left with warapp_leave_game, not surrendered.',
    );
  }
  const seat = mySeat(game, me);
  if (undo && seat.state === SURRENDERED) {
    refuse(
      `Your surrender in game ${game.id} was already accepted, so it cannot be taken back.`,
      'Check warapp_get_game.',
    );
  }
  requirePlaying(game, seat);
  // GameFeed exposes no pending-surrender flag, so this can only refuse where a surrender is never
  // pending: an instant surrender (#178: from the setting), else the two-player case.
  if (undo && acceptanceOf(game, activePlayers(game).length).needed === false) {
    refuse(
      game.endRules?.instantSurrender === true
        ? `There is no pending surrender to take back in game ${game.id}: surrender is instant in this game, so it is never pending.`
        : `There is no pending surrender to take back in game ${game.id}: with two players a surrender ends the game at once.`,
      'Check warapp_get_game.',
    );
  }
  return seat;
}

export function registerSurrenderTool(server: McpServer, ctx: LiveContext): void {
  defineGatedWrite(
    server,
    {
      title: 'Surrender a war.app game',
      _meta: mintMeta('change', ['surrender game', 'resign warzone game', 'give up game']),
    },
    {
      name: 'warapp_surrender',
      description:
        'Surrender a war.app (Warzone) game as the signed-in account: you lose it and cannot rejoin. When the ' +
        "game's InstantSurrender setting asks for acceptance (unread with more than two players: it may) the surrender " +
        'waits for the others to accept it (reported `pending`); `undo: true` takes back such a pending ' +
        'surrender. The preview shows what bears on the decision: the outlook warapp_plan_turn last logged, ' +
        'its basis and its `evidence` (the incomes compared, how much of each opponent\'s frontier was read, `thin` when little), AI opponents, whether acceptance is needed (`acceptance.needed`: true, false, or null when the setting is unread and it may be), `surrenderBecomes` (what your seat becomes: AI, neutral, or unknown when the setting was not reported) with `returnsFromAI` and ' +
        'opponents close to a boot. Where an AI takes the seat (it plays your armies on against your neighbours) the surrender is refused ' +
        'unless `ai_takes_seat_ok: true`, checked again before sending when the setting could have changed. The game is read from GameFeed first (finished games and games you are not ' +
        'playing are refused) and the outcome is read back from GameFeed.' +
        `${noBrowserNote(ctx.hosted)} ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({
        title: 'Surrender a war.app game',
        readOnly: false,
        destructive: true,
        idempotent: false,
        openWorld: true,
      }),
      inputSchema: z.object({
        game_id: gameIdArg,
        undo: z
          .boolean()
          .optional()
          .describe('Take back your pending surrender instead of surrendering (default false).'),
        ai_takes_seat_ok: aiTakesSeatOkArg,
      }),
      async plan({ game_id, undo, ai_takes_seat_ok }) {
        const gameId = parseGameId(game_id);
        const takeBack = undo ?? false;
        const me = await requireMe(ctx);
        // #228: with its settings — InstantSurrender is one; without them the preview always fell
        // back to the player count.
        const game = await ctx.client.getGame(gameId, { map: false, settings: true });
        const seat = surrenderable(game, me, takeBack);
        // #1113 (owner rule 2026-12-17): never hand my seat to an AI unless the call says so. Taking a surrender back keeps it.
        if (!takeBack) refuseAISeat(game, ai_takes_seat_ok === true);
        const after = seatAfterSurrender(game);
        const name = gameLabel(game);
        const players = activePlayers(game).length;
        const acceptance = acceptanceOf(game, players);
        // #178: what bears on the decision — the outlook warapp_plan_turn last logged, the AI
        // opponents, what my land becomes, and opponents close to a boot.
        const log = ctx.dataDir ? await readOutlookLog(ctx.dataDir, gameId, me) : undefined;
        const outlook = log?.latest
          ? {
              turn: log.latest.turn,
              state: log.latest.state,
              // #454: the income lean beside an even state (additive).
              ...(log.latest.lean ? { lean: log.latest.lean } : {}),
              heldTurns: log.latest.heldTurns,
              basis: log.latest.basis,
              // #304: the incomes compared and each opponent's frontier read; `thin` when the state rested on little.
              ...(log.latest.evidence ? { evidence: log.latest.evidence } : {}),
            }
          : { state: null, note: 'No outlook logged for this game: warapp_plan_turn records one each turn it plans.' };
        const aiOpponents = game.players
          .filter((p) => p.id !== me && p.state === PLAYING && (p.isAI || p.humanTurnedIntoAI))
          .map((p) => ({ id: p.id, name: untrustedText(p.name) }));
        // #1011: each leaver's own clock (turn start + boot + bank) from the game details, else lastTurnTime.
        const clocks = await leaverClocks(game, (g) => readDetailsSeats(ctx, g.id));
        const soon = leavers(game, Date.now(), { withinMinutes: LEAVER_WINDOW_MINUTES, ...(clocks.clockOf ? { clockOf: clocks.clockOf } : {}) });
        const nameOf = (id: number) => untrustedText(game.players.find((p) => p.id === id)?.name ?? '');
        // The preview is hashed into the confirmation, so each boot is an absolute time from the turn's start,
        // never the minutes left or waited (they change within a minute and refuse the confirm as DRAFT_CHANGED).
        const turnStart = parseFeedTime(game.lastTurnTime);
        const rules = game.endRules ?? {};
        const leaving = soon.players
          .filter((l) => l.playerId !== me)
          .map((l) => ({
            id: l.playerId,
            name: nameOf(l.playerId),
            becomes: l.becomes,
            basis: l.basis,
            ...(l.autoBootInMinutes !== undefined ? { autoBootAt: l.clock?.autoBootAt ?? isoAfter(turnStart, rules.autoBootMinutes) } : {}),
            ...(l.directBootInMinutes !== undefined ? { directBootAt: l.clock?.directBootAt ?? isoAfter(turnStart, rules.directBootMinutes) } : {}),
          }));
        // The sentences name the game by id only: its name is its creator's words and
        // goes, delimited, in `game.name` (the preview sits beside the confirmToken).
        const summary = takeBack
          ? `Take back your pending surrender in war.app game ${gameId}`
          : after.surrenderBecomes === 'AI'
            ? `This hands your seat in war.app game ${gameId} to an AI, which plays on without you`
            : `This ENDS your war.app game ${gameId} — you lose it and cannot rejoin`;
        const ends =
          after.surrenderBecomes === 'AI'
            ? `An AI takes this seat in game ${gameId}: you lose it, and the AI keeps playing your armies and income against your former neighbours. ${returnsText(after.returnsFromAI)}`
            : `This ENDS your game ${gameId} — you lose it and cannot rejoin.${after.surrenderBecomes === 'unknown' ? ` ${UNKNOWN_SEAT_TEXT}` : ''}`;
        return {
          gate: {
            action: takeBack ? 'warapp.take_back_surrender' : 'warapp.surrender',
            summary,
            account: writeAccount(me),
            target: gameId,
            payload: { method: 'Surrender', gameId, surrender: !takeBack },
            willSend: { game: gameId, surrender: !takeBack },
            preview: {
              warning: takeBack
                ? `This will take back your pending surrender in game ${gameId}.`
                : ends,
              account: shownAccount(seat.name, me),
              game: { id: gameId, name: game.name === undefined ? null : untrustedText(game.name), state: game.state, playersStillIn: players },
              ...(takeBack ? {} : { acceptance }),
              ...(takeBack || acceptance.needed === false
                ? {}
                : {
                    note:
                      acceptance.needed === true
                        ? 'The others must accept the surrender before it ends your game.'
                        : 'The others may have to accept the surrender before it ends your game, or it may end it at once (unknown).',
                  }),
              outlook,
              aiOpponents,
              ...after,
              // Deprecated name of `surrenderBecomes`, kept with its old unread value (null) for callers that read it.
              yourLandBecomes: after.surrenderBecomes === 'unknown' ? null : after.surrenderBecomes,
              ...(leaving.length
                ? { leavers: { players: leaving, turnStartedAt: isoAfter(turnStart, 0), unverified: soon.unverified, ...(clocks.unread ? { clockUnread: clocks.unread } : {}) } }
                : {}),
              untrusted: UNTRUSTED_PREVIEW_NOTE,
            },
          },
          state: {
            gameId,
            name,
            me,
            undo: takeBack,
            recheckSeat: !takeBack && ai_takes_seat_ok !== true && seatMayChange(game),
            alreadyAI: seat.humanTurnedIntoAI,
            acceptanceNeeded: acceptance.needed,
            logged: { turn: turnOfGame(game), detail: (({ status: _s, ...rest }) => rest)(mySurrenderDetail('pending', log)) },
          } satisfies SurrenderState,
        };
      },
      async execute({ gameId, name, me, undo, recheckSeat, alreadyAI, acceptanceNeeded, logged }: SurrenderState) {
        await requireApprovedAccount(ctx, writeAccount(me));
        if (recheckSeat) await recheckAISeat(ctx, gameId);
        const game = { id: gameId, name };
        const result = await sendAndVerify({
          send: async () => {
            await ctx.rpc.call('Surrender', Method.Surrender, (w) => writeSurrenderParams(w, { gameId, surrender: !undo }));
          },
          refused: worded(SURRENDER_ERRORS),
          unanswered: (failure) => ({
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            game,
            warning:
              `war.app did not confirm the ${undo ? 'take-back' : 'surrender'} ` +
              `(${failure}), so it may already have gone through. ` +
              'Check warapp_get_game to see your state in the game.',
          }),
          readBack: () => ctx.client.getGame(gameId, { map: false }),
          unreadable: (failure) => ({
            status: 'unconfirmed' as const,
            outcome: 'unconfirmed' as const,
            game,
            warning: `war.app accepted the request, but GameFeed could not be read back (${failure}). Check warapp_get_game.`,
          }),
          classify: (after) => {
            const seat = after.players.find((p) => p.id === me);
            const state = { yourState: seat?.state ?? null, gameState: after.state };
            if (seat?.state === SURRENDERED) return { status: 'surrendered' as const, outcome: 'confirmed' as const, game, ...state };
            // #1113: an AI plays my seat now and did not before: the surrender took effect (UNVERIFIED live how GameFeed shows it).
            if (!undo && !alreadyAI && seat?.humanTurnedIntoAI) return { status: 'surrendered' as const, outcome: 'confirmed' as const, game, ...state, seatPlayedBy: 'AI' as const };
            if (undo) {
              // GameFeed shows no pending surrender, so "still playing" is all that can be read (#130).
              if (seat?.state === PLAYING) {
                return {
                  status: 'still_playing' as const,
                  outcome: 'accepted' as const,
                  game,
                  ...state,
                  message:
                    'You are still playing. GameFeed has no pending-surrender state, so whether a surrender was ' +
                    'pending (and is now taken back) cannot be read; if none was, nothing changed.',
                };
              }
            } else if (seat?.state === PLAYING && acceptanceNeeded !== false) {
              return {
                status: 'pending' as const,
                outcome: 'accepted' as const,
                game,
                ...state,
                // GameFeed has no pending-surrender state: war.app accepted the request
                // and the seat is still Playing, which is what a pending surrender looks like.
                message:
                  'war.app accepted the surrender and you are still playing, so it should be pending: the other ' +
                  `players must accept it before it ends your game (${acceptanceNeeded ? 'the game asks for acceptance' : 'the game may ask for acceptance: its setting was not read'}). (GameFeed shows no pending state, so this is ` +
                  'inferred, not read.)',
              };
            }
            return {
              status: 'unchanged' as const,
              outcome: 'unconfirmed' as const,
              game,
              ...state,
              warning:
                'war.app accepted the request, but GameFeed does not show your state changing yet. Check ' +
                'warapp_get_game shortly.',
            };
          },
        });
        // #437: my surrender, once war.app shows it taken (accepted, or pending the others), into the decision log.
        if (!undo && logged && (result.status === 'surrendered' || result.status === 'pending')) {
          await captureGameEvent(ctx, gameId, me, { turn: logged.turn, kind: 'my-surrender', detail: { status: result.status, ...logged.detail } }, { create: true });
        }
        return result;
      },
    },
  );
}
