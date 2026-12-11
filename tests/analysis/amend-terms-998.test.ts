// #998 item 2: a live agreement's terms amended on the owner's word, dated: the turns before the amendment keep being
// judged by the terms then in force, this turn on by the new ones.
import { describe, expect, it } from 'vitest';
import { buildGraph } from '../../src/analysis/graph.js';
import type { TurnBoard } from '../../src/analysis/opponents.js';
import { amendTerms, breachWatch, MAX_AMENDMENTS, newAgreement, termsOn, transitionAgreement, type Agreement, type AgreementTerms } from '../../src/analysis/relations.js';
import { emptyLedger, readLedger, writeLedger } from '../../src/relations-store.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { board, mine, neutral, tinyMap } from './helpers.js';

const graph = buildGraph(tinyMap());
const ME = 10;
const P = 20;
const theirs = (id: number, armies: number) => mine(id, armies, P);
const terms = (over: Partial<AgreementTerms> = {}): AgreementTerms => ({ scope: 'all', noticeTurns: 1, ...over });
const agreed = (over: Partial<AgreementTerms> = {}): Agreement => newAgreement('a1', P, 'agreed', 3, terms(over));
const amended = (a: Agreement, t: AgreementTerms, turn: number, note?: string): Agreement => {
  const r = amendTerms(a, t, turn, note);
  if ('refused' in r) throw new Error(r.refused);
  return r.agreement;
};
/** Me on 1–4, the partner on 5 and 6, 7 neutral; `took4` gives 4 to the partner. */
const at = (turn: number, took4 = false): TurnBoard => ({
  turn,
  board: board([mine(1, 3), mine(2, 3), mine(3, 3), took4 ? theirs(4, 3) : mine(4, 5), theirs(5, 4), theirs(6, 2), neutral(7, 2)]),
});

describe('amendTerms', () => {
  it('replaces the terms from its turn on and keeps the old ones dated, with the note', () => {
    const a = amended(agreed(), terms({ scope: { territories: [1, 2] }, borderCap: 5 }), 6, 'Player 20 asked');
    expect(a.terms).toEqual(terms({ scope: { territories: [1, 2] }, borderCap: 5 }));
    expect(a.amendments).toEqual([{ turn: 6, previous: terms(), note: 'Player 20 asked' }]);
    expect(termsOn(a, 5)).toEqual(terms());
    expect(termsOn(a, 6)).toEqual(a.terms);
    expect(a.status).toBe('agreed');
    expect(a.history).toEqual(agreed().history);
  });

  it('reads each turn by the amendment in force then, over several', () => {
    let a = amended(agreed(), terms({ borderCap: 5 }), 5);
    a = amended(a, terms({ borderCap: 8 }), 7);
    expect([4, 5, 6, 7, 9].map((t) => termsOn(a, t).borderCap)).toEqual([undefined, 5, 5, 8, 8]);
  });

  it('keeps the newest MAX_AMENDMENTS', () => {
    let a = agreed();
    for (let i = 1; i <= MAX_AMENDMENTS + 2; i++) a = amended(a, terms({ borderCap: i }), 3 + i);
    expect(a.amendments).toHaveLength(MAX_AMENDMENTS);
  });

  it('refuses a proposal, a terminal status, no change, who it is about, a past last turn, and the notice length while one runs', () => {
    const proposed = newAgreement('a1', P, 'proposed-by-me', 3, terms());
    expect(amendTerms(proposed, terms({ borderCap: 2 }), 4)).toEqual({ refused: expect.stringMatching(/only an agreed truce or one in notice/) });
    const ended = (transitionAgreement(agreed(), 'ended', 5) as { agreement: Agreement }).agreement;
    expect(amendTerms(ended, terms({ borderCap: 2 }), 6)).toEqual({ refused: expect.stringMatching(/ended/) });
    expect(amendTerms(agreed(), terms(), 4)).toEqual({ refused: expect.stringMatching(/already has/) });
    expect(amendTerms(agreed(), terms({ against: 30 }), 4)).toEqual({ refused: expect.stringMatching(/not who it is about/) });
    expect(amendTerms(agreed(), terms({ untilTurn: 3 }), 4)).toEqual({ refused: expect.stringMatching(/before this turn/) });
    const notice = (transitionAgreement(agreed(), 'notice-by-them', 5) as { agreement: Agreement }).agreement;
    expect(amendTerms(notice, terms({ noticeTurns: 2 }), 5)).toEqual({ refused: expect.stringMatching(/notice .* already running/) });
    expect('agreement' in amendTerms(notice, terms({ borderCap: 4 }), 5)).toBe(true);
  });
});

describe('breachWatch reads the terms by turn', () => {
  it('a take before an amendment that drops the territory is still a break', () => {
    const a = amended(agreed(), terms({ scope: { territories: [1] } }), 5);
    const flags = breachWatch({ agreement: a, graph, me: ME, boards: [at(3), at(4, true)] });
    expect(flags).toEqual([expect.objectContaining({ kind: 'broken', turn: 3, territories: [4] })]);
  });

  it('a take from the amendment turn on, of a territory it dropped, is no break', () => {
    const a = amended(agreed(), terms({ scope: { territories: [1] } }), 4);
    const flags = breachWatch({ agreement: a, graph, me: ME, boards: [at(3), at(4), at(5, true)] });
    expect(flags.some((f) => f.kind === 'broken')).toBe(false);
  });

  it('a take from the amendment turn on, of a territory it added, is a break', () => {
    const a = amended(newAgreement('a1', P, 'agreed', 3, terms({ scope: { territories: [1] } })), terms(), 4);
    const flags = breachWatch({ agreement: a, graph, me: ME, boards: [at(3), at(4), at(5, true)] });
    expect(flags).toEqual([expect.objectContaining({ kind: 'broken', turn: 4, territories: [4] })]);
  });
});

describe('the ledger file', () => {
  it('keeps the amendments, and reads a file without them as before', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amend-998-'));
    const a = amended(agreed(), terms({ borderCap: 5 }), 6, 'note');
    await writeLedger(dir, { ...emptyLedger(1, ME), agreements: [a, agreed()].map((x, i) => ({ ...x, id: `a${i + 1}` })) });
    const back = (await readLedger(dir, 1, ME))!;
    expect(back.agreements[0]!.amendments).toEqual([{ turn: 6, previous: terms(), note: 'note' }]);
    expect(back.agreements[1]!.amendments).toBeUndefined();
  });
});
