// #756: a turn the turn history keeps without a plan says so — `planned: false` with the reason — instead of a
// silent gap, and a planned turn whose outcome was never measured (the next turn was not planned here) says why.
import { describe, expect, it } from 'vitest';
import type { BoardState } from '../src/board.js';
import type { DecisionEntry, DecisionLog } from '../src/decision-log.js';
import { historyTurn, unplannedTurns } from '../src/tools/turn-history.js';

const ME = 4412345677;
const OTHER = 7176543229;

const board: BoardState = {
  source: 'browser',
  verified: true,
  territories: [
    { territoryId: 1, owner: { kind: 'player', playerId: ME }, armies: 3 },
    { territoryId: 2, owner: { kind: 'player', playerId: OTHER }, armies: 2 },
  ],
};

const decision = {
  goal: 'balanced',
  profile: {},
  deploys: [{ territoryId: 1, armies: 5 }],
  moves: [],
  expected: { nextIncome: 7 },
  conceded: [],
  offence: [],
  enemyDeploy: 5,
  cardAdvice: null,
  rationale: [],
  warnings: [],
  outlook: 'even',
} as unknown as NonNullable<DecisionEntry['decision']>;

const truth = { board: 0, mine: { income: 5, armies: 7, territories: 2 }, opponents: [] } as unknown as NonNullable<DecisionEntry['truth']>;

const logOf = (turns: Record<string, DecisionEntry>): Pick<DecisionLog, 'turns' | 'playerId' | 'events'> => ({ playerId: ME, turns });

describe('the turn history names an unplanned turn (#756)', () => {
  it('a planned turn is `planned: true`, with no reason', () => {
    const t = historyTurn(logOf({ '3': { kind: 'planned', decision, board: { full: true, ...board } as never } }), 3);
    expect(t.planned).toBe(true);
    expect(t.unplanned).toBeUndefined();
  });

  it('a turn the server never saw while it was played (truth only) is `not-seen`', () => {
    const t = historyTurn(logOf({ '12': { truth } }), 12);
    expect(t.planned).toBe(false);
    expect(t.unplanned).toEqual({ reason: 'not-seen', why: expect.stringMatching(/neither saw, planned nor sent/) });
  });

  it('orders sent through warapp_submit_turn with no plan logged are `sent-without-plan`', () => {
    const t = historyTurn(logOf({ '5': { sent: { deploys: [{ territoryId: 1, armies: 3 }], moves: [] }, override: { by: 'hand' } } }), 5);
    expect(t.planned).toBe(false);
    expect(t.unplanned).toMatchObject({ reason: 'sent-without-plan' });
    expect(t.differsFromPlan).toBeUndefined();
  });

  it('my orders in view on the resolved turn, none sent here, are `played-outside`', () => {
    const t = historyTurn(
      logOf({
        '7': {
          kind: 'observed',
          source: 'live',
          seen: { orders: [{ player: ME, kind: 'deploy', territoryId: 1, armies: 3 }, { player: OTHER, kind: 'deploy', territoryId: 2, armies: 2 }] },
        },
      }),
      7,
    );
    expect(t.planned).toBe(false);
    expect(t.unplanned).toEqual({ reason: 'played-outside', why: expect.stringMatching(/none were planned or sent through this server/) });
  });

  it('a turn tracked or read here, with none of my orders in view, is `seen-only`', () => {
    const observed = historyTurn(logOf({ '8': { kind: 'observed', source: 'history' } }), 8);
    expect(observed.unplanned).toMatchObject({ reason: 'seen-only' });
    const othersOnly = historyTurn(logOf({ '9': { seen: { orders: [{ player: OTHER, kind: 'deploy', territoryId: 2, armies: 2 }] } } }), 9);
    expect(othersOnly.unplanned).toMatchObject({ reason: 'seen-only' });
  });

  it('a planned turn with no outcome says the next turn was not planned here; none when the next is planned or not kept', () => {
    const log = logOf({
      '11': { kind: 'planned', decision },
      '12': { truth },
      '13': { kind: 'planned', decision },
      '14': { kind: 'planned', decision },
    });
    expect(historyTurn(log, 11).outcomeMissing).toBe('next-turn-not-planned');
    // Turn 13's outcome would come from turn 14's plan: missing for another reason, not said.
    expect(historyTurn(log, 13).outcomeMissing).toBeUndefined();
    // The newest turn has no next turn yet.
    expect(historyTurn(log, 14).outcomeMissing).toBeUndefined();
    const measured = historyTurn(logOf({ '11': { kind: 'planned', decision, next: { income: 5 } as never }, '12': { truth } }), 11);
    expect(measured.outcomeMissing).toBeUndefined();
  });

  it('unplannedTurns lists every kept turn without a plan, ascending', () => {
    expect(unplannedTurns({ turns: { '13': { decision }, '12': { truth }, '2': { kind: 'observed' }, '11': { decision }, x: {} } as never })).toEqual([2, 12]);
  });
});
