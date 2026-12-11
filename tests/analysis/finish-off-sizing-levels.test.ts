// #1048 / review of #1061: the finish-off search sizes each pressured target at evenly spaced shares, or skips it. Graded
// sizings are capped at 256 combinations for speed, but the plain choice of attacking each target in full or leaving it
// out keeps the 1024 it always had, so a finish-off on 9 or 10 targets may still leave one out.
import { describe, expect, it } from 'vitest';
import { sizingLevels } from '../../src/analysis/plan/strike.js';

describe('sizingLevels', () => {
  it('keeps full-or-skip for up to 10 targets, and only the full share past that', () => {
    for (const n of [8, 9, 10]) expect(sizingLevels(5, n), `n=${n}`).toBe(2);
    expect(sizingLevels(5, 11)).toBe(1);
    expect(sizingLevels(0, 10)).toBe(2);
    expect(sizingLevels(0, 11)).toBe(1);
  });

  it('grades the shares only while the combinations stay within 256', () => {
    expect(sizingLevels(30, 1)).toBe(32);
    expect(sizingLevels(30, 2)).toBe(16);
    expect(sizingLevels(30, 3)).toBe(6);
    expect(sizingLevels(30, 5)).toBe(3);
    expect(sizingLevels(30, 6)).toBe(2);
    expect(sizingLevels(1, 2)).toBe(3);
  });

  it('never goes below one level', () => {
    expect(sizingLevels(5, 40)).toBe(1);
  });
});
