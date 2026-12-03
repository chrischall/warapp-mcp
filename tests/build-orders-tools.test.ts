// #814: warapp_build_orders — intents in, the orders warapp_submit_turn accepts out. Synthetic board on the anonymized
// lobby fixture's map; no war.app traffic.
import { afterEach, describe, expect, it, vi } from 'vitest';

// #837 item 7: the income warapp_build_orders hands the commander check, recorded (the check itself runs unchanged).
const commanderIncomes = vi.hoisted(() => [] as number[]);
vi.mock('../src/tools/turn.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/tools/turn.js')>();
  return {
    ...real,
    commanderCheck: (...a: Parameters<typeof real.commanderCheck>) => {
      commanderIncomes.push(a[1].income);
      return real.commanderCheck(...a);
    },
  };
});
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { armiesToTake } from '../src/analysis/combat.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticActiveCard, type SyntheticCard, type SyntheticTerritory } from './protocol/live-bundle.js';
import { writeGameDetailsAndChat } from './protocol/chat-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const ME_PAGE = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };

function game(settings?: Record<string, unknown>): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  return { ...f, state: 'Playing', numberOfTurns: '2', players, ...(settings ? { settings } : {}) };
}

// Fixture map: 159 – 161 – 157 form bonus 118 (+2); 158 borders all three; 135 borders 159 and 158.
const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
  { id: 135, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];

async function harness(
  cards?: { hand: SyntheticCard[]; settings: Record<string, unknown> },
  board: SyntheticTerritory[] = BOARD,
  active?: SyntheticActiveCard[],
): Promise<Harness> {
  return liveHarness({
    feed: [game(cards?.settings)],
    pages: ME_PAGE,
    warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
      if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, board, [ANN.inGame, ...(active ? [BOB.inGame] : [])], cards ? { [ANN.inGame]: cards.hand } : {}, undefined, active) };
      if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, null, [{ id: ANN.inGame }, { id: BOB.inGame }]) };
      throw new Error(`unexpected method ${req.method}`);
    },
  });
}

interface Out {
  income: number;
  orders: Array<{ kind: string; territory?: number; armies: number; from?: number; to?: number }>;
  unfunded: Array<{ intent: number; kind: string; need?: number; have?: number; short?: number; reason: string }>;
  leftover?: Array<{ territory: number; armies: number }>;
  valid: boolean | null;
  refusal?: string;
  refusals?: Array<{ code: string; text: string; override?: string }>;
  intents?: unknown[];
}

const build = async (args: Record<string, unknown>) => payload<Out>(await h!.call('warapp_build_orders', { game_id: GAME, ...args }));

