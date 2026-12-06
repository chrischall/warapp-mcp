// Promises that run past this turn: a card play (Diplomacy or Sanctions, when the card is complete or by a turn) and a
// territory exception (the partner may take territories of mine on given turns, at most N armies left there). Checked
// when declared, recorded, and warned on (never refused) when later orders do not keep them.
import { describe, expect, it } from 'vitest';
import {
  cardPlayHonours,
  cardPlayLapsed,
  checkCommitments,
  commitmentWarnings,
  type CardsInPlay,
  type Commitment,
  type MessageAudience,
  type OrderMove,
  type RecordedCommitment,
} from '../../src/analysis/commitments.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { newAgreement, transitionAgreement, withExceptions, type Agreement, type AgreementTerms, type RelationPlayer } from '../../src/analysis/relations.js';
import { board, mine, neutral, tinyMap } from './helpers.js';

// tinyMap: 1─2, 1─3, 2─3, 3─4─5─6─7. Me 10 on 1–4, partner 20 on 5–6, 7 neutral.
const graph = buildGraph(tinyMap());
const ME = 10;
const P = 20;
const OTHER = 30;
const OUT = 40;
const b = board([mine(1, 3), mine(2, 3), mine(3, 3), mine(4, 9), mine(5, 4, P), mine(6, 2, P), neutral(7, 2)]);
const players: RelationPlayer[] = [
  ...[ME, P, OTHER].map((id) => ({ id, state: 'Playing', isAI: false, humanTurnedIntoAI: false })),
  { id: OUT, state: 'Eliminated', isAI: false, humanTurnedIntoAI: false },
];
const terms = (over: Partial<AgreementTerms> = {}): AgreementTerms => ({ scope: 'all', noticeTurns: 1, ...over });
const next = (as: readonly Agreement[]) => `a${as.length + 1}`;
const TURN = 5;
const PUBLIC: MessageAudience = { kind: 'public' };
const CUT: CardsInPlay = { inPlay: ['Diplomacy', 'Sanctions', 'Reinforcement'], sanctionsPercentage: 0.3 };
const BOOST: CardsInPlay = { ...CUT, sanctionsPercentage: -0.3 };

const agreed = (over: Partial<AgreementTerms> = {}) => newAgreement('a1', P, 'agreed', 2, terms(over));

const check = (
  commitments: Commitment[],
  o: { moves?: OrderMove[]; agreements?: Agreement[]; cards?: CardsInPlay | undefined; audience?: MessageAudience; pacts?: Agreement[] } = {},
) =>
  checkCommitments({
    graph,
    board: b,
    me: ME,
    turn: TURN,
    players,
    agreements: o.agreements ?? [],
    pacts: o.pacts ?? [],
    nextAgreementId: next,
    commitments,
    moves: o.moves ?? [],
    source: 'plan',
    audience: o.audience ?? PUBLIC,
    ...('cards' in o ? { cards: o.cards } : { cards: CUT }),
  });
const one = (c: Commitment, o: Parameters<typeof check>[1] = {}) => check([c], o).checks[0]!;

