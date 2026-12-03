// #833: the chat lines the disclosure check reads — GameFeed ids, every reader known — from one chat read. A public
// line, a line whose sender or group members cannot be told, is left out. Every id and name is made up.
import { describe, expect, it } from 'vitest';
import { disclosureLines } from '../src/tools/chat-disclosure.js';
import type { Game } from '../src/normalize.js';

// GameFeed id = two check digits + in-game id + two check digits.
const ANN = { id: 3312345644, inGame: 123456 };
const BOB = { id: 7176543229, inGame: 765432 };
const CAT = { id: 5523456788, inGame: 234567 };
const game = {
  id: 1,
  players: [
    { id: ANN.id, name: 'Ann', team: 1 },
    { id: BOB.id, name: 'Bob', team: 1 },
    { id: CAT.id, name: 'Cat', team: 2 },
  ],
} as unknown as Game;

describe('disclosureLines (#833)', () => {
  it('reads private, team and group lines with their readers; leaves out public, unknown senders and unknown members', () => {
    const out = disclosureLines(game, {
      lines: [
        { sender: CAT.inGame, text: 'p', turn: null, channel: 'private', to: ANN.inGame },
        { sender: BOB.inGame, text: 't', turn: null, channel: 'team', team: 1 },
        { sender: CAT.inGame, text: 'g', turn: null, channel: 'unknown', group: 9 },
        { sender: CAT.inGame, text: 'g2', turn: null, channel: 'unknown', group: 10 },
        { sender: CAT.inGame, text: 'pub', turn: null, channel: 'public' },
        { sender: 999, text: 'who', turn: null, channel: 'private', to: ANN.inGame },
        { sender: null, text: 'system', turn: null, channel: 'public' },
      ],
      groups: [
        { id: 9, gameId: 1, creator: CAT.inGame, name: 'x', members: [CAT.inGame, BOB.inGame] },
        { id: 10, gameId: 1, creator: CAT.inGame, name: 'y', members: null },
      ],
    });
    expect(out).toEqual([
      { sender: CAT.id, text: 'p', readers: [CAT.id, ANN.id] },
      { sender: BOB.id, text: 't', readers: [BOB.id, ANN.id] },
      { sender: CAT.id, text: 'g', readers: [CAT.id, BOB.id] },
    ]);
  });
});
