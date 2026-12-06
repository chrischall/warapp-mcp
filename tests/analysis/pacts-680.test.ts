// #680: pacts — n-way truces with me, and pacts between other players. Ids are made up.
import { describe, expect, it } from 'vitest';
import { buildGraph } from '../../src/analysis/graph.js';
import { planTurn, type PlanInput } from '../../src/analysis/planner.js';
import {
  atPeaceWith,
  pactJointThreats,
  pactPairs,
  pactsBasis,
  pactState,
  pactsWithoutMe,
  pactThreatWarnings,
  pactViews,
  pairwiseView,
  trucesWithMe,
} from '../../src/analysis/pacts.js';
import { breachWatch, newAgreement, planRelationsFrom, truceBreaksIn, withExceptions, type Agreement, type AgreementTerms, type RelationPlayer } from '../../src/analysis/relations.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine, neutral } from './helpers.js';

const ME = 10;
const A = 20;
const B = 30;
const C = 40;
const D = 50;
const terms = (over: Partial<AgreementTerms> = {}): AgreementTerms => ({ scope: 'all', noticeTurns: 1, ...over });
const pact = (parties: number[], over: Partial<Agreement> = {}): Agreement => ({
  ...newAgreement('p1', parties.filter((p) => p !== ME).sort((x, y) => x - y)[0]!, 'agreed', 3, terms()),
  parties: [...parties].sort((x, y) => x - y),
  ...over,
});
const players = (over: Partial<Record<number, Partial<RelationPlayer>>> = {}): RelationPlayer[] =>
  [ME, A, B, C, D].map((id) => ({ id, state: 'Playing', isAI: false, humanTurnedIntoAI: false, ...over[id] }));

describe('pactState', () => {
  it('is active while two or more parties are bound, and says whether I am among them', () => {
    expect(pactState(pact([ME, A, B]), 5, players(), ME)).toEqual({ phase: 'active', remaining: [ME, A, B], leaving: [], left: [], includesMe: true });
    expect(pactState(pact([C, D], { source: 'reported' }), 5, players(), ME)).toMatchObject({ phase: 'active', remaining: [C, D], includesMe: false });
  });

  it('a party that gives notice leaves once it has run; the rest continue while two remain', () => {
    const a = pact([ME, A, B], { notices: [{ player: A, turn: 5 }] });
    expect(pactState(a, 5, players(), ME)).toMatchObject({ phase: 'active', leaving: [{ player: A, endsTurn: 6 }] });
    expect(pactState(a, 6, players(), ME)).toMatchObject({ phase: 'active', remaining: [ME, B], left: [A], includesMe: true });
  });

  it('is in notice when the notices running would leave fewer than two, and over after', () => {
    const a = pact([C, D], { source: 'reported', notices: [{ player: C, turn: 5 }] });
    expect(pactState(a, 5, players(), ME)).toMatchObject({ phase: 'notice', endsTurn: 6 });
    expect(pactState(a, 6, players(), ME)).toMatchObject({ phase: 'over', reason: 'too-few-parties' });
  });

  it('once my notice has run the pact goes on without me', () => {
    const a = pact([ME, A, B], { notices: [{ player: ME, turn: 4 }] });
    expect(pactState(a, 5, players(), ME)).toMatchObject({ phase: 'active', remaining: [A, B], includesMe: false });
  });

  it('a party out of the game or turned AI leaves it; over when ended, two left, its end turn passed', () => {
    expect(pactState(pact([ME, A, B]), 5, players({ [A]: { state: 'Eliminated' } }), ME)).toMatchObject({ phase: 'active', remaining: [ME, B], left: [A] });
    expect(pactState(pact([C, D]), 5, players({ [D]: { isAI: true } }), ME)).toMatchObject({ phase: 'over', reason: 'too-few-parties' });
    expect(pactState(pact([ME, A, B], { status: 'ended' }), 5, players(), ME)).toMatchObject({ phase: 'over', reason: 'ended' });
    expect(pactState(pact([ME, A, B], { terms: terms({ untilTurn: 4 }) }), 5, players(), ME)).toMatchObject({ phase: 'over', reason: 'until-turn' });
    const two = players({ [B]: { state: 'Eliminated' }, [C]: { state: 'Eliminated' }, [D]: { state: 'Eliminated' } });
    expect(pactState(pact([ME, A, B]), 5, two, ME)).toMatchObject({ phase: 'over', reason: 'two-left' });
  });
});

