// warapp_uncommit_turn: withdraw the signed-in account's committed orders for
// the current turn with the web client's UnCommit (method 80) — the client's
// "Modify orders" — gated on the user's confirmation. The game is read from
// GameFeed first (refused outside a turn phase, for a game the account is not
// playing, or when nothing is committed), and the outcome is read back from
// GameFeed afterwards: UnCommit's reply carries no result. The orders being withdrawn are read back first
// (warapp_get_my_orders' read) and carried in the preview and the result, so they are never lost.
import { CONFIRM_INJECTION_RULE, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { parseGameId } from '../client.js';
import type { Game, Player } from '../normalize.js';
import { Method, writeUnCommitParams } from '../protocol/methods.js';
import { readLedger } from '../relations-store.js';
import { dropOrdersCache } from '../trend.js';
import { gameIdArg, shownAccount, UNTRUSTED_PREVIEW_NOTE, untrustedText } from './common.js';
import { mintMeta } from './hints.js';
import type { MyOrder } from '../my-orders.js';
import { readMyOrders, shownOrders } from './my-orders.js';
import { requireApprovedAccount, writeAccount, type LiveContext } from './live-context.js';
import { currentTurn, requireTurnPhase } from './turn.js';
import { defineGatedWrite, mySeat, refuse, requireMe, requirePlaying, sendAndVerify, worded } from './write-kit.js';

/** The UnCommit refusals the client handles, in its own terms (read from the bundle). */
const UNCOMMIT_ERRORS: Readonly<Record<number, string>> = {
  99: 'The other players committed their orders first, so the turn is resolving with yours; they could not be withdrawn.',
  4: 'The game is over, so there are no orders to withdraw.',
  7: 'You are no longer in the game, so your orders could not be withdrawn.',
  230: 'You are no longer in the game, so your orders could not be withdrawn.',
};

interface UncommitState {
  gameId: number;
  name: string;
  me: number;
  turnsBefore: number | null;
  turn: number | null;
  /** The orders withdrawn, in warapp_submit_turn's shape; `null` when they could not be read. */
  withdrawnOrders: MyOrder[] | null;
}

/** The signed-in account's seat in `game`, refused unless it has orders committed this turn. */
function uncommittable(game: Game, token: number): Player {
  requireTurnPhase(game);
  const seat = mySeat(game, token);
  requirePlaying(game, seat);
  if (!seat.hasCommittedOrders) {
    refuse(
      `Your orders for this turn of game ${game.id} are not committed, so there is nothing to withdraw.`,
      'Submit orders with warapp_submit_turn; check warapp_get_game for your committed flag.',
    );
  }
  return seat;
}

export function registerUncommitTool(server: McpServer, ctx: LiveContext): void {
  defineGatedWrite(
    server,
    {
      title: 'Withdraw my committed orders in a war.app game',
      _meta: mintMeta('change', ['uncommit my turn', 'modify my orders', 'withdraw my orders', 'undo my commit']),
    },
    {
      name: 'warapp_uncommit_turn',
      description:
        'Withdraw your committed orders for the current turn of a war.app (Warzone) game (war.app\'s UnCommit, ' +
        'the client\'s "Modify orders"), so a corrected turn can be submitted with warapp_submit_turn before the ' +
        'turn resolves. Refuses outside a turn phase, for a game you are not playing, or when your orders are not ' +
        'committed. The game then waits on you again, so recommit before the boot timer runs out. Always as the ' +
        'signed-in war.app account; the outcome is read back from GameFeed (`uncommitted`, `unconfirmed`, or ' +
        `\`unknown\` when war.app did not answer — never resend blindly). A truce recorded broken-by-me on that ` +
        `turn stays recorded (\`agreementsStillBroken\`). The orders being withdrawn are read back first and carried in ` +
        'the preview and the result (`withdrawnOrders`, in warapp_submit_turn\'s shape; null when unreadable), and ' +
        `warapp_get_my_orders reads them any time. ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({
        title: 'Withdraw committed war.app orders',
        readOnly: false,
        destructive: true,
        idempotent: false,
        openWorld: true,
      }),
      inputSchema: z.object({ game_id: gameIdArg }),
      async plan({ game_id }) {
        const game = await ctx.client.getGame(parseGameId(game_id), { map: false });
        requireTurnPhase(game);
        const token = await requireMe(ctx);
        const seat = uncommittable(game, token);
        const name = game.name ?? `game ${game.id}`;
        const turn = currentTurn(game);
        const turnLabel = turn === null ? 'this turn' : `turn ${turn}`;
        const mine = await readMyOrders(ctx, game);
        const withdrawn = mine.read
          ? {
              orders: mine.read.orders,
              shown: shownOrders(mine.read.orders, game),
              ...(mine.read.unread.length ? { unread: mine.read.unread } : {}),
              note: 'Your committed orders as war.app holds them: pass `orders` to warapp_submit_turn to resubmit them.',
            }
          : {
              orders: null,
              // The failure's own words stay out: the preview is what the user approves, and a retry's wording may differ.
              note: mine.failure
                ? 'Your committed orders could not be read (the live board did not answer): note them in the web client before withdrawing.'
                : 'war.app sent no list of your committed orders, so they are unknown: note them in the web client before withdrawing.',
            };
        return {
          gate: {
            action: 'warapp.uncommit_turn',
            // By id only: the game and player names (other people's words) go, delimited,
            // in labelled fields.
            summary: `Withdraw your committed orders for ${turnLabel} of war.app game ${game.id}`,
            account: writeAccount(seat.id),
            target: game.id,
            payload: { method: 'UnCommit', gameId: game.id },
            willSend: { game: game.id, player: untrustedText(seat.name), turn },
            preview: {
              warning:
                `This withdraws your committed orders for ${turnLabel} of game ${game.id}. The game then waits on you ` +
                'again: submit corrected orders with warapp_submit_turn before the boot timer runs out, or you ' +
                'may be booted.',
              account: shownAccount(seat.name, seat.id),
              game: { id: game.id, name: game.name === undefined ? null : untrustedText(game.name), turn },
              withdrawnOrders: withdrawn,
              untrusted: UNTRUSTED_PREVIEW_NOTE,
            },
          },
          state: {
            gameId: game.id,
            name,
            me: seat.id,
            turnsBefore: game.numberOfTurns ?? null,
            turn,
            withdrawnOrders: mine.read?.orders ?? null,
          } satisfies UncommitState,
        };
      },
      async execute({ gameId, name, me, turnsBefore, turn, withdrawnOrders }: UncommitState) {
        await requireApprovedAccount(ctx, writeAccount(me));
        const base = { game: { id: gameId, name }, turn, withdrawnOrders };
        const check = 'Check warapp_get_game (your committed flag, the turn count) before doing anything else.';
        const unconfirmed = (warning: string) => ({ status: 'unconfirmed' as const, outcome: 'unconfirmed' as const, ...base, warning });
        return sendAndVerify({
          send: async () => {
            await ctx.rpc.call('UnCommit', Method.UnCommit, (w) => writeUnCommitParams(w, gameId));
          },
          refused: worded(UNCOMMIT_ERRORS),
          unanswered: (failure) => ({
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            ...base,
            warning: `war.app did not confirm the withdrawal (${failure}), so it may already have gone through. ${check}`,
          }),
          readBack: () => ctx.client.getGame(gameId, { map: false }),
          unreadable: (failure) => unconfirmed(`war.app accepted the request, but GameFeed could not be read back (${failure}). ${check}`),
          classify: async (after) => {
            // A resolved turn also clears everyone's committed flag, so without both turn
            // counts "not committed" cannot be told apart from "already played".
            if (turnsBefore === null || after.numberOfTurns === undefined) {
              return unconfirmed(
                "war.app accepted the request, but GameFeed gave no turn count, so a withdrawal cannot be told " +
                  'apart from a turn that already resolved. Check warapp_get_game and the live board.',
              );
            }
            if (after.numberOfTurns > turnsBefore) {
              return unconfirmed(
                `The turn already resolved (the game is now on turn ${after.numberOfTurns + 1}), so the orders ` +
                  'were most likely played as committed. Check warapp_get_game and the live board.',
              );
            }
            const seat = after.players.find((p) => p.id === me);
            if (seat && !seat.hasCommittedOrders) {
              // The orders cached when they were sent (#119) may never run now: a resend from the web
              // client would leave them standing in for that turn, so they are forgotten.
              if (ctx.dataDir && turn !== null) await dropOrdersCache(ctx.dataDir, gameId, me, turn);
              // B2: warapp_submit_turn's break_agreement recorded a truce broken-by-me when these orders
              // were committed. They never ran now, but broken-by-me is final: say so, never undo it.
              // #680: a pact broken by these orders too.
              const recorded = ctx.dataDir && turn !== null ? await readLedger(ctx.dataDir, gameId, me) : undefined;
              const stillBroken = [...(recorded?.agreements ?? []), ...(recorded?.pacts ?? [])]
                .filter((a) => a.status === 'broken-by-me' && a.endedTurn === turn)
                .map((a) => a.id)
                .sort();
              return {
                status: 'uncommitted' as const,
                outcome: 'confirmed' as const,
                ...base,
                detail:
                  'Your orders are withdrawn and the game is waiting on you again: submit corrected orders with ' +
                  'warapp_submit_turn before the boot timer runs out — `withdrawnOrders` as they were (or edited), or a ' +
                  'new plan from warapp_plan_turn.',
                ...(stillBroken.length
                  ? {
                      agreementsStillBroken: stillBroken,
                      warning:
                        `${stillBroken.length === 1 ? 'Agreement' : 'Agreements'} ${stillBroken.join(', ')} ${stillBroken.length === 1 ? 'is' : 'are'} ` +
                        `recorded broken-by-me on turn ${turn} (warapp_submit_turn's break_agreement, when these orders were committed). ` +
                        'If the withdrawn orders were that break, they never ran, but broken-by-me is final: the ledger and the ' +
                        "partner's player record keep it, and this withdrawal does not undo it. Tell the owner. If the partner " +
                        'approves the attack, warapp_record_agreement with approved_after: true (and the attack as an exception) ' +
                        'reverses the break (#998); otherwise record a new agreement if the truce is to go on.',
                    }
                  : {}),
              };
            }
            return unconfirmed(
              'war.app accepted the request, but GameFeed still shows your orders committed. ' +
                'Check warapp_get_game shortly before submitting again.',
            );
          },
        });
      },
    },
  );
}
