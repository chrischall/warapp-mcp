// #817: the diplomacy board's pure parts — open proposals, what binds this turn, partner timing statements, allies'
// moves last turn and the check of my orders against them. Synthetic ids only.
import { describe, expect, it } from 'vitest';
import {
  alliesLastTurn,
  dueThisTurn,
  openProposals,
  orderChecks,
  partnerStatements,
  timingsIn,
  type DueItem,
} from '../../src/analysis/diplomacy-board.js';
import type { Coordination } from '../../src/analysis/coordination.js';
import { trucesWithMe } from '../../src/analysis/pacts.js';
import { newAgreement, transitionAgreement, type Agreement } from '../../src/analysis/relations.js';
import type { BoardState, TerritoryState } from '../../src/board.js';

const ME = 10;
const P = 20;
const Q = 30;
const players = [
  { id: ME, state: 'Playing' },
  { id: P, state: 'Playing' },
  { id: Q, state: 'Playing' },
  { id: 40, state: 'Playing' },
];

const t = (territoryId: number, owner: number | 'neutral' | 'fog', armies: number | null = 2): TerritoryState =>
  owner === 'fog'
    ? { territoryId, owner: { kind: 'unknown' }, armies: null, fogLevel: 'Fogged' }
    : owner === 'neutral'
      ? { territoryId, owner: { kind: 'neutral' }, armies }
      : { territoryId, owner: { kind: 'player', playerId: owner }, armies };
const board = (...ts: TerritoryState[]): BoardState => ({ source: 'browser', verified: true, territories: ts });

const agreed = (id: string, partner: number, turn: number, terms: Partial<Agreement['terms']> = {}): Agreement =>
  (transitionAgreement(newAgreement(id, partner, 'proposed-by-me', turn - 1, { scope: 'all', noticeTurns: 1, ...terms }), 'agreed', turn) as { agreement: Agreement })
    .agreement;

describe('timingsIn', () => {
  it('reads move numbers with their bound, first/last, and turns', () => {
    expect(timingsIn('I will leave Tyrosh this turn, move 4 or earlier')).toEqual([
      { kind: 'move', move: 4, bound: 'by' },
      { kind: 'turn', offset: 0 },
    ]);
    expect(timingsIn('attack Mexico next turn')).toEqual([{ kind: 'turn', offset: 1 }]);
    expect(timingsIn('my attack is my last order, after move 3')).toEqual([
      { kind: 'move', move: 3, bound: 'after' },
      { kind: 'move', move: 'last' },
    ]);
    expect(timingsIn('see you on turn 12')).toEqual([{ kind: 'turn', turn: 12 }]);
    expect(timingsIn('hello there')).toEqual([]);
  });
  it('names "first move" once however often a line says it', () => {
    expect(timingsIn('first move, I repeat: my 1st move')).toEqual([{ kind: 'move', move: 1 }]);
  });
  // #829 item 2: "move" and "order" are verbs too; a number of armies is never a move number.
  it('never reads "move"/"order" used as a verb with a number of armies as a move number', () => {
    expect(timingsIn("I'll move 10 armies into Mexico")).toEqual([]);
    expect(timingsIn('order 5 armies to X')).toEqual([]);
    expect(timingsIn('I will move 3 troops there, then order 2 units on')).toEqual([]);
    expect(timingsIn('I move 4 to Peru')).toEqual([]);
    expect(timingsIn('after I move 6 armies in')).toEqual([]);
    expect(timingsIn('on move 5 armies go')).toEqual([]);
  });
  it('reads a move number only in timing phrasing: by/after/on/before move N, move N or earlier/later, move #N', () => {
    expect(timingsIn('I attack on move 3')).toEqual([{ kind: 'move', move: 3 }]);
    expect(timingsIn('out by my move 5')).toEqual([{ kind: 'move', move: 5, bound: 'by' }]);
    expect(timingsIn('before order 2')).toEqual([{ kind: 'move', move: 2, bound: 'before' }]);
    expect(timingsIn('move 6 or later')).toEqual([{ kind: 'move', move: 6, bound: 'after' }]);
    expect(timingsIn('it is move #7')).toEqual([{ kind: 'move', move: 7 }]);
  });
  it('reads ordinals ("2nd move", "my third order") and every timing on a line (#829 item 15)', () => {
    expect(timingsIn('my 2nd move hits Tyrosh')).toEqual([{ kind: 'move', move: 2 }]);
    expect(timingsIn('by my third order I leave')).toEqual([{ kind: 'move', move: 3, bound: 'by' }]);
    expect(timingsIn('after the 4th move')).toEqual([{ kind: 'move', move: 4, bound: 'after' }]);
    // An ordinal with no owner or bound ("a second move") is not a position.
    expect(timingsIn('I need a second move to finish it')).toEqual([]);
    expect(timingsIn('I leave X by move 2 and hit Y on move 5, then my 7th move')).toEqual([
      { kind: 'move', move: 2, bound: 'by' },
      { kind: 'move', move: 5 },
      { kind: 'move', move: 7 },
    ]);
  });

  it('#837 item 6: a move in the past tense is no timing', () => {
    expect(timingsIn('the last move I made was a mistake')).toEqual([]);
    expect(timingsIn('my last move was a mistake')).toEqual([]);
    expect(timingsIn('your 2nd move that you made hurt')).toEqual([]);
    expect(timingsIn('on move 3 I took your land')).toEqual([]);
    expect(timingsIn('on move 3 you made a mess')).toEqual([]);
    // #844 nit: a relative clause set off by commas is still the past.
    expect(timingsIn('my last move, which I made, hit Tyrosh')).toEqual([]);
    expect(timingsIn('my last move , that you made , was wrong')).toEqual([]);
    expect(timingsIn('on move 3, I took your land')).toEqual([]);
    expect(timingsIn('my last move, which I make next, will hit Tyrosh')).toEqual([{ kind: 'move', move: 'last' }]);
    expect(timingsIn('by my last move, I will hit Tyrosh')).toEqual([{ kind: 'move', move: 'last', bound: 'by' }]);
    // Still a timing when it is ahead.
    expect(timingsIn('my last move will hit Tyrosh')).toEqual([{ kind: 'move', move: 'last' }]);
    expect(timingsIn('the last move I make goes there')).toEqual([{ kind: 'move', move: 'last' }]);
  });
});

