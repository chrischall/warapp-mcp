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
  LEAN_HOLDS_MAX,
  LEAN_LIST_MAX,
  LEAN_MORE,
  LEAN_RATIONALE_LINE_MAX,
  LEAN_STRIKES_MAX,
  leanCardPlans,
  leanCards,
  leanFogWarnings,
  leanIntel,
  leanLists,
  leanMods,
  leanRationale,
  leanRelations,
} from '../src/tools/plan-lean.js';
import { LOCAL_DEPLOYMENT_HELPER, METEOR_STRIKE_2 } from '../src/known-mods.js';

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
 * A large synthetic free-for-all: a 24×18 grid (432 territories, 36 bonuses of 4×3), six seats each holding a
 * vertical band of columns with stacks along every border, the rest neutral. Ids and names are made up.
 */
function largeGame(): { feed: Record<string, unknown>; board: SyntheticTerritory[] } {
  const cols = 24;
  const rows = 18;
  const { graph } = largeMap(cols, rows, 4, 3);
  const f = lobbyFixture();
  const base = (f.players as Array<Record<string, string>>)[0]!;
  const seats = 6;
  const players = Array.from({ length: seats }, (_, i) => ({ ...base, id: feedOf(i), name: i === 0 ? "Ann" : `P${i}`, state: 'Playing' }));
  const territories = graph.map.territories.map((t) => ({ id: String(t.id), name: t.name, connectedTo: t.connectedTo }));
  const bonuses = graph.map.bonuses.map((b) => ({ id: String(b.id), name: b.name, value: String(b.value), territoryIDs: b.territoryIds }));
  const feed = {
    ...f,
    state: 'Playing',
    numberOfTurns: '6',
    players,
    settings: { ...(f.settings as Record<string, unknown>), OverriddenBonuses: [] },
    map: { id: '24592', name: 'Synthetic Grid', territories, bonuses, distributionModes: [] },
  };
  const board: SyntheticTerritory[] = graph.map.territories.map((t) => {
    const c = (t.id - 1) % cols;
    const r = Math.floor((t.id - 1) / cols);
    const seat = Math.floor(c / 4);
    // Rows 0–11 held by the band's seat; the bottom rows neutral.
    if (r >= 12) return { id: t.id, fogLevel: 1, owner: 0, armies: 2 };
    const edge = c % 4 === 0 || c % 4 === 3 || r === 11;
    return { id: t.id, fogLevel: 1, owner: inGameOf(seat), armies: edge ? 4 + ((t.id * 7) % 9) : 1 };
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
 * the out-of-sight lines were folded one per player, small 6,815, large 11,569).
 */
const SMALL_BOUND = 7_500;
const LARGE_BOUND = 13_000;

describe('warapp_plan_turn answers with the lean structured view by default', () => {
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
    expect(sight(d.warnings)).toHaveLength(sight(old.warnings).length / 2);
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
    expect(leanRationale(['Goal.', t(1), t(2), long, t(3)])).toEqual([
      'Goal.',
      '3 transfers move idle interior armies toward the front (each is in the orders).',
      `${'x'.repeat(LEAN_RATIONALE_LINE_MAX)}…`,
    ]);
    expect(leanRationale(['Goal.', t(1)])).toEqual(['Goal.', t(1)]);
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
    expect(leanCardPlans([{ airliftPlan: { orders: [1], note: 'static' } }, undefined, { bombPlan: null, bombPlanNote: 'none found' }])).toEqual({
      airliftPlan: { orders: [1] },
    });
  });
});
