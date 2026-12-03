// #789 (live, a 1v1 in contact): the plan put all 18 armies (13 income + a 5-army Reinforcement card) on the two
// borders of a held +4 bonus that the opponent's ~26 deploy breaks through either border whatever goes there, and
// moved idle armies out of an uncontested front toward it, while five 2-army neutrals sat beside that front. The
// owner's alternative: hold the main gate against the stacks beside it, and take the neutrals with the rest.
//
// Synthetic map (every id and name made up): held +4 bonus B701 {1,2,3,4}, borders 1 (3 armies) and 2 (3 armies)
// facing enemy stacks 31 (6) and 32 (5). Territory 5 (outside B701) borders 1 and five neutrals 41–45; 42 and 43
// start the +3 bonus B702 {42,43,46,47}, 41, 44 and 45 the +4 bonus B703 {41,44,45,48,49}. No enemy in view beside 5.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { planTurn, type PlanOptions, type PlannerSettings, type TurnPlan } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine, neutral } from './helpers.js';

const ME = 10;
const FOE = 20;
const STD: PlannerSettings = {
  offensiveKillRate: 60,
  defensiveKillRate: 70,
  oneArmyStandsGuard: true,
  luckModifier: 0,
  roundingMode: 'StraightRound',
};

function makeMap(ids: number[], edges: [number, number][], bonuses: [number, number, number[]][]): GameMap {
  return {
    id: 1,
    name: 'Unholdable',
    territories: ids.map((id) => ({
      id,
      name: `T${id}`,
      connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
    })),
    bonuses: bonuses.map(([id, value, territoryIds]) => ({ id, name: `B${id}`, value, territoryIds, bonusIds: [] })),
    distributionModes: [],
  };
}
const foe = (territoryId: number, armies: number): TerritoryState => ({
  territoryId,
  owner: { kind: 'player', playerId: FOE },
  armies,
});
/** `africaBonuses: false` leaves 41–49 in no bonus (a capture there adds no income). */
const graph = (africaBonuses: boolean) =>
  buildGraph(
    makeMap(
      [1, 2, 3, 4, 5, 31, 32, 33, 34, 41, 42, 43, 44, 45, 46, 47, 48, 49],
      [
        [1, 2], [1, 3], [2, 3], [3, 4],
        [1, 31], [2, 32], [31, 32], [31, 33], [32, 34], [33, 34],
        [1, 5],
        [5, 41], [5, 42], [5, 43], [5, 44], [5, 45],
        [42, 43], [43, 46], [46, 47], [41, 48], [44, 49], [44, 45], [48, 49],
      ],
      [
        [701, 4, [1, 2, 3, 4]],
        ...(africaBonuses
          ? ([
              [702, 3, [42, 43, 46, 47]],
              [703, 4, [41, 44, 45, 48, 49]],
            ] as [number, number, number[]][])
          : []),
        [704, 3, [31, 32, 33, 34]],
      ],
    ),
  );
/** T5 with `armies`, the five neutrals beside it with `neutrals` each. */
const africa = (armies: number, neutrals: number) =>
  board([
    mine(1, 3), mine(2, 3), mine(3, 1), mine(4, 1), mine(5, armies),
    foe(31, 6), foe(32, 5), foe(33, 1), foe(34, 1),
    ...[41, 42, 43, 44, 45].map((id) => neutral(id, neutrals)),
    ...[46, 47, 48, 49].map((id) => neutral(id, 2)),
  ]);
const NEUTRALS = [41, 42, 43, 44, 45];
const plan = (
  options: PlanOptions = {},
  { players = [{ id: ME }, { id: FOE }], b = africa(4, 2), africaBonuses = true, enemyDeploy = 26 } = {},
) =>
  planTurn({
    graph: graph(africaBonuses),
    board: b,
    me: ME,
    income: 18,
    cardArmies: 5,
    settings: STD,
    game: { players, turn: 13 },
    options: { adapt: true, enemyDeploy, ...options },
  });
const LEGACY: PlanOptions = { experiments: ['legacy-contact-holds'] };
const deployedTo = (p: TurnPlan, id: number) => p.deploys.filter((d) => d.territoryId === id).reduce((n, d) => n + d.armies, 0);
const taken = (p: TurnPlan) => [...new Set(p.moves.filter((m) => m.kind === 'attack' && NEUTRALS.includes(m.to)).map((m) => m.to))].sort();
const orders = (p: TurnPlan) => ({ deploys: p.deploys, moves: p.moves.map((m) => [m.kind, m.from, m.to, m.armies]) });

