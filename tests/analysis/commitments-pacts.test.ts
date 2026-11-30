// #685: warapp_send_chat commitments on n-way truces (pacts): propose to several players at once, accept a pact
// proposal, and give notice on a pact with the owner's choice for the rest. Ids are made up.
import { describe, expect, it } from 'vitest';
import { checkCommitments, commitmentWarnings, type Commitment, type MessageAudience, type OrderMove, type RecordedCommitment } from '../../src/analysis/commitments.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { newAgreement, type Agreement, type AgreementTerms, type RelationPlayer } from '../../src/analysis/relations.js';
import { board, mine, tinyMap } from './helpers.js';

// tinyMap: 1─2, 1─3, 2─3, 3─4─5─6─7. Me 10 on 1–4, P 20 on 5–6, Q 30 on 7; R 40 holds nothing seen.
const graph = buildGraph(tinyMap());
const ME = 10;
const P = 20;
const Q = 30;
const R = 40;
const b = board([mine(1, 3), mine(2, 3), mine(3, 3), mine(4, 9), mine(5, 4, P), mine(6, 2, P), mine(7, 2, Q)]);
const players: RelationPlayer[] = [ME, P, Q, R].map((id) => ({ id, state: 'Playing', isAI: false, humanTurnedIntoAI: false }));
const terms = (over: Partial<AgreementTerms> = {}): AgreementTerms => ({ scope: 'all', noticeTurns: 1, ...over });
const TURN = 5;
const PUBLIC: MessageAudience = { kind: 'public' };
const GROUP: MessageAudience = { kind: 'group', to: [P, Q] };

const pact = (id: string, parties: number[], over: Partial<Agreement> = {}): Agreement => ({
  ...newAgreement(id, parties.filter((p) => p !== ME).sort((x, y) => x - y)[0]!, 'agreed', 3, terms()),
  parties: [...parties].sort((x, y) => x - y),
  source: 'ledger',
  ...over,
});

const check = (commitments: Commitment[], o: { moves?: OrderMove[]; agreements?: Agreement[]; pacts?: Agreement[]; audience?: MessageAudience } = {}) =>
  checkCommitments({
    graph,
    board: b,
    me: ME,
    turn: TURN,
    players,
    agreements: o.agreements ?? [],
    pacts: o.pacts ?? [],
    nextAgreementId: (as) => `a${as.length + 1}`,
    nextPactId: (ps) => `p${ps.length + 1}`,
    commitments,
    moves: o.moves ?? [],
    source: 'plan',
    audience: o.audience ?? GROUP,
  });
const one = (c: Commitment, o: Parameters<typeof check>[1] = {}) => check([c], o).checks[0]!;

