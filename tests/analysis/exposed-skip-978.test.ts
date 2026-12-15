// #978 (a follow-up of #969 / #977): an exposed capture (#969: no bonus progress, no break, an enemy stack beside it can
// take it back next turn) is not taken when the stacks beside it retake it for free (their movable armies alone win
// for sure, no deploy, against what stands there after the plan): a no-progress step whose loss next turn is certain,
// so its armies and deploy go to holds and margins. Synthetic maps only: every id and name is made up.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { planTurn, type PlanInput, type PlannerSettings, type TurnPlan } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board } from './helpers.js';

const ME = 10;
const STD: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };

interface Scenario {
  edges: string;
  bonuses?: Array<[number, number, number[]]>;
  /** 'M5' mine 5, 'n2' neutral 2, 'E3' player 20 with 3, 'F3' player 30 with 3. */
  cells: Record<number, string>;
  income: number;
}

const cell = (id: number, s: string): TerritoryState => {
  const n = Number(s.slice(1));
  if (s[0] === 'n') return { territoryId: id, owner: { kind: 'neutral' }, armies: n };
  const playerId = s[0] === 'M' ? ME : s[0] === 'E' ? 20 : 30;
  return { territoryId: id, owner: { kind: 'player', playerId }, armies: n };
};

function input(sc: Scenario, options: PlanInput['options'] = {}): PlanInput {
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
    name: 'Skip',
    territories: [...ids].sort((a, b) => a - b).map((id) => ({ id, name: `T${id}`, connectedTo: [...(adj.get(id) ?? [])].sort((a, b) => a - b) })),
    bonuses: (sc.bonuses ?? []).map(([id, value, territoryIds]) => ({ id, name: `B${id}`, value, territoryIds, bonusIds: [] })),
    distributionModes: [],
  };
  return {
    graph: buildGraph(map),
    board: board(Object.entries(sc.cells).map(([id, s]) => cell(Number(id), s)), true),
    me: ME,
    income: sc.income,
    settings: STD,
    options: { adapt: true, sureStrikes: false, ...options },
    game: { players: [{ id: ME }, { id: 20 }, { id: 30 }], turn: 9, fog: 'NoFog' },
    turn: 9,
  };
}

const attacked = (p: TurnPlan, to: number) => p.moves.some((m) => m.kind === 'attack' && m.to === to);
const skipLine = (p: TurnPlan) => p.rationale.find((l) => l.includes('(#978)'));
const LEGACY = { experiments: ['legacy-exposed-skip'] };

