// #637: the ladder reply parsers (src/ladders.ts) over the synthetic mini-bundle. Every value is made up.
import { describe, expect, it } from 'vitest';
import {
  LADDERS,
  ladderOf,
  LadderFormatError,
  readLadderGames,
  readLadderPlayer,
  readLadderPlayers,
  readLadderSeason,
  readLadderSeasons,
  readLadderStats,
  readJoinLadderResult,
} from '../src/ladders.js';
import { WarappBundle } from '../src/protocol/bundle.js';
import { Reader, Writer } from '../src/protocol/codec.js';
import {
  LADDERS_BUNDLE,
  NOT_RANKED,
  writeGetLadderGamesReturn,
  writeGetLadderPlayerReturn,
  writeGetLadderPlayersReturn,
  writeGetLadderSeasonReturn,
  writeGetLadderSeasonsReturn,
  writeJoinLadderResult,
  writeLadderStats,
} from './protocol/ladders-bundle.js';

const bundle = new WarappBundle(`var W={};\n${LADDERS_BUNDLE}`, 'test');
const body = (write: (w: Writer) => void) => {
  const w = new Writer();
  write(w);
  return new Reader(w.bytes());
};

describe('the ladder table', () => {
  it('names the four ladders by their LadderEnum ids, and finds one by key or id', () => {
    expect(Object.fromEntries(Object.entries(LADDERS).map(([k, l]) => [k, l.id]))).toEqual({ '1v1': 0, '2v2': 1, seasonal: 2, '3v3': 4 });
    expect(ladderOf(4)?.key).toBe('3v3');
    expect(ladderOf(3)).toBeUndefined();
    expect(LADDERS.seasonal.gamesAtOnce).toBeNull();
    expect(LADDERS['1v1'].gamesAtOnce).toEqual({ min: 3, max: 5 });
  });
});

describe('readLadderStats (GetLadderStats)', () => {
  it('reads each ladder the account has a standing on, through the allowlist', () => {
    const r = body((w) =>
      writeLadderStats(w, [
        { ladder: 0, player: { playerId: 123456, rank: 5, rating: 1850.25, gamesAtOnce: 3 } },
        { ladder: 2, player: { playerId: 123456, rank: NOT_RANKED, gamesAtOnce: 0 }, season: 12 },
        { ladder: 1, player: null },
      ]),
    );
    const stats = readLadderStats(bundle, r);
    expect(r.remaining).toBe(0);
    expect(stats).toHaveLength(3);
    expect(stats[0]).toMatchObject({
      ladder: '1v1',
      season: 0,
      standing: { playerId: 123456, rank: 5, rating: 1850.25, participating: true, gamesAtOnce: 3, league: 'silver', bestLeague: 'gold' },
    });
    expect(stats[0]!.standing!.trueSkill).toEqual({ mean: 25.5, sd: 1.25 });
    expect(stats[1]).toMatchObject({ ladder: 'seasonal', season: 12, standing: { rank: null, participating: false } });
    expect(stats[2]!.standing).toBeNull();
    expect(JSON.stringify(stats)).not.toContain('Secret Town');
  });

  it('an absent result is an empty list', () => {
    expect(readLadderStats(bundle, body((w) => w.bool(false)))).toEqual([]);
  });
});

describe('readLadderSeasons (GetLadderSeasons)', () => {
  it('reads the seasonal ladder seasons: state, template, dates, games, winners by id and name only', () => {
    const seasons = readLadderSeasons(
      bundle,
      body((w) =>
        writeGetLadderSeasonsReturn(w, [{ id: 40, ladder: 2, number: 12, state: 2, templateId: 555 }, { id: 39, ladder: 2, number: 11, state: 3, templateId: 554 }], {
          names: { 222222: 'Winner' },
          templates: { 555: 'Synthetic Template' },
          winners: { 39: [222222] },
        }),
      ),
    );
    expect(seasons[0]).toEqual({
      seasonId: 40,
      ladder: 'seasonal',
      number: 12,
      state: 'in-progress',
      templateId: 555,
      template: 'Synthetic Template',
      start: '2026-11-01T00:00:00.000Z',
      end: '2026-12-31T00:00:00.000Z',
      lengthDays: 60,
      gamesInSeason: 20,
      winners: [],
    });
    expect(seasons[1]).toMatchObject({ seasonId: 39, state: 'finished', template: null, winners: [{ playerId: 222222, name: 'Winner' }] });
    expect(JSON.stringify(seasons)).not.toContain('Hidden Clan');
  });

  it('a season whose metadata does not parse keeps its ids, its dates null', () => {
    const [s] = readLadderSeasons(bundle, body((w) => writeGetLadderSeasonsReturn(w, [{ id: 1, ladder: 2, metadata: 'not json' }])));
    expect(s).toMatchObject({ seasonId: 1, start: null, end: null, gamesInSeason: null });
  });
});

