// #680: warapp_record_agreement's `parties` (n-way truces with me, and pacts between other players recorded as
// `reported`) and warapp_get_relations listing every agreement with `includesMe`. Synthetic game, made-up ids.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ME = '3312345644';
const P2 = '7176543229';
const P3 = '5523456788';
const P4 = '1003';
const P5 = '1004';

function game(numberOfTurns: string, patch: Record<number, Record<string, string>> = {}) {
  const f = lobbyFixture();
  const ids = [ME, P2, P3];
  const players = (f.players as Array<Record<string, string>>).map((p, i) => ({ ...p, ...(ids[i] ? { id: ids[i] } : {}), ...patch[i] }));
  return { ...f, state: 'Playing', numberOfTurns, players };
}

const record = (args: Record<string, unknown>) => h!.call('warapp_record_agreement', { game_id: GAME, player: Number(ME), ...args });
const ledgerFile = () => JSON.parse(readFileSync(join(h!.dataDir, 'relations', `${GAME}-${ME}.json`), 'utf8')) as Record<string, unknown>;

interface Recorded {
  recorded: string;
  agreement: {
    id: string;
    parties?: { id: number }[];
    source?: string;
    includesMe?: boolean;
    status: string;
    state: string;
    notices?: { player: { id: number }; turn: number }[];
    leaving?: { player: { id: number }; endsTurn: number }[];
  };
  playerRecord: string;
}

