// warapp_record_agreement's `commitments` + `sent_turn`: a card-play or exception promise already sent in chat
// (before warapp_send_chat could record one) is recorded without sending anything — checked by the same code as
// warapp_send_chat's, recorded as mine with `backfilled: true`, and shown so by warapp_get_relations and the
// diplomacy board. Synthetic ids, names and cards only; nothing reaches war.app.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { readLedger } from '../src/relations-store.js';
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

function game() {
  const f = lobbyFixture();
  const named = [
    { id: ANN.feed, name: 'Ann' },
    { id: BOB.feed, name: 'Bob' },
    { id: CAT.feed, name: 'Cat' },
  ];
  const players = (f.players as Array<Record<string, string>>).map((p, i) => ({ ...p, ...named[i] })).slice(0, 3);
  return { ...f, state: 'Playing', numberOfTurns: String(TURN - 1), players };
}

const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
  { id: 135, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];

/** A war.app that answers reads only, and lists every method asked. */
async function start(hand: SyntheticCard[] = []) {
  const methods: number[] = [];
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    methods.push(req.method);
    if (req.method === Method.GetLatestGameInfo)
      return { body: (w) => writeLatestGameInfo(w, BOARD, [ANN.inGame, BOB.inGame, CAT.inGame], { [ANN.inGame]: hand }) };
    throw new Error(`unexpected method ${req.method}`);
  };
  h = await liveHarness({ feed: [game()], pages: SIGNED_IN, warapp });
  return methods;
}

const record = (args: Record<string, unknown>) => h!.call('warapp_record_agreement', { game_id: GAME, player: 'Ann', ...args });
const ledger = async () => readLedger(h!.dataDir, GAME, Number(ANN.feed));
/** Only reads went out: the board, and the game list the team check asks (this fake answers no other). */
const READS: number[] = [Method.GetLatestGameInfo, Method.GetMyGames];
const onlyReads = (methods: number[]) => {
  expect(methods.filter((m) => !READS.includes(m))).toEqual([]);
  expect(methods).not.toContain(Method.SendChat);
};

