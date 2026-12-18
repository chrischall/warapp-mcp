// #680: a pact between two other players is report only in the turn tools — warapp_plan_turn warns of their joint
// threat and names the pact in the outlook's basis (no order changes), warapp_check_plan's stress test tries their
// joint attack (marked `pact`), and warapp_advise_diplomacy notes it. Synthetic game, made-up ids.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ME = { feed: '3312345644', inGame: 123456 };
const P2 = { feed: '7176543229', inGame: 765432 };
const P3 = { feed: '5523456788', inGame: 234567 };

function game(numberOfTurns: string) {
  const f = lobbyFixture();
  const ids = [ME.feed, P2.feed, P3.feed];
  const players = (f.players as Array<Record<string, string>>).map((p, i) => ({ ...p, ...(ids[i] ? { id: ids[i] } : {}) })).slice(0, 3);
  return { ...f, state: 'Playing', numberOfTurns, players };
}

// My 159 (6) and 161 (3); P2's 158 (7) borders both; P3's 135 (5) borders 159 only. 157 neutral.
const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ME.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ME.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: P2.inGame, armies: 7 },
  { id: 135, fogLevel: 1, owner: P3.inGame, armies: 5 },
];
const live = (req: DecodedRequest): Partial<ReplyFrame> => {
  if (req.method !== Method.GetLatestGameInfo) throw new Error(`unexpected method ${req.method}`);
  return { body: (w) => writeLatestGameInfo(w, BOARD, [ME.inGame]) };
};

interface Plan {
  warnings: string[];
  orders: unknown[];
  outlook: { basis: string };
}
interface Check {
  jointFalls: Array<{ text: string; territory: { id: number }; pact?: true }>;
}
interface Advice {
  neighbours: Array<{ player: { id: number }; reasons: string[]; atPeaceWith?: { id: number }[] }>;
  pactsBetweenOthers?: Array<{ parties: { id: number }[]; source: string; agreement?: string }>;
}

const plan = () => h!.call('warapp_plan_turn', { structured: false, game_id: GAME, player: Number(ME.feed) });