describe('pairwiseView and trucesWithMe', () => {
  it('reads a pact I am in as one two-party agreement per partner, and leaves out a pact without me', () => {
    const a = pact([ME, A, B]);
    const views = pactViews(a, ME);
    expect(views.map((v) => [v.id, v.with, v.status, 'parties' in v])).toEqual([
      ['p1', A, 'agreed', false],
      ['p1', B, 'agreed', false],
    ]);
    expect(pactViews(pact([C, D]), ME)).toEqual([]);
    const two = newAgreement('a1', C, 'agreed', 3, terms());
    expect(trucesWithMe([two], [a, pact([C, D], { id: 'p2' })], ME).map((x) => `${x.id}/${x.with}`)).toEqual(['a1/40', 'p1/20', 'p1/30']);
  });

  it("a partner's notice is that partner's alone; mine binds every view", () => {
    const a = pact([ME, A, B], { notices: [{ player: A, turn: 5 }], history: [{ turn: 3, status: 'agreed' }, { turn: 5, status: 'notice-by-them', by: A }] });
    expect(pairwiseView(a, ME, A)).toMatchObject({ status: 'notice-by-them', noticeTurn: 5, history: [{ turn: 3, status: 'agreed' }, { turn: 5, status: 'notice-by-them' }] });
    expect(pairwiseView(a, ME, B)).toMatchObject({ status: 'agreed', history: [{ turn: 3, status: 'agreed' }] });
    const mineToo = pact([ME, A, B], { notices: [{ player: ME, turn: 6 }, { player: A, turn: 5 }] });
    expect(pairwiseView(mineToo, ME, A)).toMatchObject({ status: 'notice-by-them', noticeTurn: 5 });
    expect(pairwiseView(mineToo, ME, B)).toMatchObject({ status: 'notice-by-me', noticeTurn: 6 });
  });

  it('the submit refusal sees each partner of a pact as a truce of its own', () => {
    const graph = buildGraph(lineMap());
    const b = board([mine(1, 5), mine(2, 3, A), mine(3, 3, B), mine(4, 3, C)]);
    const breaks = truceBreaksIn({
      agreements: trucesWithMe([], [pact([ME, A, B])], ME),
      graph,
      board: b,
      me: ME,
      turn: 5,
      players: players(),
      moves: [{ from: 1, to: 2 }, { from: 1, to: 3 }, { from: 1, to: 4 }],
    });
    expect(breaks.map((x) => [x.agreement, x.with, x.moves.map((m) => m.to)])).toEqual([
      ['p1', A, [2]],
      ['p1', B, [3]],
    ]);
  });
});

// A pact's territory exception can name the partners it covers; absent, it covers every partner.
describe('a pact exception scoped to some partners', () => {
  const graph = buildGraph(lineMap());
  const ex = (parties?: number[]) => ({
    direction: 'theirs' as const,
    territories: [2],
    fromTurn: 4,
    toTurn: 4,
    recordedTurn: 4,
    ...(parties ? { parties } : {}),
  });
  const scoped = withExceptions(pact([ME, B, C]), [ex([B])]);

  it('pairwiseView keeps it for a named partner and drops it for the rest', () => {
    expect(pairwiseView(scoped, ME, B).exceptions).toEqual([expect.objectContaining({ id: 'e1', territories: [2], parties: [B] })]);
    expect(pairwiseView(scoped, ME, C)).not.toHaveProperty('exceptions');
    const both = withExceptions(pact([ME, B, C]), [ex([B]), ex()]);
    expect(pairwiseView(both, ME, C).exceptions!.map((e) => e.id)).toEqual(['e2']);
  });

  it('with no parties every partner keeps it, as before', () => {
    const all = withExceptions(pact([ME, B, C]), [ex()]);
    expect(pairwiseView(all, ME, B).exceptions).toEqual(all.exceptions);
    expect(pairwiseView(all, ME, C).exceptions).toEqual(all.exceptions);
  });

  it('breachWatch: the named partner taking it is no break; another partner taking it is', () => {
    const before = { turn: 4, board: board([mine(1, 5), mine(2, 3), mine(3, 3, B), mine(4, 3, C)]) };
    const takenBy = (p: number) => ({ turn: 5, board: board([mine(1, 5), mine(2, 2, p), mine(3, 3, B), mine(4, 3, C)]) });
    const watch = (partner: number) =>
      breachWatch({ agreement: pairwiseView(scoped, ME, partner), graph, me: ME, boards: [before, takenBy(partner)] }).map((f) => f.kind);
    expect(watch(B)).not.toContain('broken');
    expect(watch(C)).toContain('broken');
  });

  it('planRelationsFrom keeps the territory covered for the partner it does not name', () => {
    const b = board([mine(1, 5), mine(2, 3), mine(3, 3, B), mine(4, 3, C)]);
    const { relations } = planRelationsFrom({
      agreements: trucesWithMe([], [scoped], ME),
      graph,
      board: b,
      boards: [{ turn: 4, board: b }],
      me: ME,
      turn: 4,
      players: players(),
      incomes: { mine: 10, opponents: new Map([[A, 5], [B, 5], [C, 5], [D, 5]]) },
    });
    const of = (p: number) => relations.find((r) => r.player === p)!;
    expect(of(B).coveredMine).not.toContain(2);
    expect(of(B).exceptions).toEqual([{ direction: 'theirs', territories: [2] }]);
    expect(of(C).coveredMine).toContain(2);
    expect(of(C)).not.toHaveProperty('exceptions');
  });
});

