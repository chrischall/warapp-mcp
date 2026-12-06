// The ledger file keeps the card-play and exception commitments, an exception's `leave`, and — forward-compatible —
// commitments of a kind this build does not know and exception fields it does not know, so an older or newer build
// rewriting the file never drops them.
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pairwiseView } from '../src/analysis/pacts.js';
import { exceptedOn, newAgreement } from '../src/analysis/relations.js';
import { commitmentOf, nextCommitmentId, readLedger, readLedgerForWrite, recordCardPlaysFulfilled, relationsPath, writeLedger } from '../src/relations-store.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'warapp-relations-new-'));
const GAME = 4243;
const ME = 1111;
const P = 2222;

describe('card-play and exception commitments', () => {
  it('read back as written, with fulfilledTurn and parties', () => {
    expect(commitmentOf({ id: 'c1', sentTurn: 3, kind: 'card-play', card: 'Sanctions', with: P, players: [3333], due: 'when-complete' })).toEqual({
      id: 'c1', sentTurn: 3, kind: 'card-play', card: 'Sanctions', with: P, players: [3333], due: 'when-complete',
    });
    expect(commitmentOf({ id: 'c2', sentTurn: 3, kind: 'card-play', card: 'Diplomacy', players: [ME], among: [P, 3333], due: { byTurn: 6 }, fulfilledTurn: 5 })).toEqual({
      id: 'c2', sentTurn: 3, kind: 'card-play', card: 'Diplomacy', players: [ME], among: [P, 3333], due: { byTurn: 6 }, fulfilledTurn: 5,
    });
    expect(commitmentOf({ id: 'c3', sentTurn: 3, kind: 'exception', agreement: 'a1', with: P, exception: 'e2' })).toEqual({
      id: 'c3', sentTurn: 3, kind: 'exception', agreement: 'a1', with: P, exception: 'e2',
    });
    expect(commitmentOf({ id: 'c4', sentTurn: 3, kind: 'exception', agreement: 'p1', with: P, exception: 'e1', parties: [P, 3333] })).toMatchObject({ parties: [P, 3333] });
  });

  it('drops an unusable one of a known kind', () => {
    expect(commitmentOf({ id: 'c1', sentTurn: 3, kind: 'card-play', card: 'Bomb', due: 'when-complete' })).toBeUndefined();
    expect(commitmentOf({ id: 'c1', sentTurn: 3, kind: 'card-play', card: 'Sanctions', due: 'soon' })).toBeUndefined();
    expect(commitmentOf({ id: 'c1', sentTurn: 3, kind: 'card-play', card: 'Sanctions', due: { byTurn: 'x' } })).toBeUndefined();
    expect(commitmentOf({ id: 'c1', sentTurn: 3, kind: 'exception', agreement: 'a1', with: P, exception: 'x1' })).toBeUndefined();
  });
});

describe('forward compatibility', () => {
  it('a commitment of an unknown kind and unknown exception fields survive a read and a rewrite', async () => {
    const dir = tmp();
    const a = { ...newAgreement('a1', P, 'agreed', 2, { scope: 'all', noticeTurns: 1 }) };
    const file = {
      gameId: GAME,
      playerId: ME,
      agreements: [
        {
          ...a,
          exceptions: [
            { id: 'e1', direction: 'theirs', territories: [4], fromTurn: 3, toTurn: 4, recordedTurn: 3, leave: 2, future: { x: 1 } },
            { id: 'e2', direction: 'theirs', territories: [5], fromTurn: 3, toTurn: 4, recordedTurn: 3, leave: -1 },
          ],
        },
      ],
      usage: {},
      commitments: [
        { id: 'c1', sentTurn: 3, kind: 'no-attack', with: P, scope: 'all', fromTurn: 3, toTurn: 4 },
        { id: 'c2', sentTurn: 3, kind: 'future-kind', with: P, whatever: [1, 2] },
        { id: 'c3', sentTurn: 4, kind: 'will-attack', with: P, turn: 4 },
        { id: 'bad', sentTurn: 4, kind: 'future-kind' },
      ],
    };
    mkdirSync(join(dir, 'relations'), { recursive: true });
    writeFileSync(relationsPath(dir, GAME, ME), JSON.stringify(file));
    const read = await readLedgerForWrite(dir, GAME, ME);
    if (read === null || read === 'unreadable') throw new Error('unread');
    expect(read.commitments?.map((c) => c.id)).toEqual(['c1', 'c3']);
    expect(read.agreements[0]!.exceptions![0]).toMatchObject({ leave: 2, future: { x: 1 } });
    // An unusable leave is dropped, the exception kept.
    expect(read.agreements[0]!.exceptions![1]).not.toHaveProperty('leave');
    expect(nextCommitmentId(read)).toBe('c4');
    expect(await writeLedger(dir, { ...read, commitments: [...(read.commitments ?? []), { id: nextCommitmentId(read), sentTurn: 5, kind: 'will-attack', with: P, turn: 5 }] })).toBe(true);
    const written = JSON.parse(readFileSync(relationsPath(dir, GAME, ME), 'utf8'));
    expect(written.commitments.map((c: { id: string }) => c.id)).toEqual(['c1', 'c2', 'c3', 'c4']);
    expect(written.commitments[1]).toEqual({ id: 'c2', sentTurn: 3, kind: 'future-kind', with: P, whatever: [1, 2] });
    expect(written.agreements[0].exceptions[0].future).toEqual({ x: 1 });
    expect((await readLedger(dir, GAME, ME))?.commitments?.map((c) => c.id)).toEqual(['c1', 'c3', 'c4']);
  });
});

