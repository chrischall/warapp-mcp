// warapp_check_plan and the commander check read the past games' pace (#419) and calibration (#568) under the
// server's env, as warapp_plan_turn does (opts.env), never process.env in its place: an injected env (a hosted
// child's, a test's) that turns profiles off must turn them off here too. Synthetic ids; no war.app traffic.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoardState } from '../src/board.js';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { normalizeSettings, type Game, type GameMap, type Player } from '../src/normalize.js';
import { fogPaceFor, trackCalibrationFor } from '../src/tools/past-games.js';
import type { LiveContext } from '../src/tools/live-context.js';
import { commanderCheck } from '../src/tools/turn.js';
import { liveHarness, lobbyFixture, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';

vi.mock('../src/tools/past-games.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tools/past-games.js')>();
  return { ...actual, fogPaceFor: vi.fn(actual.fogPaceFor), trackCalibrationFor: vi.fn(actual.trackCalibrationFor) };
});

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
  vi.mocked(fogPaceFor).mockClear();
  vi.mocked(trackCalibrationFor).mockClear();
});

const GAME = 12345678;
// Synthetic GameFeed ids: the in-game id wrapped in two check digits each end.
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const OFF = { WARAPP_PLAYER_PROFILE: 'off' };

/** Every env the two readers were handed: each must be the server's (profiles off), none undefined. */
function envsSeen(): unknown[] {
  return [...vi.mocked(fogPaceFor).mock.calls.map((c) => c[1]), ...vi.mocked(trackCalibrationFor).mock.calls.map((c) => c[1])];
}

describe('the estimates read the server env', () => {
  it('warapp_check_plan passes its env to the pace and calibration reads', async () => {
    const f = lobbyFixture();
    const players = (f.players as Array<Record<string, string>>).map((p, i) =>
      i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
    );
    const territories: SyntheticTerritory[] = [
      { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 20 },
      { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 20 },
      { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 3 },
    ];
    h = await liveHarness({
      env: OFF,
      feed: [{ ...f, state: 'Playing', numberOfTurns: '2', players }],
      warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
        if (req.method !== Method.GetLatestGameInfo) throw new Error(`unexpected method ${req.method}`);
        return { body: (w) => writeLatestGameInfo(w, territories, [ANN.inGame]) };
      },
    });
    const res = await h.call('warapp_check_plan', { game_id: GAME, player: 'Ann', orders: [] });
    expect(res.isError).toBeFalsy();
    const envs = envsSeen();
    expect(envs.length).toBeGreaterThan(0);
    for (const env of envs) expect(env).toMatchObject(OFF);
  });

  it('the commander check passes the env it is given', async () => {
    const me: Player = { id: 3312345644, name: 'Ann', isAI: false, humanTurnedIntoAI: false, hasCommittedOrders: false, state: 'Playing' };
    const foe: Player = { id: 7176543229, name: 'Bob', isAI: false, humanTurnedIntoAI: false, hasCommittedOrders: false, state: 'Playing' };
    const map: GameMap = {
      id: 1,
      name: 'Pair',
      territories: [
        { id: 1, name: 'T1', connectedTo: [2] },
        { id: 2, name: 'T2', connectedTo: [1] },
      ],
      bonuses: [],
      distributionModes: [],
    };
    const seen: BoardState = {
      territories: [
        { territoryId: 1, owner: { kind: 'player', playerId: me.id }, armies: 30, specialUnits: [{ kind: 'commander', id: 'c', playerId: me.id }] },
        { territoryId: 2, owner: { kind: 'player', playerId: foe.id }, armies: 1 },
      ],
      verified: false,
    } as BoardState;
    const game: Game = { id: 99000002, state: 'Playing', numberOfTurns: 3, players: [me, foe], settings: normalizeSettings({ Commanders: true }) };
    const ctx = { decisionLog: 'off' } as unknown as LiveContext;
    const checked = await commanderCheck(ctx, { game, me, map, seen, turn: 4, info: undefined, hand: [], income: 5, deploys: [], moves: [], orderPriority: false, env: OFF });
    expect(checked).toBeDefined();
    const envs = envsSeen();
    expect(envs).toHaveLength(2);
    for (const env of envs) expect(env).toBe(OFF);
  });
});
