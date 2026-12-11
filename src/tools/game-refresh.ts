// The web client's GameRefresh (40) as the tools ask it: the details only (`requestGameDetails`) or the chat only
// (`requestGameChat`). One read-only tool
// call can need the details several times (a mod game's plan: the pending-surrender check, Diplomacy 2 and the mods
// view), so within a call scope (`inCallScope`) the details of a game are asked once and every reader decodes its own
// copy of that reply. The memo lives only while the call runs: a call ends, its memo is dropped, and the next call asks
// again. Only read-only tools open a scope (warapp_plan_turn, warapp_check_plan): a write's plan and execute steps, and
// its read-back, always read fresh.

import { AsyncLocalStorage } from 'node:async_hooks';
import type { ReplyEnvelope } from '../protocol/codec.js';
import { Method, writeGameRefreshParams } from '../protocol/methods.js';
import type { LiveContext } from './live-context.js';

/** One call's memo: the requests in flight or answered, by key. Closed (and emptied) when the call ends. */
interface CallScope {
  open: boolean;
  reads: Map<string, Promise<ReplyEnvelope>>;
}

const scope = new AsyncLocalStorage<CallScope>();

/**
 * Run one tool call's work with its own read memo. Nested scopes are separate (each plan of warapp_turn_queue gets its
 * own). Anything still running after `fn` settles (a read the call let go) no longer sees the memo.
 */
export async function inCallScope<T>(fn: () => Promise<T>): Promise<T> {
  const s: CallScope = { open: true, reads: new Map() };
  try {
    return await scope.run(s, fn);
  } finally {
    s.open = false;
    s.reads.clear();
  }
}

/** `fn` as a tool handler whose every call runs in its own {@link inCallScope}. */
export const callScoped =
  <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
  (...a: A): Promise<R> =>
    inCallScope(() => fn(...a));

/**
 * Run `fn` outside any call scope: what it reads is never shared through the memo. For a write's plan run from a
 * read-only tool (warapp_check_plan's `prepare_submit`): a write always reads fresh.
 */
export function outsideCallScope<T>(fn: () => Promise<T>): Promise<T> {
  return scope.exit(fn);
}

/** Whether a call scope is open here (tests: a write's plan and execute must never run in one). */
export const inOpenCallScope = (): boolean => scope.getStore()?.open === true;

/** The reply, from this call's memo when one is open (a failure is shared too: the call asks once). */
function memo(key: string, ask: () => Promise<ReplyEnvelope>): Promise<ReplyEnvelope> {
  const s = scope.getStore();
  if (!s?.open) return ask();
  let p = s.reads.get(key);
  if (!p) {
    p = ask();
    s.reads.set(key, p);
  }
  return p;
}

/** A reply whose body a reader may consume: its own reader over the same bytes. */
const ownCopy = (env: ReplyEnvelope): ReplyEnvelope => ({ ...env, body: env.body.fork() });

/**
 * The game details: one GameRefresh asked for the details only (no chat). `lobby` as the client sends it for a game
 * still filling its seats. Within a call scope, asked once per game and flag. Throws on a failed request.
 */
export async function requestGameDetails(ctx: Pick<LiveContext, 'rpc'>, gameId: number, opts: { lobby?: boolean } = {}): Promise<ReplyEnvelope> {
  const lobby = opts.lobby ?? false;
  const env = await memo(`details:${gameId}:${lobby}`, () =>
    ctx.rpc.call('GameRefresh', Method.GameRefresh, (w) => writeGameRefreshParams(w, { gameId, chat: false, nonChat: true, lobby })),
  );
  return ownCopy(env);
}

/**
 * The game's chat: one GameRefresh asked for the chat only (no details). `lobby` as the client sends it for a game still
 * filling its seats. Never memoized: every chat read asks. Throws on a failed request.
 */
export function requestGameChat(
  ctx: Pick<LiveContext, 'rpc'>,
  gameId: number,
  opts: { lobby?: boolean; reactionsSince?: string; groupViews?: ReadonlyMap<number, string> } = {},
): Promise<ReplyEnvelope> {
  const { reactionsSince, groupViews } = opts;
  return ctx.rpc.call('GameRefresh', Method.GameRefresh, (w) =>
    writeGameRefreshParams(w, {
      gameId,
      chat: true,
      nonChat: false,
      lobby: opts.lobby ?? false,
      ...(reactionsSince === undefined ? {} : { reactionsSince }),
      ...(groupViews === undefined ? {} : { groupViews }),
    }),
  );
}

/**
 * #1041: the reactions version a client that has received none sends (the client always sends its last one; a fresh
 * client's is 0), so war.app sends the reactions dict from the start. Read from the client bundle, UNVERIFIED live.
 */
export const REACTIONS_FROM_START = '0';
