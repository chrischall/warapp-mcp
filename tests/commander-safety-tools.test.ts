// #274: warapp_submit_turn refuses orders that leave my commander takeable by a single-deploy
// reply (sized at the larger of the opponent's estimate and my own income) unless the call passes
// accept_commander_risk: true, which the result then records. Synthetic board, ids only.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { resetPlanPool } from '../src/plan-pool.js';
import { writeSurvival } from '../src/trend.js';
import { failingPool } from './failing-plan-pool.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticCard, type SyntheticTerritory } from './protocol/live-bundle.js';

// Fixture map: 159 Hornwood – 161 Sheepshead Hills – 157 Widow's Watch form bonus 118 (+2);
// 158 Bolton Moors borders all three. Ann holds the bonus: income 7. Bob's estimate is 5.
const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const CID = { feed: '5524681399', inGame: 246813 };
const DAN = { feed: '4413579288', inGame: 135792 };
const ANN_CMDR = '0123456789abcdef0123456789abcdef';
const AIR = '55555555666666667777777788888888';
const ME_PAGE = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };

/** My commander on 159 behind 6; Bob's 16 beside it. 16 + 5 − 1 = 20 attackers kill 12 (it survives); 16 + 7 − 1 = 22 kill 13 (it falls). */
const BOARD = (withUnit = true): SyntheticTerritory[] => [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6, ...(withUnit ? { units: [{ kind: 'commander' as const, id: ANN_CMDR, owner: ANN.inGame }] } : {}) },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 16 },
];

function feedGame(
  settings: Record<string, unknown>,
  extra: Record<string, unknown> = {},
  opts: { ffa?: boolean; cidState?: string } = {},
): Record<string, unknown> {
  const f = lobbyFixture();
  // With `ffa`, a free-for-all: Ann, Bob and Cid playing, and Dan out (eliminated), on a custom scenario
  // (DistributionMode -3), so no fog prior lifts Bob's and Cid's estimates to my income (#235; since #368
  // a player out no longer turns the prior off): I lead, 7 against base 5 each.
  const all = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0
      ? { ...p, id: ANN.feed, name: 'Ann' }
      : i === 1
        ? { ...p, id: BOB.feed, name: 'Bob' }
        : i === 2 && opts.ffa
          ? { ...p, id: CID.feed, name: 'Cid', ...(opts.cidState ? { state: opts.cidState } : {}) }
          : i === 3 && opts.ffa
            ? { ...p, id: DAN.feed, name: 'Dan', state: 'Eliminated' }
            : p,
  );
  const players = opts.ffa ? all.slice(0, 4) : all;
  return { ...f, state: 'Playing', numberOfTurns: '2', players, settings: { ...(f.settings as Record<string, unknown>), SanctionsCard: 'none', ...(opts.ffa ? { DistributionMode: '-3' } : {}), ...settings }, ...extra };
}

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
  resetPlanPool();
});

function server(board: SyntheticTerritory[], opts: { ffa?: boolean; hand?: SyntheticCard[] } = {}) {
  const sent: Uint8Array[] = [];
  const ids = opts.ffa ? [ANN.inGame, BOB.inGame, CID.inGame] : [ANN.inGame, BOB.inGame];
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method === Method.GetLatestGameInfo)
      return { body: (w) => writeLatestGameInfo(w, board, ids, opts.hand ? { [ANN.inGame]: opts.hand } : {}) };
    if (req.method === Method.SendOrders) {
      sent.push(req.body.raw(req.body.remaining));
      return { body: (w) => w.bool(true).bool(false) };
    }
    throw new Error(`unexpected method ${req.method}`);
  };
  return { sent, warapp };
}

const CMD = { Commanders: true };
/**
 * A three-player free-for-all I lead (my 7 against base 5 each): my commander on 159 behind 6, Bob's 12
 * on 158 and Cid's 12 on 135, both beside it. Alone (18 attackers kill 11) neither takes 6 + 7 + my 7;
 * together (11 + 11) they do.
 */
const FFA_BOARD: SyntheticTerritory[] = [
  ...BOARD(),
  { id: 135, fogLevel: 1, owner: CID.inGame, armies: 12 },
].map((t) => (t.id === 158 ? { ...t, armies: 12 } : t));
const AWAY = [{ kind: 'deploy', territory: 161, armies: 7 }];
const HOME = [{ kind: 'deploy', territory: 159, armies: 7 }];