describe('warapp_build_orders (#814)', () => {
  it('builds orders from intents that warapp_submit_turn accepts, deploying the whole income', async () => {
    h = await harness();
    const out = await build({ intents: [{ kind: 'take', territory: 157 }, { kind: 'hold', territory: 161, against: 'stacks' }], late: [157] });
    expect(out.valid).toBe(true);
    expect(out.unfunded).toEqual([]);
    const deploys = out.orders.filter((o) => o.kind === 'deploy');
    expect(deploys.reduce((s, d) => s + d.armies, 0)).toBe(out.income);
    const take = out.orders.find((o) => o.kind === 'move' && o.to === 157)!;
    expect(take.armies).toBe(armiesToTake(2));
    // The orders go straight into the submit: its preview (the same validator) asks only for the confirmation.
    const preview = payload<{ confirmToken?: string }>(await h.call('warapp_submit_turn', { game_id: GAME, orders: out.orders }));
    expect(preview.confirmToken).toEqual(expect.any(String));
    // Compact: no per-intent rows; full adds them.
    expect(out).not.toHaveProperty('intents');
    expect((await build({ intents: [{ kind: 'take', territory: 'Widow\'s Watch' }], view: 'full' })).intents).toHaveLength(1);
  });

  it('#842 item 4: the compact view lists each hold as standing already, funded with a deploy, or unfunded', async () => {
    h = await harness();
    const out = payload<Out & { holds?: Array<Record<string, unknown>> }>(
      await h.call('warapp_build_orders', {
        game_id: GAME,
        intents: [
          { kind: 'hold', territory: 159, against: 1 },
          { kind: 'hold', territory: 161, against: 'stacks' },
          { kind: 'hold', territory: 161, against: 1000 },
        ],
      }),
    );
    expect(out.holds).toEqual([
      { intent: 0, territory: 159, state: 'holds' },
      { intent: 1, territory: 161, state: 'funded', deploy: expect.any(Number) },
      { intent: 2, territory: 161, state: 'unfunded' },
    ]);
    expect((out.holds![1]!.deploy as number) > 0).toBe(true);
    // No hold intent: no such field.
    expect(await build({ intents: [{ kind: 'take', territory: 157 }] })).not.toHaveProperty('holds');
  });

  it('reports an intent it cannot fund, with the shortfall, and spends nothing on it', async () => {
    h = await harness();
    const out = await build({ intents: [{ kind: 'take', territory: 158 }] });
    // 7 on 158 needs armiesToTake(7); 159 can move 5 plus the income.
    expect(out.unfunded).toEqual([expect.objectContaining({ intent: 0, kind: 'take', need: armiesToTake(7), have: 5 + out.income, reason: 'income' })]);
    expect(out.orders.some((o) => o.kind === 'move')).toBe(false);
    expect(out.valid).toBe(true);
    expect(textOf(await h.call('warapp_build_orders', { game_id: GAME, intents: [{ kind: 'take', territory: 158 }] })).length).toBeLessThan(1500);
  });

  it('takes every intent kind by id or name, and refuses a card not in the hand', async () => {
    h = await harness();
    const out = await build({
      intents: [
        { kind: 'deploy', territory: 159, armies: 2 },
        { kind: 'strike', territory: 158, from: 159, win_chance: 0.5 },
        { kind: 'move', from: 159, to: 161, armies: 'all' },
        { kind: 'take', territory: 157, armies: 3, from: 161 },
        { kind: 'hold', territory: 161, against: 4 },
      ],
      leftover_to: 161,
    });
    expect(out.valid).toBe(true);
    expect(out.orders.filter((o) => o.kind === 'deploy').reduce((s, d) => s + d.armies, 0)).toBe(out.income);
    expect(out.unfunded.map((u) => u.kind)).toContain('strike');
    const res = await h.call('warapp_build_orders', { game_id: GAME, intents: [{ kind: 'take', territory: 157 }], cards: ['Reinforcement'] });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/No card "Reinforcement"/);
  });

  describe('cards', () => {
    const R1 = 'abababababababababababababababab';
    const R2 = 'cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd';
    const AIR = '55555555666666667777777788888888';
    const piece = { NumPieces: 4, InitialPieces: 0, MinimumPiecesPerTurn: 0, Weight: 1.0 };
    const settings = (max: number) => ({
      ...(lobbyFixture().settings as Record<string, unknown>),
      AirliftCard: piece,
      ReinforcementCard: { ...piece, FixedArmies: 5 },
      MaxCardsHold: max,
    });
    const hand: SyntheticCard[] = [
      { id: R1, type: 1, armies: 5 },
      { id: R2, type: 1, armies: 5 },
      { id: AIR, type: 6 },
    ];
    const deployed = (o: Out) => o.orders.filter((x) => x.kind === 'deploy').reduce((n, d) => n + d.armies, 0);

    it('plays the Reinforcement cards named, by name or id, their armies deployed, and refuses a hand left over the limit (#829)', async () => {
      h = await harness({ hand, settings: settings(1) });
      const none = await build({ intents: [{ kind: 'take', territory: 157 }], cards: [] });
      const out = await build({ intents: [{ kind: 'take', territory: 157 }], cards: ['Reinforcement', R2] });
      expect(out.income).toBe(none.income + 10);
      expect(deployed(out)).toBe(out.income);
      expect(out.orders.filter((o) => o.kind === 'card')).toEqual([
        { kind: 'card', card: R1 },
        { kind: 'card', card: R2 },
      ]);
      expect(out.valid).toBe(true);
      // Three cards against a limit of 1, none played: warapp_submit_turn refuses that (error 51), so `valid` is false.
      expect(none).toMatchObject({ valid: false, refusals: [expect.objectContaining({ code: 'must-use-card' })] });
      expect(none.refusal).toMatch(/limit is 1, so 2 cards must be played or discarded/);
    });

    it('refuses a targeted card, and by default plays and sheds as warapp_plan_turn does', async () => {
      const AIR2 = '55555555666666667777777799999999';
      h = await harness({ hand: [{ id: R1, type: 1, armies: 5 }, { id: AIR, type: 6 }, { id: AIR2, type: 6 }], settings: settings(1) });
      const res = await h.call('warapp_build_orders', { game_id: GAME, intents: [{ kind: 'take', territory: 157 }], cards: ['Airlift'] });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatch(/needs a target/);
      const out = await build({ intents: [{ kind: 'take', territory: 157 }] });
      // Over the limit of 1: the Reinforcement played, one Airlift discarded, both before any deploy.
      const kinds = out.orders.map((o) => o.kind);
      expect(kinds.filter((k) => k === 'card')).toHaveLength(1);
      expect(kinds.filter((k) => k === 'discard')).toHaveLength(1);
      expect(kinds.indexOf('deploy')).toBeGreaterThan(Math.max(kinds.indexOf('discard'), kinds.indexOf('card')));
      expect(out.valid).toBe(true);
      expect(deployed(out)).toBe(out.income);
    });
  });

  describe('#829', () => {
    it('item 3: a take and a move on one pair come back as one order the validator accepts', async () => {
      h = await harness();
      const out = await build({ intents: [{ kind: 'take', territory: 157, from: 161 }, { kind: 'move', from: 161, to: 157, armies: 2 }] });
      expect(out.orders.filter((o) => o.kind === 'move')).toEqual([{ kind: 'move', from: 161, to: 157, armies: armiesToTake(2)! + 2 }]);
      expect(out.valid).toBe(true);
      expect(out).not.toHaveProperty('refusal');
    });

    it('item 4: an attack on a truce partner is a refusal, as warapp_submit_turn refuses it', async () => {
      h = await harness();
      payload(await h.call('warapp_record_agreement', { game_id: GAME, player: 'Ann', with: 'Bob', status: 'agreed' }));
      const out = await build({ intents: [{ kind: 'take', territory: 158, armies: 3, from: 159 }] });
      expect(out.valid).toBe(false);
      expect(out.refusals).toEqual([expect.objectContaining({ code: 'truce', override: 'break_agreement' })]);
      expect(out.refusal).toMatch(/agreement a1/);
      // The neutral is no break.
      expect((await build({ intents: [{ kind: 'take', territory: 157 }] })).valid).toBe(true);
    });

    it('item 4: a hand over the limit with the cards given is a refusal (error 51), as the submit makes it', async () => {
      const piece = { NumPieces: 4, InitialPieces: 0, MinimumPiecesPerTurn: 0, Weight: 1.0 };
      const settings = { ...(lobbyFixture().settings as Record<string, unknown>), AirliftCard: piece, ReinforcementCard: { ...piece, FixedArmies: 5 }, MaxCardsHold: 1 };
      h = await harness({ hand: [{ id: 'abababababababababababababababab', type: 1, armies: 5 }, { id: '55555555666666667777777788888888', type: 6 }], settings });
      const out = await build({ intents: [{ kind: 'take', territory: 157 }], cards: [] });
      expect(out.valid).toBe(false);
      expect(out.refusals).toEqual([expect.objectContaining({ code: 'must-use-card' })]);
      // Playing the Reinforcement brings the hand to the limit.
      expect((await build({ intents: [{ kind: 'take', territory: 157 }], cards: ['Reinforcement'] })).valid).toBe(true);
    });

    it("item 4: orders that leave the commander takeable are a refusal, as the submit's commander check makes it", async () => {
      const CMDR = '0123456789abcdef0123456789abcdef';
      const board: SyntheticTerritory[] = [
        { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6, units: [{ kind: 'commander', id: CMDR, owner: ANN.inGame }] },
        { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
        { id: 157, fogLevel: 1, owner: ANN.inGame, armies: 3 },
        { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 16 },
      ];
      h = await harness({ hand: [], settings: { ...(lobbyFixture().settings as Record<string, unknown>), Commanders: true, SanctionsCard: 'none' } }, board);
      const away = await build({ intents: [{ kind: 'deploy', territory: 161, armies: 7 }] });
      expect(away.valid).toBe(false);
      expect(away.refusals).toEqual([expect.objectContaining({ code: 'commander-risk', override: 'accept_commander_risk' })]);
      expect(away.refusal).toMatch(/commander on territory 159/);
      const home = await build({ intents: [{ kind: 'deploy', territory: 159, armies: 7 }] });
      expect(home.valid).toBe(true);
    });

    it("#837 item 7: under Sanctions on me the commander check reads the submit's income (the cut one), not the board's", async () => {
      const CMDR = '0123456789abcdef0123456789abcdef';
      const board: SyntheticTerritory[] = [{ ...BOARD[0]!, units: [{ kind: 'commander', id: CMDR, owner: ANN.inGame }] }, ...BOARD.slice(1)];
      // The lobby fixture: Sanctions 60% for 1 turn; numberOfTurns 2, so turn 3, the card running until turn 4.
      const san: SyntheticActiveCard = { card: 'Sanctions', target: ANN.inGame, by: BOB.inGame, guid: 'cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd', expiresAfterTurn: 3 };
      h = await harness({ hand: [], settings: { ...(lobbyFixture().settings as Record<string, unknown>), Commanders: true } }, board, [san]);
      commanderIncomes.length = 0;
      const out = await build({ intents: [{ kind: 'deploy', territory: 159, armies: 2 }] });
      // warapp_submit_turn checks the commander at `sanction.income` (5 cut to 2 at 60%), and so does this.
      expect(out.income).toBe(2);
      expect(commanderIncomes).toEqual([2]);
      expect(out.valid).toBe(true);
    });
  });
});
