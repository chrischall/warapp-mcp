// The card clock: when each card can first be in a hand, from the game's card settings alone
// (pieces per card, starting pieces, guaranteed pieces per turn, pieces handed out per turn).
import { describe, expect, it } from 'vitest';
import { normalizeSettings } from '../../src/normalize.js';
import { capturePieceValue, cardArmiesBy, cardArmyCeiling, cardClock, cardOdds, cardOddsWithin, reinforcementHand, turnsToCard } from '../../src/strategy/card-clock.js';
import { fixtureSettings } from '../analysis/helpers.js';

const card = (o: Record<string, unknown>) => ({ NumPieces: 4, InitialPieces: 0, MinimumPiecesPerTurn: 0, Weight: 1, ...o });
const settings = (raw: Record<string, unknown>) => normalizeSettings(raw);

describe('cardClock', () => {
  it('is absent when no card is in play', () => {
    expect(cardClock(settings({ ReinforcementCard: 'none', BombCard: 'none' }))).toBeUndefined();
    expect(cardClock(undefined)).toBeUndefined();
  });

  it('a fixed hand-out: the minimums use up every piece, so the schedule is exact for everyone', () => {
    const clock = cardClock(
      settings({
        NumberOfCardsToReceiveEachTurn: 2,
        ReinforcementCard: card({ NumPieces: 4, MinimumPiecesPerTurn: 1, FixedArmies: 4 }),
        OrderDelayCard: card({ NumPieces: 5, InitialPieces: 1, MinimumPiecesPerTurn: 1 }),
        MaxCardsHold: 3,
        CardPlayingsFogged: false,
        CardsHoldingAndReceivingFogged: true,
      }),
    )!;
    expect(clock).toMatchObject({ piecesPerTurn: 2, randomPerTurn: 0, fixed: true, maxCardsHold: 3, handsHidden: true, playsHidden: false });
    // 4 pieces at 1 a turn: complete at the end of the 4th capturing turn, playable on turn 5.
    expect(clock.cards.find((c) => c.card === 'Reinforcement')).toMatchObject({
      pieces: 4,
      capturingTurns: { fastest: 4, guaranteed: 4 },
      firstPlayableTurn: { fastest: 5, guaranteed: 5 },
      // The first three cards come after 4, 8 and 12 capturing turns.
      cardsAfter: { fastest: [4, 8, 12], guaranteed: [4, 8, 12] },
      pieceValue: 1,
    });
    // One piece to start with: 4 more needed.
    expect(clock.cards.find((c) => c.card === 'Order Delay')).toMatchObject({
      initialPieces: 1,
      capturingTurns: { fastest: 4, guaranteed: 4 },
      firstPlayableTurn: { fastest: 5, guaranteed: 5 },
      cardsAfter: { fastest: [4, 9, 14], guaranteed: [4, 9, 14] },
    });
  });

  it('pieces drawn by weight: the fastest case gives a card every random piece, and only a minimum is guaranteed', () => {
    // The anonymized lobby fixture: 6 pieces a turn, 1 of them always Reinforcement.
    const clock = cardClock(fixtureSettings())!;
    expect(clock).toMatchObject({ piecesPerTurn: 6, randomPerTurn: 5, fixed: false });
    expect(clock.cards.map((c) => c.card)).toEqual(['Reinforcement', 'Blockade', 'Airlift', 'Diplomacy', 'Sanctions', 'Reconnaissance']);
    // Reinforcement: 5 pieces; all 6 pieces of a turn can be its own, 1 is certain.
    expect(clock.cards[0]).toMatchObject({ capturingTurns: { fastest: 1, guaranteed: 5 }, firstPlayableTurn: { fastest: 2, guaranteed: 6 } });
    // Blockade: 8 pieces, 4 to start with, no minimum: one lucky turn completes it, nothing guarantees it.
    expect(clock.cards[1]).toMatchObject({ capturingTurns: { fastest: 1, guaranteed: null }, firstPlayableTurn: { fastest: 2, guaranteed: null } });
    // Sanctions: 8 pieces from 0 at up to 5 random pieces a turn.
    expect(clock.cards.find((c) => c.card === 'Sanctions')).toMatchObject({ capturingTurns: { fastest: 2, guaranteed: null }, firstPlayableTurn: { fastest: 3, guaranteed: null } });
  });

  it('a card whose starting pieces already make one is playable on turn 1', () => {
    const clock = cardClock(settings({ NumberOfCardsToReceiveEachTurn: 1, BombCard: card({ NumPieces: 3, InitialPieces: 3, MinimumPiecesPerTurn: 1 }) }))!;
    expect(clock.cards[0]).toMatchObject({ card: 'Bomb', capturingTurns: { fastest: 0, guaranteed: 0 }, firstPlayableTurn: { fastest: 1, guaranteed: 1 } });
  });

  it('a card with no weight and no minimum never comes by itself', () => {
    const clock = cardClock(
      settings({
        NumberOfCardsToReceiveEachTurn: 1,
        AirliftCard: card({ NumPieces: 3, Weight: 0 }),
        GiftCard: card({ NumPieces: 2, MinimumPiecesPerTurn: 1 }),
      }),
    )!;
    expect(clock.cards.find((c) => c.card === 'Airlift')).toMatchObject({ capturingTurns: { fastest: null, guaranteed: null }, firstPlayableTurn: { fastest: null, guaranteed: null } });
  });

  it('raises the pieces per turn to the sum of the minimums, as the game does', () => {
    const clock = cardClock(
      settings({
        NumberOfCardsToReceiveEachTurn: 1,
        ReinforcementCard: card({ MinimumPiecesPerTurn: 1 }),
        SpyCard: card({ MinimumPiecesPerTurn: 2 }),
      }),
    )!;
    expect(clock).toMatchObject({ piecesPerTurn: 3, randomPerTurn: 0, fixed: true });
  });

  it('carries leftover pieces over: 5 pieces at 2 a turn come after 3, 5 and 8 capturing turns, not every 3', () => {
    const clock = cardClock(settings({ NumberOfCardsToReceiveEachTurn: 2, BombCard: card({ NumPieces: 5, MinimumPiecesPerTurn: 2 }) }))!;
    expect(clock.cards[0]!.cardsAfter).toEqual({ fastest: [3, 5, 8], guaranteed: [3, 5, 8] });
  });

  it('when only one card can be drawn at random, the random pieces are its own for certain', () => {
    const clock = cardClock(
      settings({
        NumberOfCardsToReceiveEachTurn: 3,
        ReinforcementCard: card({ NumPieces: 6, MinimumPiecesPerTurn: 1, Weight: 1 }),
        SpyCard: card({ NumPieces: 4, MinimumPiecesPerTurn: 1, Weight: 0 }),
      }),
    )!;
    // 1 guaranteed + the 1 random piece, which can only be a Reinforcement piece: 2 a turn.
    expect(clock).toMatchObject({ piecesPerTurn: 3, randomPerTurn: 1, fixed: true });
    expect(clock.cards.find((c) => c.card === 'Reinforcement')).toMatchObject({ capturingTurns: { fastest: 3, guaranteed: 3 } });
    expect(clock.cards.find((c) => c.card === 'Spy')).toMatchObject({ capturingTurns: { fastest: 4, guaranteed: 4 } });
  });

  it('does not call the hand-out fixed when the pieces per turn could not be read', () => {
    const clock = cardClock(settings({ ReinforcementCard: card({ MinimumPiecesPerTurn: 1 }) }))!;
    expect(clock).toMatchObject({ piecesPerTurn: 1, fixed: false, piecesPerTurnKnown: false });
  });

  it('counts per player, and says so: a team shares one hand', () => {
    expect(cardClock(fixtureSettings())!.perPlayer).toMatch(/team/);
  });

  it('gives no piece value when the Reinforcement card is not a fixed number of armies', () => {
    const clock = cardClock(settings({ NumberOfCardsToReceiveEachTurn: 1, ReinforcementCard: card({ MinimumPiecesPerTurn: 1 }) }))!;
    expect(clock.cards[0]!.pieceValue).toBeUndefined();
  });
});