describe('card-play: checked when declared', () => {
  it('a Sanctions promise on an opponent, when the card is complete, is carried and recorded', () => {
    const c = one({ kind: 'card-play', card: 'Sanctions', with: P, players: [OTHER], due: 'when-complete' });
    expect(c.refused).toBeUndefined();
    expect(c.carried).toMatch(/play Sanctions on player 30 once a whole card is complete/);
    expect(c.record).toEqual({ sentTurn: TURN, kind: 'card-play', card: 'Sanctions', with: P, players: [OTHER], due: 'when-complete' });
  });

  it('a Diplomacy promise between me and one the partner picks, by a turn', () => {
    const c = one({ kind: 'card-play', card: 'Diplomacy', players: [ME], among: [P, OTHER], due: { byTurn: 7 } });
    expect(c.refused).toBeUndefined();
    expect(c.carried).toMatch(/play Diplomacy on player 10 and one of players 20 and 30 by turn 7/);
    expect(c.record).toMatchObject({ kind: 'card-play', card: 'Diplomacy', players: [ME], among: [P, OTHER], due: { byTurn: 7 } });
  });

  it('refuses a card not in the game, or with the settings unread', () => {
    expect(one({ kind: 'card-play', card: 'Sanctions', players: [P], due: 'when-complete' }, { cards: { inPlay: ['Diplomacy'], sanctionsPercentage: null } }).refused).toMatch(
      /Sanctions is not in this game's cards/,
    );
    expect(one({ kind: 'card-play', card: 'Sanctions', players: [P], due: 'when-complete' }, { cards: undefined }).refused).toMatch(/cards in play could not be read/);
  });

  it('refuses a card that is not played on players', () => {
    expect(one({ kind: 'card-play', card: 'Bomb' as 'Sanctions', players: [P], due: 'when-complete' }).refused).toMatch(/only Diplomacy and Sanctions/);
  });

  it('refuses the wrong number of targets, a player named twice, and an `among` of one', () => {
    expect(one({ kind: 'card-play', card: 'Diplomacy', players: [ME], due: 'when-complete' }).refused).toMatch(/Diplomacy names two players/);
    expect(one({ kind: 'card-play', card: 'Sanctions', players: [P, OTHER], due: 'when-complete' }).refused).toMatch(/Sanctions names one player/);
    expect(one({ kind: 'card-play', card: 'Diplomacy', players: [P, P], due: 'when-complete' }).refused).toMatch(/named twice/);
    expect(one({ kind: 'card-play', card: 'Sanctions', among: [P], due: 'when-complete' }).refused).toMatch(/`among` names two or more/);
    expect(one({ kind: 'card-play', card: 'Diplomacy', players: [ME], among: [ME, P], due: 'when-complete' }).refused).toMatch(/named twice/);
  });

  it('refuses a target not in the game or out of it', () => {
    expect(one({ kind: 'card-play', card: 'Sanctions', players: [99], due: 'when-complete' }).refused).toMatch(/player 99 is not in this game/);
    expect(one({ kind: 'card-play', card: 'Sanctions', players: [OUT], due: 'when-complete' }).refused).toMatch(/player 40 is no longer playing/);
  });

  it('Sanctions: me only when the card raises income; an opponent only when it cuts', () => {
    expect(one({ kind: 'card-play', card: 'Sanctions', players: [ME], due: 'when-complete' }).refused).toMatch(/cuts the target's income.*not on you/);
    expect(one({ kind: 'card-play', card: 'Sanctions', players: [ME], due: 'when-complete' }, { cards: BOOST }).refused).toBeUndefined();
    expect(one({ kind: 'card-play', card: 'Sanctions', players: [P], due: 'when-complete' }, { cards: BOOST }).refused).toMatch(/raises the target's income/);
    expect(one({ kind: 'card-play', card: 'Sanctions', players: [ME], due: 'when-complete' }, { cards: { ...CUT, sanctionsPercentage: null } }).refused).toMatch(
      /percentage could not be read/,
    );
  });

  it('Diplomacy: never between me and myself or two of my side', () => {
    const team: RelationPlayer[] = players.map((p) => (p.id === ME || p.id === OTHER ? { ...p, team: 1 } : { ...p, team: 2 }));
    const r = checkCommitments({
      graph, board: b, me: ME, turn: TURN, players: team, agreements: [], nextAgreementId: next, moves: [], source: 'plan', audience: PUBLIC, cards: CUT,
      commitments: [{ kind: 'card-play', card: 'Diplomacy', players: [ME, OTHER], due: 'when-complete' }],
    });
    expect(r.checks[0]!.refused).toMatch(/one side/);
  });

  it('refuses a byTurn already past, a promise to myself, and an unread promisee', () => {
    expect(one({ kind: 'card-play', card: 'Sanctions', players: [P], due: { byTurn: 4 } }).refused).toMatch(/turn 4 is before this turn \(5\)/);
    expect(one({ kind: 'card-play', card: 'Sanctions', with: ME, players: [P], due: 'when-complete' }).refused).toMatch(/yourself/);
    expect(
      one({ kind: 'card-play', card: 'Sanctions', with: P, players: [OTHER], due: 'when-complete' }, { audience: { kind: 'private', to: OTHER } }).refused,
    ).toMatch(/player 20, the player promised, would never read it/);
  });
});

describe('cardPlayHonours and cardPlayLapsed', () => {
  const rec = (c: Partial<Extract<RecordedCommitment, { kind: 'card-play' }>>): Extract<RecordedCommitment, { kind: 'card-play' }> => ({
    id: 'c1', sentTurn: 4, kind: 'card-play', card: 'Diplomacy', players: [ME], among: [P, OTHER], due: 'when-complete', ...c,
  });
  it('a play honours the fixed targets and one of `among`, in any order', () => {
    expect(cardPlayHonours(rec({}), { card: 'Diplomacy', players: [OTHER, ME] })).toBe(true);
    expect(cardPlayHonours(rec({}), { card: 'Diplomacy', players: [P, OTHER] })).toBe(false);
    expect(cardPlayHonours(rec({}), { card: 'Sanctions', players: [P] })).toBe(false);
    expect(cardPlayHonours(rec({ card: 'Sanctions', players: [P], among: undefined }), { card: 'Sanctions', players: [P] })).toBe(true);
    expect(cardPlayHonours(rec({ card: 'Sanctions', players: undefined, among: [P, OTHER] }), { card: 'Sanctions', players: [OTHER] })).toBe(true);
  });
  it('a byTurn promise lapses once its turn has passed unplayed; when-complete and a fulfilled one never do', () => {
    expect(cardPlayLapsed(rec({ due: { byTurn: 6 } }), 7)).toBe(true);
    expect(cardPlayLapsed(rec({ due: { byTurn: 6 } }), 6)).toBe(false);
    expect(cardPlayLapsed(rec({ due: { byTurn: 6 }, fulfilledTurn: 6 }), 7)).toBe(false);
    expect(cardPlayLapsed(rec({}), 99)).toBe(false);
  });
});

describe('exception: checked when declared', () => {
  it('lets the partner take covered territories of mine on given turns, as a `theirs` exception, linked from the ledger', () => {
    const r = check([{ kind: 'exception', agreement: 'a1', territories: [4, 3], fromTurn: 5, toTurn: 6, leave: 1 }], { agreements: [agreed()] });
    const c = r.checks[0]!;
    expect(c.refused).toBeUndefined();
    expect(c.carried).toMatch(/player 20 may take territories 3 and 4 on turns 5–6.*at most 1 army left/);
    expect(c.change?.agreement.exceptions).toEqual([{ id: 'e1', direction: 'theirs', territories: [3, 4], fromTurn: 5, toTurn: 6, recordedTurn: 5, leave: 1 }]);
    expect(c.record).toEqual({ sentTurn: TURN, kind: 'exception', agreement: 'a1', with: P, exception: 'e1' });
    expect(r.agreements[0]!.exceptions).toHaveLength(1);
  });

  it('numbers after the agreement\'s own exceptions', () => {
    const a = withExceptions(agreed(), [{ direction: 'mine', territories: [5], fromTurn: 3, toTurn: 3, recordedTurn: 3 }]);
    expect(one({ kind: 'exception', agreement: 'a1', territories: [4], fromTurn: 5, toTurn: 5 }, { agreements: [a] }).record).toMatchObject({ exception: 'e2' });
  });

  it('refuses an agreement not active or in notice, or not in the ledger', () => {
    expect(one({ kind: 'exception', agreement: 'a9', territories: [4], fromTurn: 5, toTurn: 5 }).refused).toMatch(/no agreement a9/);
    const proposed = newAgreement('a1', P, 'proposed-by-me', 4, terms());
    expect(one({ kind: 'exception', agreement: 'a1', territories: [4], fromTurn: 5, toTurn: 5 }, { agreements: [proposed] }).refused).toMatch(/is proposed/);
    const ended = (transitionAgreement(agreed(), 'ended', 4) as { agreement: Agreement }).agreement;
    expect(one({ kind: 'exception', agreement: 'a1', territories: [4], fromTurn: 5, toTurn: 5 }, { agreements: [ended] }).refused).toMatch(/over/);
  });

  it('an agreement in notice still takes one', () => {
    const notice = (transitionAgreement(agreed({ noticeTurns: 3 }), 'notice-by-me', 4) as { agreement: Agreement }).agreement;
    expect(one({ kind: 'exception', agreement: 'a1', territories: [4], fromTurn: 5, toTurn: 5 }, { agreements: [notice] }).refused).toBeUndefined();
  });

  it('refuses a territory not mine, one the agreement does not cover, turns backwards or past', () => {
    expect(one({ kind: 'exception', agreement: 'a1', territories: [5], fromTurn: 5, toTurn: 5 }, { agreements: [agreed()] }).refused).toMatch(/territory 5 is not yours/);
    expect(
      one({ kind: 'exception', agreement: 'a1', territories: [1], fromTurn: 5, toTurn: 5 }, { agreements: [agreed({ scope: { territories: [4, 5] } })] }).refused,
    ).toMatch(/does not cover territory 1/);
    expect(one({ kind: 'exception', agreement: 'a1', territories: [4], fromTurn: 6, toTurn: 5 }, { agreements: [agreed()] }).refused).toMatch(/backwards/);
    expect(one({ kind: 'exception', agreement: 'a1', territories: [4], fromTurn: 4, toTurn: 5 }, { agreements: [agreed()] }).refused).toMatch(/before this turn/);
  });

  it('refuses when the partner would not read the message', () => {
    expect(
      one({ kind: 'exception', agreement: 'a1', territories: [4], fromTurn: 5, toTurn: 5 }, { agreements: [agreed()], audience: { kind: 'private', to: OTHER } }).refused,
    ).toMatch(/player 20, the truce's partner, would never read it/);
  });

  it('a pact I am in takes it too, recorded with its parties', () => {
    const pact: Agreement = { ...newAgreement('p1', P, 'agreed', 2, terms()), parties: [ME, P, OTHER], source: 'ledger' };
    const c = one({ kind: 'exception', agreement: 'p1', territories: [4], fromTurn: 5, toTurn: 5 }, { pacts: [pact] });
    expect(c.refused).toBeUndefined();
    expect(c.record).toEqual({ sentTurn: TURN, kind: 'exception', agreement: 'p1', with: P, exception: 'e1', parties: [P, OTHER] });
  });

  describe("an exception's parties: some partners of a pact only", () => {
    const pact = (): Agreement => ({ ...newAgreement('p1', P, 'agreed', 2, terms()), parties: [ME, P, OTHER], source: 'ledger' });
    const ex = (parties: number[]): Commitment => ({ kind: 'exception', agreement: 'p1', territories: [4], fromTurn: 5, toTurn: 5, parties });

    it('is recorded on the exception and the commitment, and only those partners need read the message', () => {
      const c = one(ex([P]), { pacts: [pact()], audience: { kind: 'private', to: P } });
      expect(c.refused).toBeUndefined();
      expect(c.change?.agreement.exceptions).toEqual([{ id: 'e1', direction: 'theirs', territories: [4], fromTurn: 5, toTurn: 5, recordedTurn: 5, parties: [P] }]);
      expect(c.record).toEqual({ sentTurn: TURN, kind: 'exception', agreement: 'p1', with: P, exception: 'e1', parties: [P] });
      expect(c.carried).toMatch(/players 20 may take territory 4|player 20 may take territory 4/);
    });

    it('refused when a named partner would not read it', () => {
      expect(one(ex([OTHER]), { pacts: [pact()], audience: { kind: 'private', to: P } }).refused).toMatch(/player 30/);
    });

    it('refused when it names me or a player outside the pact; deduplicated and sorted', () => {
      expect(one(ex([ME]), { pacts: [pact()] }).refused).toMatch(/`parties` must be partners of pact p1: player 10 is you/);
      expect(one(ex([OUT]), { pacts: [pact()] }).refused).toMatch(/player 40 is not one/);
      expect(one(ex([OTHER, P, OTHER]), { pacts: [pact()] }).change?.agreement.exceptions?.[0]?.parties).toEqual([P, OTHER]);
    });

    it('on a two-party truce only the partner, and nothing stored', () => {
      const c = one({ kind: 'exception', agreement: 'a1', territories: [4], fromTurn: 5, toTurn: 5, parties: [P] }, { agreements: [agreed()] });
      expect(c.refused).toBeUndefined();
      expect(c.change?.agreement.exceptions?.[0]).not.toHaveProperty('parties');
      expect(one({ kind: 'exception', agreement: 'a1', territories: [4], fromTurn: 5, toTurn: 5, parties: [OTHER] }, { agreements: [agreed()] }).refused).toMatch(
        /the partner of agreement a1: player 30 is not one/,
      );
    });
  });
});

describe('commitmentWarnings: the new kinds', () => {
  const card = (c: Partial<Extract<RecordedCommitment, { kind: 'card-play' }>> = {}): RecordedCommitment => ({
    id: 'c1', sentTurn: 4, kind: 'card-play', card: 'Sanctions', with: P, players: [OTHER], due: 'when-complete', ...c,
  });
  const warn = (
    commitments: RecordedCommitment[],
    o: { moves?: OrderMove[]; agreements?: Agreement[]; cardPlays?: { card: string; players: number[] }[]; held?: string[]; deploys?: { territory: number; armies: number }[]; turn?: number; board?: typeof b } = {},
  ) =>
    commitmentWarnings({
      commitments,
      agreements: o.agreements ?? [],
      graph,
      board: o.board ?? b,
      me: ME,
      turn: o.turn ?? TURN,
      moves: o.moves ?? [],
      ...(o.cardPlays ? { cardPlays: o.cardPlays } : {}),
      ...(o.held ? { held: o.held } : {}),
      ...(o.deploys ? { deploys: o.deploys } : {}),
    });

  it('without the card plays and the hand, a card promise draws nothing (today\'s output)', () => {
    expect(warn([card()])).toEqual([]);
  });

  it('a when-complete promise warns while a whole card is held and no order plays it on a promised target', () => {
    expect(warn([card()], { cardPlays: [], held: ['Sanctions'] })).toEqual([
      expect.objectContaining({ commitment: 'c1', kind: 'card-play', with: P, moves: [], text: expect.stringMatching(/promised player 20 to play Sanctions on player 30 once a whole card is complete: you hold one and no order here plays it/) }),
    ]);
    expect(warn([card()], { cardPlays: [], held: [] })).toEqual([]);
    expect(warn([card()], { cardPlays: [{ card: 'Sanctions', players: [OTHER] }], held: ['Sanctions'] })).toEqual([]);
    expect(warn([card()], { cardPlays: [{ card: 'Sanctions', players: [P] }], held: ['Sanctions'] })[0]?.text).toMatch(/the Sanctions played goes on player 20, not a target promised/);
  });

  it('a byTurn promise warns on its last turn only, and never once fulfilled or lapsed', () => {
    const c = card({ due: { byTurn: 7 } });
    expect(warn([c], { cardPlays: [], held: ['Sanctions'] })).toEqual([]);
    expect(warn([c], { cardPlays: [], held: ['Sanctions'], turn: 7 })[0]?.text).toMatch(/by turn 7: you hold one/);
    expect(warn([c], { cardPlays: [], held: ['Sanctions'], turn: 8 })).toEqual([]);
    expect(warn([card({ fulfilledTurn: 5 })], { cardPlays: [], held: ['Sanctions'] })).toEqual([]);
  });

  describe('a territory exception', () => {
    // Player 20 may take 4 on turns 5–6, at most 2 armies left there.
    const a = withExceptions(agreed(), [{ direction: 'theirs', territories: [4], fromTurn: 5, toTurn: 6, recordedTurn: 5, leave: 2 }]);
    const link: RecordedCommitment = { id: 'c2', sentTurn: 5, kind: 'exception', agreement: 'a1', with: P, exception: 'e1' };

    it('without deploys, the leave count is not checked', () => {
      expect(warn([link], { agreements: [a] })).toEqual([]);
    });

    it('warns when more than the promised armies stay, never for fewer', () => {
      // 9 on 4, 2 deployed, 7 moved out: 4 left.
      const w = warn([link], { agreements: [a], deploys: [{ territory: 4, armies: 2 }], moves: [{ from: 4, to: 3, armies: 7, transferOnly: true }] });
      expect(w).toEqual([
        expect.objectContaining({ commitment: 'c2', kind: 'exception', with: P, text: expect.stringMatching(/at most 2 armies on territory 4: these orders leave 4 there/) }),
      ]);
      expect(warn([link], { agreements: [a], deploys: [], moves: [{ from: 4, to: 3, armies: 8 }] })).toEqual([]);
      expect(warn([link], { agreements: [a], deploys: [], moves: [{ from: 4, to: 3, armies: 9 }] })).toEqual([]);
      expect(warn([link], { agreements: [a], deploys: [], turn: 7 })).toEqual([]);
    });

    it('a move out whose armies are unknown leaves the count unchecked; a move in is named as not counted', () => {
      expect(warn([link], { agreements: [a], deploys: [], moves: [{ from: 4, to: 3 }] })).toEqual([]);
      const w = warn([link], { agreements: [a], deploys: [], moves: [{ from: 4, to: 3, armies: 7 }, { from: 3, to: 4, armies: 3 }] });
      expect(w).toEqual([expect.objectContaining({ unchecked: true, text: expect.stringMatching(/move 2 \(3 → 4\) brings armies in, not counted/) })]);
    });

    it('my own attack on a ceded territory the partner holds now warns', () => {
      const ceded = withExceptions(agreed(), [{ direction: 'theirs', territories: [5], fromTurn: 5, toTurn: 6, recordedTurn: 5 }]);
      const w = warn([link], { agreements: [ceded], moves: [{ from: 4, to: 5 }] });
      expect(w).toEqual([expect.objectContaining({ moves: [{ index: 0, from: 4, to: 5 }], text: expect.stringMatching(/move 1 \(4 → 5\) attacks it/) })]);
      expect(warn([link], { agreements: [ceded], moves: [{ from: 4, to: 5, transferOnly: true }] })).toEqual([]);
    });

    it('retaking a ceded territory from a third player is no broken promise', () => {
      const ceded = withExceptions(agreed(), [{ direction: 'theirs', territories: [5], fromTurn: 5, toTurn: 6, recordedTurn: 5 }]);
      const third = board([mine(1, 3), mine(2, 3), mine(3, 3), mine(4, 9), mine(5, 4, OTHER), mine(6, 2, P), neutral(7, 2)]);
      expect(warn([link], { agreements: [ceded], moves: [{ from: 4, to: 5 }], board: third })).toEqual([]);
    });

    it('on a pact, any party holding a ceded territory counts', () => {
      const ceded = withExceptions(agreed(), [{ direction: 'theirs', territories: [5], fromTurn: 5, toTurn: 6, recordedTurn: 5 }]);
      const second = board([mine(1, 3), mine(2, 3), mine(3, 3), mine(4, 9), mine(5, 4, OTHER), mine(6, 2, P), neutral(7, 2)]);
      const pact: RecordedCommitment = { ...link, parties: [P, OTHER] };
      expect(warn([pact], { agreements: [ceded], moves: [{ from: 4, to: 5 }], board: second })).toEqual([
        expect.objectContaining({ moves: [{ index: 0, from: 4, to: 5 }], text: expect.stringMatching(/move 1 \(4 → 5\) attacks it/) }),
      ]);
    });
  });
});
