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