describe('capturePieceValue (#127): what a turn with a capture is worth in card pieces', () => {
  it('a fixed Reinforcement card: its expected pieces a capturing turn × its armies over its pieces', () => {
    // 2 pieces a turn, 1 of them always Reinforcement, the other drawn between it and Order Delay
    // (equal weights): 1.5 Reinforcement pieces a turn, at 5 armies / 4 pieces.
    const v = capturePieceValue(
      settings({
        NumberOfCardsToReceiveEachTurn: 2,
        ReinforcementCard: card({ NumPieces: 4, MinimumPiecesPerTurn: 1, FixedArmies: 5 }),
        OrderDelayCard: card({ NumPieces: 5 }),
      }),
    );
    expect(v).toMatchObject({ armies: 1.88, reinforcementPieces: 1.5, armiesPerCard: 5, pieces: 4 });
    expect(v.why).toMatch(/1\.5 Reinforcement pieces/);
  });

  it('a progressive card is valued at the armies of the Reinforcement card in hand', () => {
    const s = fixtureSettings(); // Mode 1, no FixedArmies: 1 + 5 × 1/6 Reinforcement pieces of 5.
    expect(capturePieceValue(s).armies).toBeNull();
    expect(capturePieceValue(s).why).toMatch(/not a fixed number of armies/);
    const v = capturePieceValue(s, 12);
    expect(v.armies).toBeCloseTo((1 + 5 / 6) * (12 / 5), 1);
    expect(v.why).toMatch(/the Reinforcement card in hand \(12 armies\)/);
  });

  it('no Reinforcement card in play: the other cards have no army value here', () => {
    const v = capturePieceValue(settings({ NumberOfCardsToReceiveEachTurn: 1, BombCard: card({ MinimumPiecesPerTurn: 1 }) }));
    expect(v.armies).toBeNull();
    expect(v.why).toMatch(/no Reinforcement card/);
    expect(capturePieceValue(undefined).armies).toBeNull();
  });

  it('a Reinforcement card that is never drawn is worth nothing a turn', () => {
    const v = capturePieceValue(
      settings({
        NumberOfCardsToReceiveEachTurn: 1,
        ReinforcementCard: card({ Weight: 0, FixedArmies: 5 }),
        BombCard: card({ MinimumPiecesPerTurn: 1 }),
      }),
    );
    expect(v.armies).toBe(0);
  });
});

