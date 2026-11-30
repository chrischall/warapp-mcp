// A party's notice on a pact of three or more carries the owner's choice for the rest of the truce (`rest`):
// `continue` (the leaver leaves once its notice runs, the others stay bound while two or more remain) or `end` (the
// whole pact ends when that notice runs). Ids are made up.
import { describe, expect, it } from 'vitest';
import { pactState, pactsWithoutMe, pairwiseView } from '../../src/analysis/pacts.js';
import { agreementState, newAgreement, type Agreement, type RelationPlayer } from '../../src/analysis/relations.js';

const ME = 10;
const A = 20;
const B = 30;
const C = 40;
const D = 50;
const pact = (parties: number[], over: Partial<Agreement> = {}): Agreement => ({
  ...newAgreement('p1', parties.filter((p) => p !== ME).sort((x, y) => x - y)[0]!, 'agreed', 3, { scope: 'all', noticeTurns: 1 }),
  parties: [...parties].sort((x, y) => x - y),
  ...over,
});
const players = (): RelationPlayer[] => [ME, A, B, C, D].map((id) => ({ id, state: 'Playing', isAI: false, humanTurnedIntoAI: false }));

describe('pactState: rest', () => {
  it('continue: the leaver leaves once its notice runs, the rest go on', () => {
    const a = pact([ME, A, B], { notices: [{ player: A, turn: 5, rest: 'continue' }] });
    expect(pactState(a, 5, players(), ME)).toMatchObject({ phase: 'active', leaving: [{ player: A, endsTurn: 6 }] });
    expect(pactState(a, 6, players(), ME)).toMatchObject({ phase: 'active', remaining: [ME, B], left: [A] });
  });

  it('end: the whole pact is in notice, and over once that notice has run', () => {
    const a = pact([ME, A, B], { notices: [{ player: A, turn: 5, rest: 'end' }] });
    expect(pactState(a, 5, players(), ME)).toMatchObject({ phase: 'notice', endsTurn: 6, remaining: [ME, A, B], leaving: [{ player: A, endsTurn: 6 }] });
    expect(pactState(a, 6, players(), ME)).toMatchObject({ phase: 'over', reason: 'notice-served' });
  });

  it('end: an earlier continue notice does not hold the end back, and the earlier end wins', () => {
    const terms = { scope: 'all' as const, noticeTurns: 2 };
    const a = pact([ME, A, B, C], { terms, notices: [{ player: A, turn: 5, rest: 'continue' }, { player: B, turn: 6, rest: 'end' }] });
    expect(pactState(a, 7, players(), ME)).toMatchObject({ phase: 'notice', endsTurn: 8, remaining: [ME, B, C], left: [A] });
    expect(pactState(a, 8, players(), ME)).toMatchObject({ phase: 'over', reason: 'notice-served' });
  });

  it('end on a pact between other players: listed until it runs, gone after', () => {
    const a = pact([B, C, D], { source: 'reported', notices: [{ player: D, turn: 5, rest: 'end' }] });
    expect(pactsWithoutMe({ pacts: [a], me: ME, turn: 5, players: players() })).toEqual([{ parties: [B, C, D], source: 'reported', agreement: 'p1', endsTurn: 6 }]);
    expect(pactsWithoutMe({ pacts: [a], me: ME, turn: 6, players: players() })).toEqual([]);
  });

  it('a notice recorded before the choice existed reads as continue', () => {
    const a = pact([ME, A, B], { notices: [{ player: A, turn: 5 }] });
    expect(pactState(a, 6, players(), ME)).toMatchObject({ phase: 'active', remaining: [ME, B] });
  });
});

describe('pairwiseView: rest', () => {
  it("another party's end notice ends my truce with each partner when it runs, without crediting that partner with a notice", () => {
    const a = pact([ME, A, B], { notices: [{ player: A, turn: 5, rest: 'end' }], history: [{ turn: 3, status: 'agreed' }, { turn: 5, status: 'notice-by-them', by: A }] });
    expect(pairwiseView(a, ME, A)).toMatchObject({ status: 'notice-by-them', noticeTurn: 5 });
    const b = pairwiseView(a, ME, B);
    expect(b).toMatchObject({ status: 'agreed', terms: { untilTurn: 5 } });
    expect(agreementState(b, 5, players())).toMatchObject({ phase: 'active' });
    expect(agreementState(b, 6, players())).toMatchObject({ phase: 'over', reason: 'until-turn' });
  });

  it("a party's continue notice leaves the other partners' views alone", () => {
    const a = pact([ME, A, B], { notices: [{ player: A, turn: 5, rest: 'continue' }] });
    expect(pairwiseView(a, ME, B)).toMatchObject({ status: 'agreed' });
    expect(pairwiseView(a, ME, B).terms.untilTurn).toBeUndefined();
  });

  it('an earlier until turn stands', () => {
    const a = pact([ME, A, B], { terms: { scope: 'all', noticeTurns: 1, untilTurn: 4 }, notices: [{ player: A, turn: 3, rest: 'end' }] });
    expect(pairwiseView(a, ME, B).terms.untilTurn).toBe(3);
    const later = pact([ME, A, B], { terms: { scope: 'all', noticeTurns: 3, untilTurn: 4 }, notices: [{ player: A, turn: 3, rest: 'end' }] });
    expect(pairwiseView(later, ME, B).terms.untilTurn).toBe(4);
  });
});
