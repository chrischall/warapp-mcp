// #1079 end to end: an opponent's deploy orders in view reach the tracker. The newest turn's come from the same
// LatestGameInfo the call reads; an earlier turn's from the decision log (`seen`). Synthetic ids; no war.app call.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory, type SyntheticTurn } from './protocol/live-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };

function game(numberOfTurns: number): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).slice(0, 2).map((p, i) => (i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : { ...p, id: BOB.feed, name: 'Bob' }));
  // No Reinforcement card: nothing to allow for (tests/seen-deploys.test.ts has the cards).
  return { ...f, state: 'Playing', numberOfTurns: String(numberOfTurns), players, settings: { ...(f.settings as Record<string, unknown>), ReinforcementCard: 'none' } };
}

// Bob's stack on 158 never moves, so the boards alone read a deploy of 0.
const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
  { id: 135, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];
/** The turn just resolved when turn `planned` is played: Bob's visible deploy of `armies`, if any. */
const resolved = (planned: number, armies: number): SyntheticTurn => ({
  index: planned - 2,
  orders: armies ? [{ player: BOB.inGame, order: { kind: 'deploy', territory: 158, armies } }] : [],
});

interface Opponent {
  player: { name: string };
  observed: Array<{ turn: number; deploy: number; deployOrders?: { armies: number; deployAtLeast: number } }>;
  income: { estimate: number | null };
  notes: string[];
}

/** One `tool` call a turn from turn 3, Bob's visible deploy of the turn before each in `deploys`; the last answer. */
async function play(tool: string, deploys: number[]): Promise<unknown> {
  let dir: string | undefined;
  let last: unknown;
  for (const [i, armies] of deploys.entries()) {
    await h?.harness.close();
    const planned = i + 3;
    h = await liveHarness({
      ...(dir ? { dataDir: dir } : {}),
      feed: [game(planned - 1)],
      warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
        if (req.method !== Method.GetLatestGameInfo) throw new Error(`unexpected method ${req.method}`);
        return { body: (w) => writeLatestGameInfo(w, BOARD, [ANN.inGame], {}, undefined, undefined, resolved(planned, armies)) };
      },
    });
    dir = h.dataDir;
    last = payload(await h.call(tool, { game_id: GAME, player: 'Ann', structured: false, ...(tool === 'warapp_plan_turn' ? { view: 'full' } : {}) }));
  }
  return last;
}
const bobOf = (p: unknown) => (p as { opponents: Opponent[] }).opponents.find((o) => o.player.name === 'Bob')!;

describe('#1079: the tracker reads the deploy orders in view', () => {
  it("warapp_track_opponents: the newest turn's, from the board it just read", async () => {
    const bob = bobOf(await play('warapp_track_opponents', [0, 9]));
    expect(bob.observed).toHaveLength(1);
    expect(bob.observed[0]).toMatchObject({ turn: 3, deploy: 9, deployOrders: { armies: 9, deployAtLeast: 9 } });
    expect(bob.notes.join(' ')).toMatch(/Turn 3: its deploy orders in view add up to 9/);
  });

  it('with none in view the answer is as before', async () => {
    const bob = bobOf(await play('warapp_track_opponents', [0, 0]));
    expect(bob.observed[0]).toMatchObject({ turn: 3, deploy: 0 });
    expect(bob.observed[0]).not.toHaveProperty('deployOrders');
  });

  it("an earlier turn's come from the decision log warapp_plan_turn kept", async () => {
    await play('warapp_plan_turn', [0, 9, 0]);
    const bob = bobOf(payload(await h!.call('warapp_track_opponents', { game_id: GAME, player: 'Ann', structured: false })));
    expect(bob.observed.map((o) => [o.turn, o.deploy])).toEqual([[3, 9], [4, 0]]);
  });

  it('warapp_plan_turn sizes Bob by them in the same call, before the log has them', async () => {
    const sized = async (deploys: number[]) => {
      const p = (await play('warapp_plan_turn', deploys)) as { enemyDeploy: number };
      await h!.harness.close();
      h = undefined;
      return p.enemyDeploy;
    };
    // Three turns planned: two observed, what the planner needs to use a track.
    expect(await sized([0, 0, 0])).toBe(5);
    // His 9 on turn 4 show only in the reply turn 5 is planned from.
    expect(await sized([0, 0, 9])).toBeGreaterThanOrEqual(9);
  });
});