describe('cardArmyCeiling (#205)', () => {
  it('a fixed Reinforcement card: the most armies cards can have added by a turn, capturing every turn', () => {
    const c = cardArmyCeiling(
      settings({
        NumberOfCardsToReceiveEachTurn: 2,
        ReinforcementCard: card({ NumPieces: 4, InitialPieces: 1, MinimumPiecesPerTurn: 0, FixedArmies: 5 }),
        SpyCard: card({ NumPieces: 3 }),
      }),
    )!;
    // Every random piece can be a Reinforcement piece: 2 a turn on top of the 1 it starts with.
    expect(c).toEqual({ armiesPerCard: 5, pieces: 4, initialPieces: 1, piecesPerTurn: 2 });
    // Turn 1: 1 piece, no card. Turn 3: 1 + 2 × 2 = 5 pieces, one card. Turn 5: 9 pieces, two.
    expect(cardArmiesBy(c, 1)).toBe(0);
    expect(cardArmiesBy(c, 3)).toBe(5);
    expect(cardArmiesBy(c, 5)).toBe(10);
  });

  it('cards that add no armies bound at nothing', () => {
    const c = cardArmyCeiling(settings({ NumberOfCardsToReceiveEachTurn: 1, SpyCard: card({}), BombCard: card({}) }))!;
    expect(cardArmiesBy(c, 20)).toBe(0);
  });

  it('no bound with a Gift card (another player can give it territories), a Reinforcement card of unknown armies, or a progressive one', () => {
    expect(cardArmyCeiling(settings({ NumberOfCardsToReceiveEachTurn: 1, GiftCard: card({}) }))).toBeUndefined();
    expect(cardArmyCeiling(settings({ NumberOfCardsToReceiveEachTurn: 1, ReinforcementCard: card({}) }))).toBeUndefined();
    expect(
      cardArmyCeiling(settings({ NumberOfCardsToReceiveEachTurn: 1, ReinforcementCard: card({ FixedArmies: 5, Mode: 'ProgressiveByNumberOfTurns' }) })),
    ).toBeUndefined();
    expect(cardArmyCeiling(settings({ ReinforcementCard: 'none' }))).toBeUndefined();
    // Without NumberOfCardsToReceiveEachTurn the random pieces a turn are unknown: no ceiling.
    expect(cardArmyCeiling(settings({ ReinforcementCard: card({ FixedArmies: 5, MinimumPiecesPerTurn: 1 }) }))).toBeUndefined();
  });
});

