#!/usr/bin/env node
// The planner benchmark: a LOCAL dev script, never a tool, never run in CI. It times the heavy planner work
// (src/plan-jobs.ts) on a synthetic large board, so a change to the planner, the turn simulator or the checks can be
// measured before and after. It reads the built code (`npm run build` first: tsc emits dist/**) and makes NO request.
//
//   node scripts/bench-planner.mjs [--w 37] [--h 35] [--players 12] [--seed 7] [--fill 0.92] [--turn 20] [--share 0.3]
//                                  [--no-fog] [--commanders] [--guard-on] [--luck 0]
//                                  [--only planTurn,stressPlan,...] [--repeat 1] [--json] [--dist <dir>]
//   node --cpu-prof --cpu-prof-dir=/tmp/prof scripts/bench-planner.mjs --only stressPlan
//
// `--dist <dir>` reads another build (a copy of dist/ made before a change, beside a node_modules link), so before and
// after are timed on one machine in one sitting.
//
// The board is `benchGame`'s (src/analysis/bench-board.ts): `arenaMap`'s grid (37 × 35 = 1,295 territories by
// default) with a superbonus over every few bonuses, 12 seats grown from spread seeds over `fill` of the map (seat 1,
// in the middle, to `share` of it), the rest neutral; stacks larger on the fronts; the board as seat 1 sees it under
// fog; three earlier boards for the opponent tracks; One Army Must Stand Guard off and no commanders, as the slow live
// game had (`--guard-on`, `--commanders`: a commander per seat, which the commander check needs). Deterministic per seed.
//
// What is timed (each a function the plan pool runs as a job):
//   planTurn, stressPlan, headroomTable, belowPlan (the default plan, the holds and the bonus delay), commanderCheck,
//   strategy (the options and an alternative plan per goal, each stress-tested), submitChecks, and warapp_check_plan's
//   jobs for one order set (`check_plan ×1`), for `orders` plus one `alternatives` row (`check_plan ×2`), with
//   `prepare_submit` (the check's jobs and the submit preview's), the confirm that follows it (warapp_confirm replays
//   warapp_submit_turn's plan step: the preview's jobs again, on a board read afresh — here built afresh, equal in
//   content) and a check that follows warapp_plan_turn — each through the in-process plan pool, so the structured
//   clone of every job's input and result is counted as a worker's would be. Every composite starts with nothing kept
//   (src/plan-memo.ts) but the two that follow another call, which start from what that call left.
import { performance } from 'node:perf_hooks';

import { pathToFileURL } from 'node:url';

const root = new URL('..', import.meta.url);
const distArg = process.argv.indexOf('--dist');
const distRoot = distArg >= 0 ? pathToFileURL(`${process.argv[distArg + 1].replace(/\/$/, '')}/`) : new URL('dist/', root);
const dist = (p) => import(new URL(p, distRoot).href);

function parseArgs(argv) {
  const out = { w: 37, h: 35, players: 12, seed: 7, fill: 0.92, turn: 20, share: 0.3, fog: true, commanders: false, guard: false, only: undefined, repeat: 1, json: false, luck: 0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--no-fog') out.fog = false;
    else if (a === '--commanders') out.commanders = true;
    else if (a === '--guard-on') out.guard = true;
    else if (a === '--only') out.only = new Set(argv[++i].split(','));
    else if (a === '--dist') i++;
    else if (['--w', '--h', '--players', '--seed', '--fill', '--turn', '--share', '--repeat', '--luck'].includes(a)) out[a.slice(2)] = Number(argv[++i]);
    else throw new Error(`unknown argument ${a}`);
  }
  return out;
}

const { benchGame } = await dist('analysis/bench-board.js');
const { planTurn } = await dist('analysis/planner.js');
const { stressPlan } = await dist('analysis/stress.js');
const { headroomTable } = await dist('analysis/headroom.js');
const { belowPlanOn } = await dist('analysis/below-plan.js');
const { strategyOptions } = await dist('analysis/options.js');
const { commanderCheckOn } = await dist('tools/commander-check.js');
const { PLAN_JOBS, resetPlanMemo } = await dist('plan-jobs.js');
const { resetDefaultPlans } = await dist('analysis/below-plan.js');
const { inProcessPlanPool } = await dist('plan-pool.js');
/** Forget what the plan jobs kept (a build from before the memo has nothing to forget). */
const cold = () => {
  resetPlanMemo?.();
  resetDefaultPlans?.();
};

const args = parseArgs(process.argv.slice(2));
const game = benchGame(args);
const { graph: g, board, me, settings, input } = game;
const wants = (name) => !args.only || args.only.has(name);
const times = [];
async function timed(name, fn, before = cold) {
  if (!wants(name)) return undefined;
  let best = Infinity;
  let value;
  for (let i = 0; i < Math.max(1, args.repeat); i++) {
    await before();
    const t0 = performance.now();
    value = await fn();
    best = Math.min(best, performance.now() - t0);
  }
  times.push({ name, ms: Math.round(best) });
  if (!args.json) console.log(`${name.padEnd(28)} ${String(Math.round(best)).padStart(8)} ms`);
  return value;
}

const inView = new Set(board.territories.flatMap((t) => (t.owner.kind === 'player' && t.owner.playerId !== me ? [t.owner.playerId] : [])));
if (!args.json) {
  const fogged = board.territories.filter((t) => t.owner.kind === 'unknown').length;
  console.log(
    `board: ${board.territories.length} territories, ${g.bonusById.size} bonuses, ${game.seats.length} seats, mine ${board.territories.filter((t) => t.owner.kind === 'player' && t.owner.playerId === me).length}, fogged ${fogged}, opponents in view ${inView.size}, income ${input.income}`,
  );
}