describe('warapp_record_agreement: parties (#680)', () => {
  it('records an n-way truce with me as one pact, keeps the player record per partner, and refuses a second truce with a party', async () => {
    h = await liveHarness({ feed: [game('2')] });
    const made = payload<Recorded>(await record({ parties: [Number(ME), Number(P2), Number(P3)], status: 'agreed' }));
    expect(made).toMatchObject({
      recorded: 'created',
      agreement: { id: 'p1', parties: [{ id: Number(P2) }, { id: Number(P3) }, { id: Number(ME) }].sort((a, b) => a.id - b.id), source: 'ledger', includesMe: true, status: 'agreed', state: 'active' },
      playerRecord: 'updated',
    });
    const file = ledgerFile();
    expect(file.agreements).toEqual([]);
    expect(file.pacts).toEqual([expect.objectContaining({ id: 'p1', parties: [Number(ME), Number(P2), Number(P3)].sort((a, b) => a - b), source: 'ledger' })]);
    // The cross-game record: one entry per partner, as two truces recorded apart would make.
    const players = JSON.parse(readFileSync(join(h.dataDir, 'relations', 'players.json'), 'utf8')) as { players: Record<string, { tallies: { made: number } }> };
    expect(Object.values(players.players).map((p) => p.tallies.made)).toEqual([1, 1]);
    expect(textOf(await record({ with: Number(P2), status: 'agreed' }))).toMatch(/Pact p1 already binds you and player 7176543229/);
    expect(textOf(await record({ parties: [Number(ME), Number(P2), Number(P4)], status: 'agreed' }))).toMatch(/Pact p1 already binds you and player 7176543229/);
  });

  it("records each party's notice apart: it leaves once its notice runs, the rest go on", async () => {
    h = await liveHarness({ feed: [game('2')] });
    await record({ parties: [Number(ME), Number(P2), Number(P3)], status: 'agreed' });
    expect(textOf(await record({ agreement_id: 'p1', status: 'notice-by-them' }))).toMatch(/needs `notice_by`/);
    const notice = payload<Recorded>(await record({ agreement_id: 'p1', status: 'notice-by-them', notice_by: Number(P2), rest: 'continue' }));
    expect(notice.agreement).toMatchObject({ status: 'agreed', state: 'active', notices: [{ player: { id: Number(P2) }, turn: 3, rest: 'continue' }], leaving: [{ player: { id: Number(P2) }, endsTurn: 4 }] });
    expect(textOf(await record({ agreement_id: 'p1', status: 'notice-by-them', notice_by: Number(P2), rest: 'continue' }))).toMatch(/already gave notice/);
    expect(textOf(await record({ agreement_id: 'p1', status: 'notice-by-them', notice_by: Number(P4), rest: 'continue' }))).toMatch(/not a party still bound/);
    // Withdrawn: back to no notice.
    const back = payload<Recorded>(await record({ agreement_id: 'p1', status: 'agreed', notice_by: Number(P2) }));
    expect(back.agreement.notices).toBeUndefined();
    const mine = payload<Recorded>(await record({ agreement_id: 'p1', status: 'notice-by-me', rest: 'continue' }));
    expect(mine.agreement.notices).toEqual([{ player: expect.objectContaining({ id: Number(ME) }), turn: 3, rest: 'continue' }]);
    const pact = (ledgerFile().pacts as { history: unknown[] }[])[0]!;
    expect(pact.history).toEqual([
      { turn: 3, status: 'agreed' },
      { turn: 3, status: 'notice-by-them', by: Number(P2) },
      { turn: 3, status: 'agreed', by: Number(P2) },
      { turn: 3, status: 'notice-by-me', by: Number(ME) },
    ]);
  });

  it('records a pact between other players only as agreed (reported), with no terms of mine, and no player record', async () => {
    h = await liveHarness({ feed: [game('2')] });
    expect(textOf(await record({ parties: [Number(P2), Number(P3)], status: 'proposed-by-them' }))).toMatch(/recorded only as agreed \(reported\)/);
    expect(textOf(await record({ parties: [Number(P2), Number(P3)], status: 'agreed', territories: [159] }))).toMatch(/covers everything between them/);
    const made = payload<Recorded>(await record({ parties: [Number(P2), Number(P3)], status: 'agreed' }));
    expect(made).toMatchObject({ agreement: { id: 'p1', source: 'reported', includesMe: false, state: 'active' }, playerRecord: 'not-mine' });
    expect(textOf(await record({ parties: [Number(P3), Number(P2)], status: 'agreed' }))).toMatch(/Pact p1 between these players is still agreed/);
    expect(textOf(await record({ agreement_id: 'p1', status: 'notice-by-me' }))).toMatch(/does not include you/);
    expect(textOf(await record({ agreement_id: 'p1', status: 'broken-by-me' }))).toMatch(/can only be recorded as ended/);
    expect(payload<Recorded>(await record({ agreement_id: 'p1', status: 'ended' })).agreement).toMatchObject({ status: 'ended', state: 'over' });
  });

  it('refusals: me twice, `with` beside `parties`, a party out or an AI, my teammate, `notice_by` on a two-party truce', async () => {
    h = await liveHarness({ feed: [game('2', { 3: { state: 'Eliminated' }, 4: { isAI: 'True' } })] });
    expect(textOf(await record({ parties: [Number(ME), Number(ME), Number(P2)], status: 'agreed' }))).toMatch(/You are named twice/);
    expect(textOf(await record({ with: Number(P2), parties: [Number(ME), Number(P2), Number(P3)], status: 'agreed' }))).toMatch(/Give `with` or `parties`, not both/);
    expect(textOf(await record({ parties: [Number(ME), Number(P2), Number(P4)], status: 'agreed' }))).toMatch(/No truce with player 1003: .*no longer playing/);
    expect(textOf(await record({ parties: [Number(P2), Number(P5)], status: 'agreed' }))).toMatch(/Player 1004 is an AI/);
    // You and one other: an ordinary two-party truce, exactly as `with` records it.
    expect(payload<Recorded>(await record({ parties: [Number(ME), Number(P2)], status: 'agreed' })).agreement).toMatchObject({ id: 'a1' });
    expect(ledgerFile().pacts).toBeUndefined();
    expect(textOf(await record({ agreement_id: 'a1', status: 'notice-by-them', notice_by: Number(P2) }))).toMatch(/`notice_by` applies only to a pact/);
  });

  it('refuses my teammate in an n-way truce, and two teammates as a pact between others', async () => {
    h = await liveHarness({ feed: [game('2', { 0: { team: '1' }, 1: { team: '1' }, 2: { team: '2' }, 3: { team: '2' }, 4: { team: '3' } })] });
    expect(textOf(await record({ parties: [Number(ME), Number(P2), Number(P5)], status: 'agreed' }))).toMatch(/your teammate/);
    expect(textOf(await record({ parties: [Number(P3), Number(P4)], status: 'agreed' }))).toMatch(/are teammates/);
  });
});

interface Relations {
  agreements: Array<{ id: string; includesMe: boolean; source: string; partners?: { player: { id: number }; state: string }[] }>;
  pactsBetweenOthers?: Array<{ parties: { id: number }[]; source: string; includesMe: false; agreement?: string }>;
}

describe('warapp_get_relations: every agreement, with includesMe (#680)', () => {
  it('lists two-party truces, pacts I am in (watched per partner) and pacts between others', async () => {
    h = await liveHarness({ feed: [game('2')] });
    await record({ with: Number(P4), status: 'agreed' });
    await record({ parties: [Number(ME), Number(P2), Number(P3)], status: 'agreed' });
    await record({ parties: [Number(P4), Number(P5)], status: 'agreed' });
    const p = payload<Relations>(await h.call('warapp_get_relations', { game_id: GAME, player: Number(ME) }));
    expect(p.agreements.map((a) => [a.id, a.includesMe, a.source])).toEqual([
      ['a1', true, 'ledger'],
      ['p1', true, 'ledger'],
      ['p2', false, 'reported'],
    ]);
    expect(p.agreements[1]!.partners!.map((x) => [x.player.id, x.state])).toEqual(
      [Number(P2), Number(P3)].sort((a, b) => a - b).map((id) => [id, 'active']),
    );
    expect(p.pactsBetweenOthers).toEqual([{ parties: [expect.objectContaining({ id: Number(P4) }), expect.objectContaining({ id: Number(P5) })], source: 'reported', includesMe: false, agreement: 'p2' }]);
  });
});

