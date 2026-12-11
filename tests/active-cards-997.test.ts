// #997: every card in effect, sure or not, as warapp_get_game, warapp_plan_turn and the turn queue show it.
import { describe, expect, it } from 'vitest';
import { activeCardsLine, type ActiveCardsView } from '../src/tools/card-effects.js';

describe('activeCardsLine (#997)', () => {
  it('names each card, whom it binds (me as "me"), its last turn and whether the plan relies on it', () => {
    const view: ActiveCardsView = {
      cards: [
        { card: 'Diplomacy', playedBy: 7, players: [1, 7], untilTurn: 6, onMe: true, relied: true },
        { card: 'Sanctions', playedBy: 7, target: 9, onMe: false, relied: false },
        { card: 'Diplomacy', playedBy: null, players: [null, 9], untilTurn: 4, onMe: false, relied: false },
      ],
      note: '',
    };
    expect(activeCardsLine(view, 1)).toBe('Diplomacy me↔7 until turn 6 (relied); Sanctions on 9; Diplomacy ?↔9 until turn 4');
  });
});
