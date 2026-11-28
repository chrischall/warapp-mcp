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
  it('keeps the allowlist only: members by id, name, level, title and manager flag; never last-seen', () => {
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
      { playerId: 5001, name: 'Lead', level: 60, title: 'Founder', manager: true },
      { playerId: 5002, name: 'Member', level: 12, title: null, manager: false },
    ]);
    expect(got.invited).toEqual([6001]);
    expect(got.warRanks).toEqual([{ season: 1, rank: 9 }, { season: 3, rank: 2 }]);
    expect(JSON.stringify(got)).not.toContain('987654321');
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
