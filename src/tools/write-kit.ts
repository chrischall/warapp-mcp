// The write kit (#133): what every confirm-gated write shares — one refusal,
// one check that the signed-in account holds the seat being acted for, one
// send / classify / read-back, one outcome vocabulary, and one registration.
//
// Every write result carries `outcome`, from one vocabulary:
//   confirmed    — the effect was read back from game state.
//   accepted     — war.app accepted the request, and nothing more can be read back
//                  (a chat message; a surrender that now waits on the others).
//   unconfirmed  — war.app accepted the request, but the read-back failed or does not
//                  show the effect yet. Check before acting again.
//   unknown      — war.app did not answer, so the request may or may not have gone
//                  through. Never resend blindly. A failure before the request left this
//                  process (#272: no email, the bridge not ready) is no result but an error
//                  saying it was not sent.
//   not_applied  — the read-back shows the request did not take effect.
// A refusal from war.app (nothing changed) is an error, not a result.
//
// Each tool keeps its own `status` (and picks its `sent` / `verified`) beside it, since
// callers read them:
//   warapp_begin_turn     begun → confirmed; not_begun → not_applied; unconfirmed; unknown
//   warapp_join_game      joined → confirmed; unconfirmed; unknown
//   warapp_leave_game     left, declined (an invitation, #652) → confirmed; unconfirmed; unknown
//   warapp_close_finished_game  closed → confirmed; already-closed → confirmed (nothing sent, no confirm
//                         step: `settled`); unconfirmed; unknown
//   warapp_surrender      surrendered → confirmed; pending, still_playing → accepted;
//                         unchanged → unconfirmed; unknown
//   warapp_accept_surrender  accepted, pending (my acceptance read back, others still owe
//                         theirs) → confirmed; unconfirmed; unknown
//   warapp_team_surrender proposed, accepted, declined, withdrawn, surrendered → confirmed;
//                         unconfirmed; unknown
//   warapp_vote_to_end    voted, withdrawn, ended → confirmed; unconfirmed; unknown
//   warapp_boot_player    booted → confirmed; unconfirmed; unknown
//   warapp_uncommit_turn  uncommitted → confirmed; unconfirmed; unknown
//   warapp_submit_turn    resolved, committed → confirmed; unknown after a send war.app
//                         accepted (read-back failed or shows nothing yet) → unconfirmed;
//                         unknown (no answer) → unknown
//   warapp_submit_picks   verified → confirmed; unconfirmed; unknown
//   warapp_send_chat      sent → accepted; unknown
//   warapp_dismiss_notification  dismissed → confirmed; unconfirmed; unknown (no confirm step: defineUngatedWrite)
//   warapp_delete_notification   deleted → confirmed; unconfirmed (also after a refusal past the
//                         first id); unknown
//   warapp_mark_mail_unread marked_unread → accepted (never read back); unknown
//   warapp_mark_chat_read read → confirmed; unconfirmed; unknown (no confirm step: defineUngatedWrite)
//   warapp_nudge_player   nudged → accepted (nothing to read back); unknown
//   warapp_join_ladder    joined → confirmed; unconfirmed; unknown
//   warapp_leave_ladder   left → confirmed (287 read back as alreadyOff); unconfirmed; unknown
//   warapp_answer_clan_invite / warapp_join_open_clan / warapp_leave_clan
//                         accepted / declined / joined / left → confirmed; unconfirmed; unknown
//   warapp_set_quickmatch_settings  saved → confirmed; unconfirmed; unknown
//   warapp_vote_quickmatch_template voted → confirmed; unconfirmed; unknown
//   warapp_join_tournament joined → confirmed; unconfirmed; unknown
//   warapp_decline_tournament declined → confirmed; not_applied (started meanwhile); unconfirmed; unknown
//   warapp_set_favorite_tournament set → confirmed; unconfirmed; unknown
//   warapp_create_game    created → confirmed; unconfirmed; unknown
//   warapp_accept_invite  accepted → confirmed; unconfirmed; unknown
//   warapp_create_forum_thread  created → confirmed; unconfirmed; unknown
//   warapp_reply_forum_thread   sent → confirmed; unconfirmed; unknown
//   warapp_vote_forum_post      voted → confirmed; unconfirmed; unknown
//   warapp_watch_forum_thread   watching / not-watching → confirmed, or accepted when the thread's
//                         watchers do not read; unconfirmed; unknown
//   warapp_link_session   linked → confirmed
import { dropSurrenderMemos } from './game-facts.js';
import {
  currentCallSignal,
  defineWrite,
  McpToolError,
  registerWrite,
  type WriteDefinition,
} from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import type { z } from 'zod';
import type { Game, Player } from '../normalize.js';
import { notSent, WarappServerError } from '../protocol/rpc.js';
import { respond, untrustedText } from './common.js';
import { withToolConfig } from './hints.js';
import { HOST_SIGN_IN_ADVICE } from '../direct/transport.js';
import { failureText, type LiveContext } from './live-context.js';
import { resolvePlayer } from './resolve.js';
import { runWriteCall } from './write-call.js';

