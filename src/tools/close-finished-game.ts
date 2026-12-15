// warapp_close_finished_game (#523): close out a finished game so the app's My Games stops listing it, gated on the
// user's confirmation. The client has no hide or remove call: when it shows a finished game's end-of-game window
// (Victory / Defeat, `EndGameWindowVM`) it sets my seat's SeenEndGameWindow and asks GetEndGameWindowData (86) — the
// only server call there, so the one that records the flag. The app's My Games is GetMyGames' Default list, which
// (read live 2026-11-23, read-only) holds finished games only while that flag is clear: of 37 finished games in the
// All list, the 18 unseen were all in Default and the 19 seen none. Parameters as UnCommit's (auth, int32 game id),
// from the bundle's writer; VERIFIED live 2026-11-23 (a finished game closed: confirmed by the games-list read-back; a second call
// found it already closed, nothing sent — now answered `already-closed`, a non-error with no confirmation step).
//
// It reaches no other player. Read back from GetMyGames (All): GameInfo field 20, `seenEndGame` (`closed`, confirmed);
// still clear or not listed is `unconfirmed`; no answer `unknown`, never resent.
import { CONFIRM_INJECTION_RULE, McpToolError, toolAnnotations, type WritePlan } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { parseGameId } from '../client.js';
import type { Game, Player } from '../normalize.js';
import { notSent, WarappServerError } from '../protocol/rpc.js';
import { holdsSeat } from '../player-states.js';
import { Method, writeGetEndGameWindowDataParams } from '../protocol/methods.js';
import { gameIdArg, shownAccount } from './common.js';
import { mintMeta } from './hints.js';
import { failureText, requireApprovedAccount, writeAccount, type LiveContext } from './live-context.js';
import { fetchMyGames } from './my-games.js';
import { defineGatedWrite, refuse, requireMe, sendAndVerify, settled } from './write-kit.js';

interface CloseState {
  gameId: number;
  /** My GameFeed id, bound by the gate. */
  me: number;
}

/** #877: the most games one `game_ids` call closes. */
export const MAX_CLOSE_GAMES = 20;

/** #877: several games in one call: those to send, and what the plan already answered. */
interface BatchState {
  batch: true;
  gameIds: number[];
  me: number;
  alreadyClosed: number[];
  skipped: Array<{ gameId: number; reason: string }>;
}

/** My seat in a game this tool may close out; refuses (throws) a game not finished or not mine. */
function closableSeat(game: Game, token: number): Player {
  if (game.state !== 'Finished') {
    refuse(`Game ${game.id} is not finished (game state: ${game.state}), so there is nothing to close out and nothing was sent.`, 'Only a finished game leaves My Games this way.');
  }
  const seat = game.players.find((p) => p.id === token);
  if (!seat || !holdsSeat(seat.state)) {
    refuse(`You did not play game ${game.id} (no seat of yours there), so it is not in your games and nothing was sent.`, 'Check warapp_my_games.');
  }
  return seat;
}

/** Every game's seen flag from one games-list read; `undefined` when the list could not be read. */
async function seenFlags(ctx: LiveContext): Promise<Map<number, boolean> | undefined> {
  try {
    return new Map((await fetchMyGames(ctx)).games.map((g) => [g.id, g.seenEndGame === true]));
  } catch {
    return undefined;
  }
}

interface GameClose {
  id: number;
  status: 'closed' | 'unconfirmed' | 'unknown' | 'refused' | 'not-sent';
  outcome: 'confirmed' | 'unconfirmed' | 'unknown' | 'not_applied';
  warning?: string;
}

/** #877: plan several games: each read and judged as one game is, a refusal or an already-closed game set aside. */
async function planBatch(ctx: LiveContext, ids: number[]): Promise<WritePlan<BatchState>> {
  const token = await requireMe(ctx);
  const flags = await seenFlags(ctx);
  const toClose: Array<{ id: number; seat: Player }> = [];
  const alreadyClosed: number[] = [];
  const skipped: Array<{ gameId: number; reason: string }> = [];
  for (const id of ids) {
    try {
      const game = await ctx.client.getGame(id, { map: false });
      const seat = closableSeat(game, token);
      if (flags?.get(id) === true) alreadyClosed.push(id);
      else toClose.push({ id, seat });
    } catch (e) {
      skipped.push({ gameId: id, reason: e instanceof McpToolError ? e.message : failureText(e) });
    }
  }
  if (!toClose.length) {
    settled({
      status: 'nothing-to-close' as const,
      outcome: skipped.length ? ('not_applied' as const) : ('confirmed' as const),
      sent: false as const,
      ...(alreadyClosed.length ? { alreadyClosed } : {}),
      ...(skipped.length ? { skipped } : {}),
      detail: 'Nothing was sent: every game named is already closed out or was refused (see `skipped`).',
    });
  }
  const gameIds = toClose.map((g) => g.id);
  const seat = toClose[0]!.seat;
  return {
    gate: {
      action: 'warapp.close_finished_game',
      summary: `Close out ${gameIds.length} finished war.app game(s) (${gameIds.join(', ')}) so My Games stops listing them`,
      account: writeAccount(seat.id),
      target: gameIds[0]!,
      payload: { method: 'GetEndGameWindowData', gameIds },
      willSend: { games: gameIds },
      preview: {
        note: 'Reaches no other player and changes nothing in the games; each stays readable (warapp_get_game, its history).',
        account: shownAccount(seat.name, seat.id),
        games: gameIds,
        ...(alreadyClosed.length ? { alreadyClosed } : {}),
        ...(skipped.length ? { skipped } : {}),
        verification: 'Verified live (2026-11-23), one game per request.',
      },
    },
    state: { batch: true, gameIds, me: seat.id, alreadyClosed, skipped } as BatchState,
  };
}

