// #203: adapting in a free-for-all on a big army lead, an enemy member of the closest bonus (rule
// 4f) was left to the lead strikes, which run after the income is spent and count standing armies
// only — so the deploy went to a farther bonus's step instead. Now such a member is a step into its
// bonus (sized like a lead strike: its defenders plus its owner's deploy), funded from this turn's
// deploy in rule 4f's order, under the Local Deployment pools; and when it still does not fit,
// the skip line says what the deploy could add. Every map, id and name here is made up.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BoardState, TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { planTurn, type PlanInput, type PlannerSettings, type TurnPlan } from '../../src/analysis/planner.js';
import { OWNER_NEUTRAL, type LiveTerritory } from '../../src/live.js';
import type { GameMap } from '../../src/normalize.js';
import { validateTurn } from '../../src/tools/turn.js';
import { board, mine, neutral, noSureStrikes } from './helpers.js';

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
const field = (): BoardState =>
  board([
    mine(1, 9),
    neutral(2, 12),
    enemy(3, 0, 20),
    mine(4, 2),
    neutral(5, 6),
    neutral(6, 2),
    neutral(7, 2),
    mine(8, 60),
    enemy(20, 20, 20),
    enemy(30, 5, 30),
  ]);
const input = (settings: PlannerSettings = OFF): PlanInput => ({
  graph: g,
  board: field(),
  me: ME,
  income: 20,
  settings,
  game: { players: [{ id: ME }, { id: 20 }, { id: 30 }], turn: 10 },
  options: { adapt: true, sureStrikes: false },
});
const attacks = (p: TurnPlan) => p.moves.filter((m) => m.kind === 'attack');
const why = (p: TurnPlan) => p.rationale.join('\n');

/** The plan passes warapp_submit_turn's validator: its warnings (it throws on a refusal). */
function valid(p: TurnPlan, i: PlanInput) {
  const names = new Map(i.graph.map.territories.map((t) => [t.id, t.name]));
  const ref = (id: number) => ({ id, name: names.get(id)! });
  return validateTurn({
    map: i.graph.map,
    board: i.board.territories.map(
      (t): LiveTerritory => ({
        territoryId: t.territoryId,
        fogLevel: 1,
        fogged: false,
        owner: t.owner.kind === 'player' ? t.owner.playerId : t.owner.kind === 'neutral' ? OWNER_NEUTRAL : -1,
        armies: t.armies,
      }),
    ),
    myInGameId: ME,
    income: i.income,
    guard: false,
    deploys: p.deploys.map((d) => ({ territory: ref(d.territoryId), armies: d.armies })),
    moves: p.moves.map((m) => ({ from: ref(m.from), to: ref(m.to), armies: m.armies })),
  }).warnings;
}

