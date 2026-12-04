// Fewer tool calls per played turn (owner-approved efficiency plan, PR B): warapp_submit_turn's `game_note` (saved only
// once the orders are sent) and warapp_plan_turn's `committed` (from the reads it already makes). Synthetic fixtures only.
import { Method } from '../src/protocol/methods.js';
import { MAX_GAME_NOTE_CHARS, readGameNote } from '../src/game-note-store.js';
import { afterEach, describe, expect, it } from 'vitest';
import { payload, textOf, type Harness } from './helpers.js';
import { ANN, GAME, GOOD, harness as start, tmp, type Phase1 } from './turn-calls-fixture.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

/** The fixture's harness, kept as `h` for the cleanup above. */
async function harness(opts: Parameters<typeof start>[0] = {}) {
  const s = await start(opts);
  h = s.h;
  return s;
}

describe('warapp_submit_turn game_note', () => {
  it('previews the note, saves nothing on the preview, and saves it once the orders are sent', async () => {
    const dir = tmp();
    const s = await harness({ dataDir: dir });
    const args = { game_id: GAME, orders: GOOD, game_note: 'Hold the east; Bob next.' };
    const preview = payload<Phase1>(await h!.call('warapp_submit_turn', args));
    expect(preview.preview.gameNote).toEqual({ text: 'Hold the east; Bob next.', saved: 'once the orders are sent' });
    expect(await readGameNote(dir, GAME, Number(ANN.feed))).toBeUndefined();
    const p = payload<Record<string, unknown>>(await h!.call('warapp_submit_turn', { ...args, confirmToken: preview.confirmToken }));
    expect(s.sent).toHaveLength(1);
    expect(p).toMatchObject({ status: 'committed', gameNote: { status: 'written' } });
    expect(await readGameNote(dir, GAME, Number(ANN.feed))).toMatchObject({ text: 'Hold the east; Bob next.', turn: 3 });
  });

  it('saves nothing when war.app refuses the orders or does not answer', async () => {
    for (const send of ['refuse', 'timeout'] as const) {
      const dir = tmp();
      await harness({ dataDir: dir, send });
      const args = { game_id: GAME, orders: GOOD, game_note: 'Hold the east.' };
      const preview = payload<Phase1>(await h!.call('warapp_submit_turn', args));
      const r = await h!.call('warapp_submit_turn', { ...args, confirmToken: preview.confirmToken });
      if (send === 'timeout') expect(payload<Record<string, unknown>>(r)).toMatchObject({ outcome: 'unknown', gameNote: { status: 'not-saved' } });
      else expect(r.isError).toBe(true);
      expect(await readGameNote(dir, GAME, Number(ANN.feed)), send).toBeUndefined();
      await h!.harness.close();
      h = undefined;
    }
  });

  it('refuses a note over the cap before anything is previewed or sent', async () => {
    const s = await harness();
    const r = await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD, game_note: 'x'.repeat(MAX_GAME_NOTE_CHARS + 1) });
    expect(r.isError).toBe(true);
    expect(textOf(r)).not.toMatch(/confirmToken/);
    expect(s.sent).toEqual([]);
  });
});

describe('warapp_plan_turn committed', () => {
  const plan = (args: Record<string, unknown> = {}) => h!.call('warapp_plan_turn', { structured: false, game_id: GAME, ...args });

  it('says nothing is committed in every view, from the reads it already makes', async () => {
    await harness();
    for (const args of [{}, { view: 'full' }, { structured: true }]) {
      const before = h!.exchanges.length;
      const p = payload<Record<string, unknown>>(await plan(args));
      expect(p.committed, JSON.stringify(args)).toEqual({ committed: false });
      // One board read per plan, as before: the field adds no request.
      expect(h!.exchanges.slice(before).filter((e) => e.request.method === Method.GetLatestGameInfo)).toHaveLength(1);
    }
  });

  it('counts my committed orders from the board read', async () => {
    await harness({
      committed: true,
      myOrders: [
        { kind: 'deploy', territory: 159, armies: 5 },
        { kind: 'move', from: 159, to: 158, armies: 8 },
      ],
    });
    for (const args of [{}, { structured: true }]) {
      expect(payload<Record<string, unknown>>(await plan(args)).committed, JSON.stringify(args)).toEqual({ committed: true, orderCount: 2 });
    }
  });
});

