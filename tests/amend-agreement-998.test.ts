// #998 item 2: warapp_record_agreement `amend` changes a live truce's terms from this turn on, keeping the old terms as
// a dated amendment that warapp_get_relations shows. Synthetic game; every id is made up.
import { afterEach, describe, expect, it } from 'vitest';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const BOB = '7176543229';

function game(numberOfTurns: string) {
  const f = lobbyFixture();
  const named = [
    { id: '3312345644', name: 'Ann' },
    { id: BOB, name: 'Bob' },
    { id: '5523456788', name: 'Cat' },
  ];
  const players = (f.players as Array<Record<string, string>>).map((p, i) => ({ ...p, ...named[i] }));
  return { ...f, state: 'Playing', numberOfTurns, players };
}
const record = (args: Record<string, unknown>) => h!.call('warapp_record_agreement', { game_id: GAME, player: 'Ann', ...args });

describe('warapp_record_agreement amend (#998)', () => {
  it('amends an agreed truce from this turn on and keeps the old terms dated', async () => {
    h = await liveHarness({ feed: [game('4')] });
    payload(await record({ with: 'Bob', status: 'agreed', notice_turns: 1 }));
    // Terms on an agreed truce without amend: refused, pointing to amend.
    expect(textOf(await record({ agreement_id: 'a1', border_cap: 5 }))).toMatch(/amend: true/);
    expect(textOf(await record({ agreement_id: 'a1', amend: true }))).toMatch(/needs the new terms/);
    expect(textOf(await record({ agreement_id: 'a1', amend_note: 'x', border_cap: 5 }))).toMatch(/only with `amend: true`/);
    expect(textOf(await record({ agreement_id: 'a1', amend: true, status: 'ended', border_cap: 5 }))).toMatch(/takes no `status`/);
    expect(textOf(await record({ agreement_id: 'a1', amend: true, against: 'Cat' }))).toMatch(/not who it is about/);
    const done = payload<{ agreement: { terms: Record<string, unknown>; status: string; amendments: unknown[] } }>(
      await record({ agreement_id: 'a1', amend: true, territories: [159], border_cap: 5, amend_note: 'Bob agreed' }),
    );
    expect(done.agreement.status).toBe('agreed');
    expect(done.agreement.terms).toMatchObject({ scope: { territories: [expect.objectContaining({ id: 159 })] }, borderCap: 5, noticeTurns: 1 });
    expect(done.agreement.amendments).toEqual([
      { fromTurn: 5, previous: { scope: 'all', noticeTurns: 1 }, note: `Player ${Number(BOB)} agreed` },
    ]);
    const rel = payload<{ agreements: Array<{ amendments?: unknown[] }> }>(await h.call('warapp_get_relations', { game_id: GAME, player: 'Ann' }));
    expect(rel.agreements[0]!.amendments).toHaveLength(1);
    expect(textOf(await record({ agreement_id: 'a1', amend: true, territories: [159], border_cap: 5 }))).toMatch(/already has/);
  });

  it('refuses a proposal and an ended truce', async () => {
    h = await liveHarness({ feed: [game('4')] });
    payload(await record({ with: 'Bob', status: 'proposed-by-me' }));
    expect(textOf(await record({ agreement_id: 'a1', amend: true, border_cap: 3 }))).toMatch(/only an agreed truce or one in notice/);
    payload(await record({ agreement_id: 'a1', status: 'ended' }));
    expect(textOf(await record({ agreement_id: 'a1', amend: true, border_cap: 3 }))).toMatch(/ended/);
  });
});
