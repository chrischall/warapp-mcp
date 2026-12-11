// #996: a short acknowledgement or small talk from a teammate or truce partner is answered with a reaction, and the
// advice carries the exact warapp_react_to_message arguments (still confirm-gated). Synthetic names only.
import { describe, expect, it } from 'vitest';
import { adviseReply } from '../../src/analysis/chat-advice.js';
import { classifyMessage, type ChatIntentContext } from '../../src/analysis/chat-intent.js';
import { compactAdvice, readChatMessage, type ChatReadContext } from '../../src/analysis/chat-read.js';

const CTX: ChatIntentContext = {
  players: [
    { id: 1, name: 'Bluefox', isMe: true, team: null },
    { id: 2, name: 'Redcrane', isMe: false, team: null },
  ],
};
const intents = (text: string) => classifyMessage(text, CTX).intents;

describe('the acknowledgement intent (#996)', () => {
  it.each(['ok', 'sounds good', 'Agreed!', 'got it, will do', 'ok thanks', 'perfect 👍', 'roger that'])('reads %j as one', (t) => {
    expect(intents(t)).toContain('acknowledgement');
  });
  it.each(['ok?', 'sounds good but I will attack Alaska next turn and then we can talk about it', 'ok I will attack you', 'truce?'])(
    'does not read %j as one',
    (t) => {
      expect(intents(t)).not.toContain('acknowledgement');
    },
  );
  it('a short yes to my proposal stays an acceptance, not an acknowledgement', () => {
    const c = classifyMessage('deal', { ...CTX, myRecentMessages: ['want a truce?'] });
    expect(c.intents).toContain('truce-accept');
    expect(c.intents).not.toContain('acknowledgement');
  });
});

describe('the react stance (#996)', () => {
  const game = (sender: Record<string, unknown>) => ({ format: 'teams' as const, standing: 'even' as const, sender: { id: 2, ...sender } });
  it('answers a teammate or a truce partner with a thumbs-up', () => {
    const ack = classifyMessage('sounds good', CTX);
    expect(adviseReply(ack, game({ teammate: true }))).toMatchObject({ stance: 'react', reaction: 'thumbs-up' });
    expect(adviseReply(ack, game({ truce: 'active' }))).toMatchObject({ stance: 'react', reaction: 'thumbs-up' });
    expect(adviseReply(classifyMessage('lol nice', CTX), game({ truce: 'in-notice' }))).toMatchObject({ stance: 'react' });
  });
  it('anyone else: nothing to answer; a question or a deal never gets a reaction', () => {
    expect(adviseReply(classifyMessage('sounds good', CTX), game({})).stance).toBe('ignore');
    expect(adviseReply(classifyMessage('truce?', CTX), game({ teammate: true })).stance).not.toBe('react');
    expect(adviseReply(classifyMessage('whats your income?', CTX), game({ teammate: true })).stance).not.toBe('react');
  });
});

describe('the react arguments (#996)', () => {
  const players = [
    { id: 10, name: 'Red Fox', team: 1 },
    { id: 20, name: 'Blue Heron', team: 1 },
    { id: 30, name: 'Green Owl', team: 2 },
  ];
  const ctx = (over: Partial<ChatReadContext> = {}): ChatReadContext => ({ players, meId: 10, gameId: 77, ...over });
  const msg = { text: 'sounds good', senderId: 20, channel: 'team' as const };

  it('carries game, message and reaction; automated only with the gate on', () => {
    const off = readChatMessage({ ...msg, messageId: '555' }, ctx(), { advise: true }).advice!;
    expect(off.stance).toBe('react');
    expect(off.react).toEqual({ game_id: 77, message_id: '555', reaction: 'thumbs-up' });
    const on = readChatMessage({ ...msg, messageId: '555' }, ctx({ automation: 'on' }), { advise: true }).advice!;
    expect(on.react).toEqual({ game_id: 77, message_id: '555', reaction: 'thumbs-up', automated: true });
    expect(on.send).toBeUndefined();
    expect(compactAdvice(off)).toMatchObject({ stance: 'react', reaction: 'thumbs-up' });
  });

  it('with no message id (GameFeed) offers none and says why', () => {
    const a = readChatMessage(msg, ctx(), { advise: true }).advice!;
    expect(a.react).toBeUndefined();
    expect(a.reasons.join('\n')).toMatch(/carries no id/);
  });
});

describe('submitUnreadChat (#991)', () => {
  it('names the newest unread message from a truce partner, cut and delimited', async () => {
    const { submitUnreadChat } = await import('../../src/tools/chat.js');
    const game = { id: 1, players: [{ id: 3312345644, name: 'Ann' }, { id: 7176543229, name: 'Bob' }] } as never;
    const lines = [
      { sender: 7176543229, text: 'first', turn: 1, channel: 'unknown' as const },
      { sender: 7176543229, text: 'x'.repeat(100), turn: 2, channel: 'unknown' as const, time: '2026-11-20T10:00:00' },
    ];
    const read = { summary: { unread: { public: 0, team: 0, private: 0, unknown: 2 }, source: 'gamefeed' as const, note: '' }, lines, fresh: [true, true], me: undefined };
    const out = submitUnreadChat(read, game, new Map([[7176543229, 'active']]))!;
    expect(out.total).toBe(2);
    expect(out.fromPartner).toMatchObject({ fromId: 7176543229, time: '2026-11-20T10:00:00' });
    expect(out.fromPartner!.text).toContain(`${"x".repeat(80)}...`);
    expect(out.fromPartner!.text).not.toContain("x".repeat(81));
    expect(submitUnreadChat(read, game, new Map())!.fromPartner).toBeUndefined();
    expect(submitUnreadChat({ ...read, summary: { ...read.summary, unread: { public: 0, team: 0, private: 0 } } }, game, new Map())).toBeUndefined();
  });
});
