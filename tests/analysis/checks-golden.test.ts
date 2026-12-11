// The checks' golden test: the answers of the heavy checks beside the planner — the stress test, the headroom table,
// the comparison with the default plan, the commander check, the strategy view and the submit checks — hash to what
// they did before the planner's hot paths were optimised (2026-12-11). The planner golden (planner-golden.test.ts)
// pins `planTurn`; this pins what warapp_check_plan and the submit preview make of a plan, on golden-corpus inputs
// and on the benchmark's large synthetic boards (src/analysis/bench-board.ts). A change that speeds any of them up
// must leave every hash as it is; a change that means to alter an answer regenerates them and says so:
//   CHECKS_GOLDEN_UPDATE=1 npx vitest run tests/analysis/checks-golden.test.ts
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { belowPlanOn } from '../../src/analysis/below-plan.js';
import { benchGame, type BenchOptions } from '../../src/analysis/bench-board.js';
import { headroomTable } from '../../src/analysis/headroom.js';
import { strategyOptions } from '../../src/analysis/options.js';
import { planEnemyEstimates, planTurn, type PlanInput } from '../../src/analysis/planner.js';
import { plannerSettings } from '../../src/analysis/planner-settings.js';
import { stressPlan, type StressInput } from '../../src/analysis/stress.js';
import { PLAN_JOBS } from '../../src/plan-jobs.js';
import { commanderCheckOn } from '../../src/tools/commander-check.js';
import { suiteInputs, syntheticInput } from './golden/corpus.js';

const HASHES = new URL('./golden/check-hashes.json', import.meta.url);
const UPDATE = process.env.CHECKS_GOLDEN_UPDATE === '1';

/** Every 25th synthetic board and every 40th suite input: small boards, every format and setting the corpus draws. */
const SYNTHETIC = Array.from({ length: 80 }, (_, i) => i * 25);
const SUITE_STRIDE = 40;
/** The benchmark's boards: mid-sized ones across the settings, and one at the size of the slow live case. */
const BENCH: Record<string, BenchOptions> = {
  'mid guard-off': { w: 20, h: 18, players: 8, seed: 3 },
  'mid guard-on': { w: 20, h: 18, players: 8, seed: 4, guard: true },
  'mid commanders': { w: 20, h: 18, players: 8, seed: 5, commanders: true },
  'mid commanders guard-on': { w: 18, h: 16, players: 6, seed: 9, commanders: true, guard: true },
  'mid luck': { w: 20, h: 18, players: 8, seed: 6, luck: 16, guard: true },
  'mid no fog': { w: 16, h: 14, players: 6, seed: 8, fog: false },
  large: { seed: 2 },
};

const hash = (v: unknown): string => {
  let text: string;
  try {
    text = JSON.stringify(typeof v === 'function' ? (v as () => unknown)() : v, (_k, x: unknown) => (x instanceof Map ? { $m: [...x] } : x instanceof Set ? { $s: [...x] } : x)) ?? 'undefined';
  } catch (e) {
    text = `THROW:${e instanceof Error ? e.message : String(e)}`;
  }
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
};

