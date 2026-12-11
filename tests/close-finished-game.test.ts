// #523 close-out: warapp_close_finished_game sends GetEndGameWindowData (85) — what the client sends when it shows a
// finished game's end-of-game window, and what sets SeenEndGameWindow, which drops the game from the app's My Games
// (the Default list). Synthetic answers only (the call itself was verified live 2026-11-23).
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeMyGamesReturn, type SyntheticGame } from './protocol/my-games-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const ME = { feed: '3312345644', inGame: 123456 };
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ME.feed}</p>` };
const GAME_ID = 4017;

function feedGame(state: string, myState = 'SurrenderAccepted', seated = true): Record<string, unknown> {
  const f = lobbyFixture();
  const template = (f.players as Array<Record<string, string>>)[0]!;
  const { map: _map, ...rest } = f;
  const players = [{ id: '1000', name: 'Winner', state: 'Won' }, ...(seated ? [{ id: ME.feed, name: 'Me', state: myState }] : [])];
  return { ...rest, id: String(GAME_ID), name: 'Synthetic Game', state, numberOfTurns: '28', players: players.map((p) => ({ ...template, ...p })) };
}
const FINISHED = feedGame('Finished');

const listed = (seen: boolean): SyntheticGame => ({
  id: GAME_ID,
  name: 'Synthetic Game',
  lastTurn: 28,
  state: 4,
  players: [
    { id: 1000, name: 'Winner', state: 4, committed: false },
    { id: ME.inGame, name: 'Me', state: 7, committed: false },
  ],
  seenEndGame: seen,
});

/** war.app: GetEndGameWindowData recorded; GetMyGames answers `lists` in turn (the last repeating). */
function server(lists: SyntheticGame[][], reply: Partial<ReplyFrame> = { body: (w) => w.bool(false) }) {
  const sent: { gameId: number; left: number }[] = [];
  let n = 0;
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method === Method.GetEndGameWindowData) {
      const r = req.body;
      sent.push({ gameId: r.int32(), left: r.remaining });
      return reply;
    }
    if (req.method === Method.GetMyGames) {
      const l = lists[Math.min(n++, lists.length - 1)]!;
      return { body: (w) => writeMyGamesReturn(w, l) };
    }
    throw new Error(`unexpected method ${req.method}`);
  };
  return { sent, warapp };
}

async function confirmed(args: Record<string, unknown>) {
  const preview = payload(await h!.call('warapp_close_finished_game', args));
  expect(preview.confirmToken).toEqual(expect.any(String));
  return h!.call('warapp_close_finished_game', { ...args, confirmToken: preview.confirmToken });
}

describe('warapp_close_finished_game (#523)', () => {
  it('is a confirm-gated, non-destructive write that reaches no other player', async () => {
    h = await liveHarness();
    const tool = (await h.harness.client.listTools()).tools.find((t) => t.name === 'warapp_close_finished_game')!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: true });
    expect(tool.description).toMatch(/GetEndGameWindowData/);
    expect(tool.description).toMatch(/Verified live/);
  });

  it('previews by id, sends nothing until confirmed', async () => {
    const s = server([[listed(false)]]);
    h = await liveHarness({ pages: SIGNED_IN, feed: [FINISHED], warapp: s.warapp });
    const preview = payload(await h.call('warapp_close_finished_game', { game_id: GAME_ID }));
    expect(String(preview.summary ?? JSON.stringify(preview))).toContain(String(GAME_ID));
    expect(s.sent).toEqual([]);
  });

  it('sends GetEndGameWindowData (85) with the game id only, and reports closed once the list shows it seen', async () => {
    const s = server([[listed(false)], [listed(false)], [listed(true)]]);
    h = await liveHarness({ pages: SIGNED_IN, feed: [FINISHED], warapp: s.warapp });
    const p = payload(await confirmed({ game_id: GAME_ID }));
    expect(s.sent).toEqual([{ gameId: GAME_ID, left: 0 }]);
    expect(p).toMatchObject({ status: 'closed', outcome: 'confirmed', game: { id: GAME_ID } });
  });

  it('is unconfirmed when the list still shows it unseen, or does not list it', async () => {
    for (const after of [[listed(false)], []]) {
      const s = server([[listed(false)], [listed(false)], after]);
      h = await liveHarness({ pages: SIGNED_IN, feed: [FINISHED], warapp: s.warapp });
      const p = payload(await confirmed({ game_id: GAME_ID }));
      expect(p).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed' });
      await h.harness.close();
      h = undefined;
    }
  });

  it('refuses a game not finished and one the account did not play, sending nothing', async () => {
    const cases: [Record<string, unknown>, SyntheticGame[], RegExp][] = [
      [feedGame('Playing', 'Playing'), [listed(false)], /not finished|still/i],
      [feedGame('Finished', 'SurrenderAccepted', false), [listed(false)], /did not play|no seat|not.*player/i],
    ];
    for (const [game, list, why] of cases) {
      const s = server([list]);
      h = await liveHarness({ pages: SIGNED_IN, feed: [game], warapp: s.warapp });
      const res = await h.call('warapp_close_finished_game', { game_id: GAME_ID });
      expect(res.isError, String(why)).toBe(true);
      expect(textOf(res)).toMatch(why);
      expect(s.sent).toEqual([]);
      await h.harness.close();
      h = undefined;
    }
  });

  // The play loop met 182 "already closed" errors in a day: closing a game already closed is the state asked for, so it
  // is answered as done (no preview, no token, nothing sent), never an error.
  it('answers a game already closed as done: already-closed, confirmed, no preview and nothing sent', async () => {
    const s = server([[listed(true)]]);
    h = await liveHarness({ pages: SIGNED_IN, feed: [FINISHED], warapp: s.warapp });
    const res = await h.call('warapp_close_finished_game', { game_id: GAME_ID });
    expect(res.isError).toBeFalsy();
    const p = payload(res);
    expect(p).toMatchObject({ status: 'already-closed', outcome: 'confirmed', sent: false, game: { id: GAME_ID } });
    expect(p.confirmToken).toBeUndefined();
    expect(String(p.detail)).toMatch(/already closed/i);
    expect(s.sent).toEqual([]);
  });

  it('a confirmed call on a game closed meanwhile is already-closed too, nothing sent', async () => {
    const s = server([[listed(false)], [listed(true)]]);
    h = await liveHarness({ pages: SIGNED_IN, feed: [FINISHED], warapp: s.warapp });
    const p = payload(await confirmed({ game_id: GAME_ID }));
    expect(p).toMatchObject({ status: 'already-closed', outcome: 'confirmed', sent: false });
    expect(s.sent).toEqual([]);
  });

  // #877: several games in one call. The play loop closed games one call each (170 calls, 152 back to back).
  describe('game_ids (#877)', () => {
    const OTHER = 4018;
    const THIRD = 4019;
    const feedFor = (id: number, state = 'Finished', myState = 'SurrenderAccepted', seated = true) => ({ ...feedGame(state, myState, seated), id: String(id) });
    const listedAs = (id: number, seen: boolean): SyntheticGame => ({ ...listed(seen), id });

    it('plans each game once, skips what one game would refuse, answers already closed, and sends the rest under one confirmation', async () => {
      // GameFeed answers in call order: the preview's plan reads the three games, the confirm's plan reads them again.
      const games = [feedFor(GAME_ID), feedFor(OTHER, 'Playing', 'Playing'), feedFor(THIRD)];
      const s = server([
        [listedAs(GAME_ID, false), listedAs(THIRD, true)],
        [listedAs(GAME_ID, false), listedAs(THIRD, true)],
        [listedAs(GAME_ID, true), listedAs(THIRD, true)],
      ]);
      h = await liveHarness({ pages: SIGNED_IN, feed: [...games, ...games], warapp: s.warapp });
      const preview = payload(await h.call('warapp_close_finished_game', { game_ids: [GAME_ID, OTHER, THIRD] }));
      expect(preview.confirmToken).toEqual(expect.any(String));
      expect(s.sent).toEqual([]);
      const p = payload(await h.call('warapp_close_finished_game', { game_ids: [GAME_ID, OTHER, THIRD], confirmToken: preview.confirmToken }));
      expect(s.sent).toEqual([{ gameId: GAME_ID, left: 0 }]);
      expect(p).toMatchObject({
        status: 'closed',
        outcome: 'confirmed',
        games: [{ id: GAME_ID, status: 'closed', outcome: 'confirmed' }],
        alreadyClosed: [THIRD],
        skipped: [{ gameId: OTHER, reason: expect.stringMatching(/not finished/) }],
      });
    });

    it('answers at once, nothing sent and no token, when every game is closed already or refused', async () => {
      const s = server([[listedAs(GAME_ID, true)]]);
      h = await liveHarness({ pages: SIGNED_IN, feed: [feedFor(GAME_ID), feedFor(OTHER, 'Playing', 'Playing')], warapp: s.warapp });
      const res = await h.call('warapp_close_finished_game', { game_ids: [GAME_ID, OTHER] });
      expect(res.isError).toBeFalsy();
      const p = payload(res);
      expect(p).toMatchObject({ status: 'nothing-to-close', sent: false, alreadyClosed: [GAME_ID], skipped: [{ gameId: OTHER }] });
      expect(p.confirmToken).toBeUndefined();
      expect(s.sent).toEqual([]);
    });

    it('reports each game unconfirmed when the list still shows it unseen', async () => {
      const games = [feedFor(GAME_ID), feedFor(THIRD)];
      const lists = [listedAs(GAME_ID, false), listedAs(THIRD, false)];
      const s = server([lists, lists, [listedAs(GAME_ID, true), listedAs(THIRD, false)]]);
      h = await liveHarness({ pages: SIGNED_IN, feed: [...games, ...games], warapp: s.warapp });
      const p = payload(await confirmed({ game_ids: [GAME_ID, THIRD] }));
      expect(s.sent.map((x) => x.gameId)).toEqual([GAME_ID, THIRD]);
      expect(p).toMatchObject({
        status: 'unconfirmed',
        outcome: 'unconfirmed',
        games: [
          { id: GAME_ID, status: 'closed', outcome: 'confirmed' },
          { id: THIRD, status: 'unconfirmed', outcome: 'unconfirmed' },
        ],
      });
    });

    describe('when a send fails (#1022)', () => {
      const ids = [GAME_ID, OTHER, THIRD];
      const games = ids.map((id) => feedFor(id));
      const unseen = ids.map((id) => listedAs(id, false));
      /** Each game's GetEndGameWindowData answered by `replies` (default: accepted); the read-back shows every game seen. */
      function failing(replies: Record<number, Partial<ReplyFrame>>) {
        const sent: number[] = [];
        let lists = 0;
        const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
          if (req.method === Method.GetEndGameWindowData) {
            const id = req.body.int32();
            sent.push(id);
            return replies[id] ?? { body: (w) => w.bool(false) };
          }
          if (req.method === Method.GetMyGames) {
            // The preview's and the confirm's plans read the list unseen; the read-back reads every game seen.
            return { body: (w) => writeMyGamesReturn(w, lists++ < 2 ? unseen : ids.map((id) => listedAs(id, true))) };
          }
          throw new Error(`unexpected method ${req.method}`);
        };
        return { sent, warapp };
      }

      it('a war.app refusal marks that game refused and still sends the rest', async () => {
        const s = failing({ [OTHER]: { error: { code: 17, message: 'no' } } });
        h = await liveHarness({ pages: SIGNED_IN, feed: [...games, ...games], warapp: s.warapp });
        const p = payload(await confirmed({ game_ids: ids }));
        expect(s.sent).toEqual(ids);
        expect(p).toMatchObject({
          status: 'unconfirmed',
          outcome: 'unconfirmed',
          games: [
            { id: GAME_ID, status: 'closed', outcome: 'confirmed' },
            { id: OTHER, status: 'refused', outcome: 'not_applied', warning: expect.stringMatching(/war\.app refused it/) },
            { id: THIRD, status: 'closed', outcome: 'confirmed' },
          ],
        });
      });

      it('no answer marks that game unknown and sends none of the rest (never resent)', async () => {
        const s = failing({ [OTHER]: { msgNum: 999 } });
        h = await liveHarness({ pages: SIGNED_IN, feed: [...games, ...games], warapp: s.warapp });
        const p = payload(await confirmed({ game_ids: ids }));
        expect(s.sent).toEqual([GAME_ID, OTHER]);
        expect(p).toMatchObject({
          status: 'unknown',
          outcome: 'unknown',
          games: [
            { id: GAME_ID, status: 'closed', outcome: 'confirmed' },
            { id: OTHER, status: 'unknown', outcome: 'unknown', warning: expect.stringMatching(/never resend blindly/) },
            { id: THIRD, status: 'not-sent', outcome: 'not_applied', warning: expect.stringMatching(/earlier game's request failed/) },
          ],
        });
      });

      it('a first request that never left throws "not sent": nothing changed, nothing else sent', async () => {
        const s = failing({});
        h = await liveHarness({ pages: SIGNED_IN, feed: [...games, ...games], warapp: s.warapp });
        const harness = h;
        const env = harness.env;
        const email = env.WARAPP_EMAIL!;
        // Once both plans have read the three games from GameFeed (six reads), the email reads as unset: the first
        // GetEndGameWindowData fails before it leaves.
        const armed = () => harness.calls.length >= 2 * ids.length;
        Object.defineProperty(env, 'WARAPP_EMAIL', { configurable: true, enumerable: true, get: () => (armed() ? undefined : email) });
        let res: Awaited<ReturnType<typeof confirmed>>;
        try {
          res = await confirmed({ game_ids: ids });
        } finally {
          Object.defineProperty(env, 'WARAPP_EMAIL', { configurable: true, enumerable: true, writable: true, value: email });
        }
        expect(res.isError).toBe(true);
        expect(textOf(res)).toMatch(/The request was not sent \(.+\), so nothing changed\./);
        expect(s.sent).toEqual([]);
      });
    });

    it('refuses both game_id and game_ids, or neither', async () => {
      h = await liveHarness({ pages: SIGNED_IN, feed: [FINISHED] });
      for (const args of [{}, { game_id: GAME_ID, game_ids: [GAME_ID] }]) {
        const res = await h.call('warapp_close_finished_game', args);
        expect(res.isError).toBe(true);
        expect(textOf(res)).toMatch(/game_id.*game_ids|exactly one/i);
      }
    });
  });
});
