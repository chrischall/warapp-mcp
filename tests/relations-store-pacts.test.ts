// #680: pacts on disk — n-way agreements with me and agreements between other players. Ids are made up.
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { newAgreement, type Agreement } from '../src/analysis/relations.js';
import { commitmentOf, emptyLedger, ledgerTruces, nextAgreementId, nextPactId, pactOf, readLedger, readLedgerForWrite, relationsPath, writeLedger } from '../src/relations-store.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'warapp-pacts-'));
const GAME = 4242;
const ME = 1111;
const A = 2222;
const B = 3333;
const C = 4444;

const pact = (id: string, parties: number[], over: Partial<Agreement> = {}): Agreement => ({
  ...newAgreement(id, parties.filter((p) => p !== ME)[0]!, 'agreed', 3, { scope: 'all', noticeTurns: 1 }),
  parties,
  ...over,
});

describe('pacts in the ledger (#680)', () => {
  it('reads an old file unchanged: no pacts field, a two-party agreement as before (stray pact fields ignored)', async () => {
    const dir = tmp();
    mkdirSync(join(dir, 'relations'), { recursive: true });
    const a1 = { ...newAgreement('a1', A, 'agreed', 3, { scope: 'all', noticeTurns: 1 }), parties: [ME, A, B], source: 'reported', notices: [{ player: A, turn: 4 }] };
    writeFileSync(relationsPath(dir, GAME, ME), JSON.stringify({ gameId: GAME, playerId: ME, agreements: [a1], usage: {} }));
    const read = await readLedger(dir, GAME, ME);
    expect(read).toEqual({ gameId: GAME, playerId: ME, agreements: [newAgreement('a1', A, 'agreed', 3, { scope: 'all', noticeTurns: 1 })], usage: {} });
    expect('pacts' in read!).toBe(false);
  });

  it('writes and reads pacts beside the agreements, with their source, notices and the party on a notice in the history', async () => {
    const dir = tmp();
    const p1 = pact('p1', [ME, A, B], { notices: [{ player: A, turn: 5 }], history: [{ turn: 3, status: 'agreed' }, { turn: 5, status: 'notice-by-them', by: A }] });
    const p2 = pact('p2', [B, C], { source: 'reported' });
    const ledger = { ...emptyLedger(GAME, ME), agreements: [newAgreement('a1', C, 'agreed', 2, { scope: 'all', noticeTurns: 1 })], pacts: [p2, p1] };
    expect(await writeLedger(dir, ledger)).toBe(true);
    const read = await readLedger(dir, GAME, ME);
    expect(read!.pacts).toEqual([p1, p2]);
    expect(await readLedgerForWrite(dir, GAME, ME)).toEqual(read);
    // An empty pacts list is not written.
    expect(await writeLedger(dir, { ...ledger, pacts: [] })).toBe(true);
    expect('pacts' in JSON.parse(readFileSync(relationsPath(dir, GAME, ME), 'utf8'))).toBe(false);
  });

  it('drops an unusable pact: an a-id, too few or too many parties, a party twice; a notice by a non-party', () => {
    const ok = pact('p1', [ME, A, B]);
    expect(pactOf(ok)).toEqual(ok);
    expect(pactOf({ ...ok, id: 'a1' })).toBeUndefined();
    expect(pactOf({ ...ok, parties: [A] })).toBeUndefined();
    expect(pactOf({ ...ok, parties: Array.from({ length: 11 }, (_, i) => i + 1) })).toBeUndefined();
    expect(pactOf({ ...ok, parties: [A, A, B] })).toBeUndefined();
    expect(pactOf({ ...ok, notices: [{ player: C, turn: 4 }] })!.notices).toBeUndefined();
    expect(pactOf({ ...ok, parties: [B, ME, A] })!.parties).toEqual([ME, A, B]);
  });

  it("#685: reads a pact commitment's other parties back, and drops an unusable list", () => {
    const c = { id: 'c1', sentTurn: 3, kind: 'propose', agreement: 'p1', with: A, parties: [B, A] };
    expect(commitmentOf(c)).toEqual({ ...c, parties: [A, B] });
    expect(commitmentOf({ ...c, kind: 'notice', endsTurn: 4 })).toEqual({ ...c, kind: 'notice', endsTurn: 4, parties: [A, B] });
    expect(commitmentOf({ ...c, parties: [A] })).toEqual({ id: 'c1', sentTurn: 3, kind: 'propose', agreement: 'p1', with: A });
    expect(commitmentOf({ ...c, parties: [A, A] })).not.toHaveProperty('parties');
  });

  it("reads a notice's `rest` back, and drops one that is not continue or end", () => {
    const ok = pact('p1', [ME, A, B]);
    expect(pactOf({ ...ok, notices: [{ player: A, turn: 4, rest: 'end' }, { player: B, turn: 5, rest: 'continue' }] })!.notices).toEqual([
      { player: A, turn: 4, rest: 'end' },
      { player: B, turn: 5, rest: 'continue' },
    ]);
    expect(pactOf({ ...ok, notices: [{ player: A, turn: 4, rest: 'maybe' }] })!.notices).toEqual([{ player: A, turn: 4 }]);
  });

  it('numbers pacts apart from agreements, and reads the pacts I am in as pairwise truces', () => {
    const ledger = { ...emptyLedger(GAME, ME), agreements: [newAgreement('a3', C, 'agreed', 2, { scope: 'all', noticeTurns: 1 })], pacts: [pact('p2', [ME, A, B]), pact('p4', [B, C])] };
    expect(nextAgreementId(ledger)).toBe('a4');
    expect(nextPactId(ledger)).toBe('p5');
    expect(nextPactId(emptyLedger(GAME, ME))).toBe('p1');
    expect(ledgerTruces(ledger).map((a) => `${a.id}/${a.with}`)).toEqual(['a3/4444', 'p2/2222', 'p2/3333']);
    expect(ledgerTruces(undefined)).toEqual([]);
  });
});