describe('warapp_submit_turn commander check (#274)', () => {
  it('refuses orders that leave the commander takeable at my income, naming the armies that would hold', async () => {
    const s = server(BOARD());
    h = await liveHarness({ feed: [feedGame(CMD)], pages: ME_PAGE, warapp: s.warapp });
    const res = await h.call('warapp_submit_turn', { game_id: GAME, orders: AWAY });
    expect(res.isError).toBe(true);
    const text = textOf(res);
    expect(text).toMatch(/commander on territory 159/);
    // Sized at my income 7, the larger of the two.
    expect(text).toMatch(/single deploy of 7/);
    expect(text).toMatch(/needs (\d+) armies there \(6 after your orders\)/);
    expect(text).toMatch(/accept_commander_risk/);
    expect(s.sent).toEqual([]);
    // The armies named do hold: 7 there (6 + 1) survives the 22.
    expect(Number(/needs (\d+) armies/.exec(text)![1])).toBe(7);
  });

  it('passes orders that keep the commander safe', async () => {
    const s = server(BOARD());
    h = await liveHarness({ feed: [feedGame(CMD)], pages: ME_PAGE, warapp: s.warapp });
    const preview = payload<Record<string, unknown>>(await h.call('warapp_submit_turn', { game_id: GAME, orders: HOME }));
    expect(preview.confirmToken).toEqual(expect.any(String));
    expect(JSON.stringify(preview)).not.toMatch(/accept_commander_risk/);
  });

  it('with accept_commander_risk the preview warns first and the result records the risk taken', async () => {
    const s = server(BOARD());
    h = await liveHarness({ feed: [feedGame(CMD), feedGame(CMD), feedGame(CMD, { numberOfTurns: '3' })], pages: ME_PAGE, warapp: s.warapp });
    const args = { game_id: GAME, orders: AWAY, accept_commander_risk: true };
    const preview = payload<{ confirmToken: string; preview: { warnings: string[] } }>(await h.call('warapp_submit_turn', args));
    expect(preview.preview.warnings[0]).toMatch(/^accept_commander_risk is true: .*commander on territory 159/);
    const p = payload<Record<string, unknown>>(await h.call('warapp_submit_turn', { ...args, confirmToken: preview.confirmToken }));
    expect(p).toMatchObject({ status: 'resolved', commanderRiskAccepted: { territory: 159, armies: 6, needs: 7, replyDeploy: 7 } });
    expect(s.sent.length).toBe(1);
  });

  it('never refuses in a game without commanders, even with a commander unit on the board', async () => {
    // The unit is there (as the AWAY orders leave it takeable in a Commanders game): the setting decides.
    const s = server(BOARD());
    h = await liveHarness({ feed: [feedGame({ Commanders: false })], pages: ME_PAGE, warapp: s.warapp });
    const preview = payload<Record<string, unknown>>(await h.call('warapp_submit_turn', { game_id: GAME, orders: AWAY }));
    expect(preview.confirmToken).toEqual(expect.any(String));
  });

  it('the live shape end to end: income 779 above an estimate the commander survives, so the submit is refused', async () => {
    // My commander on 159 behind 341, the opponent on all six neighbours at 0–1, my income 779 (given,
    // as after an error 11) deployed on 157 away from it. Guard off, as in the lost game. Killing 341 + 7
    // takes 580 attackers: the estimate (5 + what Bob visibly holds) never does, my income does.
    const board: SyntheticTerritory[] = [
      { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 341, units: [{ kind: 'commander' as const, id: ANN_CMDR, owner: ANN.inGame }] },
      { id: 157, fogLevel: 1, owner: ANN.inGame, armies: 2 },
      ...[161, 9001, 23541235, 158, 135, 453745].map((id, i) => ({ id, fogLevel: 1, owner: BOB.inGame, armies: i % 2 })),
    ];
    const s = server(board);
    h = await liveHarness({ feed: [feedGame({ ...CMD, OneArmyStandsGuard: false })], pages: ME_PAGE, warapp: s.warapp });
    const res = await h.call('warapp_submit_turn', { game_id: GAME, income: 779, orders: [{ kind: 'deploy', territory: 157, armies: 779 }] });
    expect(res.isError).toBe(true);
    const text = textOf(res);
    expect(text).toMatch(/commander on territory 159/);
    expect(text).toMatch(/single deploy of 779 by player \d+/);
    expect(text).toMatch(/your income 779/);
    // 779 + a stack of 1 (guard off: all of it moves) = 780 attackers kill 468: 462 armies leave it standing.
    expect(text).toMatch(/needs 462 armies there \(341 after your orders\)/);
    expect(s.sent).toEqual([]);
  });

  it('counts an Airlift onto the commander\'s territory: 6 + 2 airlifted holds', async () => {
    const s = server(BOARD(), { hand: [{ id: AIR, type: 6 }] });
    h = await liveHarness({ feed: [feedGame({ ...CMD, MaxCardsHold: 9 })], pages: ME_PAGE, warapp: s.warapp });
    const preview = payload<Record<string, unknown>>(
      await h.call('warapp_submit_turn', { game_id: GAME, orders: [{ kind: 'card', card: AIR, from: 161, to: 159, armies: 2 }, ...AWAY] }),
    );
    expect(preview.confirmToken).toEqual(expect.any(String));
  });

  it('refuses an Airlift that empties the commander\'s territory after the deploys (review: it passed unseen)', async () => {
    const s = server(BOARD(), { hand: [{ id: AIR, type: 6 }] });
    h = await liveHarness({ feed: [feedGame({ ...CMD, MaxCardsHold: 9 })], pages: ME_PAGE, warapp: s.warapp });
    // HOME alone holds (13 there); the Airlift then takes 12 of them to 161, leaving 1 and the commander.
    const res = await h.call('warapp_submit_turn', { game_id: GAME, orders: [...HOME, { kind: 'card', card: AIR, from: 159, to: 161, armies: 12 }] });
    expect(res.isError).toBe(true);
    const text = textOf(res);
    expect(text).toMatch(/commander on territory 159/);
    expect(text).toMatch(/\(1 after your orders\)/);
    expect(text).toMatch(/Airlift/);
    expect(s.sent).toEqual([]);
  });

  it('refuses airlifting the commander itself next to the enemy', async () => {
    const s = server(BOARD(), { hand: [{ id: AIR, type: 6 }] });
    h = await liveHarness({ feed: [feedGame({ ...CMD, MaxCardsHold: 9 })], pages: ME_PAGE, warapp: s.warapp });
    const res = await h.call('warapp_submit_turn', {
      game_id: GAME,
      orders: [...HOME, { kind: 'card', card: AIR, from: 159, to: 161, armies: 0, commander: true }],
    });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/commander on territory 161/);
    expect(s.sent).toEqual([]);
  });

  it('refuses a Blockade of the territory a move takes the commander to, which the check does not simulate', async () => {
    const BL = '99999999aaaaaaaabbbbbbbbcccccccc';
    const s = server(BOARD(), { hand: [{ id: BL, type: 12 }] });
    h = await liveHarness({ feed: [feedGame({ ...CMD, MaxCardsHold: 9 })], pages: ME_PAGE, warapp: s.warapp });
    // 161 is safe ground once 13 + 3 stand there; the Blockade at the end of the turn turns it neutral.
    const orders = [...HOME, { kind: 'move', from: 159, to: 161, armies: 12, commander: true }, { kind: 'card', card: BL, target: 161 }];
    const res = await h.call('warapp_submit_turn', { game_id: GAME, orders });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/Blockade.*territory 161.*not simulated/s);
    expect(textOf(res)).toMatch(/accept_commander_risk/);
    expect(s.sent).toEqual([]);
  });

  it('under Local Deployment the refusal hint says the deploy there must come from a pool that reaches it', async () => {
    const s = server(BOARD());
    h = await liveHarness({ feed: [feedGame({ ...CMD, LocalDeployments: true })], pages: ME_PAGE, warapp: s.warapp });
    const res = await h.call('warapp_submit_turn', { game_id: GAME, orders: AWAY });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/Local Deployment/);
  });

  it('in a free-for-all I lead, refuses orders two opponents together can kill it after', async () => {
    const s = server(FFA_BOARD, { ffa: true });
    h = await liveHarness({ feed: [feedGame(CMD, {}, { ffa: true })], pages: ME_PAGE, warapp: s.warapp });
    const res = await h.call('warapp_submit_turn', { game_id: GAME, orders: HOME });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/commander on territory 159/);
  });

  it('a surrendered seat beside the commander is static land, never a killer (#270 with #274)', async () => {
    // Cid surrendered (no AI plays the seat): his 60 on 135 beside my commander stand still. Bob's 16 + 7
    // − 1 = 22 attackers kill 13 of the 13 + 7 HOME leaves there: it holds.
    const board: SyntheticTerritory[] = [...BOARD(), { id: 135, fogLevel: 1, owner: CID.inGame, armies: 60 }];
    const feed = () => feedGame(CMD, {}, { ffa: true, cidState: 'SurrenderAccepted' });
    const s = server(board, { ffa: true });
    h = await liveHarness({ feed: [feed(), feed(), feed()], pages: ME_PAGE, warapp: s.warapp });
    const preview = payload<Record<string, unknown>>(await h.call('warapp_submit_turn', { game_id: GAME, orders: HOME }));
    expect(preview.confirmToken, JSON.stringify(preview)).toEqual(expect.any(String));
    expect(JSON.stringify(preview)).not.toMatch(/accept_commander_risk/);
    // warapp_check_plan's block agrees, and so does warapp_plan_turn's.
    const c = payload<{ commander: { replies: number } }>(await h.call('warapp_check_plan', { game_id: GAME, orders: HOME }));
    expect(c.commander.replies).toBe(0);
    const p = payload<PlanPayload>(await h.call('warapp_plan_turn', { structured: false, game_id: GAME }));
    expect(p.commander!.safe).toBe(true);
  });

  it('describes the flag', async () => {
    h = await liveHarness({ feed: [feedGame(CMD)], pages: ME_PAGE, warapp: server(BOARD()).warapp });
    const tool = (await h.harness.client.listTools()).tools.find((t) => t.name === 'warapp_submit_turn')!;
    expect(JSON.stringify(tool.inputSchema)).toMatch(/accept_commander_risk/);
    expect(tool.description).toMatch(/accept_commander_risk/);
  });
});

