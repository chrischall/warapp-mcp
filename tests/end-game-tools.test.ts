// #630–#632: warapp_team_surrender, warapp_vote_to_end and warapp_boot_player, against a synthetic war.app
// (the game details through the chat bundle, GameFeed through the fixture). Nothing here reaches war.app.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DecodedRequest, ReplyFrame, Writer } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { directBootBlock } from '../src/tools/boot-player.js';
import { untrustedText } from '../src/tools/common.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeGameDetailsAndChat, type SyntheticSeat } from './protocol/chat-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
// Synthetic GameFeed ids: the in-game id wrapped in two check digits each end.
const ME = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const CAT = { feed: '5512121233', inGame: 121212 };
const DAN = { feed: '6634343455', inGame: 343434 };
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ME.feed}</p>` };

interface FeedPlayer {
  id: string;
  name: string;
  state?: string;
  hasCommittedOrders?: string;
  isAI?: string;
  humanTurnedIntoAI?: string;
}

function feedGame(players: FeedPlayer[], opts: { state?: string; settings?: Record<string, unknown>; lastTurnTime?: string } = {}) {
  const f = lobbyFixture();
  const template = (f.players as Array<Record<string, string>>)[0]!;
  return {
    ...f,
    id: String(GAME),
    name: 'Synthetic Brawl',
    state: opts.state ?? 'Playing',
    numberOfTurns: '5',
    ...(opts.lastTurnTime ? { lastTurnTime: opts.lastTurnTime } : {}),
    settings: { ...(f.settings as Record<string, unknown>), ...opts.settings },
    players: players.map((p) => ({ ...template, hasCommittedOrders: 'True', state: 'Playing', ...p })),
  };
}
const me: FeedPlayer = { id: ME.feed, name: 'Me' };
const bob: FeedPlayer = { id: BOB.feed, name: 'Bob' };
const cat: FeedPlayer = { id: CAT.feed, name: 'Cat' };
const dan: FeedPlayer = { id: DAN.feed, name: 'Dan' };
const FOUR = [me, bob, cat, dan];

/** war.app: the game details (the n-th GameRefresh answered by `details[n]`, the last repeating) and the write. */
function server(opts: {
  details: Array<{ seats: SyntheticSeat[] | null; endVotes?: number[] }>;
  method: number;
  reply?: Partial<ReplyFrame>;
  read: (req: DecodedRequest) => unknown;
}) {
  const sent: unknown[] = [];
  let refreshes = 0;
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method === Method.GameRefresh) {
      const d = opts.details[Math.min(refreshes++, opts.details.length - 1)]!;
      return { body: (w: Writer) => writeGameDetailsAndChat(w, null, d.seats, d.endVotes ? { endVotes: d.endVotes } : {}) };
    }
    if (req.method === opts.method) {
      sent.push(opts.read(req));
      return opts.reply ?? { body: (w: Writer) => w.bool(false) };
    }
    throw new Error(`unexpected method ${req.method}`);
  };
  return { sent, warapp };
}

async function confirmed(tool: string, args: Record<string, unknown>) {
  const preview = payload(await h!.call(tool, args));
  expect(preview.confirmToken, JSON.stringify(preview)).toEqual(expect.any(String));
  return h!.call(tool, { ...args, confirmToken: preview.confirmToken });
}
const previewOf = (p: Record<string, any>) => p.preview ?? p;

// ---------- #630 ----------

const readTeam = (req: DecodedRequest) => {
  const r = req.body;
  return { gameId: r.int32(), action: r.u8(), left: r.remaining };
};
// Me and Cat on team 0, Bob and Dan on team 1.
const team = (votes: { me?: number; cat?: number } = {}): SyntheticSeat[] => [
  { id: ME.inGame, team: 0, teamVote: votes.me ?? 0 },
  { id: BOB.inGame, team: 1 },
  { id: CAT.inGame, team: 0, teamVote: votes.cat ?? 0 },
  { id: DAN.inGame, team: 1 },
];

describe('warapp_team_surrender (#630)', () => {
  it('previews a proposal with what it does, sends nothing until confirmed, then sends the golden action and reads it back', async () => {
    const s = server({ details: [{ seats: team() }, { seats: team() }, { seats: team({ me: 1 }) }], method: Method.TeamSurrender, read: readTeam });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(FOUR)], warapp: s.warapp });
    const pv = payload<Record<string, any>>(await h.call('warapp_team_surrender', { game_id: GAME, action: 'propose' }));
    const preview = previewOf(pv);
    expect(preview.warning).toMatch(/whole team surrenders .* none of you can rejoin/);
    expect(preview.vote.team).toEqual([
      { player: Number(ME.feed), inGameId: ME.inGame, name: untrustedText('Me') },
      { player: Number(CAT.feed), inGameId: CAT.inGame, name: untrustedText('Cat') },
    ]);
    expect(preview.vote.open).toBe(false);
    expect(preview.unverified).toMatch(/not yet verified live/);
    expect(s.sent).toEqual([]);
    const p = payload(await h.call('warapp_team_surrender', { game_id: GAME, action: 'propose', confirmToken: pv.confirmToken }));
    expect(s.sent).toEqual([{ gameId: GAME, action: 0, left: 0 }]);
    expect(p).toMatchObject({ status: 'proposed', outcome: 'confirmed' });
  });

  it('accepts a teammate\'s proposal, saying it is the last vote, and reads the yes back', async () => {
    const s = server({ details: [{ seats: team({ cat: 1 }) }, { seats: team({ cat: 1 }) }, { seats: team({ cat: 1, me: 2 }) }], method: Method.TeamSurrender, read: readTeam });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(FOUR)], warapp: s.warapp });
    const pv = payload<Record<string, any>>(await h.call('warapp_team_surrender', { game_id: GAME, action: 'accept' }));
    expect(previewOf(pv).warning).toMatch(/yours is the last vote: your whole team surrenders now/);
    expect(previewOf(pv).vote.proposer).toEqual({ player: Number(CAT.feed), inGameId: CAT.inGame, name: untrustedText('Cat') });
    // A preview's sentences name players by id only.
    expect(previewOf(pv).warning).not.toMatch(/Cat/);
    const p = payload(await h.call('warapp_team_surrender', { game_id: GAME, action: 'accept', confirmToken: pv.confirmToken }));
    expect(s.sent).toEqual([{ gameId: GAME, action: 1, left: 0 }]);
    expect(p).toMatchObject({ status: 'accepted', outcome: 'confirmed' });
  });

  it('reports surrendered once GameFeed shows my seat SurrenderAccepted', async () => {
    const s = server({ details: [{ seats: team({ cat: 1 }) }], method: Method.TeamSurrender, read: readTeam });
    const after = feedGame([{ ...me, state: 'SurrenderAccepted' }, bob, { ...cat, state: 'SurrenderAccepted' }, dan]);
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(FOUR), feedGame(FOUR), after], warapp: s.warapp });
    const p = payload(await confirmed('warapp_team_surrender', { game_id: GAME, action: 'accept' }));
    expect(p).toMatchObject({ status: 'surrendered', outcome: 'confirmed' });
  });

  it('declines and withdraws, read back as the proposal gone', async () => {
    let s = server({ details: [{ seats: team({ cat: 1 }) }, { seats: team({ cat: 1 }) }, { seats: team({ me: 3 }) }], method: Method.TeamSurrender, read: readTeam });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(FOUR)], warapp: s.warapp });
    expect(payload(await confirmed('warapp_team_surrender', { game_id: GAME, action: 'decline' }))).toMatchObject({ status: 'declined', outcome: 'confirmed' });
    expect(s.sent).toEqual([{ gameId: GAME, action: 2, left: 0 }]);
    await h.harness.close();
    s = server({ details: [{ seats: team({ me: 1 }) }, { seats: team({ me: 1 }) }, { seats: team() }], method: Method.TeamSurrender, read: readTeam });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(FOUR)], warapp: s.warapp });
    expect(payload(await confirmed('warapp_team_surrender', { game_id: GAME, action: 'withdraw' }))).toMatchObject({ status: 'withdrawn', outcome: 'confirmed' });
    expect(s.sent).toEqual([{ gameId: GAME, action: 3, left: 0 }]);
  });

  it.each(['decline', 'withdraw'] as const)('#645: a finished game is no evidence that a %s happened', async (action) => {
    const before = action === 'decline' ? team({ cat: 1 }) : team({ me: 1 });
    const s = server({ details: [{ seats: before }], method: Method.TeamSurrender, read: readTeam });
    const finished = feedGame([{ ...me, state: 'SurrenderAccepted' }, bob, { ...cat, state: 'SurrenderAccepted' }, dan], { state: 'Finished' });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(FOUR), feedGame(FOUR), finished], warapp: s.warapp });
    const p = payload(await confirmed('warapp_team_surrender', { game_id: GAME, action }));
    expect(s.sent).toHaveLength(1);
    expect(p).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed', gameState: 'Finished' });
  });

  it('#645: a proposal is still read as surrendered once the game is finished', async () => {
    const s = server({ details: [{ seats: team() }], method: Method.TeamSurrender, read: readTeam });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(FOUR), feedGame(FOUR), feedGame(FOUR, { state: 'Finished' })], warapp: s.warapp });
    expect(payload(await confirmed('warapp_team_surrender', { game_id: GAME, action: 'propose' }))).toMatchObject({ status: 'surrendered', outcome: 'confirmed' });
  });

  it('is unconfirmed when nothing reads back changed, and unknown when war.app does not answer', async () => {
    let s = server({ details: [{ seats: team() }], method: Method.TeamSurrender, read: readTeam });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(FOUR)], warapp: s.warapp });
    const p = payload(await confirmed('warapp_team_surrender', { game_id: GAME, action: 'propose' }));
    expect(p).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed' });
    expect(String(p.warning)).toMatch(/do not send it again/);
    await h.harness.close();
    s = server({ details: [{ seats: team() }], method: Method.TeamSurrender, read: readTeam, reply: { msgNum: 999 } });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(FOUR)], warapp: s.warapp });
    const q = payload(await confirmed('warapp_team_surrender', { game_id: GAME, action: 'propose' }));
    expect(q).toMatchObject({ status: 'unknown', outcome: 'unknown' });
    expect(s.sent).toHaveLength(1);
  });

  it.each([
    [759, /already proposed/],
    [760, /not open any more/],
    [758, /not available right now/],
  ])('war.app error %i is worded', async (code, wording) => {
    const s = server({ details: [{ seats: team() }], method: Method.TeamSurrender, read: readTeam, reply: { error: { code, message: 'nope' } } });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(FOUR)], warapp: s.warapp });
    const res = await confirmed('warapp_team_surrender', { game_id: GAME, action: 'propose' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(wording);
  });

  describe('refusals (nothing sent)', () => {
    const refused = async (feed: unknown, seats: SyntheticSeat[] | null, action: string, wording: RegExp) => {
      const s = server({ details: [{ seats }], method: Method.TeamSurrender, read: readTeam });
      h = await liveHarness({ pages: SIGNED_IN, feed: [feed], warapp: s.warapp });
      const res = await h.call('warapp_team_surrender', { game_id: GAME, action });
      expect(res.isError, textOf(res)).toBe(true);
      expect(textOf(res)).toMatch(wording);
      expect(s.sent).toEqual([]);
      await h.harness.close();
      h = undefined;
    };

    it('no team of two, no proposal open, a proposal already open, a vote already cast, not my proposal', async () => {
      const ffa: SyntheticSeat[] = [{ id: ME.inGame }, { id: BOB.inGame }];
      await refused(feedGame([me, bob]), ffa, 'propose', /not available in game/);
      await refused(feedGame(FOUR), team(), 'accept', /No team surrender is open/);
      await refused(feedGame(FOUR), team({ cat: 1 }), 'propose', /player 5512121233 has already proposed/);
      await refused(feedGame(FOUR), team({ cat: 1, me: 2 }), 'decline', /already voted yes/);
      await refused(feedGame(FOUR), team({ cat: 1 }), 'withdraw', /Only the player who proposed/);
      await refused(feedGame(FOUR), team({ me: 1 }), 'accept', /withdraw it instead/);
    });

    it('a finished game, a lobby, a seat out, unreadable details', async () => {
      await refused(feedGame(FOUR, { state: 'Finished' }), team(), 'propose', /already over/);
      await refused(feedGame(FOUR, { state: 'WaitingForPlayers' }), team(), 'propose', /not being played/);
      await refused(feedGame([{ ...me, state: 'Eliminated' }, bob, cat, dan]), team(), 'propose', /no longer playing/);
      await refused(feedGame(FOUR), null, 'propose', /Could not read game .* details/);
    });
  });
});

// #1113 (owner rule 2026-12-17): never surrender when it is known an AI will take my place.
describe('warapp_team_surrender where an AI takes the seats (#1113)', () => {
  const AI = { SurrenderedPlayersTurnIntoAIs: true, TimesCanComeBackFromAI: 0 };
  const ask = (action: string, extra: Record<string, unknown> = {}) => h!.call('warapp_team_surrender', { game_id: GAME, action, ...extra });
  const start = async (seats: SyntheticSeat[], feed: unknown[]) => {
    const s = server({ details: [{ seats }], method: Method.TeamSurrender, read: readTeam });
    h = await liveHarness({ pages: SIGNED_IN, feed, warapp: s.warapp });
    return s;
  };

  it.each([
    ['propose', team()],
    ['accept', team({ cat: 1 })],
  ])('refuses %s without the override, and takes it with it', async (action, seats) => {
    const s = await start(seats, [feedGame(FOUR, { settings: AI })]);
    const res = await ask(action);
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/an AI takes .*seat.* when you surrender/i);
    expect(textOf(res)).toMatch(/no return from AI/);
    expect(s.sent).toEqual([]);
    const pv = payload<Record<string, any>>(await ask(action, { ai_takes_seat_ok: true }));
    expect(previewOf(pv)).toMatchObject({ surrenderBecomes: 'AI', returnsFromAI: 0 });
    expect(previewOf(pv).warning).toMatch(/AI takes/);
    expect(previewOf(pv).warning).not.toMatch(/can rejoin/);
    await ask(action, { ai_takes_seat_ok: true, confirmToken: pv.confirmToken });
    expect(s.sent).toHaveLength(1);
  });

  it('declining and withdrawing keep my seat, so they need no override', async () => {
    await start(team({ cat: 1 }), [feedGame(FOUR, { settings: AI })]);
    expect(payload(await ask('decline')).confirmToken).toEqual(expect.any(String));
    await h!.harness.close();
    await start(team({ me: 1 }), [feedGame(FOUR, { settings: AI })]);
    expect(payload(await ask('withdraw')).confirmToken).toEqual(expect.any(String));
  });

  it('a setting not reported reads unknown, and is checked again before sending', async () => {
    const unread = feedGame(FOUR, { settings: { SurrenderedPlayersTurnIntoAIs: null } });
    const s = await start(team(), [unread, unread, feedGame(FOUR, { settings: AI })]);
    const pv = payload<Record<string, any>>(await ask('propose'));
    expect(previewOf(pv).surrenderBecomes).toBe('unknown');
    expect(previewOf(pv).warning).toMatch(/not reported/);
    const res = await ask('propose', { confirmToken: pv.confirmToken });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/nothing was sent/);
    expect(s.sent).toEqual([]);
  });

  it('a seat handed to an AI after the last yes reads surrendered', async () => {
    const before = feedGame(FOUR, { settings: AI });
    const after = feedGame([{ ...me, humanTurnedIntoAI: 'True' }, bob, { ...cat, humanTurnedIntoAI: 'True' }, dan], { settings: AI });
    await start(team({ cat: 1 }), [before, before, after]);
    const p = payload(await confirmed('warapp_team_surrender', { game_id: GAME, action: 'accept', ai_takes_seat_ok: true }));
    expect(p).toMatchObject({ status: 'surrendered', outcome: 'confirmed', seatPlayedBy: 'AI' });
  });
});

// ---------- #631 ----------

const readVote = (req: DecodedRequest) => {
  const r = req.body;
  return { gameId: r.int32(), vote: r.bool(), left: r.remaining };
};
const SEATS: SyntheticSeat[] = [{ id: ME.inGame }, { id: BOB.inGame }, { id: CAT.inGame }];
const THREE = [me, bob, cat];

describe('warapp_vote_to_end (#631)', () => {
  it('previews the votes and what voting does, then sends the golden vote and reads it back', async () => {
    const s = server({ details: [{ seats: SEATS, endVotes: [BOB.inGame] }, { seats: SEATS, endVotes: [BOB.inGame] }, { seats: SEATS, endVotes: [BOB.inGame, ME.inGame] }], method: Method.VoteToEndGame, read: readVote });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(THREE)], warapp: s.warapp });
    const pv = payload<Record<string, any>>(await h.call('warapp_vote_to_end', { game_id: GAME }));
    const preview = previewOf(pv);
    expect(preview.warning).toMatch(/1 player\(s\) still playing have not voted.*ends by vote .* no winner/);
    expect(preview.endsGameNow).toBe(false);
    expect(preview.votes.voted).toEqual([{ player: Number(BOB.feed), inGameId: BOB.inGame, name: untrustedText('Bob') }]);
    expect(preview.votes.myVote).toBe(false);
    expect(s.sent).toEqual([]);
    const p = payload(await h.call('warapp_vote_to_end', { game_id: GAME, confirmToken: pv.confirmToken }));
    expect(s.sent).toEqual([{ gameId: GAME, vote: true, left: 0 }]);
    expect(p).toMatchObject({ status: 'voted', outcome: 'confirmed' });
  });

  it('says when mine is the last vote, and reports ended once GameFeed shows the game ended by vote', async () => {
    const s = server({ details: [{ seats: SEATS, endVotes: [BOB.inGame, CAT.inGame] }], method: Method.VoteToEndGame, read: readVote });
    const ended = feedGame(THREE.map((p) => ({ ...p, state: 'EndedByVote' })), { state: 'Finished' });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(THREE), feedGame(THREE), ended], warapp: s.warapp });
    const pv = payload<Record<string, any>>(await h.call('warapp_vote_to_end', { game_id: GAME }));
    expect(previewOf(pv).warning).toMatch(/ENDS game .* last vote/);
    expect(previewOf(pv).endsGameNow).toBe(true);
    const p = payload(await h.call('warapp_vote_to_end', { game_id: GAME, confirmToken: pv.confirmToken }));
    expect(p).toMatchObject({ status: 'ended', outcome: 'confirmed' });
  });

  it('takes a vote back', async () => {
    const s = server({ details: [{ seats: SEATS, endVotes: [ME.inGame] }, { seats: SEATS, endVotes: [ME.inGame] }, { seats: SEATS }], method: Method.VoteToEndGame, read: readVote });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(THREE)], warapp: s.warapp });
    const p = payload(await confirmed('warapp_vote_to_end', { game_id: GAME, withdraw: true }));
    expect(s.sent).toEqual([{ gameId: GAME, vote: false, left: 0 }]);
    expect(p).toMatchObject({ status: 'withdrawn', outcome: 'confirmed' });
  });

  it('#645: a take-back is not reported ended when the game finished meanwhile', async () => {
    const s = server({ details: [{ seats: SEATS, endVotes: [ME.inGame] }], method: Method.VoteToEndGame, read: readVote });
    const ended = feedGame(THREE.map((p) => ({ ...p, state: 'EndedByVote' })), { state: 'Finished' });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(THREE), feedGame(THREE), ended], warapp: s.warapp });
    const p = payload(await confirmed('warapp_vote_to_end', { game_id: GAME, withdraw: true }));
    expect(s.sent).toEqual([{ gameId: GAME, vote: false, left: 0 }]);
    expect(p).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed', gameState: 'Finished' });
  });

  it('is unconfirmed when the vote does not read back, and words error 4', async () => {
    let s = server({ details: [{ seats: SEATS }], method: Method.VoteToEndGame, read: readVote });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(THREE)], warapp: s.warapp });
    expect(payload(await confirmed('warapp_vote_to_end', { game_id: GAME }))).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed' });
    await h.harness.close();
    s = server({ details: [{ seats: SEATS }], method: Method.VoteToEndGame, read: readVote, reply: { error: { code: 4, message: 'over' } } });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(THREE)], warapp: s.warapp });
    const res = await confirmed('warapp_vote_to_end', { game_id: GAME });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/already over/);
  });

  it('refuses when the details do not carry my seat (my vote unread), nothing sent', async () => {
    const s = server({ details: [{ seats: [{ id: BOB.inGame }, { id: CAT.inGame }] }], method: Method.VoteToEndGame, read: readVote });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(THREE)], warapp: s.warapp });
    const res = await h.call('warapp_vote_to_end', { game_id: GAME });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/could not be read from the game details/);
    expect(s.sent).toEqual([]);
  });

  it('names a game GameFeed gives no name as null, and is unconfirmed when the votes do not read back', async () => {
    const s = server({ details: [{ seats: SEATS }, { seats: SEATS }, { seats: null }], method: Method.VoteToEndGame, read: readVote });
    const unnamed = feedGame(THREE) as Record<string, unknown>;
    delete unnamed.name;
    // After the vote GameFeed no longer lists my seat: its state reads as null.
    const after = feedGame([bob, cat]);
    h = await liveHarness({ pages: SIGNED_IN, feed: [unnamed, unnamed, after], warapp: s.warapp });
    const pv = payload<Record<string, any>>(await h.call('warapp_vote_to_end', { game_id: GAME }));
    expect(previewOf(pv).game).toMatchObject({ id: GAME, name: null });
    const p = payload(await h.call('warapp_vote_to_end', { game_id: GAME, confirmToken: pv.confirmToken }));
    expect(p).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed', yourState: null });
    expect(String(p.warning)).toMatch(/votes could not be read back/);
  });

  it('a vote war.app did not answer is unknown, never resent', async () => {
    const s = server({ details: [{ seats: SEATS }], method: Method.VoteToEndGame, read: readVote, reply: { status: 502, body: 'bad gateway', url: 'https://war.app/Services' } as unknown as Partial<ReplyFrame> });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(THREE)], warapp: s.warapp });
    expect(payload(await confirmed('warapp_vote_to_end', { game_id: GAME }))).toMatchObject({ status: 'unknown', outcome: 'unknown', vote: true });
    expect(s.sent).toHaveLength(1);
  });

  it('refuses a vote already cast, a take-back with no vote, and unreadable details (nothing sent)', async () => {
    for (const [d, args, wording] of [
      [{ seats: SEATS, endVotes: [ME.inGame] }, {}, /already voted/],
      [{ seats: SEATS }, { withdraw: true }, /no vote to take back/],
      [{ seats: null }, {}, /Could not read game .* details/],
    ] as const) {
      const s = server({ details: [d as { seats: SyntheticSeat[] | null; endVotes?: number[] }], method: Method.VoteToEndGame, read: readVote });
      h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame(THREE)], warapp: s.warapp });
      const res = await h.call('warapp_vote_to_end', { game_id: GAME, ...args });
      expect(res.isError, textOf(res)).toBe(true);
      expect(textOf(res)).toMatch(wording);
      expect(s.sent).toEqual([]);
      await h.harness.close();
      h = undefined;
    }
  });
});

// ---------- #632 ----------

const readBoot = (req: DecodedRequest) => {
  const r = req.body;
  return { gameId: r.int32(), playerId: r.int32(), modHook: r.bool(), left: r.remaining };
};
const stalled: FeedPlayer = { ...bob, hasCommittedOrders: 'False' };

describe('directBootBlock', () => {
  it('opens only past a direct-boot time the game has', () => {
    expect(directBootBlock(2880, 0)).toBeUndefined();
    expect(directBootBlock(undefined, 0)).toMatch(/could not be read/);
    expect(directBootBlock(0, 0)).toMatch(/off/);
    expect(directBootBlock(1e12, 0)).toMatch(/off/);
    expect(directBootBlock(2880, undefined)).toMatch(/lastTurnTime/);
    expect(directBootBlock(2880, 30)).toMatch(/30 minute\(s\) to go/);
  });
});

// #1011: these boot tests read the wait from lastTurnTime: their seats carry no turn start, so no clock reads
// (tests/boot-clock-writes-1011.test.ts covers the clock).
const BOOT_SEATS: SyntheticSeat[] = SEATS.map((x) => ({ ...x, turnStartedAt: null }));

describe('warapp_boot_player (#632)', () => {
  it('previews the boot with what the seat becomes, then sends the golden parameters and reads the boot back', async () => {
    const s = server({ details: [{ seats: BOOT_SEATS }], method: Method.BootPlayer, read: readBoot });
    const boot = feedGame([me, stalled, cat], { settings: { BootedPlayersTurnIntoAIs: true } });
    const after = feedGame([me, { ...bob, state: 'Booted' }, cat]);
    h = await liveHarness({
      pages: SIGNED_IN,
      feed: [boot, boot, after],
      warapp: s.warapp,
    });
    const pv = payload<Record<string, any>>(await h.call('warapp_boot_player', { game_id: GAME, player: 'Bob' }));
    const preview = previewOf(pv);
    expect(preview.warning).toMatch(/BOOTS player 7176543229 from game .* becomes an AI/);
    expect(preview.player).toEqual({ player: Number(BOB.feed), inGameId: BOB.inGame, name: untrustedText('Bob') });
    expect(preview.directBootMinutes).toBe(2880);
    // Absolute times, never minutes counted from the clock (they would change the hashed preview).
    expect(preview.turnStartedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(preview.directBootAt).toBe('2026-01-03T00:00:00.000Z');
    expect(preview).not.toHaveProperty('waitingMinutes');
    expect(preview.unverified).toMatch(/banked boot time/);
    expect(s.sent).toEqual([]);
    const p = payload(await h.call('warapp_boot_player', { game_id: GAME, player: 'Bob', confirmToken: pv.confirmToken }));
    expect(s.sent).toEqual([{ gameId: GAME, playerId: BOB.inGame, modHook: false, left: 0 }]);
    expect(p).toMatchObject({ status: 'booted', outcome: 'confirmed', player: Number(BOB.feed), inGameId: BOB.inGame });
  });

  it('keeps the preview identical across the clock, so a confirm 90 s after it still boots', async () => {
    const s = server({ details: [{ seats: BOOT_SEATS }], method: Method.BootPlayer, read: readBoot });
    const boot = feedGame([me, stalled, cat]);
    h = await liveHarness({ pages: SIGNED_IN, feed: [boot, boot, boot, feedGame([me, { ...bob, state: 'Booted' }, cat])], warapp: s.warapp });
    const t0 = Date.parse('2026-01-05T00:00:00Z');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(t0);
    try {
      const first = payload<Record<string, any>>(await h.call('warapp_boot_player', { game_id: GAME, player: 'Bob' }));
      clock.mockReturnValue(t0 + 90_000);
      const second = payload<Record<string, any>>(await h.call('warapp_boot_player', { game_id: GAME, player: 'Bob' }));
      expect(previewOf(second)).toEqual(previewOf(first));
      const p = payload(await h.call('warapp_boot_player', { game_id: GAME, player: 'Bob', confirmToken: first.confirmToken }));
      expect(s.sent).toHaveLength(1);
      expect(p).toMatchObject({ status: 'booted', outcome: 'confirmed' });
    } finally {
      clock.mockRestore();
    }
  });

  it('reads error 445 (booted and turned into an AI) back as a boot, and words error 38', async () => {
    let s = server({ details: [{ seats: BOOT_SEATS }], method: Method.BootPlayer, read: readBoot, reply: { error: { code: 445, message: 'ai' } } });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame([me, stalled, cat]), feedGame([me, stalled, cat]), feedGame([me, { ...bob, humanTurnedIntoAI: 'True' }, cat])], warapp: s.warapp });
    expect(payload(await confirmed('warapp_boot_player', { game_id: GAME, player: BOB.feed }))).toMatchObject({ status: 'booted', outcome: 'confirmed' });
    await h.harness.close();
    s = server({ details: [{ seats: BOOT_SEATS }], method: Method.BootPlayer, read: readBoot, reply: { error: { code: 38, message: 'early' } } });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame([me, stalled, cat])], warapp: s.warapp });
    const res = await confirmed('warapp_boot_player', { game_id: GAME, player: 'Bob' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/cannot be booted yet/);
  });

  it('is unconfirmed when GameFeed does not show the boot', async () => {
    const s = server({ details: [{ seats: BOOT_SEATS }], method: Method.BootPlayer, read: readBoot });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame([me, stalled, cat])], warapp: s.warapp });
    const p = payload(await confirmed('warapp_boot_player', { game_id: GAME, player: 'Bob' }));
    expect(p).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed' });
    expect(String(p.warning)).toMatch(/do not send it again/);
  });

  it('says when what the seat becomes was not read, names an unnamed game null, and reads a seat GameFeed drops as unconfirmed', async () => {
    const s = server({ details: [{ seats: BOOT_SEATS }], method: Method.BootPlayer, read: readBoot });
    const boot = feedGame([me, stalled, cat], { settings: { BootedPlayersTurnIntoAIs: null } }) as Record<string, unknown>;
    delete boot.name;
    h = await liveHarness({ pages: SIGNED_IN, feed: [boot, boot, feedGame([me, cat])], warapp: s.warapp });
    const pv = payload<Record<string, any>>(await h.call('warapp_boot_player', { game_id: GAME, player: 'Bob' }));
    const preview = previewOf(pv);
    expect(preview.warning).toMatch(/an AI or neutral land \(the setting was not read\)/);
    expect(preview.becomes).toBeNull();
    expect(preview.game).toMatchObject({ id: GAME, name: null });
    const p = payload(await h.call('warapp_boot_player', { game_id: GAME, player: 'Bob', confirmToken: pv.confirmToken }));
    expect(p).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed', theirState: null });
  });

  it('a boot war.app did not answer is unknown, never resent', async () => {
    const s = server({ details: [{ seats: BOOT_SEATS }], method: Method.BootPlayer, read: readBoot, reply: { status: 502, body: 'bad gateway', url: 'https://war.app/Services' } as unknown as Partial<ReplyFrame> });
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame([me, stalled, cat])], warapp: s.warapp });
    expect(payload(await confirmed('warapp_boot_player', { game_id: GAME, player: 'Bob' }))).toMatchObject({ status: 'unknown', outcome: 'unknown', inGameId: BOB.inGame });
    expect(s.sent).toHaveLength(1);
  });

  it('refuses a player no longer playing, one whose in-game id does not read, and an unreadable turn start (nothing sent)', async () => {
    const eve: FeedPlayer = { id: '4321', name: 'Eve', hasCommittedOrders: 'False' };
    for (const [feed, player, wording] of [
      [feedGame([me, { ...stalled, state: 'Eliminated' }, cat]), 'Bob', /no longer playing .*state: Eliminated/],
      [feedGame([me, stalled, eve]), 'Eve', /in-game id could not be read/],
      [feedGame([me, stalled, cat], { lastTurnTime: 'not a time' }), 'Bob', /lastTurnTime/],
    ] as const) {
      const s = server({ details: [{ seats: BOOT_SEATS }], method: Method.BootPlayer, read: readBoot });
      h = await liveHarness({ pages: SIGNED_IN, feed: [feed], warapp: s.warapp });
      const res = await h.call('warapp_boot_player', { game_id: GAME, player });
      expect(res.isError, textOf(res)).toBe(true);
      expect(textOf(res)).toMatch(wording);
      expect(s.sent).toEqual([]);
      await h.harness.close();
      h = undefined;
    }
  });

  it('refuses before the boot time, myself, a committed player, an AI, direct boot off (nothing sent)', async () => {
    const recent = new Date(Date.now() - 60_000).toISOString().slice(0, 19);
    for (const [feed, player, wording] of [
      [feedGame([me, stalled, cat], { lastTurnTime: recent }), 'Bob', /has not passed: \d+ minute\(s\) to go/],
      [feedGame([me, stalled, cat]), 'Me', /cannot boot yourself/],
      [feedGame([me, bob, cat]), 'Bob', /has committed this turn/],
      [feedGame([me, { ...stalled, isAI: 'True' }, cat]), 'Bob', /played by an AI/],
      [feedGame([me, stalled, cat], { settings: { DirectBoot: 0 } }), 'Bob', /direct booting is off/],
      [feedGame([me, stalled, cat], { state: 'DistributingTerritories' }), 'Bob', /not being played/],
    ] as const) {
      const s = server({ details: [{ seats: BOOT_SEATS }], method: Method.BootPlayer, read: readBoot });
      h = await liveHarness({ pages: SIGNED_IN, feed: [feed], warapp: s.warapp });
      const res = await h.call('warapp_boot_player', { game_id: GAME, player });
      expect(res.isError, textOf(res)).toBe(true);
      expect(textOf(res)).toMatch(wording);
      expect(s.sent).toEqual([]);
      await h.harness.close();
      h = undefined;
    }
  });
});
