// readCardState (warapp_get_game's card read) passes the current turn, so each card's first playable turn is counted
// from it (play-session request). Synthetic ids and a decoded standing in the shape readPieces reads.
import { describe, expect, it } from 'vitest';
import { normalizeGame } from '../src/normalize.js';
import { readCardState } from '../src/tools/card-state-view.js';
import type { LiveContext } from '../src/tools/live-context.js';

const FEED = '3312345644';
const IN_GAME = 123456;
const info = {
  $type: 'warlight.shared.LatestGameInfo',
  b: { $type: 'warlight.shared.GameStanding', q1: [[IN_GAME, { $type: 'x.PlayerCards', z1: IN_GAME, z2: [[8, 5]], z3: [] }]], q2: [] },
};
const game = normalizeGame({
  id: '12345678',
  state: 'Playing',
  numberOfTurns: '6',
  players: [{ id: FEED, name: 'Ann', state: 'Playing' }],
  settings: { NumberOfCardsToReceiveEachTurn: '2', DiplomacyCard: { NumPieces: '6', MinimumPiecesPerTurn: '0', Weight: '1' } },
});
const ctx = { myInviteToken: async () => Number(FEED) } as unknown as LiveContext;

describe('readCardState: turns to each next card', () => {
  it('counts the first playable turn from the turn being played', async () => {
    const r = await readCardState(ctx, game, info);
    // Turn 7 is being played (6 completed): a capture now completes Diplomacy at best, playable on turn 8.
    expect(r.cards?.pieces).toEqual([
      { type: 8, name: 'Diplomacy', pieces: 5, of: 6, turnsAway: { guaranteed: 1, fastest: 1 }, firstPlayableTurn: { guaranteed: 8, fastest: 8 }, odds: { within1: 1, within2: 1, within3: 1 } },
    ]);
  });
});
