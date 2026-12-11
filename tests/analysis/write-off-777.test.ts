// #777 (research, off by default): `write-off-<N>` writes off a #203 lead step whose capture loses more armies than
// N turns of its bonus return — a retake under a big enemy stack. #203's fixture: bonus B901 (+5) holds player 20's T3.
import { describe, expect, it } from 'vitest';
import type { BoardState, TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { planTurn, type PlanInput, type PlannerSettings } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine, neutral } from './helpers.js';
import { writeOffTurns } from '../../src/analysis/plan/targets.js';

const ME = 10;
const OFF: PlannerSettings = { offensiveKillRate: 30, defensiveKillRate: 75, oneArmyStandsGuard: false };

function makeMap(ids: number[], edges: [number, number][], bonuses: [number, number, number[]][]): GameMap {
  return {
    id: 1,
    name: 'Synthetic',
    territories: ids.map((id) => ({
      id,
      name: `T${id}`,
      connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
    })),
    bonuses: bonuses.map(([id, value, territoryIds]) => ({ id, name: `B${id}`, value, territoryIds, bonusIds: [] })),
    distributionModes: [],
  };
}
const enemy = (territoryId: number, armies: number, playerId: number): TerritoryState => ({
  territoryId,
  owner: { kind: 'player', playerId },
  armies,
});

// Bonus A (#901, +5): my T1 (9), a neutral T2 (12: 40 to take at 30%) and player 20's T3 with 0
// armies — the closest bonus, 2 turns at income 20. Bonus B (#902, +5): my T4 (2) and a chain of
// neutrals T5–T7 — 3 layers deep. My 60 on the interior T8 (B903, +15, held) give me a 3.5× lead
// over player 20's 20 on T20 (beside T3, away from me); player 30 sits on T30 at the far end of B.
const g = buildGraph(
  makeMap(
    [1, 2, 3, 4, 5, 6, 7, 8, 20, 30],
    [
      [1, 2],
      [1, 3],
      [2, 3],
      [3, 20],
      [1, 4],
      [4, 8],
      [4, 5],
      [5, 6],
      [6, 7],
      [7, 30],
    ],
    [
      [901, 5, [1, 2, 3]],
      [902, 5, [4, 5, 6, 7]],
      [903, 15, [8]],
    ],
  ),
);
const field = (t3 = 0): BoardState =>
  board([
    mine(1, 9),
    neutral(2, 12),
    enemy(3, t3, 20),
    mine(4, 2),
    neutral(5, 6),
    neutral(6, 2),
    neutral(7, 2),
    mine(8, 60 + 5 * t3),
    enemy(20, 20, 20),
    enemy(30, 5, 30),
  ]);
const input = (t3 = 0, experiments?: string[], settings: PlannerSettings = OFF): PlanInput => ({
  graph: g,
  board: field(t3),
  me: ME,
  income: 20,
  settings,
  game: { players: [{ id: ME }, { id: 20 }, { id: 30 }], turn: 10 },
  options: { adapt: true, sureStrikes: false, ...(experiments ? { experiments } : {}) },
});
const why = (p: ReturnType<typeof planTurn>) => p.rationale.join('\n');

describe('#777: writing off a costly lead step', () => {
  it('reads N from the experiment, off without one', () => {
    expect(writeOffTurns(undefined)).toBeNull();
    expect(writeOffTurns(['legacy-alone'])).toBeNull();
    expect(writeOffTurns(['write-off-3'])).toBe(3);
    expect(writeOffTurns(['write-off-x'])).toBeNull();
  });

  it('writes off a step under a big stack: its losses top N turns of the bonus', () => {
    const p = planTurn(input(30, ['write-off-2']));
    expect(why(p)).toMatch(/Write off T3 \(#3\): taking it loses ~\d+ armies against its 30 \+ \d+ defenders, more than 2 turns of its bonus \(\+5\) return \(#777\)/);
    expect(p.moves.some((m) => m.kind === 'attack' && m.to === 3)).toBe(false);
  });

  it('keeps a cheap step, and changes nothing without the experiment', () => {
    expect(why(planTurn(input(0, ['write-off-2'])))).not.toMatch(/#777/);
    expect(why(planTurn(input(30)))).not.toMatch(/#777/);
    expect(JSON.stringify(planTurn(input(0, ['write-off-2'])))).toBe(JSON.stringify(planTurn(input(0))));
  });
});
