import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { recordOutlook } from '../src/outlook-log.js';
import { readDecisionLog } from '../src/decision-log.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await h?.harness.close();
  h = undefined;
});

// Synthetic account: GameFeed id wraps the in-game id in check digits.
const ME = { feed: '3312345644' };
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ME.feed}</p>` };
const GAME_ID = 4001;

interface FeedPlayer {
  id: string;
  name: string;
  state: string;
  isAI?: string;
  humanTurnedIntoAI?: string;
  hasCommittedOrders?: string;
}

const me = (state = 'Playing'): FeedPlayer => ({ id: ME.feed, name: 'Me', state });
const opp = (n: number, state = 'Playing'): FeedPlayer => ({ id: String(1000 + n), name: `Opponent ${n}`, state });

/**
 * A GameFeed game `GAME_ID` named `name` in `state` with `players`; `settings` override the
 * lobby fixture's (whose surrender is instant). Everyone has committed unless a player says not,
 * so no one is close to a boot.
 */
function feedGame(
  players: FeedPlayer[],
  state = 'Playing',
  name = 'Synthetic Duel',
  settings: Record<string, unknown> = {},
): Record<string, unknown> {
  const f = lobbyFixture();
  const template = (f.players as Array<Record<string, string>>)[0]!;
  return {
    ...f,
    id: String(GAME_ID),
    name,
    state,
    numberOfTurns: '5',
    settings: { ...(f.settings as Record<string, unknown>), ...settings },
    players: players.map((p) => ({ ...template, hasCommittedOrders: 'True', ...p })),
  };
}
/** Surrender needs the others' acceptance. */
const VOTE = { InstantSurrender: false };

const DUEL = [me(), opp(1)];
const THREE = [me(), opp(1), opp(2)];

interface Sent {
  gameId: number;
  surrender: boolean;
  trailing: boolean;
  left: number;
}

function surrenderServer(reply: Partial<ReplyFrame> = { body: (w) => w.bool(false) }) {
  const sent: Sent[] = [];
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method !== Method.Surrender) throw new Error(`unexpected method ${req.method}`);
    const r = req.body;
    sent.push({ gameId: r.int32(), surrender: r.bool(), trailing: r.bool(), left: r.remaining });
    return reply;
  };
  return { sent, warapp };
}

/**
 * GameFeed answers: the preview's plan, the confirmed call's plan, then the
 * post-send re-read (the last repeating).
 */
async function harness(feed: unknown[], warapp?: (req: DecodedRequest) => Partial<ReplyFrame>) {
  return liveHarness({ pages: SIGNED_IN, feed, ...(warapp ? { warapp } : {}) });
}

async function confirmed(args: Record<string, unknown>) {
  const preview = payload(await h!.call('warapp_surrender', args));
  expect(preview.confirmToken).toEqual(expect.any(String));
  return h!.call('warapp_surrender', { ...args, confirmToken: preview.confirmToken });
}

describe('warapp_surrender', () => {
  it('previews an unmistakable warning and sends nothing until confirmed', async () => {
    const s = surrenderServer();
    h = await harness([feedGame(DUEL)], s.warapp);
    const preview = payload(await h.call('warapp_surrender', { game_id: GAME_ID }));
    const text = JSON.stringify(preview);
    // The sentences name the game by id; its name is only in the delimited `game.name` field.
    expect(text).toContain(`This ENDS your game ${GAME_ID}`);
    expect(text).toContain('"name":"⟦Synthetic Duel⟧"');
    expect(text).toMatch(/you lose it and cannot rejoin/);
    expect(s.sent).toEqual([]);
  });

  it('surrenders a 1v1 on confirm and reports surrendered from GameFeed', async () => {
    const s = surrenderServer();
    const after = feedGame([me('SurrenderAccepted'), opp(1, 'Won')], 'Finished');
    h = await harness([feedGame(DUEL), feedGame(DUEL), after], s.warapp);
    const p = payload(await confirmed({ game_id: GAME_ID }));
    expect(s.sent).toEqual([{ gameId: GAME_ID, surrender: true, trailing: false, left: 0 }]);
    expect(p).toMatchObject({ status: 'surrendered', game: { id: GAME_ID, name: 'Synthetic Duel' } });
    expect(p.outcome).toBe('confirmed');
  });

  it('#437: logs my confirmed surrender in the decision log once, with my income, the strongest opponent and the outlook then', async () => {
    const s = surrenderServer();
    const after = feedGame([me('SurrenderAccepted'), opp(1, 'Won')], 'Finished');
    h = await harness([feedGame(DUEL), feedGame(DUEL), after], s.warapp);
    const evidence = {
      incomes: { mine: 8, theirs: 21, playerId: 1001, source: 'tracked' as const },
      opponents: [{ playerId: 1001, income: 21, source: 'tracked' as const, coverage: 0.6, thin: false }],
      thin: false,
    };
    await recordOutlook(h.dataDir, GAME_ID, Number(ME.feed), {
      state: 'losing',
      heldTurns: 3,
      k: 3,
      threshold: 2.4,
      basis: 'Losing for 3 turns running.',
      turns: [{ turn: 5, mine: 10, strongest: { playerId: 1001, low: 40, high: 40 }, ratio: { low: 0.25, high: 0.25 }, changed: 1, state: 'losing', evidence }],
      evidence,
    });
    expect(payload(await confirmed({ game_id: GAME_ID })).status).toBe('surrendered');
    const log = (await readDecisionLog(h.dataDir, GAME_ID))!;
    const mine = log.events!.filter((e) => e.kind === 'my-surrender');
    expect(mine).toEqual([
      {
        turn: 6,
        kind: 'my-surrender',
        detail: { status: 'surrendered', income: 8, strongest: { player: 1001, income: 21, source: 'tracked', thin: false }, outlook: 'losing', outlookTurn: 5 },
        at: expect.any(String),
      },
    ]);
    // The read back also shows my seat's change.
    expect(log.events!.some((e) => e.kind === 'surrender-accepted' && e.player === Number(ME.feed))).toBe(true);
  });

  it('reports a 3-player surrender as pending the others\' acceptance when the setting asks for it, not surrendered', async () => {
    const s = surrenderServer();
    h = await harness([feedGame(THREE, 'Playing', 'Synthetic Duel', VOTE)], s.warapp);
    const p = payload(await confirmed({ game_id: GAME_ID }));
    expect(s.sent).toHaveLength(1);
    expect(p.status).toBe('pending');
    expect(p.outcome).toBe('accepted');
    expect(String(p.message)).toMatch(/accept/i);
  });

  it('reports unchanged when GameFeed still shows a 1v1 being played', async () => {
    const s = surrenderServer();
    h = await harness([feedGame(DUEL)], s.warapp);
    const p = payload(await confirmed({ game_id: GAME_ID }));
    expect(s.sent).toHaveLength(1);
    expect(p.status).toBe('unchanged');
    expect(p.outcome).toBe('unconfirmed');
    expect(String(p.warning)).toMatch(/warapp_get_game/);
  });

  it('refuses a finished game without sending', async () => {
    const s = surrenderServer();
    h = await harness([feedGame([me('Won'), opp(1, 'Eliminated')], 'Finished')], s.warapp);
    const res = await h.call('warapp_surrender', { game_id: GAME_ID });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/already over/i);
    expect(s.sent).toEqual([]);
  });

  it('refuses a lobby: a game that has not started has nothing to surrender (#130)', async () => {
    const s = surrenderServer();
    h = await harness([feedGame(DUEL, 'WaitingForPlayers')], s.warapp);
    for (const undo of [false, true]) {
      const res = await h.call('warapp_surrender', { game_id: GAME_ID, undo });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatch(/has not started/);
    }
    expect(s.sent).toEqual([]);
  });

  it('refuses a game the signed-in account is not playing in', async () => {
    const s = surrenderServer();
    h = await harness([feedGame([opp(1), opp(2)])], s.warapp);
    const res = await h.call('warapp_surrender', { game_id: GAME_ID });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/signed-in war\.app account is not a player in game/i);
    expect(s.sent).toEqual([]);
  });

  it('refuses a game the account has already left (eliminated)', async () => {
    h = await harness([feedGame([me('Eliminated'), opp(1), opp(2)])]);
    const res = await h.call('warapp_surrender', { game_id: GAME_ID });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/no longer playing.*Eliminated/i);
  });

  it.each([
    [4, /game is over/i],
    [7, /no longer in the game/i],
    [230, /no longer in the game/i],
  ])('war.app error %i is mapped to a clear message', async (code, wording) => {
    const s = surrenderServer({ error: { code, message: 'nope' } });
    h = await harness([feedGame(DUEL)], s.warapp);
    const res = await confirmed({ game_id: GAME_ID });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(wording);
    expect(textOf(res)).toContain(`war.app error ${code}`);
  });

  it('an unanswered surrender is reported as unknown, never as safe to resend', async () => {
    h = await harness([feedGame(DUEL)], () => ({ msgNum: 999 }));
    const p = payload(await confirmed({ game_id: GAME_ID }));
    expect(p.status).toBe('unknown');
    expect(p.outcome).toBe('unknown');
    expect(String(p.warning)).toMatch(/warapp_get_game/);
    expect(String(p.warning)).not.toMatch(/try again|resend|retry/i);
  });

  describe('undo', () => {
    it('previews taking back the pending surrender, then sends surrender=false', async () => {
      const s = surrenderServer();
      h = await harness([feedGame(THREE, 'Playing', 'Synthetic Brawl', VOTE)], s.warapp);
      const preview = payload(await h.call('warapp_surrender', { game_id: GAME_ID, undo: true }));
      const text = JSON.stringify(preview);
      expect(text).toContain(`take back your pending surrender in game ${GAME_ID}`);
      expect(text).toContain('"name":"⟦Synthetic Brawl⟧"');
      expect(text).not.toContain('ENDS');
      expect(s.sent).toEqual([]);
      const p = payload(await h.call('warapp_surrender', { game_id: GAME_ID, undo: true, confirmToken: preview.confirmToken }));
      expect(s.sent).toEqual([{ gameId: GAME_ID, surrender: false, trailing: false, left: 0 }]);
      // #130: GameFeed shows no pending surrender, so "still playing" cannot prove one was taken back.
      expect(p.status).toBe('still_playing');
      expect(p.outcome).toBe('accepted');
      expect(String(p.message)).toMatch(/no pending-surrender state/);
    });

    it('reports surrendered when the others accepted before the take-back landed', async () => {
      const s = surrenderServer();
      const after = feedGame([me('SurrenderAccepted'), opp(1), opp(2)], 'Playing', 'Synthetic Duel', VOTE);
      const three = feedGame(THREE, 'Playing', 'Synthetic Duel', VOTE);
      h = await harness([three, three, after], s.warapp);
      const p = payload(await confirmed({ game_id: GAME_ID, undo: true }));
      expect(p.status).toBe('surrendered');
      expect(p.outcome).toBe('confirmed');
    });

    it('refuses when GameFeed shows the surrender already accepted', async () => {
      h = await harness([feedGame([me('SurrenderAccepted'), opp(1), opp(2)])]);
      const res = await h.call('warapp_surrender', { game_id: GAME_ID, undo: true });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatch(/already accepted/i);
    });

    it('refuses in a two-player game, where a surrender is never pending', async () => {
      const s = surrenderServer();
      h = await harness([feedGame(DUEL)], s.warapp);
      const res = await h.call('warapp_surrender', { game_id: GAME_ID, undo: true });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatch(/no pending surrender/i);
      expect(s.sent).toEqual([]);
    });
  });

  describe('the settings and the outlook (#178)', () => {
    it('reads acceptance from the setting, not the player count: an instant surrender in a 3-player game ends it at once', async () => {
      const s = surrenderServer();
      h = await harness([feedGame(THREE)], s.warapp);
      const preview = payload(await h.call('warapp_surrender', { game_id: GAME_ID }));
      const v = preview.preview as Record<string, unknown>;
      expect(v.acceptance).toMatchObject({ needed: false, from: 'setting' });
      expect(JSON.stringify(preview)).not.toMatch(/others must accept/);
      const p = payload(await h.call('warapp_surrender', { game_id: GAME_ID, confirmToken: preview.confirmToken }));
      // Still Playing after an instant surrender is not a pending one.
      expect(p.status).toBe('unchanged');
      expect(p.outcome).toBe('unconfirmed');
    });

    it('refuses to take back an instant surrender in any game, which is never pending', async () => {
      h = await harness([feedGame(THREE)]);
      const res = await h.call('warapp_surrender', { game_id: GAME_ID, undo: true });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatch(/no pending surrender.*instant/i);
    });

    it('allows pending and undo in a two-player game when the setting says surrender is not instant (UNVERIFIED that it waits)', async () => {
      const s = surrenderServer();
      h = await harness([feedGame(DUEL, 'Playing', 'Synthetic Duel', VOTE)], s.warapp);
      const preview = payload(await h.call('warapp_surrender', { game_id: GAME_ID }));
      const v = preview.preview as Record<string, unknown>;
      expect(v.acceptance).toMatchObject({ needed: true, from: 'setting' });
      expect(String((v.acceptance as { note: string }).note)).toMatch(/UNVERIFIED/);
      const p = payload(await h.call('warapp_surrender', { game_id: GAME_ID, confirmToken: preview.confirmToken }));
      expect(p.status).toBe('pending');
      expect(p.outcome).toBe('accepted');
      const undo = payload(await h.call('warapp_surrender', { game_id: GAME_ID, undo: true }));
      expect(undo.confirmToken).toEqual(expect.any(String));
    });

    it('reads the game with its settings, which carry InstantSurrender (#228: the preview never asked for them)', async () => {
      // GameFeed sends the settings only with GetSettings=true; the setting came as the string "Instant".
      h = await harness([feedGame(THREE, 'Playing', 'Synthetic Duel', { InstantSurrender: 'Instant' })]);
      const preview = payload(await h.call('warapp_surrender', { game_id: GAME_ID }));
      const feedCalls = h.calls.filter((c) => c.url.includes('/API/GameFeed'));
      expect(feedCalls).toHaveLength(1);
      expect(feedCalls[0]!.url).toContain('GetSettings=true');
      expect((preview.preview as Record<string, unknown>).acceptance).toMatchObject({ needed: false, from: 'setting' });
    });

    it('with the setting unread and more than two players, says acceptance MAY be needed (unknown), not that it is', async () => {
      h = await harness([feedGame(THREE, 'Playing', 'Synthetic Duel', { InstantSurrender: 'Mystery' })]);
      const preview = payload(await h.call('warapp_surrender', { game_id: GAME_ID }));
      const v = preview.preview as Record<string, unknown>;
      expect(v.acceptance).toMatchObject({ needed: null, from: 'player count' });
      expect(String((v.acceptance as { note: string }).note)).toMatch(/could not be read/);
      expect(String((v.acceptance as { note: string }).note)).toMatch(/MAY have to accept/);
      expect(String(v.note)).toMatch(/may have to accept .* \(unknown\)/);
      expect(JSON.stringify(preview)).not.toMatch(/others must accept/);
    });

    it('with the setting unread, the result reading stays: still playing after the send reads pending, and undo is allowed', async () => {
      const s = surrenderServer();
      const unread = feedGame(THREE, 'Playing', 'Synthetic Duel', { InstantSurrender: 'Mystery' });
      h = await harness([unread], s.warapp);
      const p = payload(await confirmed({ game_id: GAME_ID }));
      expect(p.status).toBe('pending');
      expect(String(p.message)).toMatch(/may ask for acceptance/);
      const undo = payload(await h.call('warapp_surrender', { game_id: GAME_ID, undo: true }));
      expect(undo.confirmToken).toEqual(expect.any(String));
    });

    it('says what my land becomes and which opponents are AIs', async () => {
      h = await harness([
        feedGame([me(), { ...opp(1), isAI: 'True' }, opp(2)], 'Playing', 'Synthetic Duel', { SurrenderedPlayersTurnIntoAIs: true }),
      ]);
      const preview = payload(await h.call('warapp_surrender', { game_id: GAME_ID, ai_takes_seat_ok: true }));
      const v = preview.preview as Record<string, unknown>;
      expect(v.surrenderBecomes).toBe('AI');
      expect(v.aiOpponents).toEqual([{ id: 1001, name: '⟦Opponent 1⟧' }]);
      await h.harness.close();
      h = await harness([feedGame(DUEL)]);
      const plain = payload(await h.call('warapp_surrender', { game_id: GAME_ID })).preview as Record<string, unknown>;
      expect(plain.surrenderBecomes).toBe('neutral');
      expect(plain.aiOpponents).toEqual([]);
    });

    it('shows the outlook warapp_plan_turn last logged, with its basis, or says there is none', async () => {
      h = await harness([feedGame(DUEL)]);
      const none = payload(await h.call('warapp_surrender', { game_id: GAME_ID })).preview as Record<string, unknown>;
      expect(String((none.outlook as { note: string }).note)).toMatch(/warapp_plan_turn/);
      await recordOutlook(h.dataDir, GAME_ID, Number(ME.feed), {
        state: 'losing',
        heldTurns: 3,
        k: 3,
        threshold: 2.4,
        basis: 'Losing for 3 turns running.',
        turns: [{ turn: 5, mine: 10, strongest: { playerId: 1001, low: 40, high: 40 }, ratio: { low: 0.25, high: 0.25 }, changed: 1, state: 'losing' }],
      });
      const p = payload(await h.call('warapp_surrender', { game_id: GAME_ID })).preview as Record<string, unknown>;
      expect(p.outlook).toMatchObject({ turn: 5, state: 'losing', basis: 'Losing for 3 turns running.' });
    });

    it('#304: shows beside the logged state the incomes compared and each opponent\'s frontier read, thin evidence named', async () => {
      h = await harness([feedGame(DUEL)]);
      const evidence = {
        incomes: { mine: 8, theirs: 6, playerId: 1001, source: 'tracked' as const },
        opponents: [{ playerId: 1001, income: 6, source: 'tracked' as const, coverage: 0.25, thin: true }],
        thin: true,
      };
      await recordOutlook(h.dataDir, GAME_ID, Number(ME.feed), {
        state: 'even',
        heldTurns: 3,
        k: 3,
        threshold: 2.4,
        basis: 'Even for 3 turns running.',
        turns: [{ turn: 5, mine: 30, strongest: { playerId: 1001, low: 20, high: 50 }, ratio: { low: 0.6, high: 1.5 }, changed: 0, state: 'even', evidence }],
        evidence,
      });
      const p = payload(await h.call('warapp_surrender', { game_id: GAME_ID })).preview as Record<string, unknown>;
      expect(p.outlook).toMatchObject({ state: 'even', evidence });
    });

    it('lists opponents close to a boot, what their seat becomes, and that lastTurnTime is unverified', async () => {
      h = await harness([feedGame([me(), { ...opp(1), hasCommittedOrders: 'False' }, opp(2)])]);
      const preview = payload(await h.call('warapp_surrender', { game_id: GAME_ID }));
      const v = preview.preview as Record<string, unknown>;
      const l = v.leavers as { players: Array<Record<string, unknown>>; unverified: string };
      // Absolute times only: a minute count from the clock would change the hashed preview before the confirm.
      expect(l.players).toEqual([
        { id: 1001, name: '⟦Opponent 1⟧', becomes: 'neutral', basis: 'lastTurnTime', autoBootAt: '2026-01-03T00:00:00.000Z', directBootAt: '2026-01-03T00:00:00.000Z' },
      ]);
      expect(l).toMatchObject({ turnStartedAt: '2026-01-01T00:00:00.000Z' });
      expect(l.unverified).toMatch(/lastTurnTime/);
    });

    it('keeps the preview identical across the clock, so a confirm 90 s after it still surrenders (leaver in the window)', async () => {
      const s = surrenderServer();
      const stalled = [me(), { ...opp(1), hasCommittedOrders: 'False' }, opp(2)];
      const after = feedGame([me('SurrenderAccepted'), opp(1), opp(2)], 'Playing');
      h = await harness([feedGame(stalled), feedGame(stalled), feedGame(stalled), after], s.warapp);
      const t0 = Date.parse('2026-01-02T12:00:00Z');
      const clock = vi.spyOn(Date, 'now').mockReturnValue(t0);
      const first = payload(await h.call('warapp_surrender', { game_id: GAME_ID }));
      clock.mockReturnValue(t0 + 90_000);
      const second = payload(await h.call('warapp_surrender', { game_id: GAME_ID }));
      expect(second.preview).toEqual(first.preview);
      expect((first.preview as Record<string, unknown>).leavers).toBeDefined();
      const p = payload(await h.call('warapp_surrender', { game_id: GAME_ID, confirmToken: first.confirmToken }));
      expect(s.sent).toHaveLength(1);
      expect(p).toMatchObject({ status: 'surrendered', outcome: 'confirmed' });
    });
  });
});

// #1113 (owner rule 2026-12-17): never surrender when it is known an AI will take my place.
describe('warapp_surrender where an AI takes the seat (#1113)', () => {
  const AI = { SurrenderedPlayersTurnIntoAIs: true, TimesCanComeBackFromAI: 1 };
  const UNREPORTED = { SurrenderedPlayersTurnIntoAIs: null, TimesCanComeBackFromAI: null };
  const game = (settings: Record<string, unknown>, state = 'Playing', players = DUEL) => feedGame(players, state, 'Synthetic Duel', settings);
  const viewOf = (p: Record<string, unknown>) => p.preview as Record<string, unknown>;

  it('refuses without the override: no preview, no token, nothing sent, the returns allowed named', async () => {
    const s = surrenderServer();
    h = await harness([game(AI)], s.warapp);
    const res = await h.call('warapp_surrender', { game_id: GAME_ID });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/an AI takes this seat when you surrender/i);
    expect(textOf(res)).toMatch(/1 return from AI/);
    expect(textOf(res)).toMatch(/ai_takes_seat_ok/);
    expect(textOf(res)).not.toMatch(/confirmToken/);
    const no = await h.call('warapp_surrender', { game_id: GAME_ID, ai_takes_seat_ok: false });
    expect(no.isError).toBe(true);
    expect(s.sent).toEqual([]);
  });

  it('goes through with the override: the preview says an AI plays on, and the seat handed over reads surrendered', async () => {
    const s = surrenderServer();
    const after = game(AI, 'Playing', [{ ...me(), humanTurnedIntoAI: 'True' }, opp(1)]);
    h = await harness([game(AI), game(AI), after], s.warapp);
    const args = { game_id: GAME_ID, ai_takes_seat_ok: true };
    const preview = payload(await h.call('warapp_surrender', args));
    const v = viewOf(preview);
    expect(v).toMatchObject({ surrenderBecomes: 'AI', yourLandBecomes: 'AI', returnsFromAI: 1 });
    expect(String(v.warning)).toMatch(/AI takes this seat.*1 return from AI/);
    expect(String(v.warning)).not.toMatch(/cannot rejoin/);
    const p = payload(await h.call('warapp_surrender', { ...args, confirmToken: preview.confirmToken }));
    expect(s.sent).toEqual([{ gameId: GAME_ID, surrender: true, trailing: false, left: 0 }]);
    expect(p).toMatchObject({ status: 'surrendered', outcome: 'confirmed', seatPlayedBy: 'AI' });
  });

  it('a token minted with the override does not confirm a call without it', async () => {
    const s = surrenderServer();
    h = await harness([game(AI)], s.warapp);
    const preview = payload(await h.call('warapp_surrender', { game_id: GAME_ID, ai_takes_seat_ok: true }));
    const res = await h.call('warapp_surrender', { game_id: GAME_ID, confirmToken: preview.confirmToken });
    expect(res.isError).toBe(true);
    expect(s.sent).toEqual([]);
  });

  it('with the setting off the override changes nothing, and the returns allowed are still named', async () => {
    h = await harness([game({ SurrenderedPlayersTurnIntoAIs: false, TimesCanComeBackFromAI: 2 })], surrenderServer().warapp);
    const v = viewOf(payload(await h.call('warapp_surrender', { game_id: GAME_ID })));
    expect(v).toMatchObject({ surrenderBecomes: 'neutral', yourLandBecomes: 'neutral', returnsFromAI: 2, warning: `This ENDS your game ${GAME_ID} — you lose it and cannot rejoin.` });
  });

  it('a setting GameFeed does not give is unknown, never neutral, and said in the warning', async () => {
    h = await harness([game(UNREPORTED)], surrenderServer().warapp);
    const v = viewOf(payload(await h.call('warapp_surrender', { game_id: GAME_ID })));
    // The old name keeps its old unread value, so a caller that reads it is not broken.
    expect(v).toMatchObject({ surrenderBecomes: 'unknown', yourLandBecomes: null, returnsFromAI: 'unknown' });
    expect(String(v.warning)).toMatch(/not reported.*AI may take this seat/);
  });

  it('taking a pending surrender back needs no override', async () => {
    const s = surrenderServer();
    h = await harness([game({ ...AI, ...VOTE }, 'Playing', THREE)], s.warapp);
    expect(payload(await confirmed({ game_id: GAME_ID, undo: true })).status).toBe('still_playing');
    expect(s.sent).toHaveLength(1);
  });

  describe('checked again just before sending', () => {
    it.each([
      ['a game still being picked, whose host can change the setting', game({ SurrenderedPlayersTurnIntoAIs: false }, 'DistributingTerritories'), game(AI, 'DistributingTerritories')],
      ['a setting not reported at the preview', game(UNREPORTED), game(AI)],
    ])('refuses when an AI now takes the seat: %s', async (_why, first, then) => {
      const s = surrenderServer();
      // The preview's plan, the confirmed call's plan, then execute's own read.
      h = await harness([first, first, then], s.warapp);
      const res = await confirmed({ game_id: GAME_ID });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatch(/an AI takes this seat when you surrender/i);
      expect(s.sent).toEqual([]);
    });

    it('a game being played whose setting was read is not read again', async () => {
      const s = surrenderServer();
      h = await harness([game({}), game({}), feedGame([me('SurrenderAccepted'), opp(1, 'Won')], 'Finished')], s.warapp);
      expect(payload(await confirmed({ game_id: GAME_ID })).status).toBe('surrendered');
      // Two plans and the read-back.
      expect(h.calls).toHaveLength(3);
    });

    it('sends nothing when that read fails', async () => {
      const s = surrenderServer();
      h = await harness([game(UNREPORTED), game(UNREPORTED), { error: 'ServerGameKeyNotFound' }], s.warapp);
      const res = await confirmed({ game_id: GAME_ID });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatch(/nothing was sent/);
      expect(s.sent).toEqual([]);
    });
  });
});
