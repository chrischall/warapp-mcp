import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { ARMY_LEAD_AHEAD_RATIO, gameOutlook, INCOME_AHEAD_RATIO } from '../../src/analysis/outlook.js';
import type { TurnBoard } from '../../src/analysis/opponents.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine, neutral } from './helpers.js';

// #776: an army lead in view of ARMY_LEAD_AHEAD_RATIO (3×) or more over the strongest opponent, with my income at
// least INCOME_AHEAD_RATIO (1.5×) its estimate, reads `ahead` even on a thin frontier read — the thin-evidence caveat
// stops an income lead alone from being claimed, not one the armies on the board confirm. It still needs every
// opponent in view and measured (the coverage caveat), and me first on strength (the profile's rank-1 check).

const ME = 10;
const FOE = 20;
const OTHER = 30;

/** T1–T8 in a line; bonus 1 = T1–T3 (+5), bonus 2 = T6–T8 (+5). */
function line(): GameMap {
  const ids = Array.from({ length: 8 }, (_, i) => i + 1);
  return {
    id: 1,
    name: 'Line',
    territories: ids.map((id) => ({ id, name: `T${id}`, connectedTo: ids.filter((x) => Math.abs(x - id) === 1) })),
    bonuses: [
      { id: 1, name: 'West', value: 5, territoryIds: [1, 2, 3], bonusIds: [] },
      { id: 2, name: 'East', value: 5, territoryIds: [6, 7, 8], bonusIds: [] },
    ],
    distributionModes: [],
  };
}
const foe = (territoryId: number, armies: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId: FOE }, armies });
const game = { players: [{ id: ME }, { id: FOE }], start: { territories: 3, armiesPerTerritory: 5 } };
const turns = (boards: ReturnType<typeof board>[]): TurnBoard[] => boards.map((b, i) => ({ turn: 4 + i, board: b }));
/** Me on T1–T3 (income 10, `a` armies each), only the foe's T6 in view: a thin frontier read (1 of ~3). */
const leadingThin = (a: number, b: number) =>
  board([mine(1, a), mine(2, a), mine(3, a), neutral(4, 2), fogged(5), foe(6, b), fogged(7), fogged(8)]);
const g = buildGraph(line());

describe('outlook: ahead on a large army and income lead (#776)', () => {
  it('reads ahead on a 3× army lead in view and 1.5× the income estimate, though the frontier read is thin', () => {
    // 60 armies against 14 in view (4.3×), income 10 against an estimate of 5 (2×). The first board measures
    // nothing (no turn before it), so the three judged are the last three of four.
    const o = gameOutlook({
      graph: g,
      me: ME,
      boards: turns([leadingThin(20, 8), leadingThin(20, 10), leadingThin(20, 12), leadingThin(20, 14)]),
      game,
    });
    expect(o.turns.map((t) => t.income!.lean)).toEqual(['ahead', 'ahead', 'ahead']);
    const last = o.turns.at(-1)!;
    expect(last.evidence!.thin).toBe(true);
    expect(last.state).toBe('even');
    expect(last.income!.lean).toBe('ahead');
    expect(last.income!.armyLead).toMatchObject({ mine: 60, theirs: 14, playerId: FOE, ratio: 4.29 });
    expect(last.income!.byArmyLead).toBe(true);
    expect(o.state).toBe('even');
    expect(o.lean).toBe('ahead');
    expect(o.basis).toMatch(/4\.29× army lead in view/);
    // The read presses for the finish: an ahead outlook is a reason to finish the game, not to coast.
    expect(o.basis).toMatch(/press for the finish/i);
  });

  it('keeps the thin-evidence caveat under a 3× army lead', () => {
    // 30 armies against 14 in view: 2.1×.
    const o = gameOutlook({ graph: g, me: ME, boards: turns([leadingThin(10, 10), leadingThin(10, 12), leadingThin(10, 14)]), game });
    const last = o.turns.at(-1)!;
    expect(last.income!.armyLead!.ratio).toBeLessThan(ARMY_LEAD_AHEAD_RATIO);
    expect(last.income!.lean).toBe('unknown');
    expect(last.income!.noLeadClaim).toBe(true);
    expect(last.income!.byArmyLead).toBeUndefined();
    expect(o.basis).not.toMatch(/press for the finish/i);
  });

  it('needs my income at least 1.5× the estimate, taken at face value', () => {
    // Past games read this band at half the truth: the estimate doubles to 10, my income 10 is 1×.
    const o = gameOutlook({
      graph: g,
      me: ME,
      boards: turns([leadingThin(20, 10), leadingThin(20, 12), leadingThin(20, 14)]),
      game,
      calibration: { '25-50': { geoMean: 0.5, n: 20 } },
    });
    const inc = o.turns.at(-1)!.income!;
    expect(inc.ratio.estimate!).toBeLessThan(INCOME_AHEAD_RATIO);
    expect(inc.armyLead!.ratio).toBeGreaterThanOrEqual(ARMY_LEAD_AHEAD_RATIO);
    expect(inc.lean).not.toBe('ahead');
    expect(inc.byArmyLead).toBeUndefined();
  });

  it('claims nothing while an opponent still playing has nothing in view (the coverage caveat)', () => {
    const o = gameOutlook({
      graph: g,
      me: ME,
      boards: turns([leadingThin(20, 10), leadingThin(20, 12), leadingThin(20, 14)]),
      game: { ...game, players: [...game.players, { id: OTHER }] },
    });
    const inc = o.turns.at(-1)!.income!;
    expect(inc.lean).toBe('unknown');
    expect(inc.byArmyLead).toBeUndefined();
  });
});
