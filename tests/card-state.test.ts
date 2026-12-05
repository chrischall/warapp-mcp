// My card state (owner request 2026-11-24, Airlift part 1): whole cards by type and the pieces toward the next.
// Synthetic shapes only (made-up GUIDs and ids), in the decoded GameStanding's shape `readHand` reads.
import { describe, expect, it } from 'vitest';
import { cardState, cardsNextLine, countOf, heldCards, readPieces } from '../src/card-state.js';
import { fixtureSettings } from './analysis/helpers.js';
import { normalizeSettings } from '../src/normalize.js';

const ME = 123456;
const MATE = 222222;
const GA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const GB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const GC = 'cccccccccccccccccccccccccccccccc';
const inst = (id: string, type: number, armies?: number) =>
  armies !== undefined
    ? { $type: 'warlight.shared.ReinforcementCardInstance', c1: id, c2: armies, c3: type }
    : { $type: 'warlight.shared.NoParameterCardInstance', c1: id, c2: type };
type Entry = { cards: ReturnType<typeof inst>[]; pieces?: Array<[unknown, number]> };
const info = (entries: Record<number, Entry>) => ({
  $type: 'warlight.shared.LatestGameInfo',
  b: {
    $type: 'warlight.shared.GameStanding',
    q1: Object.entries(entries).map(([pid, e]) => [
      Number(pid),
      { $type: 'x.PlayerCards', z1: Number(pid), z2: e.pieces ?? [], z3: e.cards.map((c) => [c.c1, c]) },
    ]),
    q2: [],
  },
});
const SETTINGS = normalizeSettings({
  MaxCardsHold: 3,
  ReinforcementCard: { NumPieces: 5, FixedArmies: 5 },
  AirliftCard: { NumPieces: 4 },
});

describe('card state', () => {
  it('groups whole cards by type', () => {
    expect(heldCards([
      { id: GA, type: 6, name: 'Airlift' },
      { id: GB, type: 1, name: 'Reinforcement', armies: 5 },
      { id: GC, type: 6, name: 'Airlift' },
    ])).toEqual([
      { type: 1, name: 'Reinforcement', count: 1, armies: 5 },
      { type: 6, name: 'Airlift', count: 2 },
    ]);
  });

  it('reads the pieces dict by shape (type id → count), summing a team', () => {
    const i = info({ [ME]: { cards: [inst(GA, 6)], pieces: [[6, 3], [1, 2]] }, [MATE]: { cards: [], pieces: [[6, 1]] } });
    expect(readPieces(i, ME)).toEqual(new Map([[6, 3], [1, 2]]));
    expect(readPieces(i, [ME, MATE])).toEqual(new Map([[6, 4], [1, 2]]));
    // A key that is a record carrying the type id reads the same.
    expect(readPieces(info({ [ME]: { cards: [], pieces: [[{ $type: 'x.CardType', v: 6 }, 2]] } }), ME)).toEqual(new Map([[6, 2]]));
  });

  it('reads an entry with no pieces as none, and no entry as unknown', () => {
    expect(readPieces(info({ [ME]: { cards: [inst(GA, 6)] } }), ME)).toEqual(new Map());
    expect(readPieces(info({ [MATE]: { cards: [] } }), ME)).toBeUndefined();
    expect(readPieces(null, ME)).toBeUndefined();
  });

  it('gives the held cards, the limit and the pieces of each card in play', () => {
    const s = cardState(info({ [ME]: { cards: [inst(GA, 6), inst(GB, 6), inst(GC, 1, 5)], pieces: [[6, 3]] } }), ME, SETTINGS)!;
    expect(s.held).toEqual([
      { type: 1, name: 'Reinforcement', count: 1, armies: 5 },
      { type: 6, name: 'Airlift', count: 2 },
    ]);
    expect(s.total).toBe(3);
    expect(s.maxCardsHold).toBe(3);
    expect(s.pieces).toEqual([
      // No pieces per turn in these settings: the turns cannot be counted.
      { type: 1, name: 'Reinforcement', pieces: 0, of: 5, turnsAway: null, firstPlayableTurn: null, odds: null },
      { type: 6, name: 'Airlift', pieces: 3, of: 4, turnsAway: null, firstPlayableTurn: null, odds: null },
    ]);
    expect(s.note).toMatch(/UNVERIFIED/);
    expect(countOf(s, 'Airlift')).toBe(2);
    expect(countOf(s, 'Gift')).toBe(0);
  });

  it('says pieces are unknown when they cannot be read, and nothing without cards in play', () => {
    const s = cardState(info({ [MATE]: { cards: [] } }), ME, SETTINGS)!;
    expect(s.pieces).toBeNull();
    expect(s.held).toEqual([]);
    expect(cardState(info({}), ME, normalizeSettings({}))).toBeUndefined();
  });

  it("states each card's settings that change how it plays: the Sanctions percentage's sign and whom it goes on (owner request 2026-11-24)", () => {
    const settings = normalizeSettings({
      AirliftCard: { NumPieces: 4 },
      DiplomacyCard: { NumPieces: 4, Duration: 2 },
      SanctionsCard: { NumPieces: 10, Duration: 1, Percentage: -0.3 },
    });
    const s = cardState(info({ [ME]: { cards: [] } }), ME, settings)!;
    expect(s.settings).toEqual([
      { type: 8, name: 'Diplomacy', duration: 2 },
      { type: 9, name: 'Sanctions', duration: 1, percentage: -0.3, effect: 'boost', targets: 'your side' },
    ]);
    const cut = cardState(info({ [ME]: { cards: [] } }), ME, normalizeSettings({ SanctionsCard: { NumPieces: 4, Duration: 1, Percentage: 0.5 } }))!;
    expect(cut.settings).toEqual([{ type: 9, name: 'Sanctions', duration: 1, percentage: 0.5, effect: 'cut', targets: 'opponents' }]);
    // A game with no such card states none.
    expect(cardState(info({ [ME]: { cards: [] } }), ME, SETTINGS)!).not.toHaveProperty('settings');
  });
});

