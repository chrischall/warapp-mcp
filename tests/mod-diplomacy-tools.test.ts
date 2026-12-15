// warapp_mod_diplomacy: propose, accept and decline an alliance in a game whose mod keeps them (Diplomacy 2, mod 191).
// Synthetic games only; the message's encoding is read from the client bundle and the mod's source, UNVERIFIED live.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { parseModTable } from '../src/mod-data.js';
import { Method } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeGameDetailsAndChat, type SyntheticMessage } from './protocol/chat-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const MOD = 191;
const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const ME_PAGE = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };

function game(opts: { mods?: unknown[]; bob?: Record<string, string>; state?: string } = {}): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann', state: 'Playing' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob', state: 'Playing', ...opts.bob } : p,
  );
  return { ...f, state: opts.state ?? 'Playing', numberOfTurns: '2', players, settings: { ...(f.settings as Record<string, unknown>), Mods: opts.mods ?? [{ ModID: String(MOD), Name: 'Diplomacy 2' }] } };
}

const rows = (key: string, list: Record<string, number>[]) =>
  `<m><e k="s|${key}"><v>${list.map((r, i) => `<e k="d|${i + 1}.0"><v>${Object.entries(r).map(([k, v]) => `<e k="s|${k}" v="d|${v}.0" />`).join('')}</v></e>`).join('')}</v></e></m>`;
const ALLIED = rows('Alliances', [{ ID: 9, PlayerOne: BOB.inGame, PlayerTwo: ANN.inGame }]);
const PROPOSED = rows('PendingProposals', [{ ID: 4, PlayerOne: BOB.inGame, PlayerTwo: ANN.inGame }, { ID: 7, PlayerOne: BOB.inGame, PlayerTwo: ANN.inGame }]);

interface Data {
  pub?: string;
  mine?: string;
  chat?: SyntheticMessage[] | 'refused';
}
/** The fake war.app: the mod's data before and after a message went, and the messages it took. */
function server(before: Data, after: Data = before, reply?: () => Partial<ReplyFrame>) {
  const sent: { game: number; mod: number; hook: boolean; payload: Record<string, unknown> }[] = [];
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method === Method.GameRefresh) {
      const d = sent.length ? after : before;
      // Only a chat read asks for the chat (the second flag off); the mod data come with the details.
      const details = (req.body.int32(), req.body.bool(), req.body.bool());
      if (!details && d.chat === 'refused') return { error: { code: 5 } as ReplyFrame['error'] };
      return {
        body: (w) => writeGameDetailsAndChat(w, details ? null : ((d.chat as SyntheticMessage[] | undefined) ?? []), null, { public: d.pub ? new Map([[MOD, d.pub]]) : null, mine: d.mine ? new Map([[MOD, d.mine]]) : null }),
      };
    }
    if (req.method === Method.GameCustomMessage) {
      const r = req.body;
      sent.push({ game: r.int32(), mod: r.int32(), hook: r.bool(), payload: Object.fromEntries(parseModTable(r.string()!)!) });
      expect(r.remaining).toBe(0);
      return reply ? reply() : { body: (w) => w.bool(false) };
    }
    throw new Error(`unexpected method ${req.method}`);
  };
  return { sent, warapp };
}
const start = async (s: ReturnType<typeof server>, over: Parameters<typeof game>[0] = {}) => {
  h = await liveHarness({ feed: [game(over)], pages: ME_PAGE, warapp: s.warapp });
};
type Preview = { confirmToken: string; summary?: string; preview: Record<string, unknown> };
async function run(action: string, player: string | number = 'Bob') {
  const args = { game_id: GAME, action, player };
  const first = await h!.call('warapp_mod_diplomacy', args);
  expect(first.isError, textOf(first)).toBeFalsy();
  const p = payload<Preview>(first);
  expect(p.confirmToken).toEqual(expect.any(String));
  return { preview: p, result: await h!.call('warapp_mod_diplomacy', { ...args, confirmToken: p.confirmToken }) };
}