// A pact exception whose `parties` the store could not read (present but malformed: `parties: []`, `partiesUnread`).
// `mine`: it opens nothing for anyone, so the truce binds every partner. `theirs`: a take of its territories is never an
// unambiguous break — it may be a handover I agreed to — but an open flag, and the plan warns.
describe("a pact exception whose partners could not be read", () => {
  const graph = buildGraph(lineMap());
  const unread = (direction: 'mine' | 'theirs', territories: number[]) =>
    withExceptions(pact([ME, B, C]), [{ direction, territories, fromTurn: 4, toTurn: 4, recordedTurn: 4, parties: [], partiesUnread: true }]);

  it('pairwiseView: a `mine` one reaches no partner; a `theirs` one stays in every view, marked', () => {
    expect(pairwiseView(unread('mine', [3]), ME, B)).not.toHaveProperty('exceptions');
    expect(pairwiseView(unread('mine', [3]), ME, C)).not.toHaveProperty('exceptions');
    for (const p of [B, C]) expect(pairwiseView(unread('theirs', [2]), ME, p).exceptions).toEqual([expect.objectContaining({ id: 'e1', partiesUnread: true })]);
  });

  it('truceBreaksIn: my attack on a territory a `mine` one names still warns, for every partner', () => {
    const b = board([mine(1, 5), mine(2, 3, B), mine(3, 3, B), mine(4, 3, C)]);
    const breaks = truceBreaksIn({
      agreements: trucesWithMe([], [unread('mine', [3, 4])], ME),
      graph,
      board: b,
      me: ME,
      turn: 4,
      players: players(),
      moves: [{ from: 1, to: 3 }, { from: 1, to: 4 }],
    });
    expect(breaks.map((x) => [x.with, x.moves.map((m) => m.to)])).toEqual([
      [B, [3]],
      [C, [4]],
    ]);
  });

  const before = { turn: 4, board: board([mine(1, 5), mine(2, 3), mine(3, 3, B), mine(4, 3, C)]) };
  const takenBy = (p: number) => ({ turn: 5, board: board([mine(1, 5), mine(2, 2, p), mine(3, 3, B), mine(4, 3, C)]) });

  it('breachWatch: a take of a `theirs` one by any partner is an open flag, never an unambiguous break', () => {
    for (const p of [B, C]) {
      const flags = breachWatch({ agreement: pairwiseView(unread('theirs', [2]), ME, p), graph, me: ME, boards: [before, takenBy(p)] });
      expect(flags.filter((f) => f.kind === 'broken' && !f.ambiguous)).toEqual([]);
      expect(flags).toContainEqual(
        expect.objectContaining({ kind: 'massing', ambiguous: true, partiesUnread: true, territories: [2], evidence: expect.stringMatching(/partners could not be read/) }),
      );
    }
  });

  it('outside its turns it opens nothing: the take is a break as before', () => {
    const late = withExceptions(pact([ME, B, C]), [{ direction: 'theirs', territories: [2], fromTurn: 2, toTurn: 3, recordedTurn: 2, parties: [], partiesUnread: true }]);
    const flags = breachWatch({ agreement: pairwiseView(late, ME, B), graph, me: ME, boards: [before, takenBy(B)] });
    expect(flags.some((f) => f.kind === 'broken' && !f.ambiguous)).toBe(true);
  });

  it('planRelationsFrom: the truce stands, the territory stays covered, and the relation says the partners are unread', () => {
    const now = takenBy(B);
    const { relations } = planRelationsFrom({
      agreements: trucesWithMe([], [unread('theirs', [2])], ME),
      graph,
      board: now.board,
      boards: [before, now],
      me: ME,
      turn: 5,
      players: players(),
      incomes: { mine: 10, opponents: new Map([[A, 5], [B, 5], [C, 5], [D, 5]]) },
    });
    const b = relations.find((r) => r.player === B)!;
    expect(b.state).not.toBe('broken');
    expect(b).not.toHaveProperty('breach');
    expect(b.partiesUnread).toEqual({ turn: 4, territories: [2], exceptions: ['e1'] });
    expect(b).not.toHaveProperty('exceptions');
    const p: PlanInput = {
      graph,
      board: now.board,
      me: ME,
      income: 10,
      settings: { offensiveKillRate: 60, defensiveKillRate: 70 },
      game: { players: players().map((x) => ({ id: x.id })), turn: 5 },
      relations,
    };
    expect(planTurn(p).warnings.join('\n')).toMatch(/exception e1's partners could not be read/);
  });
});

// T1–T9 for every partner of an n-way truce with me, exactly as the same set of pairwise truces today.
describe('an n-way truce with me plans exactly as the equivalent pairwise truces', () => {
  const graph = buildGraph(lineMap());
  const boardNow = board([mine(1, 12), mine(2, 1, A), mine(3, 1, B), mine(4, 2, C), neutral(5, 2), mine(6, 8), mine(7, 3, A)]);
  const input = (agreements: Agreement[]) => {
    const resolved = planRelationsFrom({
      agreements,
      graph,
      board: boardNow,
      boards: [{ turn: 4, board: boardNow }],
      me: ME,
      turn: 4,
      players: players(),
      incomes: { mine: 10, opponents: new Map([[A, 5], [B, 5], [C, 5], [D, 5]]) },
    });
    const p: PlanInput = {
      graph,
      board: boardNow,
      me: ME,
      income: 10,
      settings: { offensiveKillRate: 60, defensiveKillRate: 70 },
      game: { players: players().map((x) => ({ id: x.id })), turn: 4 },
      relations: resolved.relations,
    };
    return { p, resolved };
  };
  const stripIds = <T extends { agreement?: string }>(rs: readonly T[]) => rs.map(({ agreement: _a, ...r }) => r);

  for (const notices of [undefined, [{ player: A, turn: 4 }], [{ player: ME, turn: 4 }]]) {
    it(`same relations and same orders${notices ? ` (notice by ${notices[0]!.player === ME ? 'me' : 'a partner'})` : ''}`, () => {
      const nway = pact([ME, A, B], { ...(notices ? { notices } : {}) });
      const pairs = [
        { ...newAgreement('a1', A, 'agreed', 3, terms()) },
        { ...newAgreement('a2', B, 'agreed', 3, terms()) },
      ].map((a) => {
        const n = notices?.find((x) => x.player === ME || x.player === a.with);
        return n ? { ...a, status: n.player === ME ? ('notice-by-me' as const) : ('notice-by-them' as const), noticeTurn: n.turn } : a;
      });
      const x = input(trucesWithMe([], [nway], ME));
      const y = input(pairs);
      expect(stripIds(x.resolved.relations)).toEqual(stripIds(y.resolved.relations));
      expect(x.resolved.tacit).toEqual(y.resolved.tacit);
      const px = planTurn(x.p);
      const py = planTurn(y.p);
      expect(px.moves).toEqual(py.moves);
      expect(px.deploys).toEqual(py.deploys);
      expect(stripIds(px.relations ?? [])).toEqual(stripIds(py.relations ?? []));
      expect(px.relations?.length).toBe(2);
    });
  }

  it('the truces change the plan (the comparison is not empty): no attack on a partner while they bind', () => {
    const attacks = (p: ReturnType<typeof planTurn>) => p.moves.filter((m) => m.kind === 'attack').map((m) => m.to);
    const free = planTurn({ ...input([]).p, relations: [] });
    expect(attacks(free).some((t) => t === 2 || t === 3)).toBe(true);
    const bound = planTurn(input(trucesWithMe([], [pact([ME, A, B])], ME)).p);
    expect(attacks(bound).some((t) => t === 2 || t === 3)).toBe(false);
  });
});

describe('pactsWithoutMe', () => {
  it('lists reported pacts, pacts I left, cards and alliances between others, never one with me or a player out', () => {
    const list = pactsWithoutMe({
      pacts: [
        pact([C, D], { id: 'p2', source: 'reported' }),
        pact([ME, A, B], { id: 'p1', notices: [{ player: ME, turn: 3 }] }),
        pact([ME, A, B], { id: 'p3' }),
      ],
      me: ME,
      turn: 5,
      players: players({ [D]: { state: 'Playing' } }),
      diplomacy: [
        { players: [A, C], untilTurn: 7 },
        { players: [ME, C], untilTurn: 7 },
        { players: [B, C], untilTurn: 5 },
      ],
      mod: [[B, D], [ME, B], [C, C]],
    });
    expect(list).toEqual([
      { parties: [A, B], source: 'ledger', agreement: 'p1' },
      { parties: [A, C], source: 'card', untilTurn: 7 },
      { parties: [B, D], source: 'mod' },
      { parties: [C, D], source: 'reported', agreement: 'p2' },
    ]);
    expect(pactsWithoutMe({ me: ME, turn: 5, players: players({ [C]: { state: 'Eliminated' } }), mod: [[C, D]] })).toEqual([]);
    expect(atPeaceWith(list, B)).toEqual([A, D]);
    expect(pactPairs([{ parties: [A, B, C], source: 'reported' }])).toEqual([[A, B], [A, C], [B, C]]);
  });
});

describe('pactJointThreats (report only)', () => {
  it('names a territory of mine two parties of one pact each have a stack beside', () => {
    const graph = buildGraph(lineMap());
    const b = board([mine(1, 5), mine(2, 4, C), mine(3, 1, D), mine(4, 2, D), neutral(5, 2), mine(6, 3), mine(7, 5, D)]);
    const k = { parties: [C, D], source: 'reported' as const, agreement: 'p2' };
    const threats = pactJointThreats(graph, b, ME, [k]);
    // T1 borders C's T2 (4) and D's T4 (2): both stacks. T6 borders only D.
    expect(threats).toEqual([{ territory: 1, pact: k, stacks: [{ player: C, from: 2, armies: 4 }, { player: D, from: 4, armies: 2 }] }]);
    const [w] = pactThreatWarnings(threats);
    expect(w).toMatch(/Players 40 and 50 are at peace \(a reported pact, p2\).*territory 1 \(player 40 from 2 with 4, player 50 from 4 with 2\).*may strike together \(#680\).*orders do not change/);
    expect(pactsBasis([k])).toMatch(/Known pacts between other players: players 40 and 50 \(a reported pact, p2\)/);
    expect(pactsBasis([])).toBe('');
  });
});

/** T1 in the middle: T2, T3, T4 around it; T5 beyond T4; T6–T7 apart. */
function lineMap(): GameMap {
  return {
    id: 1,
    name: 'Synthetic',
    territories: [
      { id: 1, name: 'T1', connectedTo: [2, 3, 4] },
      { id: 2, name: 'T2', connectedTo: [1] },
      { id: 3, name: 'T3', connectedTo: [1] },
      { id: 4, name: 'T4', connectedTo: [1, 5] },
      { id: 5, name: 'T5', connectedTo: [4] },
      { id: 6, name: 'T6', connectedTo: [7] },
      { id: 7, name: 'T7', connectedTo: [6] },
    ],
    bonuses: [{ id: 1, name: 'B', value: 2, territoryIds: [2, 3], bonusIds: [] }],
    distributionModes: [],
  };
}
