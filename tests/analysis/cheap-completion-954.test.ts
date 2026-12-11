// Issue #954 (seen 2026-12-06): a cheap completion through an opponent's territory was never planned. Live, in two
// 1v1s, the last missing member of a +5 bonus was an opponent's territory on 1 army (5 attackers beside it) and on 3;
// under `balanced` an opponent's territory is a target only to break a bonus, counter-attack or retake one I held last
// turn (#430), so neither bonus was a completion candidate, and the deploys went to lone captures in bonuses worth 0
// in that game. Synthetic maps only: every id and name here is made up.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { planTurn, type PlanInput, type PlannerSettings, type TurnPlan } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board, noCheapCompletions } from './helpers.js';

const ME = 10;
const STD: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };

interface Scenario {
  edges: string;
  bonuses: Array<[number, number, number[]]>;
  /** 'M5' mine 5, 'n2' neutral 2, 'E3' player 20 with 3. */
  cells: Record<number, string>;
  income: number;
  turn: number;
}

const cell = (id: number, s: string): TerritoryState => {
  const n = Number(s.slice(1));
  if (s[0] === 'n') return { territoryId: id, owner: { kind: 'neutral' }, armies: n };
  return { territoryId: id, owner: { kind: 'player', playerId: s[0] === 'M' ? ME : 20 }, armies: n };
};

function input(sc: Scenario, legacy = false): PlanInput {
  const adj = new Map<number, Set<number>>();
  const ids = new Set(Object.keys(sc.cells).map(Number));
  for (const e of sc.edges.split(/\s+/).filter(Boolean)) {
    const [a, b] = e.split('-').map(Number) as [number, number];
    ids.add(a);
    ids.add(b);
    (adj.get(a) ?? adj.set(a, new Set()).get(a)!).add(b);
    (adj.get(b) ?? adj.set(b, new Set()).get(b)!).add(a);
  }
  const map: GameMap = {
    id: 1,
    name: 'Cheap',
    territories: [...ids].sort((a, b) => a - b).map((id) => ({ id, name: `T${id}`, connectedTo: [...(adj.get(id) ?? [])].sort((a, b) => a - b) })),
    bonuses: sc.bonuses.map(([id, value, territoryIds]) => ({ id, name: `B${id}`, value, territoryIds, bonusIds: [] })),
    distributionModes: [],
  };
  return {
    graph: buildGraph(map),
    board: board(Object.entries(sc.cells).map(([id, s]) => cell(Number(id), s)), true),
    me: ME,
    income: sc.income,
    settings: STD,
    options: { adapt: true, ...(legacy ? { experiments: ['legacy-completions'] } : {}) },
    game: { players: [{ id: ME }, { id: 20 }], turn: sc.turn, fog: 'NoFog' },
    turn: sc.turn,
  };
}

const attacked = (p: TurnPlan, to: number) => p.moves.some((m) => m.kind === 'attack' && m.to === to);
const attackOn = (p: TurnPlan, to: number) => p.moves.find((m) => m.kind === 'attack' && m.to === to);
const why = (p: TurnPlan) => p.rationale.join('\n');