/** #877: send each game's close-out in turn, then read the list back once. */
async function executeBatch(ctx: LiveContext, st: BatchState) {
  await requireApprovedAccount(ctx, writeAccount(st.me));
  const rows = new Map<number, GameClose>();
  let stopped: string | undefined;
  for (const id of st.gameIds) {
    if (stopped !== undefined) {
      rows.set(id, { id, status: 'not-sent', outcome: 'not_applied', warning: `Not sent: an earlier game's request failed (${stopped}).` });
      continue;
    }
    try {
      await ctx.rpc.call('GetEndGameWindowData', Method.GetEndGameWindowData, (w) => writeGetEndGameWindowDataParams(w, id));
    } catch (e) {
      if (notSent(e) && rows.size === 0 && id === st.gameIds[0]) {
        throw new McpToolError(`The request was not sent (${failureText(e)}), so nothing changed.`, {
          kind: 'not_sent',
          hint: 'Fix what stopped it (a signed-in war.app tab open and paired), then confirm the action again.',
        });
      }
      if (e instanceof WarappServerError) {
        rows.set(id, { id, status: 'refused', outcome: 'not_applied', warning: `war.app refused it: ${failureText(e)}.` });
        continue;
      }
      stopped = failureText(e);
      rows.set(
        id,
        notSent(e)
          ? { id, status: 'not-sent', outcome: 'not_applied', warning: `Not sent (${stopped}).` }
          : { id, status: 'unknown', outcome: 'unknown', warning: `war.app did not answer (${stopped}), so it may already be closed out. Check warapp_my_games; never resend blindly.` },
      );
    }
  }
  const sentIds = st.gameIds.filter((id) => !rows.has(id));
  const flags = sentIds.length ? await seenFlags(ctx) : undefined;
  for (const id of sentIds) {
    const seen = flags?.get(id);
    rows.set(
      id,
      seen === true
        ? { id, status: 'closed', outcome: 'confirmed' }
        : {
            id,
            status: 'unconfirmed',
            outcome: 'unconfirmed',
            warning: `war.app accepted the request, but your games list ${flags === undefined ? 'could not be read' : seen === false ? 'still shows the end-of-game window unseen' : 'does not list the game'}. Check warapp_my_games.`,
          },
    );
  }
  const games = st.gameIds.map((id) => rows.get(id)!);
  const outcome = games.some((g) => g.outcome === 'unknown') ? 'unknown' : games.every((g) => g.outcome === 'confirmed') ? 'confirmed' : 'unconfirmed';
  return {
    status: outcome === 'confirmed' ? 'closed' : outcome,
    outcome,
    games,
    ...(st.alreadyClosed.length ? { alreadyClosed: st.alreadyClosed } : {}),
    ...(st.skipped.length ? { skipped: st.skipped } : {}),
  };
}

/** The game's seen flag in my games list: `true` seen, `false` listed unseen, `undefined` not listed or unread. */
async function seenInList(ctx: LiveContext, gameId: number): Promise<boolean | undefined> {
  try {
    const g = (await fetchMyGames(ctx)).games.find((x) => x.id === gameId);
    return g ? g.seenEndGame === true : undefined;
  } catch {
    return undefined;
  }
}

/** The answer for a game the list already shows closed out: nothing was sent. */
function alreadyClosed(gameId: number) {
  return {
    status: 'already-closed' as const,
    outcome: 'confirmed' as const,
    sent: false as const,
    game: { id: gameId },
    detail:
      `Game ${gameId} was already closed out: your games list shows its end-of-game window seen, so the app's My Games ` +
      'no longer lists it. Nothing was sent. If the app still shows it, refresh the app: its list is cached.',
  };
}

