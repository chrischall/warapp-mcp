// warapp_send_chat's `card-play` and `exception` commitments end to end: checked, recorded in the ledger, shown by
// warapp_get_relations, warned on by warapp_submit_turn and warapp_plan_turn, and a confirmed play marking the promise
// fulfilled. Synthetic ids, names and cards only; nothing reaches war.app.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { newAgreement } from '../src/analysis/relations.js';
import { emptyLedger, readLedger, writeLedger } from '../src/relations-store.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticCard, type SyntheticTerritory } from './protocol/live-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const CAT = { feed: '5523456788', inGame: 234567 };
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };
const TURN = 3;
const SAN: SyntheticCard = { id: 'cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd', type: 9 };

function game(state = 'Playing', turnsDone = TURN - 1) {
  const f = lobbyFixture();
  const named = [
    { id: ANN.feed, name: 'Ann' },
    { id: BOB.feed, name: 'Bob' },
    { id: CAT.feed, name: 'Cat' },
  ];
  const players = (f.players as Array<Record<string, string>>).map((p, i) => ({ ...p, ...named[i] })).slice(0, 3);
  return { ...f, state, numberOfTurns: String(turnsDone), players };
}

const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
  { id: 135, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];

function server(hand: SyntheticCard[] = []) {
  const sent: string[] = [];
  const orders: Uint8Array[] = [];
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method === Method.GetLatestGameInfo)
      return { body: (w) => writeLatestGameInfo(w, BOARD, [ANN.inGame, BOB.inGame, CAT.inGame], { [ANN.inGame]: hand }) };
    if (req.method === Method.SendChat) {
      req.body.int32();
      sent.push(req.body.string() ?? '');
      return { body: (w) => w.bool(false) };
    }
    if (req.method === Method.SendOrders) {
      orders.push(req.body.raw(req.body.remaining));
      return { body: (w) => w.bool(true).bool(false) };
    }
    throw new Error(`unexpected method ${req.method}`);
  };
  return { sent, orders, warapp };
}

async function start(hand: SyntheticCard[] = [], feed: unknown[] = [game()]) {
  const s = server(hand);
  h = await liveHarness({ feed, pages: SIGNED_IN, warapp: s.warapp });
  return s;
}

const send = (commitments: unknown[]) => h!.call('warapp_send_chat', { game_id: GAME, message: 'a message', to: 'Bob', commitments });
async function confirmed(commitments: unknown[]) {
  const preview = payload(await send(commitments));
  expect(preview.confirmToken).toEqual(expect.any(String));
  return h!.call('warapp_send_chat', { game_id: GAME, message: 'a message', to: 'Bob', commitments, confirmToken: preview.confirmToken });
}
const ledger = async () => readLedger(h!.dataDir, GAME, Number(ANN.feed));
const income = async () => payload<{ income: number }>(await h!.call('warapp_plan_turn', { structured: false, game_id: GAME, player: 'Ann' })).income;

