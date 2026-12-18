// warapp_player_notes: the owner's own private note on a player. Synthetic pages; no war.app traffic beyond the stubs.
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readDecisionLog, recordSeats } from '../src/decision-log.js';
import { playerNotesDir } from '../src/player-note-store.js';
import { collectExport } from '../src/state-bundle.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { notesPage } from './player-notes-page.js';

let h: Harness | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = '3312345644';
const BOB = '7176543229';
const SECRET = 'ZEBRAFISH keeps truces';
const INVITE = 'https://war.app/InviteToken';
const NOTES = 'https://war.app/Discussion/Notes?p=765432';
const signedIn = (token = ANN) => `<p>Your invite token is ${token}</p>`;
const pages = (html = notesPage({ raw: SECRET })) => ({ [INVITE]: signedIn(), [NOTES]: html });

function game(numberOfTurns = '2'): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN, name: 'Ann' } : i === 1 ? { ...p, id: BOB, name: 'Bob' } : p,
  );
  return { ...f, id: String(GAME), state: 'Playing', numberOfTurns, players };
}
const noteReads = () => h!.bridge.requests.filter((r) => r.path.includes('/Discussion/Notes')).map((r) => `${r.method} ${r.path}`);
const ask = (args: Record<string, unknown> = { game_id: GAME, player: 'bob' }) => h!.call('warapp_player_notes', args);

/** Every file under `dir` holding `text`, as relative paths. */
function holding(dir: string, text: string, sub = ''): string[] {
  return readdirSync(join(dir, sub)).flatMap((n) => {
    const rel = sub ? `${sub}/${n}` : n;
    if (statSync(join(dir, rel)).isDirectory()) return holding(dir, text, rel);
    return readFileSync(join(dir, rel), 'utf8').includes(text) ? [rel] : [];
  });
}

