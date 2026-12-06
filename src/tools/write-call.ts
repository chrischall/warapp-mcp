// Which gated write is running, and whether its call carries a confirmToken (a token confirm: the full-argument call or
// warapp_confirm's replay of it). Set by `defineGatedWrite`'s handler wrapper (src/tools/write-kit.ts) around the whole
// call, read by `requireApprovedAccount` so its refusal names the token only when one was spent, and the turn path only
// for warapp_submit_turn. An ungated write or an elicitation confirm (no token) runs with byToken false or no scope.
import { AsyncLocalStorage } from 'node:async_hooks';

export interface WriteCall {
  /** The tool's name. */
  tool: string;
  /** The call carries a confirmToken. */
  byToken: boolean;
}

const store = new AsyncLocalStorage<WriteCall>();

/** Run `fn` as `call`. */
export const runWriteCall = <T>(call: WriteCall, fn: () => T): T => store.run(call, fn);

/** The gated write running now, if any. */
export const currentWriteCall = (): WriteCall | undefined => store.getStore();
