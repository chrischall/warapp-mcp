// #630–#632: the end-of-game calls beside Surrender and AcceptSurrender. Each layout is read from the
// client bundle's writer (protocol 244), UNVERIFIED live; the vectors use synthetic ids.
import { describe, expect, it } from 'vitest';
import { toHex, Writer } from '../../src/protocol/codec.js';
import {
  Method,
  methodName,
  TeamSurrenderAction,
  writeBootPlayerParams,
  writeTeamSurrenderParams,
  writeVoteToEndGameParams,
} from '../../src/protocol/methods.js';
import { methodTakesAuth } from '../../src/protocol/rpc.js';

const hex = (write: (w: Writer) => void) => {
  const w = new Writer();
  write(w);
  return toHex(w.bytes());
};

describe('TeamSurrender, VoteToEndGame and BootPlayer (methods 70–72)', () => {
  it('have the client method-table ids and take the auth block', () => {
    expect([Method.TeamSurrender, Method.VoteToEndGame, Method.BootPlayer]).toEqual([70, 71, 72]);
    expect([methodName(70), methodName(71), methodName(72)]).toEqual(['TeamSurrender', 'VoteToEndGame', 'BootPlayer']);
    for (const m of [70, 71, 72]) expect(methodTakesAuth(m)).toBe(true);
  });

  // TeamSurrender: the int32 game id, then the action as a one-byte enum (0 propose, 1 accept, 2 decline,
  // 3 withdraw), and nothing after it. 0x00BC614E = 4E 61 BC 00.
  it('TeamSurrender writes the game id, then the action byte (golden)', () => {
    expect(TeamSurrenderAction).toEqual({ propose: 0, accept: 1, decline: 2, withdraw: 3 });
    expect(hex((w) => writeTeamSurrenderParams(w, { gameId: 0x00bc614e, action: 'propose' }))).toBe('4E61BC00' + '00');
    expect(hex((w) => writeTeamSurrenderParams(w, { gameId: 7, action: 'accept' }))).toBe('07000000' + '01');
    expect(hex((w) => writeTeamSurrenderParams(w, { gameId: 7, action: 'decline' }))).toBe('07000000' + '02');
    expect(hex((w) => writeTeamSurrenderParams(w, { gameId: 7, action: 'withdraw' }))).toBe('07000000' + '03');
  });

  // VoteToEndGame: the int32 game id, then the vote flag (false takes the vote back), and nothing after it.
  it('VoteToEndGame writes the game id, then the vote flag (golden)', () => {
    expect(hex((w) => writeVoteToEndGameParams(w, { gameId: 0x00bc614e, vote: true }))).toBe('4E61BC00' + '01');
    expect(hex((w) => writeVoteToEndGameParams(w, { gameId: 7, vote: false }))).toBe('07000000' + '00');
  });

  // BootPlayer: the int32 game id, the int32 in-game id of the player booted, then the per-method
  // mod-hook bool, sent false. Player 0x0001E240 (123456) = 40 E2 01 00.
  it('BootPlayer writes the game id, the player id, then the mod-hook flag false (golden)', () => {
    expect(hex((w) => writeBootPlayerParams(w, { gameId: 0x00bc614e, playerId: 123456 }))).toBe('4E61BC00' + '40E20100' + '00');
  });
});