describe("a pact exception's parties", () => {
  it('survive a write and a read; an older file without them still reads; unusable ones cover no partner', async () => {
    const dir = tmp();
    const pact = { ...newAgreement('p1', P, 'agreed', 2, { scope: 'all', noticeTurns: 1 }), parties: [ME, P, 3333] };
    const ex = { direction: 'theirs' as const, territories: [4], fromTurn: 3, toTurn: 4, recordedTurn: 3 };
    expect(
      await writeLedger(dir, { gameId: GAME, playerId: ME, agreements: [], pacts: [{ ...pact, exceptions: [{ id: 'e1', ...ex, parties: [P] }, { id: 'e2', ...ex }] }], usage: {} }),
    ).toBe(true);
    const read = await readLedger(dir, GAME, ME);
    expect(read?.pacts?.[0]!.exceptions).toEqual([{ id: 'e1', ...ex, parties: [P] }, { id: 'e2', ...ex }]);
    // Fail safe: unusable parties (not ids, none, not a list) cover no partner — the truce still binds — never every one.
    const file = JSON.parse(readFileSync(relationsPath(dir, GAME, ME), 'utf8'));
    file.pacts[0].exceptions = [
      { id: 'e1', ...ex, parties: ['x'] },
      { id: 'e2', ...ex, parties: [] },
      { id: 'e3', ...ex, parties: [3333, P, P] },
      { id: 'e4', ...ex, parties: 'everyone' },
      { id: 'e5', ...ex, parties: null },
      { id: 'e6', ...ex },
    ];
    writeFileSync(relationsPath(dir, GAME, ME), JSON.stringify(file));
    const again = await readLedger(dir, GAME, ME);
    const read2 = again!.pacts![0]!;
    expect(read2.exceptions!.map((e) => e.parties)).toEqual([[], [], [P, 3333], [], [], undefined]);
    // Marked as unread, so a `theirs` one is never read as a break when taken (pairwiseView, breachWatch); a marker
    // written back by an older read is no proof: only the field itself decides.
    expect(read2.exceptions!.map((e) => e.partiesUnread)).toEqual([true, true, undefined, true, true, undefined]);
    file.pacts[0].exceptions = [{ id: 'e1', ...ex, parties: [P], partiesUnread: true }];
    writeFileSync(relationsPath(dir, GAME, ME), JSON.stringify(file));
    expect((await readLedger(dir, GAME, ME))!.pacts![0]!.exceptions![0]).toEqual({ id: 'e1', ...ex, parties: [P] });
    expect(read2.exceptions![5]).not.toHaveProperty('parties');
    // In use: an unread one opens nothing for any partner, so the truce still binds them all (these are `theirs`: they
    // stay in every view, marked, only so a take there reads as open rather than a break).
    for (const p of [P, 3333]) expect([...exceptedOn(pairwiseView(read2, ME, p), 3, 'theirs')]).toEqual([4]);
    const onlyUnread = { ...read2, exceptions: read2.exceptions!.filter((e) => e.partiesUnread) };
    expect(exceptedOn(pairwiseView(onlyUnread, ME, P), 3, 'theirs').size).toBe(0);
    expect(pairwiseView({ ...onlyUnread, exceptions: onlyUnread.exceptions!.map((e) => ({ ...e, direction: 'mine' as const })) }, ME, P)).not.toHaveProperty('exceptions');
  });
});

describe('recordCardPlaysFulfilled', () => {
  it('marks the card promises a confirmed play keeps, one play each, never a lapsed one', async () => {
    const dir = tmp();
    const commitments = [
      { id: 'c1', sentTurn: 3, kind: 'card-play' as const, card: 'Sanctions' as const, players: [3333], due: 'when-complete' as const },
      { id: 'c2', sentTurn: 3, kind: 'card-play' as const, card: 'Sanctions' as const, players: [3333], due: 'when-complete' as const },
      { id: 'c3', sentTurn: 3, kind: 'card-play' as const, card: 'Diplomacy' as const, players: [ME, P], due: { byTurn: 4 } },
    ];
    expect(await recordCardPlaysFulfilled(dir, GAME, ME, 5, [{ card: 'Sanctions', players: [3333] }])).toEqual([]);
    expect(await writeLedger(dir, { gameId: GAME, playerId: ME, agreements: [], usage: {}, commitments })).toBe(true);
    expect(await recordCardPlaysFulfilled(dir, GAME, ME, 5, [])).toEqual([]);
    expect(await recordCardPlaysFulfilled(dir, GAME, ME, 5, [{ card: 'Diplomacy', players: [P, ME] }])).toEqual([]);
    expect(await recordCardPlaysFulfilled(dir, GAME, ME, 5, [{ card: 'Sanctions', players: [3333] }])).toEqual(['c1']);
    const after = await readLedger(dir, GAME, ME);
    expect(after?.commitments?.map((c) => (c.kind === 'card-play' ? c.fulfilledTurn : null))).toEqual([5, undefined, undefined]);
    writeFileSync(relationsPath(dir, GAME, ME), '{');
    expect(await recordCardPlaysFulfilled(dir, GAME, ME, 5, [{ card: 'Sanctions', players: [3333] }])).toBeNull();
  });
});
