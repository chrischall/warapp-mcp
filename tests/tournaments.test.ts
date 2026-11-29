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
  readTournamentInfo,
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

// Hand-built decoded records (the interpreter's output shape: `$type` plus fields in read order), for the shapes the
// synthetic bundle cannot produce: wrong types, missing fields, nulls where the bundle always writes a value.
const rec = (type: string, values: unknown[]): Record<string, unknown> => {
  const o: Record<string, unknown> = { $type: type };
  values.forEach((v, i) => {
    o[`f${i}`] = v;
  });
  return o;
};
const T = 'warlight.shared.';
/** A valid TournamentInfo's 22 fields, with `over` applied by position. */
const infoFields = (over: Record<number, unknown> = {}): unknown[] => {
  const f: unknown[] = [0, false, null, null, null, 0, 0, false, 39905, 0, 'Name', 3, 2, null, false, null, null, 0, 1, 3, 77, 0];
  for (const [k, v] of Object.entries(over)) f[Number(k)] = v;
  return f;
};
/** A valid Tournament's 24 fields. */
const tnFields = (over: Record<number, unknown> = {}): unknown[] => {
  const f: unknown[] = ['', null, false, 0, null, 0, '0', 90, false, 1, 2, null, '', '', 0, null, null, null, 0, 1, 3, 0, 0, null];
  for (const [k, v] of Object.entries(over)) f[Number(k)] = v;
  return f;
};
/** A fake bundle whose readClass hands back `out`, over a body carrying only the result-present flag. */
const fake = (out: unknown) => ({ readClass: () => out });
const present = () => body((w) => w.bool(true));
const details = (t: unknown) => readTournamentDetails(fake(rec(`${T}GetTournamentDetailsReturn`, [null, null, t])), present());

