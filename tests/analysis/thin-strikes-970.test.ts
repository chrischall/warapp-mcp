// #970: a strike on an opponent read from a thin share of its frontier (under 0.4) is sized for what the fog can hide —
// its defenders, its stacks beside the target moving in, a stack on each neighbour the fog hides and its deploy at the
// high end of the thin-evidence range — and is topped up from idle armies, or dropped, never sent at the old size.
// Synthetic maps only: every id and name is made up.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import type { ObservedTurn, OpponentTrack } from '../../src/analysis/opponents.js';
import { SURRENDER_EVIDENCE_COVERAGE } from '../../src/analysis/outlook.js';
import { planTurn, type PlanInput, type PlannerSettings, type TurnPlan } from '../../src/analysis/planner.js';
import type { EnemyDeployEstimate } from '../../src/analysis/plan/shared.js';
import {
  isSmallThinStrike,
  THIN_READ_COVERAGE,
  THIN_SMALL_LISTED,
  thinAttacks,
  thinAttackWarning,
  thinCheckLines,
  thinLine,
  thinReadOf,
  thinSizing,
  thinSmallBound,
  thinSmallSummary,
} from '../../src/analysis/plan/thin-strikes.js';
import type { GameMap } from '../../src/normalize.js';
import { board } from './helpers.js';

const ME = 10;
const E = 20;
const F = 30;
const STD: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };

/** A hand-built track of player `playerId` at `income`, every turn read from `share` of its frontier. */
function track(playerId: number, income: number, share: number | undefined, end = 9): OpponentTrack {
  const list: ObservedTurn[] = [income, income, income].map((r, i) => ({
    from: end - 3 + i,
    to: end - 3 + i + 1,
    observed: r,
    raw: r,
    cap: 2000,
    counted: [],
    captured: [],
    fromFog: [],
    reveals: [],
    visibleIncome: 5,
    earned: r,
    net: 0,
    losses: 0,
    fogArmies: 0,
    measured: 0,
    broken: [],
    brokenValue: 0,
    low: r,
    high: r,
    reinforced: [],
    grewFromFog: [],
    emptied: [],
    combat: 0,
    ...(share !== undefined ? { coverage: { inView: Math.round(share * 10), frontier: 10, share, hiddenBonuses: 0 } } : {}),
  }));
  return {
    playerId,
    firstSeen: 1,
    lastTurn: end,
    turns: list,
    base: 5,
    bonusIncome: 0,
    visibleIncome: 5,
    income,
    incomeTurns: list.map((x) => x.from),
    observedRange: { min: income, max: income },
    incomeMethod: 'max-observed',
    incomeLowered: 0,
    unexplained: 0,
    inferred: null,
    visible: 1,
    turnsUnseen: 0,
    turnsUnseenAtLeast: false,
    earnedAtLeast: null,
    warnings: [],
    notes: [],
  };
}

/** 'M5' mine 5, 'n2' neutral 2, 'E3' player 20 with 3, 'F3' player 30 with 3, 'u' fogged, 'e' player 20 armies hidden. */
const cell = (id: number, s: string): TerritoryState => {
  if (s === 'u') return { territoryId: id, owner: { kind: 'unknown' }, armies: null, fogLevel: 'Fogged' };
  if (s === 'e') return { territoryId: id, owner: { kind: 'player', playerId: E }, armies: null, fogLevel: 'OwnerOnly' };
  const n = Number(s.slice(1));
  if (s[0] === 'n') return { territoryId: id, owner: { kind: 'neutral' }, armies: n };
  const playerId = s[0] === 'M' ? ME : s[0] === 'E' ? E : F;
  return { territoryId: id, owner: { kind: 'player', playerId }, armies: n };
};

interface Scenario {
  edges: string;
  cells: Record<number, string>;
  bonuses?: Array<[number, number, number[]]>;
  income: number;
}

function input(sc: Scenario, share: number | undefined, options: PlanInput['options'] = {}, tracked = 17): PlanInput {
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
    name: 'Thin',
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
    game: { players: [{ id: ME }, { id: E }, { id: F }], turn: 9, fog: 'Foggy', symmetricStart: true },
    tracks: [track(E, tracked, share)],
    turn: 9,
  };
}

