// warapp_calibration (#569, for #568): the income estimates this server planned with, scored against the
// truth its finished games kept — read-only, from this server's state alone (no war.app request), so an agent
// can run the calibration on a hosted server whose data directory no local script can reach. The pure part is
// src/analysis/income-calibration.ts; `harness: true` adds the #318 harness (src/tools/calibration-harness.ts).
// Name-free: games are numbered by their place in the report, never by id; no player is named or numbered.
import { toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { incomeCalibration, incomeSamples, type CalibrationGame } from '../analysis/income-calibration.js';
import { attackOdds } from '../analysis/attack-odds.js';
import { addAttack, addTarget, CHANCE_BANDS, type AttackBand, type AttackTally, type ChanceBand } from '../analysis/decision-truth.js';
import { profileFormatOf } from '../analysis/opponent-profile.js';
import { plannerSettings } from '../analysis/planner-settings.js';
import { boardAt, listDecisionLogs, readDecisionLog, type DecisionLog } from '../decision-log.js';
import { holdsSeat } from '../player-states.js';
import { readGameRecord } from '../replay.js';
import { HARNESS_APPROXIMATIONS } from './calibration-harness.js';
import { harnessJob, type HarnessJobView } from './calibration-job.js';
import { respond } from './common.js';
import { mintMeta } from './hints.js';
import { refuse } from './write-kit.js';

/** How long a call waits for a harness run before answering with its progress (a small data dir answers at once). */
export const HARNESS_WAIT_MS = 25_000;

/**
 * The harness job (src/tools/calibration-job.ts) as one call reads it: started or read, then waited on up to
 * `waitMs` for the result. Never waits longer, so no call outlasts a client's timeout.
 */
export async function harnessView(dir: string, rerun: boolean, waitMs = HARNESS_WAIT_MS): Promise<HarnessJobView> {
  let view = await harnessJob(dir, { rerun });
  const until = Date.now() + waitMs;
  while ((view.status === 'started' || view.status === 'running') && Date.now() < until) {
    await new Promise((r) => setTimeout(r, Math.min(500, Math.max(0, until - Date.now()))));
    const peek = await harnessJob(dir, { peek: true });
    if (peek.status === 'none') break;
    view = peek.status === 'failed' ? await harnessJob(dir) : peek;
  }
  return view;
}

/** Scored rows returned at most with `samples: true`. */
export const MAX_SAMPLES = 2000;

export const CALIBRATION_NOTE =
  'Each sample is one income estimate a planned turn worked from, against that opponent\'s true income (base plus ' +
  'full bonuses, cards and the army cap aside) on the board the turn was played on, read from the finished game\'s ' +
  'history. The estimate is its income: the Reinforcement card armies the plan added are taken out (`card`; null in a log ' +
  'too old to say, where they may still be in it). ratio = estimate ÷ truth; meanError = estimate − truth in armies. Reported only: nothing plans on it. ' +
  'Only games whose decision log was given the end-of-game truth count (games played on builds with the decision log, ' +
  'finished, their history read); `method` (the tracker\'s, incl. rise-capped) is logged only since #569. The ' +
  'consequences block is a proxy: a lost territory has many causes.';

/** Every finished decision log in `dir` as the scoring reads it, in game-id order; lotteries counted apart. Never throws. */
const ATTACKS_NOTE =
  "#698: each planned attack by the plan's win chance: `n` ran as attacks, `expected` the chances summed (captures the " +
  'plan expected), `captured` what took; `notRun` moved nothing (its source emptied) or found the target already mine. ' +
  '#1144: `byTarget` counts those that ran on players and on neutrals apart; its `likely` sums the chance that counts what the ' +
  'owner may add first (`likelyChance`), over the attacks that have one.';

/** A scored game with its attacks on players and on neutrals (#1144). */
export type ScoredGame = CalibrationGame & { attacks: Attempt[] };
type Attempt = Parameters<typeof addTarget> extends [unknown, ...infer A] ? A : never;

export async function calibrationGames(dir: string): Promise<{ games: ScoredGame[]; logs: number; lotteries: number; withoutTruth: number }> {
  const listed = (await listDecisionLogs(dir)).filter((l) => l.status !== 'active');
  const games: ScoredGame[] = [];
  let lotteries = 0;
  let withoutTruth = 0;
  for (const l of listed) {
    const log = await readDecisionLog(dir, l.gameId, l.playerId);
    if (!log) continue;
    if (log.join?.lottery !== undefined) {
      lotteries++;
      continue;
    }
    if (!Object.values(log.turns).some((e) => e.accuracy?.estimates.length)) {
      withoutTruth++;
      continue;
    }
    const { offensiveKillRate, ...format } = await formatOf(dir, log);
    games.push({ ...format, turns: log.turns, attacks: attacksOf(log, offensiveKillRate) });
  }
  return { games, logs: listed.length, lotteries, withoutTruth };
}

/** #1144: each scored attack with who held its target on the board planned from, and its likely chance. */
function attacksOf(log: DecisionLog, offensiveKillRate: number | undefined): Attempt[] {
  const out: Attempt[] = [];
  for (const [k, e] of Object.entries(log.turns)) {
    if (!e.accuracy?.attacks?.length || !e.decision) continue;
    const board = boardAt(log, Number(k));
    if (!board) continue;
    const owner = new Map(board.territories.map((t) => [t.territoryId, t.owner.kind]));
    const odds = attackOdds({ board, moves: e.decision.moves, estimates: new Map((e.decision.estimates ?? []).map((x) => [x.player, x.estimate])), offensiveKillRate });
    // A softener (a chance of 0) is meant to fail: only the plan's captures are likely or not.
    for (const a of e.accuracy.attacks) out.push([a, owner.get(a.to), a.winChance ? odds.get(a.to)?.likelyChance : undefined]);
  }
  return out;
}

async function formatOf(dir: string, log: DecisionLog): Promise<{ format: string; seats: number | null; offensiveKillRate?: number }> {
  const game = await readGameRecord(dir, log.gameId);
  const offensiveKillRate = plannerSettings(game?.settings).offensiveKillRate;
  if (game?.players.length) {
    const seated = game.players.filter((p) => holdsSeat(p.state));
    return { format: profileFormatOf(seated), seats: seated.length, offensiveKillRate };
  }
  if (log.join) return { format: log.join.flags.format, seats: log.join.flags.seats };
  const seats = log.seats ? Object.keys(log.seats).length : null;
  return { format: seats === 2 ? '1v1' : 'unknown', seats };
}

export function registerCalibrationTool(server: McpServer, dataDir: () => string | undefined): void {
  server.registerTool(
    'warapp_calibration',
    {
      title: 'Score the income estimates against finished games',
      _meta: mintMeta('lookup', ['how accurate are the income estimates', 'calibrate opponent income', 'estimate accuracy']),
      description:
        'Score the opponent income estimates this server planned with against the truth its finished games kept ' +
        '(the decision log\'s end-of-game truth): each estimate ÷ the true income, and its signed error in armies, ' +
        'overall and by format, seats, phase (turns 1–4, 5–10, 11+), frontier coverage band, estimate source, thin ' +
        'evidence, the tracker\'s income method (rise-capped or not; logged since #569), leader vs trailer, and phase ' +
        'by coverage; the catch-up lag after a true income jump of 1.5× or more (turns until the estimate reaches two ' +
        'thirds of the truth; only jumps on a planned turn, the rest counted as unwatched); a consequences proxy ' +
        '(turns that lost a territory the plan did not concede, with an ' +
        'estimate under half the truth vs without); the largest misses; each pipeline stage\'s figure ÷ the truth ' +
        '(visible, observed, tracker — the tracker\'s own figure —, tracked — the figure read, after the coverage-band ' +
        'lift where it ran —, prior, stated, blend, thin, known; logged since #568); for each estimate under ' +
        'two thirds of the truth, the tracker step that held it (rise cap, tripwire, window, could-earn ceiling, ' +
        'ambiguous armies, readings, a later stage, or no track; logged since #586); and what correcting the ' +
        'tracker\'s own figure by its coverage band would have read at dampings 0 to 1 (leave one game out). `samples: true` adds the scored rows ' +
        `(at most ${MAX_SAMPLES}), name-free, as a fixture set; \`harness: true\` adds the #318 harness over the ` +
        'cached boards (tracker, fog prior and plan estimate by coverage band, and the opening benchmark): it runs in the ' +
        'background, since it can take most of an hour on many games, so the first call starts it and later calls say ' +
        '`running` (games done of total) until it is `done`; the result is kept, so a later call returns it at once ' +
        '(`rerun: true` starts a fresh run). Games are numbered by their place in the report, never by id, and no player ' +
        'is named. Makes no war.app request; writes only the harness result, in this server\'s own data. Read-only.',
      annotations: toolAnnotations({ title: 'Income estimate calibration', readOnly: true, destructive: false, idempotent: true, openWorld: false }),
      inputSchema: z.object({
        samples: z.boolean().optional().describe(`Also return the scored rows, name-free (default false; at most ${MAX_SAMPLES}).`),
        harness: z
          .boolean()
          .optional()
          .describe('Also the #318 harness over the cached boards and the opening benchmark (default false): started in the background on the first call; call again until its status is `done`.'),
        rerun: z.boolean().optional().describe('With `harness`, start a fresh harness run over a kept result (default false).'),
        format: z.enum(['1v1', 'ffa', 'team']).optional().describe('Only games of this format.'),
      }),
    },
    async ({ samples, harness, rerun, format }) => {
      const dir = dataDir();
      if (!dir) refuse('This server has no data directory, so there is nothing to score.', 'Nothing to do here.');
      const src = await calibrationGames(dir!);
      const games = format ? src.games.filter((g) => g.format === format) : src.games;
      const report = incomeCalibration(games);
      const rows = samples ? incomeSamples(games) : [];
      // #698: the planned attacks by the plan's win chance, against what the history ran (logs given the truth since 0.29).
      const bands: Partial<Record<ChanceBand, AttackBand>> = {};
      for (const g of games) for (const e of Object.values(g.turns)) for (const a of e.accuracy?.attacks ?? []) addAttack(bands, a);
      const attacks = CHANCE_BANDS.filter((b) => bands[b]).map((b) => ({ band: b, ...bands[b]! }));
      const byTarget: Partial<Record<'players' | 'neutrals', AttackTally>> = {};
      for (const g of games) for (const a of g.attacks) addTarget(byTarget, ...a);
      const job = harness ? await harnessView(dir!, rerun === true) : undefined;
      return respond(undefined, ['compact'], () => ({
        readAs: CALIBRATION_NOTE,
        sources: {
          finishedLogs: src.logs,
          scoredGames: report.games,
          lotteriesLeftOut: src.lotteries,
          withoutTruth: src.withoutTruth,
          ...(format ? { format, otherFormats: src.games.length - games.length } : {}),
        },
        ...(report.samples
          ? { report }
          : {
              report: null,
              empty:
                'No finished game with the end-of-game truth in its decision log yet: the truth is written when a finished ' +
                "game's history is read (warapp_backfill_history, warapp_my_games' sweep, warapp_get_game on it).",
            }),
        ...(attacks.length ? { attacks: { readAs: ATTACKS_NOTE, byChance: attacks, byTarget } } : {}),
        ...(samples ? { samples: rows.slice(0, MAX_SAMPLES), ...(rows.length > MAX_SAMPLES ? { samplesLeftOut: rows.length - MAX_SAMPLES } : {}) } : {}),
        ...(job ? { harness: harnessOut(job) } : {}),
      }));
    },
  );
}

/** The job as the tool reports it: the result with its approximations, or where the run stands and what to do. */
function harnessOut(job: HarnessJobView) {
  switch (job.status) {
    case 'done':
      return { status: 'done', finishedAt: job.finishedAt, ...job.result, approximations: HARNESS_APPROXIMATIONS, note: 'A kept result: `rerun: true` starts a fresh run.' };
    case 'failed':
      return { status: 'failed', error: job.error, note: 'Call again with `harness: true` to start a fresh run.' };
    case 'started':
    case 'running':
      return {
        ...job,
        ...(job.previous ? { previous: { finishedAt: job.previous.finishedAt, ...job.previous.result, approximations: HARNESS_APPROXIMATIONS } } : {}),
        note: 'The harness runs in the background: call warapp_calibration with `harness: true` again in a few minutes for its progress, then its result.',
      };
    default:
      return job;
  }
}