describe('openProposals (#837 item 4: knownTo)', () => {
  it('carries knownTo when recorded, and nothing when only the parties know', () => {
    const told = { ...newAgreement('a1', P, 'proposed-by-me', 5, { scope: 'all', noticeTurns: 1 }), knownTo: [Q] };
    const pub = { ...newAgreement('a2', Q, 'proposed-by-them', 7, { scope: 'all', noticeTurns: 1 }), knownTo: 'public' as const };
    const [a, b] = openProposals([told, pub], undefined, 8, players, ME);
    expect(a).toMatchObject({ id: 'a1', knownTo: [Q] });
    expect(b).toMatchObject({ id: 'a2', knownTo: 'public' });
    expect(openProposals([newAgreement('a3', P, 'proposed-by-me', 5, { scope: 'all', noticeTurns: 1 })], undefined, 8, players, ME)[0]).not.toHaveProperty('knownTo');
  });
  it('a truce due this turn carries its knownTo', () => {
    const a = { ...agreed('a1', P, 5), knownTo: [Q] };
    const due = dueThisTurn({ truces: [a, agreed('a2', Q, 5)], commitments: undefined, coordination: undefined, turn: 8, players });
    expect(due[0]).toMatchObject({ kind: 'truce', agreement: 'a1', knownTo: [Q] });
    expect(due[1]).not.toHaveProperty('knownTo');
  });
});

describe('openProposals', () => {
  it('lists proposals either way with their age, never an agreed or over one', () => {
    const mine = newAgreement('a1', P, 'proposed-by-me', 5, { scope: 'all', noticeTurns: 1 });
    const theirs = newAgreement('a2', Q, 'proposed-by-them', 7, { scope: 'all', noticeTurns: 1 });
    const done = agreed('a3', 40, 6);
    expect(openProposals([mine, theirs, done], undefined, 8, players, ME)).toEqual([
      { id: 'a1', by: 'me', with: [P], sinceTurn: 5, ageTurns: 3 },
      { id: 'a2', by: 'them', with: [Q], sinceTurn: 7, ageTurns: 1 },
    ]);
  });
  it('lists a pact proposal with every other party, never me', () => {
    const pact: Agreement = { ...newAgreement('p1', P, 'proposed-by-them', 6, { scope: 'all', noticeTurns: 1 }), parties: [ME, P, Q], source: 'ledger' };
    expect(openProposals([], [pact], 8, players, ME)).toEqual([{ id: 'p1', by: 'them', with: [P, Q], sinceTurn: 6, ageTurns: 2 }]);
  });
});

