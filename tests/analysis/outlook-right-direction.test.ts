// The "right direction" tally beside the strict outlook grade (owner decision 2026-12-02, after #755 made the
// strict grade read each turn on its own): a logged reading points the same way as the truth. Pure.
import { describe, expect, it } from 'vitest';
import { outlookRightDirection } from '../../src/analysis/decision-truth.js';
import type { OutlookReading } from '../../src/analysis/outlook.js';

const both = (logged: OutlookReading | null, truth: OutlookReading | null) => ({
  strict: logged !== null && truth !== null ? logged === truth : null,
  direction: outlookRightDirection(logged, truth),
});

describe('outlookRightDirection', () => {
  it('losing logged against an even state leaning behind: direction right, strict miss', () => {
    expect(both('losing', 'behind')).toEqual({ strict: false, direction: true });
  });

  it('even leaning behind logged against losing: direction right, strict miss', () => {
    expect(both('behind', 'losing')).toEqual({ strict: false, direction: true });
  });

  it('winning against an even state leaning ahead, either way round: direction right, strict miss', () => {
    expect(both('winning', 'ahead')).toEqual({ strict: false, direction: true });
    expect(both('ahead', 'winning')).toEqual({ strict: false, direction: true });
  });

  it('even with no lean points nowhere: against even leaning behind it is a strict miss and a direction miss', () => {
    expect(both('even', 'behind')).toEqual({ strict: false, direction: false });
    expect(both('behind', 'even')).toEqual({ strict: false, direction: false });
    expect(both('even', 'ahead')).toEqual({ strict: false, direction: false });
  });

  it('the opposite side is a direction miss', () => {
    expect(both('winning', 'losing')).toEqual({ strict: false, direction: false });
    expect(both('ahead', 'behind')).toEqual({ strict: false, direction: false });
    expect(both('behind', 'winning')).toEqual({ strict: false, direction: false });
  });

  it('an unknown lean logged is never right-direction, whatever the truth', () => {
    for (const truth of ['winning', 'ahead', 'even', 'behind', 'losing', 'stalemate'] as const)
      expect(outlookRightDirection('unknown', truth)).toBe(false);
  });

  it('an unknown lean against an unknown truth is a strict match, and a strict match counts as right-direction', () => {
    expect(both('unknown', 'unknown')).toEqual({ strict: true, direction: true });
  });

  it('no reading logged, or no truth: no verdict, as the strict grade', () => {
    expect(both(null, 'losing')).toEqual({ strict: null, direction: null });
    expect(both('losing', null)).toEqual({ strict: null, direction: null });
  });

  it('a strict match is always right-direction', () => {
    for (const r of ['winning', 'ahead', 'even', 'behind', 'losing', 'stalemate'] as const) expect(both(r, r)).toEqual({ strict: true, direction: true });
  });

  it('stalemate has no side: right only against itself', () => {
    expect(both('stalemate', 'even')).toEqual({ strict: false, direction: false });
    expect(both('stalemate', 'losing')).toEqual({ strict: false, direction: false });
  });
});
