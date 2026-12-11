// warapp_get_notifications, warapp_dismiss_notification and warapp_delete_notification (#311): war.app's
// in-app notifications through GetInAppNotifications (317), marked read with AcknowledgeInAppNotifications
// (319) and deleted with DeleteInAppNotification (318).
// Synthetic replies built by our encoder only; no war.app traffic.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { profileGamePath, profileGamesDir } from '../src/profile-store.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeInAppNotificationsReturn, type SyntheticNotification } from './protocol/notifications-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const ME = { feed: '3312345644', inGame: 123456 };
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ME.feed}</p>` };
const GAME = 4017;
const BOB = 7176543229;
const link = (id: number) => ({ Url: `https://war.app/MultiPlayer?GameID=${id}`, Body: 'Player Somebody did a thing' });

/** A fake war.app holding `items`: lists them by page, marks read on acknowledge (unless `ackWorks` is false). */
function notificationServer(
  items: SyntheticNotification[],
  opts: {
    ackWorks?: boolean;
    ackDeletes?: boolean;
    ackPrepends?: number;
    ack?: Partial<ReplyFrame>;
    /** Per id, what a delete answers instead of deleting it (an error frame, or no answer). */
    del?: Record<string, Partial<ReplyFrame>>;
    /** A delete war.app accepts but does not carry out. */
    deleteWorks?: boolean;
    /** New notifications that arrive on top as a delete goes through. */
    deletePrepends?: number;
  } = {},
) {
  const state = items.map((n) => ({ ...n }));
  const lists: Array<{ start: number; count: number }> = [];
  const acks: string[][] = [];
  const deletes: string[] = [];
  /** Every request in order: `list` or `delete`. */
  const log: string[] = [];
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    const r = req.body;
    if (req.method === Method.GetInAppNotifications) {
      const start = r.int32();
      const count = r.int32();
      lists.push({ start, count });
      log.push('list');
      return { body: (w) => writeInAppNotificationsReturn(w, state.slice(start, start + count), state.length) };
    }
    if (req.method === Method.AcknowledgeInAppNotifications) {
      const ids = r.bool() ? (r.list((rr) => rr.string() ?? '') ?? []) : [];
      acks.push(ids);
      if (opts.ack) return opts.ack;
      if (opts.ackPrepends) state.unshift(...Array.from({ length: opts.ackPrepends }, (_, i) => ({ id: String(800_000 + i) })));
      if (opts.ackDeletes) state.splice(0, state.length, ...state.filter((n) => !ids.includes(n.id)));
      else if (opts.ackWorks !== false) for (const n of state) if (ids.includes(n.id)) n.unread = false;
      return { body: () => {} };
    }
    if (req.method === Method.DeleteInAppNotification) {
      const id = r.string() ?? '';
      deletes.push(id);
      log.push('delete');
      const instead = opts.del?.[id];
      // 699: war.app no longer holds it (another tab deleted it as this one was sent).
      if (instead?.error?.code === 699) state.splice(0, state.length, ...state.filter((n) => n.id !== id));
      if (instead) return instead;
      if (opts.deletePrepends) state.unshift(...Array.from({ length: opts.deletePrepends }, (_, i) => ({ id: String(800_000 + i) })));
      if (opts.deleteWorks !== false) state.splice(0, state.length, ...state.filter((n) => n.id !== id));
      return { body: () => {} };
    }
    throw new Error(`unexpected method ${req.method}`);
  };
  return { warapp, lists, acks, deletes, log, state };
}

function finishedGame(): Record<string, unknown> {
  const f = lobbyFixture();
  const [a, b] = f.players as Array<Record<string, string>>;
  return {
    ...f,
    id: String(GAME),
    state: 'Finished',
    numberOfTurns: '6',
    players: [
      { ...a, id: ME.feed, name: 'Me', state: 'Won' },
      { ...b, id: String(BOB), name: 'Bob', state: 'SurrenderAccepted' },
    ],
  };
}