export function registerCloseFinishedGameTool(server: McpServer, ctx: LiveContext): void {
  defineGatedWrite(
    server,
    {
      title: 'Close out a finished war.app game',
      _meta: mintMeta('change', ['close finished game', 'hide finished game', 'remove from my games', 'clear ended game', 'dismiss defeat screen']),
    },
    {
      name: 'warapp_close_finished_game',
      description:
        "Close out a finished war.app (Warzone) game of yours so the app's My Games stops listing it — what viewing its " +
        "Victory / Defeat window does: war.app's GetEndGameWindowData, which marks your seat SeenEndGameWindow (the app's " +
        'My Games lists a finished game only while that is clear). Reaches no other player and changes nothing in the ' +
        'game. Refuses a game not finished and one you did not play. A game already closed out is answered at once, not an ' +
        'error: `status: already-closed`, outcome `confirmed`, nothing sent and no confirmation asked. Reported `closed` only once ' +
        'your games list shows it seen; `unconfirmed` otherwise, `unknown` when war.app did not answer (never resend ' +
        `blindly). Several games in one call: \`game_ids\` (at most ${MAX_CLOSE_GAMES}, instead of game_id): each is planned, ` +
        'one this tool would refuse is listed in `skipped` with its reason, one already closed in `alreadyClosed`, and the ' +
        'rest are sent under one confirmation, with an outcome per game (`games`); with nothing left to send it answers at ' +
        'once with `status: nothing-to-close`, no confirmation asked. Verified live: closing a finished game was confirmed ' +
        `by the games-list read-back. ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({
        title: 'Close out a finished war.app game',
        readOnly: false,
        destructive: false,
        idempotent: true,
        openWorld: true,
      }),
      inputSchema: z.object({
        game_id: gameIdArg.optional(),
        game_ids: z
          .array(gameIdArg)
          .min(1)
          .max(MAX_CLOSE_GAMES)
          .optional()
          .describe(`Several finished games to close out in one call (at most ${MAX_CLOSE_GAMES}); instead of game_id.`),
      }),
      async plan({ game_id, game_ids }): Promise<WritePlan<CloseState | BatchState>> {
        if ((game_id === undefined) === (game_ids === undefined)) {
          refuse('Name the game with `game_id`, or several with `game_ids` (exactly one of the two).', 'Pass exactly one of game_id or game_ids.');
        }
        if (game_ids !== undefined) return planBatch(ctx, [...new Set(game_ids.map((g) => parseGameId(g)))]);
        const game = await ctx.client.getGame(parseGameId(game_id!), { map: false });
        const token = await requireMe(ctx);
        const seat = closableSeat(game, token);
        // Already closed out: the state asked for. A done answer, not an error (the play loop met 182 such errors), and
        // nothing is sent, so there is nothing to confirm.
        if ((await seenInList(ctx, game.id)) === true) settled(alreadyClosed(game.id));
        return {
          gate: {
            action: 'warapp.close_finished_game',
            summary: `Close out finished war.app game ${game.id} (mark its end-of-game window seen) so My Games stops listing it`,
            account: writeAccount(seat.id),
            target: game.id,
            payload: { method: 'GetEndGameWindowData', gameId: game.id },
            willSend: { game: game.id },
            preview: {
              note: 'Reaches no other player and changes nothing in the game; the game stays readable (warapp_get_game, its history).',
              account: shownAccount(seat.name, seat.id),
              game: { id: game.id, state: game.state, myState: seat.state ?? null },
              verification: 'Verified live (2026-11-23).',
            },
          },
          state: { gameId: game.id, me: seat.id } satisfies CloseState,
        };
      },
      async execute(st: CloseState | BatchState) {
        if ('batch' in st) return executeBatch(ctx, st);
        const { gameId, me } = st;
        await requireApprovedAccount(ctx, writeAccount(me));
        const game = { id: gameId };
        const check = 'Check warapp_my_games before doing anything else.';
        return sendAndVerify({
          send: async () => {
            await ctx.rpc.call('GetEndGameWindowData', Method.GetEndGameWindowData, (w) => writeGetEndGameWindowDataParams(w, gameId));
          },
          unanswered: (failure) => ({
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            game,
            warning: `war.app did not answer (${failure}), so the game may already be closed out. ${check}`,
          }),
          readBack: () => seenInList(ctx, gameId),
          unreadable: () => ({ status: 'unconfirmed' as const, outcome: 'unconfirmed' as const, game, warning: check }),
          classify: (seen) =>
            seen === true
              ? { status: 'closed' as const, outcome: 'confirmed' as const, game }
              : {
                  status: 'unconfirmed' as const,
                  outcome: 'unconfirmed' as const,
                  game,
                  warning: `war.app accepted the request, but your games list ${seen === false ? 'still shows the end-of-game window unseen' : 'does not list the game'}. ${check}`,
                },
        });
      },
    },
  );
}
