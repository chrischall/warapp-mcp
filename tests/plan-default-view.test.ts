// warapp_plan_turn's default answer is the lean structured view the play loop reads (owner, 2026-12-04, from a usage
// audit: plan_turn's result had a median of 29 KB and overflowed in 197 of 746 calls). view "full" and
// `structured: true` (the turn queue's input) are unchanged; `structured: false` keeps the older prose compact view.
// Synthetic boards only (the lobby fixture's map and a made-up grid); no war.app traffic.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';
import { writeGameDetailsAndChat } from './protocol/chat-bundle.js';
import { largeMap } from './analysis/support/large-map.js';
import {
  LEAN_COMMANDER_STAKE,
  LEAN_HOLDS_MAX,
  LEAN_LIST_MAX,
  LEAN_MORE,
  LEAN_RATIONALE_LINE_MAX,
  LEAN_RATIONALE_MAX,
  LEAN_STACKS_MAX,
  LEAN_STRATEGY_MORE,
  LEAN_STRIKES_MAX,
  leanCardPlans,
  leanCards,
  leanContact,
  leanFogWarnings,
  leanIntel,
  leanLists,
  leanMods,
  leanRationale,
  leanRelations,
  leanStakes,
  leanStrategy,
  leanWarnings,
} from '../src/tools/plan-lean.js';

const LOCAL_DEPLOYMENT_HELPER = 336;
const METEOR_STRIKE_2 = 677;

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };

function smallGame(): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  return { ...f, state: 'Playing', numberOfTurns: '2', players };
}

// Fixture map: 159 – 161 – 157 form bonus 118 (+2); 158 borders all three; 135 borders 159 and 158.
const SMALL_BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
  { id: 135, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];

/** In-game id of seat `i` (Ann is seat 0) and its GameFeed id (two check digits each end). */
const inGameOf = (i: number) => (i === 0 ? ANN.inGame : 200000 + i * 1111);
const feedOf = (i: number) => (i === 0 ? ANN.feed : `10${inGameOf(i)}10`);

/**
 * A large synthetic free-for-all: a `cols`×18 grid (24 columns: 432 territories, 36 bonuses of 4×3), `seats` seats
 * each holding a vertical band of four columns with stacks along every border, the rest neutral. `turn` sets the
 * turns completed and (when given) grows every seat's stacks by `turn × (seat mod 3)`; `fogFar` hides every seat but
 * mine, my neighbour's and the last one's. Ids and names are made up.
 */
/**
 * A late-game seat layout for {@link largeGame}'s `myCols` (owner decision 2026-12-06, "Fold both"): I hold the first
 * `myCols` columns whole (every row, so many bonuses held and long borders), the other seats bands of three columns in
 * the top 12 rows, stacks grown by `turn × (seat mod 3)`; `fogFar` hides every seat but my neighbour's and the last.
 */
function lateGameTerritory(id: number, c: number, r: number, myCols: number, cols: number, seats: number, turn: number, fogFar: boolean): SyntheticTerritory {
  const seat = c < myCols ? 0 : 1 + Math.floor((c - myCols) / Math.max(1, Math.floor((cols - myCols) / (seats - 1))));
  if (seat >= seats) return { id, fogLevel: 1, owner: 0, armies: 2 };
  if (fogFar && seat > 1 && seat !== seats - 1) return { id, fogLevel: 4, owner: -1, armies: 0, fogged: true };
  if (r >= 12 && seat !== 0) return { id, fogLevel: 1, owner: 0, armies: 2 };
  const edge = seat === 0 ? c === myCols - 1 || r === 17 : (c - myCols) % 3 === 0 || r === 11;
  return { id, fogLevel: 1, owner: inGameOf(seat), armies: (edge ? 4 + ((id * 7) % 9) : 1) + turn * (seat % 3) };
}

function largeGame(
  o: { seats?: number; cols?: number; turn?: number; fogFar?: boolean; myCols?: number } = {},
): { feed: Record<string, unknown>; board: SyntheticTerritory[] } {
  const cols = o.cols ?? 24;
  const rows = 18;
  const { graph } = largeMap(cols, rows, 4, 3);
  const f = lobbyFixture();
  const base = (f.players as Array<Record<string, string>>)[0]!;
  const seats = o.seats ?? 6;
  const turn = o.turn ?? 6;
  const players = Array.from({ length: seats }, (_, i) => ({ ...base, id: feedOf(i), name: i === 0 ? "Ann" : `P${i}`, state: 'Playing' }));
  const territories = graph.map.territories.map((t) => ({ id: String(t.id), name: t.name, connectedTo: t.connectedTo }));
  const bonuses = graph.map.bonuses.map((b) => ({ id: String(b.id), name: b.name, value: String(b.value), territoryIDs: b.territoryIds }));
  const feed = {
    ...f,
    state: 'Playing',
    numberOfTurns: String(turn),
    players,
    settings: { ...(f.settings as Record<string, unknown>), OverriddenBonuses: [] },
    map: { id: o.cols ? `2459${cols}` : '24592', name: 'Synthetic Grid', territories, bonuses, distributionModes: [] },
  };
  const board: SyntheticTerritory[] = graph.map.territories.map((t) => {
    const c = (t.id - 1) % cols;
    const r = Math.floor((t.id - 1) / cols);
    if (o.myCols !== undefined) return lateGameTerritory(t.id, c, r, o.myCols, cols, seats, turn, o.fogFar === true);
    const seat = Math.floor(c / 4);
    if (o.fogFar && seat > 1 && seat !== seats - 1) return { id: t.id, fogLevel: 4, owner: -1, armies: 0, fogged: true };
    // Rows 0–11 held by the band's seat; the bottom rows neutral.
    if (r >= 12) return { id: t.id, fogLevel: 1, owner: 0, armies: 2 };
    const edge = c % 4 === 0 || c % 4 === 3 || r === 11;
    return { id: t.id, fogLevel: 1, owner: inGameOf(seat), armies: (edge ? 4 + ((t.id * 7) % 9) : 1) + (o.turn !== undefined ? turn * (seat % 3) : 0) };
  });
  return { feed, board };
}