describe('warapp_get_notifications', () => {
  it('is read-only and annotated', async () => {
    h = await liveHarness();
    const tool = (await h.harness.client.listTools()).tools.find((t) => t.name === 'warapp_get_notifications')!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: true });
    expect(tool.annotations?.destructiveHint).not.toBe(true);
    expect(tool.description).toMatch(/GetInAppNotifications/);
  });

  it('lists the first page name-free: id, kind, game id, time, unread — never the title, body or type field', async () => {
    const s = notificationServer([
      { id: '9001', title: 'Game "Bob\'s war" has ended. You can now view its history', data: link(GAME), unread: true },
      { id: '9002', title: 'Player Somebody invited you', data: { Body: 'Somebody wrote this' }, unread: false, n4: 'GroupInvite' },
    ]);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload(await h.call('warapp_get_notifications', {}));
    expect(s.lists).toEqual([{ start: 0, count: 30 }]);
    expect(p.notifications).toEqual([
      { id: '9001', kind: 'game-ended', gameId: GAME, time: '2026-11-15T12:00:00.000Z', unread: true },
      { id: '9002', kind: 'other', gameId: null, time: '2026-11-15T12:00:00.000Z', unread: false },
    ]);
    expect(p).toMatchObject({ count: 2, unread: 1, total: 2 });
    expect(p.next).toBeUndefined();
    const text = JSON.stringify(p);
    expect(text).not.toMatch(/Somebody|Bob|invited|GroupInvite/);
    expect(text).toMatch(/UNVERIFIED/);
  });

  it('pages with start and next, and filters with unread_only', async () => {
    const many = Array.from({ length: 35 }, (_, i) => ({ id: String(100 + i), unread: i % 2 === 0 }));
    const s = notificationServer(many);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const first = payload(await h.call('warapp_get_notifications', {}));
    expect(first).toMatchObject({ count: 30, total: 35, next: 30 });
    const second = payload(await h.call('warapp_get_notifications', { start: 30, unread_only: true }));
    expect(s.lists.at(-1)).toEqual({ start: 30, count: 30 });
    expect((second.notifications as Array<{ id: string }>).map((n) => n.id)).toEqual(['130', '132', '134']);
    expect(second.next).toBeUndefined();
  });

  // #876 (owner decision 2026-12-10): notifications judge "unchanged" by their own test, never the chat cursor: the
  // page's ids and unread flags against this connection's previous answer for the same arguments.
  it('short_if_unchanged: a few fields only when the page is the one this connection last answered', async () => {
    const s = notificationServer([{ id: '9001', unread: true }, { id: '9002', unread: false }]);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const first = payload(await h.call('warapp_get_notifications', { short_if_unchanged: true }));
    expect(first.unchanged).toBeUndefined();
    expect(first.notifications).toHaveLength(2);
    const second = payload(await h.call('warapp_get_notifications', { short_if_unchanged: true }));
    expect(second).toMatchObject({ unchanged: true, unread: 1, total: 2 });
    expect(second).toHaveProperty('mail');
    expect(second).not.toHaveProperty('notifications');
    // A new notification on top: the full answer again.
    s.state.unshift({ id: '9003', unread: true });
    const third = payload(await h.call('warapp_get_notifications', { short_if_unchanged: true }));
    expect(third.unchanged).toBeUndefined();
    expect((third.notifications as Array<{ id: string }>).map((n) => n.id)).toEqual(['9003', '9001', '9002']);
    // One marked unread elsewhere: the full answer again.
    s.state.find((n) => n.id === '9002')!.unread = true;
    const fourth = payload(await h.call('warapp_get_notifications', { short_if_unchanged: true }));
    expect(fourth.unchanged).toBeUndefined();
    expect(fourth.unread).toBe(3);
  });

  it('short_if_unchanged compares calls with the same arguments only', async () => {
    const s = notificationServer([{ id: '9001', unread: true }, { id: '9002', unread: false }]);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    await h.call('warapp_get_notifications', { short_if_unchanged: true });
    const other = payload(await h.call('warapp_get_notifications', { short_if_unchanged: true, unread_only: true }));
    expect(other.unchanged).toBeUndefined();
  });

  const ended = (id: string, game: number) => ({ id, title: 'Game "g" has ended. You can now view its history', data: link(game) });
  const keepProfile = (dir: string, game = GAME) => {
    mkdirSync(profileGamesDir(dir), { recursive: true });
    const turn = { contact: true, attackedMe: true, iAttacked: false, reinforce: { n: 0, e: 0, extra: 0 }, stack: null, tookFromMe: [], lostToMe: [] };
    writeFileSync(profileGamePath(dir, game, Number(ME.feed)), JSON.stringify({ version: 1, gameId: game, playerId: Number(ME.feed), turns: { 1: { [BOB]: turn } } }));
  };
  const feedCalls = (hh: Harness) => hh.calls.filter((c) => c.url.includes('GameFeed'));
  const historyReads = (hh: Harness) => feedCalls(hh).filter((c) => c.url.includes('GetHistory=true'));

  it('#312: a game-ended notification runs the end-of-game pass once per game, one history read each, at most two per call', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-notif-'));
    const s = notificationServer([ended('9001', GAME), ended('9002', GAME + 1), ended('9003', GAME), ended('9004', GAME + 2)]);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp, feed: [finishedGame()], dataDir: dir });
    const first = payload(await h.call('warapp_get_notifications', {}));
    expect(first.endOfGame).toEqual({
      processed: [
        { gameId: GAME, status: 'history-unreadable', profileFold: 'nothing' },
        { gameId: GAME + 1, status: 'history-unreadable', profileFold: 'nothing' },
      ],
      pending: 1,
    });
    expect(historyReads(h)).toHaveLength(2);
    // The history read asks no map (P2: never a second read for a map refresh).
    expect(historyReads(h).every((c) => c.url.includes('GetMap=false'))).toBe(true);
    const second = payload(await h.call('warapp_get_notifications', {}));
    expect(second.endOfGame).toEqual({ processed: [{ gameId: GAME + 2, status: 'history-unreadable', profileFold: 'nothing' }], pending: 0 });
    const third = payload(await h.call('warapp_get_notifications', {}));
    expect(third.endOfGame).toBeUndefined();
    expect(historyReads(h)).toHaveLength(3);
    expect(feedCalls(h)).toHaveLength(3);
  });

  it('the pass folds a kept opponent profile of the game it reads, with no read of its own', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-notif-'));
    keepProfile(dir);
    const s = notificationServer([ended('9001', GAME)]);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp, feed: [finishedGame()], dataDir: dir });
    const p = payload(await h.call('warapp_get_notifications', {}));
    expect(p.endOfGame).toEqual({ processed: [{ gameId: GAME, status: 'history-unreadable', profileFold: 'folded' }], pending: 0 });
    expect(p.profilesFolded).toBeUndefined();
    expect(JSON.parse(readFileSync(profileGamePath(dir, GAME, Number(ME.feed)), 'utf8')).folded).toBe('live');
    expect(feedCalls(h)).toHaveLength(1);
    // Read again: processed and folded, so GameFeed is not asked.
    const again = payload(await h.call('warapp_get_notifications', {}));
    expect(again.endOfGame).toBeUndefined();
    expect(again.profilesFolded).toBeUndefined();
    expect(feedCalls(h)).toHaveLength(1);
  });

  it('a game already processed folds a profile kept since with one read without the history', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-notif-'));
    const s = notificationServer([ended('9001', GAME)]);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp, feed: [finishedGame()], dataDir: dir });
    payload(await h.call('warapp_get_notifications', {}));
    expect(feedCalls(h)).toHaveLength(1);
    keepProfile(dir);
    const p = payload(await h.call('warapp_get_notifications', {}));
    expect(p.endOfGame).toBeUndefined();
    expect(p.profilesFolded).toEqual([{ gameId: GAME, files: 1 }]);
    expect(feedCalls(h)).toHaveLength(2);
    expect(historyReads(h)).toHaveLength(1);
  });

  it('asks GameFeed nothing with profiling off', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-notif-off-'));
    keepProfile(dir);
    const s = notificationServer([ended('9001', GAME)]);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp, feed: [finishedGame()], dataDir: dir, env: { WARAPP_PLAYER_PROFILE: 'off' } });
    const p = payload(await h.call('warapp_get_notifications', {}));
    expect(p.profilesFolded).toBeUndefined();
    expect(p.endOfGame).toBeUndefined();
    expect(feedCalls(h)).toHaveLength(0);
  });
});

