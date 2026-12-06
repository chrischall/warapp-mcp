// A bonus worth 0 or less in this game is never a completion (live report, 2026-12-06): a capture was labelled as
// completing a bonus the game overrides to 0, and one completing a −4 bonus was listed among the captures that complete
// a bonus. The game's values come from `mapOf` (its `OverriddenBonuses` applied); a bonus the overrides leave out keeps
// the map's own value. Synthetic fixture (the lobby map, made-up ids); no war.app traffic.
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

/** The lobby game in play, its bonus 118 (+2 on the map) overridden to `value` (none: not overridden). */
function game(value?: number): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  const settings = { ...(f.settings as Record<string, unknown>), OverriddenBonuses: value === undefined ? [] : [{ bonusID: 118, value }] };
  return { ...f, state: 'Playing', numberOfTurns: '2', players, settings };
}

// 159 Hornwood – 161 Sheepshead Hills – 157 Widow's Watch form bonus 118 (+2 on the map): Ann holds two, 157 is a
// 2-army neutral, so one capture completes it. Bob's 7 on 158 borders all three.
const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
  { id: 135, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];
const routes = () => (req: DecodedRequest): Partial<ReplyFrame> => {
  if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, BOARD, [ANN.inGame]) };
  throw new Error(`unexpected method ${req.method}`);
};

interface Named {
  id: number;
  name: string;
}
interface Plan {
  expected: { captures: Named[]; bonusesCompleted: Array<Named & { value: number }> };
  rationale: string[];
}
interface Structured {
  freeCaptures?: Array<{ territory: Named; bonuses: Array<Named & { value: number; missingAfter: number; completes: boolean }> }>;
}
interface Lean {
  freeCaptures?: Array<{ territory: string; completes?: string[] }>;
}

async function plan(value: number | undefined, args: Record<string, unknown>) {
  await h?.harness.close();
  h = await liveHarness({ feed: [game(value)], warapp: routes() });
  return h.call('warapp_plan_turn', { game_id: GAME, player: 'Ann', ...args });
}

describe('a bonus worth 0 or less is never counted as a completion', () => {
  it('the base value stands when the game does not override it: taking 157 completes bonus 118 (+2)', async () => {
    const p = payload<Plan>(await plan(undefined, { structured: false, goal: 'expand' }));
    expect(p.expected.captures.map((c) => c.id)).toContain(157);
    expect(p.expected.bonusesCompleted).toEqual([expect.objectContaining({ id: 118, value: 2 })]);
  });

  it('overridden to 0: the capture is no completion in expected.bonusesCompleted', async () => {
    const p = payload<Plan>(await plan(0, { structured: false, goal: 'expand' }));
    expect(p.expected.bonusesCompleted).toEqual([]);
  });

  it('overridden to 0: the free captures do not list it, nor say 157 completes it', async () => {
    const s = payload<Structured>(await plan(0, { structured: true, goal: 'expand' }));
    const at = (s.freeCaptures ?? []).find((c) => c.territory.id === 157);
    expect(at).toBeDefined();
    expect(at!.bonuses.filter((b) => b.id === 118)).toEqual([]);
  });

  it('overridden to −4: the planner does not take it, and the free captures never call it a completion', async () => {
    const p = payload<Plan>(await plan(-4, { structured: false, goal: 'expand' }));
    expect(p.expected.bonusesCompleted).toEqual([]);
    expect(p.expected.captures.map((c) => c.id)).not.toContain(157);
    const s = payload<Structured>(await plan(-4, { structured: true, goal: 'expand' }));
    const at = (s.freeCaptures ?? []).find((c) => c.territory.id === 157);
    expect(at!.bonuses.filter((b) => b.id === 118)).toEqual([expect.objectContaining({ value: -4, missingAfter: 0, completes: false })]);
    const lean = payload<Lean>(await plan(-4, { goal: 'expand' }));
    for (const c of lean.freeCaptures ?? []) expect(c.completes ?? []).toEqual([]);
  });
});