function harnessFor(feed: Record<string, unknown>, board: SyntheticTerritory[], seatIds: number[]): Promise<Harness> {
  return liveHarness({
    feed: [feed],
    pages: { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` },
    warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
      if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, board, [ANN.inGame]) };
      if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, null, seatIds.map((id) => ({ id }))) };
      throw new Error(`unexpected method ${req.method}`);
    },
  });
}

type Rec = Record<string, unknown>;
const call = (args: Rec = {}) => h!.call('warapp_plan_turn', { game_id: GAME, player: 'Ann', ...args });
const sizeOf = async (args: Rec) => textOf(await call(args)).length;
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };

/**
 * The default answer's size bounds, set from the measurements (2026-12-04: small 9,066, large 11,517 characters; after
 * the out-of-sight lines were folded one per player, small 6,815, large 11,569; small 7,928 once the free-for-all lead
 * lever runs from any army lead, #813, whose plan and reasons are longer).
 */
const SMALL_BOUND = 8_000;
const LARGE_BOUND = 13_000;
/**
 * The 12-seat, 864-territory game over four turns (2026-12-05: at most 15,823 characters before the folds, 14,674 after;
 * 14,936 once the borders my orders move from are kept outside the cap; 15,082 once the outlook carries the hopeless
 * check every turn, #984; 15,660 with `incomeLeader`, #1089).
 */
const TWELVE_SEAT_BOUND = 15_800;
/**
 * The late 11-seat game with `strategy: true` and check_plan's `prepare_submit` (2026-12-06: before the folds at most
 * 26,748 and 19,788 characters, after 22,279 and 12,318; the target is about 25K, the client's cap).
 */
const FOLD_BOUND = 24_000;

describe('warapp_plan_turn answers with the lean structured view by default', () => {
  it('#1144: says how likely the attacks on players are once their owner may add armies', async () => {
    const rich = SMALL_BOARD.map((t) => (t.id === 159 ? { ...t, armies: 40 } : t));
    h = await harnessFor(smallGame(), rich, [ANN.inGame, BOB.inGame]);
    const full = payload<{ moves: { to: { id: number }; kind: string; winChance?: number; likelyChance?: number }[] }>(await call({ view: 'full' }));
    const hit = full.moves.find((m) => m.kind === 'attack' && m.to.id === 158)!;
    expect(hit.likelyChance).toBeGreaterThan(0.5);
    expect(hit.likelyChance).toBeLessThanOrEqual(hit.winChance!);
    // Neutrals add nothing, so their chance stands.
    for (const m of full.moves.filter((x) => x.to.id === 157)) expect(m).not.toHaveProperty('likelyChance');
    const lean = payload<{ attackOdds: Rec }>(await call());
    expect(lean.attackOdds).toMatchObject({ targets: 1, least: [{ to: { id: 158 }, likelyChance: hit.likelyChance }] });
  });

  it('carries every field the play loop reads, the same orders as every other view, and a pointer to the rest', async () => {
    h = await harnessFor(smallGame(), SMALL_BOARD, [ANN.inGame, BOB.inGame]);
    await h.call('warapp_set_game_note', { game_id: GAME, note: 'hold the north' });
    const d = payload<Rec>(await call());
    for (const k of [
      'game', 'player', 'gameNote', 'committed', 'goal', 'format', 'income', 'nextIncome', 'opponents', 'weakBorders', 'freeCaptures',
      'bonusHolds', 'strikes', 'bonusesAtRisk', 'conceded', 'outlook', 'firstMover', 'warnings', 'rationale', 'orders', 'more', 'note',
    ])
      expect(d, k).toHaveProperty(k);
    expect(d.gameNote).toMatchObject({ text: 'hold the north' });
    expect((d.warnings as unknown[]).length).toBeGreaterThan(0);
    expect((d.warnings as unknown[]).every((w) => typeof w === 'string')).toBe(true);
    expect((d.rationale as unknown[]).every((w) => typeof w === 'string')).toBe(true);
    expect(d.more).toBe(LEAN_MORE);
    const opp = (d.opponents as Rec[])[0]!;
    expect(opp).toMatchObject({ player: Number(BOB.feed), estimate: expect.any(Number), source: expect.any(String) });
    expect(Object.keys(opp).every((k) => ['player', 'estimate', 'source', 'range', 'coverage', 'cardBonus'].includes(k))).toBe(true);
    const strike = (d.strikes as Rec[])[0]!;
    expect(Object.keys(strike)).toEqual(expect.arrayContaining(['territory', 'need', 'needIfReinforced', 'sure']));
    expect(d.outlook).toHaveProperty('state');
    // The prose of the other views is not here.
    for (const k of ['deploys', 'moves', 'headroom', 'profile', 'expected', 'frontier', 'settings', 'offence', 'borders']) expect(d, k).not.toHaveProperty(k);
    const full = payload<Rec>(await call({ view: 'full' }));
    const old = payload<Rec>(await call({ structured: false }));
    const data = payload<Rec>(await call({ structured: true }));
    expect(d.orders).toEqual(full.orders);
    expect(d.orders).toEqual(old.orders);
    expect(d.orders).toEqual(data.orders);
    // Every warning the other views carry, whole and in order, the out-of-sight lines folded one per player.
    const fogless = (w: unknown) => (w as string[]).filter((l) => !/ out of sight /.test(l));
    expect(fogless(d.warnings)).toEqual(fogless(old.warnings));
    expect((d.warnings as string[]).length).toBeGreaterThan(fogless(d.warnings).length);
    expect(d.income).toBe(old.income);
    // strategy: true keeps its options and alternatives; the static menu text is one pointer (view "full" has it).
    const st = payload<{ strategy: Rec }>(await call({ strategy: true })).strategy;
    expect(st).toMatchObject({ options: expect.any(Object), alternatives: expect.any(Array), more: LEAN_STRATEGY_MORE });
    for (const k of ['available', 'steps', 'note']) expect(st, k).not.toHaveProperty(k);
    expect(payload<{ strategy: Rec }>(await call({ strategy: true, view: 'full' })).strategy).toHaveProperty('steps');
  });

  it('structured: true carries `strategy` (folded) and `facts` when asked for (#985)', async () => {
    h = await harnessFor(smallGame(), SMALL_BOARD, [ANN.inGame, BOB.inGame]);
    const plain = payload<Rec>(await call({ structured: true }));
    expect(plain).not.toHaveProperty('strategy');
    expect(plain).not.toHaveProperty('facts');
    const asked = payload<Rec>(await call({ structured: true, strategy: true, facts: ['me'] }));
    expect(asked.strategy).toMatchObject({ options: expect.any(Object), more: LEAN_STRATEGY_MORE });
    expect(asked.facts).toMatchObject({ me: expect.any(Object) });
    expect(asked.orders).toEqual(plain.orders);
  });

  it('view "full", structured: false and structured: true keep their own answers', async () => {
    h = await harnessFor(smallGame(), SMALL_BOARD, [ANN.inGame, BOB.inGame]);
    const full = payload<Rec>(await call({ view: 'full' }));
    for (const k of ['deploys', 'moves', 'expected', 'headroom', 'profile', 'offence', 'settings', 'freeCaptures', 'bonusHolds', 'frontier', 'notes'])
      expect(full, k).toHaveProperty(k);
    expect((full.moves as Rec[]).every((m) => typeof m.reason === 'string')).toBe(true);
    const old = payload<Rec>(await call({ structured: false }));
    for (const k of ['deploys', 'moves', 'expected', 'headroom', 'profile', 'frontier', 'cards']) expect(old, k).toHaveProperty(k);
    expect(old).not.toHaveProperty('settings');
    // structured: false with view "full" is the full view.
    expect(payload<Rec>(await call({ structured: false, view: 'full' }))).toEqual(full);
    const data = payload<Rec>(await call({ structured: true }));
    expect(typeof data.warnings).toBe('number');
    expect(data).toHaveProperty('borders');
    expect(data).not.toHaveProperty('rationale');
    // An explicit view "compact" is the default.
    expect(payload<Rec>(await call({ view: 'compact' }))).toEqual(payload<Rec>(await call()));
  });

  it('a large game: the lists are capped and counted, and the answer stays under its bound', async () => {
    const { feed, board } = largeGame();
    h = await harnessFor(feed, board, Array.from({ length: 6 }, (_, i) => inGameOf(i)));
    const d = payload<Rec>(await call());
    expect((d.weakBorders as Rec[]).length).toBeLessThanOrEqual(LEAN_LIST_MAX);
    expect(d.weakBordersMore).toBeGreaterThan(0);
    expect((d.weakBorders as Rec[])[0]).toMatchObject({ territory: expect.stringMatching(/ \(\d+\)$/), short: expect.any(Number), holdable: false });
    expect((d.strikes as Rec[]).length).toBeLessThanOrEqual(LEAN_STRIKES_MAX);
    expect(d.strikesMore).toBeGreaterThan(0);
    expect((d.bonusHolds as Rec[]).length).toBeLessThanOrEqual(LEAN_HOLDS_MAX);
    expect((d.bonusHolds as Rec[]).length).toBeGreaterThan(0);
    expect((d.bonusHolds as Rec[]).every((b) => b.status === 'completing' || b.holdable === false)).toBe(true);
    expect(d).toHaveProperty('nextIncomeLow');
    expect(d.rationale).toContainEqual(expect.stringMatching(/^\d+ transfers move idle interior armies toward the front/));
    const size = await sizeOf({});
    expect(size).toBeLessThanOrEqual(LARGE_BOUND);
    expect(size * 1.5).toBeLessThan(await sizeOf({ structured: false }));
  }, 60_000);

  it('#1089: every view of a free-for-all carries `incomeLeader`; the orders, the log and the outlook agree with it', async () => {
    const seats = 6;
    const { feed, board } = largeGame({ seats, fogFar: true });
    h = await harnessFor(feed, board, Array.from({ length: seats }, (_, i) => inGameOf(i)));
    const lean = payload<Rec>(await call());
    const leader = lean.incomeLeader as Rec;
    // Three of the five opponents are out of sight and have no estimate: who leads cannot be told.
    expect(leader).toMatchObject({ tier: 'unknown', player: expect.any(Number), income: expect.any(Number), floor: expect.any(Number) });
    expect((leader.outOfView as Rec).count).toBe(((leader.outOfView as Rec).ids as number[]).length);
    expect(leader.why).toContain('out-of-view');
    expect(leader.text).toMatch(/^Income leader: cannot tell\. .*Do not quote this income to other players\.$/);
    // Near the top: before the lists.
    const keys = Object.keys(lean);
    expect(keys.indexOf('incomeLeader')).toBeLessThan(keys.indexOf('warnings'));
    for (const args of [{ structured: true }, { view: 'full' }, { view: 'compact' }, { structured: false }]) {
      const d = payload<Rec>(await call(args));
      expect(d.incomeLeader, JSON.stringify(args)).toEqual(leader);
      expect(d.orders).toEqual(lean.orders);
    }
    const full = payload<{ profile: { ranking: Rec; notes: string[] }; outlook?: Rec }>(await call({ view: 'full' }));
    expect(full.profile.ranking.incomeLeader).toBe('unknown');
    expect(full.profile.notes.find((n) => n.startsWith('FFA ranking:'))).toContain('Which opponent leads on income cannot be told:');
    // The decision log keeps the read, ids and figures only; the planner's own profile note is not changed.
    const { readDecisionLog } = await import('../src/decision-log.js');
    const entry = Object.values((await readDecisionLog(h.dataDir, GAME))!.turns).find((t) => t.decision)!;
    expect(entry.decision!.leaderRead).toMatchObject({ tier: 'unknown', player: leader.player, income: leader.income, floor: leader.floor, outOfView: (leader.outOfView as Rec).count });
    const { readOutlookLog } = await import('../src/outlook-log.js');
    expect((await readOutlookLog(h.dataDir, GAME, Number(ANN.feed)))!.latest!.leader).toEqual({ tier: 'unknown', player: leader.player });
  }, 120_000);

  it('#1089: no `incomeLeader` outside a free-for-all', async () => {
    const { feed, board } = largeGame({ seats: 2 });
    h = await harnessFor(feed, board, [inGameOf(0), inGameOf(1)]);
    for (const args of [{}, { structured: true }, { view: 'full' }]) expect(payload<Rec>(await call(args))).not.toHaveProperty('incomeLeader');
  }, 120_000);

  it('a 12-seat game over four turns: repeated lines fold, safety lines stay, and every answer stays under its bound', async () => {
    // One data dir across turns, so the tracker and the board cache see the boards change (as turn-tools does).
    const seats = 12;
    const ids = Array.from({ length: seats }, (_, i) => inGameOf(i));
    let dataDir: string | undefined;
    for (const [turn, fogFar] of [[3, false], [4, true], [5, true], [6, true]] as const) {
      const { feed, board } = largeGame({ seats, cols: 48, turn, fogFar });
      h = await liveHarness({
        ...(dataDir ? { dataDir } : {}),
        feed: [feed],
        pages: SIGNED_IN,
        warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
          if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, board, [ANN.inGame]) };
          if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, null, ids.map((id) => ({ id }))) };
          throw new Error(`unexpected method ${req.method}`);
        },
      });
      dataDir = h.dataDir;
      const res = await call();
      const d = payload<{ warnings: string[]; rationale: string[]; warningsOmitted?: { count: number; byKind: Rec }; orders: Rec[] }>(res);
      expect(textOf(res).length, `turn ${turn}`).toBeLessThanOrEqual(TWELVE_SEAT_BOUND);
      const count = (re: RegExp) => d.warnings.filter((l) => re.test(l)).length;
      // The territories my orders move from are kept outside the cap; the rest are capped.
      const used = new Set(d.orders.flatMap((o) => (o.kind === 'move' ? [o.from] : [])));
      const takeable = d.warnings.map((l) => / \(#(\d+)\) \(\d+ armies[^)]*\) could be taken next turn: /.exec(l)).filter((m) => m !== null);
      expect(takeable.filter((m) => !used.has(Number(m[1]))).length, `turn ${turn}`).toBeLessThanOrEqual(LEAN_LIST_MAX);
      expect(count(/^Enemy deploy estimate for player /), `turn ${turn}`).toBeLessThanOrEqual(1);
      expect(count(/ has been out of sight /), `turn ${turn}`).toBeLessThanOrEqual(3);
      expect(d.rationale.length).toBeLessThanOrEqual(LEAN_RATIONALE_MAX);
      if (turn >= 4) {
        expect(d.warningsOmitted!.count).toBeGreaterThan(0);
        expect(d.warnings).toContainEqual(expect.stringMatching(/^…and \d+ more (borders could be taken|players out of sight)/));
      }
      // The other views keep every line.
      if (turn === 5) {
        const old = payload<{ warnings: string[] }>(await call({ structured: false }));
        expect(old.warnings.length).toBeGreaterThan(d.warnings.length);
      }
      await h.harness.close();
      h = undefined;
    }
  }, 120_000);

  it('a late 11-seat game: strategy: true and check_plan prepare_submit fit the client by default; view "full" keeps all', async () => {
    // Owner decision 2026-12-06 ("Fold both"): live, 86K and 52K characters. 792 territories, turns 23–25, fog from 24.
    const seats = 11;
    const ids = Array.from({ length: seats }, (_, i) => inGameOf(i));
    let dataDir: string | undefined;
    for (const [turn, fogFar] of [[23, false], [24, true], [25, true]] as const) {
      const { feed, board } = largeGame({ seats, cols: 44, turn, fogFar, myCols: 12 });
      h = await liveHarness({
        ...(dataDir ? { dataDir } : {}),
        feed: [feed],
        pages: SIGNED_IN,
        warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
          if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, board, [ANN.inGame]) };
          if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, null, ids.map((id) => ({ id }))) };
          throw new Error(`unexpected method ${req.method}`);
        },
      });
      dataDir = h.dataDir;
      const res = await call({ strategy: true });
      expect(textOf(res).length, `plan turn ${turn}`).toBeLessThanOrEqual(FOLD_BOUND);
      const d = payload<{ orders: Rec[]; strategy: { options: Rec; alternatives: Rec[] } }>(res);
      expect(d.strategy.alternatives[0]).toMatchObject({ name: 'default', orders: "the plan's `orders`" });
      const fullPlan = await call({ strategy: true, view: 'full' });
      const fs = payload<{ orders: Rec[]; strategy: { alternatives: Rec[]; steps: unknown } }>(fullPlan).strategy;
      expect(fs).toHaveProperty('steps');
      expect(fs.alternatives[0]).toHaveProperty('moves');
      expect(textOf(fullPlan).length).toBeGreaterThan(textOf(res).length);
      const chk = await h.call('warapp_check_plan', { game_id: GAME, orders: d.orders, prepare_submit: true });
      expect(textOf(chk).length, `check turn ${turn}`).toBeLessThanOrEqual(FOLD_BOUND);
      const c = payload<{ folded: string; submit: { confirmToken: string; preview: { willSend: { orders: unknown[] } } } }>(chk);
      expect(c.folded).toMatch(/view "full"/);
      expect(c.submit.confirmToken).toEqual(expect.any(String));
      const fullChk = payload<{ otherReplies: unknown[]; submit: { preview: { willSend: { orders: unknown[] } } } }>(
        await h.call('warapp_check_plan', { game_id: GAME, orders: d.orders, prepare_submit: true, view: 'full' }),
      );
      // Every order is in the folded preview, as in the whole one.
      expect(c.submit.preview.willSend.orders).toEqual(fullChk.submit.preview.willSend.orders);
      expect(fullChk).toHaveProperty('otherReplies');
      await h.harness.close();
      h = undefined;
    }
  }, 180_000);

  it('the small game stays under its bound', async () => {
    h = await harnessFor(smallGame(), SMALL_BOARD, [ANN.inGame, BOB.inGame]);
    const size = await sizeOf({});
    expect(size).toBeLessThanOrEqual(SMALL_BOUND);
    expect(size * 1.3).toBeLessThan(await sizeOf({ structured: false }));
  });

  it('unread chat is counted, never its advice', async () => {
    const chat = [
      { playerID: ANN.inGame, message: 'gl hf', date: '2026-11-01T10:00:00Z' },
      { playerID: BOB.inGame, message: 'want a truce? no attacks till turn 10', date: '2026-11-01T10:01:00Z' },
    ];
    h = await liveHarness({
      feed: [{ ...smallGame(), chat }],
      pages: SIGNED_IN,
      warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
        if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, SMALL_BOARD, [ANN.inGame]) };
        if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, null, [{ id: ANN.inGame }, { id: BOB.inGame }]) };
        throw new Error(`unexpected method ${req.method}`);
      },
    });
    const d = payload<{ chat: Rec }>(await h.call('warapp_plan_turn', { game_id: GAME }));
    expect(d.chat).toEqual({ unread: { public: 0, team: 0, private: 0, unknown: 1 } });
  });
});

describe('the lean default: relations, intel, mods and folded fog warnings', () => {
  it('lists every truce partner whose agreement binds, with its state; none without agreements', async () => {
    h = await harnessFor(smallGame(), SMALL_BOARD, [ANN.inGame, BOB.inGame]);
    expect(payload<Rec>(await call())).not.toHaveProperty('relations');
    payload(await h.call('warapp_record_agreement', { game_id: GAME, player: 'Ann', with: 'Bob', status: 'agreed' }));
    payload(await h.call('warapp_record_agreement', { game_id: GAME, player: 'Ann', with: 'Player 3', status: 'agreed' }));
    const d = payload<Rec>(await call());
    expect(d.relations).toEqual([
      { player: Number(BOB.feed), kind: 'truce', agreement: 'a1', state: 'active', scope: 'all' },
      { player: 1002, kind: 'truce', agreement: 'a2', state: 'active', scope: 'all' },
    ]);
    // Built from the full view's relations: the same partners, no request of its own.
    expect(payload<{ relations: unknown[] }>(await call({ view: 'full' })).relations).toHaveLength(2);
  });

  it('says how many stored avoid promises it applied; nothing when none is stored', async () => {
    h = await harnessFor(smallGame(), SMALL_BOARD, [ANN.inGame, BOB.inGame]);
    expect(payload<Rec>(await call())).not.toHaveProperty('intel');
    payload(
      await h.call('warapp_record_intel', { game_id: GAME, avoid_territories: [157, 135], avoid_players: [{ player: 1002, reason: 'promised' }] }),
    );
    expect(payload<Rec>(await call()).intel).toEqual({ avoidTerritories: 2, avoidPlayers: 1 });
  });

  it('folds the out-of-sight warnings into one line per player; full and structured: false keep every line', async () => {
    h = await harnessFor(smallGame(), SMALL_BOARD, [ANN.inGame, BOB.inGame]);
    const d = payload<{ warnings: string[] }>(await call());
    const old = payload<{ warnings: string[] }>(await call({ structured: false }));
    const full = payload<{ warnings: string[] }>(await call({ view: 'full' }));
    const sight = (w: string[]) => w.filter((l) => / out of sight /.test(l));
    expect(sight(old.warnings).filter((l) => l.startsWith('Player Player 3 '))).toHaveLength(2);
    expect(sight(full.warnings)).toEqual(sight(old.warnings));
    const mine = sight(d.warnings).filter((l) => l.startsWith('Player 1002 '));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatch(/more than your total visible armies \(9\)/);
    // One per player, then (owner, 2026-12-05) the largest LEAN_STACKS_MAX and a count of the rest.
    const players = sight(old.warnings).length / 2;
    expect(players).toBeGreaterThan(LEAN_STACKS_MAX);
    expect(sight(d.warnings).filter((l) => l.startsWith('Player '))).toHaveLength(LEAN_STACKS_MAX);
    expect(sight(d.warnings).at(-1)).toMatch(new RegExp(`^…and ${players - LEAN_STACKS_MAX} more players out of sight could be banking stacks`));
    // Every other warning whole and in order.
    expect(d.warnings.filter((l) => !/ out of sight /.test(l))).toEqual(old.warnings.filter((l) => !/ out of sight /.test(l)));
  });

  it('a mod game: the mods from the settings alone, and the same orders in every view', async () => {
    const f = smallGame();
    const mods = [{ ModID: String(METEOR_STRIKE_2), Name: 'Meteor Strike 2' }, { ModID: '99999', Name: 'Made Up' }];
    h = await harnessFor({ ...f, settings: { ...(f.settings as Rec), Mods: mods } }, SMALL_BOARD, [ANN.inGame, BOB.inGame]);
    const d = payload<Rec>(await call());
    expect(d.mods).toEqual([{ id: METEOR_STRIKE_2, name: 'Meteor Strike 2', note: expect.any(String) }, { id: 99999 }]);
    const full = payload<Rec>(await call({ view: 'full' }));
    const old = payload<Rec>(await call({ structured: false }));
    expect(d.orders).toEqual(full.orders);
    expect(d.orders).toEqual(old.orders);
    expect(payload<Rec>(await (async () => { await h!.harness.close(); h = await harnessFor(smallGame(), SMALL_BOARD, [ANN.inGame, BOB.inGame]); return call(); })())).not.toHaveProperty('mods');
  });
});

describe('the lean lists (pure)', () => {
  it('relations: binding, broken and T1-binding outside a free-for-all are listed; over and teammates are not', () => {
    const base = { honoured: true, enforced: false, trust: 'clear' as const, flags: [], relaxed: [], fullHold: [], armiesFreed: 0, lossIfBroken: null };
    const inp = (player: number, extra: Rec = {}) => ({
      player,
      agreement: player === 2 ? 'p1' : `a${player}`,
      coveredMine: [1, 2],
      coveredTheirs: [3],
      state: 'active' as const,
      trust: 'clear' as const,
      ...extra,
    });
    const rows = leanRelations(
      [
        { ...base, player: 1, agreement: 'a1', state: 'active' },
        { ...base, player: 2, agreement: 'p1', state: 'notice', endsTurn: 9, flags: ['massing', 'their-notice'] },
        { ...base, player: 3, agreement: 'a3', state: 'broken' },
        { ...base, player: 4, agreement: 'a4', state: 'over' },
        { ...base, player: 5, agreement: 'a5', state: 'ignored' },
        { ...base, player: 6, card: 'Diplomacy', state: 'active', enforcedUntil: 8 },
        { ...base, player: 7, mod: 'Diplomacy 2', state: 'active' },
        { ...base, player: 8, state: 'not-a-foe' },
        { ...base, player: 9, agreement: 'a9', state: 'ignored' },
      ],
      [
        inp(1),
        inp(2, { state: 'notice', endsTurn: 9, handover: { turn: 4, evidence: 'x', territories: [3] } }),
        inp(3, { state: 'broken' }),
        inp(5, { state: 'notice', endsTurn: 12 }),
        inp(9, { state: 'broken' }),
      ],
      (id) => (id === 'a1' ? 'all' : id === 'p1' ? { territories: [1, 2, 3] } : id === 'a3' ? { bonuses: [7] } : undefined),
    );
    expect(rows).toEqual([
      { player: 1, kind: 'truce', agreement: 'a1', state: 'active', scope: 'all' },
      { player: 2, kind: 'pact', agreement: 'p1', state: 'notice', endsTurn: 9, scope: { territories: 3 }, flags: ['massing', 'their-notice', 'handover'] },
      { player: 3, kind: 'truce', agreement: 'a3', state: 'broken', scope: { bonuses: [7] } },
      { player: 5, kind: 'truce', agreement: 'a5', state: 'notice', endsTurn: 12, scope: { covered: { mine: 2, theirs: 1 } } },
      { player: 6, kind: 'card', state: 'active', enforcedUntil: 8, scope: 'all' },
      { player: 7, kind: 'mod', state: 'active', scope: 'all' },
      { player: 9, kind: 'truce', agreement: 'a9', state: 'broken', scope: { covered: { mine: 2, theirs: 1 } } },
    ]);
    expect(leanRelations([], [], () => undefined)).toBeUndefined();
    expect(leanRelations(undefined, [], () => undefined)).toBeUndefined();
  });

  it('intel counts what was applied; mods name the known ones', () => {
    expect(leanIntel(undefined)).toBeUndefined();
    const report = { applied: { avoidTerritories: [], avoidPlayers: [], knownIncome: [{ player: 1, income: 5, statedTurn: 2 }] }, overridden: [], stale: [] };
    expect(leanIntel(report)).toBeUndefined();
    expect(leanIntel({ ...report, applied: { ...report.applied, avoidTerritories: [{ territory: 3 }, { territory: 4, promisedTo: 9 }] } })).toEqual({ avoidTerritories: 2 });
    expect(leanMods(undefined)).toBeUndefined();
    expect(leanMods([])).toBeUndefined();
    expect(leanMods([LOCAL_DEPLOYMENT_HELPER, 5])).toEqual([{ id: LOCAL_DEPLOYMENT_HELPER, name: 'Local Deployment Helper', note: expect.any(String) }, { id: 5 }]);
  });

  it('fog warnings: two lines for one player give one, with its id and the worst case', () => {
    const head = (who: string) =>
      `Player ${who} has been out of sight for at least 1 turn (no board of mine for turn 2) and has received at least 39 armies since the game started (starting armies 24 + base income 5 × 3 turns)`;
    const lines = [
      'Before.',
      `${head('Cat')}; it could be banking a stack larger than your largest (6).`,
      `${head('Cat')}; it could be banking more than your total visible armies (9).`,
      'Between.',
      `${head('Dan')}; it could be banking a stack larger than your largest (6).`,
      `${head('Dan Dan')}; it could be banking more than your total visible armies (9).`,
    ];
    const ids = new Map([['Cat', 42]]);
    expect(leanFogWarnings(lines, (n) => ids.get(n))).toEqual([
      'Before.',
      'Player 42 has been out of sight for at least 1 turn (no board of mine for turn 2) and has received at least 39 armies: it could be banking more than your total visible armies (9).',
      'Between.',
      'Player Dan has been out of sight for at least 1 turn (no board of mine for turn 2) and has received at least 39 armies: it could be banking a stack larger than your largest (6).',
      'Player Dan Dan has been out of sight for at least 1 turn (no board of mine for turn 2) and has received at least 39 armies: it could be banking more than your total visible armies (9).',
    ]);
    expect(leanFogWarnings(['a', 'b'], () => undefined)).toEqual(['a', 'b']);
  });

  const named = (id: number) => ({ id, name: `N${id}` });
  it('keeps the bonus holds that need a decision and counts the rest', () => {
    const l = leanLists({
      bonusHolds: [
        { bonus: named(1), value: 3, status: 'held', holdable: true, cost: 2 },
        { bonus: named(2), value: 5, status: 'held', holdable: false, cost: 9 },
        { bonus: named(3), value: 4, status: 'completing', holdable: true, cost: 1 },
        { bonus: named(4), value: 2, status: 'held', holdable: null, cost: null },
      ],
    });
    expect(l.bonusHolds).toEqual([
      { bonus: 'N2 (2)', value: 5, status: 'held', holdable: false, cost: 9 },
      { bonus: 'N3 (3)', value: 4, status: 'completing', holdable: true, cost: 1 },
    ]);
    expect(l.bonusHoldsOmitted).toBe(2);
  });

  it('keeps every free capture that completes a bonus, fills the rest to the cap, and counts what it left out', () => {
    const cap = (id: number, completes: boolean) => ({
      territory: named(id),
      attackers: 3,
      from: named(id + 1000),
      deploy: id % 2,
      bonuses: [{ ...named(50 + id), value: 2, missingAfter: completes ? 0 : 1, completes }],
    });
    const n = LEAN_LIST_MAX + 4;
    const rows = Array.from({ length: n }, (_, i) => cap(i + 1, i === n - 2));
    const l = leanLists({ freeCaptures: rows, freeCapturesMore: 5 });
    const kept = l.freeCaptures as Rec[];
    expect(kept).toHaveLength(LEAN_LIST_MAX + 1);
    const id = n - 1;
    expect(kept.at(-1)).toEqual({ territory: `N${id} (${id})`, attackers: 3, from: `N${id + 1000} (${id + 1000})`, deploy: id % 2, completes: [`N${50 + id} (${50 + id})`] });
    expect(kept[1]).not.toHaveProperty('completes');
    expect(kept[1]).not.toHaveProperty('deploy');
    expect(l.freeCapturesMore).toBe(3 + 5);
  });

  it('weak borders are those not holdable against the whole deploy; strikes keep the deciding figures', () => {
    const l = leanLists({
      borders: [
        { territory: named(1), armies: 5, opponent: 9, shortVsDeploy: 0, holdable: true },
        { territory: named(2), armies: 2, opponent: 9, shortVsDeploy: 4, holdable: false },
        { territory: named(3), armies: 2, opponent: 9, shortVsDeploy: 1, holdable: null, unknown: { reason: 'fog' } },
      ],
      bordersMore: 2,
      strikes: Array.from({ length: LEAN_STRIKES_MAX + 1 }, (_, i) => ({
        territory: named(i + 10),
        owner: 9,
        need: 4,
        needIfReinforced: 9,
        sure: false,
        sureWithDeploy: 3,
        unseen: [1, 2],
        ...(i === 0 ? { eliminates: 9 } : {}),
        valuePerArmy: 1.5,
        sources: [{ from: named(i + 100) }],
        breaks: [{ id: 1 }],
      })),
      strikesMore: 2,
    });
    expect(l.weakBorders).toEqual([
      { territory: 'N2 (2)', armies: 2, opponent: 9, short: 4, holdable: false },
      { territory: 'N3 (3)', armies: 2, opponent: 9, short: 1, holdable: null },
    ]);
    expect(l.bordersUnlisted).toBe(2);
    expect((l.strikes as Rec[])[0]).toEqual({
      territory: 'N10 (10)', owner: 9, from: 'N100 (100)', need: 4, needIfReinforced: 9, eliminates: 9, sure: false, sureWithDeploy: 3, unseen: 2, valuePerArmy: 1.5,
    });
    expect(l.strikes).toHaveLength(LEAN_STRIKES_MAX);
    expect(l.strikesMore).toBe(1 + 2);
    // Absent lists read as empty, never a throw.
    expect(leanLists({})).toMatchObject({ opponents: [], weakBorders: [], freeCaptures: [], bonusHolds: [], strikes: [], conceded: [], orders: [] });
  });

  it('the rationale folds idle transfers into one line and cuts long lines; one transfer stays as it is', () => {
    const t = (n: number) => `Transfer ${n} from T${n} (#${n}) to T${n + 1} (#${n + 1}): moves idle interior armies toward the front.`;
    const long = 'x'.repeat(LEAN_RATIONALE_LINE_MAX + 50);
    expect(leanRationale(['Goal.', t(1), t(2), long, t(3)])).toEqual({
      lines: ['Goal.', '3 transfers move idle interior armies toward the front (each is in the orders).', `${'x'.repeat(LEAN_RATIONALE_LINE_MAX)}…`],
      omitted: { count: 3, byKind: { idleTransfers: 3 } },
    });
    expect(leanRationale(['Goal.', t(1)])).toEqual({ lines: ['Goal.', t(1)] });
  });

  it('cards appear only when the plan plays, discards or advises, and card plans drop their note and the none', () => {
    expect(leanCards({ plays: [], discards: [], playRequired: false })).toBeUndefined();
    expect(leanCards({ plays: [], discards: [], playRequired: false, advice: {} })).toBeUndefined();
    expect(leanCards({ plays: [], discards: [], playRequired: false, handReadable: false })).toEqual({ handReadable: false });
    expect(leanCards({ plays: [{ id: 'a' }], discards: [{ id: 'b' }], playRequired: true, advice: { orderDelay: { card: 'c' } } })).toEqual({
      plays: [{ id: 'a' }],
      discards: [{ id: 'b' }],
      playRequired: true,
      advice: { orderDelay: { card: 'c' } },
    });
    const orders = [
      { kind: 'card', card: 'c1', from: 1, to: 2, armies: 5 },
      { kind: 'deploy', territory: 1, armies: 3 },
      { kind: 'move', from: 1, to: 3, armies: 2 },
    ];
    const plain = [{ kind: 'deploy', territory: 1, armies: 3 }];
    expect(
      leanCardPlans([
        { airliftPlan: { airlifts: [{ from: 'A (1)', to: 'B (2)', armies: 5 }], orders, expected: { nextIncome: 9 }, delta: { nextIncome: 1 }, note: 'static' } },
        undefined,
        { bombPlan: { bomb: { target: 'D (4)' }, orders, note: 'static' } },
        { blockadePlan: { card: 'Blockade', wall: { target: 'C (3)' }, orders: [...plain, { kind: 'card', card: 'c2', target: 3 }], delta: { twoTurn: 1 } } },
      ]),
    ).toEqual({
      // #932: the Airlift and Bomb plans re-plan a changed board, so their deploys and moves are their own: kept whole.
      airliftPlan: { airlifts: [{ from: 'A (1)', to: 'B (2)', armies: 5 }], orders, expected: { nextIncome: 9 }, delta: { nextIncome: 1 } },
      bombPlan: { bomb: { target: 'D (4)' }, orders },
      // A Blockade adds its card to the plain orders, which it repeats: only the card plays stay, with the count.
      blockadePlan: { card: 'Blockade', wall: { target: 'C (3)' }, cardOrders: [{ kind: 'card', card: 'c2', target: 3 }], orderCount: 2, delta: { twoTurn: 1 } },
    });
    // An Emergency Blockade's plan is planned on the walled board: its orders are its own, kept whole.
    const emergency = { card: 'Emergency Blockade', wall: { target: 'C (3)' }, orders };
    expect(leanCardPlans([{ blockadePlan: emergency }, { bombPlan: null, bombPlanNote: 'none found' }])).toEqual({ blockadePlan: emergency });
  });
});

describe('the lean default folds repeated warning and reasoning lines (pure)', () => {
  // Synthetic lines in the planner's own shapes (src/analysis/plan/*.ts); ids made up.
  const takeable = (t: number, have: number, player: number, take: number, commander = false) =>
    `T${t} (#${t}) (${have} armies${commander ? ' and my commander' : ''}) could be taken next turn: player ${player} has ${have + 4} movable armies next to it plus ~6 deploy, and ${take} would do.`;
  const estimate = (p: number) => `Enemy deploy estimate for player ${p}: ~${p % 50} (tracked over 2 observed turns, more than base 5); it holds income the fog hides, and could deploy more.`;
  const stack = (p: number, armies: number, t: number) =>
    `Player ${p}'s stack of ${armies} armies last seen on T${t} (#${t}) on turn 3 is out of view and can stand on T${t + 1} (#${t + 1}), next to my T${t + 2} (#${t + 2}), by next turn, and attack the turn after with up to ${armies - 1} plus its deploy: not counted in this turn's holds.`;
  const sight = (p: number, received: number) =>
    `Player ${p} has been out of sight for 2 turns and has received at least ${received} armies: it could be banking a stack larger than your largest (11).`;
  const SAFETY = [
    'Unread private message to you from ⟦Bob⟧: ⟦truce?⟧. Read it with warapp_get_chat.',
    'A surrender is waiting on you: player 42 asked to surrender.',
    'Surrender line crossed (advice only; the server never acts on it): my income 6 has stayed below two-thirds of the leader for 3 turns.',
    'No coalition looks viable: the trailing players together earn ~74 against player 9’s ~96.',
    'Truce a1 with player 7 is in notice: it ends on turn 9.',
    'You hold 5 cards (the limit is 4), so 1 must be played or discarded this turn.',
    'You have already committed orders this turn; warapp_submit_turn will refuse until you withdraw them.',
    'Your hand could not be read from the live board (no player entry for you), so the cards shown as none may be wrong.',
  ];

  it('keeps every safety line whole and in its place, whatever else folds', () => {
    const lines = [
      SAFETY[0]!,
      ...Array.from({ length: LEAN_LIST_MAX + 3 }, (_, i) => takeable(10 + i, 5, 7, 8)),
      SAFETY[1]!,
      estimate(7),
      estimate(8),
      SAFETY[2]!,
      takeable(99, 3, 7, 6, true),
      ...SAFETY.slice(3),
    ];
    const { lines: out } = leanWarnings(lines);
    expect(out.filter((l) => SAFETY.includes(l))).toEqual(SAFETY);
    expect(out[0]).toBe(SAFETY[0]);
    // The commander's border is a safety line: whole, and not counted toward the cap.
    expect(out).toContain(takeable(99, 3, 7, 6, true));
    expect(out.filter((l) => / could be taken next turn: /.test(l))).toHaveLength(LEAN_LIST_MAX + 1);
    // Nothing folds: every line comes back as it was.
    expect(leanWarnings(SAFETY)).toEqual({ lines: SAFETY });
  });

  it('"could be taken": the worst LEAN_LIST_MAX by bonus value then smallest take, in their order, and a count of the rest', () => {
    const lines = ['Before.', ...Array.from({ length: LEAN_LIST_MAX + 4 }, (_, i) => takeable(i + 1, 5, 7, 20 - i)), 'After.'];
    // Territories 1 and 2 protect a +9 bonus; the rest none.
    const { lines: out, omitted } = leanWarnings(lines, { bonusValueOf: (t) => (t <= 2 ? 9 : 0) });
    const kept = out.filter((l) => / could be taken next turn: /.test(l));
    expect(kept).toHaveLength(LEAN_LIST_MAX);
    // +9 first, then the smallest takes (the highest ids here); kept in the order the planner gave.
    const ids = kept.map((l) => Number(/^T(\d+) /.exec(l)![1]));
    expect(ids).toEqual([1, 2, 7, 8, 9, 10, 11, 12]);
    const more = out.find((l) => /^…and 4 more borders could be taken next turn/.test(l));
    expect(more).toMatch(/#3, #4, #5, #6/);
    expect(out[0]).toBe('Before.');
    expect(out.at(-1)).toBe('After.');
    expect(out.indexOf(more!)).toBe(out.indexOf(kept.at(-1)!) + 1);
    expect(omitted).toEqual({ count: 4, byKind: { takeable: 4 } });
    // At the cap or under it, every line stays.
    const few = Array.from({ length: LEAN_LIST_MAX }, (_, i) => takeable(i + 1, 5, 7, 8));
    expect(leanWarnings(few)).toEqual({ lines: few });
  });

  it('"could be taken": ranked by max(bonus value behind, armies at stake), so a big stack or my commander beats +1 to +3 borders', () => {
    // Eight borders of +1 to +3 bonuses holding 2 armies each, then a 24-army stack on no bonus and my commander's
    // territory after the plan (its line names no commander: the commander walks there this turn).
    const lines = [...Array.from({ length: LEAN_LIST_MAX }, (_, i) => takeable(i + 1, 2, 7, 4)), takeable(50, 24, 7, 30), takeable(51, 3, 7, 6)];
    const value = new Map(Array.from({ length: LEAN_LIST_MAX }, (_, i) => [i + 1, 1 + (i % 3)] as const));
    const stake = new Map<number, number>([[50, 24], [51, LEAN_COMMANDER_STAKE], ...Array.from({ length: LEAN_LIST_MAX }, (_, i) => [i + 1, 2] as const)]);
    const { lines: out, omitted } = leanWarnings(lines, { bonusValueOf: (t) => value.get(t) ?? 0, stakeOf: (t) => stake.get(t) ?? 0 });
    const ids = out.filter((l) => / could be taken next turn: /.test(l)).map((l) => Number(/^T(\d+) /.exec(l)![1]));
    expect(ids).toContain(50);
    expect(ids).toContain(51);
    expect(ids).toHaveLength(LEAN_LIST_MAX);
    // The two cut are worth max(+1 or +2, stake 2) = 2, the lowest, and come last among equals in the planner's order.
    expect(omitted).toEqual({ count: 2, byKind: { takeable: 2 } });
    expect(out.find((l) => l.startsWith('…and 2 more'))).toMatch(/\(#7, #8;/);
    // Without a stake the bare bonus value ranks, as before: the stack is cut.
    const plain = leanWarnings(lines, { bonusValueOf: (t) => value.get(t) ?? 0 }).lines;
    expect(plain.some((l) => l.startsWith('T50 '))).toBe(false);
  });

  it('"could be taken": a territory my orders move from is never folded and not counted toward the cap', () => {
    const lines = Array.from({ length: LEAN_LIST_MAX + 4 }, (_, i) => takeable(i + 1, 5, 7, 8 + i));
    // 11 and 12 rank last (the largest takes) but my orders use them.
    const { lines: out, omitted } = leanWarnings(lines, { pinned: new Set([11, 12]) });
    const ids = out.filter((l) => / could be taken next turn: /.test(l)).map((l) => Number(/^T(\d+) /.exec(l)![1]));
    expect(ids).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 11, 12]);
    expect(omitted).toEqual({ count: 2, byKind: { takeable: 2 } });
    expect(out.find((l) => l.startsWith('…and 2 more'))).toMatch(/\(#9, #10;/);
    // Pinned lines alone never fold.
    expect(leanWarnings(lines, { pinned: new Set(lines.map((_, i) => i + 1)) })).toEqual({ lines });
  });

  it('stakes: my armies after the plan (deploys in, moves out, transfers in), my commander high, and the territories my orders use', () => {
    const mine = (territoryId: number, armies: number | null) => ({ territoryId, owner: { kind: 'player' as const, playerId: 5 }, armies });
    const board = {
      territories: [
        mine(1, 10),
        { ...mine(2, 4), specialUnits: [{ kind: 'commander' as const, id: 'g', playerId: 5 }] },
        mine(3, 2),
        { territoryId: 4, owner: { kind: 'player' as const, playerId: 9 }, armies: 7 },
        mine(6, null),
        mine(7, 1),
      ],
    };
    const deploys = [{ territoryId: 1, armies: 5 }, { territoryId: 3, armies: 0 }, { territoryId: 7, armies: 4 }];
    const moves = [
      { from: 1, to: 4, armies: 12, kind: 'attack' as const },
      { from: 2, to: 3, armies: 0, kind: 'transfer' as const, commander: true as const },
      { from: 3, to: 6, armies: 1, kind: 'transfer' as const },
    ];
    const { stakeOf, pinned } = leanStakes(board, 5, deploys, moves);
    expect(stakeOf(1)).toBe(3); // 10 + 5 − 12
    expect(stakeOf(2)).toBe(4); // the commander walked away
    expect(stakeOf(3)).toBe(LEAN_COMMANDER_STAKE); // it walked here
    expect(stakeOf(6)).toBe(1); // a hidden count read as 0, plus the transfer in
    expect(stakeOf(4)).toBe(0); // not mine
    expect(stakeOf(7)).toBe(5); // a deploy counts in the stake
    // Only the territories my orders move from (attack or transfer sources); a deploy target alone is not pinned.
    expect([...pinned].sort()).toEqual([1, 2, 3]);
    expect(pinned.has(7)).toBe(false);
  });

  it('enemy deploy estimates: one line naming the ids, pointing to opponents[]; a single one stays whole', () => {
    const { lines: out, omitted } = leanWarnings(['A.', estimate(7), 'B.', estimate(8), estimate(9)]);
    expect(out).toHaveLength(3);
    expect(out[0]).toBe('A.');
    expect(out[1]).toMatch(/^Enemy deploy estimates for players 7, 8, 9: .*opponents\[\]\.range/);
    expect(out[2]).toBe('B.');
    expect(omitted).toEqual({ count: 3, byKind: { enemyDeploy: 3 } });
    expect(leanWarnings([estimate(7)])).toEqual({ lines: [estimate(7)] });
  });

  it('fog priors capped or halved and tracked incomes raised or not raised: one line each, with the ids and figures', () => {
    const capped = (p: number, a: number, b: number) =>
      `Player ${p}'s fog prior ~${a} is capped to ~${b} in a 7+ seat FFA (#731): it is at least 2× what the evidence gives (~${b}), where past free-for-alls of 7 or more seats read the opponents far above their truth.`;
    const halved = (p: number) => `Player ${p}'s fog prior ~40 is halved to ~20 (#731): it is at least 2× what the evidence gives (~18), and 80% of its frontier is read.`;
    const raised = (p: number) => `Player ${p}'s tracked income ~10 is raised to ~14 (#568, draft): past games' tracker read 0.60× the true income at this frontier coverage (50-75%, 12 samples).`;
    const held = (p: number) => `Player ${p}'s tracked income ~12 is not raised to ~16 (#775): I earn 40, at least 2× it, and 90% of its frontier is read.`;
    const { lines: out, omitted } = leanWarnings([capped(3, 60, 30), raised(3), capped(4, 50, 20), halved(5), held(6), raised(4), held(7)]);
    expect(out).toHaveLength(3);
    expect(out[0]).toMatch(/^Fog priors capped or halved \(#731\) for players 3 ~60→~30, 4 ~50→~20, 5 ~40→~20;/);
    expect(out[1]).toMatch(/^Tracked incomes raised by past games' calibration \(#568, draft\) for players 3 ~10→~14, 4 ~10→~14;/);
    expect(out[2]).toMatch(/^Tracked incomes not raised \(#775\) for players 6 ~12, 7 ~12;/);
    expect(omitted).toEqual({ count: 7, byKind: { fogPrior: 3, trackRaised: 2, trackNotRaised: 2 } });
  });

  it('out-of-view stacks and players out of sight: the 3 largest of each, and a count', () => {
    const stacks = [stack(3, 10, 100), stack(4, 30, 200), stack(5, 20, 300), stack(6, 5, 400), stack(7, 25, 500)];
    const players = [sight(3, 40), sight(4, 60), sight(5, 50), sight(6, 30), sight(7, 70)];
    const { lines: out, omitted } = leanWarnings([...stacks, ...players]);
    expect(out.filter((l) => / is out of view /.test(l))).toEqual([stacks[1], stacks[2], stacks[4]]);
    expect(out).toContainEqual(expect.stringMatching(/^…and 2 more stacks out of view .*players 3, 6/));
    expect(out.filter((l) => / has been out of sight /.test(l))).toEqual([players[1], players[2], players[4]]);
    expect(out).toContainEqual(expect.stringMatching(/^…and 2 more players out of sight .*players 3, 6/));
    expect(out).toHaveLength(8);
    expect(omitted).toEqual({ count: 4, byKind: { stacksOutOfView: 2, outOfSight: 2 } });
  });

  const fogged = (bonus: string, t: number, armies: number) => `${bonus}: T${t} (#${t}), fogged now, was last seen at ${armies} armies (#428): costed at that.`;
  const waste = (b: number, n: number, e: number) =>
    `B${b} (#${b}): its ${n} fogged member${n === 1 ? '' : 's'} may be ${n === 1 ? 'a wasteland' : 'wastelands'} (12 of the map's 600 territories start at 10): +${e} armies expected.`;

  it('rationale: the #428 fogged members fold into one line naming the bonuses, the wastelands into one count', () => {
    const lines = [
      'Goal.',
      fogged('B1 (#1)', 11, 4),
      fogged('B1 (#1), B2 (#2)', 12, 6),
      waste(3, 1, 2),
      'Attack T5 (#5) from T4 (#4) with 3: advances bonus B1 (#1).',
      fogged('B3 (#3)', 13, 2),
      waste(4, 2, 5),
    ];
    const { lines: out, omitted } = leanRationale(lines);
    expect(out).toHaveLength(4);
    expect(out[0]).toBe('Goal.');
    expect(out[1]).toMatch(/^3 fogged bonus members are costed at what was last seen of them \(#428\), in B1 \(#1\), B2 \(#2\), B3 \(#3\);/);
    expect(out[2]).toMatch(/^2 bonuses have fogged members that may be wastelands \(#167\): \+7 armies expected in all;/);
    expect(out[3]).toBe(lines[4]);
    expect(omitted).toEqual({ count: 5, byKind: { foggedMembers: 3, wastelands: 2 } });
    // One of each stays whole.
    expect(leanRationale(['Goal.', fogged('B1 (#1)', 11, 4), waste(3, 1, 2)])).toEqual({ lines: ['Goal.', fogged('B1 (#1)', 11, 4), waste(3, 1, 2)] });
  });

  it('rationale: per-opponent analysis stays only for opponents in contact; the rest fold into one line naming them', () => {
    const about = (p: number) => [
      `Tracked income for player ${p}: ~20/turn (max observed over turns 4–5): turn 4 +20, each observed deploy a lower bound under fog.`,
      `Observed deploy for player ${p}, turn 5 → turn 6: +20/turn over 12 territories visible on both boards (0 captured).`,
      `Player ${p}'s growth by stack, turn 5 → turn 6: T5 (#5) +1 (1 can only be deploy).`,
      `Player ${p} deploys its ~20 in one place (#420): its full deploy is sized only on its most valuable border, T4 (#4).`,
      `Player ${p} has put at most 1 army beside my land in each of its last 3 turns (a quiet border, owner request 2026-11-28): T4 (#4).`,
      `Cover odds against player ${p} (#167): its ~20 deploy, split, can take 2 of the 3 borders facing it at once.`,
      `Each of the 2 borders held against player ${p} (T4 (#4), T8 (#8)) is sized for its full ~20 deploy.`,
      `Player ${p}'s stack of 9 armies last seen on T6 (#6) on turn 3 left view: it can attack T4 (#4), so each one's worst case counts it as a separate threat of 8.`,
    ];
    const order = 'Deploy 3 to T4 (#4) so it holds (protects +3): 8 armies need 13 to take, above the ~12 threat.';
    const lines = ['Goal.', ...about(7), ...about(8), order, ...about(9)];
    const { lines: out, omitted } = leanRationale(lines, { contact: new Set([7]) });
    expect(out.slice(0, 9)).toEqual(['Goal.', ...about(7)]);
    expect(out[9]).toMatch(/^16 lines on players 8, 9 \(not in contact this turn; view "full"\)/);
    expect(out[10]).toBe(order);
    expect(out).toHaveLength(11);
    expect(omitted).toEqual({ count: 16, byKind: { opponentsNotInContact: 16 } });
    // Without a contact set nothing folds.
    expect(leanRationale(lines).lines).toEqual(lines);
  });

  it('rationale: at most LEAN_RATIONALE_MAX lines, the rest counted; order reasons are never folded', () => {
    const orders = Array.from({ length: LEAN_RATIONALE_MAX + 5 }, (_, i) => `Attack T${i + 2} (#${i + 2}) from T1 (#1) with 3: advances bonus B1 (#1).`);
    const { lines: out, omitted } = leanRationale(orders);
    expect(out).toEqual(orders.slice(0, LEAN_RATIONALE_MAX));
    expect(omitted).toEqual({ count: 5, byKind: { cap: 5 } });
  });

  it('contact: the opponents named by the weak borders, strikes and takeable warnings', () => {
    const s = { borders: [{ opponent: 7, holdable: true }, { opponent: null }], strikes: [{ owner: 8 }] };
    expect([...leanContact(s, [takeable(1, 5, 9, 8), 'Player 11 has been out of sight for 2 turns.'])].sort()).toEqual([7, 8, 9]);
    expect([...leanContact({}, [])]).toEqual([]);
    // One move away: an opponent holding land within two steps of mine (nearPlayers) is in contact too.
    expect([...leanContact({}, [], new Set([12, 13]))].sort()).toEqual([12, 13]);
  });

  it('strategy: the static menu text becomes one pointer; the options and alternatives stay (the default plan pointing to `orders`)', () => {
    const v = { options: { captures: [] }, alternatives: [{ name: 'default' }], available: { me: 'x' }, steps: ['a', 'b'], note: 'long' };
    expect(leanStrategy(v)).toEqual({
      options: { captures: [] },
      alternatives: [{ name: 'default', orders: "the plan's `orders`", deployCount: 0, moveCount: 0 }],
      more: LEAN_STRATEGY_MORE,
    });
  });
});
