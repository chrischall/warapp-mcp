// #791 items 2–4: warapp_plan_turn's `structured: true` answer (the plan as data, no prose) and the free captures and
// bonus holds its full view adds. Synthetic board on the anonymized lobby fixture's map; no war.app traffic.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { readOutlookLog } from '../src/outlook-log.js';
import { compactOutlookOf } from '../src/tools/my-games.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';
import { writeGameDetailsAndChat } from './protocol/chat-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };

function game(): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  return { ...f, state: 'Playing', numberOfTurns: '2', players };
}

// Fixture map: 159 – 161 – 157 form bonus 118 (+2); 158 borders all three; 135 borders 159 and 158.
const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
  { id: 135, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];

async function harness(): Promise<Harness> {
  return liveHarness({
    feed: [game()],
    warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
      if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, BOARD, [ANN.inGame]) };
      if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, null, [{ id: ANN.inGame }, { id: BOB.inGame }]) };
      throw new Error(`unexpected method ${req.method}`);
    },
  });
}

interface Named {
  id: number;
  name: string;
}
interface Structured {
  income: number;
  nextIncome: number;
  opponents: Array<{ player: { id: number }; estimate: number; source: string; visible: number; tracked: number | null }>;
  borders: Array<{ territory: Named; armies: number; opponent: number; vsStacks: number; vsDeploy: number; shortVsDeploy: number; holdable: boolean }>;
  freeCaptures: Array<{ territory: Named; owner: string | number; attackers: number; deploy: number; bonuses: Array<{ id: number; completes: boolean }> }>;
  bonusHolds: Array<{ bonus: Named; status: string; holdable: boolean; cost: number | null }>;
  bonusesAtRisk: unknown[];
  orders: unknown[];
  warnings: number;
  rationale?: unknown;
}

interface Strike {
  territory: Named;
  owner: number;
  defenders: number;
  need: number;
  needIfReinforced: number | null;
  sources: Array<{ from: Named; movable: number; short: number; left: number }>;
  converging?: { from: number[] };
  incomeDenied: number;
  killed: number;
  risked: number;
}

const plan = async (args: Record<string, unknown> = {}) => h!.call('warapp_plan_turn', { structured: false, game_id: GAME, player: 'Ann', ...args });