describe('readLadderSeason (GetLadderSeason)', () => {
  const page = () =>
    readLadderSeason(
      bundle,
      body((w) =>
        writeGetLadderSeasonReturn(w, {
          season: { id: 0, ladder: 0, metadata: null },
          top: [{ playerId: 1, rank: 1 }, { playerId: 2, rank: 2 }],
          aroundMe: [{ playerId: 2, rank: 2 }, { playerId: 123456, rank: 30 }],
          names: { 1: 'Top', 2: 'Second', 123456: 'Me', 3: 'Third' },
          gamePlayers: [{ playerId: 3, rating: 1700 }],
          count: 412,
          games: [{ gameId: 9001, finished: new Date(Date.UTC(2026, 10, 20)), players: [{ playerId: 1, team: 0, won: true }, { playerId: 3, team: 1, won: false }] }],
          me: { playerId: 123456, rank: 30, gamesAtOnce: 4 },
        }),
      ),
    );

  it('reads the season, the count, the top, the players around me (no repeat), my standing and the recent games', () => {
    const p = page();
    expect(p.season).toMatchObject({ seasonId: 0, ladder: '1v1' });
    expect(p.template).toBe('Synthetic Template');
    expect(p.playerCount).toBe(412);
    expect(p.top.map((x) => [x.playerId, x.name])).toEqual([[1, 'Top'], [2, 'Second']]);
    expect(p.aroundMe.map((x) => x.playerId)).toEqual([123456]);
    expect(p.me).toMatchObject({ playerId: 123456, name: 'Me', rank: 30, gamesAtOnce: 4, participating: true });
    expect(p.games).toEqual([
      {
        gameId: 9001,
        seasonId: 0,
        finished: '2026-11-20T00:00:00.000Z',
        players: [
          { playerId: 1, name: 'Top', team: 0, won: true },
          { playerId: 3, name: 'Third', team: 1, won: false },
        ],
      },
    ]);
    const text = JSON.stringify(p);
    expect(text).not.toContain('Hidden');
    expect(text).not.toContain('Secret Town');
  });

  it('a season page without me reads me as null', () => {
    const p = readLadderSeason(bundle, body((w) => writeGetLadderSeasonReturn(w, { season: { id: 4, ladder: 4 } })));
    expect(p.me).toBeNull();
    expect(p.aroundMe).toEqual([]);
  });
});

describe('readLadderPlayers / readLadderGames (the paged lists)', () => {
  it('reads a standings page and its total', () => {
    const p = readLadderPlayers(
      bundle,
      body((w) => writeGetLadderPlayersReturn(w, [{ playerId: 7, rank: 51 }, { playerId: 8, rank: NOT_RANKED, bestRank: NOT_RANKED }], { 7: 'Seven', 8: null }, 900)),
    );
    expect(p.total).toBe(900);
    expect(p.players.map((x) => [x.playerId, x.name, x.rank, x.bestRank])).toEqual([
      [7, 'Seven', 51, 4],
      [8, null, null, null],
    ]);
  });

  it('reads a games page with its players and total, an unfinished game with no winner', () => {
    const g = readLadderGames(
      bundle,
      body((w) => writeGetLadderGamesReturn(w, [{ gameId: 1, finished: null, players: [{ playerId: 7, team: 0 }, { playerId: 8, team: 1 }] }], [], { 7: 'Seven' }, 3)),
    );
    expect(g.total).toBe(3);
    expect(g.games[0]).toEqual({ gameId: 1, seasonId: 0, finished: null, players: [{ playerId: 7, name: 'Seven', team: 0, won: null }, { playerId: 8, name: null, team: 1, won: null }] });
  });
});

