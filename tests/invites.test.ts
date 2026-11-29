import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Writer } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { OPEN_GAMES_URL } from '../src/open-games.js';
import { encodeStartupBytes } from '../src/join-color.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeGameInviteCodeReply } from './protocol/invite-code-bundle.js';
import { writeGameInfo, writeInitParameters, writeMyGamesReturn, type SyntheticGame } from './protocol/my-games-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

// Synthetic account: the GameFeed id wraps the in-game id in check digits.
const ME = { feed: '3312345644', inGame: 123456 };
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ME.feed}</p>` };

const WAITING = 2;
const P_INVITED = 1;
const P_PLAYING = 2;
const P_DECLINED = 5;
const HOST = { id: 111111, name: 'Host', state: P_PLAYING, committed: false, color: 5 };
const meAs = (state: number, extra: Record<string, unknown> = {}) => ({ id: ME.inGame, name: 'Me', state, committed: false, ...extra });

const INVITED: SyntheticGame = {
  id: 4001,
  name: 'Friendly 1v1',
  lastTurn: -1,
  state: WAITING,
  players: [HOST, meAs(P_INVITED)],
  openSeats: [],
  maxPlayers: null,
  bootTimeMs: 3 * 86_400_000,
};

const hexOf = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();

/** A war.app page carrying the client's startup parameters (preferred 5, secondary 6) and the open-games list. */
function openGamesPage(games: readonly SyntheticGame[] = []): string {
  const w = new Writer().int32(games.length);
  for (const g of games) writeGameInfo(w, g);
  const iw = new Writer();
  writeInitParameters(iw, { preferred: 5, secondary: 6 });
  return `<html><script>UJS_Init("${encodeStartupBytes(iw.bytes())}");</script><script type="text/plain" id="AllOpenGamesData">${hexOf(w.bytes())}</script></html>`;
}

/** The fixture's map with its negative bonus made plain. */
function feedLobby(id: number, seated: boolean): Record<string, unknown> {
  const f = lobbyFixture();
  const map = f.map as { bonuses: Array<{ value: string }> };
  for (const b of map.bonuses) if (Number(b.value) < 0) b.value = '1';
  const players = f.players as Array<Record<string, string>>;
  return {
    ...f,
    id: String(id),
    state: 'WaitingForPlayers',
    players: [players[0]!, { ...players[0]!, id: ME.feed, name: 'Me', state: seated ? 'Playing' : 'Invited' }],
  };
}

interface Sent {
  gameId: number;
  colour: number | null;
  modHook: boolean;
  left: number;
}

type Routes = Partial<Record<number, (req: DecodedRequest, n: number) => Partial<ReplyFrame>>>;

function server(games: SyntheticGame[] = [INVITED], reply: Partial<ReplyFrame> = { body: (w) => w.bool(false) }, extra: Routes = {}) {
  const sent: Sent[] = [];
  const r: Routes = {
    [Method.AcceptGame]: (req) => {
      const b = req.body;
      const gameId = b.int32();
      const colour = b.bool() ? b.int32() : null;
      sent.push({ gameId, colour, modHook: b.bool(), left: b.remaining });
      return reply;
    },
    [Method.GetMyGames]: () => ({ body: (w) => writeMyGamesReturn(w, games) }),
    ...extra,
  };
  const warapp = (req: DecodedRequest, n: number): Partial<ReplyFrame> => {
    const f = r[req.method];
    if (!f) throw new Error(`unexpected method ${req.method}`);
    return f(req, n);
  };
  return { sent, warapp };
}

async function harness(opts: { warapp: ReturnType<typeof server>['warapp']; feed?: unknown[]; open?: SyntheticGame[] }) {
  return liveHarness({
    pages: { [OPEN_GAMES_URL]: openGamesPage(opts.open), ...SIGNED_IN },
    feed: opts.feed ?? [feedLobby(4001, false), feedLobby(4001, true)],
    warapp: opts.warapp,
  });
}

describe('warapp_accept_invite (#633)', () => {
  it('previews the invited game as the open-games list shows it, with the policy, and sends nothing until confirmed', async () => {
    const s = server();
    h = await harness({ warapp: s.warapp });
    const p = payload<{ confirmToken: string; preview: Record<string, unknown> }>(await h.call('warapp_accept_invite', { game_id: 4001 }));
    expect(p.confirmToken).toEqual(expect.any(String));
    expect(p.preview.game).toMatchObject({ id: 4001, name: '⟦Friendly 1v1⟧', pace: 'multi-day', bootTime: '3d', seats: 2 });
    expect(p.preview.policy).toMatchObject({ passes: true, breaks: [] });
    expect(p.preview.color).toEqual({ index: 6, source: 'secondary' }); // the host has 5, my preferred
    expect(p.preview.policyNote).toMatch(/never refused/);
    expect(s.sent).toEqual([]);
  });

  it('sends AcceptGame once confirmed and reports accepted once GameFeed shows me seated', async () => {
    const s = server(undefined, { body: (w) => w.bool(true) });
    h = await harness({ warapp: s.warapp });
    const preview = payload(await h.call('warapp_accept_invite', { game_id: 4001 }));
    const done = payload<Record<string, unknown>>(await h.call('warapp_accept_invite', { game_id: 4001, confirmToken: preview.confirmToken }));
    expect(s.sent).toEqual([{ gameId: 4001, colour: 6, modHook: false, left: 0 }]);
    expect(done).toMatchObject({ status: 'accepted', outcome: 'confirmed', vacationEnded: true });
  });

  it('reports a policy break in the preview and still lets the accept go ahead', async () => {
    const big: SyntheticGame = { ...INVITED, openSeats: [-1, -1, -1, -1], bootTimeMs: 6 * 3_600_000 };
    const s = server([big]);
    h = await harness({ warapp: s.warapp });
    const p = payload<{ confirmToken: string; preview: { policy: { passes: boolean; breaks: string[] }; policyBreaks: string[] } }>(
      await h.call('warapp_accept_invite', { game_id: 4001 }),
    );
    expect(p.preview.policy.passes).toBe(false);
    expect(p.preview.policyBreaks.join(' ')).toMatch(/6 seats/);
    expect(p.preview.policyBreaks.join(' ')).toMatch(/Boot time 6h/);
    expect(p.confirmToken).toEqual(expect.any(String));
    await h.call('warapp_accept_invite', { game_id: 4001, confirmToken: p.confirmToken });
    expect(s.sent).toHaveLength(1);
  });

  it('sends no colour when the host locked mine in, and refuses a colour asked for then', async () => {
    const locked: SyntheticGame = { ...INVITED, players: [HOST, meAs(P_INVITED, { colorLocked: true, color: 9 })] };
    const s = server([locked]);
    h = await harness({ warapp: s.warapp });
    const p = payload(await h.call('warapp_accept_invite', { game_id: 4001 }));
    expect((p.preview as Record<string, unknown>).color).toEqual({ index: null, source: 'locked' });
    await h.call('warapp_accept_invite', { game_id: 4001, confirmToken: p.confirmToken });
    expect(s.sent).toEqual([{ gameId: 4001, colour: null, modHook: false, left: 0 }]);
    const refused = await h.call('warapp_accept_invite', { game_id: 4001, color: 3 });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toMatch(/locked in your colour/);
  });

  it('refuses a colour another player has', async () => {
    h = await harness({ warapp: server().warapp });
    const r = await h.call('warapp_accept_invite', { game_id: 4001, color: 5 });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/Colour 5 is taken/);
  });

  it('refuses a game not in my list, a seat no longer invited, a mod game and an entry fee', async () => {
    const accepted: SyntheticGame = { ...INVITED, id: 4002, players: [HOST, meAs(P_PLAYING)] };
    const declined: SyntheticGame = { ...INVITED, id: 4003, players: [HOST, meAs(P_DECLINED)] };
    const mods: SyntheticGame = { ...INVITED, id: 4004, settings: { settingsString: '3;f;;p;p;m' } };
    const fee: SyntheticGame = { ...INVITED, id: 4005, entryFee: 25 };
    const s = server([INVITED, accepted, declined, mods, fee]);
    h = await harness({ warapp: s.warapp });
    const expectRefused = async (args: Record<string, unknown>, re: RegExp) => {
      const r = await h!.call('warapp_accept_invite', args);
      expect(r.isError, JSON.stringify(args)).toBe(true);
      expect(textOf(r)).toMatch(re);
    };
    await expectRefused({ game_id: 4999 }, /not in your war.app games list/);
    await expectRefused({ game_id: 4002 }, /already accepted/);
    await expectRefused({ game_id: 4003 }, /no longer open/);
    await expectRefused({ game_id: 4004 }, /uses mods/);
    await expectRefused({ game_id: 4005 }, /costs 25 coins/);
    expect(payload(await h.call('warapp_accept_invite', { game_id: 4005, accept_entry_fee: true })).confirmToken).toEqual(expect.any(String));
    expect(s.sent).toEqual([]);
  });

  it('a refusal war.app words is named; "already in the game" reads back as a join', async () => {
    const s = server(undefined, { error: { code: 15, message: 'GameFull' } } as Partial<ReplyFrame>);
    h = await harness({ warapp: s.warapp });
    const p = payload(await h.call('warapp_accept_invite', { game_id: 4001 }));
    const r = await h.call('warapp_accept_invite', { game_id: 4001, confirmToken: p.confirmToken });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/already full/);
    await h.harness.close();

    const again = server(undefined, { error: { code: 121, message: 'AlreadyInGame' } } as Partial<ReplyFrame>);
    h = await harness({ warapp: again.warapp });
    const q = payload(await h.call('warapp_accept_invite', { game_id: 4001 }));
    const done = payload<Record<string, unknown>>(await h.call('warapp_accept_invite', { game_id: 4001, confirmToken: q.confirmToken }));
    expect(done).toMatchObject({ status: 'accepted', outcome: 'confirmed' });
  });

  it('unconfirmed when GameFeed and the list still show me invited', async () => {
    const s = server(undefined, { body: (w) => w.bool(false) });
    h = await harness({ warapp: s.warapp, feed: [feedLobby(4001, false)] });
    const p = payload(await h.call('warapp_accept_invite', { game_id: 4001 }));
    const done = payload<Record<string, unknown>>(await h.call('warapp_accept_invite', { game_id: 4001, confirmToken: p.confirmToken }));
    expect(done).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed' });
  });

  it('refuses when the signed-in account cannot be read', async () => {
    h = await liveHarness({ pages: { [OPEN_GAMES_URL]: openGamesPage() }, warapp: server().warapp });
    const r = await h.call('warapp_accept_invite', { game_id: 4001 });
    expect(r.isError).toBe(true);
  });

  it('refuses a listed game I hold no seat in, and one where every standard colour is taken', async () => {
    const notMine: SyntheticGame = { ...INVITED, id: 4006, players: [HOST] };
    const crowd = Array.from({ length: 24 }, (_, i) => ({ id: 200000 + i, name: `P${i}`, state: P_PLAYING, committed: false, color: i }));
    const full: SyntheticGame = { ...INVITED, id: 4007, players: [...crowd, meAs(P_INVITED)] };
    const s = server([notMine, full]);
    h = await harness({ warapp: s.warapp });
    const a = await h.call('warapp_accept_invite', { game_id: 4006 });
    expect(a.isError).toBe(true);
    expect(textOf(a)).toMatch(/not a player in game 4006/);
    const b = await h.call('warapp_accept_invite', { game_id: 4007 });
    expect(b.isError).toBe(true);
    expect(textOf(b)).toMatch(/Every standard colour is taken in game 4007/);
    expect(s.sent).toEqual([]);
  });

  it('previews a game with no boot time, and notes a lobby GameFeed cannot read', async () => {
    const noBoot: SyntheticGame = { ...INVITED, bootTimeMs: 0 };
    const s = server([noBoot]);
    h = await harness({ warapp: s.warapp, feed: [{ termsOfUse: 'x', error: 'ServerGameKeyNotFound' }] });
    const p = payload<{ preview: Record<string, any> }>(await h.call('warapp_accept_invite', { game_id: 4001 }));
    expect(p.preview.game).not.toHaveProperty('bootTime');
    expect(p.preview.screenNote).toMatch(/could not read the lobby/);
  });

  it('reads an accept reply with no vacation flag as none, and passes on a refusal it cannot word', async () => {
    const s = server(undefined, { body: () => {} });
    h = await harness({ warapp: s.warapp });
    const p = payload(await h.call('warapp_accept_invite', { game_id: 4001 }));
    const done = payload<Record<string, unknown>>(await h.call('warapp_accept_invite', { game_id: 4001, confirmToken: p.confirmToken }));
    expect(done).toMatchObject({ status: 'accepted', outcome: 'confirmed' });
    expect(done).not.toHaveProperty('vacationEnded');
    await h.harness.close();
    const odd = server(undefined, { error: { code: 9876, message: 'Odd' } } as Partial<ReplyFrame>);
    h = await harness({ warapp: odd.warapp });
    const q = payload(await h.call('warapp_accept_invite', { game_id: 4001 }));
    const r = await h.call('warapp_accept_invite', { game_id: 4001, confirmToken: q.confirmToken });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/9876/);
    expect(odd.sent).toHaveLength(1);
  });
});

describe('warapp_get_game_by_invite_code (#633)', () => {
  function codeServer(reply: Partial<ReplyFrame>, games: SyntheticGame[] = []) {
    const codes: Array<string | null> = [];
    const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
      if (req.method === Method.GetGameByInviteCode) {
        codes.push(req.body.string());
        return reply;
      }
      if (req.method === Method.GetMyGames) return { body: (w) => writeMyGamesReturn(w, games) };
      throw new Error(`unexpected method ${req.method}`);
    };
    return { codes, warapp };
  }

  it('shows the game the code names as the open-games list does, with its policy breaks', async () => {
    const listed: SyntheticGame = { ...INVITED, id: 4100, players: [HOST], openSeats: [-1, -1, -1, -1], bootTimeMs: 6 * 3_600_000 };
    const s = codeServer({ body: (w) => writeGameInviteCodeReply(w, { code: 'AB12cd', gameId: 4100, maxPlayers: 6 }) });
    h = await liveHarness({ pages: { [OPEN_GAMES_URL]: openGamesPage([listed]), ...SIGNED_IN }, warapp: s.warapp });
    const p = payload<Record<string, unknown>>(await h.call('warapp_get_game_by_invite_code', { code: 'AB12cd' }));
    expect(s.codes).toEqual(['AB12cd']);
    expect(p).toMatchObject({ found: true, gameId: 4100, maxPlayers: 6, source: 'open-games', url: 'https://war.app/MultiPlayer?GameID=4100' });
    const game = p.game as { id: number; policyBreaks: string[] };
    expect(game.id).toBe(4100);
    expect(game.policyBreaks.join(' ')).toMatch(/5 seats/);
  });

  it('falls back to my games list, saying my seat there', async () => {
    const s = codeServer({ body: (w) => writeGameInviteCodeReply(w, { gameId: 4001 }) }, [INVITED]);
    h = await liveHarness({ pages: { [OPEN_GAMES_URL]: openGamesPage([]), ...SIGNED_IN }, warapp: s.warapp });
    const p = payload<Record<string, unknown>>(await h.call('warapp_get_game_by_invite_code', { code: 'TESTCODE' }));
    expect(p).toMatchObject({ found: true, gameId: 4001, source: 'my-games' });
    expect(p.game).toMatchObject({ id: 4001, mySeat: 'Invited' });
  });

  it('a game neither list carries is game null with its url', async () => {
    const s = codeServer({ body: (w) => writeGameInviteCodeReply(w, { gameId: 4200 }) });
    h = await liveHarness({ pages: { [OPEN_GAMES_URL]: openGamesPage([]), ...SIGNED_IN }, warapp: s.warapp });
    const p = payload<Record<string, unknown>>(await h.call('warapp_get_game_by_invite_code', { code: 'TESTCODE' }));
    expect(p).toMatchObject({ found: true, gameId: 4200, game: null, url: 'https://war.app/MultiPlayer?GameID=4200' });
    expect(p.gameNote).toMatch(/Neither/);
  });

  it('a code whose game is not made yet says so', async () => {
    const s = codeServer({ body: (w) => writeGameInviteCodeReply(w, { gameId: null }) });
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload<Record<string, unknown>>(await h.call('warapp_get_game_by_invite_code', { code: 'TESTCODE' }));
    expect(p).toMatchObject({ found: true, gameId: null, game: null });
    expect(p.waiting).toMatch(/not made its game yet/);
  });

  it('an unknown code (error 651) is found: false', async () => {
    const s = codeServer({ error: { code: 651, message: 'GameInviteCodeKeyNotFound' } } as Partial<ReplyFrame>);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload<Record<string, unknown>>(await h.call('warapp_get_game_by_invite_code', { code: 'NOPE' }));
    expect(p).toMatchObject({ found: false });
  });

  it('a reply with no invite-code record is found: false', async () => {
    const s = codeServer({ body: (w) => w.bool(false) });
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload<Record<string, unknown>>(await h.call('warapp_get_game_by_invite_code', { code: 'TESTCODE' }));
    expect(p).toMatchObject({ found: false, reason: expect.stringMatching(/no invite-code record/) });
  });

  it('a record with no code shows the code asked for, delimited', async () => {
    const s = codeServer({ body: (w) => writeGameInviteCodeReply(w, { code: null, gameId: null }) });
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload<Record<string, unknown>>(await h.call('warapp_get_game_by_invite_code', { code: 'Asked1' }));
    expect(p).toMatchObject({ found: true, code: '⟦Asked1⟧', gameId: null });
  });

  it('passes on a refusal other than an unknown code', async () => {
    const s = codeServer({ error: { code: 4321, message: 'Other' } } as Partial<ReplyFrame>);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const r = await h.call('warapp_get_game_by_invite_code', { code: 'TESTCODE' });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/4321/);
  });

  it('refuses a code with control characters before any request', async () => {
    const s = codeServer({ body: (w) => w.bool(false) });
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const r = await h.call('warapp_get_game_by_invite_code', { code: 'ab\ncd' });
    expect(r.isError).toBe(true);
    expect(s.codes).toEqual([]);
  });
});