describe('warapp_record_agreement: what becomes of the rest of an n-way truce (`rest`)', () => {
  it('refuses a notice on a pact of three or more without `rest`, before writing, asking the owner', async () => {
    h = await liveHarness({ feed: [game('2')] });
    await record({ parties: [Number(ME), Number(P2), Number(P3)], status: 'agreed' });
    const them = textOf(await record({ agreement_id: 'p1', status: 'notice-by-them', notice_by: Number(P2) }));
    expect(them).toMatch(/needs `rest`/);
    expect(them).toMatch(/nothing was recorded/);
    expect(textOf(await record({ agreement_id: 'p1', status: 'notice-by-me' }))).toMatch(/needs `rest`/);
    expect((ledgerFile().pacts as { notices?: unknown }[])[0]!.notices).toBeUndefined();
  });

  it('records `rest` on the notice: end puts the whole pact in notice, continue lets the rest go on', async () => {
    h = await liveHarness({ feed: [game('2')] });
    await record({ parties: [Number(ME), Number(P2), Number(P3)], status: 'agreed' });
    const ended = payload<Recorded>(await record({ agreement_id: 'p1', status: 'notice-by-them', notice_by: Number(P2), rest: 'end' }));
    expect(ended.agreement).toMatchObject({ status: 'agreed', state: 'notice', endsTurn: 4, notices: [{ player: { id: Number(P2) }, turn: 3, rest: 'end' }] });
    expect((ledgerFile().pacts as { notices: unknown[] }[])[0]!.notices).toEqual([{ player: Number(P2), turn: 3, rest: 'end' }]);
    const rel = payload<{ agreements: Array<{ id: string; notices?: unknown[] }> }>(await h.call('warapp_get_relations', { game_id: GAME, player: Number(ME) }));
    expect(rel.agreements.find((a) => a.id === 'p1')!.notices).toEqual([{ player: expect.objectContaining({ id: Number(P2) }), turn: 3, rest: 'end' }]);
    await record({ agreement_id: 'p1', status: 'agreed', notice_by: Number(P2) });
    const going = payload<Recorded>(await record({ agreement_id: 'p1', status: 'notice-by-me', rest: 'continue' }));
    expect(going.agreement).toMatchObject({ state: 'active', notices: [{ player: { id: Number(ME) }, turn: 3, rest: 'continue' }] });
  });

  it('asks the same of a pact between other players; a two-party truce or pact needs no `rest` and takes none', async () => {
    h = await liveHarness({ feed: [game('2')] });
    await record({ parties: [Number(P2), Number(P3), Number(P4)], status: 'agreed' });
    expect(textOf(await record({ agreement_id: 'p1', status: 'notice-by-them', notice_by: Number(P4) }))).toMatch(/needs `rest`/);
    expect(payload<Recorded>(await record({ agreement_id: 'p1', status: 'notice-by-them', notice_by: Number(P4), rest: 'continue' })).agreement).toMatchObject({ state: 'active' });
    await record({ parties: [Number(P2), Number(P5)], status: 'agreed' });
    expect(payload<Recorded>(await record({ agreement_id: 'p2', status: 'notice-by-them', notice_by: Number(P5) })).agreement).toMatchObject({ state: 'notice' });
    await record({ with: Number(P5), status: 'agreed' });
    expect(textOf(await record({ agreement_id: 'a1', status: 'notice-by-them', rest: 'end' }))).toMatch(/`rest` applies only to a notice on a pact/);
    expect(textOf(await record({ agreement_id: 'p1', status: 'ended', rest: 'end' }))).toMatch(/`rest` applies only to a notice on a pact/);
  });
});

describe('#998: a pact break the partner approved after the fact', () => {
  it('a pact of mine goes back to agreed, the history naming me, with the exception for the partner hit', async () => {
    h = await liveHarness({ feed: [game('4')] });
    await record({ parties: [Number(ME), Number(P2), Number(P3)], status: 'agreed' });
    await record({ agreement_id: 'p1', status: 'broken-by-me' });
    const back = payload<Recorded & { agreement: { reversals?: unknown[] } }>(
      await record({ agreement_id: 'p1', approved_after: true, exceptions: [{ territories: [158], turns: 5, parties: [Number(P2)] }] }),
    );
    expect(back.agreement).toMatchObject({ status: 'agreed', state: 'active' });
    expect(back.agreement.reversals).toEqual([{ turn: 5, breakTurn: 5, restored: 'agreed' }]);
    const p1 = (ledgerFile().pacts as Array<{ history: unknown[] }>)[0]!;
    expect(p1.history.at(-1)).toEqual({ turn: 5, status: 'agreed', by: Number(ME) });
  });
});