describe('tournament parsers: malformed and edge records (#636)', () => {
  it('a TournamentInfo that is not a record, or lacks its id, name or sizes, throws', () => {
    expect(() => readTournamentInfo('nope')).toThrow(TournamentFormatError);
    expect(() => readTournamentInfo(rec(`${T}TournamentCoinStructure`, infoFields()))).toThrow(/expected a TournamentInfo/);
    expect(() => readTournamentInfo(rec(`${T}TournamentInfo`, infoFields({ 20: 'x' })))).toThrow(/lacks its id, name or sizes/);
    expect(() => readTournamentInfo(rec(`${T}TournamentInfo`, infoFields({ 10: 5 })))).toThrow(/lacks its id/);
    expect(() => readTournamentInfo(rec(`${T}TournamentInfo`, infoFields({ 19: 1.5 })))).toThrow(/lacks its id/);
    expect(() => readTournamentInfo(rec(`${T}TournamentInfo`, infoFields({ 13: 'joined' })))).toThrow(/lacks its id/);
  });

  it('a TournamentInfo with odd values reads them as absent: unknown codes, no boot, no map, a bad date, no settings', () => {
    const t = readTournamentInfo(
      rec(`${T}TournamentInfo`, infoFields({ 0: 'never', 5: 922_336_666_814_565, 8: null, 15: new Date(Number.NaN), 17: 9, 21: 'cup', 13: 7 })),
    );
    expect(t).toMatchObject({ id: 77, type: null, state: null, myState: null, directBoot: null, autoBoot: null, mapId: null, startsAt: null, size: null, rules: [] });
    expect(t).not.toHaveProperty('cards');
    const dated = readTournamentInfo(rec(`${T}TournamentInfo`, infoFields({ 15: new Date(Date.UTC(2026, 11, 1)) })));
    expect(dated.startsAt).toBe('2026-12-01T00:00:00.000Z');
  });

  it("a creator whose PlayerInfo2 carries no string name reads as a null name; a coin structure's non-integer fee is 0", () => {
    const t = readTournamentInfo(
      rec(
        `${T}TournamentInfo`,
        infoFields({
          4: rec(`${T}PlayerInfo2`, [null, null, false, 0, 42, 0, 0, 0]),
          2: rec(`${T}TournamentCoinStructure`, [10, 'free', null, null, null]),
        }),
      ),
    );
    expect(t.creator).toBeNull();
    expect(t.entryFeeCoins).toBe(0);
  });

  it('a list that is null is empty; one that is not a list throws; a non-integer total is 0', () => {
    const mine = readMyTournaments(fake(rec(`${T}MyTournamentsReturn`, ['many', null, null, null])), present());
    expect(mine).toEqual({ total: 0, open: [], mine: [] });
    expect(() => readMyTournaments(fake(rec(`${T}MyTournamentsReturn`, [1, 'list', null, null])), present())).toThrow(/no tournament list/);
  });

  it('a Tournament lacking its id or sizes, a player dict or a game list of the wrong kind, throws', () => {
    expect(() => details(rec(`${T}Tournament`, tnFields({ 7: null })))).toThrow(/lacks its id or sizes/);
    expect(() => details(rec(`${T}Tournament`, tnFields({ 1: 3 })))).toThrow(/lacks its id or sizes/);
    expect(() => details(rec(`${T}Tournament`, tnFields({ 11: {} })))).toThrow(/no player dict/);
    expect(() => details(rec(`${T}Tournament`, tnFields({ 4: 'games' })))).toThrow(/no game list/);
  });

  it('a Tournament with no players or games reads as empty; an empty cancel reason and odd groups read as absent', () => {
    const t = details(rec(`${T}Tournament`, tnFields({ 1: '', 5: 'two', 11: null, 4: null })))!;
    expect(t).toMatchObject({ id: 90, players: [], games: null, groups: 0, cancelReason: null, settings: null, startsAt: null });
    const reason = details(rec(`${T}Tournament`, tnFields({ 1: 'Not enough players' })))!;
    expect(reason.cancelReason).toBe('Not enough players');
  });

  it('players: a dict entry that is not a pair is skipped, a player without an id throws, a bad team is -1', () => {
    const player = (id: unknown, team: unknown) => rec(`${T}TournamentPlayer`, [null, false, '0', null, null, id, 0, false, 1, team, 90, null]);
    const t = details(rec(`${T}Tournament`, tnFields({ 11: ['junk', [5, player(5, 'red')], [6, null]] })))!;
    expect(t.players).toEqual([{ playerId: 5, name: null, state: 'joined', team: -1 }]);
    expect(() => details(rec(`${T}Tournament`, tnFields({ 11: [[5, player('x', 0)]] })))).toThrow(/TournamentPlayer lacks its id/);
  });

  it('games: one without an id throws; a game info with no players or no state code reads them as null', () => {
    const game = (id: unknown, info: unknown) => rec(`${T}TournamentGame`, [null, 4001, info, id, false, 1, 0, 90]);
    expect(() => details(rec(`${T}Tournament`, tnFields({ 4: [game('x', null)] })))).toThrow(/TournamentGame lacks its id/);
    const t = details(rec(`${T}Tournament`, tnFields({ 4: [null, game(1, rec(`${T}TournamentGameInfo`, [null, 'over']))] })))!;
    expect(t.games).toEqual([{ id: 1, gameId: 4001, bye: false, players: null, stateCode: null }]);
    const keys = details(rec(`${T}Tournament`, tnFields({ 4: [game(2, rec(`${T}TournamentGameInfo`, ['notadict', 3]))] })))!;
    expect(keys.games![0]!.players).toEqual([]);
  });

  it('template settings of the wrong kinds read as absent, and a missing entry fee as 0', () => {
    const s: unknown[] = Array.from({ length: 65 }, () => null);
    s[1] = 'host';
    s[5] = '';
    s[19] = 'cards';
    s[39] = 'lucky';
    s[59] = 'yes';
    // A mod dict entry that is not a pair is skipped.
    s[43] = ['junk', [191, null]];
    const t = details(rec(`${T}Tournament`, tnFields({ 16: rec(`${T}TournamentSettings`, s) })))!;
    expect(t.settings).toMatchObject({
      host: null,
      templateName: null,
      creator: null,
      cards: [],
      modIds: [191],
      luck: null,
      realTime: null,
      entryFeeCoins: 0,
      directBoot: null,
    });
  });

  it('favourites: lists of the wrong kind throw; null lists, bad entries and non-string names are skipped or null', () => {
    const fav = (a: unknown, b: unknown, c: unknown) => readFavoriteTournaments(fake(rec(`${T}GetFavoriteTournamentsReturn`, [a, b, c])), present());
    expect(() => fav('x', null, null)).toThrow(/no favourites lists/);
    expect(() => fav(null, 'x', null)).toThrow(/no favourites lists/);
    expect(() => fav(null, null, 'x')).toThrow(/no favourites lists/);
    expect(fav(null, null, null)).toEqual([]);
    expect(fav([['bad'], 'junk', [31, 7]], null, ['junk', [31, 'first']])).toEqual([{ id: 31, name: null, favorite: false, placed: null }]);
  });

  it('a cup with one team a group has no group-stage estimate', () => {
    expect(gamesCommitment({ type: 'cup', perGame: 1, rounds: null, groups: 2 })).toMatchObject({ min: null, max: null });
  });
});
