// A `massing` flag on a truce of scope `all` names every covered territory: on a big front one flag listed about 100.
// warapp_get_relations and warapp_advise_diplomacy show a count and the few covered territories nearest the growth,
// with the partner's grown stacks; the flag (kind, evidence, growth) and the trust it gives are unchanged. Made-up ids.
import { describe, expect, it } from 'vitest';
import { buildGraph } from '../src/analysis/graph.js';
import type { TurnBoard } from '../src/analysis/opponents.js';
import { breachWatch, newAgreement, trust, type WatchFlag } from '../src/analysis/relations.js';
import type { GameMap } from '../src/normalize.js';
import { capFlagTerritories, MAX_FLAG_TERRITORIES } from '../src/tools/relations.js';
import { board, mine } from './analysis/helpers.js';

const ME = 10;
const P = 20;

/** Me on a chain 1–100; the partner on 101 (beside 100), 102 (beside 50) and 103 (beside 1). */
function chainMap(): GameMap {
  const edges: [number, number][] = [];
  for (let i = 1; i < 100; i++) edges.push([i, i + 1]);
  edges.push([100, 101], [50, 102], [1, 103]);
  const ids = Array.from({ length: 103 }, (_, i) => i + 1);
  return {
    id: 9,
    name: 'Chain',
    territories: ids.map((id) => ({ id, name: `T${id}`, connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)) })),
    bonuses: [],
    distributionModes: [],
  };
}

const graph = buildGraph(chainMap());
const at = (turn: number, p101: number, p102: number): TurnBoard => ({
  turn,
  board: board([...Array.from({ length: 100 }, (_, i) => mine(i + 1, 3, ME)), mine(101, p101, P), mine(102, p102, P), mine(103, 2, P)]),
});
const agreement = newAgreement('a1', P, 'agreed', 3, { scope: 'all', noticeTurns: 1 });
const boards = [at(3, 4, 4), at(4, 9, 5), at(5, 14, 6)];

describe('the massing flag on a 100-territory front', () => {
  const flags = breachWatch({ agreement, graph, me: ME, boards });
  const massing = flags.find((f) => f.kind === 'massing')!;

  it('still names every covered territory, and now the stacks that grew and the covered land nearest them', () => {
    expect(massing.territories).toHaveLength(100);
    expect(massing.growth).toBe(12);
    expect(massing.grown).toEqual([
      { territory: 101, growth: 10 },
      { territory: 102, growth: 2 },
    ]);
    // Within two steps of 101: 99, 100 (10 each); of 102: 49–51 (2 each).
    expect(massing.byGrowth).toEqual([99, 100, 49, 50, 51]);
  });

  it('is shown as a count plus the top few by growth, with the ids to act on', () => {
    const shown = capFlagTerritories(massing);
    expect(shown.territories).toEqual([99, 100, 49, 50, 51]);
    expect(shown.territories).toHaveLength(MAX_FLAG_TERRITORIES);
    expect(shown).toMatchObject({ kind: 'massing', growth: 12, territoryCount: 100, territoriesOmitted: 95, evidence: massing.evidence });
    expect(shown.grown).toEqual([
      { territory: 101, growth: 10 },
      { territory: 102, growth: 2 },
    ]);
    expect('byGrowth' in shown).toBe(false);
    expect(JSON.stringify(shown).length).toBeLessThan(600);
  });

  it('leaves the verdict alone: trust reads the whole flag as before', () => {
    const whole = trust(agreement, flags, {});
    expect(whole.reasons).toContain('flag: massing');
    expect(trust(agreement, flags.map(capFlagTerritories) as WatchFlag[], {})).toEqual(whole);
  });

  it('leaves a short flag as it was', () => {
    const short: WatchFlag = { kind: 'broken', turn: 4, territories: [4, 7], evidence: 'took territories 4, 7 on turn 4' };
    expect(capFlagTerritories(short)).toEqual(short);
  });

  it('with no growth to rank by, keeps the lowest ids', () => {
    const many: WatchFlag = { kind: 'massing', turn: 4, territories: Array.from({ length: 40 }, (_, i) => i + 1), ambiguous: true, evidence: 'e' };
    expect(capFlagTerritories(many)).toMatchObject({ territories: [1, 2, 3, 4, 5], territoryCount: 40, territoriesOmitted: 35 });
  });
});