const attacked = (p: TurnPlan, to: number) => p.moves.find((m) => m.kind === 'attack' && m.to === to);
const LEGACY = { experiments: ['legacy-thin-strikes'] };

/** An estimate as the planner reads it (only the fields the rule uses). */
const est = (over: Partial<EnemyDeployEstimate>): EnemyDeployEstimate =>
  ({ playerId: E, estimate: 20, source: 'tracked', coverage: { share: 0.3 }, thinEvidence: { lower: 17, upper: 40 }, ...over }) as EnemyDeployEstimate;

describe('#970: the thin read', () => {
  it('is the surrender line\'s thin label', () => {
    expect(THIN_READ_COVERAGE).toBe(SURRENDER_EVIDENCE_COVERAGE);
  });

  it('is thin under 0.4 of its frontier, measured; not at 0.4, unmeasured, or with a known income', () => {
    expect(thinReadOf(est({}))).toEqual({ player: E, coverage: 0.3, lower: 17, upper: 40, deploy: 40 });
    expect(thinReadOf(est({ coverage: { share: 0.4 } as EnemyDeployEstimate['coverage'] }))).toBeUndefined();
    expect(thinReadOf(est({ coverage: null }))).toBeUndefined();
    expect(thinReadOf(est({ known: { income: 30, was: 20 } }))).toBeUndefined();
    expect(thinReadOf(undefined)).toBeUndefined();
  });

  it('its deploy is the high end of the range with its card on top, never below the estimate', () => {
    // Estimate 25 = income 20 + a card of 5: the high end 40 + 5.
    expect(thinReadOf(est({ estimate: 25, card: { armies: 5 } as EnemyDeployEstimate['card'] }))!.deploy).toBe(45);
    // A range topping below the estimate keeps the estimate.
    expect(thinReadOf(est({ estimate: 50, thinEvidence: { lower: 17, upper: 30 } as EnemyDeployEstimate['thinEvidence'] }))!.deploy).toBe(50);
  });
});