interface CommanderBlock {
  territory: { id: number; name: string };
  armies: number;
  movesToEnemy: number | null;
  killedBy: { deploy: number; player: { id: number } } | null;
  needs: number | null;
  safe: boolean;
  replyDeploy: number;
  text: string;
}
interface PlanPayload {
  commander?: CommanderBlock;
  orders: Array<Record<string, unknown>>;
  deploys: Array<{ territory: { id: number }; armies: number }>;
  warnings: string[];
}

describe('warapp_plan_turn commander block (#274)', () => {
  const plan = async () => payload<PlanPayload>(await h!.call('warapp_plan_turn', { structured: false, game_id: GAME }));

  it('reports the commander every turn: its territory, the armies after the plan, the moves to the enemy, the deploy that kills it', async () => {
    h = await liveHarness({ feed: [feedGame(CMD)], pages: ME_PAGE, warapp: server(BOARD()).warapp });
    const p = await plan();
    const onIt = p.deploys.filter((d) => d.territory.id === 159).reduce((n, d) => n + d.armies, 0);
    expect(p.commander).toMatchObject({ territory: { id: 159 }, armies: 6 + onIt, movesToEnemy: 1, replyDeploy: 7 });
    // Bob's 16 beside it: some single deploy kills it, and it is more than none.
    expect(p.commander!.killedBy).toMatchObject({ player: { id: Number(BOB.feed) } });
    expect(p.commander!.killedBy!.deploy).toBeGreaterThan(0);
    expect(p.commander!.text).toMatch(/^Your commander on territory 159/);
    // The plan holds it (its territory is must-hold): no warning that submit would refuse.
    expect(p.commander!.safe).toBe(true);
    expect(p.warnings.join('\n')).not.toMatch(/accept_commander_risk/);
  });

  it("#844 nit: sizes the replies at my income after the Sanctions on me, as warapp_submit_turn does", async () => {
    // Sanctions at 60% on me (the lobby fixture's card), until turn 3: income 7 → 3. Bob's 40 beside: takeable either way,
    // so the warning names the income the replies were sized with.
    const sanctions = { SanctionsCard: (lobbyFixture().settings as Record<string, unknown>).SanctionsCard };
    const active = [{ card: 'Sanctions' as const, target: ANN.inGame, by: BOB.inGame, guid: 'cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd', expiresAfterTurn: 3 }];
    const board = BOARD().map((t) => (t.id === 158 ? { ...t, armies: 40 } : t));
    const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
      if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, board, [ANN.inGame, BOB.inGame], {}, undefined, active) };
      throw new Error(`unexpected method ${req.method}`);
    };
    h = await liveHarness({ feed: [feedGame({ ...CMD, ...sanctions }), feedGame({ ...CMD, ...sanctions })], pages: ME_PAGE, warapp });
    const p = await plan();
    expect(p.commander!.safe).toBe(false);
    const planLine = p.warnings.find((w) => /accept_commander_risk/.test(w))!;
    expect(planLine).toMatch(/and your income 3\b/);
    // The submit's refusal sizes them the same way.
    const res = await h.call('warapp_submit_turn', { game_id: GAME, orders: [{ kind: 'deploy', territory: 161, armies: 3 }] });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/and your income 3\b/);
  });

  it('warns first when the plan leaves it takeable at the larger of the estimate and my income', async () => {
    // Bob's 40 beside it: nothing my 7 can add holds 6 + the commander.
    const board = BOARD().map((t) => (t.id === 158 ? { ...t, armies: 40 } : t));
    h = await liveHarness({ feed: [feedGame(CMD)], pages: ME_PAGE, warapp: server(board).warapp });
    const p = await plan();
    expect(p.commander!.safe).toBe(false);
    expect(p.commander!.needs).toBeGreaterThan(p.commander!.armies);
    expect(p.warnings[0]).toMatch(/commander on territory 159.*accept_commander_risk/s);
  });

  it('in a free-for-all I lead, tries two opponents striking it together, as warapp_submit_turn does', async () => {
    const s = server(FFA_BOARD, { ffa: true });
    h = await liveHarness({ feed: [feedGame(CMD, {}, { ffa: true }), feedGame(CMD, {}, { ffa: true })], pages: ME_PAGE, warapp: s.warapp });
    const p = await plan();
    expect(p.commander!.safe).toBe(false);
    expect(p.warnings[0]).toMatch(/commander on territory 159.*accept_commander_risk/s);
    // And the plan's own orders are refused by the submit, as the warning says.
    const res = await h.call('warapp_submit_turn', { game_id: GAME, orders: p.orders });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/accept_commander_risk/);
  });

  it('under an enemy_deploy what-if, the warning says the submit (which sizes replies without it) would not refuse', async () => {
    // The plan holds it at my income (6 + 7 there), but not against a deploy of 30.
    h = await liveHarness({ feed: [feedGame(CMD)], pages: ME_PAGE, warapp: server(BOARD()).warapp });
    const p = payload<PlanPayload>(await h.call('warapp_plan_turn', { structured: false, game_id: GAME, enemy_deploy: 30 }));
    expect(p.commander!.safe).toBe(false);
    expect(p.warnings[0]).toMatch(/commander on territory 159/);
    expect(p.warnings[0]).toMatch(/enemy_deploy/);
    expect(p.warnings[0]).not.toMatch(/refuses these orders/);
    expect(p.warnings[0]).toMatch(/would not refuse/);
  });

  it('with Commanders off in the settings, the warning names no refusal', async () => {
    const board = BOARD().map((t) => (t.id === 158 ? { ...t, armies: 40 } : t));
    h = await liveHarness({ feed: [feedGame({ Commanders: false })], pages: ME_PAGE, warapp: server(board).warapp });
    const p = await plan();
    expect(p.commander!.safe).toBe(false);
    const w = p.warnings.find((x) => /commander on territory 159/.test(x))!;
    expect(w).not.toMatch(/refuses these orders/);
    expect(w).toMatch(/does not check/);
  });

  it('killedBy names the partner when two opponents striking together are the smallest deploy that kills it', async () => {
    const s = server(FFA_BOARD, { ffa: true });
    h = await liveHarness({ feed: [feedGame(CMD, {}, { ffa: true })], pages: ME_PAGE, warapp: s.warapp });
    const p = await plan();
    const k = p.commander!.killedBy as { deploy: number; player: { id: number }; partner?: { id: number } } | null;
    expect(k).not.toBeNull();
    expect(k!.partner).toBeDefined();
    expect(new Set([k!.player.id, k!.partner!.id])).toEqual(new Set([Number(BOB.feed), Number(CID.feed)]));
    expect(p.commander!.text).toMatch(/each opponent/);
  });

  it('walks the commander out of reach: the orders take it along, the block and the submit follow it (#274)', async () => {
    // My commander on 161 beside Bob's 158; 1567, also mine, is two moves from Bob: it walks there.
    const board: SyntheticTerritory[] = [
      { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 6, units: [{ kind: 'commander' as const, id: ANN_CMDR, owner: ANN.inGame }] },
      { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 3 },
      { id: 157, fogLevel: 1, owner: ANN.inGame, armies: 3 },
      { id: 1567, fogLevel: 1, owner: ANN.inGame, armies: 3 },
      { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 16 },
    ];
    const s = server(board);
    h = await liveHarness({ feed: [feedGame(CMD), feedGame(CMD)], pages: ME_PAGE, warapp: s.warapp });
    const p = await plan();
    const walk = p.orders.filter((o) => o.commander === true);
    expect(walk).toEqual([expect.objectContaining({ kind: 'move', from: 161, to: 1567, commander: true })]);
    expect(p.warnings.some((w) => w.startsWith('My commander moves from') && w.includes('(#161)') && w.includes('(#1567)'))).toBe(true);
    // The block reads the commander where the orders leave it, out of every single-deploy reply.
    expect(p.commander, JSON.stringify(p.commander)).toMatchObject({ territory: { id: 1567 }, movesToEnemy: 2, safe: true });
    // warapp_submit_turn takes the plan's orders as they are: no commander refusal.
    const preview = payload<{ confirmToken?: string; preview?: { warnings: string[] } }>(await h.call('warapp_submit_turn', { game_id: GAME, orders: p.orders }));
    expect(preview.confirmToken).toEqual(expect.any(String));
    expect(JSON.stringify(preview)).not.toMatch(/accept_commander_risk/);
    // #275 meets #274: the plan's own orders are compared with the plan walking the commander too, so
    // they leave no border below it, and the plan's headroom table carries the walk as the check's does.
    expect(JSON.stringify(preview)).not.toMatch(/below the hold/);
    const full = payload<{ headroom: unknown[] }>(await h.call('warapp_plan_turn', { game_id: GAME, player: 'Ann', view: 'full' }));
    const checked = payload<{ headroom: unknown[] }>(await h.call('warapp_check_plan', { game_id: GAME, player: 'Ann', orders: p.orders, view: 'full' }));
    expect(full.headroom).toEqual(checked.headroom);
  });

  it('first_mover me: the walk keeps its transit hold, so warapp_submit_turn takes the plan\'s orders (#274 review)', async () => {
    // As above, with first_mover me. The submit is not told who moves first and tries Bob first too:
    // without a deploy, Bob's 15 + 7 attackers kill all 6 + my commander's 7 on 161 before the walk runs.
    const board: SyntheticTerritory[] = [
      { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 6, units: [{ kind: 'commander' as const, id: ANN_CMDR, owner: ANN.inGame }] },
      { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 3 },
      { id: 157, fogLevel: 1, owner: ANN.inGame, armies: 3 },
      { id: 1567, fogLevel: 1, owner: ANN.inGame, armies: 3 },
      { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 16 },
    ];
    const s = server(board);
    h = await liveHarness({ feed: [feedGame(CMD), feedGame(CMD)], pages: ME_PAGE, warapp: s.warapp });
    const p = payload<PlanPayload>(await h.call('warapp_plan_turn', { structured: false, game_id: GAME, first_mover: 'me' }));
    expect(p.orders.filter((o) => o.commander === true)).toEqual([expect.objectContaining({ kind: 'move', from: 161, to: 1567 })]);
    expect(p.deploys.filter((d) => d.territory.id === 161).reduce((n, d) => n + d.armies, 0)).toBeGreaterThan(0);
    expect(p.warnings.join('\n')).not.toMatch(/accept_commander_risk/);
    const preview = payload<{ confirmToken?: string }>(await h.call('warapp_submit_turn', { game_id: GAME, orders: p.orders }));
    expect(preview.confirmToken).toEqual(expect.any(String));
    expect(JSON.stringify(preview)).not.toMatch(/accept_commander_risk/);
  });

  it('no block in a game without commanders', async () => {
    h = await liveHarness({ feed: [feedGame({ Commanders: false })], pages: ME_PAGE, warapp: server(BOARD(false)).warapp });
    const p = await plan();
    expect(p).not.toHaveProperty('commander');
  });
});

