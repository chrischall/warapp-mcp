// #639: clans and clan wars, read through allowlists. Synthetic bytes only (tests/protocol/clans-bundle.ts).
import { describe, expect, it } from 'vitest';
import {
  ClanFormatError,
  readClan,
  readClans,
  readClanWar,
  readClanWarGames,
  readClanWars,
  readOpenClans,
} from '../src/clans.js';
import { Reader, Writer } from '../src/protocol/codec.js';
import { WarappBundle } from '../src/protocol/bundle.js';
import {
  CLANS_BUNDLE,
  writeGetClanReturn,
  writeGetClansReturn,
  writeGetClanWarGamesReturn,
  writeGetClanWarReturn,
  writeGetClanWarsReturn,
  writeGetOpenClansReturn,
} from './protocol/clans-bundle.js';
import { MAIL_BUNDLE } from './protocol/mail-bundle.js';
import { MY_GAMES_BUNDLE } from './protocol/my-games-bundle.js';

const bundle = new WarappBundle(`${MY_GAMES_BUNDLE}\n${MAIL_BUNDLE}\n${CLANS_BUNDLE}`, 'test');
const bytes = (write: (w: Writer) => void) => {
  const w = new Writer();
  write(w);
  return new Reader(w.bytes());
};
const OPEN = new Date(Date.UTC(2026, 11, 1));

describe('readClans / readOpenClans (#639)', () => {
  it('lists every clan by id, name, creator, creation and open state', () => {
    const got = readClans(bundle, bytes((w) => writeGetClansReturn(w, [{ id: 11, name: 'Alpha', creator: 7 }, { id: 12, name: 'Beta', openUntil: OPEN }])));
    expect(got).toEqual([
      { clanId: 11, name: 'Alpha', createdBy: 7, createdAt: '2026-11-01T12:00:00.000Z', openUntil: null },
      { clanId: 12, name: 'Beta', createdBy: 100, createdAt: '2026-11-01T12:00:00.000Z', openUntil: OPEN.toISOString() },
    ]);
    expect(JSON.stringify(got)).not.toContain('Rating');
  });

  it('an absent list is empty', () => {
    expect(readClans(bundle, bytes((w) => writeGetClansReturn(w, null)))).toEqual([]);
    expect(readClans(bundle, bytes((w) => w.bool(false)))).toEqual([]);
  });

  it('reads the open clans with their member count', () => {
    const got = readOpenClans(bundle, bytes((w) => writeGetOpenClansReturn(w, [{ id: 5, name: 'Open One', openUntil: OPEN, members: 31 }])));
    expect(got).toEqual([expect.objectContaining({ clanId: 5, name: 'Open One', members: 31, openUntil: OPEN.toISOString() })]);
  });

  it('refuses a list with bytes left over', () => {
    const r = bytes((w) => {
      writeGetClansReturn(w, []);
      w.int32(1);
    });
    expect(() => readClans(bundle, r)).toThrow(ClanFormatError);
  });
});

describe('readClan (#639)', () => {
  it('keeps the allowlist only: members by id, name, level, title, manager and online flags; never last-seen', () => {
    const got = readClan(
      bundle,
      bytes((w) =>
        writeGetClanReturn(w, {
          clan: { id: 21, name: 'Gamma', creator: 5001 },
          tagline: 'We win',
          bio: 'A clan of friends',
          link: 'https://example.com/clan',
          members: [
            { id: 5001, name: 'Lead', level: 60, title: 'Founder', lastSeenMs: 987_654_321 },
            { id: 5002, name: 'Member', level: 12 },
          ],
          managers: [5001],
          invited: [6001],
          warRanks: [[3, 2], [1, 9]],
        }),
      ),
    )!;
    expect(got).toMatchObject({ clanId: 21, name: 'Gamma', createdBy: 5001, tagline: 'We win', bio: 'A clan of friends', link: 'https://example.com/clan' });
    expect(got.members).toEqual([
      { playerId: 5001, name: 'Lead', level: 60, title: 'Founder', manager: true, online: false },
      { playerId: 5002, name: 'Member', level: 12, title: null, manager: false, online: false },
    ]);
    expect(got.invited).toEqual([6001]);
    expect(got.warRanks).toEqual([{ season: 1, rank: 9 }, { season: 3, rank: 2 }]);
    expect(JSON.stringify(got)).not.toContain('987654321');
  });

  it('online is the client 6.10 green dot: seen under 5 minutes ago', () => {
    const at = (lastSeenMs: number) =>
      readClan(bundle, bytes((w) => writeGetClanReturn(w, { clan: { id: 21, name: 'Gamma', creator: 5001 }, members: [{ id: 5001, name: 'Lead', lastSeenMs }] })))!.members[0]!.online;
    expect([at(0), at(299_999), at(300_000)]).toEqual([true, true, false]);
  });

  it('no clan is null', () => {
    expect(readClan(bundle, bytes((w) => writeGetClanReturn(w, null)))).toBeNull();
  });
});