describe('pacts between other players in the turn tools (#680, report only)', () => {
  it('warapp_plan_turn: the same orders, a joint-threat warning and the pact in the outlook basis', async () => {
    h = await liveHarness({ feed: [game('2')], warapp: live });
    const before = payload<Plan>(await plan());
    expect(before.warnings.join('\n')).not.toMatch(/#680/);
    expect(before.outlook.basis).not.toMatch(/Known pacts/);
    await h.call('warapp_record_agreement', { game_id: GAME, player: Number(ME.feed), parties: [Number(P2.feed), Number(P3.feed)], status: 'agreed' });
    const after = payload<Plan>(await plan());
    expect(after.orders).toEqual(before.orders);
    const pair = [P2.feed, P3.feed].map(Number).sort((a, b) => a - b);
    expect(after.warnings.join('\n')).toMatch(
      new RegExp(`Players ${pair[0]} and ${pair[1]} are at peace \\(a reported pact, p1\\).*territory 159 .*may strike together \\(#680\\)`),
    );
    expect(after.outlook.basis).toMatch(new RegExp(`Known pacts between other players: players ${pair[0]} and ${pair[1]} \\(a reported pact, p1\\)`));
  });

  it('warapp_check_plan: tries the two parties striking together, marked as a pact', async () => {
    h = await liveHarness({ feed: [game('2')], warapp: live });
    const orders = [{ kind: 'deploy', territory: 159, armies: 5 }];
    const free = payload<Check>(await h.call('warapp_check_plan', { game_id: GAME, player: Number(ME.feed), orders }));
    expect(free.jointFalls.filter((j) => j.pact)).toEqual([]);
    await h.call('warapp_record_agreement', { game_id: GAME, player: Number(ME.feed), parties: [Number(P2.feed), Number(P3.feed)], status: 'agreed' });
    const bound = payload<Check>(await h.call('warapp_check_plan', { game_id: GAME, player: Number(ME.feed), orders }));
    expect(bound.jointFalls).toEqual([expect.objectContaining({ territory: expect.objectContaining({ id: 159 }), pact: true })]);
    expect(bound.jointFalls[0]!.text).toMatch(/at peace by a pact, #680/);
  });

  it('warapp_advise_diplomacy: lists the pact and notes it on each party', async () => {
    h = await liveHarness({ feed: [game('2')], warapp: live });
    await h.call('warapp_record_agreement', { game_id: GAME, player: Number(ME.feed), parties: [Number(P2.feed), Number(P3.feed)], status: 'agreed' });
    const a = payload<Advice>(await h.call('warapp_advise_diplomacy', { game_id: GAME, player: Number(ME.feed) }));
    expect(a.pactsBetweenOthers).toEqual([expect.objectContaining({ source: 'reported', agreement: 'p1' })]);
    const p2 = a.neighbours.find((n) => n.player.id === Number(P2.feed))!;
    expect(p2.atPeaceWith).toEqual([expect.objectContaining({ id: Number(P3.feed) })]);
    expect(p2.reasons.join('\n')).toMatch(/already at peace with player 5523456788 \(a reported pact, p1\)/);
  });
});

describe('the hopeless streak in warapp_plan_turn (#955, advice only)', () => {
  it('every view carries it every turn, a streak of 0 included (#984)', async () => {
    h = await liveHarness({ feed: [game('9')], warapp: live });
    const full = payload<{ outlook: { hopeless?: Record<string, unknown> } }>(
      await h.call('warapp_plan_turn', { structured: false, game_id: GAME, player: Number(ME.feed), view: 'full' }),
    );
    // Three players earning the base income alike: my side is not below half, so no streak.
    expect(full.outlook.hopeless).toMatchObject({ streak: 0, needed: 2, below: false, hopeless: false, members: { mine: [Number(ME.feed)] } });
    const compact = payload<{ outlook: { hopeless?: unknown } }>(await plan());
    expect(compact.outlook.hopeless).toMatchObject({ streak: 0, below: false, hopeless: false });
    // The lean default and structured: true (compactOutlookOf, shared with the turn queue): ids and figures only.
    for (const args of [{}, { structured: true }]) {
      const lean = payload<{ outlook: { hopeless?: Record<string, unknown> } }>(
        await h.call('warapp_plan_turn', { game_id: GAME, player: Number(ME.feed), ...args }),
      );
      expect(lean.outlook.hopeless).toEqual({ mySide: expect.any(Number), theirSide: expect.any(Number), ratio: expect.any(Number), read: expect.any(String), below: false, streak: 0, needed: 2, met: false });
    }
  });
});

// #1113 (owner rule 2026-12-17): never surrender when it is known an AI will take my place.
describe('warapp_plan_turn where an AI takes a surrendered seat (#1113)', () => {
  // P2 holds the whole of one large bonus, all in view: far above twice my income, turn after turn.
  const leader = () => {
    const bonuses = (lobbyFixture().map as { bonuses: Array<{ value: string; territoryIDs: string[] }> }).bonuses;
    const big = [...bonuses].sort((a, b) => Number(b.value) - Number(a.value)).find((b) => b.territoryIDs.length > 0)!;
    return big.territoryIDs.map(Number).filter((id) => ![159, 161].includes(id));
  };
  const losing = (settings: Record<string, unknown>) => async (args: Record<string, unknown> = {}) => {
    const theirs = leader();
    const board: SyntheticTerritory[] = [
      { id: 159, fogLevel: 1, owner: ME.inGame, armies: 6 },
      { id: 161, fogLevel: 1, owner: ME.inGame, armies: 3 },
      ...theirs.map((id) => ({ id, fogLevel: 1, owner: P2.inGame, armies: 7 })),
    ];
    let dataDir: string | undefined;
    for (const n of ['20', '21', '22']) {
      await h?.harness.close();
      const g = game(n) as Record<string, unknown>;
      h = await liveHarness({
        feed: [{ ...g, settings: { ...(g.settings as Record<string, unknown>), ...settings } }],
        ...(dataDir ? { dataDir } : {}),
        warapp: (req) => {
          if (req.method !== Method.GetLatestGameInfo) throw new Error(`unexpected method ${req.method}`);
          return { body: (w) => writeLatestGameInfo(w, board, [ME.inGame]) };
        },
      });
      dataDir = h.dataDir;
      if (n !== '22') await plan();
    }
    return payload<{ warnings: string[]; outlook: Record<string, any> }>(await h!.call('warapp_plan_turn', { structured: false, game_id: GAME, player: Number(ME.feed), ...args }));
  };

  it('the same lost game: hopeless and warned of where the land turns neutral, never where an AI takes the seat', async () => {
    const off = await losing({ SurrenderedPlayersTurnIntoAIs: false })();
    expect(off.outlook).toMatchObject({ surrenderBecomes: 'neutral', surrenderLine: { crossed: true }, hopeless: { hopeless: true } });
    const on = await losing({ SurrenderedPlayersTurnIntoAIs: 'True' })();
    expect(on.outlook).toMatchObject({
      surrenderBecomes: 'AI',
      surrenderLine: { crossed: false, reason: 'surrender-turns-ai' },
      hopeless: { hopeless: false, reason: 'surrender-turns-ai' },
    });
    // The warnings themselves say it: the basis carries the same words, so it cannot stand in for them.
    expect(on.warnings.join('\n')).toMatch(/Far behind[^\n]*do not surrender/);
    const said = [...on.warnings, on.outlook.basis].join('\n');
    expect(said).not.toMatch(/Surrender line crossed|surrender only when|surrender advice (stands|returns)/);
    // The lean default and structured: true carry it too, as the turn queue does.
    for (const args of [{}, { structured: true }]) {
      const lean = payload<{ outlook: Record<string, any> }>(await h!.call('warapp_plan_turn', { game_id: GAME, player: Number(ME.feed), ...args }));
      expect(lean.outlook).toMatchObject({ surrenderBecomes: 'AI', hopeless: { met: false, reason: 'surrender-turns-ai' } });
    }
  });
});