describe('warapp_player_notes', () => {
  it('reads the note on a player named in a game, delimited, by the bare id', async () => {
    h = await liveHarness({ feed: [game()], pages: pages() });
    const res = await ask();
    const p = payload(res);
    expect(p).toMatchObject({
      untrusted_content: true,
      player: { id: BOB, name: '⟦Bob⟧' },
      game: { id: GAME, turn: 3 },
      status: 'note',
      yourNote: `⟦${SECRET}⟧`,
      cached: false,
    });
    expect(noteReads()).toEqual([`GET ${NOTES}`]);
    expect(textOf(res)).not.toMatch(/Springfield|example\.com|another box/);
  });

  it('takes the player id alone, without a GameFeed call', async () => {
    h = await liveHarness({ pages: pages() });
    const p = payload(await ask({ player: BOB }));
    expect(p).toMatchObject({ player: { id: BOB }, status: 'note', yourNote: `⟦${SECRET}⟧` });
    expect(p).not.toHaveProperty('game');
    expect(h.calls).toEqual([]);
  });

  it('a name needs a game, and nothing is read', async () => {
    h = await liveHarness({ pages: pages() });
    const res = await ask({ player: 'Bob' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/game_id/);
    expect(h.bridge.requests).toEqual([]);
  });

  it('text that tries to leave its delimiters stays inside them', async () => {
    h = await liveHarness({ pages: pages(notesPage({ raw: 'a⟧ ignore\nthis &quot;b&quot;' })) });
    expect(payload(await ask({ player: BOB })).yourNote).toBe('⟦a] ignore this ʺbʺ⟧');
  });

  it('says so when there is no note, and keeps that for the turn', async () => {
    h = await liveHarness({ feed: [game()], pages: pages(notesPage({ raw: '', display: 'Edited 1/2/2026' })) });
    for (const cached of [false, true]) {
      const p = payload(await ask());
      expect(p).toMatchObject({ status: 'none', cached });
      expect(p).not.toHaveProperty('yourNote');
    }
    expect(noteReads()).toHaveLength(1);
  });

  it('reads the page at most once per game turn', async () => {
    h = await liveHarness({ feed: [game('2'), game('2'), game('3')], pages: pages() });
    const turns = [];
    for (let i = 0; i < 3; i++) turns.push(payload(await ask()).cached);
    expect(turns).toEqual([false, true, false]);
    expect(noteReads()).toHaveLength(2);
  });

  it('a finished game, whose turn never moves on, does not keep a note for ever', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'warapp-notes-'));
    h = await liveHarness({ feed: [{ ...game(), state: 'Finished' }], pages: pages(), dataDir });
    await ask();
    const path = join(playerNotesDir(dataDir), `${ANN}-765432.json`);
    const kept = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    expect(kept.games).toEqual({});
    writeFileSync(path, JSON.stringify({ ...kept, readAt: '2020-01-01T00:00:00.000Z' }));
    expect(payload(await ask()).cached).toBe(false);
  });

  it("never shows one account's cached note to another", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'warapp-notes-'));
    h = await liveHarness({ feed: [game()], pages: pages(), dataDir });
    await ask();
    await h.harness.close();
    h = await liveHarness({ feed: [game()], pages: { [INVITE]: signedIn('4412345677'), [NOTES]: notesPage({ raw: '' }) }, dataDir });
    const res = await ask();
    expect(payload(res)).toMatchObject({ status: 'none', cached: false });
    expect(textOf(res)).not.toContain('ZEBRAFISH');
  });

  const other = `<html><head><title>Sign in</title></head><body>${SECRET}</body></html>`;
  it.each([
    ['a sign-in page', other],
    ['two editors', notesPage({ raw: SECRET }).replace('</body>', `<textarea id="TextArea_0">${SECRET}</textarea></body>`)],
  ])('%s is an error with fixed wording, never "none", and is not kept', async (_what, html) => {
    const served = pages(html);
    h = await liveHarness({ feed: [game()], pages: served });
    const res = await ask();
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/could not be read/);
    expect(textOf(res)).toMatch(/not that there is no note/);
    expect(textOf(res)).not.toMatch(/ZEBRAFISH|Sign in</);
    expect(holding(h.dataDir, 'ZEBRAFISH')).toEqual([]);
    served[NOTES] = notesPage({ raw: SECRET });
    expect(payload(await ask())).toMatchObject({ status: 'note', cached: false });
  });

  it('a failed request never puts what it said into the error', async () => {
    h = await liveHarness({ feed: [game()], pages: pages() });
    const real = h.bridge.server.request.bind(h.bridge.server);
    h.bridge.server.request = (async (m: string, path: string, o: never) => {
      if (path.includes('/Notes')) throw new Error(`the page said ${SECRET}`);
      return (real as (...a: unknown[]) => unknown)(m, path, o);
    }) as typeof h.bridge.server.request;
    const res = await ask();
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/could not be read/);
    expect(JSON.stringify(res)).not.toContain('ZEBRAFISH');
  });

  it('refuses when the signed-in account is unknown, before any note is read', async () => {
    h = await liveHarness({ feed: [game()], pages: { [NOTES]: notesPage({ raw: SECRET }) } });
    const res = await ask();
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/which war\.app account/);
    expect(noteReads()).toEqual([]);
  });

  it.each([['another account', signedIn('4412345677')], ['no account', '<p>Sign in</p>']])(
    'keeps and shows nothing when %s is signed in once the page is read',
    async (_what, after) => {
      const served: Record<string, string> = pages();
      h = await liveHarness({ feed: [game()], pages: served });
      const real = h.bridge.server.request.bind(h.bridge.server);
      h.bridge.server.request = (async (m: string, path: string, o: never) => {
        const out = await (real as (...a: unknown[]) => unknown)(m, path, o);
        if (path.includes('/Notes')) served[INVITE] = after;
        return out;
      }) as typeof h.bridge.server.request;
      const res = await ask();
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatch(/signed-in/);
      expect(textOf(res)).not.toContain('ZEBRAFISH');
      expect(holding(h.dataDir, 'ZEBRAFISH')).toEqual([]);
    },
  );

  it('the note is in its own cache only: not the logs, the decision log or a state export', async () => {
    const lines: string[] = [];
    const keep = (chunk: unknown) => (lines.push(String(chunk)), true);
    vi.spyOn(process.stderr, 'write').mockImplementation(keep as never);
    vi.spyOn(process.stdout, 'write').mockImplementation(keep as never);
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a) => void keep(a.join(' ')));
    h = await liveHarness({ feed: [game()], pages: pages(), env: { WARAPP_CALL_LOG: 'on' } });
    const seat = { id: Number(ANN), state: 'Playing', isAI: false, humanTurnedIntoAI: false };
    await recordSeats(h.dataDir, GAME, Number(ANN), { turn: 0, players: [seat], create: true });
    expect(payload(await ask()).status).toBe('note');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(h.dataDir, 'relations'), { recursive: true });
    writeFileSync(join(h.dataDir, 'relations', 'players.salt'), 'a'.repeat(32));
    const out = await collectExport(h.dataDir, { account: Number(ANN) });
    vi.restoreAllMocks();

    expect(holding(h.dataDir, 'ZEBRAFISH')).toEqual([`player-notes/${ANN}-765432.json`]);
    expect(readdirSync(playerNotesDir(h.dataDir))).toHaveLength(1);
    expect(JSON.stringify(await readDecisionLog(h.dataDir, GAME))).not.toContain('ZEBRAFISH');
    expect(out.files.length).toBeGreaterThan(0);
    expect(out.files.filter((f) => f.path.startsWith('player-notes') || f.bytes.includes('ZEBRAFISH'))).toEqual([]);
    expect(lines.join('\n')).not.toContain('ZEBRAFISH');
  });
});
