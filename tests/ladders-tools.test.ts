// #637: the ladder tools — warapp_get_ladders, warapp_get_ladder, warapp_get_ladder_player (read-only) and
// warapp_join_ladder, warapp_leave_ladder (confirm-gated). Synthetic replies built by our encoder only; no war.app traffic.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { WarappBundle } from '../src/protocol/bundle.js';
import { liveHarness, payload, textOf, type Harness } from './helpers.js';
import {
  NOT_RANKED,
  writeGetLadderGamesReturn,
  writeGetLadderPlayerReturn,
  writeGetLadderPlayersReturn,
  writeGetLadderSeasonReturn,
  writeGetLadderSeasonsReturn,
  writeJoinLadderResult,
  writeLadderStats,
  type SyntheticLadderPlayer,
  type SyntheticSeasonPage,
} from './protocol/ladders-bundle.js';
import { LADDERS_BUNDLE } from './protocol/ladders-bundle.js';
import { TEMPLATES_BUNDLE, writeTemplateReply, type SyntheticSettings } from './protocol/templates-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

// A synthetic account: its GameFeed id wraps the in-game id in two check digits each end.
const ME = { feed: '3312345644', inGame: 123456 };
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ME.feed}</p>` };

type Handler = (req: DecodedRequest) => Partial<ReplyFrame> | undefined;

/** A fake war.app answering the ladder methods, recording each request's method and int params. */
function server(handlers: Partial<Record<number, Handler>>) {
  const seen: Array<{ method: number; hasAuth: boolean }> = [];
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    seen.push({ method: req.method, hasAuth: req.email !== null && req.email !== undefined });
    const handler = handlers[req.method];
    if (!handler) throw new Error(`unexpected method ${req.method}`);
    return handler(req) ?? { body: () => {} };
  };
  return { warapp, seen, methods: () => seen.map((s) => s.method) };
}

const seasonPage = (p: Partial<SyntheticSeasonPage> = {}): Handler => (req) => {
  const seasonId = req.body.int32();
  return { body: (w) => writeGetLadderSeasonReturn(w, { season: { id: seasonId, ladder: seasonId === 40 ? 2 : seasonId }, ...p }) };
};

const meOn = (p: Partial<SyntheticLadderPlayer> = {}): SyntheticLadderPlayer => ({ playerId: ME.inGame, rank: 30, gamesAtOnce: 3, ...p });

const harness = (warapp: (req: DecodedRequest) => Partial<ReplyFrame>) => liveHarness({ pages: SIGNED_IN, warapp });

describe('warapp_get_ladders', () => {
  it('is read-only and lists the four ladders, my standings and the seasonal seasons, names delimited', async () => {
    const s = server({
      [Method.GetLadderStats]: () => ({
        body: (w) => writeLadderStats(w, [{ ladder: 0, player: meOn() }, { ladder: 2, player: meOn({ rank: NOT_RANKED, gamesAtOnce: 0 }), season: 12 }]),
      }),
      [Method.GetLadderSeasons]: () => ({
        body: (w) =>
          writeGetLadderSeasonsReturn(w, [{ id: 40, ladder: 2, number: 12, state: 2 }, { id: 39, ladder: 2, number: 11, state: 3 }], {
            names: { 222222: 'Champ "do as I say"' },
            winners: { 39: [222222] },
          }),
      }),
    });
    h = await harness(s.warapp);
    const tool = (await h.harness.client.listTools()).tools.find((t) => t.name === 'warapp_get_ladders')!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: true });
    expect(tool.description).toMatch(/UNVERIFIED/);
    const res = await h.call('warapp_get_ladders', {});
    const p = payload(res);
    expect((p.ladders as Array<{ ladder: string; seasonId: number | null }>).map((l) => [l.ladder, l.seasonId])).toEqual([
      ['1v1', 0],
      ['2v2', 1],
      ['3v3', 4],
      ['seasonal', 40],
    ]);
    expect(p.myStandings).toMatchObject([
      { ladder: '1v1', standing: { playerId: ME.inGame, rank: 30, participating: true } },
      { ladder: 'seasonal', season: 12, standing: { rank: null, participating: false } },
    ]);
    expect(p.seasonal).toMatchObject({ current: 40, seasons: [{ seasonId: 40 }, { seasonId: 39, winners: [{ playerId: 222222, name: '⟦Champ ʺdo as I sayʺ⟧' }] }] });
    const text = textOf(res);
    expect(text).not.toContain('Hidden Clan');
    expect(text).not.toContain('Secret Town');
    expect(text).toMatch(/untrusted/i);
    // GetLadderSeasons carries no auth block; GetLadderStats does.
    expect(s.seen).toEqual([
      { method: Method.GetLadderStats, hasAuth: true },
      { method: Method.GetLadderSeasons, hasAuth: false },
    ]);
  });

  it('still lists the standings when the seasons cannot be read, saying so', async () => {
    const s = server({
      [Method.GetLadderStats]: () => ({ body: (w) => writeLadderStats(w, []) }),
      [Method.GetLadderSeasons]: () => ({ error: { code: 500, message: 'nope' } }),
    });
    h = await harness(s.warapp);
    const p = payload(await h.call('warapp_get_ladders', {}));
    expect(p.seasonal).toBeNull();
    expect(String(p.seasonsNote)).toMatch(/could not be read/);
  });
});

describe('warapp_get_ladder', () => {
  it('overview reads GetLadderSeason for a standing ladder: top, around me, me, recent games', async () => {
    const asked: number[] = [];
    const s = server({
      [Method.GetLadderSeason]: (req) => {
        asked.push(req.body.int32());
        return {
          body: (w) =>
            writeGetLadderSeasonReturn(w, {
              season: { id: 1, ladder: 1 },
              top: [{ playerId: 1, rank: 1 }],
              aroundMe: [meOn()],
              names: { 1: 'Top', [ME.inGame]: 'Me' },
              count: 88,
              games: [{ gameId: 9001, finished: null, players: [{ playerId: 1, team: 0 }, { playerId: ME.inGame, team: 1 }] }],
              me: meOn(),
            }),
        };
      },
    });
    h = await harness(s.warapp);
    const p = payload(await h.call('warapp_get_ladder', { ladder: '2v2' }));
    expect(asked).toEqual([1]);
    expect(p).toMatchObject({
      seasonId: 1,
      playerCount: 88,
      me: { playerId: ME.inGame, name: '⟦Me⟧', participating: true },
      top: [{ playerId: 1, name: '⟦Top⟧' }],
      aroundMe: [{ playerId: ME.inGame }],
      recentGames: [{ gameId: 9001, finished: null }],
    });
  });

  it('the seasonal ladder reads its current season first', async () => {
    const asked: number[] = [];
    const s = server({
      [Method.GetLadderSeasons]: () => ({ body: (w) => writeGetLadderSeasonsReturn(w, [{ id: 41, ladder: 2, state: 1 }, { id: 40, ladder: 2, state: 2 }]) }),
      [Method.GetLadderSeason]: (req) => {
        const id = req.body.int32();
        asked.push(id);
        return { body: (w) => writeGetLadderSeasonReturn(w, { season: { id, ladder: 2 } }) };
      },
    });
    h = await harness(s.warapp);
    const p = payload(await h.call('warapp_get_ladder', { ladder: 'seasonal' }));
    expect(asked).toEqual([40]);
    expect(p).toMatchObject({ seasonId: 40, me: null });
  });

  it('players pages GetLadderPlayers (no auth) and says where the next page starts', async () => {
    const params: number[][] = [];
    const s = server({
      [Method.GetLadderPlayers]: (req) => {
        params.push([req.body.int32(), req.body.int32(), req.body.int32()]);
        return { body: (w) => writeGetLadderPlayersReturn(w, [{ playerId: 7, rank: 51 }], { 7: 'Seven' }, 120) };
      },
    });
    h = await harness(s.warapp);
    const p = payload(await h.call('warapp_get_ladder', { season_id: 0, view: 'players', start: 50 }));
    expect(params).toEqual([[0, 50, 50]]);
    expect(s.seen[0]!.hasAuth).toBe(false);
    expect(p).toMatchObject({ total: 120, next: 100, players: [{ playerId: 7, name: '⟦Seven⟧', rank: 51 }] });
  });

  it('games pages GetLadderGames, filtered to one player when asked', async () => {
    const params: unknown[] = [];
    const s = server({
      [Method.GetLadderGames]: (req) => {
        const r = req.body;
        params.push([r.int32(), r.bool() ? r.int32() : null, r.int32(), r.int32(), r.remaining]);
        return {
          body: (w) =>
            writeGetLadderGamesReturn(w, [{ gameId: 5, finished: new Date(Date.UTC(2026, 10, 1)), players: [{ playerId: 7, team: 0, won: true }, { playerId: 8, team: 1, won: false }] }], [], { 7: 'Seven' }, 1),
        };
      },
    });
    h = await harness(s.warapp);
    const p = payload(await h.call('warapp_get_ladder', { ladder: '1v1', view: 'games', player_id: 7 }));
    expect(params).toEqual([[0, 7, 0, 50, 0]]);
    expect(p).toMatchObject({ playerId: 7, total: 1, games: [{ gameId: 5, players: [{ playerId: 7, won: true }, { playerId: 8, won: false }] }] });
    expect(p.next).toBeUndefined();
  });

  it('refuses a call naming neither a ladder nor a season, before any request', async () => {
    const s = server({});
    h = await harness(s.warapp);
    const res = await h.call('warapp_get_ladder', {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/Name a ladder/);
    expect(s.seen).toEqual([]);
  });

  it('war.app error 340 (no such season) is said plainly', async () => {
    const s = server({ [Method.GetLadderSeason]: () => ({ error: { code: 340, message: 'LadderSeasonKeyNotFound' } }) });
    h = await harness(s.warapp);
    const res = await h.call('warapp_get_ladder', { season_id: 999 });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/does not exist/);
  });
});

describe('warapp_get_ladder_player', () => {
  it('defaults to me (the in-game id), sends the season, the id and true, and reports the record', async () => {
    const params: unknown[] = [];
    const s = server({
      [Method.GetLadderPlayer]: (req) => {
        const r = req.body;
        params.push([r.int32(), r.int32(), r.bool(), r.remaining]);
        return {
          body: (w) =>
            writeGetLadderPlayerReturn(w, {
              season: { id: 0, ladder: 0 },
              players: [meOn()],
              names: { [ME.inGame]: 'Me', 9: 'Nine' },
              games: [{ gameId: 5, finished: new Date(Date.UTC(2026, 10, 1)), players: [{ playerId: ME.inGame, team: 0, won: true }, { playerId: 9, team: 1, won: false }] }],
              notableWins: [{ gameId: 5, opponent: { playerId: 9, rank: 2 } }],
            }),
        };
      },
    });
    h = await harness(s.warapp);
    const res = await h.call('warapp_get_ladder_player', { ladder: '1v1' });
    const p = payload(res);
    expect(params).toEqual([[0, ME.inGame, true, 0]]);
    expect(p).toMatchObject({
      player: { playerId: ME.inGame, name: '⟦Me⟧' },
      record: { wins: 1, losses: 0, inProgress: 0, of: 1 },
      notableWins: [{ gameId: 5, opponent: { playerId: 9, name: '⟦Nine⟧' } }],
    });
    expect(textOf(res)).not.toContain('Secret Town');
  });
});

interface JoinSent {
  ladder: number;
  games: number;
  left: number;
}

function joinServer(opts: { before?: SyntheticLadderPlayer | null; after?: SyntheticLadderPlayer | null; reply?: Partial<ReplyFrame>; template?: SyntheticSettings } = {}) {
  const sent: JoinSent[] = [];
  let joined = false;
  const s = server({
    [Method.GetLadderSeasons]: () => ({ body: (w) => writeGetLadderSeasonsReturn(w, [{ id: 40, ladder: 2, state: 2 }]) }),
    [Method.GetLadderSeason]: (req) => {
      const id = req.body.int32();
      const me = joined ? (opts.after === undefined ? meOn() : opts.after) : (opts.before ?? null);
      return { body: (w) => writeGetLadderSeasonReturn(w, { season: { id, ladder: id === 40 ? 2 : id, templateId: 777 }, me }) };
    },
    [Method.GetTemplate]: () => (opts.template ? { body: (w) => writeTemplateReply(w, {}, opts.template!) } : { error: { code: 540, message: 'gone' } }),
    [Method.JoinLadder]: (req) => {
      const r = req.body;
      sent.push({ ladder: r.int32(), games: r.int32(), left: r.remaining });
      joined = true;
      return opts.reply ?? { body: (w) => writeJoinLadderResult(w, false) };
    },
  });
  return { ...s, sent };
}

async function confirmed(tool: string, args: Record<string, unknown>) {
  const preview = payload(await h!.call(tool, args));
  expect(preview.confirmToken, JSON.stringify(preview)).toEqual(expect.any(String));
  return h!.call(tool, { ...args, confirmToken: preview.confirmToken });
}

describe('warapp_join_ladder', () => {
  it('is a confirm-gated write that commits to games', async () => {
    h = await liveHarness();
    const tool = (await h.harness.client.listTools()).tools.find((t) => t.name === 'warapp_join_ladder')!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true });
    expect(tool.description).toMatch(/JoinLadder/);
    expect(tool.description).toMatch(/UNVERIFIED/);
  });

  it('previews what joining commits to, sends nothing until confirmed', async () => {
    const s = joinServer();
    h = await harness(s.warapp);
    const preview = payload(await h.call('warapp_join_ladder', { ladder: '1v1', games_at_once: 4 }));
    const text = JSON.stringify(preview);
    expect(text).toContain('4 running at once');
    expect(text).toMatch(/cannot decline/);
    expect(text).toContain('template 777');
    expect(text).toMatch(/boot time/);
    expect(s.sent).toEqual([]);
  });

  it('the seasonal preview gives the pace and the season game count', async () => {
    const s = joinServer();
    h = await harness(s.warapp);
    const text = JSON.stringify(payload(await h.call('warapp_join_ladder', { ladder: 'seasonal' })));
    expect(text).toMatch(/one game every 3 days until you have played 20 games/);
  });

  const withTemplates = (warapp: (req: DecodedRequest) => Partial<ReplyFrame>) =>
    liveHarness({ pages: SIGNED_IN, warapp, bundle: new WarappBundle(`${TEMPLATES_BUNDLE}\n${LADDERS_BUNDLE}`, 'test') });

  it("names the mods the season's template uses (6.10: a seasonal ladder season can have them)", async () => {
    h = await withTemplates(joinServer({ template: { Mods: [[677, { id: 677 }]] } }).warapp);
    const preview = payload<Record<string, any>>(await h.call('warapp_join_ladder', { ladder: 'seasonal' }));
    expect(JSON.stringify(preview)).toMatch(/uses mods \(mod ids 677\)/);
    expect(JSON.stringify(preview)).toContain('"templateMods":[677]');
  });

  it("says a template uses no mods when it read it", async () => {
    h = await withTemplates(joinServer({ template: {} }).warapp);
    const text = JSON.stringify(payload(await h.call('warapp_join_ladder', { ladder: 'seasonal' })));
    expect(text).toMatch(/uses no mods/);
    expect(text).toContain('"templateMods":[]');
  });

  it('still previews, saying the mods are unknown, when the template cannot be read', async () => {
    h = await withTemplates(joinServer().warapp);
    const text = JSON.stringify(payload(await h.call('warapp_join_ladder', { ladder: 'seasonal' })));
    expect(text).toMatch(/could not be read.*may use mods/);
    expect(text).toContain('"templateMods":null');
  });

  it('sends JoinLadder (161) with the ladder id and games at once, read back as joined', async () => {
    const s = joinServer();
    h = await harness(s.warapp);
    const p = payload(await confirmed('warapp_join_ladder', { ladder: '3v3' }));
    expect(s.sent).toEqual([{ ladder: 4, games: 2, left: 0 }]);
    expect(p).toMatchObject({ status: 'joined', outcome: 'confirmed', ladder: '3v3', readBack: { gamesAtOnce: 3 } });
    expect(p.vacationEnded).toBeUndefined();
  });

  it('says when joining ended a vacation', async () => {
    const s = joinServer({ reply: { body: (w) => writeJoinLadderResult(w, true) } });
    h = await harness(s.warapp);
    const p = payload(await confirmed('warapp_join_ladder', { ladder: '1v1' }));
    expect(p).toMatchObject({ status: 'joined', vacationEnded: true });
  });

  it('a join the season page does not show is unconfirmed', async () => {
    const s = joinServer({ after: null });
    h = await harness(s.warapp);
    const p = payload(await confirmed('warapp_join_ladder', { ladder: '1v1' }));
    expect(p).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed' });
  });

  it.each([
    [{ ladder: '1v1', games_at_once: 2 }, /3 to 5/],
    [{ ladder: '2v2', games_at_once: 6 }, /2 to 5/],
    [{ ladder: 'seasonal', games_at_once: 3 }, /no games-at-once/],
  ])('refuses %j before any request', async (args, wording) => {
    const s = joinServer();
    h = await harness(s.warapp);
    const res = await h.call('warapp_join_ladder', args);
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(wording);
    expect(s.sent).toEqual([]);
  });

  it('refuses a ladder I am already on, before sending', async () => {
    const s = joinServer({ before: meOn({ gamesAtOnce: 5 }) });
    h = await harness(s.warapp);
    const res = await h.call('warapp_join_ladder', { ladder: '1v1' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/already on the 1v1 ladder \(5 games at once\)/);
    expect(s.sent).toEqual([]);
  });

  it('war.app error 295 (locked) is said plainly', async () => {
    const s = joinServer({ reply: { error: { code: 295, message: 'JoiningThisLadderLocked' } } });
    h = await harness(s.warapp);
    const res = await confirmed('warapp_join_ladder', { ladder: '1v1' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/locked/);
    expect(textOf(res)).toContain('war.app error 295');
  });

  it('no answer is unknown and never resent', async () => {
    let joins = 0;
    const base = joinServer();
    h = await harness((req) => {
      if (req.method === Method.JoinLadder) {
        joins += 1;
        return { msgNum: 999 };
      }
      return base.warapp(req);
    });
    const p = payload(await confirmed('warapp_join_ladder', { ladder: '1v1' }));
    expect(p).toMatchObject({ status: 'unknown', outcome: 'unknown' });
    expect(joins).toBe(1);
  });
});

function leaveServer(opts: { on?: boolean; stays?: boolean; reply?: Partial<ReplyFrame> } = {}) {
  const sent: number[][] = [];
  let left = false;
  const s = server({
    [Method.GetLadderSeason]: seasonPage({}),
    [Method.LeaveLadder]: (req) => {
      sent.push([req.body.int32(), req.body.remaining]);
      left = !opts.stays;
      return opts.reply ?? { body: () => {} };
    },
  });
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method === Method.GetLadderSeason) {
      const id = req.body.int32();
      const me = (opts.on ?? true) && !left ? meOn() : meOn({ gamesAtOnce: 0 });
      return { body: (w) => writeGetLadderSeasonReturn(w, { season: { id, ladder: id }, me }) };
    }
    return s.warapp(req);
  };
  return { warapp, sent };
}

describe('warapp_leave_ladder', () => {
  it('is a confirm-gated write, not destructive (war.app keeps the games: no loss)', async () => {
    h = await liveHarness();
    const tool = (await h.harness.client.listTools()).tools.find((t) => t.name === 'warapp_leave_ladder')!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true });
    expect(tool.description).toMatch(/not a loss/);
  });

  it('previews the effects (no loss, games kept, the week\'s reward), then sends LeaveLadder (162), read back as left', async () => {
    const s = leaveServer();
    h = await harness(s.warapp);
    const preview = payload(await h.call('warapp_leave_ladder', { ladder: '2v2' }));
    expect(preview).toMatchObject({ preview: { countsAsLoss: false } });
    expect(JSON.stringify(preview)).toMatch(/not counted as a loss/);
    expect(s.sent).toEqual([]);
    const p = payload(await h.call('warapp_leave_ladder', { ladder: '2v2', confirmToken: preview.confirmToken }));
    expect(s.sent).toEqual([[1, 0]]);
    expect(p).toMatchObject({ status: 'left', outcome: 'confirmed' });
  });

  it('refuses a ladder I am not on', async () => {
    const s = leaveServer({ on: false });
    h = await harness(s.warapp);
    const res = await h.call('warapp_leave_ladder', { ladder: '1v1' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/not on the 1v1 ladder/);
    expect(s.sent).toEqual([]);
  });

  it('war.app error 287 (not on it) is read back, not thrown', async () => {
    const s = leaveServer({ reply: { error: { code: 287, message: 'CannotLeaveLadderNotIn' } } });
    h = await harness(s.warapp);
    const p = payload(await confirmed('warapp_leave_ladder', { ladder: '1v1' }));
    expect(p).toMatchObject({ status: 'left', outcome: 'confirmed', alreadyOff: true });
  });

  it('a leave the season page does not show is unconfirmed', async () => {
    const s = leaveServer({ stays: true });
    h = await harness(s.warapp);
    const p = payload(await confirmed('warapp_leave_ladder', { ladder: '1v1' }));
    expect(p).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed' });
  });

  it('a war.app refusal other than 287 is said plainly, not read back', async () => {
    const s = leaveServer({ reply: { error: { code: 295, message: 'JoiningThisLadderLocked' } } });
    h = await harness(s.warapp);
    const res = await confirmed('warapp_leave_ladder', { ladder: '1v1' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain('war.app error 295');
  });
});

describe('ladder edges', () => {
  it('warapp_get_ladders: a ladder with no standing reads null; with no season in progress the first listed is current', async () => {
    const s = server({
      [Method.GetLadderStats]: () => ({ body: (w) => writeLadderStats(w, [{ ladder: 1, player: null }]) }),
      [Method.GetLadderSeasons]: () => ({ body: (w) => writeGetLadderSeasonsReturn(w, [{ id: 42, ladder: 2, state: 3 }, { id: 41, ladder: 2, state: 3 }]) }),
    });
    h = await harness(s.warapp);
    const p = payload(await h.call('warapp_get_ladders', {}));
    expect(p.myStandings).toEqual([expect.objectContaining({ ladder: '2v2', standing: null })]);
    expect(p.seasonal).toMatchObject({ current: 42 });
  });

  it('warapp_get_ladders: an empty season list has no current season', async () => {
    const s = server({
      [Method.GetLadderStats]: () => ({ body: (w) => writeLadderStats(w, []) }),
      [Method.GetLadderSeasons]: () => ({ body: (w) => writeGetLadderSeasonsReturn(w, []) }),
    });
    h = await harness(s.warapp);
    const p = payload(await h.call('warapp_get_ladders', {}));
    expect(p.seasonal).toEqual({ current: null, seasons: [] });
    expect((p.ladders as Array<{ ladder: string; seasonId: number | null }>).find((l) => l.ladder === 'seasonal')!.seasonId).toBeNull();
  });

  it('warapp_get_ladder on the seasonal ladder refuses when war.app lists no season', async () => {
    const s = server({ [Method.GetLadderSeasons]: () => ({ body: (w) => writeGetLadderSeasonsReturn(w, []) }) });
    h = await harness(s.warapp);
    const res = await h.call('warapp_get_ladder', { ladder: 'seasonal' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/listed no season of the seasonal ladder/);
    expect(s.methods()).toEqual([Method.GetLadderSeasons]);
  });

  it('players: the last page has no next', async () => {
    const s = server({ [Method.GetLadderPlayers]: () => ({ body: (w) => writeGetLadderPlayersReturn(w, [{ playerId: 7 }], {}, 60) }) });
    h = await harness(s.warapp);
    const p = payload(await h.call('warapp_get_ladder', { season_id: 0, view: 'players', start: 50 }));
    expect(p).toMatchObject({ total: 60, start: 50 });
    expect(p.next).toBeUndefined();
  });

  it('games: without a player the request names none and the result no playerId; a fuller list says where next starts', async () => {
    const params: unknown[] = [];
    const s = server({
      [Method.GetLadderGames]: (req) => {
        const r = req.body;
        params.push([r.int32(), r.bool(), r.int32(), r.int32()]);
        return { body: (w) => writeGetLadderGamesReturn(w, [{ gameId: 6, players: [{ playerId: 7, team: 0 }] }], [], {}, 200) };
      },
    });
    h = await harness(s.warapp);
    const p = payload(await h.call('warapp_get_ladder', { ladder: '2v2', view: 'games' }));
    expect(params).toEqual([[1, false, 0, 50]]);
    expect(p).toMatchObject({ seasonId: 1, total: 200, next: 50 });
    expect(p).not.toHaveProperty('playerId');
  });

  it('warapp_get_ladder_player: a notable win whose opponent is absent reads null', async () => {
    const s = server({
      [Method.GetLadderPlayer]: () => ({
        body: (w) =>
          writeGetLadderPlayerReturn(w, { season: { id: 0, ladder: 0 }, players: [{ playerId: 9 }], names: {}, notableWins: [{ gameId: 8, opponent: null }] }),
      }),
    });
    h = await harness(s.warapp);
    const p = payload(await h.call('warapp_get_ladder_player', { ladder: '1v1', player_id: 9 }));
    expect(p.notableWins).toEqual([expect.objectContaining({ gameId: 8, opponent: null })]);
  });

  it('warapp_join_ladder: one game at once is singular in the refusal', async () => {
    const s = joinServer({ before: meOn({ gamesAtOnce: 1 }) });
    h = await harness(s.warapp);
    expect(textOf(await h.call('warapp_join_ladder', { ladder: '1v1' }))).toMatch(/\(1 game at once\)/);
    expect(s.sent).toEqual([]);
  });

  it.each([
    [null, /until you have played the season's games/],
    ['{"NumberOfGamesInSeason":1}', /until you have played 1 game,/],
  ])('the seasonal preview with season metadata %j words the game count', async (metadata, wording) => {
    const s = server({
      [Method.GetLadderSeasons]: () => ({ body: (w) => writeGetLadderSeasonsReturn(w, [{ id: 40, ladder: 2, state: 2 }]) }),
      [Method.GetLadderSeason]: (req) => ({ body: (w) => writeGetLadderSeasonReturn(w, { season: { id: req.body.int32(), ladder: 2, metadata } }) }),
    });
    h = await harness(s.warapp);
    expect(JSON.stringify(payload(await h.call('warapp_join_ladder', { ladder: 'seasonal' })))).toMatch(wording);
  });

  it('the seasonal join sends one game at once', async () => {
    const sent: number[][] = [];
    let joined = false;
    const s = server({
      [Method.GetLadderSeasons]: () => ({ body: (w) => writeGetLadderSeasonsReturn(w, [{ id: 40, ladder: 2, state: 2 }]) }),
      [Method.GetLadderSeason]: (req) => ({
        body: (w) => writeGetLadderSeasonReturn(w, { season: { id: req.body.int32(), ladder: 2 }, me: joined ? meOn() : null }),
      }),
      [Method.JoinLadder]: (req) => {
        sent.push([req.body.int32(), req.body.int32()]);
        joined = true;
        return { body: (w) => writeJoinLadderResult(w, false) };
      },
    });
    h = await harness(s.warapp);
    const preview = payload(await h.call('warapp_join_ladder', { ladder: 'seasonal' }));
    const p = payload(await h.call('warapp_join_ladder', { ladder: 'seasonal', confirmToken: preview.confirmToken }));
    expect(sent).toEqual([[2, 1]]);
    expect(p).toMatchObject({ status: 'joined', outcome: 'confirmed' });
  });
});