describe('cardsSeen (data audit 2026-12-01): each seat the standing sends cards for', async () => {
  const { cardsSeen } = await import('../src/card-state.js');
  it('lists whole cards and pieces per seat by GameFeed id; a seat with no entry is left out', () => {
    const i = info({ [ME]: { cards: [inst(GA, 6), inst(GB, 1, 5)], pieces: [[6, 3], [1, 1]] }, [MATE]: { cards: [], pieces: [[1, 2]] } });
    expect(cardsSeen(i, [{ id: 9001, inGameId: ME }, { id: 9002, inGameId: MATE }, { id: 9003, inGameId: 333333 }, { id: 9004 }])).toEqual([
      { player: 9001, whole: 2, pieces: { '1': 1, '6': 3 } },
      { player: 9002, whole: 0, pieces: { '1': 2 } },
    ]);
    expect(cardsSeen(null, [{ id: 9001, inGameId: ME }])).toEqual([]);
  });
});

describe('turns to each next card (play-session request): from the pieces held, assuming a capture every turn', () => {
  const CLOCKED = normalizeSettings({
    NumberOfCardsToReceiveEachTurn: 3,
    ReinforcementCard: { NumPieces: 6, MinimumPiecesPerTurn: 1, Weight: 0 },
    DiplomacyCard: { NumPieces: 6, Weight: 1 },
    SanctionsCard: { NumPieces: 8, Weight: 1 },
  });

  it('gives turnsAway and the first playable turn per card, and says what the figure assumes', () => {
    const s = cardState(info({ [ME]: { cards: [], pieces: [[8, 5], [9, 6]] } }), ME, CLOCKED, 7)!;
    expect(s.pieces).toEqual([
      // 6 more at 1 a turn (Reinforcement is never drawn): 6 capturing turns, turns 7–12, playable on 13.
      { type: 1, name: 'Reinforcement', pieces: 0, of: 6, turnsAway: { guaranteed: 6, fastest: 6 }, firstPlayableTurn: { guaranteed: 13, fastest: 13 }, odds: { within1: 0, within2: 0, within3: 0 } },
      // 1 more, up to 2 random a turn, no minimum: a capture this turn can complete it, playable next turn.
      // Odds: 2 random pieces a turn, each Diplomacy's or Sanctions' at 1/2 (the draw model is a guess).
      { type: 8, name: 'Diplomacy', pieces: 5, of: 6, turnsAway: { guaranteed: null, fastest: 1 }, firstPlayableTurn: { guaranteed: null, fastest: 8 }, odds: { within1: 0.75, within2: 0.94, within3: 0.98 } },
      { type: 9, name: 'Sanctions', pieces: 6, of: 8, turnsAway: { guaranteed: null, fastest: 1 }, firstPlayableTurn: { guaranteed: null, fastest: 8 }, odds: { within1: 0.25, within2: 0.69, within3: 0.89 } },
    ]);
    expect(s.turnsAwayNote).toMatch(/capture every turn/);
    expect(s.turnsAwayNote).toMatch(/UNVERIFIED/);
    expect(s.oddsNote).toMatch(/capture every turn/);
    expect(s.oddsNote).toMatch(/with replacement/);
    expect(s.oddsNote).toMatch(/UNVERIFIED guess/);
  });

  it('leaves the first playable turn out when the current turn is not known', () => {
    const s = cardState(info({ [ME]: { cards: [], pieces: [[8, 5]] } }), ME, CLOCKED)!;
    expect(s.pieces![1]).toEqual({ type: 8, name: 'Diplomacy', pieces: 5, of: 6, turnsAway: { guaranteed: null, fastest: 1 }, firstPlayableTurn: null, odds: { within1: 0.75, within2: 0.94, within3: 0.98 } });
  });

  it('is null, with the reason, when the pieces per turn are not in the settings', () => {
    const s = cardState(info({ [ME]: { cards: [], pieces: [[6, 3]] } }), ME, SETTINGS, 4)!;
    expect(s.pieces![1]).toMatchObject({ name: 'Airlift', turnsAway: null, firstPlayableTurn: null, odds: null });
    expect(s.oddsNote).toMatch(/pieces per turn/);
    expect(s.turnsAwayNote).toMatch(/pieces per turn/);
  });
});

