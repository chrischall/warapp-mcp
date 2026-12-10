import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { gameOutlook, hopelessThin, SURRENDER_EVIDENCE_COVERAGE, thinLineRead, thinRead } from '../../src/analysis/outlook.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine } from './helpers.js';

// #972: one "thin read" threshold. The surrender preview carries the outlook's evidence (`thin` per opponent) and its
// basis ("Thin evidence: … read from under N% of its frontier"), while the hopeless check and the surrender line's
// evidence gate count a read of SURRENDER_EVIDENCE_COVERAGE (0.4) or more as solid. Before, the evidence used
// LOW_COVERAGE (0.5): a game read from 40–49% of the frontier was labelled thin in the preview and solid by the rule.

const ME = 1;
const FOE = 9;
const p = (territoryId: number, playerId: number, armies: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId }, armies });

/**
 * Me on T1; the foe on T2 and T7, both beside me and read on every board; `hidden` fogged territories beside T2.
 * The foe's frontier is 2 read of ~(2 + hidden): 3 hidden reads 40%, 4 hidden 33%. Tracked at ~7, the plan's estimate 20.
 */
const outlookAt = (hidden: number) => {
  const ids = [3, 4, 5, 6].slice(0, hidden);
  const map: GameMap = {
    id: 972,
    name: 'Thin',
    territories: [
      { id: 1, name: 'T1', connectedTo: [2, 7] },
      { id: 2, name: 'T2', connectedTo: [1, 7, ...ids] },
      ...ids.map((id) => ({ id, name: `T${id}`, connectedTo: [2] })),
      { id: 7, name: 'T7', connectedTo: [1, 2] },
    ],
    bonuses: [
      { id: 1, name: 'Hub', value: 2, territoryIds: [2], bonusIds: [] },
      { id: 2, name: 'East', value: 15, territoryIds: ids, bonusIds: [] },
    ],
    distributionModes: [],
  };
  const b = () => board([mine(1, 1, ME), p(2, FOE, 30), p(7, FOE, 3), ...ids.map(fogged)]);
  const planIncomes = new Map([4, 5, 6].map((t) => [t, new Map([[FOE, 20]])]));
  return gameOutlook({
    graph: buildGraph(map),
    me: ME,
    boards: [4, 5, 6].map((turn) => ({ turn, board: b() })),
    game: { players: [{ id: ME }, { id: FOE }] },
    planIncomes,
  });
};

describe('one thin-read threshold for the evidence, the surrender line and the hopeless check (#972)', () => {
  it('a read of exactly SURRENDER_EVIDENCE_COVERAGE is solid everywhere: no thin flag, no "Thin evidence" in the basis', () => {
    const o = outlookAt(3);
    expect(o.hopeless).toMatchObject({ coverage: 0.4, read: 'solid', below: true });
    expect(o.surrenderLine?.thin).toBeUndefined();
    const row = o.evidence?.opponents.find((r) => r.playerId === FOE);
    expect(row).toMatchObject({ coverage: 0.4, thin: false });
    expect(o.evidence?.thin).toBe(false);
    expect(o.basis).not.toContain('Thin evidence');
  });

  it('a read under it is thin everywhere, and the basis names the same threshold the line does', () => {
    const o = outlookAt(4);
    // #994: the lifted figure here is the plan's own estimate, so the hopeless read is `prior` (thin, not calibrated).
    expect(o.hopeless).toMatchObject({ coverage: 0.33, read: 'prior' });
    expect(o.surrenderLine?.thin).toMatchObject({ coverage: 0.33 });
    expect(o.evidence?.opponents.find((r) => r.playerId === FOE)).toMatchObject({ coverage: 0.33, thin: true });
    expect(o.evidence?.thin).toBe(true);
    const pct = `under ${Math.round(SURRENDER_EVIDENCE_COVERAGE * 100)}%`;
    expect(o.basis).toContain(`Thin evidence: the income of player ${FOE} (33%) was read from ${pct} of its frontier`);
    expect(o.basis).not.toContain('under 50%');
  });

  it('the label only: a 40% read keeps the low-coverage range top and lead rule (LOW_COVERAGE, as #522 does)', () => {
    // The play session's review: a 40–49% read is where the tracker ran 2× low, so the winners' pace still tops the
    // range there and no lead is claimed on the likely high; only the reported `thin` label moved to 0.4.
    const solid = outlookAt(3).turns.at(-1)!.income!.theirs;
    const thin = outlookAt(4).turns.at(-1)!.income!.theirs;
    expect(solid.high).toBeGreaterThan(solid.estimate);
    expect(solid.high).toBe(thin.high);
  });

  it('thinRead is the one test: the line gate and the hopeless check agree with it at the boundary', () => {
    for (const c of [null, 0, 0.39, SURRENDER_EVIDENCE_COVERAGE, 0.45, 0.5, 1]) {
      const thin = c === null || c < SURRENDER_EVIDENCE_COVERAGE;
      expect(thinRead(c)).toBe(thin);
      // Below both lines on the lifted estimate only: the gate decides.
      expect(thinLineRead(5, { estimate: 20, low: 7 }, c)).toBe(thin);
      expect(hopelessThin(5, { estimate: 20, low: 7 }, c)).toBe(thin);
    }
  });
});