describe('propose to several players (#685)', () => {
  it('creates one pact with me in it, proposed by me, and records it with every other party', () => {
    const c = one({ kind: 'propose', players: [Q, P], terms: terms() });
    expect(c.refused).toBeUndefined();
    expect(c.change!.agreement).toMatchObject({ id: 'p1', parties: [ME, P, Q], source: 'ledger', status: 'proposed-by-me', with: P });
    expect(c.record).toEqual({ sentTurn: TURN, kind: 'propose', agreement: 'p1', with: P, parties: [P, Q] });
    expect(c.carried).toMatch(/pact p1 with players 20 and 30 \(proposed-by-me\)/);
  });

  it('is refused while an order attacks a territory any party would be covered on', () => {
    expect(one({ kind: 'propose', players: [P, Q], terms: terms() }, { moves: [{ from: 4, to: 5 }] }).refused).toMatch(/move 1 \(4 → 5\) attacks player 20's territory 5/);
    // Q's territory 7, from a territory of mine next to it on a board where I hold 6.
    const b2 = board([mine(1, 3), mine(2, 3), mine(3, 3), mine(4, 9), mine(5, 4, P), mine(6, 2), mine(7, 2, Q)]);
    const r = checkCommitments({
      graph, board: b2, me: ME, turn: TURN, players, agreements: [], pacts: [], nextAgreementId: () => 'a1', nextPactId: () => 'p1',
      commitments: [{ kind: 'propose', players: [P, Q], terms: terms() }], moves: [{ from: 6, to: 7 }], source: 'plan', audience: GROUP,
    });
    expect(r.checks[0]!.refused).toMatch(/attacks player 30's territory 7/);
  });

  it('needs every party to read the message: a group with all of them, or the public channel', () => {
    expect(one({ kind: 'propose', players: [P, Q], terms: terms() }, { audience: { kind: 'group', to: [P] } }).refused).toMatch(/player 30, a party to the truce, would never read it/);
    expect(one({ kind: 'propose', players: [P, Q], terms: terms() }, { audience: { kind: 'private', to: P } }).refused).toMatch(/player 30/);
    expect(one({ kind: 'propose', players: [P, Q], terms: terms() }, { audience: { kind: 'group', to: [P, Q, R] } }).refused).toBeUndefined();
    expect(one({ kind: 'propose', players: [P, Q], terms: terms() }, { audience: PUBLIC }).refused).toBeUndefined();
  });

  it('refuses me among the players, a player twice, a player who cannot be a party, and a party bound to me already', () => {
    expect(one({ kind: 'propose', players: [ME, P], terms: terms() }).refused).toMatch(/you are a party already/);
    expect(one({ kind: 'propose', players: [P, P], terms: terms() }).refused).toMatch(/player 20 is named twice/);
    expect(one({ kind: 'propose', players: [P, 99], terms: terms() }).refused).toMatch(/player 99 is not in this game/);
    expect(one({ kind: 'propose', players: [P, Q], terms: terms() }, { agreements: [newAgreement('a1', Q, 'agreed', 2, terms())] }).refused).toMatch(/agreement a1 with player 30 is still agreed/);
    expect(one({ kind: 'propose', players: [P, Q], terms: terms() }, { pacts: [pact('p1', [ME, P, R])] }).refused).toMatch(/pact p1 already binds you and player 20/);
    // And a two-party propose to a player a pact binds me to.
    expect(one({ kind: 'propose', with: P, terms: terms() }, { pacts: [pact('p1', [ME, P, R])] }).refused).toMatch(/pact p1 already binds you and player 20/);
  });

  it('a proposal on the same parties is a counter-offer: new terms, proposed by me', () => {
    const theirs = pact('p1', [ME, P, Q], { status: 'proposed-by-them' });
    const c = one({ kind: 'propose', players: [P, Q], terms: terms({ noticeTurns: 2 }) }, { pacts: [theirs] });
    expect(c.change!.agreement).toMatchObject({ id: 'p1', status: 'proposed-by-me', terms: { noticeTurns: 2 } });
    expect(one({ kind: 'propose', players: [P, Q], terms: terms() }, { pacts: [pact('p1', [ME, P, Q])] }).refused).toMatch(/pact p1 with players 20 and 30 is already agreed/);
  });
});

describe('accept a pact proposal (#685)', () => {
  it('agrees a recorded pact proposal by id or by players', () => {
    const theirs = pact('p1', [ME, P, Q], { status: 'proposed-by-them' });
    const byId = one({ kind: 'accept', agreement: 'p1' }, { pacts: [theirs] });
    expect(byId.change!.agreement).toMatchObject({ id: 'p1', status: 'agreed' });
    expect(byId.record).toEqual({ sentTurn: TURN, kind: 'accept', agreement: 'p1', with: P, parties: [P, Q] });
    expect(one({ kind: 'accept', players: [Q, P] }, { pacts: [theirs] }).change!.agreement).toMatchObject({ id: 'p1', status: 'agreed' });
  });

  it('records offered terms as a new agreed pact; refuses other terms, a wrong party list and nothing to accept', () => {
    expect(one({ kind: 'accept', players: [P, Q], terms: { noticeTurns: 2 } }).change!.agreement).toMatchObject({ id: 'p1', status: 'agreed', parties: [ME, P, Q], terms: { scope: 'all', noticeTurns: 2 } });
    expect(one({ kind: 'accept', players: [P, Q] }).refused).toMatch(/no pact proposal from players 20 and 30 is recorded: give the terms accepted/);
    const theirs = pact('p1', [ME, P, Q], { status: 'proposed-by-them' });
    expect(one({ kind: 'accept', agreement: 'p1', terms: { noticeTurns: 3 } }, { pacts: [theirs] }).refused).toMatch(/the terms differ from pact p1's/);
    expect(one({ kind: 'accept', agreement: 'p1', players: [P, R] }, { pacts: [theirs] }).refused).toMatch(/pact p1 is with players 20 and 30, not players 20 and 40/);
    expect(one({ kind: 'accept', agreement: 'p1' }, { pacts: [pact('p1', [ME, P, Q])] }).refused).toMatch(/pact p1 is agreed: only a proposal is accepted/);
    expect(one({ kind: 'accept', agreement: 'p9' }).refused).toMatch(/there is no agreement p9/);
    // #690: `players` beside an id that is no pact is refused, never a crash.
    expect(one({ kind: 'accept', agreement: 'p9', players: [P, Q] }).refused).toMatch(/there is no pact p9 in the ledger/);
    expect(one({ kind: 'accept', agreement: 'a1', players: [P, Q] }, { agreements: [newAgreement('a1', P, 'proposed-by-them', 2, terms())] }).refused).toMatch(
      /there is no pact a1 in the ledger/,
    );
  });

  it('is refused while an order attacks a party, and needs every party to read it', () => {
    const theirs = pact('p1', [ME, P, Q], { status: 'proposed-by-them' });
    expect(one({ kind: 'accept', agreement: 'p1' }, { pacts: [theirs], moves: [{ from: 4, to: 5 }] }).refused).toMatch(/attacks player 20's territory 5, which the accepted truce covers/);
    expect(one({ kind: 'accept', agreement: 'p1' }, { pacts: [theirs], audience: { kind: 'private', to: Q } }).refused).toMatch(/player 20, a party to the truce/);
  });
});

describe('notice on a pact (#685)', () => {
  it('needs `rest` while three or more parties are bound', () => {
    expect(one({ kind: 'notice', agreement: 'p1' }, { pacts: [pact('p1', [ME, P, Q])] }).refused).toMatch(/needs `rest`.*ask the owner/i);
  });

  it('records my notice with the choice, binding every party until it has run', () => {
    const c = one({ kind: 'notice', agreement: 'p1', rest: 'end', endsTurn: 6 }, { pacts: [pact('p1', [ME, P, Q])] });
    expect(c.refused).toBeUndefined();
    expect(c.change!.agreement.notices).toEqual([{ player: ME, turn: TURN, rest: 'end' }]);
    expect(c.record).toEqual({ sentTurn: TURN, kind: 'notice', agreement: 'p1', with: P, parties: [P, Q], endsTurn: 6 });
    expect(c.carried).toMatch(/pact p1 with players 20 and 30: my notice from turn 5, binding until turn 6/);
    expect(one({ kind: 'notice', agreement: 'p1', rest: 'continue', endsTurn: 7 }, { pacts: [pact('p1', [ME, P, Q])] }).refused).toMatch(/binds until turn 6/);
    expect(one({ kind: 'notice', agreement: 'p1', rest: 'continue' }, { pacts: [pact('p1', [ME, P, Q])], moves: [{ from: 4, to: 5 }] }).refused).toMatch(/attacks territory 5, which pact p1 covers while its notice runs/);
    expect(one({ kind: 'notice', agreement: 'p1', rest: 'continue' }, { pacts: [pact('p1', [ME, P, Q])], audience: { kind: 'group', to: [P] } }).refused).toMatch(/player 30/);
  });

  it('a pact of two needs no `rest`; my notice already given restates it; a proposal or a pact without me is refused', () => {
    expect(one({ kind: 'notice', agreement: 'p1' }, { pacts: [pact('p1', [ME, P, Q], { notices: [{ player: Q, turn: 3, rest: 'continue' }] })] }).refused).toBeUndefined();
    const given = pact('p1', [ME, P, Q], { notices: [{ player: ME, turn: 4, rest: 'end' }] });
    expect(one({ kind: 'notice', agreement: 'p1' }, { pacts: [given] }).change!.agreement).toBe(given);
    expect(one({ kind: 'notice', agreement: 'p1', rest: 'end' }, { pacts: [pact('p1', [ME, P, Q], { status: 'proposed-by-me' })] }).refused).toMatch(/notice is given on an agreed truce/);
    expect(one({ kind: 'notice', agreement: 'p1', rest: 'end' }, { pacts: [pact('p1', [P, Q, R], { source: 'reported' })] }).refused).toMatch(/does not include you/);
  });

  it('`rest` on a two-party truce is refused', () => {
    expect(one({ kind: 'notice', agreement: 'a1', rest: 'end' }, { agreements: [newAgreement('a1', P, 'agreed', 2, terms())] }).refused).toMatch(/`rest` applies only to a pact/);
  });
});

describe('commitmentWarnings: a pact I proposed (#685)', () => {
  it('warns when later orders attack any party while the proposal is open', () => {
    const proposed = pact('p1', [ME, P, Q], { status: 'proposed-by-me' });
    const c: RecordedCommitment = { id: 'c1', sentTurn: TURN, kind: 'propose', agreement: 'p1', with: P, parties: [P, Q] };
    const w = commitmentWarnings({ commitments: [c], agreements: [], pacts: [proposed], graph, board: b, me: ME, turn: TURN, moves: [{ from: 4, to: 5 }] });
    expect(w.map((x) => x.text)).toEqual(['commitment c1 (sent turn 5) proposed pact p1 to players 20 and 30, still open: move 1 (4 → 5) attacks a territory it covers']);
    expect(commitmentWarnings({ commitments: [c], agreements: [], pacts: [{ ...proposed, status: 'agreed' }], graph, board: b, me: ME, turn: TURN, moves: [{ from: 4, to: 5 }] })).toEqual([]);
  });
});