describe('dueThisTurn', () => {
  it('names the truces, exceptions in force, caps, commitments and coordination binding this turn', () => {
    const a = {
      ...agreed('a1', P, 3, { borderCap: 5 }),
      exceptions: [
        { id: 'e1', direction: 'mine' as const, territories: [7], fromTurn: 8, toTurn: 9, recordedTurn: 6 },
        { id: 'e2', direction: 'theirs' as const, territories: [3], fromTurn: 2, toTurn: 4, recordedTurn: 2 },
      ],
      caps: [{ territory: 1, max: 4, addedTurn: 3 }],
    };
    const coordination: Coordination[] = [
      { id: 'k1', with: P, target: Q, mine: [9], theirs: [8], turn: 8, recordedTurn: 6 },
      { id: 'k2', with: P, target: Q, mine: [9], theirs: [8], turn: 9, recordedTurn: 6 },
      { id: 'k3', with: P, target: Q, mine: [9], theirs: [8], recordedTurn: 6, doneTurn: 7 },
    ];
    const due = dueThisTurn({
      truces: [a],
      commitments: [
        { id: 'c1', sentTurn: 7, kind: 'will-attack', territory: 9, turn: 8 },
        { id: 'c2', sentTurn: 6, kind: 'no-attack', with: Q, scope: 'all', fromTurn: 6, toTurn: 9 },
        { id: 'c3', sentTurn: 6, kind: 'no-attack', with: Q, scope: 'all', fromTurn: 6, toTurn: 7 },
        { id: 'c4', sentTurn: 6, kind: 'will-attack', territory: 9, turn: 7 },
      ],
      coordination,
      turn: 8,
      players,
    });
    expect(due).toEqual([
      { kind: 'truce', agreement: 'a1', with: P, state: 'active', scope: 'all', borderCap: 5 },
      { kind: 'exception', agreement: 'a1', id: 'e1', with: P, direction: 'mine', territories: [7], toTurn: 9 },
      { kind: 'cap', agreement: 'a1', with: P, territory: 1, max: 4 },
      { kind: 'will-attack', commitment: 'c1', territory: 9 },
      { kind: 'no-attack', commitment: 'c2', with: Q, scope: 'all', toTurn: 9 },
      { kind: 'coordination', id: 'k1', with: P, target: Q, mine: [9], theirs: [8], turn: 8 },
    ]);
  });

  it("lists a pact exception that names its partners for those partners only", () => {
    const pact: Agreement = {
      ...agreed('p1', P, 3),
      parties: [ME, P, Q],
      source: 'ledger',
      exceptions: [{ id: 'e1', direction: 'theirs', territories: [3], fromTurn: 8, toTurn: 8, recordedTurn: 7, parties: [P] }],
    };
    const due = dueThisTurn({ truces: trucesWithMe([], [pact], ME), commitments: undefined, coordination: undefined, turn: 8, players });
    expect(due.filter((d) => d.kind === 'exception')).toEqual([
      { kind: 'exception', agreement: 'p1', id: 'e1', with: P, direction: 'theirs', territories: [3], toTurn: 8 },
    ]);
    expect(due.filter((d) => d.kind === 'truce').map((d) => d.with)).toEqual([P, Q]);
  });
});