describe('warapp_dismiss_notification', () => {
  /** #791 item 10 (owner decision 2026-12-03): one call dismisses, with no preview and no confirmToken. */
  async function confirmed(args: Record<string, unknown>) {
    const res = await h!.call('warapp_dismiss_notification', args);
    if (!res.isError) expect(payload(res)).not.toHaveProperty('confirmToken');
    return res;
  }

  it('is an idempotent, non-destructive write with no confirm step (#791 item 10)', async () => {
    h = await liveHarness();
    const tool = (await h.harness.client.listTools()).tools.find((t) => t.name === 'warapp_dismiss_notification')!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true });
    expect(tool.description).toMatch(/AcknowledgeInAppNotifications/);
    expect(tool.description).not.toMatch(/confirmToken/);
    expect(Object.keys((tool.inputSchema as { properties?: object }).properties ?? {})).not.toContain('confirmToken');
  });

  it('dismisses on the first call (no preview), and the result names ids only', async () => {
    const s = notificationServer([{ id: '9001', title: 'Player Somebody beat you', data: link(GAME) }]);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload(await h.call('warapp_dismiss_notification', { ids: ['9001'] }));
    expect(p).not.toHaveProperty('confirmToken');
    expect(p).toMatchObject({ status: 'dismissed', outcome: 'confirmed', ids: ['9001'] });
    expect(s.acks).toEqual([['9001']]);
    expect(JSON.stringify(p)).not.toMatch(/Somebody/);
  });

  it('refuses, sending nothing, when the signed-in account cannot be read', async () => {
    const s = notificationServer([{ id: '9001' }]);
    h = await liveHarness({ warapp: s.warapp });
    const res = await h.call('warapp_dismiss_notification', { ids: ['9001'] });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/signed in/);
    expect(s.acks).toEqual([]);
  });

  it('acknowledges the unread ids and reports dismissed once the list reads them read', async () => {
    const s = notificationServer([{ id: '9001' }, { id: '9002' }, { id: '9003', unread: false }]);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload(await confirmed({ ids: ['9001', 9002, '9003'] }));
    expect(s.acks).toEqual([['9001', '9002']]);
    expect(p).toMatchObject({ status: 'dismissed', outcome: 'confirmed', dismissed: ['9001', '9002'], alreadyRead: ['9003'] });
  });

  it('a notification gone from the list on read-back counts as dismissed when the whole list was read', async () => {
    const s = notificationServer([{ id: '9001' }], { ackDeletes: true });
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload(await confirmed({ ids: ['9001'] }));
    expect(p).toMatchObject({ status: 'dismissed', outcome: 'confirmed', gone: ['9001'] });
  });

  it('gone from a long list counts as dismissed when the pages read cover where it was', async () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ id: String(100 + i) }));
    const s = notificationServer(many, { ackDeletes: true });
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload(await confirmed({ ids: ['110'] }));
    expect(p).toMatchObject({ status: 'dismissed', outcome: 'confirmed', gone: ['110'] });
  });

  it('an id the read-back does not reach is unconfirmed, "not seen in the pages read", never confirmed', async () => {
    // 200 notifications, the one dismissed at index 140 (inside the pages a plan reads); the
    // acknowledge brings 50 new ones in on top, pushing it past the pages the read-back reads.
    const many = Array.from({ length: 200 }, (_, i) => ({ id: String(100 + i) }));
    const s = notificationServer(many, { ackPrepends: 50 });
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload(await confirmed({ ids: ['240'] }));
    expect(s.acks).toEqual([['240']]);
    expect(p).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed', notSeen: ['240'] });
    expect(p.warning).toMatch(/not seen in the pages read/);
    expect(p.dismissed).toBeUndefined();
  });

  it('is unconfirmed when the list still shows an id unread', async () => {
    const s = notificationServer([{ id: '9001' }, { id: '9002' }], { ackWorks: false });
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload(await confirmed({ ids: ['9001', '9002'] }));
    expect(p).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed', stillUnread: ['9001', '9002'] });
    expect(s.acks).toHaveLength(1);
  });

  it('is unknown, and never resent, when war.app does not answer', async () => {
    const s = notificationServer([{ id: '9001' }], { ack: { msgNum: 999 } });
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const res = await confirmed({ ids: ['9001'] });
    const p = payload(res);
    expect(p).toMatchObject({ status: 'unknown', outcome: 'unknown' });
    expect(s.acks).toHaveLength(1);
  });

  it('#808: dismisses the ids it finds and reports the ones war.app does not list, rather than refusing the batch', async () => {
    const s = notificationServer([{ id: '9001' }, { id: '9002', unread: false }]);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload(await confirmed({ ids: ['9001', '424242', '9002'] }));
    expect(s.acks).toEqual([['9001']]);
    expect(p).toMatchObject({ status: 'dismissed', outcome: 'confirmed', ids: ['9001'], dismissed: ['9001'], alreadyRead: ['9002'], notListed: ['424242'] });
  });

  it('refuses ids not in the list, all already read, or not decimal text', async () => {
    const s = notificationServer([{ id: '9001', unread: false }]);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const missing = await h.call('warapp_dismiss_notification', { ids: ['424242'] });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toMatch(/424242/);
    const read = await h.call('warapp_dismiss_notification', { ids: ['9001'] });
    expect(read.isError).toBe(true);
    expect(textOf(read)).toMatch(/already read/i);
    const bad = await h.call('warapp_dismiss_notification', { ids: ['12a'] });
    expect(bad.isError).toBe(true);
    expect(s.acks).toEqual([]);
  });
});