describe('readLadderPlayer (GetLadderPlayer)', () => {
  it('reads the player, its teammates, notable wins, rating history and games, through the allowlist', () => {
    const p = readLadderPlayer(
      bundle,
      body((w) =>
        writeGetLadderPlayerReturn(w, {
          season: { id: 1, ladder: 1 },
          players: [{ playerId: 7, rank: 3 }, { playerId: 8, rank: 3, rating: 1500 }],
          names: { 7: 'Seven', 8: 'Eight', 9: 'Nine' },
          history: [{ at: 2, rank: 10, rating: 1600.5 }, { at: 1, rank: NOT_RANKED, rating: 1500 }],
          notableWins: [{ gameId: 77, opponent: { playerId: 9, rank: 1 } }],
          games: [
            { gameId: 5, finished: new Date(Date.UTC(2026, 10, 1)), players: [{ playerId: 7, team: 0, won: true }, { playerId: 9, team: 1, won: false }] },
            { gameId: 6, finished: new Date(Date.UTC(2026, 10, 2)), players: [{ playerId: 7, team: 0, won: false }, { playerId: 9, team: 1, won: true }] },
            { gameId: 8, finished: null, players: [{ playerId: 7, team: 0 }, { playerId: 9, team: 1 }] },
          ],
          teammates: [8],
        }),
      ),
      7,
    );
    expect(p.player).toMatchObject({ playerId: 7, name: 'Seven', rank: 3 });
    expect(p.teammates).toEqual([expect.objectContaining({ playerId: 8, name: 'Eight', rating: 1500 })]);
    expect(p.notableWins).toEqual([{ gameId: 77, at: '2026-11-28T12:00:00.000Z', opponent: expect.objectContaining({ playerId: 9, name: 'Nine', rank: 1 }) }]);
    expect(p.ratingHistory).toEqual([{ point: 1, rank: null, rating: 1500 }, { point: 2, rank: 10, rating: 1600.5 }]);
    expect(p.record).toEqual({ wins: 1, losses: 1, inProgress: 1, of: 3 });
    expect(JSON.stringify(p)).not.toContain('Secret Town');
  });

  it('a page that does not carry the player asked is a format error', () => {
    expect(() =>
      readLadderPlayer(bundle, body((w) => writeGetLadderPlayerReturn(w, { season: { id: 1, ladder: 1 }, players: [{ playerId: 8 }], names: {} })), 7),
    ).toThrow(LadderFormatError);
  });
});

describe('readJoinLadderResult', () => {
  it('reads the vacation-ended bool', () => {
    expect(readJoinLadderResult(body((w) => writeJoinLadderResult(w, true)))).toBe(true);
    expect(readJoinLadderResult(body((w) => writeJoinLadderResult(w, false)))).toBe(false);
    expect(readJoinLadderResult(body(() => {}))).toBeNull();
  });
});

describe('shape checks', () => {
  it('a LadderPlayer with the wrong field count is a format error', () => {
    const shortPlayer = LADDERS_BUNDLE.split('\n')
      .map((l) => (l.startsWith("'Lp.rd=") || l.startsWith('Lp.rd=') ? 'Lp.rd=function(a,b){var d=new Lp;d.p0=P.Ya(a);return d};' : l))
      .join('\n');
    expect(shortPlayer).not.toBe(LADDERS_BUNDLE);
    const broken = new WarappBundle(`var W={};\n${shortPlayer}`, 'test');
    expect(() => readLadderStats(broken, body((w) => w.bool(true).int32(1).bool(true).int32(0).bool(true).int32(5).int32(0)))).toThrow(LadderFormatError);
  });
});

