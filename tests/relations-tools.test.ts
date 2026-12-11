// warapp_record_agreement and warapp_get_relations (docs/PLAN-TEAMS.md A2): recording a truce in the
// local ledger (not confirm-gated: nothing leaves the machine), its refusals, the breach watch over
// the cached boards, and the cross-game player record (salted, name-free, switchable).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readGameRecord } from '../src/replay.js';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { withPathLock } from '../src/path-lock.js';
import { entryKey, legacyEntryKey, playerRecordPath, readPlayerRecord } from '../src/player-record-store.js';
import { withLedgerLock } from '../src/relations-store.js';
import { Method } from '../src/protocol/methods.js';
import { PRIVATE_MESSAGING_OFF, PRIVATE_MESSAGING_UNREAD } from '../src/private-messaging.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';
import * as T from './team-fallback.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const CAT = { feed: '5523456788', inGame: 234567 };

/** The lobby fixture as a game being played: Ann, Bob and Cat, plus the fixture's other players unless `seats` cuts them. */
function game(numberOfTurns: string, opts: { state?: string; seats?: number; patch?: Record<string, Record<string, string>> } = {}) {
  const f = lobbyFixture();
  const named = [
    { id: ANN.feed, name: 'Ann' },
    { id: BOB.feed, name: 'Bob' },
    { id: CAT.feed, name: 'Cat' },
  ];
  const players = (f.players as Array<Record<string, string>>)
    .map((p, i) => ({ ...p, ...named[i], ...opts.patch?.[named[i]?.name ?? ''] }))
    .slice(0, opts.seats);
  return { ...f, state: opts.state ?? 'Playing', numberOfTurns, players };
}