describe('warapp_record_agreement: an already-sent card promise', () => {
  it('the description says nothing is sent and the audience check does not apply', async () => {
    h = await liveHarness();
    const tool = (await h.harness.client.listTools()).tools.find((t) => t.name === 'warapp_record_agreement')!;
    expect(tool.description).toMatch(/`commitments`/);
    expect(tool.description).toMatch(/sent_turn/);
    expect(tool.description).toMatch(/reads the message.*does not apply|does not apply.*reads the message/);
    expect(JSON.stringify(tool.inputSchema)).toMatch(/card-play/);
  });

  it('recorded as mine with its sent turn and backfilled, shown so by warapp_get_relations and the board; nothing sent', async () => {
    const methods = await start([SAN]);
    const p = payload<{ recorded: string; commitments: { backfilled: boolean; sentTurn: number; recorded: Array<{ id: string; kind: string }> } }>(
      await record({ commitments: [{ kind: 'card-play', card: 'Sanctions', player: 'Bob', players: ['Cat'], due: { by_turn: TURN + 1 } }], sent_turn: 2 }),
    );
    expect(p.recorded).toBe('commitments');
    expect(p.commitments).toMatchObject({ backfilled: true, sentTurn: 2, recorded: [{ index: 0, kind: 'card-play', id: 'c1' }] });
    expect((await ledger())?.commitments).toEqual([
      {
        id: 'c1',
        sentTurn: 2,
        kind: 'card-play',
        card: 'Sanctions',
        with: Number(BOB.feed),
        players: [Number(CAT.feed)],
        due: { byTurn: TURN + 1 },
        backfilled: true,
      },
    ]);
    const rel = payload<{ cardPromises: unknown[] }>(await h!.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(rel.cardPromises).toEqual([expect.objectContaining({ id: 'c1', sentTurn: 2, status: 'pending', backfilled: true })]);
    const board = payload<{ data: { games: Array<{ due: unknown[] }> } }>(await h!.call('warapp_diplomacy_board', { game_ids: [GAME] })).data;
    expect(board.games[0]!.due).toEqual([expect.objectContaining({ kind: 'card-play', commitment: 'c1', backfilled: true })]);
    onlyReads(methods);
  });

  it('refused with the same refusals as warapp_send_chat (Sanctions on me, a by_turn past); nothing recorded', async () => {
    const methods = await start();
    const onMe = await record({ commitments: [{ kind: 'card-play', card: 'Sanctions', players: ['Ann'], due: 'when-complete' }], sent_turn: 2 });
    expect(onMe.isError).toBe(true);
    expect(textOf(onMe)).toMatch(/Sanctions/);
    expect(textOf(onMe)).toMatch(/[Nn]othing was recorded/);
    expect((await record({ commitments: [{ kind: 'card-play', card: 'Sanctions', players: ['Cat'], due: { by_turn: TURN - 1 } }], sent_turn: 1 })).isError).toBe(true);
    expect(await ledger()).toBeUndefined();
    onlyReads(methods);
  });

  it('refused for a sent_turn after this turn, without sent_turn, and beside an agreement change', async () => {
    const methods = await start();
    const promise = { kind: 'card-play', card: 'Sanctions', players: ['Cat'], due: 'when-complete' };
    const future = await record({ commitments: [promise], sent_turn: TURN + 1 });
    expect(future.isError).toBe(true);
    expect(textOf(future)).toMatch(new RegExp(`sent_turn ${TURN + 1} is after this turn \\(${TURN}\\)`));
    expect((await record({ commitments: [promise] })).isError).toBe(true);
    expect((await record({ sent_turn: 2 })).isError).toBe(true);
    expect((await record({ commitments: [promise], sent_turn: 2, with: 'Bob', status: 'agreed' })).isError).toBe(true);
    expect(await ledger()).toBeUndefined();
    onlyReads(methods);
  });

  it('takes only card-play and exception promises', async () => {
    await start();
    expect((await record({ commitments: [{ kind: 'will-attack', player: 'Cat' }], sent_turn: 2 })).isError).toBe(true);
    expect(await ledger()).toBeUndefined();
  });
});

describe('warapp_record_agreement: an already-sent territory exception', () => {
  it('a theirs exception with its leave, linked from a backfilled commitment, shown by warapp_get_relations and the board', async () => {
    const methods = await start();
    await record({ with: 'Bob', status: 'agreed', notice_turns: 1 });
    const p = payload<{ commitments: { recorded: Array<{ id: string; kind: string; agreement?: { id: string } }> } }>(
      await record({ commitments: [{ kind: 'exception', agreement: 'a1', territories: [161], turns: [TURN, TURN + 1], leave: 1 }], sent_turn: 2 }),
    );
    expect(p.commitments.recorded[0]).toMatchObject({ kind: 'exception', id: 'c1', agreement: { id: 'a1' } });
    const l = await ledger();
    expect(l?.agreements[0]?.exceptions).toEqual([
      expect.objectContaining({ id: 'e1', direction: 'theirs', territories: [161], fromTurn: TURN, toTurn: TURN + 1, recordedTurn: TURN, leave: 1 }),
    ]);
    expect(l?.commitments).toEqual([{ id: 'c1', sentTurn: 2, kind: 'exception', agreement: 'a1', with: Number(BOB.feed), exception: 'e1', backfilled: true }]);
    const rel = payload<{ agreements: Array<{ exceptions?: unknown[] }> }>(await h!.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(rel.agreements[0]!.exceptions).toEqual([expect.objectContaining({ id: 'e1', leave: 1, commitment: 'c1', backfilled: true })]);
    const board = payload<{ data: { games: Array<{ due: unknown[] }> } }>(await h!.call('warapp_diplomacy_board', { game_ids: [GAME] })).data;
    expect(board.games[0]!.due).toContainEqual(expect.objectContaining({ kind: 'exception', id: 'e1', leave: 1, commitment: 'c1', backfilled: true }));
    onlyReads(methods);
  });

  it('refused on a territory not mine, as warapp_send_chat refuses it', async () => {
    await start();
    await record({ with: 'Bob', status: 'agreed', notice_turns: 1 });
    const r = await record({ commitments: [{ kind: 'exception', agreement: 'a1', territories: [158], turns: TURN }], sent_turn: 2 });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/territory 158 is not yours/);
    expect((await ledger())?.agreements[0]?.exceptions).toBeUndefined();
    expect((await ledger())?.commitments).toBeUndefined();
  });
});

describe('warapp_record_agreement: a backfilled promise is dated from the turn it was sent', () => {
  const agreed = () => record({ with: 'Bob', status: 'agreed', notice_turns: 1 });

  it('an exception sent two turns ago, started then and still running: accepted', async () => {
    await start();
    await agreed();
    const r = await record({ commitments: [{ kind: 'exception', agreement: 'a1', territories: [161], turns: [TURN - 2, TURN + 1] }], sent_turn: TURN - 2 });
    expect(r.isError).toBeFalsy();
    const l = await ledger();
    expect(l?.agreements[0]?.exceptions).toEqual([expect.objectContaining({ id: 'e1', direction: 'theirs', fromTurn: TURN - 2, toTurn: TURN + 1 })]);
    expect(l?.commitments).toEqual([expect.objectContaining({ id: 'c1', sentTurn: TURN - 2, kind: 'exception', exception: 'e1', backfilled: true })]);
  });

  it('an exception wholly over by this turn: refused, saying so', async () => {
    await start();
    await agreed();
    const r = await record({ commitments: [{ kind: 'exception', agreement: 'a1', territories: [161], turns: [TURN - 2, TURN - 1] }], sent_turn: TURN - 2 });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(new RegExp(`ended on turn ${TURN - 1}, before this turn \\(${TURN}\\): there is nothing left to track`));
    expect((await ledger())?.commitments).toBeUndefined();
  });

  it('an exception starting before the turn it was sent: refused', async () => {
    await start();
    await agreed();
    const r = await record({ commitments: [{ kind: 'exception', agreement: 'a1', territories: [161], turns: [TURN - 2, TURN] }], sent_turn: TURN - 1 });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(new RegExp(`start on turn ${TURN - 2}, before the turn it was sent \\(${TURN - 1}\\)`));
    expect((await ledger())?.commitments).toBeUndefined();
  });

  it('a card promise sent earlier with its by_turn still ahead: accepted', async () => {
    await start();
    const r = await record({ commitments: [{ kind: 'card-play', card: 'Sanctions', players: ['Cat'], due: { by_turn: TURN + 1 } }], sent_turn: TURN - 2 });
    expect(r.isError).toBeFalsy();
    expect((await ledger())?.commitments).toEqual([
      expect.objectContaining({ id: 'c1', sentTurn: TURN - 2, kind: 'card-play', due: { byTurn: TURN + 1 }, backfilled: true }),
    ]);
  });
});
