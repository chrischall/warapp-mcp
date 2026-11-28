// #636: the tournament reply parsers, over synthetic replies built by our encoder only.
import { describe, expect, it } from 'vitest';
import { Reader, Writer } from '../src/protocol/codec.js';
import { WarappBundle } from '../src/protocol/bundle.js';
import {
  gamesCommitment,
  readFavoriteTournaments,
  readMyTournaments,
  readOpenTournaments,
  readTournamentDetails,
  TournamentFormatError,
} from '../src/tournaments.js';
import { CHAT_BUNDLE } from './protocol/chat-bundle.js';
import { MAIL_BUNDLE } from './protocol/mail-bundle.js';
import { MY_GAMES_BUNDLE } from './protocol/my-games-bundle.js';
import {
  TOURNAMENTS_BUNDLE,
  writeFavoritesReturn,
  writeMyTournamentsReturn,
  writeOpenTournamentsReturn,
  writeTournamentDetailsReturn,
} from './protocol/tournaments-bundle.js';

const bundle = new WarappBundle(`${MY_GAMES_BUNDLE}\n${CHAT_BUNDLE}\n${MAIL_BUNDLE}\n${TOURNAMENTS_BUNDLE}`, 'test');
const body = (write: (w: Writer) => void) => {
  const w = new Writer();
  write(w);
  return new Reader(w.bytes());
};

