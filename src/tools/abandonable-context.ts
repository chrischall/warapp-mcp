// A context whose war.app reads stop with a signal: the turn queue's timeouts (#829) and background jobs (#1048).
import type { LiveContext } from './live-context.js';

/** What an abandoned plan's war.app reads throw. */
class QueueAbandoned extends Error {
  constructor() {
    super('stopped: the turn queue or the background job gave up on this work');
  }
}

/**
 * `ctx` whose war.app reads — GameFeed (`client`), the web client (`rpc`), pages, the account and the bundle — refuse
 * once `signal` is aborted, so work the turn queue or a cancelled background job (#1048) abandoned starts no new request (#829 item 10). Everything else (the data
 * directory, the gates) is the same. A request already sent still finishes.
 */
export function abandonableContext(ctx: LiveContext, signal: AbortSignal): LiveContext {
  const refuse = () => Promise.reject(new QueueAbandoned());
  const guard = <T extends object>(target: T, methods: readonly string[]): T =>
    new Proxy(target, {
      get(t, prop) {
        const v: unknown = Reflect.get(t, prop, t);
        if (typeof v !== 'function') return v;
        const fn = v as (...a: unknown[]) => unknown;
        if (typeof prop === 'string' && methods.includes(prop)) return (...a: unknown[]) => (signal.aborted ? refuse() : fn.apply(t, a));
        return fn.bind(t);
      },
    });
  const gate =
    <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
    (...a: A): Promise<R> =>
      signal.aborted ? refuse() : fn(...a);
  return {
    ...ctx,
    origin: ctx.origin ?? ctx,
    client: guard(ctx.client, ['getGame', 'getGameIds', 'probeAuth', 'keepModeTerritories']),
    rpc: guard(ctx.rpc, ['call']),
    fetchPage: gate(ctx.fetchPage),
    bundle: gate(ctx.bundle),
    myInviteToken: gate(ctx.myInviteToken),
    myInGameId: gate(ctx.myInGameId),
    myIdentity: gate(ctx.myIdentity),
  };
}
