import { describe, expect, it } from 'vitest';
import { callMemo } from '../../src/analysis/plan/call-memo.js';

describe('callMemo', () => {
  it('makes an answer once per arguments inside a call, and every time outside one', () => {
    const memo = callMemo<{ n: number }>();
    let made = 0;
    const make = () => ({ n: ++made });
    const a = { board: 1 };
    const b = { board: 1 };
    // Outside a call nothing is kept.
    expect(memo.of([a, 5], make)).not.toBe(memo.of([a, 5], make));
    expect(made).toBe(2);
    memo.during(() => {
      const first = memo.of([a, 5, undefined], make);
      expect(memo.of([a, 5, undefined], make)).toBe(first);
      // Compared by identity, one by one: an equal object, another number, a missing value, another length.
      expect(memo.of([b, 5, undefined], make)).not.toBe(first);
      expect(memo.of([a, 6, undefined], make)).not.toBe(first);
      expect(memo.of([a, 5, null], make)).not.toBe(first);
      expect(memo.of([a, 5], make)).not.toBe(first);
      expect(memo.of([a, 5, undefined], make)).toBe(first);
      expect(made).toBe(7);
    });
    // The call is over: made again.
    memo.during(() => expect(memo.of([a, 5, undefined], make).n).toBe(8));
  });

  it('never matches NaN, so a broken figure is worked out again', () => {
    const memo = callMemo<number>();
    let made = 0;
    memo.during(() => {
      memo.of([Number.NaN], () => ++made);
      memo.of([Number.NaN], () => ++made);
    });
    expect(made).toBe(2);
  });

  it('gives a call inside a call its own answers, and puts the outer ones back, a throw included', () => {
    const memo = callMemo<string>();
    const key = [{}] as const;
    memo.during(() => {
      expect(memo.of(key, () => 'outer')).toBe('outer');
      memo.during(() => expect(memo.of(key, () => 'inner')).toBe('inner'));
      expect(() =>
        memo.during(() => {
          memo.of(key, () => 'thrown');
          throw new Error('stop');
        }),
      ).toThrow('stop');
      expect(memo.of(key, () => 'again')).toBe('outer');
    });
    expect(memo.of(key, () => 'after')).toBe('after');
  });
});