describe('#978: an exposed capture a stack retakes for free is not taken', () => {
  // My T1 (10) stands inside: beside it only my T2 and the neutral T6 (2). T6 is in no bonus and beside player 30's 6 on
  // T13 (5 movable). T1's own armies take T6 with no deploy (3 sent, 2 land); player 30's 5 retake it for sure.
  // Player 20's 3 on T9 faces my T2: the income goes to its hold, so no leftover rides with the capture of T6.
  const sc: Scenario = {
    edges: '1-2 1-6 2-9 6-13',
    cells: { 1: 'M10', 2: 'M4', 6: 'n2', 9: 'E3', 13: 'F6' },
    income: 5,
  };

  it('legacy (#969 alone): T1 takes T6', () => {
    expect(attacked(planTurn(input(sc, LEGACY)), 6)).toBe(true);
  });

  it('skips T6 and says why', () => {
    const p = planTurn(input(sc));
    expect(attacked(p, 6)).toBe(false);
    expect(skipLine(p)).toMatch(/^Do not take T6 \(#6\): player 30's stacks beside it retake it for free next turn/);
  });

  it('is off with PlanOptions.exposedSkip false, as with the legacy experiment', () => {
    const off = planTurn(input(sc, { exposedSkip: false }));
    const legacy = planTurn(input(sc, LEGACY));
    expect(off.moves).toEqual(legacy.moves);
    expect(off.deploys).toEqual(legacy.deploys);
    expect(off.rationale).toEqual(legacy.rationale);
  });

  it('is off under the expand goal, which ignores defence', () => {
    expect(attacked(planTurn(input(sc, { goal: 'expand' })), 6)).toBe(true);
  });

  it('is off with #969 off: nothing is exposed', () => {
    expect(attacked(planTurn(input(sc, { exposedLast: false })), 6)).toBe(true);
  });

  it('(a) a retake that is no sure win keeps the capture', () => {
    // T6 holds 3: 5 sent, 3 land. Player 30's 5 on T13 move 4: more than 3, so #969 ranks it last, but 4 attackers kill
    // 2 of 3 defenders: no sure win.
    const p = planTurn(input({ ...sc, cells: { ...sc.cells, 6: 'n3', 13: 'F5' } }));
    expect(attacked(p, 6)).toBe(true);
    expect(skipLine(p)).toBeUndefined();
  });

  it('(a) judged on the finished plan: a capture the leftover rides with (#288) until no free retake is left is kept', () => {
    // Player 20's 4 on T9: T2 is conceded, so the leftover 5 rides with the attack on T6 (8 sent) and 5 cannot retake it.
    const p = planTurn(input({ ...sc, cells: { ...sc.cells, 9: 'E4' } }));
    expect(p.moves.find((m) => m.kind === 'attack' && m.to === 6)?.armies).toBe(8);
    expect(skipLine(p)).toBeUndefined();
  });

  it('a source beside the fog: skipped all the same', () => {
    const fog: PlanInput = input({ ...sc, edges: `${sc.edges} 1-7` });
    fog.board = board([...fog.board.territories, { territoryId: 7, owner: { kind: 'unknown' }, armies: null, fogLevel: 'Fogged' }], true);
    const p = planTurn(fog);
    expect(attacked(p, 6)).toBe(false);
    expect(skipLine(p)).toMatch(/^Do not take T6 \(#6\)/);
  });

  it('a capture that takes a deploy: skipped, and the deploy goes elsewhere', () => {
    // T1 holds 3: it sends 2 of its own and needs a deploy of 1.
    const thin = { ...sc, cells: { ...sc.cells, 1: 'M3' } };
    const legacy = planTurn(input(thin, LEGACY));
    expect(attacked(legacy, 6)).toBe(true);
    expect(legacy.deploys.find((d) => d.territoryId === 1)?.armies).toBeGreaterThan(0);
    const p = planTurn(input(thin));
    expect(attacked(p, 6)).toBe(false);
    expect(skipLine(p)).toMatch(/so the 3 it would send from T1 \(#1\) are kept for holds and margins \(#978\)\.$/);
    expect(p.deploys.reduce((n, d) => n + d.armies, 0)).toBe(5);
  });

  it('a source in a bonus I hold: skipped too', () => {
    // B100 (+2): T1 and T2, both mine.
    const held: Scenario = { ...sc, bonuses: [[100, 2, [1, 2]]] };
    expect(attacked(planTurn(input(held, LEGACY)), 6)).toBe(true);
    expect(attacked(planTurn(input(held)), 6)).toBe(false);
  });

  // T1 sends 3 to take T6: all 3 die on the retake, so the card pieces must be worth at least 3.
  it('with nothing else captured, the card-piece capture (#127) takes a skipped step whose armies the pieces are worth', () => {
    const p = planTurn(input(sc, { cardPieceValue: 3 }));
    const a = p.moves.find((m) => m.kind === 'attack' && m.to === 6);
    expect(a).toMatchObject({ from: 1, armies: 3 });
    expect(skipLine(p)).toBeUndefined();
    expect(p.rationale.find((l) => l.includes('card pieces'))).toMatch(
      /^Attack T6 \(#6\) from T1 \(#1\) with 3: a capture earns this turn's card pieces, worth ~3 armies; the stacks beside it will likely retake it, losing the 3 sent \(#127, #978\)/,
    );
  });

  it('a skipped step that costs more than the pieces are worth stays skipped', () => {
    const p = planTurn(input(sc, { cardPieceValue: 2 }));
    expect(attacked(p, 6)).toBe(false);
    expect(skipLine(p)).toMatch(/^Do not take T6 \(#6\)/);
    expect(p.rationale.filter((l) => l.includes('card pieces'))).toEqual([]);
  });

  it('a capture no stack retakes goes first: the skipped step is the card-piece capture only when nothing else is', () => {
    // A second neutral T8 (1) beside T2, which nothing retakes: it is the turn's capture, so T6 stays skipped.
    const two: Scenario = { ...sc, edges: `${sc.edges} 2-8`, cells: { ...sc.cells, 8: 'n1' } };
    const p = planTurn(input(two, { cardPieceValue: 3 }));
    expect(attacked(p, 6)).toBe(false);
    expect(attacked(p, 8)).toBe(true);
  });

  it('legacy-exposed-skip is unchanged by the card-piece fallback', () => {
    const p = planTurn(input(sc, { cardPieceValue: 3, ...LEGACY }));
    expect(p.rationale.filter((l) => l.includes('(#978)'))).toEqual([]);
  });
});

describe("#978, the live shape (Train FFA, 2026-12-06): one-army steps into a big bonus beside the leader's stacks", () => {
  // My T1–T4 face player 20's stacks of 12 on T21–T23 across a row of 1-army neutrals T11–T16. B100 (+3) is all nine:
  // three of them player 20's on 12, too costly to finish. Income 30, high: the plan steps into it from the front
  // stacks, two steps with a deploy, and player 20's 11 movable retake each for free.
  const live: Scenario = {
    edges:
      '1-2 2-3 4-1 4-2 4-3 1-11 1-12 2-13 2-14 3-15 3-16 1-21 2-22 3-23 11-21 12-21 13-22 14-22 15-23 16-23 21-22 22-23 21-24 23-25 24-31',
    cells: {
      1: 'M2', 2: 'M20', 3: 'M20', 4: 'M20',
      11: 'n1', 12: 'n1', 13: 'n1', 14: 'n1', 15: 'n1', 16: 'n1',
      21: 'E12', 22: 'E12', 23: 'E12', 24: 'E5', 25: 'E5', 31: 'F10',
    },
    bonuses: [
      [100, 3, [11, 12, 13, 14, 15, 16, 21, 22, 23]],
      [200, 10, [21, 22, 23, 24, 25]],
    ],
    income: 30,
  };
  const steps = [11, 12, 13, 14, 15, 16];

  it('legacy takes three of them, two with a deploy', () => {
    const p = planTurn(input(live, LEGACY));
    expect(steps.filter((t) => attacked(p, t))).toEqual([11, 13, 14]);
  });

  it('takes none: each says why, and the income stays on the front', () => {
    // The lead lever at its old 3× (#813): below it nothing strikes the stacks beside the steps.
    const p = planTurn(input(live, { experiments: ['full-offence-3'] }));
    expect(steps.filter((t) => attacked(p, t))).toEqual([]);
    expect(p.rationale.filter((l) => l.includes('(#978)')).length).toBeGreaterThanOrEqual(3);
    expect(p.deploys.reduce((n, d) => n + d.armies, 0)).toBe(30);
    expect(p.deploys.every((d) => [1, 2, 3].includes(d.territoryId))).toBe(true);
  });

  it('by default (#813) the income strikes the stack on T22, breaking B200, so T13 and T14 beside it are no free kill', () => {
    const p = planTurn(input(live));
    expect(attacked(p, 22)).toBe(true);
    expect(p.rationale.join('\n')).toMatch(/army lead: breaks enemy bonus B200/);
    expect([15, 16].filter((t) => attacked(p, t))).toEqual([]);
  });
});