describe('partnerStatements', () => {
  const ctx = {
    partners: new Set([P]),
    feedIdOf: (inGame: number) => (inGame === 2 ? P : inGame === 3 ? Q : inGame === 1 ? ME : undefined),
    turn: 8,
    players: [
      { id: P, name: 'Pal' },
      { id: Q, name: 'Other' },
    ],
    territories: [{ id: 5, name: 'Tyrosh' }],
  };
  it('keeps a partner\'s recent lines with timing, labelled with the territories it names and the turn it is for', () => {
    const got = partnerStatements(
      [
        { sender: 2, text: 'I will leave Tyrosh this turn, move 4 or earlier', turn: 7, channel: 'unknown' },
        { sender: 2, text: 'hello', turn: 7, channel: 'unknown' },
        { sender: 3, text: 'on move 2 next turn', turn: 7, channel: 'unknown' },
        { sender: 2, text: 'attack next turn', turn: 5, channel: 'unknown' },
        { sender: 2, text: 'attack Tyrosh next turn', turn: 6, channel: 'unknown' },
      ],
      ctx,
    );
    // Newest first; the other player's line, the old one and the one without timing are left out.
    expect(got).toEqual([
      { from: P, partner: true, sentTurn: 7, forTurn: 8, timings: [{ kind: 'turn', offset: 1 }], territories: [5], line: 4 },
      { from: P, partner: true, sentTurn: 8, forTurn: 8, timings: [{ kind: 'move', move: 4, bound: 'by' }, { kind: 'turn', offset: 0 }], territories: [5], line: 0 },
    ]);
  });
  it('#829 item 11: reads other players too (`others`), after every partner line, still at most `max`', () => {
    const lines = [
      { sender: 3, text: 'I hit Tyrosh on move 2', turn: 7, channel: 'unknown' as const },
      { sender: 2, text: 'by move 3', turn: 7, channel: 'unknown' as const },
      { sender: 3, text: 'after move 5', turn: 7, channel: 'unknown' as const },
    ];
    const got = partnerStatements(lines, { ...ctx, others: new Set([Q]) });
    expect(got.map((s) => [s.from, s.partner, s.line])).toEqual([
      [P, true, 1],
      [Q, false, 2],
      [Q, false, 0],
    ]);
    expect(partnerStatements(lines, { ...ctx, others: new Set([Q]), max: 2 }).map((s) => s.line)).toEqual([1, 2]);
    // A game with no partner at all still shows the others' timings.
    expect(partnerStatements(lines, { ...ctx, partners: new Set(), others: new Set([Q]) }).map((s) => s.line)).toEqual([2, 0]);
  });
  it('keeps the newest few when the feed gives no turn', () => {
    const lines = Array.from({ length: 9 }, (_, i) => ({ sender: 2, text: `by move ${i + 1}`, turn: null, channel: 'unknown' as const }));
    const got = partnerStatements(lines, { ...ctx, max: 3 });
    expect(got.map((s) => s.line)).toEqual([8, 7, 6]);
    expect(got[0]).toMatchObject({ sentTurn: null, forTurn: null });
  });
});

describe('alliesLastTurn', () => {
  it('reads takes from me, agreed takes and coordination not visibly kept', () => {
    const before = board(t(1, ME), t(2, ME), t(3, ME), t(8, Q), t(11, Q), t(12, Q));
    const after = board(t(1, P), t(2, ME), t(3, P), t(8, P), t(11, Q), t(12, 'fog'));
    const a = {
      ...agreed('a1', P, 3),
      exceptions: [{ id: 'e2', direction: 'theirs' as const, territories: [3], fromTurn: 7, toTurn: 7, recordedTurn: 6 }],
    };
    const got = alliesLastTurn({
      me: ME,
      partners: [P],
      before,
      after,
      lastTurn: 7,
      truces: [a],
      coordination: [
        { id: 'k1', with: P, target: Q, mine: [], theirs: [8, 11, 12], turn: 7, recordedTurn: 6 },
        { id: 'k2', with: P, target: Q, mine: [], theirs: [11], turn: 9, recordedTurn: 6 },
      ],
    });
    expect(got).toEqual([
      { with: P, kind: 'took-from-me', territories: [1] },
      { with: P, kind: 'took-from-me', territories: [3], allowedBy: 'a1/e2' },
      { with: P, kind: 'coordination-kept', coordination: 'k1', territories: [8] },
      { with: P, kind: 'coordination-not-taken', coordination: 'k1', territories: [11] },
      { with: P, kind: 'coordination-unseen', coordination: 'k1', territories: [12] },
    ]);
  });
  it('credits a take two exceptions allow to the first one only, and gathers one exception\'s takes', () => {
    const before = board(t(1, ME), t(2, ME), t(3, ME));
    const after = board(t(1, P), t(2, P), t(3, ME));
    const a = {
      ...agreed('a1', P, 3),
      exceptions: [
        { id: 'e1', direction: 'theirs' as const, territories: [1, 2], fromTurn: 7, toTurn: 7, recordedTurn: 6 },
        { id: 'e2', direction: 'theirs' as const, territories: [2], fromTurn: 7, toTurn: 7, recordedTurn: 6 },
      ],
    };
    expect(alliesLastTurn({ me: ME, partners: [P], before, after, lastTurn: 7, truces: [a], coordination: undefined })).toEqual([
      { with: P, kind: 'took-from-me', territories: [1, 2], allowedBy: 'a1/e1' },
    ]);
  });
});