/** The hash of each check's answer on `input`'s default plan (and on a second set of orders: its deploys, every other move). */
function checkHashes(input: PlanInput): Record<string, string> {
  const { graph, board, me } = input;
  const settings = input.settings ?? plannerSettings(undefined);
  const plan = planTurn(input);
  const estimated = new Map(
    planEnemyEstimates({
      graph,
      board,
      me,
      income: input.income,
      settings,
      ...(input.previousBoard ? { previousBoard: input.previousBoard } : {}),
      ...(input.tracks ? { tracks: input.tracks } : {}),
      ...(input.game ? { game: input.game } : {}),
      ...(input.turn !== undefined ? { turn: input.turn } : {}),
    }).estimates.map((e) => [e.playerId, e.estimate]),
  );
  // Every other player with a territory in view, at its estimate (the plan's enemy deploy when it has none).
  const estimates = [...new Set(board.territories.flatMap((t) => (t.owner.kind === 'player' && t.owner.playerId !== me ? [t.owner.playerId] : [])))]
    .sort((a, b) => a - b)
    .map((playerId) => ({ playerId, estimate: estimated.get(playerId) ?? plan.enemyDeploy }));
  const opponents = estimates.map((e) => ({ id: e.playerId, deploy: e.estimate }));
  const teams = new Map((input.game?.players ?? []).flatMap((p) => (p.team !== undefined && p.team >= 0 ? [[p.id, p.team] as const] : [])));
  const moves = plan.moves.map((m) => ({ from: m.from, to: m.to, armies: m.armies, ...(m.commander ? { withCommander: true } : {}) }));
  const deploys = plan.deploys.map((d) => ({ territoryId: d.territoryId, armies: d.armies }));
  const other = { deploys, moves: moves.filter((_, i) => i % 2 === 0) };
  const stress = (over: Partial<StressInput> = {}): StressInput => ({
    graph,
    board,
    me,
    deploys,
    moves,
    opponents,
    settings,
    ...(teams.size ? { teams } : {}),
    ...(settings.localDeployments ? { localDeployments: true } : {}),
    ...over,
  });
  const headroom = (o: { deploys: typeof deploys; moves: typeof moves }) => ({ graph, board, me, ...o, settings, ...(teams.size ? { teams } : {}) });
  const commander = (o: { deploys: typeof deploys; moves: typeof moves }, killedBy: boolean) =>
    commanderCheckOn({
      graph,
      me,
      settings,
      so: { board, opponents: opponents.map((x) => ({ ...x, base: x.deploy })), teams, leader: false, deployEstimates: new Map(estimates.map((e) => [e.playerId, e.estimate])) },
      income: input.income,
      ...o,
      orderPriority: false,
      killedBy,
    });
  return {
    stress: hash(() => stressPlan(stress())),
    stressLeader: hash(() => stressPlan(stress({ leader: true, orderPriority: true }))),
    stressMeFirst: hash(() => stressPlan(stress({ firstMover: 'me', lookAhead: false, maxReplies: 3 }))),
    stressOther: hash(() => stressPlan(stress({ ...other, firstMover: 'opponent' }))),
    headroom: hash(() => headroomTable(headroom({ deploys, moves }))),
    headroomOther: hash(() => headroomTable({ ...headroom(other), firstMover: 'me' })),
    below: hash(() => belowPlanOn({ input, holds: { graph, board, me, settings, ...(teams.size ? { teams } : {}) }, given: other })),
    belowDeploys: hash(() => belowPlanOn({ input, holds: { graph, board, me, settings }, given: { deploys, moves: [] } })),
    commander: hash(() => commander({ deploys, moves }, true)),
    commanderOther: hash(() => commander(other, false)),
    strategy: hash(() => strategyOptions({ input, plan, graph, board, me, settings, estimates, ...(teams.size ? { teams } : {}) })),
    submit: hash(() => PLAN_JOBS.submitChecks(headroom(other))),
  };
}

type Hashes = Record<string, Record<string, string>>;

describe('the checks answer as they did (golden)', () => {
  const stored: Hashes = UPDATE ? {} : (JSON.parse(readFileSync(HASHES, 'utf8')) as Hashes);
  const made: Hashes = {};
  const check = (name: string, input: PlanInput) => {
    made[name] = checkHashes(input);
    if (!UPDATE) expect({ [name]: made[name] }).toEqual({ [name]: stored[name] });
  };

  it('on golden synthetic boards', () => {
    for (const i of SYNTHETIC) check(`s${i}`, syntheticInput(i));
  }, 120_000);

  it('on the suite inputs', () => {
    const inputs = suiteInputs();
    for (let i = 0; i < inputs.length; i += SUITE_STRIDE) check(`u${i}`, inputs[i]!);
  }, 120_000);

  it.each(Object.keys(BENCH))('on the benchmark board: %s', (name) => {
    check(`bench ${name}`, benchGame(BENCH[name]!).input);
  }, 120_000);

  it.runIf(UPDATE)('writes the hashes (CHECKS_GOLDEN_UPDATE=1)', () => {
    writeFileSync(HASHES, `${JSON.stringify(made, null, 1)}\n`);
  });
});
