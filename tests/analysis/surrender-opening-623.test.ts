import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { gameOutlook, SURRENDER_TURNS, surrenderOpeningTurns } from '../../src/analysis/outlook.js';
import type { TurnBoard } from '../../src/analysis/opponents.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine, neutral } from './helpers.js';

// #623: the surrender line crossed on turns 2–4 of a 25-player free-for-all on a 3,066-territory map, while my
// 790 armies stood against 94 of the leader's in view. Opening turns do not count toward the line (longer on a
// map with more territories per seat), and neither does a turn on which my strength (armies + k × income) is at
// least the judged opponent's likely strength.

const ME = 10;
const FOE = 20;

/** T1–T8 in a line; bonus 2 = T6–T8 (+5). */
const line: GameMap = {
  id: 1,
  name: 'Line',
  territories: Array.from({ length: 8 }, (_, i) => ({
    id: i + 1,
    name: `T${i + 1}`,
    connectedTo: [i, i + 2].filter((x) => x >= 1 && x <= 8),
  })),
  bonuses: [{ id: 2, name: 'East', value: 5, territoryIds: [6, 7, 8], bonusIds: [] }],
  distributionModes: [],
};
const foe = (territoryId: number, armies: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId: FOE }, armies });
const game = { players: [{ id: ME }, { id: FOE }] };
const turns = (from: number, boards: ReturnType<typeof board>[]): TurnBoard[] => boards.map((b, i) => ({ turn: from + i, board: b }));
/** In full view: me on T1–T2 (income 5), the foe on T6–T8 with its bonus (income 10). */
const trailing = (a: number, b: number) =>
  board([mine(1, a), mine(2, a), neutral(3, 2), neutral(4, 2), neutral(5, 2), foe(6, b), foe(7, b), foe(8, b)]);

describe('surrender line in the opening (#623)', () => {
  it('scales the opening with the territories per seat, never under three turns', () => {
    expect(surrenderOpeningTurns(8, 2)).toBe(3);
    expect(surrenderOpeningTurns(42, 2)).toBe(3);
    expect(surrenderOpeningTurns(3066, 25)).toBe(6);
    expect(surrenderOpeningTurns(3066, 0)).toBe(3);
  });

  it('does not count opening turns: under the line on turns 1–3 is no surrender line at all', () => {
    const o = gameOutlook({ graph: buildGraph(line), me: ME, boards: turns(1, [trailing(10, 10), trailing(10, 10), trailing(10, 10)]), game });
    expect(o.turns.at(-1)!.income!.lean).toBe('behind');
    expect(o.surrenderLine).toBeUndefined();
  });

  it('counts from the first turn after the opening', () => {
    const o = gameOutlook({
      graph: buildGraph(line),
      me: ME,
      boards: turns(2, [trailing(10, 10), trailing(10, 10), trailing(10, 10)]),
      game,
    });
    expect(o.surrenderLine).toMatchObject({ crossed: false, turnsBelow: 1 });
    const later = gameOutlook({
      graph: buildGraph(line),
      me: ME,
      boards: turns(4, [trailing(10, 10), trailing(10, 10), trailing(10, 10)]),
      game,
    });
    expect(later.surrenderLine).toMatchObject({ crossed: true, turnsBelow: SURRENDER_TURNS });
  });

  it('does not cross while my armies keep me as strong as the opponent, whatever the incomes', () => {
    // Income 5 against 10, but 400 armies against 30 in full view.
    const o = gameOutlook({ graph: buildGraph(line), me: ME, boards: turns(4, [trailing(200, 10), trailing(200, 10), trailing(200, 10)]), game });
    const last = o.turns.at(-1)!;
    expect(last.income!.mine).toBeLessThan((2 / 3) * last.income!.theirs.estimate);
    expect(last.lineStrength).toEqual({ mine: expect.any(Number), theirs: expect.any(Number) });
    expect(last.lineStrength!.mine).toBeGreaterThanOrEqual(last.lineStrength!.theirs);
    expect(o.surrenderLine).toBeUndefined();
  });
});

describe('the held turns, logged and read back (#623)', () => {
  it('marks why a turn under the line did not count', () => {
    const opening = gameOutlook({ graph: buildGraph(line), me: ME, boards: turns(1, [trailing(10, 10), trailing(10, 10), trailing(10, 10)]), game });
    expect(opening.turns.map((t) => t.surrenderHeld)).toEqual(['opening', 'opening', 'opening']);
    const strong = gameOutlook({ graph: buildGraph(line), me: ME, boards: turns(4, [trailing(200, 10), trailing(200, 10), trailing(200, 10)]), game });
    expect(strong.turns.map((t) => t.surrenderHeld)).toEqual(['strength', 'strength', 'strength']);
    const counted = gameOutlook({ graph: buildGraph(line), me: ME, boards: turns(4, [trailing(10, 10), trailing(10, 10), trailing(10, 10)]), game });
    expect(counted.turns.map((t) => t.surrenderHeld)).toEqual([undefined, undefined, undefined]);
  });

  it('ends the coalition window\'s streak at a held turn', async () => {
    const { surrenderStreak } = await import('../../src/analysis/coalition.js');
    const row = { income: { mine: 5, low: 10, estimate: 10 } };
    expect(surrenderStreak({ '3': { ...row, surrenderHeld: 'opening' }, '4': row, '5': row }, 5).turns).toBe(2);
    expect(surrenderStreak({ '3': row, '4': row, '5': row }, 5).turns).toBe(3);
  });
});