describe('warapp_delete_notification', () => {
  async function confirmed(args: Record<string, unknown>) {
    const preview = payload(await h!.call('warapp_delete_notification', args));
    expect(preview.confirmToken).toEqual(expect.any(String));
    return h!.call('warapp_delete_notification', { ...args, confirmToken: preview.confirmToken });
  }

  it('is a confirm-gated, idempotent, destructive write naming DeleteInAppNotification', async () => {
    h = await liveHarness();
    const tool = (await h.harness.client.listTools()).tools.find((t) => t.name === 'warapp_delete_notification')!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true });
    expect(tool.description).toMatch(/DeleteInAppNotification/);
  });

  it('previews by id and game id only, says it cannot be undone, and sends nothing until confirmed', async () => {
    const s = notificationServer([{ id: '9001', title: 'Game "Bob\'s war" has ended. You can now view its history', data: link(GAME), unread: false }]);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const preview = payload(await h.call('warapp_delete_notification', { ids: ['9001'] }));
    const text = JSON.stringify(preview);
    expect(text).toContain('9001');
    expect(text).toContain(String(GAME));
    expect(text).not.toMatch(/Bob/);
    expect(text).toMatch(/cannot be undone/);
    expect(s.deletes).toEqual([]);
  });

  it('deletes each id, read or unread, one request per id, and reports deleted once the list no longer holds them', async () => {
    const s = notificationServer([{ id: '9001' }, { id: '9002', unread: false }, { id: '9003' }]);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload(await confirmed({ ids: ['9001', 9002] }));
    expect(s.deletes).toEqual(['9001', '9002']);
    expect(p).toMatchObject({ status: 'deleted', outcome: 'confirmed', deleted: ['9001', '9002'] });
    expect(s.state.map((n) => n.id)).toEqual(['9003']);
  });

  it('treats error 699 (InAppNotificationKeyNotFound) as already gone and goes on with the rest', async () => {
    const s = notificationServer([{ id: '9001' }, { id: '9002' }], {
      del: { '9001': { error: { code: 699, message: 'InAppNotificationKeyNotFound' } } },
    });
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload(await confirmed({ ids: ['9001', '9002'] }));
    expect(s.deletes).toEqual(['9001', '9002']);
    expect(p).toMatchObject({ status: 'deleted', outcome: 'confirmed', deleted: ['9002'], alreadyGone: ['9001'] });
  });

  it('is unconfirmed when the list still holds an id after the delete', async () => {
    const s = notificationServer([{ id: '9001' }], { deleteWorks: false });
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload(await confirmed({ ids: ['9001'] }));
    expect(p).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed', stillListed: ['9001'] });
    expect(s.deletes).toEqual(['9001']);
  });

  it('an id the read-back does not reach is unconfirmed, never confirmed', async () => {
    // 200 notifications, the one deleted at index 140; 50 new ones arrive on top as it goes, past the pages read back.
    const many = Array.from({ length: 200 }, (_, i) => ({ id: String(100 + i) }));
    const s = notificationServer(many, { deletePrepends: 50 });
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload(await confirmed({ ids: ['240'] }));
    expect(s.deletes).toEqual(['240']);
    expect(p).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed', notSeen: ['240'] });
    expect(p.deleted).toBeUndefined();
  });

  it('a refusal on the first id is an error and sends no more', async () => {
    const s = notificationServer([{ id: '9001' }, { id: '9002' }], { del: { '9001': { error: { code: 17, message: 'nope' } } } });
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const res = await confirmed({ ids: ['9001', '9002'] });
    expect(res.isError).toBe(true);
    expect(s.deletes).toEqual(['9001']);
  });

  it('a refusal after an id was deleted stops there and reports both, never claiming nothing changed', async () => {
    const s = notificationServer([{ id: '9001' }, { id: '9002' }, { id: '9003' }], { del: { '9002': { error: { code: 17, message: 'nope' } } } });
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload(await confirmed({ ids: ['9001', '9002', '9003'] }));
    expect(s.deletes).toEqual(['9001', '9002']);
    expect(p).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed', deleted: ['9001'], refused: { id: '9002', code: 17 }, notSent: ['9003'] });
  });

  it('a send that fails before leaving after an id was deleted stops there and lets the read-back judge it, never "nothing changed"', async () => {
    const s = notificationServer([{ id: '9001' }, { id: '9002' }, { id: '9003' }]);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const env = h.env;
    const email = env.WARAPP_EMAIL!;
    // Once 9001 is deleted, the next request (9002's) fails before it is sent: the email reads as unset once.
    let failed = false;
    Object.defineProperty(env, 'WARAPP_EMAIL', {
      configurable: true,
      enumerable: true,
      get: () => {
        if (s.deletes.length !== 1 || failed) return email;
        failed = true;
        return undefined;
      },
    });
    const p = payload(await confirmed({ ids: ['9001', '9002', '9003'] }));
    expect(failed).toBe(true);
    expect(s.deletes).toEqual(['9001']);
    expect(p).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed', deleted: ['9001'], notSent: ['9002', '9003'] });
    expect(String(p.warning)).toMatch(/9002 could not be sent, so 9003 was not sent either/);
    expect(String(p.warning)).not.toMatch(/nothing changed/);
  });

  it('is unknown, never resent and never read back, when war.app does not answer', async () => {
    const s = notificationServer([{ id: '9001' }, { id: '9002' }, { id: '9003' }], { del: { '9002': { msgNum: 999 } } });
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const p = payload(await confirmed({ ids: ['9001', '9002', '9003'] }));
    expect(s.deletes).toEqual(['9001', '9002']);
    expect(p).toMatchObject({ status: 'unknown', outcome: 'unknown', sent: ['9001'], unanswered: '9002', notSent: ['9003'] });
    // Nothing read back after the send.
    expect(s.log.slice(s.log.indexOf('delete'))).toEqual(['delete', 'delete']);
  });

  it('refuses ids not in the list or not decimal text, sending nothing', async () => {
    const s = notificationServer([{ id: '9001' }]);
    h = await liveHarness({ pages: SIGNED_IN, warapp: s.warapp });
    const missing = await h.call('warapp_delete_notification', { ids: ['424242'] });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toMatch(/424242/);
    const bad = await h.call('warapp_delete_notification', { ids: ['12a'] });
    expect(bad.isError).toBe(true);
    expect(s.deletes).toEqual([]);
  });
});