interface CheckPayload {
  summary: string;
  commander?: { territory: { id: number }; armies: number; needs: number | null; replies: number; replyDeploy: number; text: string };
}

describe('warapp_check_plan commander block: the submit\'s own check (#274 review)', () => {
  const check = async (args: Record<string, unknown>) => payload<CheckPayload>(await h!.call('warapp_check_plan', { game_id: GAME, ...args }));

  it('sizes every reply at the larger of the estimate and my income, so it says what the submit refuses', async () => {
    // Bob's estimate is 5 (16 + 5 − 1 = 20 kill 12 < 13: it survives); my income 7 (22 kill 13: it falls).
    const s = server(BOARD());
    h = await liveHarness({ feed: [feedGame(CMD), feedGame(CMD)], pages: ME_PAGE, warapp: s.warapp });
    const c = await check({ orders: AWAY });
    expect(c.commander).toMatchObject({ territory: { id: 159 }, armies: 6, needs: 7, replyDeploy: 7 });
    expect(c.commander!.replies).toBeGreaterThan(0);
    expect(c.summary).toMatch(/^Your commander on territory 159 falls to/);
    expect(c.commander!.text).toMatch(/your income/);
    const res = await h.call('warapp_submit_turn', { game_id: GAME, orders: AWAY });
    expect(textOf(res)).toMatch(/needs 7 armies there/);
  });

  it('enemy_deploy raises the replies, never lowers them below the submit\'s', async () => {
    const s = server(BOARD());
    h = await liveHarness({ feed: [feedGame(CMD)], pages: ME_PAGE, warapp: s.warapp });
    // enemy_deploy 1 is below my income: the commander block still sizes at 7.
    const c = await check({ orders: AWAY, enemy_deploy: 1 });
    expect(c.commander).toMatchObject({ needs: 7, replyDeploy: 7 });
    expect(c.commander!.replies).toBeGreaterThan(0);
  });

  it('counts my Airlift off the commander\'s territory, as the submit does', async () => {
    const s = server(BOARD(), { hand: [{ id: AIR, type: 6 }] });
    h = await liveHarness({ feed: [feedGame({ ...CMD, MaxCardsHold: 9 })], pages: ME_PAGE, warapp: s.warapp });
    // HOME alone holds (13 there); the Airlift then takes 12 of them to 161, leaving 1 and the commander.
    const c = await check({ orders: [...HOME, { kind: 'card', card: AIR, from: 159, to: 161, armies: 12 }] });
    expect(c.commander).toMatchObject({ territory: { id: 159 }, armies: 1 });
    expect(c.commander!.replies).toBeGreaterThan(0);
  });

  it('tries both move orders whatever first_mover says, as the submit does', async () => {
    // The commander walks 159 → 161 with 5 (161 then 3 + 7 + 5). Moving first it escapes; if Bob moves
    // first, his 16 + 7 − 1 = 22 attackers kill the 6 + 7 left on 159 before the walk runs.
    const s = server(BOARD());
    h = await liveHarness({ feed: [feedGame(CMD)], pages: ME_PAGE, warapp: s.warapp });
    const walk = [
      { kind: 'deploy', territory: 161, armies: 7 },
      { kind: 'move', from: 159, to: 161, armies: 5, commander: true },
    ];
    const c = await check({ orders: walk, first_mover: 'me' });
    expect(c.commander!.replies).toBeGreaterThan(0);
  });
});