describe('tournament parsers (#636)', () => {
  it('reads open tournaments: id, name, type, sizes, boot times, settings rules; the creator by name only', () => {
    const r = body((w) =>
      writeOpenTournamentsReturn(w, [
        { id: 501, name: 'Synthetic Cup', creator: 'Host Person', rounds: 3, perGame: 2, joined: 5, directBootMs: 86_400_000, autoBootMs: 172_800_000, entryFee: 0 },
        null,
        { id: 502, name: 'Second', type: 2, rounds: null, settings: { localDeployments: true } },
      ]),
    );
    const list = readOpenTournaments(bundle, r);
    expect(r.remaining).toBe(0);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({
      id: 501,
      name: 'Synthetic Cup',
      type: 'single-elimination',
      state: 'not-started',
      creator: 'Host Person',
      myState: null,
      size: 8,
      joined: 5,
      directBoot: { minutes: 1440, shown: '1d' },
      autoBoot: { minutes: 2880, shown: '2d' },
    });
    expect(JSON.stringify(list)).not.toContain('Synthetic Clan');
    expect(list[1]).toMatchObject({ id: 502, type: 'round-robin', size: null, rounds: null });
    expect(list[1]!.rules).toContain('Local deployments');
  });

  it('reads my tournaments and my state in each', () => {
    const r = body((w) => writeMyTournamentsReturn(w, [{ id: 7, name: 'Mine', myState: 1 }], [{ id: 8, name: 'Open', myState: 0 }]));
    const got = readMyTournaments(bundle, r);
    expect(r.remaining).toBe(0);
    expect(got.mine.map((t) => [t.id, t.myState])).toEqual([[7, 'joined']]);
    expect(got.open.map((t) => [t.id, t.myState])).toEqual([[8, 'invited']]);
  });

  it('reads the details: players by an allowlist, games with their war.app ids, the template settings', () => {
    const r = body((w) =>
      writeTournamentDetailsReturn(w, {
        id: 90,
        name: 'Detail Cup',
        rounds: 2,
        host: 222222,
        templateName: 'Strategic 1v1',
        directBootMs: 259_200_000,
        autoBootMs: 432_000_000,
        mods: [191],
        cards: [1, 2],
        description: 'Play nice',
        cancelReason: null,
        players: [
          { id: 123456, name: 'Me', state: 1 },
          { id: 654321, name: 'Bob', state: 0, clan: 'Hidden Clan' },
        ],
        games: [{ id: 1, gameId: 4017, players: [[123456, 2], [654321, 2]] }, { id: 2, gameId: null, bye: 654321, players: null }],
      }),
    );
    const t = readTournamentDetails(bundle, r)!;
    expect(r.remaining).toBe(0);
    expect(t).toMatchObject({ id: 90, type: 'single-elimination', state: 'not-started', teamSize: 1, perGame: 2, rounds: 2 });
    expect(t.players).toEqual([
      { playerId: 123456, name: 'Me', state: 'joined', team: -1 },
      { playerId: 654321, name: 'Bob', state: 'invited', team: -1 },
    ]);
    expect(t.games).toEqual([
      { id: 1, gameId: 4017, bye: false, players: [123456, 654321], stateCode: 3 },
      { id: 2, gameId: null, bye: true, players: null, stateCode: null },
    ]);
    expect(t.settings).toMatchObject({
      templateName: 'Strategic 1v1',
      host: 222222,
      name: 'Detail Cup',
      description: 'Play nice',
      directBoot: { minutes: 4320 },
      autoBoot: { minutes: 7200 },
      modIds: [191],
      realTime: false,
      ranked: true,
    });
    expect(t.settings!.cards).toHaveLength(2);
    expect(JSON.stringify(t)).not.toContain('Hidden Clan');
  });

  it('a details reply with no tournament is null; a record with another field count throws', () => {
    expect(readTournamentDetails(bundle, body((w) => writeTournamentDetailsReturn(w, null)))).toBeNull();
    const shifted = new WarappBundle(
      `${MY_GAMES_BUNDLE}\n${CHAT_BUNDLE}\n${MAIL_BUNDLE}\n${TOURNAMENTS_BUNDLE.replace('e.c3=a.Ua()?new Z(P.Z5(a)):new Z;return e}', 'e.c3=a.Ua()?new Z(P.Z5(a)):new Z;e.c4=0;return e}')}`,
      'test',
    );
    expect(() => readTournamentDetails(shifted, body((w) => writeTournamentDetailsReturn(w, { id: 1, name: 'x' })))).toThrow(TournamentFormatError);
  });

  it('reads the favourites: candidates by name, which show, my placing', () => {
    const got = readFavoriteTournaments(bundle, body((w) => writeFavoritesReturn(w, [[11, 'Won one'], [12, 'Other']], [11], [[11, 1]])));
    expect(got).toEqual([
      { id: 11, name: 'Won one', favorite: true, placed: 1 },
      { id: 12, name: 'Other', favorite: false, placed: null },
    ]);
  });

  it('estimates the games a join commits to from the format', () => {
    expect(gamesCommitment({ type: 'single-elimination', perGame: 2, rounds: 3, groups: 0 })).toMatchObject({ min: 1, max: 3 });
    expect(gamesCommitment({ type: 'double-elimination', perGame: 2, rounds: 3, groups: 0 })).toMatchObject({ min: 2, max: 7 });
    expect(gamesCommitment({ type: 'round-robin', perGame: 6, rounds: null, groups: 0 })).toMatchObject({ min: 5, max: 5 });
    expect(gamesCommitment({ type: 'cup', perGame: 4, rounds: null, groups: 4 })).toMatchObject({ min: 3, max: 6 });
    expect(gamesCommitment({ type: null, perGame: 2, rounds: 1, groups: 0 })).toMatchObject({ min: null, max: null });
    expect(gamesCommitment({ type: 'single-elimination', perGame: 2, rounds: null, groups: 0 })).toMatchObject({ min: 1, max: null });
    expect(gamesCommitment({ type: 'double-elimination', perGame: 2, rounds: null, groups: 0 })).toMatchObject({ min: 2, max: null });
    expect(gamesCommitment({ type: 'round-robin', perGame: 0, rounds: null, groups: 0 })).toMatchObject({ min: null, max: null });
    expect(gamesCommitment({ type: 'cup', perGame: 4, rounds: null, groups: 0 })).toMatchObject({ min: 3, max: null });
  });

  it('a favourite the reply names without a candidate entry still shows', () => {
    expect(readFavoriteTournaments(bundle, body((w) => writeFavoritesReturn(w, [], [21])))).toEqual([{ id: 21, name: null, favorite: true, placed: null }]);
    expect(readFavoriteTournaments(bundle, body((w) => w.bool(false)))).toEqual([]);
    expect(readOpenTournaments(bundle, body((w) => w.bool(false)))).toEqual([]);
    expect(readMyTournaments(bundle, body((w) => w.bool(false)))).toEqual({ mine: [], open: [], total: 0 });
    expect(readTournamentDetails(bundle, body((w) => w.bool(false)))).toBeNull();
  });
});
