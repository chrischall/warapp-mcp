// The diplomacy board's view of promises that run past this turn: a card play (pending, due, kept, lapsed) and a
// territory exception's leave count. Synthetic ids only.
import { describe, expect, it } from 'vitest';
import type { CommitmentWarning, RecordedCommitment } from '../../src/analysis/commitments.js';
import { dueThisTurn, LAPSED_SHOWN_TURNS, orderChecks, type DueItem } from '../../src/analysis/diplomacy-board.js';
import { newAgreement, transitionAgreement, withExceptions, type Agreement } from '../../src/analysis/relations.js';

const ME = 10;
const P = 20;
const Q = 30;
const players = [ME, P, Q, 40].map((id) => ({ id, state: 'Playing' }));
const agreed = (): Agreement =>
  (transitionAgreement(newAgreement('a1', P, 'proposed-by-me', 2, { scope: 'all', noticeTurns: 1 }), 'agreed', 3) as { agreement: Agreement }).agreement;
const card = (c: Partial<Extract<RecordedCommitment, { kind: 'card-play' }>> = {}): RecordedCommitment => ({
  id: 'c1', sentTurn: 4, kind: 'card-play', card: 'Sanctions', with: P, players: [Q], due: 'when-complete', ...c,
});

describe('dueThisTurn: card promises', () => {
  it('lists a pending card promise with whether I hold the card, unknown without a hand', () => {
    expect(dueThisTurn({ truces: [], commitments: [card()], coordination: undefined, turn: 5, players })).toEqual([
      { kind: 'card-play', commitment: 'c1', card: 'Sanctions', with: P, players: [Q], held: null },
    ]);
    expect(dueThisTurn({ truces: [], commitments: [card({ due: { byTurn: 6 } })], coordination: undefined, turn: 5, players, held: ['Sanctions'] })).toEqual([
      { kind: 'card-play', commitment: 'c1', card: 'Sanctions', with: P, players: [Q], held: true, byTurn: 6 },
    ]);
  });

  it('a lapsed one shows for a while, then goes; a fulfilled one never shows', () => {
    const c = card({ due: { byTurn: 6 }, among: [P, Q], players: undefined });
    expect(dueThisTurn({ truces: [], commitments: [c], coordination: undefined, turn: 7, players, held: [] })).toEqual([
      { kind: 'card-play', commitment: 'c1', card: 'Sanctions', with: P, among: [P, Q], held: false, byTurn: 6, lapsed: true },
    ]);
    expect(dueThisTurn({ truces: [], commitments: [c], coordination: undefined, turn: 6 + LAPSED_SHOWN_TURNS + 1, players })).toEqual([]);
    expect(dueThisTurn({ truces: [], commitments: [card({ fulfilledTurn: 4 })], coordination: undefined, turn: 5, players })).toEqual([]);
  });

  it('an exception carries its leave and the commitment that promised it', () => {
    const a = withExceptions(agreed(), [{ direction: 'theirs', territories: [4], fromTurn: 5, toTurn: 6, recordedTurn: 5, leave: 2 }]);
    const link: RecordedCommitment = { id: 'c2', sentTurn: 5, kind: 'exception', agreement: 'a1', with: P, exception: 'e1' };
    const due = dueThisTurn({ truces: [a], commitments: [link], coordination: undefined, turn: 5, players });
    expect(due.find((d) => d.kind === 'exception')).toEqual({
      kind: 'exception', agreement: 'a1', id: 'e1', with: P, direction: 'theirs', territories: [4], toTurn: 6, leave: 2, commitment: 'c2',
    });
  });
});

describe('orderChecks: card promises and exceptions', () => {
  const item = (over: Partial<Extract<DueItem, { kind: 'card-play' }>> = {}): DueItem => ({ kind: 'card-play', commitment: 'c1', card: 'Sanctions', with: P, players: [Q], held: true, ...over });
  const checks = (due: DueItem[], o: { cardPlays?: { card: string; players: number[] }[]; warnings?: CommitmentWarning[]; turn?: number } = {}) =>
    orderChecks({ turn: o.turn ?? 5, due, moves: [], breaks: [], warnings: o.warnings ?? [], statements: [], ...(o.cardPlays ? { cardPlays: o.cardPlays } : {}) });

  it('honours when played on a promised target, missing when held and due, pending when not yet held or not yet due', () => {
    expect(checks([item()], { cardPlays: [{ card: 'Sanctions', players: [Q] }] })).toEqual([{ item: 'c1', verdict: 'honours' }]);
    expect(checks([item()], { cardPlays: [{ card: 'Sanctions', players: [P] }] })).toEqual([{ item: 'c1', verdict: 'missing' }]);
    expect(checks([item({ held: false })], { cardPlays: [] })).toEqual([{ item: 'c1', verdict: 'pending' }]);
    expect(checks([item({ byTurn: 7 })], { cardPlays: [] })).toEqual([{ item: 'c1', verdict: 'pending' }]);
    expect(checks([item({ byTurn: 5 })], { cardPlays: [] })).toEqual([{ item: 'c1', verdict: 'missing' }]);
    expect(checks([item({ held: null })], { cardPlays: [] })).toEqual([{ item: 'c1', verdict: 'unchecked' }]);
    expect(checks([item()])).toEqual([{ item: 'c1', verdict: 'unchecked' }]);
  });

  it('lapsed stays lapsed', () => {
    expect(checks([item({ byTurn: 4, lapsed: true })], { cardPlays: [] })).toEqual([{ item: 'c1', verdict: 'lapsed' }]);
  });

  it('an exception I promised: honours, or breaks by its warning; one not promised in chat is not checked', () => {
    const ex: DueItem = { kind: 'exception', agreement: 'a1', id: 'e1', with: P, direction: 'theirs', territories: [4], toTurn: 6, leave: 2, commitment: 'c2' };
    expect(checks([ex])).toEqual([{ item: 'c2', verdict: 'honours' }]);
    const w: CommitmentWarning = { commitment: 'c2', kind: 'exception', with: P, moves: [{ index: 1, from: 4, to: 3 }], text: 'x' };
    expect(checks([ex], { warnings: [w] })).toEqual([{ item: 'c2', verdict: 'breaks', orders: [2] }]);
    expect(checks([ex], { warnings: [{ ...w, unchecked: true }] })).toEqual([{ item: 'c2', verdict: 'unchecked', orders: [2] }]);
    const { commitment: _c, ...plain } = ex as Extract<DueItem, { kind: 'exception' }>;
    expect(checks([plain])).toEqual([]);
  });
});
