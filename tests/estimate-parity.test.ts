// warapp_check_plan and the submit's commander check (stressOpponents) size every opponent with the
// estimates warapp_plan_turn (livePlanSetup) works from: the same game context (#568's damping, #775's
// lead gate, #427's seen Reinforcement plays) and my Sanctions-cut income as the fog prior's. Before,
// the stress test's context dropped them, and an FFA check read every deploy ~20% under the plan's.
// Synthetic map, made-up ids; no war.app or network call.
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildGraph } from '../src/analysis/graph.js';
import type { OutlookCalibration } from '../src/analysis/outlook.js';
import { plannerSettings } from '../src/analysis/planner-settings.js';
import type { TurnBoard } from '../src/analysis/opponents.js';
import { boardStateFromLive, type LiveTerritory } from '../src/live.js';
import { normalizeSettings, type Game, type GameMap, type Player } from '../src/normalize.js';
import { writeSeenPlays } from '../src/trend.js';
import type { LiveContext } from '../src/tools/live-context.js';
import { stressOpponents, type StressOpponentsInput } from '../src/tools/stress-opponents.js';
import { readReinforcementPlays } from '../src/tools/estimate-context.js';
import { livePlanSetup } from '../src/tools/turn.js';

// Every band reads 0.4× the truth in this format's past games (n 20): a lift of 0.4 ** damping.
const CALIBRATION: OutlookCalibration = {
  'under-25': { geoMean: 0.4, n: 20 },
  '25-50': { geoMean: 0.4, n: 20 },
  '50-75': { geoMean: 0.4, n: 20 },
  '75-up': { geoMean: 0.4, n: 20 },
};
// warapp_plan_turn reads the calibration from the data dir's lessons; here it is handed in, for every format.
vi.mock('../src/tools/past-games.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tools/past-games.js')>();
  return { ...actual, trackCalibrationFor: vi.fn(async () => CALIBRATION) };
});

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

// Synthetic GameFeed ids: the in-game id wrapped in two check digits each end.
const player = (id: number, over: Partial<Player> = {}): Player => ({ id, name: `P${id}`, isAI: false, humanTurnedIntoAI: false, hasCommittedOrders: false, state: 'Playing', ...over });
const ME = { feed: 3312345644, in: 123456 };
const FOE = { feed: 7176543229, in: 765432 };
const THIRD = { feed: 5511111155, in: 111111 };
const MATE = { feed: 4422222244, in: 222222 };

/**
 * Mine: 1, 2, 4 (bonus 800 worth `myBonus`), and 30 (with a teammate's 31 beside it in a team game). The foe's: 5 and 6,
 * beside my 4; the fog: 20, 21, 22 (bonus 900, +30), with `wide` 23 too, beside both of its territories. A third
 * player's 40 beside my 1.
 */
function world(myBonus: number, wide: boolean) {
  const fog = wide ? [20, 21, 22, 23] : [20];
  const edges: [number, number][] = [[1, 2], [2, 4], [4, 5], [4, 6], [5, 6], [20, 21], [21, 22], [1, 40], [2, 30], [30, 31], ...fog.flatMap((f): [number, number][] => [[5, f], [6, f]])];
  const ids = [1, 2, 4, 5, 6, 20, 21, 22, 30, 31, 40, ...(wide ? [23] : [])];
  const map: GameMap = {
    id: 1,
    name: 'Synthetic',
    territories: ids.map((id) => ({
      id,
      name: `T${id}`,
      connectedTo: [...new Set(edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)))],
    })),
    bonuses: [
      { id: 900, name: 'B900', value: 30, territoryIds: [20, 21, 22], bonusIds: [] },
      ...(myBonus ? [{ id: 800, name: 'B800', value: myBonus, territoryIds: [1, 2, 4], bonusIds: [] }] : []),
    ],
    distributionModes: [],
  };
  // Its stack on T5 grows +15 a turn beside the fog.
  const live = (a5: number, third: boolean, mate: boolean): LiveTerritory[] => [
    { territoryId: 1, fogLevel: 1, fogged: false, owner: ME.in, armies: 40 },
    { territoryId: 2, fogLevel: 1, fogged: false, owner: ME.in, armies: 3 },
    { territoryId: 4, fogLevel: 1, fogged: false, owner: ME.in, armies: 40 },
    { territoryId: 30, fogLevel: 1, fogged: false, owner: ME.in, armies: 2 },
    { territoryId: 31, fogLevel: 1, fogged: false, owner: mate ? MATE.in : 0, armies: 2 },
    { territoryId: 5, fogLevel: 1, fogged: false, owner: FOE.in, armies: a5 },
    { territoryId: 6, fogLevel: 1, fogged: false, owner: FOE.in, armies: 2 },
    { territoryId: 40, fogLevel: 1, fogged: false, owner: third ? THIRD.in : 0, armies: 3 },
    ...ids.filter((t) => t >= 20 && t < 30).map((t): LiveTerritory => ({ territoryId: t, fogLevel: 4, fogged: true, owner: -1, armies: null })),
  ];
  return { map, live };
}