describe('orderChecks', () => {
  const due: DueItem[] = [
    { kind: 'truce', agreement: 'a1', with: P, state: 'active', scope: 'all' },
    { kind: 'truce', agreement: 'a2', with: Q, state: 'notice', endsTurn: 9, scope: 'all' },
    { kind: 'will-attack', commitment: 'c1', territory: 9 },
    { kind: 'will-attack', commitment: 'c5', territory: 4 },
    { kind: 'no-attack', commitment: 'c2', with: Q, scope: 'all', toTurn: 9 },
    { kind: 'coordination', id: 'k1', with: P, target: Q, mine: [9, 6], theirs: [8], turn: 8 },
    { kind: 'cap', agreement: 'a1', with: P, territory: 1, max: 4 },
  ];
  it('says whether my orders honour each item, by move position (1-based), and where they run against a stated move', () => {
    const moves = [
      { from: 1, to: 2, mode: 'transfer-only' },
      { from: 2, to: 5 },
      { from: 3, to: 9 },
      { from: 3, to: 12 },
    ];
    const got = orderChecks({
      turn: 8,
      due,
      moves,
      breaks: [{ agreement: 'a1', with: P, state: 'active', moves: [{ index: 1, from: 2, to: 5 }] }],
      warnings: [
        { commitment: 'c5', kind: 'will-attack', moves: [], text: 'no order' },
        { commitment: 'c2', kind: 'no-attack', with: Q, moves: [{ index: 3, from: 3, to: 12 }], text: 'x', unchecked: true },
      ],
      statements: [{ from: P, sentTurn: 8, forTurn: 8, timings: [{ kind: 'move', move: 4, bound: 'by' }], territories: [5, 9], line: 0 }],
    });
    expect(got).toEqual([
      { item: 'a1', verdict: 'breaks', orders: [2] },
      { item: 'a2', verdict: 'honours' },
      { item: 'c1', verdict: 'honours', orders: [3] },
      { item: 'c5', verdict: 'missing' },
      { item: 'c2', verdict: 'unchecked', orders: [4] },
      { item: 'k1', verdict: 'missing', orders: [3], missing: [6] },
      { item: 'line 0', verdict: 'timing', orders: [2, 3], theirMove: 4, runs: ['before', 'before'] },
    ]);
  });
  it('a move at their move number runs in the same round; after it, later', () => {
    const got = orderChecks({
      turn: 8,
      due: [],
      moves: [{ from: 1, to: 2 }, { from: 1, to: 2 }, { from: 1, to: 5 }],
      breaks: [],
      warnings: [],
      statements: [{ from: P, sentTurn: 8, forTurn: 8, timings: [{ kind: 'move', move: 'last' }, { kind: 'move', move: 2 }], territories: [2, 5], line: 1 }],
    });
    expect(got).toEqual([{ item: 'line 1', verdict: 'timing', orders: [1, 2, 3], theirMove: 2, runs: ['before', 'same-round', 'after'] }]);
  });
  it('checks every move number a statement names, not only the first (#829 item 15)', () => {
    const got = orderChecks({
      turn: 8,
      due: [],
      moves: [{ from: 1, to: 2 }, { from: 1, to: 5 }],
      breaks: [],
      warnings: [],
      statements: [{ from: P, sentTurn: 8, forTurn: 8, timings: [{ kind: 'move', move: 1, bound: 'by' }, { kind: 'move', move: 3 }], territories: [2, 5], line: 0 }],
    });
    expect(got).toEqual([
      { item: 'line 0', verdict: 'timing', orders: [1, 2], theirMove: 1, runs: ['same-round', 'after'] },
      { item: 'line 0', verdict: 'timing', orders: [1, 2], theirMove: 3, runs: ['before', 'before'] },
    ]);
  });
  it('checks only statements for this turn: "move 2 next turn" is not held against this turn\'s orders (#821)', () => {
    const at = (forTurn: number | null, line: number) => ({ from: P, sentTurn: 8, forTurn, timings: [{ kind: 'move' as const, move: 2 }], territories: [2], line });
    const got = orderChecks({
      turn: 8,
      due: [],
      moves: [{ from: 1, to: 2 }],
      breaks: [],
      warnings: [],
      statements: [at(9, 0), at(8, 1), at(null, 2)],
    });
    expect(got.map((c) => c.item)).toEqual(['line 1', 'line 2']);
  });
});