/**
 * #1062: refuse a write whose call was cancelled (mcp-host's cancel aborts `currentCallSignal`), before anything is
 * sent. A call queued behind a blocked main thread runs once the loop frees (hosted 0.41.0, 2026-12-11: a cancelled
 * warapp_react_to_message did), and a client that cancelled it never sees its answer. Checked before every write's
 * `execute` and again by {@link sendAndVerify} right before its request; a request already sent is never affected.
 */
export function refuseIfCancelled(): void {
  if (currentCallSignal()?.aborted) {
    // kind 'unknown' as #272's "not sent" refusal: mcp-utils has no not-applied kind, and the text says nothing changed.
    throw new McpToolError('The call was cancelled before anything was sent, so nothing changed.', {
      kind: 'unknown',
      // The gate has already spent the confirmToken (single use), so a repeat needs a fresh preview.
      hint: 'Nothing reached war.app. If the action is still wanted, preview it again (call the tool without confirmToken): this approval is used up.',
    });
  }
}

/** A write definition whose `execute` first refuses a cancelled call (#1062). */
function cancellable<D extends { execute: (...a: never[]) => unknown }>(def: D): D {
  const execute = def.execute as (...a: unknown[]) => unknown;
  return {
    ...def,
    execute: (...a: unknown[]) => {
      refuseIfCancelled();
      return execute(...a);
    },
  };
}

/** Refuse a write (or a read) before anything is sent. */
export function refuse(message: string, hint: string): never {
  throw new McpToolError(message, { kind: 'unknown', hint });
}

/** Whether this server is hosted, and signed in to war.app by mcp-host: a bare flag, or a live context. */
type HostedView = boolean | undefined | { hosted?: boolean | undefined; hostSignIn?: boolean | undefined };

/**
 * The hint when the signed-in account cannot be told: linking a session is suggested only locally, and a
 * hosted connection mcp-host signed in to war.app is pointed at its "Sign in" (a paired tab meanwhile).
 */
function signedInHint(view: HostedView): string {
  const { hosted, hostSignIn } = typeof view === 'object' ? view : { hosted: view, hostSignIn: false };
  if (hosted && hostSignIn) return `${HOST_SIGN_IN_ADVICE} Then retry.`;
  return hosted
    ? 'Make sure a war.app tab signed in to your account is open and paired (reload or focus it if it is frozen), then retry.'
    : 'Make sure a war.app tab signed in to your account is open and paired (reload or focus it if it is frozen), or link ' +
        'a session with warapp_link_session, then retry.';
}

/** The one refusal when the signed-in account cannot be read; `consequence` ends the sentence. */
export function accountUnknown(hosted: HostedView, consequence = 'nothing was sent'): McpToolError {
  return new McpToolError(`Could not tell which war.app account is signed in, so ${consequence}.`, {
    kind: 'unknown',
    hint: signedInHint(hosted),
  });
}

/**
 * The signed-in account's GameFeed id (its invite token), read fresh unless
 * `fresh: false`; refused when it cannot be read. Writes always act as that
 * account, so a write never goes ahead without it.
 */
export async function requireMe(
  ctx: Pick<LiveContext, 'myInviteToken' | 'hosted' | 'hostSignIn'>,
  opts: { fresh?: boolean; consequence?: string } = {},
): Promise<number> {
  const token = await ctx.myInviteToken({ fresh: opts.fresh ?? true });
  if (token === undefined) throw accountUnknown(ctx, opts.consequence);
  return token;
}

/** The seat of account `token` in `game`; refused when it holds none. */
export function mySeat(game: Game, token: number): Player {
  const seat = game.players.find((p) => p.id === token);
  if (!seat) {
    refuse(`The signed-in war.app account is not a player in game ${game.id}, so nothing was sent.`, 'Check the game id with warapp_my_games.');
  }
  return seat;
}