describe("#203: the closest bonus's enemy member gets the deploy on an army lead", () => {
  it("takes the 0-army enemy member with deploy plus standing armies, sized for its owner's deploy", () => {
    const i = input();
    const p = planTurn(i);
    const hit = attacks(p).find((m) => m.to === 3);
    expect(hit).toBeDefined();
    expect(hit!.from).toBe(1);
    // 0 defenders plus player 20's ~5 deploy: 15 at 30/75. T1 spares 8 of its 9 standing.
    expect(hit!.armies).toBeGreaterThanOrEqual(15);
    expect(p.deploys.find((d) => d.territoryId === 1)?.armies ?? 0).toBeGreaterThanOrEqual(hit!.armies - 8);
    expect(why(p)).toMatch(
      /Attack T3 \(#3\) from T1 \(#1\) with \d+ \(deploy \d+ there\): advances bonus B901 \(#901\).*army lead.*sure even if player 20 deploys its ~5 there first/,
    );
    expect(p.warnings.join('\n')).not.toMatch(/Attack on enemy T3 \(#3\) assumes/);
    expect(valid(p, i)).toEqual([]);
  });

  it('does not fund the farther bonus first', () => {
    const p = planTurn(input());
    // B's step needs 18 of deploy on T4: what A's step leaves does not cover it.
    expect(attacks(p).map((m) => m.to)).not.toContain(5);
  });

  it('under Local Deployment only the free armies reach T1: the sure step does not fit, so it is taken at its bare cost (#214)', () => {
    // B903 (+15) is held: its 15 deploy only on T8; the 5 free armies may go anywhere. T1's 8 to
    // spare plus 5 is 13, short of the sure 15. Before #214 the step was skipped; its bare cost (1:
    // the 0 armies standing there now) fits, and #120's warning says what it faces if player 20
    // deploys there first.
    const i = input({ ...OFF, localDeployments: true });
    const p = planTurn(i);
    const hit = attacks(p).find((m) => m.to === 3);
    expect(hit).toMatchObject({ from: 1 });
    expect(hit!.armies).toBeLessThan(15);
    expect(hit!.reason).toMatch(
      /advances bonus B901 \(#901\).*sized for the 0 defenders there now: 15 would be sure even if player 20 deploys its ~5 there first, more than this turn can fund \(#214\)/,
    );
    expect(p.warnings.join('\n')).toMatch(/Attack on enemy T3 \(#3\) assumes its owner does not reinforce it first: if player 20 deploys its ~5 there, \d+ attack 5 \(win chance 0%\); 15 would be sure\./);
    expect(why(p)).not.toMatch(/T3 \(#3\) \(player 20, 0 armies\): a lead strike/);
    expect(valid(p, i)).toEqual([]);
  });

  it('is deterministic', () => {
    expect(JSON.stringify(planTurn(input()))).toBe(JSON.stringify(planTurn(input())));
  });
});

// Two randomized synthetic boards from a planner sweep (made-up map, ids and players).
const sweepBoards = JSON.parse(
  readFileSync(new URL('../fixtures/lead-step-boards.json', import.meta.url), 'utf8'),
) as Record<'retire' | 'skip' | 'rollback', { map: GameMap; territories: TerritoryState[]; income: number; settings: PlannerSettings; options: PlanInput['options']; game: PlanInput['game']; turn: number; tracks: PlanInput['tracks'] }>;
/** `armies` overrides a territory's armies on the stored board (#774 re-shaped two of them). */
const sweepInput = (k: 'retire' | 'skip' | 'rollback', armies: Record<number, number> = {}): PlanInput => {
  const b = sweepBoards[k];
  return {
    graph: buildGraph(b.map),
    board: {
      source: 'gamefeed',
      verified: false,
      territories: b.territories.map((t) => (armies[t.territoryId] === undefined ? t : { ...t, armies: armies[t.territoryId]! })),
    },
    me: ME,
    income: b.income,
    settings: b.settings,
    turn: b.turn,
    ...(b.tracks ? { tracks: b.tracks } : {}),
    game: b.game,
    options: b.options,
  };
};
const reasonFor = (p: TurnPlan, id: number) =>
  p.rationale.find((l) => l.startsWith('Not attacking'))?.split(/; (?=T\d+ \(#\d+\) \(player)/).find((s) => s.includes(`T${id} (#${id}) (player`)) ?? '';

describe('#203 review: a lead step its bonus pass does not take', () => {
  it('goes back to its ordinary cost once its bonus pass does not take it', () => {
    // T13 (player 30, 3 armies, a member of B1002 +1) costs 21 as a lead step (3 + its owner's ~10)
    // but 5 at its plain size: the bonus pass cannot fund 21, and afterwards it is ranked at 5.
    // #431 (owner approval pending): conceded T2's 19 are doomed (the expected ~51 attack takes them)
    // and have nowhere to withdraw to, so they merge into conceded T3, which then holds, before rule
    // 4e's fallback could take T13 with them (18 against 13 if its owner reinforces it: 0% to win).
    const i = sweepInput('retire');
    const p = planTurn(i);
    expect(p.moves.find((m) => m.from === 2)).toMatchObject({ to: 3, kind: 'transfer', armies: 18 });
    expect(why(p)).not.toMatch(/T13 \(#13\) does not fit what the holds leave: it needs 21/);
    expect(why(p)).toMatch(/T13 \(#13\) \(player 30, 3 armies\): taking it needs 5 \(21 if player 30 deploys its ~10 there first\)/);
    expect(valid(p, i)).toEqual([]);
  });

  it("the skip line counts no deploy twice and points to no line that is not there", () => {
    // #774: T7 at 5 (1 on the stored board): its step is sized for player 20's ~3 share of its ~10
    // deploy, split over its 4 territories beside mine, and on 1 army it is now taken.
    const i = sweepInput('skip', { 7: 5 });
    const p = planTurn(i);
    const line = reasonFor(p, 7);
    expect(line).toMatch(/a lead strike .* needs 13 — sized for its 5 defenders plus player 20's ~3 share of its ~10 deploy \(split over its 4 territories beside mine\)/);
    expect(line).not.toMatch(/it fits|its line says why/);
    // What one neighbour could put into it when its bonus's step was tried: short of the 13.
    const m = line.match(/when its bonus's step was tried, T\d+ \(#\d+\) could spare (\d+) for it and this turn's deploy could add at most (\d+) there: (\d+) in all/);
    expect(m).not.toBeNull();
    expect(Number(m![1]) + Number(m![2])).toBe(Number(m![3]));
    expect(Number(m![3])).toBeLessThan(13);
    expect(valid(p, i)).toEqual([]);
  });
});

describe('#203 review: a lead step tried and not taken', () => {
  it("leaves no sure sizing behind: player 30's T21 is priced at the armies on it now", () => {
    // T21 is a lead step the bonus passes could not fund. Left assumed sure, it read as losing ~8 and
    // T2 was taken instead, from T6, as a "sure" attack it was not. #774: T21 at 8 (5 on the stored
    // board), since its step sized for player 30's ~11 share of its ~22 deploy (split over its 2
    // territories beside mine) now fits at 5; the lead strike on T2 is sure on that share.
    const i = noSureStrikes(sweepInput('rollback', { 21: 8 })); // #813: the rule under test, alone
    const p = planTurn(i);
    // #431 (owner approval pending): conceded T11's 12 are doomed and have nowhere to withdraw to, so
    // all 11 movable take the neutral T4 (2) rather than strike T21 at its plain size (0% to win if
    // player 30 reinforces it); rule 4e's fallback then expands into T1 from T15.
    expect(attacks(p).map((m) => [m.from, m.to, m.armies])).toEqual([[11, 4, 11], [6, 2, 23], [15, 1, 15]]);
    expect(attacks(p).find((m) => m.to === 2)!.reason).toMatch(/sure even if player 30 deploys its ~11 share of its ~22 deploy \(split over its 2 territories beside mine\) there first \(3 \+ 11 defenders\)/);
    // The lead step does not keep its sure sizing: it is ranked at the armies on it now.
    expect(why(p)).toMatch(/T21 \(#21\) \(player 30, 8 armies\): taking it needs 13 \(50 if player 30 deploys its ~22 there first\)/);
    expect(why(p)).not.toMatch(/T21 \(#21\)[^;]*a lead strike/);
    expect(valid(p, i)).toEqual([]);
  });
});

describe('#203 review: a lead step taken by a completion is named', () => {
  it("says it is player 20's member, taken on my army lead", () => {
    // T2 mine: T3 (player 20, 0 armies) completes B901.
    const i: PlanInput = {
      ...input(),
      board: board([
        mine(1, 9),
        mine(2, 12),
        enemy(3, 0, 20),
        mine(4, 2),
        neutral(5, 6),
        neutral(6, 2),
        neutral(7, 2),
        mine(8, 60),
        enemy(20, 20, 20),
        enemy(30, 5, 30),
      ]),
    };
    const p = planTurn(i);
    const hit = attacks(p).find((m) => m.to === 3);
    expect(hit).toBeDefined();
    expect(hit!.reason).toMatch(/^completes bonus B901 \(#901\) \(\+5\) — player 20's member, taken on my army lead \([\d.]+×\): sure even if player 20 deploys its ~5 there first \(0 \+ 5 defenders\)$/);
    expect(p.warnings.join('\n')).not.toMatch(/Attack on enemy T3 \(#3\) assumes/);
    expect(valid(p, i)).toEqual([]);
  });
});