describe('warapp_plan_turn structured (#791)', () => {
  it('answers with the plan as data only: incomes, borders, free captures, bonus holds and the same orders', async () => {
    h = await harness();
    const compact = payload<{ orders: unknown[]; rationale: string[] }>(await plan());
    const s = payload<Structured>(await plan({ structured: true }));
    expect(s.orders).toEqual(compact.orders);
    expect(s).not.toHaveProperty('rationale');
    expect(typeof s.warnings).toBe('number');
    expect(s.opponents.map((o) => o.player.id)).toEqual([Number(BOB.feed)]);
    // Bob's 7 on 158 border both 159 and 161.
    expect(s.borders.map((b) => b.territory.id).sort()).toEqual([159, 161]);
    for (const b of s.borders) {
      expect(b.opponent).toBe(Number(BOB.feed));
      expect(b.vsDeploy).toBeGreaterThanOrEqual(b.vsStacks);
      // #808: 159 also borders the fogged 135, so whether it holds is unknown (the figures are what is seen).
      expect(b.holdable).toBe(b.territory.id === 159 && b.shortVsDeploy <= s.income ? null : b.shortVsDeploy <= s.income);
    }
    expect(s.borders.find((b) => b.territory.id === 159)).toMatchObject({ unknown: { reason: 'armies hidden', territories: [{ id: 135 }] } });
    expect(s.borders.find((b) => b.territory.id === 161)).not.toHaveProperty('unknown');
    // The neutral 157 completes bonus 118 (+2).
    expect(s.freeCaptures[0]).toMatchObject({ territory: { id: 157 }, owner: 'neutral', bonuses: expect.arrayContaining([expect.objectContaining({ id: 118, completes: true })]) });
    expect(s.bonusHolds.every((b) => b.status === 'completing' || b.status === 'held')).toBe(true);
    // Much smaller than the default answer.
    const sizes = { compact: textOf(await plan()).length, full: textOf(await plan({ view: 'full' })).length, structured: textOf(await plan({ structured: true })).length };
    expect(sizes.structured).toBeLessThan(sizes.compact);
    expect(sizes.structured).toBeLessThan(sizes.full);
  });

  it('carries the compact outlook exactly as warapp_turn_queue builds it from the logged outlook (#852)', async () => {
    h = await harness();
    const s = payload<Structured & { outlook?: Record<string, unknown> }>(await plan({ structured: true }));
    expect(s.outlook).toBeDefined();
    expect(s.outlook).toHaveProperty('state');
    const log = await readOutlookLog(h.dataDir, GAME, Number(ANN.feed));
    expect(s.outlook).toEqual(compactOutlookOf(log));
  });

  it('lists strike options against enemy stacks (#815), structured only, with names and the same orders', async () => {
    h = await harness();
    const s = payload<Structured & { strikes: Strike[] }>(await plan({ structured: true }));
    // Bob's 7 on 158 border Ann's 159 and 161: one strike, both sources, the two together.
    expect(s.strikes).toHaveLength(1);
    const k = s.strikes[0]!;
    expect(k).toMatchObject({ territory: { id: 158 }, owner: Number(BOB.feed), defenders: 7, killed: 7, incomeDenied: 0 });
    expect(k.sources.map((x) => x.from.id)).toEqual([159, 161]);
    expect(k.converging?.from).toEqual([159, 161]);
    expect(k.needIfReinforced).toBeGreaterThanOrEqual(k.need);
    expect(k.risked).toBeGreaterThanOrEqual(k.need);
    // Report only: the orders are the plan's, and the other views carry no strikes.
    expect(s.orders).toEqual(payload<{ orders: unknown[] }>(await plan()).orders);
    expect(payload<Record<string, unknown>>(await plan({ view: 'full' }))).not.toHaveProperty('strikes');
    expect(payload<Record<string, unknown>>(await plan())).not.toHaveProperty('strikes');
  });

  it('leaves out strikes on and the elimination of a player the plan is told to avoid (#829 item 6)', async () => {
    h = await harness();
    const s = payload<Structured & { strikes?: Strike[]; elimination: { notTarget?: string } }>(
      await plan({ structured: true, avoid_players: [Number(BOB.feed)], eliminate: Number(BOB.feed) }),
    );
    expect(s.strikes ?? []).toEqual([]);
    expect(s.elimination).toMatchObject({ player: Number(BOB.feed), notTarget: 'avoided' });
  });

  it('adds freeCaptures and bonusHolds to the full view only, leaving the default view as it was', async () => {
    h = await harness();
    const compact = payload<Record<string, unknown>>(await plan());
    expect(compact).not.toHaveProperty('freeCaptures');
    expect(compact).not.toHaveProperty('bonusHolds');
    const full = payload<Record<string, unknown>>(await plan({ view: 'full' }));
    expect(full).toHaveProperty('freeCaptures');
    expect(full).toHaveProperty('bonusHolds');
  });
});

describe('warapp_plan_turn elimination route (#818)', () => {
  interface Route {
    player: number;
    territories: number;
    eliminatedOn: number | null;
    turns: Array<{ turn: number; takes: number[][]; deploy: number; left: number }>;
    firstStep: Array<{ kind: string }>;
    income: { mine: number; theirs: number };
  }

  it('projects the route to knock out the player asked for, the orders unchanged, and only in structured or full', async () => {
    h = await harness();
    const plain = payload<{ orders: unknown[] }>(await plan({ structured: true }));
    const s = payload<{ orders: unknown[]; elimination: Route; weakest?: unknown }>(await plan({ structured: true, eliminate: Number(BOB.feed) }));
    expect(s.orders).toEqual(plain.orders);
    // Bob's 7 beside my 9 and his deploy: not 2.4× weaker, so no `weakest` and no route unasked.
    expect(plain).not.toHaveProperty('weakest');
    expect(plain).not.toHaveProperty('elimination');
    expect(s.elimination.player).toBe(Number(BOB.feed));
    expect(s.elimination.territories).toBe(1);
    expect(s.elimination.income.mine).toBeGreaterThan(0);
    expect(s.elimination.turns.length).toBeGreaterThan(0);
    for (const t of s.elimination.turns) expect(t.deploy).toBeLessThanOrEqual(s.elimination.income.mine);
    const full = payload<Record<string, unknown>>(await plan({ view: 'full', eliminate: Number(BOB.feed) }));
    expect(full).toHaveProperty('elimination');
    const compact = payload<Record<string, unknown>>(await plan({ eliminate: Number(BOB.feed) }));
    expect(compact).not.toHaveProperty('elimination');
  });

  it('says a player with nothing in view is not in view', async () => {
    h = await harness();
    const s = payload<{ elimination: { player: number; inView: boolean } }>(await plan({ structured: true, eliminate: 424242 }));
    expect(s.elimination).toEqual({ player: 424242, inView: false });
  });
});