describe('warapp_mod_diplomacy', () => {
  it('proposes: one message naming the player by in-game id, accepted but never readable back', async () => {
    const s = server({});
    await start(s);
    const { preview, result } = await run('propose');
    expect(JSON.stringify(preview)).toMatch(/cannot be withdrawn/);
    expect(s.sent).toEqual([{ game: GAME, mod: MOD, hook: true, payload: { Message: 'Propose', TargetPlayerID: BOB.inGame } }]);
    expect(payload(result)).toMatchObject({ status: 'proposed', outcome: 'accepted', player: Number(BOB.feed) });
  });

  it('sends nothing before the confirmation', async () => {
    const s = server({});
    await start(s);
    payload(await h!.call('warapp_mod_diplomacy', { game_id: GAME, action: 'propose', player: 'Bob' }));
    expect(s.sent).toEqual([]);
  });

  it("accepts the player's newest proposal, and reads the alliance back", async () => {
    const s = server({ mine: PROPOSED }, { pub: ALLIED });
    await start(s);
    const { result } = await run('accept');
    expect(s.sent.map((x) => x.payload)).toEqual([{ Message: 'AcceptProposal', ProposalID: 7 }]);
    expect(payload(result)).toMatchObject({ status: 'allied', outcome: 'confirmed', proposal: 7 });
  });

  it('declines a proposal, confirmed once it is gone', async () => {
    const s = server({ mine: PROPOSED }, {});
    await start(s);
    const { result } = await run('decline');
    expect(s.sent.map((x) => x.payload)).toEqual([{ Message: 'DeclineProposal', ProposalID: 7 }]);
    expect(payload(result)).toMatchObject({ status: 'declined', outcome: 'confirmed' });
  });

  it('an answer the mod data does not show is unconfirmed, never a success', async () => {
    const s = server({ mine: PROPOSED });
    await start(s);
    const { result } = await run('accept');
    expect(payload(result)).toMatchObject({ status: 'unconfirmed', outcome: 'unconfirmed' });
  });

  it('a refusal from war.app is an error: nothing changed', async () => {
    const s = server({}, {}, () => ({ error: { code: 594, message: 'x' } }));
    await start(s);
    const { result } = await run('propose');
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/archived/);
  });

  it.each([
    ['propose to an ally', 'propose', { pub: ALLIED }, {}, /already allied/],
    ['propose to a player whose proposal waits on me', 'propose', { mine: PROPOSED }, {}, /already proposed.*accept/s],
    ['propose to an AI', 'propose', {}, { bob: { isAI: 'True' } }, /AI/],
    ['propose to a player out of the game', 'propose', {}, { bob: { state: 'Eliminated' } }, /no longer playing/],
    ['accept without a proposal', 'accept', {}, {}, /no alliance proposal/],
    ['decline without a proposal', 'decline', {}, {}, /no alliance proposal/],
    ['a game whose mods keep no alliances', 'propose', {}, { mods: [] }, /runs no mod that keeps alliances/],
    ['alliances that cannot be read', 'propose', { pub: 'garbage' }, {}, /could not be read/],
    ['a finished game', 'propose', {}, { state: 'Finished' }, /already over/],
  ] as [string, string, Data, Parameters<typeof game>[0], RegExp][])('refuses to %s', async (_what, action, data, over, message) => {
    const s = server(data);
    await start(s, over);
    const r = await h!.call('warapp_mod_diplomacy', { game_id: GAME, action, player: 'Bob' });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(message);
    expect(textOf(r)).toMatch(/othing was sent/);
    expect(s.sent).toEqual([]);
  });

  describe('what we wrote to each other', () => {
    const CAT = 555555;
    interface PrivateChat { privateChat: { messages: { from: string; text: string; turn: number | null }[]; omitted?: number } | null; privateChatNote: string }
    const preview = async (data: Data, action = 'accept') => {
      await start(server({ mine: PROPOSED, ...data }));
      const r = await h!.call('warapp_mod_diplomacy', { game_id: GAME, action, player: 'Bob' });
      expect(r.isError, textOf(r)).toBeFalsy();
      return payload<{ preview: PrivateChat }>(r).preview;
    };

    it('is in the preview, oldest first: a condition I set is seen before I answer', async () => {
      const p = await preview({
        chat: [
          { id: 1, from: BOB.inGame, text: 'Ally?', privateTo: ANN.inGame, turn: 1 },
          { id: 2, from: ANN.inGame, text: 'Only if you give me Bolton Moors', privateTo: BOB.inGame, turn: 1 },
          { id: 3, from: BOB.inGame, text: 'hello all', turn: 1 },
          { id: 4, from: CAT, text: 'psst', privateTo: ANN.inGame, turn: 1 },
        ],
      });
      expect(p.privateChat!.messages).toEqual([
        expect.objectContaining({ from: 'them', text: '⟦Ally?⟧', turn: 1 }),
        expect.objectContaining({ from: 'me', text: '⟦Only if you give me Bolton Moors⟧', turn: 1 }),
      ]);
      expect(p.privateChatNote).toMatch(/condition/);
    });

    it('keeps the newest five and counts the rest', async () => {
      const chat = Array.from({ length: 7 }, (_, i) => ({ id: i + 1, from: BOB.inGame, text: `m${i + 1}`, privateTo: ANN.inGame }));
      const p = await preview({ chat }, 'decline');
      expect(p.privateChat!.messages.map((m) => m.text)).toEqual(['⟦m3⟧', '⟦m4⟧', '⟦m5⟧', '⟦m6⟧', '⟦m7⟧']);
      expect(p.privateChat!.omitted).toBe(2);
    });

    it('says when there is none, and when it could not be read (never "none")', async () => {
      expect((await preview({ chat: [] })).privateChat).toEqual({ messages: [] });
      await h!.harness.close();
      const p = await preview({ chat: 'refused' });
      expect(p.privateChat).toBeNull();
      expect(p.privateChatNote).toMatch(/could not be read/);
    });

    it('a message that arrives after the preview stops the confirmation', async () => {
      const data: Data = { mine: PROPOSED, chat: [] };
      const s = server(data);
      await start(s);
      const args = { game_id: GAME, action: 'accept', player: 'Bob' };
      const { confirmToken } = payload<Preview>(await h!.call('warapp_mod_diplomacy', args));
      data.chat = [{ id: 1, from: BOB.inGame, text: 'wait', privateTo: ANN.inGame }];
      await h!.call('warapp_mod_diplomacy', { ...args, confirmToken });
      expect(s.sent).toEqual([]);
    });
  });

  it('refuses an automated send while automated chat is off', async () => {
    const s = server({});
    await start(s);
    const r = await h!.call('warapp_mod_diplomacy', { game_id: GAME, action: 'propose', player: 'Bob', automated: true });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/WARAPP_CHAT_AUTOMATION/);
    expect(s.sent).toEqual([]);
  });

  it('refuses myself', async () => {
    await start(server({}));
    expect(textOf(await h!.call('warapp_mod_diplomacy', { game_id: GAME, action: 'propose', player: 'Ann' }))).toMatch(/yourself/);
  });
});