describe('warapp_send_chat: a card-play promise', () => {
  it('the description names both new kinds', async () => {
    h = await liveHarness();
    const tool = (await h.harness.client.listTools()).tools.find((t) => t.name === 'warapp_send_chat')!;
    expect(tool.description).toMatch(/card-play, exception/);
    expect(JSON.stringify(tool.inputSchema)).toMatch(/card-play/);
  });

  it('recorded as promised (players by GameFeed id, the due turn), and shown pending by warapp_get_relations', async () => {
    const s = await start();
    const p = payload<{ commitments: { recorded: Array<{ id: string; kind: string }> } }>(
      await confirmed([{ kind: 'card-play', card: 'Sanctions', player: 'Bob', players: ['Cat'], due: { by_turn: TURN + 1 } }]),
    );
    expect(p.commitments.recorded).toEqual([{ index: 0, kind: 'card-play', id: 'c1' }]);
    expect(s.sent).toEqual(['a message']);
    expect((await ledger())?.commitments).toEqual([
      { id: 'c1', sentTurn: TURN, kind: 'card-play', card: 'Sanctions', with: Number(BOB.feed), players: [Number(CAT.feed)], due: { byTurn: TURN + 1 } },
    ]);
    const rel = payload<{ cardPromises: Array<{ id: string; status: string; card: string }> }>(await h!.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(rel.cardPromises).toEqual([expect.objectContaining({ id: 'c1', card: 'Sanctions', status: 'pending', due: { byTurn: TURN + 1 } })]);
  });

  it('refused when the card goes on the wrong side for the game (Sanctions cuts income: never on me), or by a turn past', async () => {
    const s = await start();
    expect(textOf(await send([{ kind: 'card-play', card: 'Sanctions', players: ['Ann'], due: 'when-complete' }]))).toMatch(/Sanctions/);
    expect((await send([{ kind: 'card-play', card: 'Sanctions', players: ['Cat'], due: { by_turn: TURN - 1 } }])).isError).toBe(true);
    expect(s.sent).toEqual([]);
    expect(await ledger()).toBeUndefined();
  });

  it('warapp_get_relations shows one whose last turn passed as lapsed', async () => {
    await start();
    await writeLedger(h!.dataDir, {
      ...emptyLedger(GAME, Number(ANN.feed)),
      commitments: [{ id: 'c1', sentTurn: 1, kind: 'card-play', card: 'Sanctions', players: [Number(CAT.feed)], due: { byTurn: 2 } }],
    });
    const rel = payload<{ cardPromises: Array<{ status: string }> }>(await h!.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(rel.cardPromises[0]!.status).toBe('lapsed');
  });
});

describe('a card promise due: warnings while I hold the card, and fulfilled by a confirmed play', () => {
  const promise = { id: 'c1', sentTurn: 2, kind: 'card-play' as const, card: 'Sanctions' as const, with: Number(BOB.feed), players: [Number(CAT.feed)], due: 'when-complete' as const };

  it('warapp_plan_turn and warapp_submit_turn warn when the orders do not play it', async () => {
    await start([SAN]);
    await writeLedger(h!.dataDir, { ...emptyLedger(GAME, Number(ANN.feed)), commitments: [promise] });
    const plan = payload<{ warnings: string[] }>(await h!.call('warapp_plan_turn', { structured: false, game_id: GAME, player: 'Ann' }));
    expect(plan.warnings.join('\n')).toMatch(/commitment c1 \(sent turn 2\) promised player \d+ to play Sanctions on .*you hold one and no order here plays it/);
    const preview = JSON.stringify(
      payload(await h!.call('warapp_submit_turn', { game_id: GAME, orders: [{ kind: 'deploy', territory: 159, armies: await income() }] })),
    );
    expect(preview).toMatch(/Your chat commitment c1 .*to play Sanctions .*no order here plays it/);
  });

  it('a submit that plays it on the promised player warns nothing, and once committed marks it fulfilled', async () => {
    const s = server([SAN]);
    // preview, confirm, then the read back shows the turn resolved.
    h = await liveHarness({ feed: [game(), game(), game('Playing', TURN)], pages: SIGNED_IN, warapp: s.warapp });
    await writeLedger(h!.dataDir, { ...emptyLedger(GAME, Number(ANN.feed)), commitments: [promise] });
    const args = { game_id: GAME, income: 5, orders: [{ kind: 'card', card: 'Sanctions', player: 'Cat' }, { kind: 'deploy', territory: 159, armies: 5 }] };
    const preview = payload<{ confirmToken: string }>(await h!.call('warapp_submit_turn', args));
    expect(JSON.stringify(preview)).not.toMatch(/commitment c1/);
    const result = payload<{ status: string; cardPromisesFulfilled?: string[] }>(await h!.call('warapp_submit_turn', { ...args, confirmToken: preview.confirmToken }));
    expect(s.orders).toHaveLength(1);
    expect(result).toMatchObject({ status: 'resolved', cardPromisesFulfilled: ['c1'] });
    expect((await ledger())?.commitments?.[0]).toMatchObject({ id: 'c1', fulfilledTurn: TURN });
  });
});

describe('warapp_send_chat: a territory exception', () => {
  const agreed = async () =>
    payload(await h!.call('warapp_record_agreement', { game_id: GAME, player: 'Ann', with: 'Bob', status: 'agreed', notice_turns: 1 }));

  it('recorded as a theirs exception on the agreement, linked from the ledger', async () => {
    await start();
    await agreed();
    const p = payload<{ commitments: { recorded: Array<{ id: string; kind: string; agreement?: { id: string } }> } }>(
      await confirmed([{ kind: 'exception', agreement: 'a1', territories: [161], turns: [TURN, TURN + 1], leave: 1 }]),
    );
    expect(p.commitments.recorded[0]).toMatchObject({ kind: 'exception', id: 'c1', agreement: { id: 'a1' } });
    const l = await ledger();
    expect(l?.agreements[0]?.exceptions).toEqual([
      expect.objectContaining({ id: 'e1', direction: 'theirs', territories: [161], fromTurn: TURN, toTurn: TURN + 1, recordedTurn: TURN, leave: 1 }),
    ]);
    expect(l?.commitments).toEqual([{ id: 'c1', sentTurn: TURN, kind: 'exception', agreement: 'a1', with: Number(BOB.feed), exception: 'e1' }]);
  });

  it('refused on a territory not mine, and with no agreed truce; nothing sent', async () => {
    const s = await start();
    expect((await send([{ kind: 'exception', agreement: 'a1', territories: [161], turns: TURN }])).isError).toBe(true);
    await agreed();
    expect((await send([{ kind: 'exception', agreement: 'a1', territories: [158], turns: TURN }])).isError).toBe(true);
    expect(s.sent).toEqual([]);
  });

  it('warapp_submit_turn warns when the orders leave more than promised there', async () => {
    await start();
    await agreed();
    await confirmed([{ kind: 'exception', agreement: 'a1', territories: [161], turns: [TURN, TURN + 1], leave: 1 }]);
    const n = await income();
    const text = JSON.stringify(payload(await h!.call('warapp_submit_turn', { game_id: GAME, orders: [{ kind: 'deploy', territory: 161, armies: n }] })));
    expect(text).toMatch(new RegExp(`with at most 1 army on territory 161: these orders leave ${3 + n} there`));
    const ok = JSON.stringify(
      payload(
        await h!.call('warapp_submit_turn', {
          game_id: GAME,
          orders: [
            { kind: 'deploy', territory: 159, armies: n },
            { kind: 'move', from: 161, to: 159, armies: 2 },
          ],
        }),
      ),
    );
    expect(ok).not.toMatch(/with at most 1 army on territory 161/);
  });
});

describe('warapp_diplomacy_board: a card promise', () => {
  const seed = () =>
    writeLedger(h!.dataDir, {
      ...emptyLedger(GAME, Number(ANN.feed)),
      commitments: [{ id: 'c1', sentTurn: 2, kind: 'card-play', card: 'Sanctions', with: Number(BOB.feed), players: [Number(CAT.feed)], due: 'when-complete' }],
    });
  type Board = { games: Array<{ due: unknown[]; orders?: { checks: unknown[] } }> };

  it('lists it as due with whether I hold the card (no orders read: nothing checked)', async () => {
    await start([SAN]);
    await seed();
    const d = payload<{ data: Board }>(await h!.call('warapp_diplomacy_board', { game_ids: [GAME] })).data;
    expect(d.games[0]!.due).toEqual([{ kind: 'card-play', commitment: 'c1', card: 'Sanctions', with: Number(BOB.feed), players: [Number(CAT.feed)], held: true }]);
  });

  it('my orders that leave it out while I hold it: missing', async () => {
    h = await liveHarness({
      feed: [game()],
      pages: SIGNED_IN,
      warapp: (req) => {
        if (req.method !== Method.GetLatestGameInfo) throw new Error(`unexpected method ${req.method}`);
        return {
          body: (w) =>
            writeLatestGameInfo(w, BOARD, [ANN.inGame, BOB.inGame, CAT.inGame], { [ANN.inGame]: [SAN] }, undefined, undefined, undefined, {
              player: ANN.inGame,
              orders: [{ kind: 'deploy', territory: 159, armies: 5 }],
            }),
        };
      },
    });
    await seed();
    const d = payload<{ data: Board }>(await h!.call('warapp_diplomacy_board', { game_ids: [GAME] })).data;
    expect(d.games[0]!.orders?.checks).toEqual([{ item: 'c1', verdict: 'missing' }]);
  });
});

describe("warapp_send_chat: a pact exception for some partners only (its `parties`)", () => {
  const pact = async () => {
    const ids = [ANN, BOB, CAT].map((p) => Number(p.feed));
    const p = { ...newAgreement('p1', ids[1]!, 'agreed', 1, { scope: 'all', noticeTurns: 1 }), parties: ids };
    expect(await writeLedger(h!.dataDir, { ...emptyLedger(GAME, ids[0]!), pacts: [p] })).toBe(true);
  };

  it('sent privately to Bob alone: recorded on the exception and the commitment with parties [Bob]', async () => {
    await start();
    await pact();
    await confirmed([{ kind: 'exception', agreement: 'p1', territories: [161], turns: TURN, parties: ['Bob'] }]);
    const l = await ledger();
    expect(l?.pacts?.[0]?.exceptions).toEqual([expect.objectContaining({ id: 'e1', territories: [161], parties: [Number(BOB.feed)] })]);
    expect(l?.commitments).toEqual([
      { id: 'c1', sentTurn: TURN, kind: 'exception', agreement: 'p1', with: Number(BOB.feed), exception: 'e1', parties: [Number(BOB.feed)] },
    ]);
  });

  it('refused before any send when a named partner would not read it, or the name is no partner', async () => {
    const s = await start();
    await pact();
    expect(textOf(await send([{ kind: 'exception', agreement: 'p1', territories: [161], turns: TURN, parties: ['Cat'] }]))).toMatch(
      new RegExp(`player ${CAT.feed}, a party to the truce, would never read it`),
    );
    expect(textOf(await send([{ kind: 'exception', agreement: 'p1', territories: [161], turns: TURN, parties: ['Ann'] }]))).toMatch(/is you/);
    expect(s.sent).toEqual([]);
  });
});
