// The owner-approves flag per game (gameplay review of #886): kept with the game note, shown wherever the note is, and
// warapp_check_plan's prepare_submit refused where it is set (the owner sees submit_turn's own preview). submit_turn
// itself, and warapp_confirm replaying a submit_turn token, are never blocked by it. Synthetic fixtures only.
import { afterEach, describe, expect, it } from 'vitest';
import { readGameNote, writeGameNote } from '../src/game-note-store.js';
import { payload, type Harness } from './helpers.js';
import { ANN, GAME, GOOD, harness as start, tmp, type Phase1 } from './turn-calls-fixture.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

async function harness(opts: Parameters<typeof start>[0] = {}) {
  const s = await start(opts);
  h = s.h;
  return s;
}

const ME = Number(ANN.feed);

describe('the owner-approves flag in the note store', () => {
  it('round-trips, and setting the text alone keeps it', async () => {
    const dir = tmp();
    expect(await writeGameNote(dir, GAME, ME, { ownerApproves: true, turn: 3 })).toBe('written');
    expect(await readGameNote(dir, GAME, ME)).toMatchObject({ text: '', ownerApproves: true });
    await writeGameNote(dir, GAME, ME, { text: 'expand east', turn: 4 });
    expect(await readGameNote(dir, GAME, ME)).toMatchObject({ text: 'expand east', turn: 4, ownerApproves: true });
    // An empty text clears the text, never the flag.
    expect(await writeGameNote(dir, GAME, ME, { text: '', turn: 5 })).toBe('written');
    expect(await readGameNote(dir, GAME, ME)).toMatchObject({ text: '', ownerApproves: true });
    // Clearing the flag with no text left clears the file.
    expect(await writeGameNote(dir, GAME, ME, { ownerApproves: false, turn: 5 })).toBe('cleared');
    expect(await readGameNote(dir, GAME, ME)).toBeUndefined();
  });

  it('a note without the flag reads ownerApproves false', async () => {
    const dir = tmp();
    await writeGameNote(dir, GAME, ME, { text: 'plain', turn: 1 });
    expect(await readGameNote(dir, GAME, ME)).toMatchObject({ text: 'plain', ownerApproves: false });
  });
});

describe('warapp_set_game_note owner_approves', () => {
  it('sets the flag alone, keeps it when the text changes, and plan_turn shows it', async () => {
    const dir = tmp();
    await harness({ dataDir: dir });
    const set = payload<Record<string, unknown>>(await h!.call('warapp_set_game_note', { game_id: GAME, owner_approves: true }));
    expect(set).toMatchObject({ status: 'written', ownerApproves: true });
    await h!.call('warapp_set_game_note', { game_id: GAME, note: 'hold the east' });
    expect(await readGameNote(dir, GAME, ME)).toMatchObject({ text: 'hold the east', ownerApproves: true });
    for (const args of [{}, { structured: true }]) {
      const p = payload<Record<string, unknown>>(await h!.call('warapp_plan_turn', { game_id: GAME, ...args }));
      expect(p.ownerApproves, JSON.stringify(args)).toBe(true);
      expect(p.gameNote).toMatchObject({ text: 'hold the east' });
    }
  });

  it('refuses a call with neither a note nor the flag', async () => {
    await harness();
    const r = await h!.call('warapp_set_game_note', { game_id: GAME });
    expect(r.isError).toBe(true);
  });

  it('an unflagged game shows no ownerApproves', async () => {
    await harness();
    await h!.call('warapp_set_game_note', { game_id: GAME, note: 'hold the east' });
    expect(payload<Record<string, unknown>>(await h!.call('warapp_plan_turn', { game_id: GAME }))).not.toHaveProperty('ownerApproves');
  });
});

describe('prepare_submit on a game the owner approves', () => {
  it('is refused beside the check, before any token is minted; submit_turn and its confirm still work', async () => {
    const dir = tmp();
    await writeGameNote(dir, GAME, ME, { ownerApproves: true, turn: 3 });
    const s = await harness({ dataDir: dir });
    const p = payload<Record<string, unknown> & { submit: { refused: string } }>(
      await h!.call('warapp_check_plan', { game_id: GAME, orders: GOOD, prepare_submit: true }),
    );
    expect(p).toHaveProperty('safe');
    expect(p.submit.refused).toMatch(/approved by the owner: check without prepare_submit, then show the owner submit_turn's preview/);
    expect(JSON.stringify(p)).not.toMatch(/confirmToken/);
    // The owner's own path: submit_turn's preview, his yes, then warapp_confirm.
    const preview = payload<Phase1>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD }));
    const done = payload<Record<string, unknown>>(await h!.call('warapp_confirm', { confirmToken: preview.confirmToken, expect_tool: 'warapp_submit_turn' }));
    expect(done).toMatchObject({ status: 'committed' });
    expect(s.sent).toHaveLength(1);
  });

  it('an unflagged game still prepares the submit', async () => {
    const dir = tmp();
    await writeGameNote(dir, GAME, ME, { text: 'no flag', turn: 3 });
    await harness({ dataDir: dir });
    const p = payload<{ submit: Phase1 }>(await h!.call('warapp_check_plan', { game_id: GAME, orders: GOOD, prepare_submit: true }));
    expect(p.submit.status).toBe('confirmation-required');
  });
});
