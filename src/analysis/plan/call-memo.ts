// A memo that lives for one call: the planner makes many passes over one input, and each pass asked for the same
// pure answers again. Kept by the identity of the arguments and dropped when the call returns, so nothing a caller
// changes in place between two calls is ever read from it.

export interface CallMemo<R> {
  /**
   * Run `run` with a fresh memo, dropped when it returns or throws. A call inside a call gets its own, and the outer
   * one's answers are put back after it.
   */
  during<T>(run: () => T): T;
  /**
   * Inside {@link during}: `make()`'s answer for these arguments, made once (the arguments compared one by one with
   * `===`, so an equal but different object is another key, and NaN never matches). Outside: made every time.
   * The answer is shared by every asker in the call: it must not be changed.
   */
  of(args: readonly unknown[], make: () => R): R;
}

export function callMemo<R>(): CallMemo<R> {
  let kept: { args: readonly unknown[]; answer: R }[] | undefined;
  return {
    during(run) {
      const outer = kept;
      kept = [];
      try {
        return run();
      } finally {
        kept = outer;
      }
    },
    of(args, make) {
      if (!kept) return make();
      const hit = kept.find((k) => k.args.length === args.length && k.args.every((a, i) => a === args[i]));
      if (hit) return hit.answer;
      const answer = make();
      kept.push({ args: [...args], answer });
      return answer;
    },
  };
}
