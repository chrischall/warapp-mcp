// #875 item 3 (owner decision 2026-12-10): warapp_my_games remembers each game's details seats for 60 s, dropped by a
// push for the game, by a new turn in the list, and by any confirm-gated write of ours. Synthetic ids only.
import { describe, expect, it } from 'vitest';
import type { RawMyGame } from '../src/my-games.js';
import type { DetailsSeat } from '../src/surrender-pending.js';
import { createGameFacts, dropSurrenderMemos, SURRENDER_MEMO_TTL_MS } from '../src/tools/game-facts.js';
import { myGamesSurrenders } from '../src/tools/my-games.js';

const ME = 111;
const BOB = 222;
const game = (id: number, lastTurn = 3): RawMyGame => ({
  id,
  name: `G${id}`,
  lastTurn,
  stateCode: 3,
  players: [
    { id: ME, name: 'Ann', stateCode: 2, committed: false },
    { id: BOB, name: 'Bob', stateCode: 2, committed: false },
  ],
});
const seats = (bobSurrenders: boolean): DetailsSeat[] => [
  { id: ME, ai: false, turnedAI: false, state: 2, surrendered: false, acceptedBy: [] },
  { id: BOB, ai: false, turnedAI: false, state: 2, surrendered: bobSurrenders, acceptedBy: [] },
];
const ctx = {} as Parameters<typeof myGamesSurrenders>[0];

function reader(answer: () => DetailsSeat[] | undefined) {
  const asked: number[] = [];
  return { asked, read: async (_c: unknown, id: number) => (asked.push(id), answer()) };
}

describe('the surrender memo (#875 item 3)', () => {
  it('reads a game once within the TTL, and again after it', async () => {
    const facts = createGameFacts();
    let t = 1_000;
    const r = reader(() => seats(false));
    const opts = { facts, now: () => t, read: r.read };
    await myGamesSurrenders(ctx, [game(1)], ME, opts);
    t += SURRENDER_MEMO_TTL_MS - 1;
    const again = await myGamesSurrenders(ctx, [game(1)], ME, opts);
    expect(r.asked).toEqual([1]);
    expect(again.byGame.get(1)).toEqual([]);
    t += 1;
    await myGamesSurrenders(ctx, [game(1)], ME, opts);
    expect(r.asked).toEqual([1, 1]);
    expect(SURRENDER_MEMO_TTL_MS).toBe(60_000);
  });

  it('a new turn in the list, a push (drop) or a write of ours reads again', async () => {
    const facts = createGameFacts();
    let surrendering = false;
    const r = reader(() => seats(surrendering));
    const opts = { facts, now: () => 5_000, read: r.read };
    await myGamesSurrenders(ctx, [game(1)], ME, opts);
    // A new turn: the row's last turn moved on.
    await myGamesSurrenders(ctx, [game(1, 4)], ME, opts);
    expect(r.asked).toEqual([1, 1]);
    // A push for the game.
    surrendering = true;
    facts.surrenderSeats.delete(1);
    const pushed = await myGamesSurrenders(ctx, [game(1, 4)], ME, opts);
    expect(r.asked).toEqual([1, 1, 1]);
    expect(pushed.byGame.get(1)).toEqual([expect.objectContaining({ inGameId: BOB, owedByMe: true })]);
    // A write of ours drops every memo.
    dropSurrenderMemos();
    await myGamesSurrenders(ctx, [game(1, 4)], ME, opts);
    expect(r.asked).toEqual([1, 1, 1, 1]);
  });

  it('never keeps a failed read, nor serves one account what another read', async () => {
    const facts = createGameFacts();
    let fail = true;
    const r = reader(() => (fail ? undefined : seats(false)));
    const opts = { facts, now: () => 5_000, read: r.read };
    expect((await myGamesSurrenders(ctx, [game(1)], ME, opts)).byGame.get(1)).toBeNull();
    fail = false;
    await myGamesSurrenders(ctx, [game(1)], ME, opts);
    expect(r.asked).toEqual([1, 1]);
    const other = { ...game(1), players: [{ id: 333, name: 'Cat', stateCode: 2, committed: false }, ...game(1).players] };
    await myGamesSurrenders(ctx, [other], 333, opts);
    expect(r.asked).toEqual([1, 1, 1]);
  });
});