describe('readClanWars / readClanWar / readClanWarGames (#639)', () => {
  it('lists seasons newest first, in progress when no winner', () => {
    const got = readClanWars(bundle, bytes((w) => writeGetClanWarsReturn(w, [{ id: 1, winner: { clanId: 21, name: 'Gamma' } }, { id: 2 }])));
    expect(got).toEqual([
      { warId: 2, inProgress: true, winner: null },
      { warId: 1, inProgress: false, winner: { clanId: 21, name: 'Gamma' } },
    ]);
  });

  it('ranks a running war by points, named from its clans', () => {
    const got = readClanWar(
      bundle,
      bytes((w) =>
        writeGetClanWarReturn(w, {
          id: 4,
          clans: [{ id: 21, name: 'Gamma' }, { id: 22, name: 'Delta' }],
          standings: [
            { clanId: 21, pointsBefore: 10, pointsToday: 2.5, winsToday: 3, participants: 5 },
            { clanId: 22, pointsBefore: 20, pointsToday: 0 },
          ],
        }),
      ),
    )!;
    expect(got).toMatchObject({ warId: 4, finished: false, ended: null });
    expect(got.standings).toEqual([
      { clanId: 22, name: 'Delta', points: 20, pointsToday: 0, winsToday: 4, participantsToday: 6, finalRank: null },
      { clanId: 21, name: 'Gamma', points: 12.5, pointsToday: 2.5, winsToday: 3, participantsToday: 5, finalRank: null },
    ]);
  });

  it('ranks an ended war by final rank', () => {
    const ended = new Date(Date.UTC(2026, 9, 1));
    const got = readClanWar(
      bundle,
      bytes((w) =>
        writeGetClanWarReturn(w, {
          id: 3,
          ended,
          clans: [],
          standings: [
            { clanId: 21, pointsBefore: 99, pointsToday: 0, finalRank: 2 },
            { clanId: 22, pointsBefore: 1, pointsToday: 0, finalRank: 1 },
          ],
        }),
      ),
    )!;
    expect(got.finished).toBe(true);
    expect(got.ended).toBe(ended.toISOString());
    expect(got.standings.map((s) => s.clanId)).toEqual([22, 21]);
  });

  it('no war is null', () => {
    expect(readClanWar(bundle, bytes((w) => writeGetClanWarReturn(w, null)))).toBeNull();
  });

  it('reads a page of war games: sides by clan, player names only, template names, the total', () => {
    const got = readClanWarGames(
      bundle,
      bytes((w) =>
        writeGetClanWarGamesReturn(w, {
          games: [
            { id: 900, gameId: 45000001, day: 2, template: 77, sides: { '21': [5001], '22': [5101] }, winner: 21 },
            { id: 901, template: 77, sides: { '21': [5002] } },
          ],
          players: [{ id: 5001, name: 'Lead' }, { id: 5101, name: 'Rival' }],
          templates: [[77, 'Small Earth']],
          total: 40,
        }),
      ),
    );
    expect(got.total).toBe(40);
    expect(got.games[0]).toEqual({
      id: 900,
      gameId: 45000001,
      day: 2,
      template: { id: 77, name: 'Small Earth' },
      sides: [
        { clanId: 21, players: [{ playerId: 5001, name: 'Lead' }] },
        { clanId: 22, players: [{ playerId: 5101, name: 'Rival' }] },
      ],
      winnerClanId: 21,
    });
    expect(got.games[1]).toMatchObject({ gameId: null, day: null, winnerClanId: null, sides: [{ clanId: 21, players: [{ playerId: 5002, name: null }] }] });
    expect(JSON.stringify(got)).not.toContain('Hidden Clan Stub');
  });
});

