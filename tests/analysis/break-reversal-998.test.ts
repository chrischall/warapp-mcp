// #998: a break of mine the partner approved after the fact goes back to the status it ended, with an audit entry;
// the player record takes the break back (never below 0), and the ledger file keeps the reversal.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addCounts, recordDelta, ZERO_COUNTS } from '../../src/analysis/player-record.js';
import { agreementState, newAgreement, reverseBreak, transitionAgreement, type Agreement } from '../../src/analysis/relations.js';
import { emptyLedger, readLedger, writeLedger } from '../../src/relations-store.js';

const step = (a: Agreement, status: Agreement['status'], turn: number): Agreement => {
  const r = transitionAgreement(a, status, turn);
  if ('refused' in r) throw new Error(r.refused);
  return r.agreement;
};
const terms = { scope: 'all' as const, noticeTurns: 1 };

describe('reverseBreak', () => {
  it('restores agreed, drops endedTurn and retaliated, and keeps the audit', () => {
    const broken = { ...step(newAgreement('a1', 20, 'agreed', 2, terms), 'broken-by-me', 5), retaliated: true };
    const r = reverseBreak(broken, 6, 10, 'fine');
    expect('agreement' in r).toBe(true);
    const a = (r as { agreement: Agreement }).agreement;
    expect(a).toMatchObject({ status: 'agreed', agreedTurn: 2, reversals: [{ turn: 6, breakTurn: 5, restored: 'agreed', note: 'fine' }] });
    expect(a.endedTurn).toBeUndefined();
    expect(a.retaliated).toBeUndefined();
    expect(a.history.at(-1)).toEqual({ turn: 6, status: 'agreed' });
  });

  it('restores the notice the break ended, and refuses anything but broken-by-me', () => {
    const inNotice = step(step(newAgreement('a1', 20, 'agreed', 2, terms), 'notice-by-me', 3), 'broken-by-me', 4);
    expect((reverseBreak(inNotice, 4, 10) as { agreement: Agreement }).agreement.status).toBe('notice-by-me');
    const theirs = step(newAgreement('a1', 20, 'agreed', 2, terms), 'broken-by-them', 4);
    expect(reverseBreak(theirs, 5, 10)).toEqual({ refused: expect.stringMatching(/only a break of yours/) });
  });
});

describe('a notice restored after its window', () => {
  it('still runs out from its own notice turn: over on the next read, never left in notice', () => {
    const players = [10, 20, 30].map((id) => ({ id, state: 'Playing' }));
    const terms1 = { scope: 'all' as const, noticeTurns: 2 };
    const inNotice = step(newAgreement('a1', 20, 'agreed', 2, terms1), 'notice-by-them', 3);
    const broken = step(inNotice, 'broken-by-me', 4);
    const back = (reverseBreak(broken, 9, 10) as { agreement: Agreement }).agreement;
    expect(back).toMatchObject({ status: 'notice-by-them', noticeTurn: 3 });
    expect(agreementState(back, 4, players as never)).toEqual({ phase: 'notice', endsTurn: 5 });
    expect(agreementState(back, 9, players as never)).toEqual({ phase: 'over', reason: 'notice-served' });
  });
});

describe('the player record', () => {
  it('takes the break back once, and never counts below 0', () => {
    const broken = step(newAgreement('a1', 20, 'agreed', 2, terms), 'broken-by-me', 5);
    const back = (reverseBreak(broken, 6, 10) as { agreement: Agreement }).agreement;
    expect(recordDelta(broken, back).brokenByMe).toBe(-1);
    expect(recordDelta(back, back).brokenByMe).toBe(0);
    expect(addCounts({ ...ZERO_COUNTS }, { ...ZERO_COUNTS, brokenByMe: -1 }).brokenByMe).toBe(0);
  });
});

describe('the ledger file', () => {
  it('keeps a reversal through a write and a read; an unusable one is dropped', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rev-998-'));
    const broken = step(newAgreement('a1', 20, 'agreed', 2, terms), 'broken-by-me', 5);
    const back = (reverseBreak(broken, 6, 10, 'ok') as { agreement: Agreement }).agreement;
    const bad = { ...back, id: 'a2', reversals: [{ turn: 'x' }] } as unknown as Agreement;
    expect(await writeLedger(dir, { ...emptyLedger(1, 10), agreements: [back, bad] })).toBe(true);
    const read = await readLedger(dir, 1, 10);
    expect(read!.agreements[0]!.reversals).toEqual([{ turn: 6, breakTurn: 5, restored: 'agreed', note: 'ok' }]);
    expect(read!.agreements[1]!.reversals).toBeUndefined();
  });
});
