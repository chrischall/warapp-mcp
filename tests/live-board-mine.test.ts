// warapp_get_live_board `mine: true` (owner-approved): my territories only, most armies first, each flagged when it
// borders an enemy (the enemies beside it by GameFeed id) or the fog, with the bonuses it is in — the play loop parsed
// this out of a 105 KB full view. Bounded; the full and compact views are unchanged. Synthetic board, no war.app call.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const SIGNED_IN_ANN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };

function game(): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  return { ...f, state: 'Playing', numberOfTurns: '2', players };
}

// On the fixture map: 159 Hornwood borders 135, 158, 161; 161 borders 157, 158, 159; 157 borders 158, 161.
// 159, 161 and 157 make bonus 118; 158 and 135 are in 116; all five in 212.
const BOARD: SyntheticTerritory[] = [
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 157, fogLevel: 1, owner: ANN.inGame, armies: 9 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
  { id: 135, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];

function server(territories: SyntheticTerritory[]) {
  return (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method !== Method.GetLatestGameInfo) throw new Error(`unexpected method ${req.method}`);
    return { body: (w) => writeLatestGameInfo(w, territories, [ANN.inGame]) };
  };
}

describe('warapp_get_live_board mine: true', () => {
  it('lists my territories by armies, most first, with the enemies and fog beside each and its bonuses', async () => {
    h = await liveHarness({ feed: [game()], pages: SIGNED_IN_ANN, warapp: server(BOARD) });
    const p = payload(await h.call('warapp_get_live_board', { game_id: GAME, mine: true }));
    expect(p.mine).toEqual({
      player: Number(ANN.feed),
      territories: 3,
      armies: 18,
      bordersEnemy: 3,
      shown: 3,
    });
    expect(p.territories).toEqual([
      { id: 157, name: "Widow's Watch", armies: 9, bordersEnemy: true, enemies: [Number(BOB.feed)], enemyArmiesAdjacent: 7, bonuses: [118, 212] },
      { id: 159, name: 'Hornwood', armies: 6, bordersEnemy: true, enemies: [Number(BOB.feed)], enemyArmiesAdjacent: 7, bordersFog: true, bonuses: [118, 212] },
      { id: 161, name: 'Sheepshead Hills', armies: 3, bordersEnemy: true, enemies: [Number(BOB.feed)], enemyArmiesAdjacent: 7, bonuses: [118, 212] },
    ]);
    // Bob's land and the neutral or fogged land are not listed.
    expect(p).not.toHaveProperty('players');
    expect(p.game).toMatchObject({ id: GAME, turn: 3 });
  });

  it('an enemy on owner-only land (Light Fog) borders me as an enemy, not fog; its hidden stack reads null (#883 review)', async () => {
    const light: SyntheticTerritory[] = [
      { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
      { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
      { id: 157, fogLevel: 1, owner: ANN.inGame, armies: 9 },
      { id: 158, fogLevel: 3, owner: BOB.inGame, armies: 0 },
      { id: 135, fogLevel: 1, owner: BOB.inGame, armies: 4 },
    ];
    h = await liveHarness({ feed: [game()], pages: SIGNED_IN_ANN, warapp: server(light) });
    const rows = payload(await h.call('warapp_get_live_board', { game_id: GAME, mine: true })).territories as Array<Record<string, unknown>>;
    const row = (id: number) => rows.find((r) => r.id === id)!;
    // 157 borders only 158 (owner-only): an enemy, its count unknown.
    expect(row(157)).toMatchObject({ bordersEnemy: true, enemies: [Number(BOB.feed)], enemyArmiesAdjacent: null });
    expect(row(157)).not.toHaveProperty('bordersFog');
    // 159 borders 158 (unknown) and 135 (4 in view): the largest seen, 4.
    expect(row(159)).toMatchObject({ bordersEnemy: true, enemyArmiesAdjacent: 4 });
  });

  it('a territory with no enemy beside it is flagged false, with no enemies list', async () => {
    const quiet: SyntheticTerritory[] = [
      { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
      { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
      { id: 157, fogLevel: 1, owner: ANN.inGame, armies: 1 },
      { id: 158, fogLevel: 1, owner: 0, armies: 2 },
      { id: 135, fogLevel: 1, owner: 0, armies: 2 },
    ];
    h = await liveHarness({ feed: [game()], pages: SIGNED_IN_ANN, warapp: server(quiet) });
    const p = payload(await h.call('warapp_get_live_board', { game_id: GAME, mine: true }));
    expect((p.territories as Array<Record<string, unknown>>).map((t) => [t.id, t.bordersEnemy, 'enemies' in t])).toEqual([
      [159, false, false],
      [161, false, false],
      [157, false, false],
    ]);
    expect(p.mine).toMatchObject({ bordersEnemy: 0 });
  });

  it('is bounded: at most `limit` rows (default 100), the rest counted, and small', async () => {
    const f = lobbyFixture();
    const ids = (f.map as { territories: Array<{ id: string }> }).territories.map((t) => Number(t.id)).slice(0, 260);
    const big: SyntheticTerritory[] = ids.map((id, i) => ({ id, fogLevel: 1, owner: i % 2 ? ANN.inGame : BOB.inGame, armies: (i * 7) % 50 }));
    h = await liveHarness({ feed: [game()], pages: SIGNED_IN_ANN, warapp: server(big) });
    const res = await h.call('warapp_get_live_board', { game_id: GAME, mine: true });
    const p = payload(res);
    const rows = p.territories as Array<{ armies: number }>;
    expect(rows).toHaveLength(100);
    expect(p.mine).toMatchObject({ territories: 130, shown: 100, omitted: 30 });
    const armies = rows.map((r) => r.armies);
    expect(armies).toEqual([...armies].sort((a, b) => b - a));
    const text = (res.content as Array<{ text: string }>)[0]!.text;
    expect(text.length).toBeLessThan(16_000);
    const full = await h.call('warapp_get_live_board', { game_id: GAME, view: 'full' });
    expect((full.content as Array<{ text: string }>)[0]!.text.length).toBeGreaterThan(text.length * 2);
    const few = payload(await h.call('warapp_get_live_board', { game_id: GAME, mine: true, limit: 5 }));
    expect(few.territories).toHaveLength(5);
    expect(few.mine).toMatchObject({ shown: 5, omitted: 125 });
  });

  it('refuses a mixture with the other filters, and leaves the other views unchanged', async () => {
    h = await liveHarness({ feed: [game()], pages: SIGNED_IN_ANN, warapp: server(BOARD) });
    const res = await h.call('warapp_get_live_board', { game_id: GAME, mine: true, owner: 'Bob' });
    expect(res.isError).toBe(true);
    const compact = payload(await h.call('warapp_get_live_board', { game_id: GAME }));
    expect(compact).not.toHaveProperty('mine');
    expect((compact.territories as unknown[]).length).toBe(4);
  });
});