describe('an untrusted opponent in the commander check (#275 review)', () => {
  // A 1v1 (the fixture's other seats dropped: with nine seats and no team read the teams are unknown,
  // and no tripwire runs). Bob's estimate is untrusted until turn 5 at 30 a turn: 16 + 30 − 1 = 45
  // attackers kill 27, above the 13 + the commander HOME leaves; at my income 7 HOME holds.
  const MARK = { player: Number(BOB.feed), since: 3, until: 5, kind: 'fog-stack' as const, territory: 158, observed: 70, allowed: 20, implied: 30 };
  const duel = () => {
    const g = feedGame(CMD);
    return { ...g, players: (g.players as unknown[]).slice(0, 2) };
  };
  async function seeded(): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-commander-untrusted-'));
    await writeSurvival(dir, GAME, Number(ANN.feed), 2, { estimates: new Map([[Number(BOB.feed), 5]]), tripwires: [MARK] });
    return dir;
  }

  it('warapp_check_plan sizes its commander block at the untrusted figure, as its stress test does', async () => {
    h = await liveHarness({ feed: [duel()], pages: ME_PAGE, warapp: server(BOARD()).warapp, dataDir: await seeded() });
    const c = payload<CheckPayload>(await h.call('warapp_check_plan', { game_id: GAME, orders: HOME }));
    expect(c.commander).toMatchObject({ territory: { id: 159 }, replyDeploy: 30 });
    expect(c.commander!.replies).toBeGreaterThan(0);
    expect(c.commander!.text).toMatch(/an untrusted opponent.s at least at the figure its tripwire gave it/);
  });

  it('warapp_submit_turn refuses on it, and warapp_plan_turn\'s block reads the same figure', async () => {
    const s = server(BOARD());
    h = await liveHarness({ feed: [duel()], pages: ME_PAGE, warapp: s.warapp, dataDir: await seeded() });
    const res = await h.call('warapp_submit_turn', { game_id: GAME, orders: HOME });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/single deploy of 30 by player/);
    expect(s.sent).toEqual([]);
    const p = payload<PlanPayload>(await h.call('warapp_plan_turn', { structured: false, game_id: GAME }));
    expect(p.commander!.replyDeploy).toBe(30);
  });

  it('without the mark, HOME holds at my income', async () => {
    h = await liveHarness({ feed: [duel()], pages: ME_PAGE, warapp: server(BOARD()).warapp });
    const c = payload<CheckPayload>(await h.call('warapp_check_plan', { game_id: GAME, orders: HOME }));
    expect(c.commander).toMatchObject({ replies: 0, replyDeploy: 7 });
  });
});