describe('#954 a cheap completion through an opponent territory is planned (1v1)', () => {
  // Turn 11 of a 1v1. B100 (+5) is T1–T4; T4, its last missing member, is player 20's on 1 army, beside my T1 (6:
  // 5 attackers). My T3 (14) faces player 20's 15 on T9. T10 and T11 are 2-army neutrals, each a bonus worth 0.
  // Before #954 T4 was "no target" (it breaks no bonus) and the deploys took T10 and T11, which pay nothing.
  const sc: Scenario = {
    edges: '1-2 2-3 1-4 4-8 3-9 9-8 2-10 2-11 3-5 5-6 9-12',
    cells: { 1: 'M6', 2: 'M2', 3: 'M14', 4: 'E1', 5: 'n2', 6: 'n2', 8: 'E3', 9: 'E15', 10: 'n2', 11: 'n2', 12: 'E5' },
    bonuses: [
      [100, 5, [1, 2, 3, 4]],
      [101, 2, [5, 6]],
      [102, 0, [10]],
      [103, 0, [11]],
      [104, 3, [8, 9, 12]],
    ],
    income: 9,
    turn: 11,
  };

  it('legacy: the completion is skipped and the deploys take lone captures worth nothing', () => {
    const p = planTurn(input(sc, true));
    expect(attacked(p, 4)).toBe(false);
    expect(p.expected.bonusesCompleted).not.toContain(100);
    expect(attacked(p, 10) && attacked(p, 11)).toBe(true);
  });

  it('completes the bonus through the opponent territory, and says why', () => {
    const p = planTurn(input(sc));
    expect(attackOn(p, 4)?.reason).toMatch(/^completes bonus B100 \(#100\) \(\+5\)/);
    expect(p.expected.bonusesCompleted).toContain(100);
    expect(why(p)).toMatch(
      /Take T4 \(#4\): it completes bonus B100 \(\+5\) this turn for 2 armies, losing ~\d+ \(at most 1 × its value: the losses repay within a turn\), so it is a bonus target \(#954, #992\)\./,
    );
  });

  it('gives a capture in a bonus worth 0 no bonus progress', () => {
    for (const p of [planTurn(input(sc)), planTurn(input(sc, true))]) {
      for (const t of [10, 11]) {
        const m = attackOn(p, t);
        if (m) expect(m.reason).toBe('expands territory');
      }
      expect(why(p)).not.toMatch(/B10[23] \(#10[23]\) \(\+0/);
    }
  });

  it('not through a territory my attacks failed on while its owner reinforced it (#240 sizes it for that deploy)', () => {
    const repulsed = [{ territoryId: 4, playerId: 20, attacks: [{ turn: 10, armies: 1, before: 1, after: 6, kills: 0 }] }];
    expect(why(planTurn({ ...input(sc), repulsed }))).not.toMatch(/#954/);
  });

  it('never through a territory a truce covers, active or in notice (T1)', () => {
    for (const truce of [
      { player: 20, coveredMine: [], coveredTheirs: [4], state: 'active' as const, trust: 'clear' as const },
      { player: 20, coveredMine: [], coveredTheirs: [4], state: 'notice' as const, endsTurn: sc.turn + 2, trust: 'clear' as const },
    ]) {
      const p = planTurn({ ...input(sc), relations: [truce] });
      expect(attacked(p, 4)).toBe(false);
      expect(why(p)).not.toMatch(/#954/);
    }
  });

  it('never through a territory I am told to avoid or promised to leave', () => {
    const base = input(sc);
    const p = planTurn({ ...base, options: { ...base.options, avoid: { territories: [4] } } });
    expect(attacked(p, 4)).toBe(false);
    expect(why(p)).not.toMatch(/#954/);
  });

  it('is off with PlanOptions.cheapCompletions false, as with the legacy experiment', () => {
    const off = planTurn(noCheapCompletions(input(sc)));
    const legacy = planTurn(input(sc, true));
    expect(off.moves).toEqual(legacy.moves);
    expect(off.deploys).toEqual(legacy.deploys);
    expect(why(off)).not.toMatch(/#954/);
  });
});

describe('#954 the completion is funded before captures that pay nothing', () => {
  // Turn 9 of a 1v1, 5 to deploy. B100 (+5) is T1–T4; T4 is player 20's on 3 (5 to take), beside my T1 (3: 2
  // attackers, so 3 must be deployed). My T2 (1) borders T10 and T11, 2-army neutrals in bonuses worth 0 (3 to take
  // each). Before #954 a hold took 1, T10 took 3 and the bonus was left.
  const sc: Scenario = {
    edges: '1-2 2-3 1-4 4-8 3-9 8-9 2-10 2-11',
    cells: { 1: 'M3', 2: 'M1', 3: 'M8', 4: 'E3', 8: 'E2', 9: 'E8', 10: 'n2', 11: 'n2' },
    bonuses: [
      [100, 5, [1, 2, 3, 4]],
      [102, 0, [10]],
      [103, 0, [11]],
      [104, 2, [8, 9]],
    ],
    income: 5,
    turn: 9,
  };

  it('legacy: a capture worth nothing is funded, the completion is not', () => {
    const p = planTurn(input(sc, true));
    expect(attacked(p, 4)).toBe(false);
    expect(attackOn(p, 10)?.reason).toBe('expands territory');
  });

  it('funds the completion first', () => {
    const p = planTurn(input(sc));
    expect(attackOn(p, 4)?.reason).toMatch(/^completes bonus B100 \(#100\) \(\+5\)/);
    expect(p.expected.bonusesCompleted).toContain(100);
    expect(attacked(p, 10) || attacked(p, 11)).toBe(false);
  });
});

describe('#954 only a completion that repays within a turn', () => {
  const base: Scenario = {
    edges: '1-2 2-3 1-4 4-8 3-9 8-9 2-10',
    cells: { 1: 'M8', 2: 'M1', 3: 'M8', 4: 'E5', 8: 'E2', 9: 'E8', 10: 'n2' },
    bonuses: [
      [100, 3, [1, 2, 3, 4]],
      [104, 2, [8, 9]],
    ],
    income: 6,
    turn: 9,
  };

  it('leaves an opponent territory whose capture costs more than the bonus pays', () => {
    // T4 on 5 takes 8 attackers, more than the +3 it completes.
    const p = planTurn(input(base));
    expect(attacked(p, 4)).toBe(false);
    expect(why(p)).not.toMatch(/#954/);
  });

  it('never for a bonus worth 0 or less', () => {
    for (const value of [0, -2]) {
      const sc = { ...base, cells: { ...base.cells, 4: 'E1' }, bonuses: [[100, value, [1, 2, 3, 4]], [104, 2, [8, 9]]] as Scenario['bonuses'] };
      const p = planTurn(input(sc));
      expect(why(p)).not.toMatch(/#954/);
      expect(attackOn(p, 4)?.reason ?? '').not.toMatch(/completes bonus B100/);
    }
  });

  it('needs every missing member in view and beside my land', () => {
    // T4 is the opponent's 1, but T5, the bonus's other missing member, stands behind it.
    const sc: Scenario = {
      ...base,
      edges: `${base.edges} 4-5`,
      cells: { ...base.cells, 4: 'E1', 5: 'n1' },
      bonuses: [
        [100, 5, [1, 2, 3, 4, 5]],
        [104, 2, [8, 9]],
      ],
    };
    expect(why(planTurn(input(sc)))).not.toMatch(/#954/);
  });
});

describe('#992: a cheap completion is judged on the armies it loses, not the armies sent', () => {
  // A 2v2-style shape in a 1v1: B100 (+10) is T1–T4; T4, its last member, is player 20's on 8, beside my T1 (20).
  // Taking 8 sends 14 (more than the +10), but loses about 7: the survivors stay mine. Before #992 the #954 gate
  // read 14 > 10 and the bonus was no candidate; the report then called it "uneconomic".
  const sc: Scenario = {
    edges: '1-2 2-3 1-4 4-8 3-9 9-8 1-9',
    cells: { 1: 'M14', 2: 'M2', 3: 'M10', 4: 'E8', 8: 'E2', 9: 'E25' },
    bonuses: [
      [100, 10, [1, 2, 3, 4]],
      [104, 3, [8, 9]],
    ],
    income: 10,
    turn: 9,
  };
  // The sure strikes (#813) would take T4 on their own; off here, so the bonus rule is what is measured.
  const plain = (c: Scenario, experiments: string[] = []): PlanInput => ({ ...input(c), options: { adapt: true, sureStrikes: false, experiments } });
  const legacyCost = (): PlanInput => plain(sc, ['legacy-cheap-cost']);

  it('legacy (armies sent): no candidate, and the skipped completion now says an enemy member, not uneconomic', () => {
    const p = planTurn(legacyCost());
    expect(p.expected.bonusesCompleted).not.toContain(100);
    const skipped = p.skippedCompletions?.find((x) => x.bonus === 100);
    expect(skipped?.reason).toBe('enemy-member');
  });

  it('completes the bonus, naming the armies sent and lost', () => {
    const p = planTurn(plain(sc));
    expect(attackOn(p, 4)?.reason).toMatch(/^completes bonus B100 \(#100\) \(\+10\)/);
    expect(p.expected.bonusesCompleted).toContain(100);
    expect(why(p)).toMatch(/Take T4 \(#4\): it completes bonus B100 \(\+10\) this turn for \d+ armies, losing ~\d+ \(at most 1 × its value/);
  });

  it('a capture that loses more than its value is still no cheap completion', () => {
    const big = { ...sc, cells: { ...sc.cells, 1: 'M40', 4: 'E20' } };
    expect(why(planTurn(plain(big)))).not.toMatch(/#992/);
  });
});