/** Refuse a seat that is no longer playing (eliminated, booted, surrendered, …). */
export function requirePlaying(game: Game, seat: Player): void {
  if (seat.state !== 'Playing') {
    refuse(`You are no longer playing in game ${game.id} (your state: ${seat.state ?? 'unknown'}).`, 'Check warapp_get_game.');
  }
}

/** Refuse an explicit `player` that is not the signed-in account `token`. */
function requireNamedIsMe(game: Game, token: number, input: string | number | undefined): void {
  if (input === undefined || String(input).trim() === '') return;
  const named = resolvePlayer(game.players, input);
  if (named.id !== token) {
    refuse(
      `${untrustedText(named.name)} is not the signed-in war.app account, so nothing was sent: writes always act as the signed-in account.`,
      'Omit `player` (it defaults to the signed-in account), or sign in to war.app as that player.',
    );
  }
}

/**
 * The signed-in account's seat in `game`, read fresh: refused when the account
 * cannot be read, when an explicit `player` names someone else, when it holds
 * no seat, and (unless `playing: false`) when the seat is no longer playing.
 */
export async function requireMySeat(
  ctx: Pick<LiveContext, 'myInviteToken' | 'hosted'>,
  game: Game,
  opts: { player?: string | number | undefined; playing?: boolean } = {},
): Promise<Player> {
  const token = await requireMe(ctx);
  requireNamedIsMe(game, token, opts.player);
  const seat = mySeat(game, token);
  if (opts.playing ?? true) requirePlaying(game, seat);
  return seat;
}

/**
 * One write's send and read-back; see {@link sendAndVerify}. Each outcome's
 * result type is its own (`U`nanswered, u`N`readable, `C`lassified).
 */
export interface SendAndVerify<A, U, N, C> {
  /** The request. A {@link WarappServerError} is war.app refusing it: nothing changed. */
  send: () => Promise<void>;
  /** A refusal: the error to throw instead (default: the refusal itself), or `'ignore'` to read back as if accepted. */
  refused?: (e: WarappServerError) => Error | 'ignore' | undefined;
  /** war.app did not answer (`failure`: what went wrong): the `unknown` result. Nothing is read back. */
  unanswered: (failure: string) => U;
  /** Read the effect back from game state. */
  readBack: () => Promise<A>;
  /** The read-back failed: an `unconfirmed` result (or the tool's equivalent). */
  unreadable: (failure: string, ignored: WarappServerError | undefined) => N;
  /** What was read back, classified. `ignored`: the refusal `refused` chose to ignore. */
  classify: (after: A, ignored: WarappServerError | undefined) => C | Promise<C>;
}

/**
 * Send a write, then read its effect back: a refusal from war.app throws
 * (nothing changed); no answer is `unanswered` (it may have gone through, so
 * nothing is read back and nothing is resent); otherwise the read-back is
 * classified, and a failed read-back is `unreadable`, never a success.
 */
export async function sendAndVerify<A, U, N, C>(spec: SendAndVerify<A, U, N, C>): Promise<U | N | C> {
  let ignored: WarappServerError | undefined;
  refuseIfCancelled();
  try {
    await spec.send();
  } catch (e) {
    // #272: a failure before the request left (no email, the bridge not ready) changed nothing.
    if (notSent(e)) {
      throw new McpToolError(`The request was not sent (${failureText(e)}), so nothing changed.`, {
        kind: 'unknown',
        hint:
          e instanceof McpToolError && e.hint
            ? e.hint
            : 'Fix what stopped it (a signed-in war.app tab open and paired, or the configured email), then confirm the action again.',
      });
    }
    if (!(e instanceof WarappServerError)) return spec.unanswered(failureText(e));
    const decided = spec.refused?.(e);
    if (decided !== 'ignore') throw decided ?? e;
    ignored = e;
  }
  let after: A;
  try {
    after = await spec.readBack();
  } catch (e) {
    return spec.unreadable(failureText(e), ignored);
  }
  return await spec.classify(after, ignored);
}

/** Rethrow a refusal in the client's own wording, when `wordings` has one for its code. */
export function worded(wordings: Readonly<Record<number, string>>): (e: WarappServerError) => Error | undefined {
  return (e) => {
    const wording = wordings[e.code];
    return wording ? new WarappServerError(e.code, `${wording} (war.app error ${e.code})`) : undefined;
  };
}