describe('reinforcementHand (#275 review): the Reinforcement cards a player can hold at once', () => {
  const r = (o: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    settings({ NumberOfCardsToReceiveEachTurn: 1, MaxCardsHold: 3, ReinforcementCard: card({ NumPieces: 2, FixedArmies: 7, ...o }), ...extra });
  it('counts the cards earned by a capture every turn, at most MaxCardsHold', () => {
    // 2 pieces a card, 1 a turn: turn 3 plays the 2 pieces of turns 1–2, turn 7 the 6 of turns 1–6.
    expect(reinforcementHand(r({}), 2)).toEqual({ cards: 0, armiesPerCard: 7 });
    expect(reinforcementHand(r({}), 3)).toEqual({ cards: 1, armiesPerCard: 7 });
    expect(reinforcementHand(r({}), 7)).toEqual({ cards: 3, armiesPerCard: 7 });
    expect(reinforcementHand(r({}), 20)).toEqual({ cards: 3, armiesPerCard: 7 });
    expect(reinforcementHand(r({}, { MaxCardsHold: undefined }), 20)?.cards).toBe(9);
  });
  it('says what it cannot count, and nothing when no Reinforcement card is in play', () => {
    expect(reinforcementHand(r({}, { NumberOfCardsToReceiveEachTurn: undefined }), 9)).toEqual({ cards: null, armiesPerCard: 7 });
    expect(reinforcementHand(r({ Mode: 'ProgressiveByNumberOfTurns' }), 9)?.armiesPerCard).toBeNull();
    expect(reinforcementHand(settings({ NumberOfCardsToReceiveEachTurn: 1, SpyCard: card({}) }), 9)).toBeUndefined();
  });
});

describe('turnsToCard: capturing turns to the next card, from the pieces held now (play-session request)', () => {
  it('counts from the pieces held: the minimum alone is guaranteed, every random piece is the fastest', () => {
    // The lobby fixture: 6 pieces a turn, 1 always Reinforcement, 5 random among the six cards.
    const clock = cardClock(fixtureSettings())!;
    // Reinforcement 2 of 5: 3 more, 1 a turn guaranteed, 6 a turn at best.
    expect(turnsToCard(clock, 'Reinforcement', 2)).toEqual({ guaranteed: 3, fastest: 1 });
    // Sanctions 6 of 8: no minimum, so nothing guarantees it; 5 random pieces a turn at best.
    expect(turnsToCard(clock, 'Sanctions', 6)).toEqual({ guaranteed: null, fastest: 1 });
    expect(turnsToCard(clock, 'Sanctions', 0)).toEqual({ guaranteed: null, fastest: 2 });
    // A card not in play is unknown.
    expect(turnsToCard(clock, 'Bomb', 0)).toBeUndefined();
  });

  it('a card that is the only one drawn at random gets every random piece for certain', () => {
    const clock = cardClock(
      settings({
        NumberOfCardsToReceiveEachTurn: 3,
        ReinforcementCard: card({ NumPieces: 6, MinimumPiecesPerTurn: 1, Weight: 0 }),
        DiplomacyCard: card({ NumPieces: 6, Weight: 1 }),
      }),
    )!;
    // Diplomacy 5 of 6: all 2 random pieces are Diplomacy's.
    expect(turnsToCard(clock, 'Diplomacy', 5)).toEqual({ guaranteed: 1, fastest: 1 });
    expect(turnsToCard(clock, 'Diplomacy', 1)).toEqual({ guaranteed: 3, fastest: 3 });
    // Reinforcement weight 0: its minimum is the whole rate.
    expect(turnsToCard(clock, 'Reinforcement', 4)).toEqual({ guaranteed: 2, fastest: 2 });
  });

  it('is null when the pieces per turn are not in the settings (never a guess)', () => {
    const clock = cardClock(settings({ ReinforcementCard: card({ NumPieces: 5, MinimumPiecesPerTurn: 1 }) }))!;
    expect(clock.piecesPerTurnKnown).toBe(false);
    expect(turnsToCard(clock, 'Reinforcement', 2)).toBeNull();
  });
});

describe('cardOdds: the chance a card completes within n capturing turns (a GUESS at the draw model, unverified live)', () => {
  // The lobby fixture: 6 pieces a turn, Reinforcement minimum 1, six cards all weight 1: 5 random pieces a turn, p = 1/6.
  const clock = cardClock(fixtureSettings())!;
  const within = (card: string, held: number) => [1, 2, 3].map((n) => Math.round(cardOdds(clock, card, held, n)! * 100) / 100);

  it('one independent draw per random piece, by weight, with replacement: exact binomial sums', () => {
    // Sanctions (8, no minimum): 1, 2 and 3 short.
    expect(within('Sanctions', 7)).toEqual([0.6, 0.84, 0.94]);
    expect(within('Sanctions', 6)).toEqual([0.2, 0.52, 0.74]);
    expect(within('Sanctions', 5)).toEqual([0.04, 0.22, 0.47]);
    // Reinforcement 3 of 5, minimum 1: 2 short, so one more random piece in turn 1, certain by turn 2.
    expect(within('Reinforcement', 3)).toEqual([0.6, 1, 1]);
    expect(cardOdds(clock, 'Sanctions', 7, 1)).toBeCloseTo(1 - (5 / 6) ** 5, 12);
  });

  it('cardOddsWithin rounds to 2 places for 1, 2 and 3 turns', () => {
    expect(cardOddsWithin(clock, 'Sanctions', 6)).toEqual({ within1: 0.2, within2: 0.52, within3: 0.74 });
    expect(cardOddsWithin(clock, 'Bomb', 0)).toBeUndefined();
  });

  it('is certain when nothing is needed, and 0 for a card never drawn with no minimum', () => {
    expect(cardOdds(clock, 'Sanctions', 8, 1)).toBe(1);
    expect(cardOdds(clock, 'Sanctions', 0, 0)).toBe(0);
    const w0 = cardClock(
      settings({
        NumberOfCardsToReceiveEachTurn: 3,
        ReinforcementCard: card({ NumPieces: 6, MinimumPiecesPerTurn: 1, Weight: 0 }),
        DiplomacyCard: card({ NumPieces: 6, Weight: 0 }),
        SanctionsCard: card({ NumPieces: 8, Weight: 2 }),
      }),
    )!;
    // Diplomacy weight 0, no minimum: never.
    expect(cardOddsWithin(w0, 'Diplomacy', 5)).toEqual({ within1: 0, within2: 0, within3: 0 });
    // Reinforcement weight 0: its minimum only, 1 a turn.
    expect(cardOddsWithin(w0, 'Reinforcement', 4)).toEqual({ within1: 0, within2: 1, within3: 1 });
    // Sanctions is the only card drawn at random: every random piece (2 a turn) is its own.
    expect(cardOddsWithin(w0, 'Sanctions', 4)).toEqual({ within1: 0, within2: 1, within3: 1 });
  });

  it('never rounds a chance that is not certain to 1, nor one that is not impossible to 0 (a "100%" may be promised)', () => {
    const skew = cardClock(
      settings({
        NumberOfCardsToReceiveEachTurn: 5,
        DiplomacyCard: card({ NumPieces: 6, Weight: 9 }),
        SanctionsCard: card({ NumPieces: 6, Weight: 1 }),
      }),
    )!;
    // Diplomacy 1 short, 5 draws at 0.9: 1 − 0.1^5, which rounds to 1.00 but is not certain.
    expect(cardOdds(skew, 'Diplomacy', 5, 1)).toBeLessThan(1);
    expect(cardOddsWithin(skew, 'Diplomacy', 5)).toEqual({ within1: 0.99, within2: 0.99, within3: 0.99 });
    // Sanctions 6 short, 5 draws at 0.1: impossible in one turn (0), tiny but possible in two (0.01, not 0).
    expect(cardOddsWithin(skew, 'Sanctions', 0)).toMatchObject({ within1: 0, within2: 0.01 });
  });

  it('is null when the pieces per turn are not in the settings, undefined for a card not in play', () => {
    const unknown = cardClock(settings({ ReinforcementCard: card({ NumPieces: 5, MinimumPiecesPerTurn: 1 }) }))!;
    expect(cardOdds(unknown, 'Reinforcement', 2, 1)).toBeNull();
    expect(cardOddsWithin(unknown, 'Reinforcement', 2)).toBeNull();
    expect(cardOdds(clock, 'Bomb', 0, 1)).toBeUndefined();
  });
});