const rawSettings = (JSON.parse(readFileSync(new URL('./fixtures/gamefeed-lobby-map39905.json', import.meta.url), 'utf8')) as { settings: Record<string, unknown> }).settings;
const REIN = { NumPieces: 4, InitialPieces: 0, MinimumPiecesPerTurn: 1, Weight: 1, FixedArmies: 8 };

type Format = 'ffa' | 'team' | '1v1';
function gameOf(format: Format, settings: Record<string, unknown> = {}): Game {
  const me = player(ME.feed, format === 'team' ? { team: 0 } : {});
  const foe = player(FOE.feed, format === 'team' ? { team: 1 } : {});
  const players =
    format === '1v1' ? [me, foe] : format === 'ffa' ? [me, foe, player(THIRD.feed)] : [me, foe, player(MATE.feed, { team: 0 }), player(THIRD.feed, { team: 1 })];
  return { id: 99000001, state: 'Playing', numberOfTurns: 3, players, settings: normalizeSettings({ ...rawSettings, ...settings }) };
}

/** Turns 1–3 cached, turn 4 the one being played; the same history for the plan and the stress test. */
function setup(format: Format, myBonus: number, wide: boolean, settings: Record<string, unknown> = {}) {
  const { map, live } = world(myBonus, wide);
  const game = gameOf(format, settings);
  const me = game.players[0]!;
  const third = format !== '1v1';
  const mate = format === 'team';
  const boards: TurnBoard[] = [10, 25, 40].map((a5, i) => ({ turn: i + 1, board: boardStateFromLive(live(a5, third, mate), me, game.players) }));
  const territories = live(55, third, mate);
  const seen = boardStateFromLive(territories, me, game.players);
  return { map, game, me, territories, seen, boards, turn: 4 };
}

async function dataDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'warapp-parity-'));
  dirs.push(d);
  return d;
}

function stressed(s: ReturnType<typeof setup>, extra: Partial<StressOpponentsInput> = {}) {
  return stressOpponents({
    graph: buildGraph(s.map),
    map: s.map,
    game: s.game,
    me: s.me,
    board: s.seen,
    seen: s.seen,
    boards: s.boards,
    previous: s.boards.at(-1)!.board,
    turn: s.turn,
    settings: plannerSettings(s.game.settings),
    hand: [],
    info: undefined,
    trackCalibration: CALIBRATION,
    ...extra,
  });
}

const foeOf = (estimates: ReturnType<typeof stressOpponents>['estimates']) => estimates.find((e) => e.playerId === FOE.feed)!;

describe('the stress test sizes opponents as warapp_plan_turn does', () => {
  it('in a free-for-all the tracked figure is lifted at the FFA damping (0.75), not the default 0.5', () => {
    const e = foeOf(stressed(setup('ffa', 0, true)).estimates);
    expect(e.trackCalibration).toMatchObject({ raw: 15, damping: 0.75, factor: expect.closeTo(0.4 ** 0.75, 6) });
  });

  it('#775: in a free-for-all the lift is held back on a well-seen opponent I out-earn', () => {
    const e = foeOf(stressed(setup('ffa', 30, false)).estimates);
    expect(e.trackCalibration).toBeUndefined();
    expect(e.trackCalibrationHeld).toMatchObject({ raw: 15 });
  });

  const cases: Array<[string, Format, Record<string, unknown>, boolean]> = [
    ['a free-for-all', 'ffa', {}, false],
    ['a team game', 'team', {}, false],
    ['a 1v1', '1v1', {}, false],
    ['a free-for-all with a Reinforcement play seen', 'ffa', { ReinforcementCard: REIN, CardPlayingsFogged: false, NumberOfCardsToReceiveEachTurn: 1 }, true],
  ];
  for (const [name, format, settings, play] of cases) {
    it(`livePlanSetup and stressOpponents give the same estimates: ${name}`, async () => {
      const s = setup(format, 0, true, settings);
      const dir = await dataDir();
      if (play) await writeSeenPlays(dir, s.game.id, s.me.id, 3, [FOE.feed]);
      const ctx = { dataDir: dir, decisionLog: 'off' } as unknown as LiveContext;
      const plan = await livePlanSetup(ctx, {
        game: s.game,
        map: s.map,
        me: s.me,
        turn: s.turn,
        territories: s.territories,
        info: undefined,
        history: { boards: s.boards, previous: { source: 'cache', board: s.boards.at(-1)!.board } },
        award: false,
        env: {},
      });
      const { reinforcementPlays } = await readReinforcementPlays(dir, s.game, s.me, undefined, s.turn);
      if (play) expect(reinforcementPlays).toBeDefined();
      const so = stressed(s, reinforcementPlays ? { reinforcementPlays } : {});
      expect(so.estimates).toEqual(plan.estimates);
      if (play) expect(foeOf(so.estimates).cardSeen).toBeDefined();
    });
  }
});