/**
 * Register a confirm-gated write (mcp-utils' `defineWrite` / `registerWrite`)
 * with its `title` and `_meta` (passed to `registerWrite` as its `_meta` option), answered compact inside the untrusted envelope
 * and never batched, unless the definition says otherwise.
 */
export function defineGatedWrite<Schema extends z.ZodObject, State, Result>(
  server: McpServer,
  config: { title: string; _meta: Record<string, unknown> },
  def: WriteDefinition<Schema, State, Result>,
): void {
  const render = def.render ?? ((r: Result) => respond(undefined, ['compact'], () => r));
  withToolConfig(server, { title: config.title }, () =>
    registerWrite(
      settlingServer(server),
      defineWrite<Schema, State, Result>({
        render,
        batchable: false,
        ...cancellable(def),
        _meta: config._meta,
      }),
    ),
  );
}

/**
 * A write whose plan finds the state it would make already there (#close-out: a game already closed out). Thrown by
 * {@link settled} from `plan`; the tool answers `result` as an ordinary result: no preview, no token, nothing sent.
 * Only for a request that would change nothing: the gate stays on every send.
 */
class SettledWrite extends Error {
  constructor(readonly result: unknown) {
    super('settled');
  }
}

/** From a gated write's `plan`: what it asks is already so, so answer `result` (a non-error) and send nothing. */
export function settled(result: unknown): never {
  throw new SettledWrite(result);
}

/**
 * `server`, with the handler each registration passes answering a {@link SettledWrite} as its result, and running as a
 * {@link runWriteCall} scope (the tool, and whether the call carries a confirmToken).
 */
function settlingServer(server: McpServer): McpServer {
  return new Proxy(server, {
    get(target, prop, receiver) {
      if (prop !== 'registerTool') return Reflect.get(target, prop, receiver) as unknown;
      const original = Reflect.get(target, prop, receiver) as (...args: unknown[]) => unknown;
      return (name: unknown, config: unknown, handler: (...a: unknown[]) => unknown) =>
        original.call(target, name, config, async (...a: unknown[]) => {
          const input = a[0];
          const byToken = typeof input === 'object' && input !== null && typeof (input as { confirmToken?: unknown }).confirmToken === 'string';
          try {
            return await runWriteCall({ tool: String(name), byToken }, () => handler(...a));
          } catch (e) {
            if (e instanceof SettledWrite) return respond(undefined, ['compact'], () => e.result);
            throw e;
          } finally {
            // #875 item 3: whatever this write did (a surrender, an acceptance, a vote), no remembered details read stands.
            dropSurrenderMemos();
          }
        });
    },
  });
}

/**
 * Register a write that runs WITHOUT the confirm step: one call plans and executes, with no preview,
 * no `confirmToken` and no elicitation. Owner decision 2026-12-03 (#791 item 10), for exactly
 * `warapp_mark_chat_read` and `warapp_dismiss_notification`: they change only the account's own read
 * marks, reach no other player, and the play loop calls them every tick, where the preview doubled the
 * calls. Every other write stays on {@link defineGatedWrite}; widening this is the owner's call
 * (tests/packaging.test.ts pins the list).
 *
 * The definition is the gated shape, so the safety the gate did not provide stays: `plan` still reads
 * the signed-in account fresh and refuses when it cannot (requireMe / accountUnknown), `execute` still
 * checks that account again (requireApprovedAccount) and reports `outcome` and `status` as before. The
 * plan's `gate` (the preview) is not shown. It is mcp-utils' `defineWrite({ gate: false })`, kept out of batches.
 */
export function defineUngatedWrite<Schema extends z.ZodObject, State, Result>(
  server: McpServer,
  config: { title: string; _meta: Record<string, unknown> },
  def: Pick<WriteDefinition<Schema, State, Result>, 'name' | 'description' | 'inputSchema' | 'annotations' | 'plan' | 'execute'>,
): void {
  withToolConfig(server, { title: config.title }, () =>
    registerWrite(
      server,
      defineWrite<Schema, State, Result>({
        ...cancellable(def),
        _meta: config._meta,
        gate: false,
        batchable: false,
        render: (result) => respond(undefined, ['compact'], () => result),
      }),
    ),
  );
}