// The parsers' shape checks, driven with hand-made decoded records (a stand-in ClassReader hands them out in turn), so
// every refusal and every absent optional field is reached without a bundle reader for each odd shape.
describe('the clan parsers on odd shapes (#639)', () => {
  const rec = (type: string, ...vals: unknown[]): Record<string, unknown> =>
    Object.fromEntries([['$type', type], ...vals.map((v, i) => [`f${i}`, v])]);
  const fake = (...objs: unknown[]) => {
    const q = [...objs];
    return { readClass: () => q.shift() };
  };
  const T = 'warlight.shared.';
  const W = `${T}clanwars.`;
  /** A Clan record: creator, created, id, name, openUntil at their read positions; the rest made-up filler. */
  const clanRec = (id: unknown, name: unknown = 'Synthetic', extra: { creator?: unknown; created?: unknown; openUntil?: unknown } = {}) =>
    rec(`${T}Clan`, 1, extra.creator ?? 7, extra.created ?? null, 0, id, false, null, name, extra.openUntil ?? null, 9, '{}');
  /** A present flag, then a list of `n` items, each with its own present flag. */
  const listBody = (n: number, flags: boolean[] = Array(n).fill(true)) =>
    bytes((w) => {
      w.bool(true).int32(n);
      for (const p of flags) w.bool(p);
    });
  const present = () => bytes((w) => w.bool(true));

  it('a list item flagged absent is skipped; a list of a bad length is refused', () => {
    expect(readClans(fake(clanRec(3)), listBody(2, [false, true]))).toEqual([
      { clanId: 3, name: 'Synthetic', createdBy: 7, createdAt: null, openUntil: null },
    ]);
    expect(() => readClans(fake(), bytes((w) => w.bool(true).int32(-2)))).toThrow(/a list of -2 entries/);
    expect(() => readClans(fake(), bytes((w) => w.bool(true).int32(200_001)))).toThrow(ClanFormatError);
  });

  it('refuses a record of the wrong type, of the wrong field count, or a clan with no id', () => {
    expect(() => readClans(fake('not a record'), listBody(1))).toThrow(/expected a Clan/);
    expect(() => readClans(fake(rec(`${T}Other`, 1)), listBody(1))).toThrow(/expected a Clan/);
    expect(() => readClans(fake(rec(`${T}Clan`, 1, 2)), listBody(1))).toThrow(/a Clan has 2 fields, not 11/);
    expect(() => readClans(fake(clanRec('x')), listBody(1))).toThrow(/a Clan has no id/);
  });

  it('a clan whose name, creator and dates are not of their type reads them as null', () => {
    const got = readClans(fake(clanRec(4, 42, { creator: 'seven', created: new Date(Number.NaN), openUntil: 'soon' })), listBody(1));
    expect(got).toEqual([{ clanId: 4, name: null, createdBy: null, createdAt: null, openUntil: null }]);
  });

  it('refuses an open clan with no clan; a member count that is not an int reads as null', () => {
    expect(() => readOpenClans(fake(rec(`${T}ClanInfo`, null, 3)), listBody(1))).toThrow(/a ClanInfo has no clan/);
    expect(readOpenClans(fake(rec(`${T}ClanInfo`, clanRec(5), 'many')), listBody(1))).toEqual([
      expect.objectContaining({ clanId: 5, members: null }),
    ]);
  });

  it('refuses a clan page with no clan, and reads one with no ClanData: no tagline, bio, link, managers or titles', () => {
    const forClient = (clan: unknown, data: unknown, members: unknown, meta: unknown, warRanks: unknown = null, invited: unknown = null) =>
      rec(`${T}ClanForClient`, clan, data, warRanks, invited, members, meta);
    expect(() => readClan(fake(forClient(null, null, [], [])), present())).toThrow(/a ClanForClient has no clan/);
    const got = readClan(
      fake(
        forClient(
          clanRec(6),
          null,
          [9001, 9002, 'x'],
          [[9001, null], 'not a pair', [9003, rec(`${T}PlayerMetadataForClan`, 0, 0, 0, 0, 'Absent', 0, 0)]],
          'not a dict',
          'not a list',
        ),
      ),
      present(),
    )!;
    expect(got).toMatchObject({ clanId: 6, tagline: null, bio: null, link: null, managers: [], invited: [], warRanks: [] });
    // 9001's metadata is null and 9002 has none: both are named by id only; 'x' is not a player id.
    expect(got.members).toEqual([
      { playerId: 9001, name: null, level: null, title: null, manager: false, online: null },
      { playerId: 9002, name: null, level: null, title: null, manager: false, online: null },
    ]);
  });

  it('a member record whose name, level and time since seen are not of their type reads them as null; managers that are not a list are none', () => {
    const data = rec(`${T}ClanData`, 7, 0, 0, 8, 'not a list', [[9001, 5]], null);
    const got = readClan(
      fake(
        rec(`${T}ClanForClient`, clanRec(6), data, [[1, 'first'], [2, 3]], [], [9001], [
          [9001, rec(`${T}PlayerMetadataForClan`, 0, 'recently', 0, 'sixty', 99, 0, 0)],
        ]),
      ),
      present(),
    )!;
    expect(got).toMatchObject({ tagline: null, bio: null, link: null, managers: [] });
    expect(got.members).toEqual([{ playerId: 9001, name: null, level: null, title: null, manager: false, online: null }]);
    // A rank that is not an int is dropped.
    expect(got.warRanks).toEqual([{ season: 2, rank: 3 }]);
  });

  it('refuses a season with no id', () => {
    expect(() => readClanWars(fake(rec(`${W}ClanWarInfo`, null, 1, 'x', null, null, null)), listBody(1))).toThrow(/a ClanWarInfo has no id/);
  });

  describe('readClanWar', () => {
    const war = (id: unknown, ended: unknown = null) => rec(`${W}ClanWar`, 0, 0, ended, id, 0, 0, 0, 0);
    const ret = (standings: unknown, clans: unknown, w: unknown) => rec(`${W}GetClanWarReturn`, null, standings, clans, 0, 0, null, null, w);
    const standing = (clanId: unknown, before: unknown, today: unknown, finalRank: unknown = null) =>
      rec(`${W}ClanWarClan`, clanId, 0, 0, 0, 'p', today, 'w', 0, finalRank, 0, 0, before);

    it('a return with no war is null; a war with no id is refused', () => {
      expect(readClanWar(fake(ret([], [], null)), present())).toBeNull();
      expect(() => readClanWar(fake(ret([], [], war('x'))), present())).toThrow(/a ClanWar has no id/);
    });

    it('refuses a standing with no clan id', () => {
      expect(() => readClanWar(fake(ret([standing('x', 1, 1)], [], war(1))), present())).toThrow(/a ClanWarClan has no clan id/);
    });

    it('ranks unknown points as zero and ties by clan id; skips absent standings; clans that are not a list name none', () => {
      const got = readClanWar(
        fake(ret([standing(30, 'n/a', 'n/a'), null, standing(20, 5, 0), standing(10, null, null), standing(40, 3, 'x', 1)], 'not a list', war(2))),
        present(),
      )!;
      expect(got.standings.map((s) => [s.clanId, s.points, s.pointsToday, s.winsToday, s.participantsToday])).toEqual([
        [20, 5, 0, null, null],
        [10, null, null, null, null],
        [30, null, null, null, null],
        [40, null, null, null, null],
      ]);
      expect(got.standings.every((s) => s.name === null)).toBe(true);
      // A null clan in the clan list is skipped; a present one names its standing.
      const named = readClanWar(fake(ret([standing(10, 1, 1)], [null, clanRec(10, 'Named')], war(3))), present())!;
      expect(named.standings[0]!.name).toBe('Named');
    });
  });

  describe('readClanWarGames', () => {
    const ret = (games: unknown, players: unknown = [], templates: unknown = [], total: unknown = 5) =>
      rec(`${W}GetClanWarGamesReturn`, null, games, players, templates, total);
    const game = (id: unknown, playersJson: unknown, template: unknown = null) =>
      rec(`${W}ClanWarGame`, null, id, playersJson, null, 0, template, 0, null);

    it('no result is an empty page; a game with no id is refused', () => {
      expect(readClanWarGames(fake(), bytes((w) => w.bool(false)))).toEqual({ total: null, games: [] });
      expect(() => readClanWarGames(fake(ret([game('x', '{}')])), present())).toThrow(/a ClanWarGame has no id/);
    });

    it('reads every unreadable players JSON as no sides, and a side whose value is itself a JSON string', () => {
      const sides = (json: unknown) => readClanWarGames(fake(ret([game(1, json)])), present()).games[0]!.sides;
      expect(sides(null)).toEqual([]);
      expect(sides('{not json')).toEqual([]);
      expect(sides('[1,2]')).toEqual([]);
      expect(sides('null')).toEqual([]);
      expect(sides('5')).toEqual([]);
      expect(
        sides(
          JSON.stringify({
            abc: { Players: [1] },
            '21': JSON.stringify({ Players: [5001, 'x'] }),
            '22': '{broken',
            '23': 7,
            '24': { Players: 'none' },
          }),
        ),
      ).toEqual([
        { clanId: 21, players: [{ playerId: 5001, name: null }] },
        { clanId: 23, players: [] },
        { clanId: 24, players: [] },
      ]);
    });

    it('skips players that are not named records; a game with no template has no template name; a non-int total is null', () => {
      const got = readClanWarGames(
        fake(
          ret(
            [null, game(2, JSON.stringify({ '21': { Players: [5001, 5002] } }))],
            [['x', null], [5002, null], [5001, rec(`${T}PlayerInfo2`, 0, 0, 0, 0, 'Named', 0, 0, 0)]],
            'none',
            'lots',
          ),
        ),
        present(),
      );
      expect(got.total).toBeNull();
      expect(got.games).toEqual([
        {
          id: 2,
          gameId: null,
          day: null,
          template: { id: null, name: null },
          sides: [{ clanId: 21, players: [{ playerId: 5001, name: 'Named' }, { playerId: 5002, name: null }] }],
          winnerClanId: null,
        },
      ]);
    });
  });
});