// The parsers on odd shapes, driven with hand-made decoded records (a stand-in ClassReader hands them out in turn), so
// every refusal and every field of the wrong type is reached without a bundle reader for each shape.
describe('the ladder parsers on odd shapes', () => {
  const S = 'warlight.shared.';
  const rec = (type: string, ...vals: unknown[]): Record<string, unknown> =>
    Object.fromEntries([['$type', `${S}${type}`], ...vals.map((v, i) => [`f${i}`, v])]);
  const fake = (...objs: unknown[]) => {
    const q = [...objs];
    return { readClass: () => q.shift() };
  };
  const present = () => body((w) => w.bool(true));
  /** A LadderPlayer: the allowlisted fields at their read positions, every other field filler. */
  const lp = (playerId: unknown, o: Partial<Record<'bestLeague' | 'bestRank' | 'bestRating' | 'previousRank' | 'league' | 'rank' | 'rating' | 'since' | 'gamesAtOnce' | 'metadata', unknown>> = {}) =>
    rec(
      'LadderPlayer',
      o.bestLeague ?? 2,
      o.bestRank ?? 3,
      o.bestRating ?? 1500,
      o.previousRank ?? 4,
      o.league ?? 1,
      o.rank ?? 5,
      o.rating ?? 1400,
      0,
      o.since ?? null,
      o.gamesAtOnce ?? 3,
      0,
      o.metadata ?? null,
      playerId,
      0,
      0,
    );
  const season = (id: unknown, o: { ladder?: unknown; metadata?: unknown; number?: unknown; state?: unknown; template?: unknown } = {}) =>
    rec('LadderSeason', id, o.ladder ?? 2, o.metadata ?? null, o.number ?? 1, o.state ?? 2, o.template ?? null);
  const info2 = (name: unknown) => rec('PlayerInfo2', 0, 0, 0, 0, name, 0, 0, 0);
  const gameInfo = (game: unknown, players: unknown) => rec('LadderGameInfo', game, players);
  const game = (id: unknown, finished: unknown = null, seasonId: unknown = 0) => rec('LadderGame', finished, id, seasonId);
  const seat = (id: unknown, team: unknown, won: unknown) => rec('LadderGamePlayer', 0, '{}', id, team, won);

  it('readLadderStats: an absent list, a bad count, an absent item, an unknown ladder, no season and no standing', () => {
    expect(readLadderStats(fake(), body((w) => w.bool(true).int32(-1)))).toEqual([]);
    expect(() => readLadderStats(fake(), body((w) => w.bool(true).int32(65)))).toThrow(/65 ladder stats/);
    expect(() => readLadderStats(fake(), body((w) => w.bool(true).int32(-3)))).toThrow(LadderFormatError);
    const got = readLadderStats(fake(rec('LadderStat', 9, null, 'x')), body((w) => w.bool(true).int32(2).bool(false).bool(true)));
    expect(got).toEqual([{ ladder: null, season: null, standing: null }]);
    expect(() => readLadderStats(fake('not a record'), body((w) => w.bool(true).int32(1).bool(true)))).toThrow(/expected a LadderStat/);
  });

  it('a standing reads every field of the wrong type as null, and refuses one with no id', () => {
    const got = readLadderStats(
      fake(
        rec(
          'LadderStat',
          0,
          lp(77, { bestLeague: 99, bestRank: NOT_RANKED, bestRating: 0, previousRank: -1, league: 'gold', rank: 'x', rating: 'y', gamesAtOnce: 0, metadata: '{"TrueSkillMean":"25"}' }),
          0,
        ),
      ),
      body((w) => w.bool(true).int32(1).bool(true)),
    );
    expect(got[0]!.standing).toEqual({
      playerId: 77,
      name: null,
      rank: null,
      rating: null,
      bestRank: null,
      bestRating: null,
      previousRank: null,
      league: null,
      bestLeague: null,
      gamesAtOnce: 0,
      participating: false,
      since: null,
      trueSkill: null,
    });
    const one = (metadata: unknown) =>
      readLadderStats(fake(rec('LadderStat', 0, lp(1, { metadata }), 0)), body((w) => w.bool(true).int32(1).bool(true)))[0]!.standing!.trueSkill;
    expect(one('{not json')).toBeNull();
    expect(one(`"${'x'.repeat(10_001)}"`)).toBeNull();
    expect(one(42)).toBeNull();
    expect(one('{"TrueSkillMean":25,"TrueSkillStandardDeviation":8}')).toEqual({ mean: 25, sd: 8 });
    expect(() => readLadderStats(fake(rec('LadderStat', 0, lp('x'), 0)), body((w) => w.bool(true).int32(1).bool(true)))).toThrow(/lacks its id/);
    expect(() => readLadderStats(fake(rec('LadderStat', 0, lp(1, { gamesAtOnce: 'x' }), 0)), body((w) => w.bool(true).int32(1).bool(true)))).toThrow(
      /lacks its id/,
    );
  });

  describe('readLadderSeasons', () => {
    const ret = (names: unknown, seasons: unknown, templates: unknown, winners: unknown) => rec('GetLadderSeasonsReturn', names, seasons, templates, winners);

    it('no result is none; a reply of the wrong type or field count is refused', () => {
      expect(readLadderSeasons(fake(), body((w) => w.bool(false)))).toEqual([]);
      expect(() => readLadderSeasons(fake(rec('Other')), present())).toThrow(/no GetLadderSeasonsReturn/);
      expect(() => readLadderSeasons(fake(rec('GetLadderSeasonsReturn', 1, 2)), present())).toThrow(/has 2 fields, not 4/);
    });

    it('refuses a list that is not a list or runs too long, and a season with no id', () => {
      expect(() => readLadderSeasons(fake(ret(null, 'seasons', null, null)), present())).toThrow(/no season list/);
      expect(() => readLadderSeasons(fake(ret(null, Array(2001).fill(null), null, null)), present())).toThrow(/season: 2001 entries/);
      expect(() => readLadderSeasons(fake(ret(null, [season('x')], null, null)), present())).toThrow(/a LadderSeason lacks its id/);
    });

    it('skips malformed name, template and winner entries; unknown fields read as null; a winner with no name is null', () => {
      const got = readLadderSeasons(
        fake(
          ret(
            ['not a pair', ['x', null], [8001, null], [8002, info2(42)]],
            [null, season(5, { ladder: 99, metadata: '[1]', number: 'n', state: 9, template: 'x' }), season(6, { state: 'busy', template: 70 })],
            [[70, 'Named'], ['x', 'y'], [71, 3], 'junk'],
            [[5, [8001, 8002, 8003, 'x']], ['x', []], 'junk'],
          ),
        ),
        present(),
      );
      expect(got).toEqual([
        {
          seasonId: 5,
          ladder: null,
          number: null,
          state: null,
          templateId: null,
          template: null,
          start: null,
          end: null,
          lengthDays: null,
          gamesInSeason: null,
          winners: [
            { playerId: 8001, name: null },
            { playerId: 8002, name: null },
            { playerId: 8003, name: null },
          ],
        },
        expect.objectContaining({ seasonId: 6, ladder: 'seasonal', state: null, templateId: 70, template: 'Named', winners: [] }),
      ]);
    });

    it('a start date with no length has no end; a start that does not parse has neither', () => {
      const one = (metadata: string) => readLadderSeasons(fake(ret(null, [season(1, { metadata })], null, null)), present())[0]!;
      expect(one('{"StartDate":"2026-11-01T00:00:00Z"}')).toMatchObject({ start: '2026-11-01T00:00:00.000Z', end: null, lengthDays: null });
      expect(one('{"StartDate":"not a date","LengthInDays":7}')).toMatchObject({ start: null, end: null, lengthDays: 7 });
      expect(one('{"StartDate":5}')).toMatchObject({ start: null });
    });
  });

  describe('readLadderSeason', () => {
    const ret = (o: { around?: unknown; top?: unknown; names?: unknown; count?: unknown; games?: unknown; season?: unknown; template?: unknown; me?: unknown } = {}) =>
      rec('GetLadderSeasonReturn', o.around ?? null, o.top ?? null, o.names ?? null, 0, o.count ?? null, o.games ?? null, o.season === undefined ? season(1) : o.season, 0, o.template ?? null, o.me ?? null);

    it('refuses no result, the wrong field count, and a page with no season', () => {
      expect(() => readLadderSeason(fake(), body((w) => w.bool(false)))).toThrow(/no season in the reply/);
      expect(() => readLadderSeason(fake(rec('GetLadderSeasonReturn', 1)), present())).toThrow(/has 1 fields, not 10/);
      expect(() => readLadderSeason(fake(ret({ season: null })), present())).toThrow(/no LadderSeason/);
    });

    it('a page with no template name, no count and no players reads them as null or empty', () => {
      expect(readLadderSeason(fake(ret({ template: 7, count: 'many' })), present())).toMatchObject({
        template: null,
        playerCount: null,
        top: [],
        aroundMe: [],
        me: null,
        games: [],
      });
    });

    it('reads the recent games: absent games and games are skipped, odd seats read as null, a seat with no id is refused', () => {
      const got = readLadderSeason(
        fake(ret({ games: [null, gameInfo(null, []), gameInfo(game(301, null, 'x'), [null, seat(9, 'a', 'b')])] })),
        present(),
      );
      expect(got.games).toEqual([{ gameId: 301, seasonId: null, finished: null, players: [{ playerId: 9, name: null, team: null, won: null }] }]);
      expect(() => readLadderSeason(fake(ret({ games: [gameInfo(game('x'), [])] })), present())).toThrow(/a LadderGame lacks its id/);
      expect(() => readLadderSeason(fake(ret({ games: [gameInfo(game(1), [seat('x', 1, true)])] })), present())).toThrow(
        /a LadderGamePlayer lacks its id/,
      );
    });
  });

  it('readLadderPlayers / readLadderGames: no result is an empty page; the wrong field count is refused; a non-int total is null', () => {
    expect(readLadderPlayers(fake(), body((w) => w.bool(false)))).toEqual({ players: [], total: null });
    expect(() => readLadderPlayers(fake(rec('GetLadderPlayersReturn', 1)), present())).toThrow(/not 3/);
    expect(readLadderPlayers(fake(rec('GetLadderPlayersReturn', null, [lp(4)], 'x')), present())).toMatchObject({ players: [{ playerId: 4 }], total: null });
    expect(readLadderGames(fake(), body((w) => w.bool(false)))).toEqual({ games: [], total: null });
    expect(() => readLadderGames(fake(rec('GetLadderGamesReturn', 1)), present())).toThrow(/not 4/);
    expect(readLadderGames(fake(rec('GetLadderGamesReturn', null, null, 0, 'x')), present())).toEqual({ games: [], total: null });
  });

  describe('readLadderPlayer', () => {
    const ret = (o: { history?: unknown; players?: unknown; wins?: unknown; names?: unknown; games?: unknown; season?: unknown; teammates?: unknown } = {}) =>
      rec('GetLadderPlayerReturn', o.history ?? null, 0, o.players ?? [lp(10)], o.wins ?? null, o.names ?? null, o.games ?? null, o.season === undefined ? season(1) : o.season, 0, o.teammates ?? null);

    it('refuses no result, the wrong field count, no season and a notable win with no game id', () => {
      expect(() => readLadderPlayer(fake(), body((w) => w.bool(false)), 10)).toThrow(/no player in the reply/);
      expect(() => readLadderPlayer(fake(rec('GetLadderPlayerReturn', 1)), present(), 10)).toThrow(/not 9/);
      expect(() => readLadderPlayer(fake(ret({ season: null })), present(), 10)).toThrow(/no LadderSeason/);
      expect(() => readLadderPlayer(fake(ret({ wins: [rec('GetLadderPlayerNotableWin', null, 'x', null)] })), present(), 10)).toThrow(
        /a notable win lacks its game id/,
      );
    });

    it('drops history points with no order key, reads odd ranks and ratings as null; a notable win may name no opponent', () => {
      const got = readLadderPlayer(
        fake(
          ret({
            history: [rec('LadderHistoryReturnItem', 'x', 1, 1), rec('LadderHistoryReturnItem', 2, NOT_RANKED, 'y')],
            wins: [rec('GetLadderPlayerNotableWin', 'not a date', 401, null)],
            teammates: [11, 'x', 12],
            players: [lp(10), lp(11)],
          }),
        ),
        present(),
        10,
      );
      expect(got.ratingHistory).toEqual([{ point: 2, rank: null, rating: null }]);
      expect(got.notableWins).toEqual([{ gameId: 401, at: null, opponent: null }]);
      // 12 is not on the page, 'x' is not an id: only 11 is a teammate.
      expect(got.teammates.map((t) => t.playerId)).toEqual([11]);
    });

    it('counts the record over the page: a seat with no result loses only when another seat won, and games without me are skipped', () => {
      const done = new Date(Date.UTC(2026, 10, 2));
      const got = readLadderPlayer(
        fake(
          ret({
            games: [
              gameInfo(game(1, done), [seat(10, 0, null), seat(20, 1, true)]),
              gameInfo(game(2, done), [seat(10, 0, null), seat(20, 1, null)]),
              gameInfo(game(3, done), [seat(20, 0, true)]),
            ],
          }),
        ),
        present(),
        10,
      );
      expect(got.record).toEqual({ wins: 0, losses: 1, inProgress: 0, of: 2 });
    });
  });
});
