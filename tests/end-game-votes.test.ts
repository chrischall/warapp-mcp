// #630 / #631: the team-surrender vote and the votes to end the game, read from the game details
// (synthetic bundle and bytes; UNVERIFIED live).
import { describe, expect, it } from 'vitest';
import { WarappBundle } from '../src/protocol/bundle.js';
import { Reader, Writer } from '../src/protocol/codec.js';
import { endVotesOf, readGameDetailsSeats, teamSurrenderOf, type DetailsSeat } from '../src/surrender-pending.js';
import { CHAT_BUNDLE, writeGameDetailsAndChat, type SyntheticSeat } from './protocol/chat-bundle.js';

const bundle = new WarappBundle(CHAT_BUNDLE, 'test');
const read = (seats: SyntheticSeat[], endVotes?: number[]) => {
  const w = new Writer();
  writeGameDetailsAndChat(w, null, seats, endVotes ? { endVotes } : {});
  return readGameDetailsSeats(bundle, new Reader(w.bytes()));
};
const seat = (s: Partial<DetailsSeat> & { id: number }): DetailsSeat => ({
  ai: false,
  turnedAI: false,
  state: 2,
  surrendered: false,
  acceptedBy: [],
  team: 0,
  teamVote: 0,
  votedToEnd: false,
  ...s,
});

describe('readGameDetailsSeats: team, team-surrender vote and end votes', () => {
  it('reads each seat\'s team and vote, and who voted to end the game', () => {
    const seats = read(
      [
        { id: 11, team: 0, teamVote: 1 },
        { id: 22, team: 0, teamVote: 2 },
        { id: 33, team: 1 },
      ],
      [22, 33],
    );
    expect(seats?.map((s) => [s.id, s.team, s.teamVote, s.votedToEnd])).toEqual([
      [11, 0, 1, false],
      [22, 0, 2, true],
      [33, 1, 0, true],
    ]);
  });

  it('reads no votes when the dict is absent', () => {
    expect(read([{ id: 11 }])?.[0]?.votedToEnd).toBe(false);
  });

  it('leaves the end votes unknown (and the seats read) when the dict is not a dict', () => {
    const odd = new WarappBundle(
      CHAT_BUNDLE.replace(
        "e.g13=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return P.Td(a)}):null;",
        'e.g13=P.Yc(a);',
      ),
      'odd',
    );
    const w = new Writer();
    writeGameDetailsAndChat(w, null, [{ id: 11 }]);
    const seats = readGameDetailsSeats(odd, new Reader(w.bytes()));
    expect(seats?.[0]?.id).toBe(11);
    expect(seats?.[0]?.votedToEnd).toBeUndefined();
  });
});

describe('teamSurrenderOf', () => {
  it('is unavailable without a team of two or more still playing', () => {
    expect(teamSurrenderOf([seat({ id: 11, team: -1 }), seat({ id: 22, team: -1 })], 11)).toEqual({ available: false });
    expect(teamSurrenderOf([seat({ id: 11, team: 0 }), seat({ id: 22, team: 1 })], 11)).toEqual({ available: false });
    expect(teamSurrenderOf([seat({ id: 11 }), seat({ id: 22, state: 3 })], 11)).toEqual({ available: false });
    expect(teamSurrenderOf([seat({ id: 11 }), seat({ id: 22, ai: true })], 11)).toEqual({ available: false });
  });

  it('is unknown when my seat or a team is not read', () => {
    expect(teamSurrenderOf([seat({ id: 22 })], 11)).toBeUndefined();
    expect(teamSurrenderOf([seat({ id: 11 }), seat({ id: 22 })], undefined)).toBeUndefined();
    expect(teamSurrenderOf([seat({ id: 11, team: undefined }), seat({ id: 22 })], 11)).toBeUndefined();
  });

  it('reports no proposal open, with who is on my team', () => {
    expect(teamSurrenderOf([seat({ id: 11 }), seat({ id: 22 }), seat({ id: 33, team: 1 })], 11)).toEqual({
      available: true,
      team: [11, 22],
      open: false,
      proposer: null,
      yes: [],
      no: [],
      waiting: [],
      myVote: 'none',
    });
  });

  it('reports an open proposal: the proposer, the yes votes, the no votes and who has not voted', () => {
    const seats = [seat({ id: 11 }), seat({ id: 22, teamVote: 1 }), seat({ id: 33, teamVote: 2 }), seat({ id: 44 }), seat({ id: 55, team: 1 })];
    expect(teamSurrenderOf(seats, 11)).toEqual({
      available: true,
      team: [11, 22, 33, 44],
      open: true,
      proposer: 22,
      yes: [22, 33],
      no: [],
      waiting: [11, 44],
      myVote: 'none',
    });
    expect(teamSurrenderOf(seats, 33)).toMatchObject({ myVote: 'yes' });
    expect(teamSurrenderOf(seats, 22)).toMatchObject({ myVote: 'proposed' });
  });

  it('reports a no vote that ended the proposal', () => {
    const seats = [seat({ id: 11, teamVote: 3 }), seat({ id: 22 })];
    expect(teamSurrenderOf(seats, 22)).toMatchObject({ open: false, proposer: null, no: [11], myVote: 'none' });
    expect(teamSurrenderOf(seats, 11)).toMatchObject({ myVote: 'no' });
  });
});

describe('endVotesOf', () => {
  it('lists who voted to end the game and who still plays without voting', () => {
    const seats = [seat({ id: 11, votedToEnd: true }), seat({ id: 22 }), seat({ id: 33, ai: true }), seat({ id: 44, state: 3 })];
    expect(endVotesOf(seats, 22)).toEqual({ voted: [11], notYet: [22], myVote: false });
    expect(endVotesOf(seats, 11)).toEqual({ voted: [11], notYet: [22], myVote: true });
    expect(endVotesOf(seats, 99)).toEqual({ voted: [11], notYet: [22], myVote: null });
  });

  it('is unknown when the votes were not read', () => {
    expect(endVotesOf([seat({ id: 11, votedToEnd: undefined })], 11)).toBeUndefined();
  });
});
