// Commit pace (data audit 2026-12-01): minutes into the turn each seat was first seen committed, in the decision log.
import { describe, expect, it } from 'vitest';
import { commitPace, MAX_COMMIT_TURNS } from '../src/decision-log.js';

const seat = (id: number, committed: boolean, isAI = false) => ({ id, isAI, humanTurnedIntoAI: false, hasCommittedOrders: committed });
const start = Date.UTC(2026, 11, 1, 12, 0);

describe('commitPace', () => {
  it('records the minutes into the turn at the first read that sees a seat committed, never again that turn', () => {
    const a = commitPace(undefined, [seat(1, true), seat(2, false), seat(3, true, true)], 5, start, start + 90 * 60_000);
    expect(a).toEqual({ '1': { '5': 90 } });
    const b = commitPace(a, [seat(1, true), seat(2, true)], 5, start, start + 200 * 60_000);
    expect(b).toEqual({ '1': { '5': 90 }, '2': { '5': 200 } });
    // Nothing new: the same object (no write).
    expect(commitPace(b, [seat(1, true)], 5, start, start + 300 * 60_000)).toBe(b);
    // No turn start known, or a clock before it: nothing kept.
    expect(commitPace(undefined, [seat(1, true)], 5, undefined, start)).toBeUndefined();
    expect(commitPace(undefined, [seat(1, true)], 5, start, start - 1)).toBeUndefined();
  });

  it('keeps the newest turns per seat', () => {
    let c: Record<string, Record<string, number>> | undefined;
    for (let t = 1; t <= MAX_COMMIT_TURNS + 5; t++) c = commitPace(c, [seat(1, true)], t, start, start + t * 60_000);
    const turns = Object.keys(c!['1']!).map(Number);
    expect(turns).toHaveLength(MAX_COMMIT_TURNS);
    expect(Math.min(...turns)).toBe(6);
  });
});