describe('#789: a 1v1 in contact pays no more for holds that cannot stop one deploy', () => {
  it('legacy-contact-holds pours the whole income into the two borders', () => {
    const p = plan(LEGACY);
    expect(deployedTo(p, 1) + deployedTo(p, 2)).toBe(18);
    expect(taken(p).length).toBeLessThanOrEqual(1);
  });

  it('keeps each gate at its floor against the stacks beside it and takes the five neutrals with the rest', () => {
    const p = plan();
    // The floor: T1 beats the 5 movable beside it (1 more); T2 already does.
    expect(deployedTo(p, 1)).toBe(1);
    expect(taken(p)).toEqual(NEUTRALS);
    expect(deployedTo(p, 1) + deployedTo(p, 2)).toBeLessThanOrEqual(7);
    expect(p.moves.some((m) => m.kind === 'transfer' && m.from === 5)).toBe(false);
    expect(p.rationale.join('\n')).toMatch(
      /1v1 in contact \(#789\): the opponent's one deploy breaks bonus B701 \(#701\) \(\+4\) as surely with all 17 armies left spread over its borders as without them, so the borders keep only their floor/,
    );
    expect(p.rationale.join('\n')).not.toMatch(/what is left goes to the borders of B701/);
    // Still kept, never conceded: the warnings say what breaks it.
    expect(p.conceded).toEqual([]);
    expect(p.warnings.join('\n')).toMatch(/Player 20's ~26 deploy can still break bonus B701/);
  });

  it('keeps idle armies on an uncontested front instead of walking them into the bonus that falls anyway', () => {
    // The neutrals beside T5 are in no bonus and lose more than they pay back: nothing takes them this turn.
    const b = africa(8, 4);
    const legacy = plan(LEGACY, { b, africaBonuses: false });
    expect(legacy.moves).toContainEqual(expect.objectContaining({ kind: 'transfer', from: 5, to: 1, armies: 7 }));
    const p = plan({}, { b, africaBonuses: false });
    expect(p.moves.some((m) => m.kind === 'transfer' && m.from === 5)).toBe(false);
    expect(p.rationale.join('\n')).toMatch(
      /Keep the 7 idle armies on T5 \(#5\): it faces open neutrals and no enemy, and T1 \(#1\) is in bonus B701 \(#701\) \(\+4\), which the opponent's one deploy breaks whatever goes there \(#789\)/,
    );
  });

  it('does not keep the idle stack beside the fog, or for neutrals no expansion takes (#808 item 6)', () => {
    const keepLine = /Keep the 7 idle armies on T5 \(#5\)/;
    // A fogged neighbour of T5 may be the enemy's: T5 is no uncontested front.
    const fog = board([...africa(8, 4).territories.filter((t) => t.territoryId !== 41), { territoryId: 41, owner: { kind: 'unknown' }, armies: null, fogLevel: 'Fogged' }]);
    const p = plan({}, { b: fog, africaBonuses: false });
    expect(p.rationale.join('\n')).not.toMatch(keepLine);
    // The neutrals beside T5 only in a +2 bonus of nine whose far members stand on 8: too costly to finish, so plain
    // expansion never takes them and the stack would wait beside them turn after turn.
    const ids = [1, 2, 3, 4, 5, 31, 32, 33, 34, 41, 42, 43, 44, 45, 46, 47, 48, 49];
    const edges = [...graph(false).neighbors.entries()].flatMap(([a, ns]) => [...ns].filter((b) => b > a).map((b) => [a, b] as [number, number]));
    const costly = buildGraph(makeMap(ids, edges, [[701, 4, [1, 2, 3, 4]], [704, 3, [31, 32, 33, 34]], [706, 2, [...NEUTRALS, 46, 47, 48, 49]]]));
    const costlyBoard = board([...africa(8, 4).territories.filter((t) => t.territoryId < 46), ...[46, 47, 48, 49].map((id) => neutral(id, 8))]);
    const q = planTurn({
      graph: costly,
      board: costlyBoard,
      me: ME,
      income: 18,
      cardArmies: 5,
      settings: STD,
      game: { players: [{ id: ME }, { id: FOE }], turn: 13 },
      options: { adapt: true, enemyDeploy: 26 },
    });
    expect(q.rationale.join('\n')).not.toMatch(keepLine);
    // The board the #789 test keeps the stack on still keeps it.
    expect(plan({}, { b: africa(8, 4), africaBonuses: false }).rationale.join('\n')).toMatch(keepLine);
  });

  it('never says the spread saves nothing after the plan spent what was left on those borders (#808 item 4)', () => {
    // At a deploy of 16 the floored pass spreads all 17 over T1 and T2 (each then needs 15–16 of the 16 to take): the
    // line the post-capture pass used to add ("with all 0 armies left spread") contradicted that, and marked the bonus
    // unholdable for rule 6.
    const p = plan({}, { enemyDeploy: 16 });
    const text = p.rationale.join('\n');
    expect(text).toMatch(/Deploy 8 more to T1 \(#1\)/);
    expect(text).not.toMatch(/#789/);
    expect(deployedTo(p, 1) + deployedTo(p, 2)).toBe(18);
  });

  it('changes nothing when what is left can hold the bonus', () => {
    expect(orders(plan({}, { enemyDeploy: 8 }))).toEqual(orders(plan(LEGACY, { enemyDeploy: 8 })));
  });

  it('changes nothing in a free-for-all', () => {
    const players = [{ id: ME }, { id: FOE }, { id: 30 }];
    expect(orders(plan({}, { players }))).toEqual(orders(plan(LEGACY, { players })));
  });

  it('changes nothing under an explicit goal (the profile rules are off)', () => {
    expect(orders(plan({ goal: 'balanced' }))).toEqual(orders(plan({ goal: 'balanced', ...LEGACY })));
  });
});