// The plan every check below reads (made once, untimed, when `planTurn` is not asked for).
const plan = (await timed('planTurn', () => planTurn(input))) ?? planTurn(input);
if (wants('planTurn') && !args.json) console.log(`    ${plan.deploys.length} deploys, ${plan.moves.length} moves`);

const detail = new Map((plan.enemyDeployDetail ?? []).map((e) => [e.playerId, e.estimate]));
const estimates = [...inView].sort((a, b) => a - b).map((playerId) => ({ playerId, estimate: detail.get(playerId) ?? plan.enemyDeploy }));
const opponents = estimates.map((e) => ({ id: e.playerId, deploy: e.estimate, base: settings.baseIncome }));
const moves = plan.moves.map((m) => ({ from: m.from, to: m.to, armies: m.armies, ...(m.commander ? { withCommander: true } : {}) }));
const deploys = plan.deploys.map((d) => ({ territoryId: d.territoryId, armies: d.armies }));
// An alternative order set: the plan's deploys on its first territory, and every other move dropped.
const altDeploys = deploys.length ? [{ territoryId: deploys[0].territoryId, armies: deploys.reduce((n, d) => n + d.armies, 0) }] : [];
const altMoves = moves.filter((_, i) => i % 2 === 0);

/** The jobs' inputs on game `x` (this one, or one built again: other objects, the same content). */
const inputsOn = (x) => ({
  stress: (d, m) => ({ graph: x.graph, board: x.board, me, deploys: d, moves: m, opponents: structuredClone(opponents), settings: x.settings, leader: false, orderPriority: false }),
  headroom: (d, m) => ({ graph: x.graph, board: x.board, me, deploys: d, moves: m, settings: x.settings, orderPriority: false }),
  below: (d, m) => ({ input: x.input, holds: { graph: x.graph, board: x.board, me, settings: x.settings }, given: { deploys: d, moves: m } }),
  commander: (d, m, killedBy = false) => ({
    graph: x.graph,
    me,
    settings: x.settings,
    so: { board: x.board, opponents: structuredClone(opponents), teams: new Map(), leader: false, deployEstimates: new Map(estimates.map((e) => [e.playerId, e.estimate])) },
    income: x.input.income,
    deploys: d,
    moves: m,
    orderPriority: false,
    killedBy,
    airlifts: [],
    cardTargets: [],
  }),
});
const { stress: stressInput, headroom: headroomInput, below: belowInput, commander: commanderInput } = inputsOn(game);
const strategyInput = () => ({ input, plan, graph: g, board, me, settings, estimates });

const stress = await timed('stressPlan', () => stressPlan(stressInput(deploys, moves)));
if (stress && !args.json) console.log(`    ${stress.considered} replies, ${stress.runs} runs`);
await timed('stressPlan (no look-ahead)', () => stressPlan({ ...stressInput(deploys, moves), lookAhead: false }));
const rows = await timed('headroomTable', () => headroomTable(headroomInput(deploys, moves)));
if (rows && !args.json) console.log(`    ${rows.length} rows`);
await timed('belowPlan', () => belowPlanOn(belowInput(altDeploys, altMoves)));
await timed('commanderCheck', () => commanderCheckOn(commanderInput(deploys, moves)));
await timed('commanderCheck (killedBy)', () => commanderCheckOn(commanderInput(deploys, moves, true)));
await timed('strategy', () => strategyOptions(strategyInput()));
await timed('submitChecks', () => PLAN_JOBS.submitChecks(headroomInput(deploys, moves)));

// warapp_check_plan's jobs for one order set, in the tool's order, through a pool that clones as a worker does.
const pool = inProcessPlanPool();
const checkOrders = async (d, m, on = inputsOn(game)) => {
  await pool.run('stressPlan', on.stress(d, m));
  await pool.run('commanderCheck', on.commander(d, m));
  await pool.run('headroomTable', on.headroom(d, m));
  await pool.run('belowPlan', on.below(d, m));
};
// warapp_submit_turn's preview on the same orders: its commander check, its checks and its comparison.
const previewOrders = async (d, m, on = inputsOn(game)) => {
  await pool.run('commanderCheck', on.commander(d, m));
  await pool.run('submitChecks', on.headroom(d, m));
  await pool.run('belowPlan', on.below(d, m));
};
const prepareSubmit = async () => {
  await checkOrders(deploys, moves);
  await previewOrders(deploys, moves);
};
await timed('check_plan ×1', () => checkOrders(deploys, moves));
await timed('check_plan ×2 (1 alternative)', async () => {
  await checkOrders(deploys, moves);
  await checkOrders(altDeploys, altMoves);
});
await timed('check_plan prepare_submit', prepareSubmit);
// The confirm replays the submit's plan step on fresh reads: the game is built again, so no object is shared.
let again;
await timed('confirm after prepare_submit', () => previewOrders(structuredClone(deploys), structuredClone(moves), again), async () => {
  cold();
  again = inputsOn(benchGame(args));
  await prepareSubmit();
});
// warapp_plan_turn (its plan as a job), then a check of that plan's orders.
await timed('check_plan after plan_turn', () => checkOrders(deploys, moves, again), async () => {
  cold();
  again = inputsOn(benchGame(args));
  await pool.run('planTurn', input);
});

if (args.json) console.log(JSON.stringify({ args: { ...args, only: args.only ? [...args.only] : undefined }, times }, null, 2));