describe('cardsNextLine: the one-line turns to each next card, for warapp_turn_queue', () => {
  const CLOCKED = normalizeSettings({
    NumberOfCardsToReceiveEachTurn: 3,
    ReinforcementCard: { NumPieces: 6, MinimumPiecesPerTurn: 1, Weight: 0 },
    DiplomacyCard: { NumPieces: 6, Weight: 1 },
    SanctionsCard: { NumPieces: 8, Weight: 1 },
  });
  it('names each card with its pieces and capturing turns, saying what it assumes', () => {
    const s = cardState(info({ [ME]: { cards: [], pieces: [[1, 4], [8, 5]] } }), ME, CLOCKED, 7)!;
    expect(cardsNextLine(s)).toBe(
      'Capturing turns to the next card, with the chance within 1/2 of them (a capture every turn; pieces and draw model UNVERIFIED): Reinforcement 4/6 in 2 (0%/100%); Diplomacy 5/6 in 1 at best, not guaranteed (75%/94%); Sanctions 0/8 in 4 at best, not guaranteed (0%/0%).',
    );
  });
  it('says the turns are unknown without pieces per turn, and is absent without a pieces read', () => {
    expect(cardsNextLine(cardState(info({ [ME]: { cards: [], pieces: [[6, 3]] } }), ME, SETTINGS)!)).toBe(
      "Turns to the next card unknown: the game's pieces per turn are not in its settings.",
    );
    expect(cardsNextLine(cardState(info({ [MATE]: { cards: [] } }), ME, SETTINGS)!)).toBeUndefined();
    expect(cardsNextLine(undefined)).toBeUndefined();
  });
  it('gives a range when the guaranteed figure is slower than the fastest', () => {
    const s = cardState(info({ [ME]: { cards: [], pieces: [[1, 2]] } }), ME, fixtureSettings(), 3)!;
    expect(cardsNextLine(s)).toMatch(/Reinforcement 2\/5 in 1–3 \(20%\/84%\);/);
  });
});