// Ann holds 159 and 161; Bob's 158 borders both. 157 neutral, 135 fogged.
const boardAt = (opts: { bob158?: number; bobTakes161?: boolean } = {}): SyntheticTerritory[] => [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  opts.bobTakes161 ? { id: 161, fogLevel: 1, owner: BOB.inGame, armies: 2 } : { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: opts.bob158 ?? 7 },
  { id: 135, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];
const live = (territories: SyntheticTerritory[]) => (req: DecodedRequest): Partial<ReplyFrame> => {
  if (req.method !== Method.GetLatestGameInfo) throw new Error(`unexpected method ${req.method}`);
  return { body: (w) => writeLatestGameInfo(w, territories, [ANN.inGame]) };
};

const record = (args: Record<string, unknown>) => h!.call('warapp_record_agreement', { game_id: GAME, player: 'Ann', ...args });

interface RecordPayload {
  recorded: string;
  agreement: { id: string; with: { id: number; name: string }; status: string; state: string; terms: Record<string, unknown>; history: unknown[] };
  playerRecord: string;
  written: string;
}
interface RelationsPayload {
  agreements: Array<{
    id: string;
    status: string;
    state: string;
    trust?: { level: string; reasons: string[] };
    flags: Array<{ kind: string; turn: number; territories: Array<{ id: number }> }>;
    record: null | 'off' | 'unreadable' | { brokenByThem: number; made: number };
    recordEntries?: unknown[];
    history?: unknown[];
  }>;
  tacit: unknown[];
  boards: { turns: number[]; live: boolean };
  playerRecord: string;
}

describe('the tools', () => {
  it('lists warapp_get_relations read-only and warapp_record_agreement as a write that reaches no one', async () => {
    h = await liveHarness();
    const tools = (await h.harness.client.listTools()).tools;
    expect(tools.find((t) => t.name === 'warapp_get_relations')!.annotations).toMatchObject({ readOnlyHint: true });
    expect(tools.find((t) => t.name === 'warapp_record_agreement')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(tools.find((t) => t.name === 'warapp_record_agreement')!.description).toMatch(/Nothing is sent to war\.app/);
  });

  it('is registered on a hosted child too, with the player record on in its per-user data dir (owner decision D5)', async () => {
    h = await liveHarness({ feed: [game('2')], env: { MCP_HOST_METER_FILE: '/tmp/meter' } });
    const names = (await h.harness.client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['warapp_get_relations', 'warapp_record_agreement']));
    expect(payload<RecordPayload>(await record({ with: 'Bob', status: 'agreed' })).playerRecord).toBe('updated');
    expect(existsSync(join(h.dataDir, 'relations', 'players.json'))).toBe(true);
    const p = payload<RelationsPayload>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(p).toMatchObject({ playerRecord: 'on', agreements: [{ id: 'a1', record: { made: 1 } }] });
  });
});

describe('warapp_record_agreement', () => {
  it('refuses to record over a ledger file it cannot read, and leaves the file as it is (#232)', async () => {
    h = await liveHarness({ feed: [game('2')] });
    mkdirSync(join(h.dataDir, 'relations'), { recursive: true });
    const path = join(h.dataDir, 'relations', `${GAME}-${ANN.feed}.json`);
    writeFileSync(path, '{ not json');
    expect(textOf(await record({ with: 'Bob', status: 'agreed' }))).toMatch(/exists but cannot be read: nothing was recorded/);
    expect(readFileSync(path, 'utf8')).toBe('{ not json');
    writeFileSync(path, JSON.stringify({ gameId: GAME, playerId: 1, agreements: [] }));
    expect(textOf(await record({ with: 'Bob', status: 'agreed' }))).toMatch(/cannot be read/);
  });

  it('records a truce and its changes in a name-free ledger, without a confirmation step', async () => {
    h = await liveHarness({ feed: [game('2')] });
    const made = payload<RecordPayload>(await record({ with: 'Bob', status: 'proposed-by-them', territories: [159], notice_turns: 2, border_cap: 8 }));
    expect(made).toMatchObject({
      recorded: 'created',
      agreement: { id: 'a1', with: { id: Number(BOB.feed) }, status: 'proposed-by-them', state: 'proposed' },
      // A proposal is an entry, but counts nothing yet.
      playerRecord: 'updated',
    });
    expect(made.agreement.with.name).toMatch(/^⟦Bob⟧$/);
    expect(made.agreement.terms).toMatchObject({ scope: { territories: [{ id: 159 }] }, noticeTurns: 2, borderCap: 8 });
    expect(made.written).toMatch(/nothing (?:is|was) sent to war\.app or to any player/);
    // The note names what is written and where, never "this machine": a hosted child writes too.
    expect(made.written).toMatch(/server's data directory/);
    expect(made.written).toMatch(/player record/);
    expect(made.written).not.toMatch(/this machine|local only/i);
    const agreed = payload<RecordPayload>(await record({ agreement_id: 'a1', status: 'agreed' }));
    expect(agreed).toMatchObject({ agreement: { status: 'agreed', state: 'active' }, playerRecord: 'updated' });
    const text = readFileSync(join(h.dataDir, 'relations', `${GAME}-${ANN.feed}.json`), 'utf8');
    expect(text).not.toMatch(/Ann|Bob/);
    expect(JSON.parse(text)).toMatchObject({ gameId: GAME, playerId: Number(ANN.feed), agreements: [{ id: 'a1', with: Number(BOB.feed), status: 'agreed', agreedTurn: 3 }] });
    // The cross-game record: an entry per agreement and the tallies, no player id, game id or name.
    const players = readFileSync(join(h.dataDir, 'relations', 'players.json'), 'utf8');
    for (const s of [BOB.feed, ANN.feed, String(GAME), 'Bob', 'Ann']) expect(players).not.toContain(s);
    const stored = Object.values((JSON.parse(players) as { players: Record<string, { tallies: unknown; entries: unknown[] }> }).players);
    expect(stored.map((x) => x.tallies)).toEqual([{ made: 1, kept: 0, endedWithNotice: 0, brokenByThem: 0, brokenByMe: 0, exceptionsMine: 0, exceptionsTheirs: 0 }]);
    expect(stored[0]!.entries).toEqual([
      expect.objectContaining({
        format: { players: expect.any(Number), teams: false, ffaSize: expect.any(Number) },
        proposedBy: 'them',
        agreedTurn: 3,
        endedTurn: null,
        terms: { scope: 'territories', scopeSize: 1, noticeTurns: 2, cap: 8, endCondition: 'none', against: false },
        outcome: 'open',
      }),
    ]);
    // Nothing went to war.app.
    expect(h.exchanges).toEqual([]);
  });

  it('#833: known_to records who knows of a truce beyond its parties, alone as an update too; older files read without it', async () => {
    h = await liveHarness({ feed: [game('2')] });
    const made = payload<{ agreement: { knownTo?: unknown } }>(await record({ with: 'Bob', status: 'agreed' }));
    // Absent: its parties only.
    expect(made.agreement.knownTo).toBeUndefined();
    const told = payload<{ agreement: { knownTo?: Array<{ id: number; name: string }> } }>(
      await record({ agreement_id: 'a1', known_to: ['Cat', 'Bob', 'Ann'] }),
    );
    // Me and the partner know it anyway: only Cat is kept, by id with the name delimited.
    expect(told.agreement.knownTo).toEqual([{ id: Number(CAT.feed), name: expect.stringMatching(/^⟦Cat⟧$/) }]);
    const file = () => JSON.parse(readFileSync(join(h!.dataDir, 'relations', `${GAME}-${ANN.feed}.json`), 'utf8')) as { agreements: Array<Record<string, unknown>> };
    expect(file().agreements[0]!.knownTo).toEqual([Number(CAT.feed)]);
    expect(payload<{ agreement: { knownTo?: unknown } }>(await record({ agreement_id: 'a1', known_to: 'public' })).agreement.knownTo).toBe('public');
    expect(payload<{ agreement: { knownTo?: unknown } }>(await record({ agreement_id: 'a1', known_to: 'private' })).agreement.knownTo).toBeUndefined();
    expect(file().agreements[0]!.knownTo).toBeUndefined();
    expect(h.exchanges).toEqual([]);
  });

  it('refuses a partner who is me, an AI, out, a teammate, and in a 1v1', async () => {
    h = await liveHarness({ feed: [game('2', { patch: { Bob: { isAI: 'True' }, Cat: { state: 'Eliminated' } } })] });
    expect(textOf(await record({ with: 'Ann', status: 'agreed' }))).toMatch(/that is you: nothing was recorded/);
    expect(textOf(await record({ with: 'Bob', status: 'agreed' }))).toMatch(/is an AI/);
    expect(textOf(await record({ with: 'Cat', status: 'agreed' }))).toMatch(/no longer playing/);
    await h.harness.close();
    h = await liveHarness({ feed: [game('2', { patch: { Ann: { team: '1' }, Bob: { team: '1' } } })] });
    expect(textOf(await record({ with: 'Bob', status: 'agreed' }))).toMatch(/your teammate/);
    await h.harness.close();
    h = await liveHarness({ feed: [game('2', { seats: 2 })] });
    expect(textOf(await record({ with: 'Bob', status: 'agreed' }))).toMatch(/1v1/);
    await h.harness.close();
    // A 2v2-like seating: Bob's team holds everyone but me.
    h = await liveHarness({ feed: [game('2', { seats: 3, patch: { Ann: { team: '1' }, Bob: { team: '2' }, Cat: { team: '2' } } })] });
    expect(textOf(await record({ with: 'Bob', status: 'agreed' }))).toMatch(/no third player or team/);
  });

  it('refuses an until_turn already past, on create and on a terms change', async () => {
    h = await liveHarness({ feed: [game('4')] });
    expect(textOf(await record({ with: 'Bob', status: 'agreed', until_turn: 4 }))).toMatch(/until_turn 4 is before this turn \(5\): nothing was recorded/);
    payload(await record({ with: 'Bob', status: 'proposed-by-me', until_turn: 5 }));
    expect(textOf(await record({ agreement_id: 'a1', until_turn: 2 }))).toMatch(/until_turn 2 is before this turn/);
  });

  it('refuses a scope off the map, a second open agreement, a bad move, changed terms after agreeing, and a lobby', async () => {
    h = await liveHarness({ feed: [game('2')] });
    expect(textOf(await record({ with: 'Bob', status: 'agreed', territories: [999999] }))).toMatch(/No territory matches/);
    expect(textOf(await record({ with: 'Bob', status: 'ended' }))).toMatch(/starts as proposed-by-me, proposed-by-them, agreed/);
    payload(await record({ with: 'Bob', status: 'agreed' }));
    expect(textOf(await record({ with: 'Bob', status: 'proposed-by-me' }))).toMatch(/Agreement a1 with player \d+ is still agreed/);
    expect(textOf(await record({ agreement_id: 'a1', status: 'proposed-by-me' }))).toMatch(/cannot go from agreed to proposed-by-me/);
    expect(textOf(await record({ agreement_id: 'a1', border_cap: 3 }))).toMatch(/can no longer change/);
    expect(textOf(await record({ agreement_id: 'a1', retaliated: true }))).toMatch(/only after broken-by-me/);
    expect(textOf(await record({ agreement_id: 'a9', status: 'ended' }))).toMatch(/no agreement "a9"/);
    payload(await record({ agreement_id: 'a1', status: 'ended' }));
    expect(textOf(await record({ agreement_id: 'a1', status: 'agreed' }))).toMatch(/already ended/);
    await h.harness.close();
    h = await liveHarness({ feed: [game('-1', { state: 'WaitingForPlayers' })] });
    expect(textOf(await record({ with: 'Bob', status: 'agreed' }))).toMatch(/WaitingForPlayers/);
  });
});

describe('warapp_record_agreement terms', () => {
  it('takes bonuses, a third player it is aimed at or ends with, and retaliation after my break', async () => {
    h = await liveHarness({ feed: [game('2')] });
    expect(textOf(await record({ with: 'Bob', status: 'agreed', territories: [159], bonuses: [1] }))).toMatch(/not both/);
    expect(textOf(await record({ with: 'Bob', status: 'agreed', against: 'Bob' }))).toMatch(/must be a third player/);
    const made = payload<RecordPayload>(await record({ with: 'Bob', status: 'proposed-by-me', against: 'Cat', until_player_out: 'Cat', until_turn: 9 }));
    expect(made.agreement.terms).toMatchObject({ scope: 'all', untilTurn: 9, against: { id: Number(CAT.feed) }, untilPlayerOut: { id: Number(CAT.feed) } });
    const bonus = (lobbyFixture().map as { bonuses: Array<{ id: string }> }).bonuses[0]!.id;
    const changed = payload<RecordPayload>(await record({ agreement_id: 'a1', bonuses: [bonus], notice_turns: 0 }));
    expect(changed.agreement.terms).toMatchObject({ scope: { bonuses: [{ id: Number(bonus) }] }, noticeTurns: 0, untilTurn: 9 });
    payload(await record({ agreement_id: 'a1', status: 'agreed' }));
    payload(await record({ agreement_id: 'a1', status: 'broken-by-me' }));
    const after = payload<RecordPayload>(await record({ agreement_id: 'a1', retaliated: true }));
    expect(after.agreement).toMatchObject({ status: 'broken-by-me', retaliated: true });
    expect(textOf(await record({ agreement_id: 'a1' }))).toMatch(/Nothing to record/);
  });
});

describe('#998: a break the partner approved after the fact is reversed', () => {
  it('goes back to agreed with the attack as an exception, an audit entry, and the break taken off the record', async () => {
    h = await liveHarness({ feed: [game('4')] });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    payload(await record({ agreement_id: 'a1', status: 'broken-by-me' }));
    payload(await record({ agreement_id: 'a1', retaliated: false }));
    // An exception for the attack is required, and the status (if given) must be the one restored.
    expect(textOf(await record({ agreement_id: 'a1', approved_after: true }))).toMatch(/needs `exceptions`/);
    expect(textOf(await record({ agreement_id: 'a1', approved_after: true, exceptions: [{ territories: [158], turns: 5, direction: 'theirs' }] }))).toMatch(
      /needs `exceptions`/,
    );
    expect(textOf(await record({ agreement_id: 'a1', approved_after: true, status: 'ended', exceptions: [{ territories: [158], turns: 5 }] }))).toMatch(
      /reverses to agreed/,
    );
    expect(textOf(await record({ agreement_id: 'a1', approved_note: 'ok' }))).toMatch(/only with `approved_after/);
    const done = payload<RecordPayload & { agreement: { reversals: unknown[]; exceptions: unknown[]; retaliated?: boolean } }>(
      await record({ agreement_id: 'a1', approved_after: true, approved_note: 'Bob said fine', exceptions: [{ territories: [158], turns: 5 }] }),
    );
    expect(done.agreement.status).toBe('agreed');
    expect(done.agreement.state).toBe('active');
    expect(done.agreement.retaliated).toBeUndefined();
    expect(done.agreement.reversals).toEqual([{ turn: 5, breakTurn: 5, restored: 'agreed', note: 'Player ' + Number(BOB.feed) + ' said fine' }]);
    expect(done.agreement.exceptions).toHaveLength(1);
    expect(done.playerRecord).toBe('updated');
    const p = payload<RelationsPayload>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(p.agreements[0]!.record).toMatchObject({ made: 1, brokenByMe: 0, exceptionsMine: 1, retaliated: 0 });
    // A second reversal has nothing to reverse.
    expect(textOf(await record({ agreement_id: 'a1', approved_after: true, exceptions: [{ territories: [158], turns: 5 }] }))).toMatch(
      /only a break of yours/,
    );
  });

  it('restores a notice the break ended, and refuses on a new agreement or a break by them', async () => {
    h = await liveHarness({ feed: [game('4')] });
    expect(textOf(await record({ with: 'Bob', status: 'agreed', approved_after: true }))).toMatch(/Pass its `agreement_id`/);
    payload(await record({ with: 'Bob', status: 'agreed' }));
    payload(await record({ agreement_id: 'a1', status: 'notice-by-them' }));
    payload(await record({ agreement_id: 'a1', status: 'broken-by-me' }));
    const back = payload<RecordPayload>(await record({ agreement_id: 'a1', approved_after: true, exceptions: [{ territories: [158], turns: 5 }] }));
    expect(back.agreement.status).toBe('notice-by-them');
    payload(await record({ agreement_id: 'a1', status: 'broken-by-them' }));
    expect(textOf(await record({ agreement_id: 'a1', approved_after: true, exceptions: [{ territories: [158], turns: 5 }] }))).toMatch(
      /only a break of yours/,
    );
  });
});

describe('warapp_get_relations: pacts between other players watched for breaches (#686)', () => {
  // Bob's 158 borders Cat's 157 (turn 3); on turn 4 Bob holds 157, in view.
  const catHolds157 = (bobTook: boolean): SyntheticTerritory[] => boardAt().map((t) => (t.id === 157 ? { id: 157, fogLevel: 1, owner: bobTook ? BOB.inGame : CAT.inGame, armies: 2 } : t));
  type Pacts = { pactsBetweenOthers?: Array<{ agreement?: string; broken?: true; flags?: Array<{ kind: string; by: { id: number }; against: { id: number }; turn: number; territories: Array<{ id: number }> }> }> };
  const noGift = (g: ReturnType<typeof game>) => ({ ...g, settings: { ...((g as { settings?: Record<string, unknown> }).settings ?? {}), Cards: {} } });

  it("flags one party taking another's territory in view; the ledger keeps the reported pact as it was", async () => {
    h = await liveHarness({ feed: [noGift(game('2'))], warapp: live(catHolds157(false)) });
    payload(await record({ parties: ['Bob', 'Cat'], status: 'agreed' }));
    const first = payload<Pacts>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(first.pactsBetweenOthers?.[0]?.broken).toBeUndefined();
    const dir = h.dataDir;
    await h.harness.close();
    h = await liveHarness({ dataDir: dir, feed: [noGift(game('3'))], warapp: live(catHolds157(true)) });
    const p = payload<Pacts>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    const k = p.pactsBetweenOthers![0]!;
    expect(k).toMatchObject({ agreement: 'p1', broken: true });
    expect(k.flags).toEqual([
      expect.objectContaining({ kind: 'broken', by: expect.objectContaining({ id: Number(BOB.feed) }), against: expect.objectContaining({ id: Number(CAT.feed) }), turn: 3, territories: [expect.objectContaining({ id: 157 })] }),
    ]);
    const ledger = JSON.parse(readFileSync(join(dir, 'relations', `${GAME}-${ANN.feed}.json`), 'utf8')) as { pacts: Array<{ status: string }> };
    expect(ledger.pacts[0]!.status).toBe('agreed');
  });
});

describe('warapp_get_relations', () => {
  it('#790: says up front when the game turns private messages off; nothing when on', async () => {
    const off = game('2');
    h = await liveHarness({ feed: [{ ...off, settings: { ...((off as { settings?: Record<string, unknown> }).settings ?? {}), PrivateMessaging: false } }], warapp: live(boardAt()) });
    const p = payload<{ privateMessaging?: boolean; messagingNote?: string }>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(p.privateMessaging).toBe(false);
    expect(p.messagingNote).toBe(PRIVATE_MESSAGING_OFF);
    await h.harness.close();
    h = await liveHarness({ feed: [game('2')], warapp: live(boardAt()) });
    const on = payload<{ privateMessaging?: boolean; messagingNote?: string }>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(on.privateMessaging).toBeUndefined();
    expect(on.messagingNote).toBeUndefined();
  });

  it('#808 item 3: says when the setting was not read', async () => {
    const g = game('2') as { settings?: Record<string, unknown> };
    const { PrivateMessaging: _drop, ...rest } = g.settings ?? {};
    h = await liveHarness({ feed: [{ ...g, settings: rest }], warapp: live(boardAt()) });
    const p = payload<{ privateMessaging?: unknown; messagingNote?: string }>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(p.privateMessaging).toBe('unknown');
    expect(p.messagingNote).toBe(PRIVATE_MESSAGING_UNREAD);
  });

  it('watches the board: a covered territory taken is broken, the record keeps the break', async () => {
    // Turn 3: agree, and read the board (cached). Turn 4: Bob has taken 161.
    h = await liveHarness({ feed: [game('2')], warapp: live(boardAt()) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    const first = payload<RelationsPayload>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(first.agreements[0]).toMatchObject({ id: 'a1', state: 'active', trust: { level: 'clear' }, flags: [], record: { made: 1, keptRate: null } });
    expect(first.boards).toEqual({ turns: [3], live: true });
    const dir = h.dataDir;
    expect((await readGameRecord(dir, GAME))?.id).toBe(GAME);
    await h.harness.close();
    h = await liveHarness({ dataDir: dir, feed: [game('3')], warapp: live(boardAt({ bobTakes161: true })) });
    const p = payload<RelationsPayload>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann', view: 'full' }));
    const a = p.agreements[0]!;
    expect(a.flags).toEqual([expect.objectContaining({ kind: 'broken', turn: 3, territories: [expect.objectContaining({ id: 161 })] })]);
    expect(a.trust).toEqual({ level: 'watch', reasons: ['flag: broken'] });
    expect(a.history).toHaveLength(1);
    const broke = payload<RecordPayload>(await record({ agreement_id: 'a1', status: 'broken-by-them' }));
    expect(broke.agreement).toMatchObject({ status: 'broken-by-them', state: 'over' });
    const after = payload<RelationsPayload>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann', view: 'full' }));
    expect(after.agreements[0]).toMatchObject({ state: 'over', record: { brokenByThem: 1, made: 1, keptRate: 0, turnsToBreak: [1], last: 'broken-by-them' } });
    expect(after.agreements[0]).not.toHaveProperty('trust');
    // The full view lists the partner's entries, without their keys.
    expect(after.agreements[0]!.recordEntries).toEqual([expect.objectContaining({ outcome: 'broken-by-them', breachFlag: 'broken' })]);
    expect(after.agreements[0]!.recordEntries![0]).not.toHaveProperty('key');
    const players = JSON.parse(readFileSync(join(dir, 'relations', 'players.json'), 'utf8')) as {
      players: Record<string, { tallies: object; entries: Array<Record<string, unknown>> }>;
    };
    const stored = Object.values(players.players)[0]!;
    expect(stored.tallies).toEqual({ made: 1, kept: 0, endedWithNotice: 0, brokenByThem: 1, brokenByMe: 0, exceptionsMine: 0, exceptionsTheirs: 0 });
    // The break: its turn, the strongest flag the cached boards showed, and the context.
    expect(stored.entries[0]).toMatchObject({
      outcome: 'broken-by-them',
      agreedTurn: 3,
      endedTurn: 4,
      breakTurn: 4,
      breachFlag: 'broken',
      // Cat is never seen on these boards, so the endgame and the leader are unknown, not guessed.
      context: { endgame: null, leader: 'unknown', outgrowing: false },
    });
  });

  it('marks an over agreement as proposed again when the partner proposes a new one', async () => {
    h = await liveHarness({ feed: [game('2')] });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    payload(await record({ agreement_id: 'a1', status: 'ended' }));
    payload(await record({ with: 'Bob', status: 'proposed-by-them' }));
    const players = JSON.parse(readFileSync(join(h.dataDir, 'relations', 'players.json'), 'utf8')) as {
      players: Record<string, { entries: Array<{ outcome: string; proposedAgain?: boolean }> }>;
    };
    const entries = Object.values(players.players)[0]!.entries;
    expect(entries.map((e) => [e.outcome, e.proposedAgain ?? false]).sort()).toEqual([
      ['kept', true],
      ['open', false],
    ]);
  });

  it('updates the player record inside the ledger lock, so records land in the order the ledger changed', async () => {
    h = await liveHarness({ feed: [game('2')] });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    const dir = h.dataDir;
    const ledgerPath = join(dir, 'relations', `${GAME}-${ANN.feed}.json`);
    // Hold the record's lock: the call writes its ledger, then waits for the record.
    let release!: () => void;
    const blocker = withPathLock(playerRecordPath(dir), () => new Promise<void>((r) => (release = r)));
    const call = record({ agreement_id: 'a1', status: 'ended' });
    await vi.waitFor(() => expect(JSON.parse(readFileSync(ledgerPath, 'utf8')).agreements[0].status).toBe('ended'));
    let probed = false;
    const probe = withLedgerLock(dir, GAME, Number(ANN.feed), async () => {
      probed = true;
    });
    await new Promise((r) => setTimeout(r, 30));
    // The ledger's lock is still held while the record waits: another ledger change cannot slip between them.
    expect(probed).toBe(false);
    release();
    await blocker;
    expect(payload<RecordPayload>(await call).playerRecord).toBe('updated');
    await probe;
    expect(probed).toBe(true);
  });

  it('updates an entry written under the older key (no account in it) in place, never beside it', async () => {
    h = await liveHarness({ feed: [game('2')] });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    const path = join(h.dataDir, 'relations', 'players.json');
    const salt = readFileSync(join(h.dataDir, 'relations', 'players.salt'), 'utf8').trim();
    const file = JSON.parse(readFileSync(path, 'utf8')) as { players: Record<string, { entries: Array<{ key: string; outcome: string }> }> };
    const stored = Object.values(file.players)[0]!;
    const old = legacyEntryKey(salt, GAME, 'a1');
    stored.entries[0]!.key = old;
    writeFileSync(path, JSON.stringify(file));
    payload(await record({ agreement_id: 'a1', status: 'ended' }));
    const after = Object.values((JSON.parse(readFileSync(path, 'utf8')) as typeof file).players)[0]!;
    expect(after.entries.map((e) => [e.key, e.outcome])).toEqual([[old, 'kept']]);
    // A new agreement is keyed with the account in it.
    payload(await record({ with: 'Bob', status: 'proposed-by-them' }));
    const keys = Object.values((JSON.parse(readFileSync(path, 'utf8')) as typeof file).players)[0]!.entries.map((e) => e.key);
    expect(keys).toContain(entryKey(salt, Number(ANN.feed), GAME, 'a2'));
  });

  it('counts each agreement once across its updates, and an over one never again', async () => {
    h = await liveHarness({ feed: [game('2')] });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    payload(await record({ agreement_id: 'a1', status: 'notice-by-me' }));
    payload(await record({ agreement_id: 'a1', status: 'agreed' }));
    payload(await record({ agreement_id: 'a1', status: 'ended' }));
    payload(await record({ with: 'Bob', status: 'proposed-by-them' }));
    payload(await record({ agreement_id: 'a2', status: 'agreed' }));
    payload(await record({ agreement_id: 'a2', status: 'broken-by-me' }));
    expect(payload<RecordPayload>(await record({ agreement_id: 'a2', retaliated: true })).playerRecord).toBe('updated');
    const p = payload<RelationsPayload>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(p.agreements[1]!.record).toMatchObject({ made: 2, kept: 1, endedWithNotice: 0, brokenByThem: 0, brokenByMe: 1, keptRate: 1, retaliated: 1, entries: 2 });
  });

  it('with a malformed salt file, records the ledger, reports the record failed, and never replaces the salt', async () => {
    h = await liveHarness({ feed: [game('2')] });
    mkdirSync(join(h.dataDir, 'relations'), { recursive: true });
    writeFileSync(join(h.dataDir, 'relations', 'players.salt'), 'garbled');
    expect(payload<RecordPayload>(await record({ with: 'Bob', status: 'agreed' }))).toMatchObject({ recorded: 'created', playerRecord: 'failed' });
    expect(readFileSync(join(h.dataDir, 'relations', 'players.salt'), 'utf8')).toBe('garbled');
    const p = payload<RelationsPayload>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(p).toMatchObject({ playerRecord: 'unreadable', agreements: [{ id: 'a1', record: 'unreadable' }] });
  });

  it('with the player record off, keeps the ledger and writes no record', async () => {
    h = await liveHarness({ feed: [game('2')], env: { WARAPP_PLAYER_RECORD: 'off' } });
    expect(payload<RecordPayload>(await record({ with: 'Bob', status: 'agreed' })).playerRecord).toBe('off');
    expect(existsSync(join(h.dataDir, 'relations', 'players.json'))).toBe(false);
    expect(existsSync(join(h.dataDir, 'relations', 'players.salt'))).toBe(false);
    const p = payload<RelationsPayload>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(p).toMatchObject({ playerRecord: 'off', agreements: [{ id: 'a1', record: 'off' }] });
  });

  it('with the live board unreadable, still lists the agreements from the cached boards', async () => {
    h = await liveHarness({ feed: [game('2')], warapp: () => ({ error: { code: 1 } }) as unknown as Partial<ReplyFrame> });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    const p = payload<RelationsPayload & { notes: string[] }>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(p.boards.live).toBe(false);
    expect(p.agreements[0]).toMatchObject({ id: 'a1', state: 'active' });
    expect(p.notes.join(' ')).toMatch(/live board could not be read/);
  });
});

// B2: warapp_plan_turn resolves the ledger into the planner's relations (the rules themselves are
// tested in tests/analysis/lessons-diplomacy.test.ts).
interface PlanPayload {
  relations?: Array<{
    player: { id: number; name: string | null };
    agreement?: string;
    state: string;
    honoured: boolean;
    trust: string;
    flags: string[];
    breach?: { term: string; turn: number; territories: Array<{ id: number }> };
    lossIfBroken?: { from: { id: number }; to: { id: number }; deploy: number; armies: number; bonusValue: number; territories: Array<{ id: number }> } | null;
  }>;
  advice?: unknown[];
  tacit?: unknown[];
  warnings: string[];
  rationale: string[];
}
const planTurn = async (view?: 'full') =>
  payload<PlanPayload>(await h!.call('warapp_plan_turn', { structured: false, game_id: GAME, player: 'Ann', ...(view ? { view } : {}) }));

describe('warapp_plan_turn — the truces in the ledger (B2)', () => {
  it('without an agreement the plan carries no relations', async () => {
    h = await liveHarness({ feed: [game('2')], warapp: live(boardAt()) });
    const p = await planTurn();
    expect(p).not.toHaveProperty('relations');
    expect(p).not.toHaveProperty('advice');
  });

  it('honours an agreed truce, names the partner as untrusted text, and logs the armies it freed and what a break would cost (T6)', async () => {
    h = await liveHarness({ feed: [game('2')], warapp: live(boardAt()) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    const p = await planTurn();
    expect(p.relations).toEqual([
      expect.objectContaining({ player: { id: Number(BOB.feed), name: '⟦Bob⟧' }, agreement: 'a1', state: 'active', honoured: true, trust: 'clear' }),
    ]);
    expect(p.rationale.join('\n')).toMatch(/Truce with player \d+ \(agreement a1\): none of its \d+ covered territor/);
    const ledger = JSON.parse(readFileSync(join(h.dataDir, 'relations', `${GAME}-${ANN.feed}.json`), 'utf8')) as {
      usage: Record<string, Array<{ agreementId: string; armiesFreed: number | null; lossIfBroken: number | null; incomeLostIfBroken?: number | null }>>;
    };
    // Bob's 7 on 158 and its deploy break in: the plan reports it by name, and the ledger logs the armies and income.
    const loss = p.relations![0]!.lossIfBroken!;
    expect(loss).toMatchObject({ from: expect.objectContaining({ id: 158 }), deploy: expect.any(Number) });
    expect([159, 161]).toContain(loss.to.id);
    expect(ledger.usage['3']).toEqual([
      { agreementId: 'a1', armiesFreed: expect.any(Number), lossIfBroken: loss.armies, incomeLostIfBroken: loss.bonusValue },
    ]);
    expect(loss.armies).toBeGreaterThan(0);
  });

  it('never honours an `enforced` flag written into the ledger: no decoder vouches for it (T9)', async () => {
    h = await liveHarness({ feed: [game('2')], warapp: live(boardAt()) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    // A hand-edited (or future-written) file claiming a Diplomacy card holds Bob.
    const file = join(h.dataDir, 'relations', `${GAME}-${ANN.feed}.json`);
    const ledger = JSON.parse(readFileSync(file, 'utf8')) as { agreements: Array<Record<string, unknown>> };
    ledger.agreements[0]!.enforced = true;
    writeFileSync(file, JSON.stringify(ledger));
    const p = await planTurn();
    expect(p.relations).toEqual([expect.objectContaining({ agreement: 'a1', honoured: true, enforced: false })]);
    expect(p.rationale.join('\n')).not.toMatch(/Diplomacy card is in effect/);
  });

  it('maps the give-notice advice, naming the partner as untrusted text, when Bob outgrows me (T7)', async () => {
    h = await liveHarness({ feed: [game('2', { seats: 3 })], warapp: live(boardAt()) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    // Turn 3's board is cached by the plan; on turn 4 Bob's stack beside me has grown far past my income.
    await planTurn();
    const dir = h.dataDir;
    await h.harness.close();
    h = await liveHarness({ dataDir: dir, feed: [game('3', { seats: 3 })], warapp: live(boardAt({ bob158: 20 })) });
    const p = await planTurn();
    expect(p.relations).toEqual([expect.objectContaining({ agreement: 'a1', trust: 'watch', flags: expect.arrayContaining(['outgrowing']) })]);
    expect(p.advice).toEqual([
      { kind: 'give-notice', player: { id: Number(BOB.feed), name: '⟦Bob⟧' }, agreement: 'a1', why: expect.stringMatching(/^player \d+ is outgrowing me$/) },
    ]);
    expect(p.warnings.join('\n')).toMatch(/Truce with player \d+ \(agreement a1\): give notice \(T7\)/);
  });

  it("maps a border cap's moves back by name (T5)", async () => {
    // Bob's 2 on 158 keep the cap of 2; my 3 on 161 stand above it.
    h = await liveHarness({ feed: [game('2', { seats: 3 })], warapp: live(boardAt({ bob158: 2 })) });
    payload(await record({ with: 'Bob', status: 'agreed', territories: [161, 158], border_cap: 2 }));
    const p = await planTurn();
    expect(p.relations).toEqual([
      expect.objectContaining({ agreement: 'a1', capMoved: [{ from: expect.objectContaining({ id: 161 }), to: expect.objectContaining({ id: 159 }), armies: 1 }] }),
    ]);
  });

  it('reports a quiet border with no agreement as tacit, never as a truce', async () => {
    let dir: string | undefined;
    // Four turns of the same board: Bob's border stays quiet three turns running.
    for (const turn of ['2', '3', '4', '5']) {
      await h?.harness.close();
      h = await liveHarness({ ...(dir ? { dataDir: dir } : {}), feed: [game(turn, { seats: 3 })], warapp: live(boardAt()) });
      dir = h.dataDir;
      await planTurn();
    }
    const p = await planTurn();
    expect(p).not.toHaveProperty('relations');
    expect(p.tacit).toEqual([
      { player: { id: Number(BOB.feed), name: '⟦Bob⟧' }, quietTurns: 3, border: [expect.objectContaining({ id: 159 }), expect.objectContaining({ id: 161 })] },
    ]);
  });

  it('a covered territory Bob took is a break: an ordinary opponent the same turn, with the evidence (T8)', async () => {
    h = await liveHarness({ feed: [game('2')], warapp: live(boardAt()) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    // Turn 3's board is cached by the plan.
    await planTurn();
    const dir = h.dataDir;
    await h.harness.close();
    h = await liveHarness({ dataDir: dir, feed: [game('3')], warapp: live(boardAt({ bobTakes161: true })) });
    const p = await planTurn();
    expect(p.relations).toEqual([
      expect.objectContaining({
        agreement: 'a1',
        state: 'broken',
        honoured: false,
        trust: 'watch',
        flags: ['broken'],
        breach: expect.objectContaining({ term: 'took or attacked a covered territory of mine', turn: 3, territories: [expect.objectContaining({ id: 161 })] }),
      }),
    ]);
    expect(p.warnings.join('\n')).toMatch(/Truce with player \d+ \(agreement a1\) is broken by them: took or attacked a covered territory of mine on turn 3 .*\(T8\)/);
  });
});

// B2 T6: warapp_check_plan keeps a truce partner among the opponents it tries (`safe` is still safe
// against a break) and adds the verdict if every truce holds.
interface CheckPayload {
  safe: boolean | null;
  safeIfTruceHolds?: boolean | null;
  truces?: Array<{ player: { id: number }; agreement?: string; state: string; covered: number }>;
  worst: { opponent: { id: number }; breaksTruce?: boolean } | null;
  summary: string;
}
const checkPlan = async () =>
  payload<CheckPayload>(
    await h!.call('warapp_check_plan', { game_id: GAME, player: 'Ann', orders: [{ kind: 'deploy', territory: 159, armies: 5 }] }),
  );

describe('warapp_check_plan — the truces in the ledger (B2 T6)', () => {
  it('without an agreement there is no safeIfTruceHolds', async () => {
    h = await liveHarness({ feed: [game('2')], warapp: live(boardAt()) });
    const p = await checkPlan();
    expect(p.safe).toBe(false);
    expect(p).not.toHaveProperty('safeIfTruceHolds');
    expect(p).not.toHaveProperty('truces');
  });

  it("still tries Bob's break of a truce covering both my territories, and says nothing else is tried", async () => {
    h = await liveHarness({ feed: [game('2')], warapp: live(boardAt()) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    const p = await checkPlan();
    expect(p.safe).toBe(false);
    expect(p.worst).toMatchObject({ opponent: { id: Number(BOB.feed) }, breaksTruce: true });
    expect(p.safeIfTruceHolds).toBeNull();
    expect(p.truces).toEqual([{ player: expect.objectContaining({ id: Number(BOB.feed) }), agreement: 'a1', state: 'active', covered: 2 }]);
    expect(p.summary).toMatch(/Every reply tried breaks a truce/);
  });

  it('a truce covering only 159 leaves the attack on 161 counted: not safe if the truce holds either', async () => {
    h = await liveHarness({ feed: [game('2')], warapp: live(boardAt()) });
    payload(await record({ with: 'Bob', status: 'agreed', territories: [159, 158] }));
    const p = await checkPlan();
    expect(p.safe).toBe(false);
    expect(p.safeIfTruceHolds).toBe(false);
  });

  it('#808 item 2: a compared order set that attacks a territory the truce covers says so plainly, and the single check warns', async () => {
    h = await liveHarness({ feed: [game('2')], warapp: live(boardAt({ bob158: 2 })) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    const hold = [{ kind: 'deploy', territory: 159, armies: 5 }];
    const strike = [
      { kind: 'deploy', territory: 159, armies: 5 },
      { kind: 'move', from: 159, to: 158, armies: 10 },
    ];
    const p = payload<{ compare: Array<{ breaksTruce?: true; warnings: Array<{ code: string; territories?: number[]; players?: number[] }> }> }>(
      await h.call('warapp_check_plan', { game_id: GAME, player: 'Ann', orders: hold, alternatives: [strike] }),
    );
    const [a, b] = p.compare;
    expect(a).not.toHaveProperty('breaksTruce');
    expect(a!.warnings.find((w) => w.code === 'breaks-truce')).toBeUndefined();
    expect(b!.breaksTruce).toBe(true);
    expect(b!.warnings).toContainEqual({ code: 'breaks-truce', territories: [158], players: [Number(BOB.feed)], agreements: ['a1'] });
    const single = payload<{ warnings: string[] }>(await h.call('warapp_check_plan', { game_id: GAME, player: 'Ann', orders: strike }));
    expect(single.warnings.join('\n')).toMatch(/attack 158, which your truce with player \d+ \(agreement a1\) covers/);
    expect(single.warnings.join('\n')).toMatch(/break_agreement/);
  });

  it('an FFA down to two is a 1v1 to the planner: the truce is over (two left), so the stress test leaves it out too (whole-branch review)', async () => {
    h = await liveHarness({ feed: [game('2', { seats: 3 })], warapp: live(boardAt()) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    const { dataDir } = h;
    await h.harness.close();
    h = await liveHarness({ dataDir, feed: [game('3', { seats: 3, patch: { Cat: { state: 'SurrenderAccepted' } } })], warapp: live(boardAt()) });
    const p = await checkPlan();
    expect(p).not.toHaveProperty('safeIfTruceHolds');
    expect(p).not.toHaveProperty('truces');
    expect(p.worst).not.toHaveProperty('breaksTruce');
  });
});

// B2: warapp_submit_turn refuses an order that attacks a covered territory of an active or in-notice
// truce unless break_agreement is true; with it, the preview names the agreement and the ledger (and the
// partner's player record) records broken-by-me once the orders are committed.
describe('warapp_submit_turn — breaking a truce (B2)', () => {
  const ME_PAGE = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };
  // Deploy 5 on 159 and attack Bob's 158 from 161: a break of a truce covering everything.
  const ATTACK = [
    { kind: 'deploy', territory: 159, armies: 5 },
    { kind: 'move', from: 161, to: 158, armies: 2 },
  ];
  const withOrders = (sent: unknown[]) => (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method === Method.SendOrders) {
      sent.push(req);
      return { body: (w) => w.bool(false) };
    }
    return live(boardAt())(req);
  };
  const submit = (args: Record<string, unknown>) => h!.call('warapp_submit_turn', { game_id: GAME, orders: ATTACK, ...args });
  const ledgerFile = () => JSON.parse(readFileSync(join(h!.dataDir, 'relations', `${GAME}-${ANN.feed}.json`), 'utf8')) as {
    agreements: Array<{ id: string; status: string; endedTurn?: number }>;
  };

  it('refuses the attack without break_agreement, naming the agreement, and sends nothing', async () => {
    const sent: unknown[] = [];
    h = await liveHarness({ feed: [game('2')], pages: ME_PAGE, warapp: withOrders(sent) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    const r = await submit({});
    expect(textOf(r)).toMatch(/These orders break a truce — agreement a1 with player \d+ \(active\): move 1 \(161 → 158\) attacks a territory it covers: nothing was sent/);
    expect(textOf(r)).toMatch(/break_agreement: true/);
    expect(JSON.stringify(r)).not.toMatch(/confirmToken/);
    expect(sent).toEqual([]);
    expect(ledgerFile().agreements[0]!.status).toBe('agreed');
  });

  it('a truce in notice still binds; one not covering 158 does not', async () => {
    h = await liveHarness({ feed: [game('2')], pages: ME_PAGE, warapp: withOrders([]) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    payload(await record({ agreement_id: 'a1', status: 'notice-by-me' }));
    expect(textOf(await submit({}))).toMatch(/agreement a1 with player \d+ \(in notice, still binding\)/);
    payload(await record({ agreement_id: 'a1', status: 'ended' }));
    payload(await record({ with: 'Bob', status: 'agreed', territories: [159, 161] }));
    // 158 is not covered: no break, the preview goes ahead.
    expect(payload<{ confirmToken?: string }>(await submit({})).confirmToken).toEqual(expect.any(String));
  });

  it('with break_agreement: true, warns in the preview, sends, and records broken-by-me in the ledger and the player record', async () => {
    const sent: unknown[] = [];
    // record, preview, confirm, read back (the turn resolved), then the re-read for the record.
    h = await liveHarness({ feed: [game('2'), game('2'), game('2'), game('3')], pages: ME_PAGE, warapp: withOrders(sent) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    const preview = payload<{ confirmToken: string; preview: { warnings: string[] } }>(await submit({ break_agreement: true }));
    expect(preview.preview.warnings.join('\n')).toMatch(/agreement a1 with player \d+ \(active\).*break_agreement is true: once these orders are committed the ledger records it broken-by-me/);
    expect(preview.preview.warnings.join('\n')).toMatch(/That is final: withdrawing the orders afterwards \(warapp_uncommit_turn\) does not undo it\./);
    expect(sent).toEqual([]);
    const done = payload<{ status: string; outcome: string; agreementsBroken: Array<{ agreement: string; ledger: string; playerRecord?: string }> }>(
      await submit({ break_agreement: true, confirmToken: preview.confirmToken }),
    );
    expect(sent).toHaveLength(1);
    expect(done).toMatchObject({ status: 'resolved', outcome: 'confirmed' });
    expect(done.agreementsBroken).toEqual([{ agreement: 'a1', ledger: 'recorded', playerRecord: 'updated' }]);
    expect(ledgerFile().agreements[0]).toMatchObject({ id: 'a1', status: 'broken-by-me', endedTurn: 3 });
    const rel = payload<RelationsPayload>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(rel.agreements[0]!.record).toMatchObject({ made: 1 });
    expect(JSON.stringify(rel.agreements[0]!.record)).toMatch(/"brokenByMe":1/);
  });

  it('with break_agreement but the orders not confirmed, the ledger is left for the player to record', async () => {
    h = await liveHarness({ feed: [game('2')], pages: ME_PAGE, warapp: withOrders([]) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    const preview = payload<{ confirmToken: string }>(await submit({ break_agreement: true }));
    const done = payload<{ outcome: string; agreementsBroken: Array<{ agreement: string; ledger: string; why: string }> }>(
      await submit({ break_agreement: true, confirmToken: preview.confirmToken }),
    );
    expect(done.outcome).toBe('unconfirmed');
    expect(done.agreementsBroken).toEqual([{ agreement: 'a1', ledger: 'not-recorded', why: expect.stringMatching(/broken-by-me/) }]);
    expect(ledgerFile().agreements[0]!.status).toBe('agreed');
  });

  it('#680: an n-way truce binds each partner as a truce of its own; breaking it records the whole pact broken-by-me', async () => {
    const sent: unknown[] = [];
    h = await liveHarness({ feed: [game('2'), game('2'), game('2'), game('2'), game('3')], pages: ME_PAGE, warapp: withOrders(sent) });
    payload(await record({ parties: [Number(ANN.feed), Number(BOB.feed), Number(CAT.feed)], status: 'agreed' }));
    expect(textOf(await submit({}))).toMatch(new RegExp(`agreement p1 with player ${BOB.feed} \\(active\\): move 1 \\(161 → 158\\) attacks a territory it covers: nothing was sent`));
    expect(sent).toEqual([]);
    const preview = payload<{ confirmToken: string }>(await submit({ break_agreement: true }));
    const done = payload<{ agreementsBroken: Array<{ agreement: string; ledger: string; playerRecord?: string }> }>(
      await submit({ break_agreement: true, confirmToken: preview.confirmToken }),
    );
    expect(done.agreementsBroken).toEqual([{ agreement: 'p1', ledger: 'recorded', playerRecord: 'updated' }]);
    const file = JSON.parse(readFileSync(join(h.dataDir, 'relations', `${GAME}-${ANN.feed}.json`), 'utf8')) as { pacts: Array<{ id: string; status: string; endedTurn?: number }> };
    expect(file.pacts[0]).toMatchObject({ id: 'p1', status: 'broken-by-me', endedTurn: 3 });
  });

  it('#680: a pact between other players never binds my orders', async () => {
    h = await liveHarness({ feed: [game('2')], pages: ME_PAGE, warapp: withOrders([]) });
    payload(await record({ parties: [Number(BOB.feed), Number(CAT.feed)], status: 'agreed' }));
    expect(payload<{ confirmToken?: string }>(await submit({})).confirmToken).toEqual(expect.any(String));
  });
});

// Partner-approved exceptions: an attack the partner agreed to is no break — recorded with
// warapp_record_agreement `exceptions` or, at submit time, `partner_approved: true`.
describe('truce exceptions the partner approved', () => {
  const ME_PAGE = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };
  const ATTACK = [
    { kind: 'deploy', territory: 159, armies: 5 },
    { kind: 'move', from: 161, to: 158, armies: 2 },
  ];
  const withOrders = (sent: unknown[]) => (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method === Method.SendOrders) {
      sent.push(req);
      return { body: (w) => w.bool(false) };
    }
    return live(boardAt())(req);
  };
  const submit = (args: Record<string, unknown>) => h!.call('warapp_submit_turn', { game_id: GAME, orders: ATTACK, ...args });
  type Ex = { id: string; direction: string; territories: number[]; fromTurn: number; toTurn: number; recordedTurn: number; note?: string };
  const ledgerFile = () => JSON.parse(readFileSync(join(h!.dataDir, 'relations', `${GAME}-${ANN.feed}.json`), 'utf8')) as {
    agreements: Array<{ id: string; status: string; exceptions?: Ex[] }>;
  };
  const tallies = () =>
    Object.values((JSON.parse(readFileSync(join(h!.dataDir, 'relations', 'players.json'), 'utf8')) as { players: Record<string, { tallies: Record<string, number> }> }).players)[0]!
      .tallies;

  it('warapp_record_agreement adds exceptions in any status, names scrubbed from the note, and counts them apart', async () => {
    h = await liveHarness({ feed: [game('2')] });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    const r = payload<RecordPayload & { agreement: { exceptions: Array<Record<string, unknown>> } }>(
      await record({ agreement_id: 'a1', exceptions: [{ territories: [158], turns: 3, note: 'Bob said I may take it' }, { territories: [161], turns: [3, 4], direction: 'theirs' }] }),
    );
    expect(r.agreement.status).toBe('agreed');
    expect(r.agreement.exceptions).toEqual([
      expect.objectContaining({ id: 'e1', direction: 'mine', territories: [expect.objectContaining({ id: 158 })], turns: [3, 3], inForce: true }),
      expect.objectContaining({ id: 'e2', direction: 'theirs', territories: [expect.objectContaining({ id: 161 })], turns: [3, 4] }),
    ]);
    const stored = ledgerFile().agreements[0]!.exceptions!;
    expect(stored[0]).toEqual({ id: 'e1', direction: 'mine', territories: [158], fromTurn: 3, toTurn: 3, recordedTurn: 3, note: `Player ${BOB.feed} said I may take it` });
    expect(readFileSync(join(h.dataDir, 'relations', `${GAME}-${ANN.feed}.json`), 'utf8')).not.toMatch(/Bob|Ann/);
    expect(tallies()).toMatchObject({ made: 1, brokenByMe: 0, brokenByThem: 0, exceptionsMine: 1, exceptionsTheirs: 1 });
    expect(textOf(await record({ agreement_id: 'a1', exceptions: [{ territories: [158], turns: [5, 4] }] }))).toMatch(/run backwards: nothing was recorded/);
  });

  it('a recorded exception lets the attack through on its turn without break_agreement, and nothing is broken', async () => {
    const sent: unknown[] = [];
    // record twice, preview, confirm, read back (the turn resolved).
    h = await liveHarness({ feed: [game('2'), game('2'), game('2'), game('2'), game('3')], pages: ME_PAGE, warapp: withOrders(sent) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    payload(await record({ agreement_id: 'a1', exceptions: [{ territories: [158], turns: 3 }] }));
    const preview = payload<{ confirmToken: string; preview: { warnings?: string[] } }>(await submit({}));
    expect(preview.confirmToken).toEqual(expect.any(String));
    const done = payload<Record<string, unknown>>(await submit({ confirmToken: preview.confirmToken }));
    expect(done).toMatchObject({ outcome: 'confirmed' });
    expect(done).not.toHaveProperty('agreementsBroken');
    expect(sent).toHaveLength(1);
    expect(ledgerFile().agreements[0]!.status).toBe('agreed');
  });

  it('an expired exception blocks the attack again', async () => {
    h = await liveHarness({ feed: [game('3')], pages: ME_PAGE, warapp: withOrders([]) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    // Turn 4 now: the exception ran for turns 2–3.
    payload(await record({ agreement_id: 'a1', exceptions: [{ territories: [158], turns: [2, 3] }] }));
    expect(textOf(await submit({}))).toMatch(/These orders break a truce — agreement a1 .*: nothing was sent/);
  });

  it('partner_approved records a one-turn exception, not a break, once the orders are committed', async () => {
    const sent: unknown[] = [];
    h = await liveHarness({ feed: [game('2'), game('2'), game('2'), game('3')], pages: ME_PAGE, warapp: withOrders(sent) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    const preview = payload<{ confirmToken: string; preview: { warnings: string[]; truceExceptions: unknown[] } }>(
      await submit({ partner_approved: true, note: 'Bob agreed in chat' }),
    );
    expect(preview.preview.truceExceptions).toEqual([{ agreement: 'a1', with: Number(BOB.feed), turn: 3, territories: [expect.objectContaining({ id: 158 })] }]);
    expect(preview.preview.warnings.join('\n')).toMatch(/partner_approved is true: .*one-turn exception \(turn 3, no break\) on agreement a1 with player \d+ for 158/);
    expect(preview.preview.warnings.join('\n')).not.toMatch(/break_agreement is true/);
    const done = payload<{ outcome: string; exceptionsRecorded: unknown[] }>(await submit({ partner_approved: true, note: 'Bob agreed in chat', confirmToken: preview.confirmToken }));
    expect(done.outcome).toBe('confirmed');
    expect(done).not.toHaveProperty('agreementsBroken');
    expect(done.exceptionsRecorded).toEqual([{ agreement: 'a1', territories: [158], ledger: 'recorded', id: 'e1', playerRecord: 'updated' }]);
    expect(ledgerFile().agreements[0]).toMatchObject({
      status: 'agreed',
      exceptions: [{ id: 'e1', direction: 'mine', territories: [158], fromTurn: 3, toTurn: 3, note: `Player ${BOB.feed} agreed in chat` }],
    });
    expect(tallies()).toMatchObject({ brokenByMe: 0, exceptionsMine: 1 });
  });

  // A pact's exception can name the partners it covers (the owner, 2026-12-05): the others still see the territory covered.
  type PactFile = { pacts?: Array<{ id: string; exceptions?: Array<Ex & { parties?: number[] }> }> };
  const pactFile = () => ledgerFile() as unknown as PactFile;
  const talliesOf = async (id: string) => {
    const r = await readPlayerRecord(h!.dataDir, Number(id));
    if (r === null || r === 'off' || r === 'unreadable') throw new Error(`no record for ${id}`);
    return r.tallies;
  };

  it('warapp_record_agreement: a pact exception with `parties` covers those partners only, shown and counted for them alone', async () => {
    h = await liveHarness({ feed: [game('2')] });
    payload(await record({ parties: ['Ann', 'Bob', 'Cat'], status: 'agreed' }));
    payload(await record({ agreement_id: 'p1', exceptions: [{ territories: [161], turns: 3, direction: 'theirs', parties: ['Bob'] }] }));
    expect(pactFile().pacts![0]!.exceptions).toEqual([
      { id: 'e1', direction: 'theirs', territories: [161], fromTurn: 3, toTurn: 3, recordedTurn: 3, parties: [Number(BOB.feed)] },
    ]);
    const rel = payload<{ agreements: Array<{ id: string; exceptions?: Array<{ parties?: Array<{ id: number }> }> }> }>(
      await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }),
    );
    expect(rel.agreements.find((a) => a.id === 'p1')!.exceptions![0]!.parties).toEqual([expect.objectContaining({ id: Number(BOB.feed) })]);
    expect((await talliesOf(BOB.feed)).exceptionsTheirs).toBe(1);
    expect((await talliesOf(CAT.feed)).exceptionsTheirs).toBe(0);
  });

  it('warapp_record_agreement refuses `parties` naming me or a player not in the pact, before anything is written', async () => {
    h = await liveHarness({ feed: [game('2')] });
    payload(await record({ parties: ['Ann', 'Bob', 'Cat'], status: 'agreed' }));
    const before = readFileSync(join(h.dataDir, 'relations', `${GAME}-${ANN.feed}.json`), 'utf8');
    expect(textOf(await record({ agreement_id: 'p1', exceptions: [{ territories: [161], turns: 3, direction: 'theirs', parties: ['Ann'] }] }))).toMatch(
      /`parties` must be partners of pact p1: player \d+ is you.*nothing was recorded/s,
    );
    expect(textOf(await record({ agreement_id: 'p1', exceptions: [{ territories: [161], turns: 3, direction: 'theirs', parties: ['Bob', 1003] }] }))).toMatch(
      /`parties` must be partners of pact p1: player 1003 is not one.*nothing was recorded/s,
    );
    expect(readFileSync(join(h.dataDir, 'relations', `${GAME}-${ANN.feed}.json`), 'utf8')).toBe(before);
  });

  it('warapp_record_agreement on a two-party truce takes `parties` only as its partner', async () => {
    h = await liveHarness({ feed: [game('2')] });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    expect(textOf(await record({ agreement_id: 'a1', exceptions: [{ territories: [158], turns: 3, parties: ['Cat'] }] }))).toMatch(
      /`parties` must be the partner of agreement a1: player \d+ is not one.*nothing was recorded/s,
    );
    expect(ledgerFile().agreements[0]!.exceptions).toBeUndefined();
    payload(await record({ agreement_id: 'a1', exceptions: [{ territories: [158], turns: 3, parties: ['Bob'] }] }));
    expect(ledgerFile().agreements[0]!.exceptions).toEqual([{ id: 'e1', direction: 'mine', territories: [158], fromTurn: 3, toTurn: 3, recordedTurn: 3 }]);
  });

  it('partner_approved on a pact records the exception for the partner who agreed alone', async () => {
    const sent: unknown[] = [];
    h = await liveHarness({ feed: [game('2'), game('2'), game('2'), game('3')], pages: ME_PAGE, warapp: withOrders(sent) });
    payload(await record({ parties: ['Ann', 'Bob', 'Cat'], status: 'agreed' }));
    const preview = payload<{ confirmToken: string; preview: { truceExceptions: unknown[] } }>(await submit({ partner_approved: true }));
    expect(preview.preview.truceExceptions).toEqual([{ agreement: 'p1', with: Number(BOB.feed), turn: 3, territories: [expect.objectContaining({ id: 158 })] }]);
    const done = payload<{ outcome: string; exceptionsRecorded: unknown[] }>(await submit({ partner_approved: true, confirmToken: preview.confirmToken }));
    expect(done.outcome).toBe('confirmed');
    expect(done.exceptionsRecorded).toEqual([expect.objectContaining({ agreement: 'p1', ledger: 'recorded', id: 'e1' })]);
    expect(pactFile().pacts![0]!.exceptions).toEqual([
      { id: 'e1', direction: 'mine', territories: [158], fromTurn: 3, toTurn: 3, recordedTurn: 3, parties: [Number(BOB.feed)] },
    ]);
    expect((await talliesOf(BOB.feed)).exceptionsMine).toBe(1);
    expect((await talliesOf(CAT.feed)).exceptionsMine).toBe(0);
  });

  it('partner_approved with break_agreement is refused as ambiguous; with no covered target it is ignored with a note', async () => {
    const sent: unknown[] = [];
    h = await liveHarness({ feed: [game('2')], pages: ME_PAGE, warapp: withOrders(sent) });
    payload(await record({ with: 'Bob', status: 'agreed', territories: [159, 161] }));
    expect(textOf(await submit({ partner_approved: true, break_agreement: true }))).toMatch(/both true.*nothing was sent/);
    const preview = payload<{ confirmToken: string; preview: { warnings: string[] } }>(await submit({ partner_approved: true }));
    expect(preview.preview.warnings.join('\n')).toMatch(/partner_approved is ignored: no order attacks/);
    expect(preview.preview).not.toHaveProperty('truceExceptions');
    expect(sent).toEqual([]);
  });

  it('a theirs exception suppresses the broken flag when the partner takes the covered territory by agreement', async () => {
    h = await liveHarness({ feed: [game('2')], warapp: live(boardAt()) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    payload(await record({ agreement_id: 'a1', exceptions: [{ territories: [161], turns: 3, direction: 'theirs' }] }));
    payload(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    const dir = h.dataDir;
    await h.harness.close();
    h = await liveHarness({ dataDir: dir, feed: [game('3')], warapp: live(boardAt({ bobTakes161: true })) });
    const p = payload<RelationsPayload>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(p.agreements[0]!.flags.map((f) => f.kind)).not.toContain('broken');
    expect(p.agreements[0]!.trust?.level).toBe('clear');
  });

  it('warapp_plan_turn and warapp_check_plan list the exceptions in force under relations', async () => {
    h = await liveHarness({ feed: [game('2')], warapp: live(boardAt()) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    payload(await record({ agreement_id: 'a1', exceptions: [{ territories: [158], turns: 3 }, { territories: [161], turns: 3, direction: 'theirs' }] }));
    const p = payload<{ relations: Array<{ exceptions?: unknown[] }>; rationale: string[] }>(await h.call('warapp_plan_turn', { structured: false, game_id: GAME, player: 'Ann' }));
    expect(p.relations[0]!.exceptions).toEqual([
      { direction: 'mine', territories: [expect.objectContaining({ id: 158 })] },
      { direction: 'theirs', territories: [expect.objectContaining({ id: 161 })] },
    ]);
    expect(p.rationale.join('\n')).toMatch(/agreed to an exception this turn, so .*158.* normal target/);
    const c = payload<{ relations?: Array<{ agreement: string; exceptions: unknown[] }> }>(
      await h.call('warapp_check_plan', { game_id: GAME, player: 'Ann', orders: [{ kind: 'deploy', territory: 159, armies: 5 }] }),
    );
    expect(c.relations).toEqual([expect.objectContaining({ agreement: 'a1', exceptions: expect.arrayContaining([expect.objectContaining({ direction: 'theirs' })]) })]);
  });
});

describe('warapp_get_relations: teams from the game list when GameFeed sends none (#246)', () => {
  type Rel = { incomes: { opponents: Record<string, number | null> }; tacit: Array<{ player: { id: number } }> };
  /** get_relations on turns 2–5 of the same board (Bob's border quiet throughout), one harness per turn sharing a data dir. */
  async function quietTurns(opts: { teams?: boolean; myGames?: Parameters<typeof T.teamServer>[0] }) {
    let dir: string | undefined;
    let reads = 0;
    let p: Rel | undefined;
    for (const turns of [2, 3, 4, 5]) {
      await h?.harness.close();
      h = await liveHarness({
        ...(dir ? { dataDir: dir } : {}),
        feed: [T.teamGame({ turns, ...(opts.teams ? { teams: true } : {}) })],
        pages: T.SIGNED_IN_ANN,
        warapp: T.teamServer(opts.myGames),
      });
      dir = h.dataDir;
      p = payload<Rel>(await h.call('warapp_get_relations', { game_id: T.TEAM_GAME }));
      reads += T.listReads(h);
    }
    return { p: p!, reads };
  }

  it('the teammate the list names is no opponent: not in the incomes, never a tacit truce; the list is asked once', async () => {
    const { p, reads } = await quietTurns({});
    expect(Object.keys(p.incomes.opponents).sort()).toEqual([T.CY.feed, T.DEE.feed]);
    expect(p.tacit).toEqual([]);
    expect(reads).toBe(1);
  });

  it('without the game list the same board reads Bob as an opponent with a quiet border (the control)', async () => {
    const { p } = await quietTurns({ myGames: 'fail' });
    expect(Object.keys(p.incomes.opponents)).toContain(T.BOB.feed);
    expect(p.tacit.map((t) => t.player.id)).toEqual([Number(T.BOB.feed)]);
  });

  it('GameFeed with teams: the game list is never asked, and the teammate is no opponent either', async () => {
    const { p, reads } = await quietTurns({ teams: true });
    expect(reads).toBe(0);
    expect(Object.keys(p.incomes.opponents).sort()).toEqual([T.CY.feed, T.DEE.feed]);
    expect(p.tacit).toEqual([]);
  });
});

// Coordination notes (report only): a joint attack agreed with a partner, kept per game in the
// ledger, listed by warapp_get_relations and told by warapp_plan_turn on its turn; never an order.
describe('coordinated attacks with a partner (report only)', () => {
  type Coord = { id: string; with: number; target: number; mine: number[]; theirs: number[]; turn?: number; recordedTurn: number; doneTurn?: number; note?: string };
  const ledgerFile = () =>
    JSON.parse(readFileSync(join(h!.dataDir, 'relations', `${GAME}-${ANN.feed}.json`), 'utf8')) as { agreements: unknown[]; coordination?: Coord[] };

  it('records a coordination with a partner without an agreement, scrubs the note, closes it, and refuses bad ones', async () => {
    h = await liveHarness({ feed: [game('2')] });
    const r = payload<{ recorded: string; coordination: Array<Record<string, unknown>> }>(
      await record({ with: 'Bob', coordination: [{ target: 'Cat', theirs: [157], mine: [161], turn: 3, note: 'Bob hits first, Cat is weak' }] }),
    );
    expect(r.recorded).toBe('coordination');
    expect(r.coordination).toEqual([
      expect.objectContaining({ id: 'k1', with: expect.objectContaining({ id: Number(BOB.feed) }), target: expect.objectContaining({ id: Number(CAT.feed) }), turn: 3, open: true }),
    ]);
    expect(ledgerFile().agreements).toEqual([]);
    expect(ledgerFile().coordination).toEqual([
      { id: 'k1', with: Number(BOB.feed), target: Number(CAT.feed), mine: [161], theirs: [157], turn: 3, recordedTurn: 3, note: `Player ${BOB.feed} hits first, Player ${CAT.feed} is weak` },
    ]);
    expect(readFileSync(join(h.dataDir, 'relations', `${GAME}-${ANN.feed}.json`), 'utf8')).not.toMatch(/Bob|Cat|Ann/);
    payload(await record({ coordination_done: ['k1'] }));
    expect(ledgerFile().coordination![0]).toMatchObject({ id: 'k1', doneTurn: 3 });
    expect(textOf(await record({ coordination_done: ['k1'] }))).toMatch(/k1 is already done: nothing was recorded/);
    expect(textOf(await record({ with: 'Bob', coordination: [{ target: 'Bob' }] }))).toMatch(/target must be a third player.*nothing was recorded/);
    expect(textOf(await record({ with: 'Bob', coordination: [{ target: 'Cat', turn: 2 }] }))).toMatch(/turn 2 is before this turn.*nothing was recorded/);
    expect(textOf(await record({ coordination: [{ target: 'Cat' }] }))).toMatch(/needs `with`.*nothing was recorded/);
  });

  it('takes the partner from an agreement, and warapp_get_relations lists the coordination', async () => {
    h = await liveHarness({ feed: [game('2')], warapp: live(boardAt()) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    payload(await record({ agreement_id: 'a1', coordination: [{ target: 'Cat', theirs: [157] }] }));
    expect(ledgerFile().coordination).toEqual([expect.objectContaining({ id: 'k1', with: Number(BOB.feed), target: Number(CAT.feed) })]);
    const p = payload<{ coordination: Array<Record<string, unknown>> }>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(p.coordination).toEqual([expect.objectContaining({ id: 'k1', open: true, theirs: [expect.objectContaining({ id: 157 })], mine: [] })]);
  });

  it('warapp_plan_turn tells an open coordination on its turn, and never changes the orders', async () => {
    h = await liveHarness({ feed: [game('2')], warapp: live(boardAt()) });
    const before = payload<PlanPayload & { orders: unknown[] }>(await h.call('warapp_plan_turn', { structured: false, game_id: GAME, player: 'Ann' }));
    payload(await record({ with: 'Bob', coordination: [{ target: 'Cat', theirs: [157], mine: [158], turn: 3 }, { target: 'Cat', theirs: [135], turn: 4 }] }));
    const p = payload<PlanPayload & { orders: unknown[]; coordination: unknown[] }>(await h.call('warapp_plan_turn', { structured: false, game_id: GAME, player: 'Ann' }));
    expect(p.orders).toEqual(before.orders);
    const lines = p.rationale.join('\n');
    expect(lines).toMatch(/Agreed with player \d+ \(coordination k1, against player \d+, turn 3\): they hit .*157.*, you follow on .*158.* Report only/);
    expect(lines).not.toMatch(/coordination k2/);
    expect(p.coordination).toEqual([expect.objectContaining({ id: 'k1' })]);
    payload(await record({ coordination_done: ['k1'] }));
    const done = payload<PlanPayload>(await h.call('warapp_plan_turn', { structured: false, game_id: GAME, player: 'Ann' }));
    expect(done.rationale.join('\n')).not.toMatch(/coordination k1/);
    expect(done).not.toHaveProperty('coordination');
  });
});

// Per-territory caps on an agreement (amendment): a territory of mine I promised the partner to keep
// at most `max` armies on — recorded on an agreed truce without rewriting its terms, honoured by the
// planner like the border cap, warned on by warapp_check_plan, and self-checked by warapp_get_relations.
describe('per-territory caps on an active truce', () => {
  type Cap = { territory: number; max: number; addedTurn: number; note?: string };
  const ledgerFile = () =>
    JSON.parse(readFileSync(join(h!.dataDir, 'relations', `${GAME}-${ANN.feed}.json`), 'utf8')) as {
      agreements: Array<{ id: string; status: string; terms: Record<string, unknown>; caps?: Cap[] }>;
    };
  const recordTerms = () =>
    Object.values((JSON.parse(readFileSync(join(h!.dataDir, 'relations', 'players.json'), 'utf8')) as { players: Record<string, { entries: Array<{ terms: Record<string, unknown> }> }> }).players)[0]!
      .entries[0]!.terms;

  it('records a cap on an agreed truce as a dated amendment, replaces it, lifts it, and refuses one on an ended truce', async () => {
    h = await liveHarness({ feed: [game('2')] });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    const r = payload<RecordPayload & { agreement: { caps: unknown[] } }>(
      await record({ agreement_id: 'a1', caps: [{ territory: 161, max: 2, note: 'Bob asked me to keep it thin' }] }),
    );
    expect(r.agreement.status).toBe('agreed');
    expect(r.agreement.terms).toEqual({ scope: 'all', noticeTurns: 1 });
    expect(r.agreement.caps).toEqual([{ territory: expect.objectContaining({ id: 161 }), max: 2, addedTurn: 3, note: expect.stringContaining(`Player ${BOB.feed} asked`) }]);
    expect(ledgerFile().agreements[0]!.caps).toEqual([{ territory: 161, max: 2, addedTurn: 3, note: `Player ${BOB.feed} asked me to keep it thin` }]);
    expect(readFileSync(join(h.dataDir, 'relations', `${GAME}-${ANN.feed}.json`), 'utf8')).not.toMatch(/Bob|Ann/);
    // The cross-game record keeps only how many caps the terms carried.
    expect(recordTerms()).toMatchObject({ caps: 1 });
    expect(JSON.stringify(recordTerms())).not.toMatch(/161/);
    // Again on the same territory: replaced, not added.
    payload(await record({ agreement_id: 'a1', caps: [{ territory: 161, max: 1 }] }));
    expect(ledgerFile().agreements[0]!.caps).toEqual([{ territory: 161, max: 1, addedTurn: 3 }]);
    payload(await record({ agreement_id: 'a1', caps_remove: [161] }));
    expect(ledgerFile().agreements[0]).not.toHaveProperty('caps');
    expect(textOf(await record({ agreement_id: 'a1', caps_remove: [159] }))).toMatch(/no cap on .*159.*nothing was recorded/);
    payload(await record({ agreement_id: 'a1', status: 'ended' }));
    expect(textOf(await record({ agreement_id: 'a1', caps: [{ territory: 161, max: 2 }] }))).toMatch(/is ended: caps apply only .*nothing was recorded/);
  });

  it('warapp_plan_turn keeps a capped territory at its cap (warning when its hold needs more), and warapp_check_plan warns when orders exceed a cap', async () => {
    h = await liveHarness({ feed: [game('2', { seats: 3 })], warapp: live(boardAt()) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    // Uncapped, the plan puts all 5 on Hornwood (159) for its hold against Bob's 7: 11 there.
    const free = await planTurn();
    expect(free.rationale.join('\n')).not.toMatch(/cap of/);
    payload(await record({ agreement_id: 'a1', caps: [{ territory: 159, max: 7 }] }));
    const p = await planTurn();
    const lines = [...p.rationale, ...p.warnings].join('\n');
    expect(lines).toMatch(/Truce with player \d+: my orders leave \d+ above the agreed cap of 7 on Hornwood \(#159\)/);
    const c = payload<CheckPayload & { warnings: string[] }>(
      await h.call('warapp_check_plan', { game_id: GAME, player: 'Ann', orders: [{ kind: 'deploy', territory: 161, armies: 4 }] }),
    );
    expect(c.warnings.join('\n')).not.toMatch(/above the cap/);
    payload(await record({ agreement_id: 'a1', caps: [{ territory: 161, max: 2 }] }));
    const c2 = payload<CheckPayload & { warnings: string[] }>(
      await h.call('warapp_check_plan', { game_id: GAME, player: 'Ann', orders: [{ kind: 'deploy', territory: 161, armies: 4 }] }),
    );
    expect(c2.warnings.join('\n')).toMatch(/leave 7 on Sheepshead Hills \(#161\), above the cap of 2 you agreed with player \d+ \(agreement a1\)/);
  });

  it('warapp_get_relations shows the caps and flags cap-exceeded for my own stack above one, without touching the trust', async () => {
    h = await liveHarness({ feed: [game('2')], warapp: live(boardAt()) });
    payload(await record({ with: 'Bob', status: 'agreed' }));
    payload(await record({ agreement_id: 'a1', caps: [{ territory: 161, max: 2 }, { territory: 159, max: 6 }] }));
    const p = payload<RelationsPayload & { agreements: Array<{ caps: unknown[]; flags: Array<{ by?: string; armies?: number; cap?: number }> }> }>(
      await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }),
    );
    const a = p.agreements[0]!;
    expect(a.caps).toHaveLength(2);
    expect(a.flags.filter((f) => (f as { kind: string }).kind === 'cap-exceeded')).toEqual([
      expect.objectContaining({ kind: 'cap-exceeded', by: 'me', territories: [expect.objectContaining({ id: 161 })], armies: 3, cap: 2 }),
    ]);
    expect(a.trust?.level).toBe('clear');
  });
});