describe('#1066 review: a commander check the plan worker could not run is said, never read as safe', () => {
  const UNCHECKED = /Your commander was not checked: the plan worker failed \(The plan ran out of memory/;

  it('warapp_submit_turn previews with the warning instead of failing the call (nothing sent)', async () => {
    resetPlanPool(failingPool(['commanderCheck']).pool);
    const s = server(BOARD());
    h = await liveHarness({ feed: [feedGame(CMD)], pages: ME_PAGE, warapp: s.warapp });
    const res = await h.call('warapp_submit_turn', { game_id: GAME, orders: AWAY });
    expect(res.isError).toBeFalsy();
    const p = payload<{ confirmToken: string; preview: { warnings: string[] } }>(res);
    expect(p.confirmToken).toEqual(expect.any(String));
    expect(p.preview.warnings.join('\n')).toMatch(UNCHECKED);
    expect(s.sent).toEqual([]);
  });

  it('warapp_plan_turn keeps its plan and warns first; no commander block is claimed', async () => {
    resetPlanPool(failingPool(['commanderCheck']).pool);
    h = await liveHarness({ feed: [feedGame(CMD)], pages: ME_PAGE, warapp: server(BOARD()).warapp });
    const res = await h.call('warapp_plan_turn', { structured: false, game_id: GAME });
    expect(res.isError).toBeFalsy();
    const p = payload<PlanPayload>(res);
    expect(p.commander).toBeUndefined();
    expect(p.orders.length).toBeGreaterThan(0);
    expect(p.warnings.join('\n')).toMatch(UNCHECKED);
  });

  it('warapp_check_plan answers with the warning', async () => {
    resetPlanPool(failingPool(['commanderCheck']).pool);
    h = await liveHarness({ feed: [feedGame(CMD)], pages: ME_PAGE, warapp: server(BOARD()).warapp });
    const res = await h.call('warapp_check_plan', { game_id: GAME, orders: HOME });
    expect(res.isError).toBeFalsy();
    const c = payload<{ commander?: unknown; warnings: string[] }>(res);
    expect(c.commander).toBeUndefined();
    expect(c.warnings.join('\n')).toMatch(UNCHECKED);
  });

  it('with no commander on the board, a failed check says nothing', async () => {
    resetPlanPool(failingPool(['commanderCheck']).pool);
    h = await liveHarness({ feed: [feedGame(CMD)], pages: ME_PAGE, warapp: server(BOARD(false)).warapp });
    const c = payload<{ warnings: string[] }>(await h.call('warapp_check_plan', { game_id: GAME, orders: HOME }));
    expect(c.warnings.join('\n')).not.toMatch(/commander was not checked/);
  });
});

