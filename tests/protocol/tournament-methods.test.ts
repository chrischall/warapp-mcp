// #636: the tournament request writers, golden-pinned to the 6.09 bundle's writers as read (UNVERIFIED live).
import { describe, expect, it } from 'vitest';
import { toHex, Writer } from '../../src/protocol/codec.js';
import {
  Method,
  methodName,
  MY_TOURNAMENTS_ACTIVE,
  writeDeclineTournamentParams,
  writeGetMyTournamentsParams,
  writeGetTournamentChatParams,
  writeGetTournamentDetailsParams,
  writeJoinTournamentParams,
  writeSetFavoriteTournamentParams,
} from '../../src/protocol/methods.js';
import { methodTakesAuth } from '../../src/protocol/rpc.js';

const hex = (write: (w: Writer) => void) => {
  const w = new Writer();
  write(w);
  return toHex(w.bytes()).toUpperCase();
};

describe('tournament methods (protocol 245)', () => {
  it('have the 6.10 method-table ids and take the auth block', () => {
    expect(Method).toMatchObject({
      GetMyTournaments: 91,
      GetOpenTournaments: 96,
      JoinTournament: 98,
      GetTournamentChat: 100,
      DeclineTournament: 101,
      GetTournamentDetails: 105,
      GetFavoriteTournaments: 333,
      SetFavoriteTournament: 334,
    });
    for (const id of [91, 96, 98, 100, 101, 105, 333, 334]) {
      expect(methodName(id)).toBeDefined();
      expect(methodTakesAuth(id)).toBe(true);
    }
  });

  it('GetMyTournaments: a present filter (type, count, sort, each int32), then the start index (golden)', () => {
    expect(hex((w) => writeGetMyTournamentsParams(w, MY_TOURNAMENTS_ACTIVE))).toBe('01' + '08000000' + 'FFFFFF7F' + '02000000' + '00000000');
    expect(hex((w) => writeGetMyTournamentsParams(w, { filterType: 3, count: 30, sort: 0, start: 60 }))).toBe(
      '01' + '03000000' + '1E000000' + '00000000' + '3C000000',
    );
  });

  it('JoinTournament: tournament id, team (-1 alone), the mod-hook bool (golden)', () => {
    expect(hex((w) => writeJoinTournamentParams(w, { tournamentId: 0x0102, team: -1, modHook: false }))).toBe('02010000' + 'FFFFFFFF' + '00');
  });

  it('GetTournamentChat: tournament id, the after-message id as present text, the count (golden)', () => {
    expect(hex((w) => writeGetTournamentChatParams(w, { tournamentId: 7, after: '0', count: 21 }))).toBe('07000000' + '010130' + '15000000');
    expect(() => hex((w) => writeGetTournamentChatParams(w, { tournamentId: 7, after: 'x', count: 21 }))).toThrow(RangeError);
  });

  it('DeclineTournament and GetTournamentDetails: the id (details then an absent nullable) (golden)', () => {
    expect(hex((w) => writeDeclineTournamentParams(w, 9))).toBe('09000000');
    expect(hex((w) => writeGetTournamentDetailsParams(w, 9))).toBe('09000000' + '00');
  });

  it('SetFavoriteTournament: the id and the bool (golden)', () => {
    expect(hex((w) => writeSetFavoriteTournamentParams(w, { tournamentId: 5, favorite: true }))).toBe('05000000' + '01');
    expect(hex((w) => writeSetFavoriteTournamentParams(w, { tournamentId: 5, favorite: false }))).toBe('05000000' + '00');
  });
});