describe('#970: the size on its territory', () => {
  // T5 (E 24) beside my T1; its own T6 (9) beside it; T7 fogged; T8 its own with hidden armies; its largest stack in view
  // elsewhere is T9 (31: 30 movable).
  const sc: Scenario = {
    edges: '1-5 5-6 5-7 5-8 6-9',
    cells: { 1: 'M65', 5: 'E24', 6: 'E9', 7: 'u', 8: 'e', 9: 'E31' },
    income: 10,
  };
  const inp = input(sc, 0.3);
  const territories = new Map(inp.board.territories.map((t) => [t.territoryId, t]));
  const read = thinReadOf(est({}))!;
  const sz = thinSizing({ graph: inp.graph, territories, isMine: (x) => x === 1, guard: 1, t: 5, defenders: 24, read });

  it('counts the defenders, the stacks moving in, a stack on each hidden neighbour and the high deploy', () => {
    expect(sz).toMatchObject({ gather: 8, gatherFrom: [6], hidden: [7, 8], perHidden: 30, deployHere: 40 });
    expect(sz.total).toBe(24 + 8 + 60 + 40);
  });

  it('says so in one line', () => {
    expect(thinLine(sz)).toBe(
      'thin read on player 20 (30% of its frontier): this strike assumes 24 defenders, 8 moved in from its stacks beside it, ' +
        '60 from the 2 neighbours the fog hides (~30 each, its largest stack in view) and its ~40 deploy (the high end of its ~17–40 range), 132 in all',
    );
  });

  it('a Local Deployment bound lowers the deploy that reaches it', () => {
    const ld = thinSizing({ graph: inp.graph, territories, isMine: (x) => x === 1, guard: 1, t: 5, defenders: 24, read, deployAt: () => 12 });
    expect(ld.deployHere).toBe(12);
    expect(thinLine(ld)).toContain('its ~12 deploy that can land there (Local Deployment: of ~40, the high end of its ~17–40 range), 104 in all');
  });

  describe('warapp_check_plan: each given attack on such a territory', () => {
    const base = { graph: inp.graph, board: inp.board, mine: new Set([1]), estimates: [est({})], settings: STD, friend: (p: number) => p === ME };
    const name = (t: number) => `T${t} (#${t})`;

    it('says what the strike assumes and what takes it', () => {
      const [a] = thinAttacks({ ...base, moves: [{ from: 1, to: 5, armies: 64 }] });
      // 132 defenders at 60% kills: 220 take it.
      expect(a).toMatchObject({ territory: 5, player: E, sent: 64, percent: false, need: 220 });
      expect(thinAttackWarning(a!, name)).toBe(`Attack on T5 (#5): ${thinLine(sz)}: 220 take it then, and these orders send 64 (#970).`);
    });

    it('one that sends enough is said to take it even so; a percentage order is named', () => {
      const [a] = thinAttacks({ ...base, moves: [{ from: 1, to: 5, armies: 220 }] });
      expect(thinAttackWarning(a!, name)).toMatch(/; the 220 these orders send take it even so \(#970\)\.$/);
      const [b] = thinAttacks({ ...base, moves: [{ from: 1, to: 5, armies: 50, byPercent: true }] });
      expect(thinAttackWarning(b!, name)).toMatch(/: 220 take it then, and a percentage order sends an amount not known in advance \(#970\)\.$/);
    });

    it('nothing for a well-read opponent, a transfer-only order or a friend', () => {
      expect(thinAttacks({ ...base, estimates: [est({ coverage: { share: 0.5 } as EnemyDeployEstimate['coverage'] })], moves: [{ from: 1, to: 5, armies: 64 }] })).toEqual([]);
      expect(thinAttacks({ ...base, moves: [{ from: 1, to: 5, armies: 64, mode: 'transfer-only' }] })).toEqual([]);
      expect(thinAttacks({ ...base, friend: () => true, moves: [{ from: 1, to: 5, armies: 64 }] })).toEqual([]);
    });
  });
});

describe('#970 in the planner: warn only, the orders unchanged', () => {
  // The live shape: my 65 on T1 beside player 20's 24 on T5, which completes its +5 bonus (a break target); T5's other
  // neighbours are the fog (T7) and its own T6 (4). Player 20 is tracked at 17 from 30% of its frontier.
  const sc: Scenario = {
    edges: '1-2 1-5 5-6 5-7 2-11',
    cells: { 1: 'M65', 2: 'M3', 5: 'E24', 6: 'E4', 7: 'u', 11: 'n2' },
    bonuses: [[1, 5, [5]]],
    income: 20,
  };
  const orders = (p: TurnPlan) => JSON.stringify([p.deploys, p.moves, p.expected]);
  const thinWarnings = (p: TurnPlan) => p.warnings.filter((l) => /\(#970[,)]/.test(l));

  it('a strike short of what the fog may hide is kept as legacy plans it, with one warning', () => {
    const legacy = planTurn(input(sc, 0.3, LEGACY));
    const p = planTurn(input(sc, 0.3));
    expect(attacked(legacy, 5)).toBeDefined();
    expect(orders(p)).toBe(orders(legacy));
    expect(p.rationale).toEqual(legacy.rationale);
    const sent = attacked(p, 5)!.armies;
    expect(thinWarnings(p)).toEqual([
      expect.stringMatching(
        new RegExp(
          `^Attack on T5 \\(#5\\): thin read on player 20 \\(30% of its frontier\\): this strike assumes 24 defenders, 3 moved in from its stacks beside it, \\d+ from the 1 neighbour the fog hides .*, \\d+ in all: \\d+ take it then, and it sends ${sent} \\(#970\\)\\.$`,
        ),
      ),
    ]);
    expect(thinWarnings(legacy)).toEqual([]);
    expect(p.warnings.filter((l) => !/\(#970[,)]/.test(l))).toEqual(legacy.warnings);
  });

  it('nothing for a well-read opponent (60%) or an unmeasured coverage', () => {
    expect(planTurn(input(sc, 0.6))).toEqual(planTurn(input(sc, 0.6, LEGACY)));
    expect(planTurn(input(sc, undefined))).toEqual(planTurn(input(sc, undefined, LEGACY)));
  });

  it('nothing under an explicit enemy deploy', () => {
    expect(planTurn(input(sc, 0.3, { enemyDeploy: 10 }))).toEqual(planTurn(input(sc, 0.3, { enemyDeploy: 10, ...LEGACY })));
  });

  it('nothing for an attack that already sends enough', () => {
    // No fog beside T5 and a 400 stack: the plan's break sends far more than its thin size asks.
    const big: Scenario = { ...sc, edges: '1-2 1-5 5-6 2-11', cells: { 1: 'M400', 2: 'M3', 5: 'E24', 6: 'E4', 11: 'n2' }, income: 200 };
    const p = planTurn(input(big, 0.3));
    expect(orders(p)).toBe(orders(planTurn(input(big, 0.3, LEGACY))));
    if (attacked(p, 5)) expect(thinWarnings(p)).toEqual([]);
  });

  it('#999: a small plain-sized completion is kept and counted in the summary line, not warned of alone', () => {
    // Goal complete-bonus: my +3 bonus B1 lacks only player 20's T5 (1 army), beside the fog (T7).
    const cb: Scenario = { edges: '1-5 5-7 1-2', cells: { 1: 'M3', 2: 'M2', 5: 'E1', 7: 'u' }, bonuses: [[1, 3, [1, 2, 5]]], income: 5 };
    const legacy = planTurn(input(cb, 0.3, { goal: 'complete-bonus', ...LEGACY }));
    const p = planTurn(input(cb, 0.3, { goal: 'complete-bonus' }));
    expect(attacked(legacy, 5)).toBeDefined();
    expect(orders(p)).toBe(orders(legacy));
    const sent = attacked(p, 5)!.armies;
    expect(sent).toBeLessThanOrEqual(3);
    expect(thinWarnings(p)).toEqual([
      `1 small strike on a thin read (player 20), ${sent} arm${sent === 1 ? 'y' : 'ies'} at risk in all: T5 (#5) ${sent}. Each sends at most 3 (3 armies or a tenth of my income, at most 20) and is short of what the fog may hide, but loses little if it fails (#970, #999).`,
    ]);
  });

  it('a sure strike (1v1) keeps its size and is warned of', () => {
    // My 60 on T1 beside player 20's 5 on T5, nothing hidden beside it; its tracked 6 read from 30% of its frontier.
    const duel: Scenario = {
      edges: '1-5 5-6 1-2 6-7 7-8 8-9',
      cells: { 1: 'M60', 2: 'M2', 5: 'E5', 6: 'E2', 7: 'u', 8: 'u', 9: 'u' },
      bonuses: [[2, 15, [7, 8, 9]]],
      income: 20,
    };
    const one = (o: PlanInput['options']) => {
      const i = input(duel, 0.3, { sureStrikes: true, ...o }, 6);
      return planTurn({ ...i, game: { ...i.game!, players: [{ id: ME }, { id: E }] } });
    };
    const p = one({});
    const legacy = one(LEGACY);
    expect(attacked(legacy, 5)!.reason).toMatch(/^Sure strike on T5 \(#5\): \d+ win even if player 20 moves 1 in and deploys its whole deploy of 16 there first \(#813\)$/);
    expect(orders(p)).toBe(orders(legacy));
    expect(p.rationale).toEqual(legacy.rationale);
    expect(thinWarnings(p)).toEqual([
      `Attack on T5 (#5): thin read on player 20 (30% of its frontier): this strike assumes 5 defenders, 1 moved in from its stacks beside it and its ~20 deploy (the high end of its ~6–20 range), 26 in all: 43 take it then, and it sends ${attacked(p, 5)!.armies} (#970).`,
    ]);
  });
});

describe('#989: a big border deploy on a fog guess is named (report only)', () => {
  // A 1v1: my +8 bonus T1–T3, its border T1 beside player 20's 3 on T5, which borders the fog. Player 20 is tracked at 5
  // from 20% of its frontier, so its estimate rides the fog prior (my income, 40).
  const sc: Scenario = {
    edges: '1-2 2-3 1-3 1-5 5-7 7-8',
    cells: { 1: 'M4', 2: 'M2', 3: 'M2', 5: 'E3', 7: 'u', 8: 'u' },
    bonuses: [[1, 8, [1, 2, 3]], [2, 60, [7, 8]]],
    income: 40,
  };
  const duel = (share: number | undefined, o: PlanInput['options'] = {}) => {
    const i = input(sc, share, o, 5);
    return { ...i, game: { ...i.game!, players: [{ id: ME }, { id: E }] } };
  };
  const guess = (p: TurnPlan) => p.warnings.filter((l) => l.includes('(#989)'));

  it('names the border, the deploy, the prior and the evidence', () => {
    const p = planTurn(duel(0.2));
    const dep = p.deploys.find((d) => d.territoryId === 1)!.armies;
    expect(dep).toBeGreaterThanOrEqual(10);
    expect(guess(p)).toEqual([
      expect.stringMatching(
        new RegExp(
          `^${dep} of my 40 income goes to T1 \\(#1\\) on a fog guess \\(#989\\): player 20's ~\\d+ is the fog prior's \\(tracked ~5, 20% of its frontier read\\), ` +
            "against its 2 movable beside it; on the evidence alone the threat there is ~7, not ~\\d+\\. Try warapp_check_plan with enemy_deploy",
        ),
      ),
    ]);
  });

  it('nothing for a well-read opponent, or under an explicit enemy deploy', () => {
    expect(guess(planTurn(duel(0.9)))).toEqual([]);
    expect(guess(planTurn(duel(0.2, { enemyDeploy: 30 })))).toEqual([]);
  });
});

describe('#999: the warning scales with the stakes', () => {
  it('a strike is small at up to 3 armies or a tenth of my income, never a percentage order', () => {
    expect(thinSmallBound(0)).toBe(3);
    expect(thinSmallBound(39)).toBe(3);
    expect(thinSmallBound(50)).toBe(5);
    // A big income's tenth is capped: 124 armies on 1,247 is no small strike.
    expect(thinSmallBound(1247)).toBe(20);
    expect(isSmallThinStrike(124, 1247)).toBe(false);
    expect(isSmallThinStrike(3, 10)).toBe(true);
    expect(isSmallThinStrike(4, 10)).toBe(false);
    expect(isSmallThinStrike(5, 50)).toBe(true);
    expect(isSmallThinStrike(1, 10, true)).toBe(false);
  });

  it('the summary counts them, totals the armies and lists at most THIN_SMALL_LISTED', () => {
    const name = (t: number) => `T${t} (#${t})`;
    expect(thinSmallSummary([], 10, name)).toBeUndefined();
    const many = Array.from({ length: THIN_SMALL_LISTED + 2 }, (_, i) => ({ territory: 100 - i, player: i % 2 ? F : E, sent: 2 }));
    const line = thinSmallSummary(many, 10, name)!;
    expect(line).toMatch(/^10 small strikes on a thin read \(players 20, 30\), 20 armies at risk in all: T91 \(#91\) 2, T92 \(#92\) 2, /);
    expect(line).toContain('T98 (#98) 2, and 2 more. Each sends at most 3');
  });

  // A 1-army grab of an empty territory beside the fog, and a large strike, on the same thin-read opponent.
  const sc: Scenario = {
    edges: '1-5 5-7 1-2 2-6 6-8',
    cells: { 1: 'M3', 2: 'M60', 5: 'E0', 6: 'E24', 7: 'u', 8: 'u' },
    income: 10,
  };
  const inp = input(sc, 0.3);
  const base = { graph: inp.graph, board: inp.board, mine: new Set([1, 2]), estimates: [est({})], settings: STD, friend: (p: number) => p === ME };

  it('check_plan: a 1-army grab of an empty territory is small, a large strike is not', () => {
    const hits = thinAttacks({ ...base, moves: [{ from: 1, to: 5, armies: 1 }, { from: 2, to: 6, armies: 59 }] });
    expect(hits.map((a) => [a.territory, a.sent, isSmallThinStrike(a.sent, sc.income, a.percent)])).toEqual([
      [5, 1, true],
      [6, 59, false],
    ]);
  });

  it('check_plan: the large strike keeps its line, the small grab is one summary line; a small one sending enough says nothing', () => {
    const name = (t: number) => `T${t} (#${t})`;
    const hits = thinAttacks({ ...base, moves: [{ from: 1, to: 5, armies: 1 }, { from: 2, to: 6, armies: 59 }] });
    const lines = thinCheckLines(hits, sc.income, name);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^Attack on T6 \(#6\): thin read on player 20 .* these orders send 59 \(#970\)\.$/);
    expect(lines[1]).toMatch(/^1 small strike on a thin read \(player 20\), 1 army at risk in all: T5 \(#5\) 1\. /);
    // A small strike that sends enough says nothing.
    const enough = hits.map((a) => (a.territory === 5 ? { ...a, need: 1 } : a));
    expect(thinCheckLines(enough, sc.income, name)).toHaveLength(1);
  });
});
