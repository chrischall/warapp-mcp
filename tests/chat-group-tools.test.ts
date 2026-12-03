// warapp_send_chat to several players at once: a war.app game group (the client's "Game Groups", one private
// conversation of several players in one game). A group of exactly me and the players named is reused; otherwise one
// is created first (CreateGameGroup, 356), its id read back from the chat (live 2026-11-30 the reply's id was refused
// with 752), then the message goes to it (SendChat with the group id). Every send is confirmed by token, never by an
// elicitation prompt. Every id and name here is made up.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_GROUP_NAME, defaultGroupName, GROUP_SEND_RETRY } from '../src/tools/chat.js';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { GAME_GROUP_COLOUR, Method } from '../src/protocol/methods.js';
import { newAgreement, type Agreement } from '../src/analysis/relations.js';
import { emptyLedger, readLedger, writeLedger } from '../src/relations-store.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';
import {
  writeCreateGameGroupReply,
  writeGameDetailsAndChat,
  writeSendChatReply,
  type SyntheticGroup,
  type SyntheticMessage,
} from './protocol/chat-bundle.js';

let h: Harness | undefined;
// No real waiting between the retries of a message to a group just created.
const RETRY_DELAYS = GROUP_SEND_RETRY.delaysMs;
beforeEach(() => {
  GROUP_SEND_RETRY.delaysMs = [0, 0, 0];
});
afterEach(async () => {
  GROUP_SEND_RETRY.delaysMs = RETRY_DELAYS;
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const CAT = { feed: '5523456788', inGame: 234567 };
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };
const TURN = 3;
const NEW_GROUP = 55;

/** The lobby fixture as a game on turn 3, played by Ann, Bob and Cat; private messages as `pm` says. */
function game(pm = true) {
  const f = lobbyFixture();
  const named = [
    { id: ANN.feed, name: 'Ann' },
    { id: BOB.feed, name: 'Bob' },
    { id: CAT.feed, name: 'Cat' },
  ];
  const players = (f.players as Array<Record<string, string>>).map((p, i) => ({ ...p, ...named[i] })).slice(0, 3);
  return { ...f, state: 'Playing', numberOfTurns: String(TURN - 1), players, settings: { ...(f.settings as Record<string, unknown>), PrivateMessaging: pm } };
}

// Ann holds 159 and 161; Bob's 158 borders both; 157 neutral. The plan expands into 157 and leaves Bob be.
const quiet: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
  { id: 135, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];

interface Opts {
  /** The game's groups as GameRefresh gives them (`undefined`: the list absent). */
  groups?: SyntheticGroup[];
  /** The chat GameRefresh carries (default none). */
  messages?: SyntheticMessage[];
  /** CreateGameGroup's answer (default: a message in the new group). */
  create?: Partial<ReplyFrame>;
  /** SendChat's answer (default: my message back in the group it went to). */
  send?: (group: number | null, text: string) => Partial<ReplyFrame>;
  /**
   * What GameRefresh carries once a group was created (default: `groups` plus the new group, NEW_GROUP, of me and the
   * members named, under the name sent; with `groups` absent, the creation line in that group instead).
   */
  afterCreate?: { groups?: SyntheticGroup[]; messages?: SyntheticMessage[] };
}

function server(o: Opts = {}) {
  const created: Array<Record<string, unknown>> = [];
  const sent: Array<Record<string, unknown>> = [];
  const refreshes: Array<Record<string, unknown>> = [];
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    const r = req.body;
    if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, quiet, [ANN.inGame]) };
    if (req.method === Method.GameRefresh) {
      refreshes.push({ gameId: r.int32(), chat: r.bool(), nonChat: r.bool() });
      const made = created.at(-1);
      const after: { groups?: SyntheticGroup[]; messages?: SyntheticMessage[] } | undefined = !made
        ? undefined
        : (o.afterCreate ??
          (o.groups
            ? {
                groups: [
                  ...o.groups,
                  { id: NEW_GROUP, gameId: GAME, creator: ANN.inGame, name: String(made.name), members: [ANN.inGame, ...(made.members as number[])] },
                ],
              }
            : { messages: [{ id: 899, group: NEW_GROUP, text: `Ann created the group ${String(made.name)}` }] }));
      const groups = after ? after.groups : o.groups;
      const messages = [...(o.messages ?? []), ...(after?.messages ?? [])];
      return { body: (w) => writeGameDetailsAndChat(w, messages, null, {}, groups ? { groups } : {}) };
    }
    if (req.method === Method.CreateGameGroup) {
      const gameId = r.int32();
      const name = r.string();
      const colour = r.int32();
      const members = r.bool() ? r.list((x) => x.int32()) : null;
      created.push({ gameId, name, colour, members, left: r.remaining });
      return o.create ?? { body: (w) => writeCreateGameGroupReply(w, { id: 900, from: ANN.inGame, group: NEW_GROUP, text: '' }) };
    }
    if (req.method === Method.SendChat) {
      const gameId = r.int32();
      const text = r.string() ?? '';
      const channel = r.int32();
      const recipient = r.bool() ? r.int32() : null;
      const group = r.bool() ? r.int32() : null;
      sent.push({ gameId, text, channel, recipient, group });
      if (o.send) return o.send(group, text);
      const mine: SyntheticMessage = { id: 901, from: ANN.inGame, ...(group !== null ? { group } : {}), text };
      return { body: (w) => writeSendChatReply(w, [mine]) };
    }
    throw new Error(`unexpected method ${req.method}`);
  };
  return { created, sent, refreshes, warapp };
}

async function start(o: Opts = {}, pm = true) {
  const s = server(o);
  h = await liveHarness({ feed: [game(pm)], pages: SIGNED_IN, warapp: s.warapp });
  return s;
}

const call = (args: Record<string, unknown>) => h!.call('warapp_send_chat', { game_id: GAME, message: 'a message', ...args });
async function confirmed(args: Record<string, unknown>) {
  const preview = payload(await call(args));
  expect(preview.confirmToken).toEqual(expect.any(String));
  return call({ ...args, confirmToken: preview.confirmToken });
}

describe('warapp_send_chat to a game group (several players)', () => {
  it('the description offers `to` as a list of players, one game group', async () => {
    h = await liveHarness();
    const tool = (await h.harness.client.listTools()).tools.find((t) => t.name === 'warapp_send_chat')!;
    expect(JSON.stringify(tool.inputSchema)).toMatch(/game group/);
    expect(JSON.stringify(tool.inputSchema)).toContain('group_name');
  });

  it('no group of exactly these players: the preview names each by id and says one is created; nothing is sent until confirmed', async () => {
    const s = await start({ groups: [{ id: 7, gameId: GAME, creator: ANN.inGame, name: 'Old', members: [ANN.inGame, BOB.inGame] }] });
    const preview = payload<{ preview: Record<string, unknown> }>(await call({ to: ['Bob', CAT.feed] }));
    expect(preview.preview).toMatchObject({
      channel: 'group',
      sends: `This message goes privately to players ${BOB.feed} and ${CAT.feed} only, in a game group (created first).`,
      recipients: [
        { id: Number(BOB.feed), name: expect.stringContaining('Bob') },
        { id: Number(CAT.feed), name: expect.stringContaining('Cat') },
      ],
      // The default name is the members' names, mine first.
      group: { create: true, name: expect.stringContaining('Ann, Bob and Cat') },
      groupNote: expect.stringMatching(/one is created first.*UNVERIFIED live/),
      nameNote: expect.stringMatching(/cannot rename or delete a game group.*members see its name.*choose the name now/),
    });
    // The chat read first (the read warapp_get_chat makes); it carried the groups, so no details read.
    expect(s.refreshes).toEqual([{ gameId: GAME, chat: true, nonChat: false }]);
    expect(s.created).toEqual([]);
    expect(s.sent).toEqual([]);
  });

  it('confirmed: creates the group (my id left out: the client adds the creator), reads its id from the chat, sends to it', async () => {
    const s = await start({ groups: [] });
    const p = payload<Record<string, unknown>>(await confirmed({ to: ['Bob', 'Cat'], group_name: 'Talks' }));
    expect(s.created).toEqual([{ gameId: GAME, name: 'Talks', colour: GAME_GROUP_COLOUR, members: [BOB.inGame, CAT.inGame], left: 0 }]);
    // The plan's chat read (once per call: preview and confirm), then the chat read after the creation.
    expect(s.refreshes).toEqual([
      { gameId: GAME, chat: true, nonChat: false },
      { gameId: GAME, chat: true, nonChat: false },
      { gameId: GAME, chat: true, nonChat: false },
    ]);
    expect(s.sent).toEqual([{ gameId: GAME, text: 'a message', channel: -1, recipient: null, group: NEW_GROUP }]);
    expect(p).toMatchObject({
      status: 'sent',
      outcome: 'confirmed',
      channel: 'group',
      to: [{ id: Number(BOB.feed) }, { id: Number(CAT.feed) }],
      group: { id: NEW_GROUP, created: true, name: expect.stringContaining('Talks'), idFrom: 'chat' },
    });
    expect(p.warning).toBeUndefined();
  });

  it('the default name goes out raw: the members\' names, mine first', async () => {
    const s = await start({ groups: [] });
    await confirmed({ to: ['Cat', 'Bob'] });
    expect(s.created).toEqual([expect.objectContaining({ name: 'Ann, Cat and Bob' })]);
  });

  it("the reply names another id than the chat (live 2026-11-30): the chat's id wins, and the result names both", async () => {
    const s = await start({ groups: [], create: { body: (w) => writeCreateGameGroupReply(w, { id: 900, from: ANN.inGame, group: 999, text: '' }) } });
    const p = payload<Record<string, unknown>>(await confirmed({ to: ['Bob', 'Cat'], group_name: 'Talks' }));
    expect(s.sent).toEqual([expect.objectContaining({ group: NEW_GROUP })]);
    expect(p).toMatchObject({ outcome: 'confirmed', group: { id: NEW_GROUP, created: true, idFrom: 'chat', replyId: 999 } });
    expect(p.warning).toMatch(new RegExp(`reply named group 999.*chat shows group ${NEW_GROUP}`));
  });

  it('the groups list absent: the creation line (no sender, in a group, naming it) gives the id', async () => {
    const s = await start({
      create: { body: (w) => w.bool(false) },
      afterCreate: {
        messages: [
          { id: 880, group: 12, text: 'Ann created the group Other' },
          { id: 881, from: BOB.inGame, group: 13, text: 'Talks soon' },
          { id: 882, group: 66, text: 'Ann created the group Talks' },
        ],
      },
    });
    const p = payload<Record<string, unknown>>(await confirmed({ to: ['Bob', 'Cat'], group_name: 'Talks' }));
    expect(s.sent).toEqual([expect.objectContaining({ group: 66 })]);
    expect(p).toMatchObject({ group: { id: 66, created: true, idFrom: 'chat' } });
  });

  it("#682: an older group's creation line with the same name is never taken for the new group's (the new group's id is the game's highest)", async () => {
    // The new group's line is missing from the read; an older "Talks" (group 20) of other players is there, and so is
    // a newer group (30) than it: the older line is not the newest group, so the reply's id (NEW_GROUP) is used.
    const s = await start({
      afterCreate: {
        messages: [
          { id: 880, group: 20, text: 'Ann created the group Talks' },
          { id: 881, group: 30, text: 'Ann created the group Other' },
        ],
      },
    });
    const p = payload<Record<string, unknown>>(await confirmed({ to: ['Bob', 'Cat'], group_name: 'Talks' }));
    expect(s.sent).toEqual([expect.objectContaining({ group: NEW_GROUP })]);
    expect(p).toMatchObject({ group: { id: NEW_GROUP, idFrom: 'reply' } });
  });

  it("#682: a creation line whose group is below the reply's id is not the new group's", async () => {
    const s = await start({ afterCreate: { messages: [{ id: 880, group: NEW_GROUP - 1, text: 'Ann created the group Talks' }] } });
    await confirmed({ to: ['Bob', 'Cat'], group_name: 'Talks' });
    expect(s.sent).toEqual([expect.objectContaining({ group: NEW_GROUP })]);
  });

  it("the chat does not show the group: the reply's id is used, and the result says so", async () => {
    const s = await start({ groups: [], afterCreate: { groups: [] } });
    const p = payload<Record<string, unknown>>(await confirmed({ to: ['Bob', 'Cat'] }));
    expect(s.sent).toEqual([expect.objectContaining({ group: NEW_GROUP })]);
    expect(p).toMatchObject({ group: { id: NEW_GROUP, created: true, idFrom: 'reply' } });
    expect(p.warning).toMatch(/chat read did not show the new group/);
  });

  it('a group of exactly me and these players is reused (the newest), never one with others in it or of another game', async () => {
    const s = await start({
      groups: [
        { id: 30, gameId: GAME, creator: BOB.inGame, name: 'Ours', members: [BOB.inGame, ANN.inGame, CAT.inGame] },
        { id: 31, gameId: GAME, creator: CAT.inGame, name: 'Ours too', members: [CAT.inGame, BOB.inGame, ANN.inGame] },
        { id: 40, gameId: GAME, creator: ANN.inGame, name: 'Bigger', members: [ANN.inGame, BOB.inGame, CAT.inGame, 999] },
        { id: 41, gameId: 99, creator: ANN.inGame, name: 'Elsewhere', members: [ANN.inGame, BOB.inGame, CAT.inGame] },
      ],
    });
    const preview = payload<{ preview: Record<string, unknown> }>(await call({ to: ['Cat', 'Bob'] }));
    expect(preview.preview).toMatchObject({ group: { id: 31, reused: true }, groupNote: expect.stringMatching(/group 31 holds exactly you/) });
    const p = payload<Record<string, unknown>>(await confirmed({ to: ['Cat', 'Bob'] }));
    expect(s.created).toEqual([]);
    expect(s.sent).toEqual([{ gameId: GAME, text: 'a message', channel: -1, recipient: null, group: 31 }]);
    expect(p).toMatchObject({ outcome: 'confirmed', group: { id: 31, created: false } });
  });

  it("the groups unreadable: the preview says so and a group is created", async () => {
    const s = await start();
    const preview = payload<{ preview: Record<string, unknown> }>(await call({ to: ['Bob', 'Cat'] }));
    expect(preview.preview).toMatchObject({ group: { create: true }, groupNote: expect.stringMatching(/could not be read/) });
    // Neither the chat read nor the details read carried them.
    expect(s.refreshes).toEqual([
      { gameId: GAME, chat: true, nonChat: false },
      { gameId: GAME, chat: false, nonChat: true },
    ]);
    await confirmed({ to: ['Bob', 'Cat'] });
    expect(s.created).toHaveLength(1);
    expect(s.sent).toHaveLength(1);
  });

  it('`group_id`: sends into that group, no group read and none created; the preview names it', async () => {
    const s = await start({ groups: [] });
    const preview = payload<{ preview: Record<string, unknown> }>(await call({ to: ['Bob', 'Cat'], group_id: 77 }));
    expect(preview.preview).toMatchObject({ group: { id: 77, given: true }, groupNote: expect.stringMatching(/group 77.*war\.app refuses/) });
    const p = payload<Record<string, unknown>>(await confirmed({ to: ['Bob', 'Cat'], group_id: 77 }));
    expect(s.refreshes).toEqual([]);
    expect(s.created).toEqual([]);
    expect(s.sent).toEqual([{ gameId: GAME, text: 'a message', channel: -1, recipient: null, group: 77 }]);
    expect(p).toMatchObject({ outcome: 'confirmed', group: { id: 77, created: false } });
  });

  it('`group_id` without a list of players in `to`, or with `group_name`: refused before any request', async () => {
    const s = await start({ groups: [] });
    for (const [args, why] of [
      [{ to: 'Bob', group_id: 77 }, /`group_id` names a game group/],
      [{ group_id: 77 }, /`group_id` names a game group/],
      [{ to: ['Bob', 'Cat'], group_id: 77, group_name: 'Talks' }, /`group_name` is for a group this call creates/],
    ] as const) {
      const res = await call(args);
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatch(why);
    }
    expect([s.refreshes, s.created, s.sent]).toEqual([[], [], []]);
  });

  it('live 2026-11-30: war.app refuses a message to a group just created (752) for a while, so the message is retried and goes through', async () => {
    let refusals = 2;
    const s = await start({
      groups: [],
      send: (group, text) =>
        refusals-- > 0
          ? { error: { code: 752, message: 'NotInGameGroup' } }
          : { body: (w) => writeSendChatReply(w, [{ id: 901, from: ANN.inGame, group: group!, text }]) },
    });
    const p = payload<Record<string, unknown>>(await confirmed({ to: ['Bob', 'Cat'] }));
    expect(p).toMatchObject({ outcome: 'confirmed', group: { created: true }, retriedAfterCreate: 2 });
    expect(s.sent).toHaveLength(3);
  });

  it('a message to a group given by id is never retried on 752', async () => {
    const s = await start({ groups: [], send: () => ({ error: { code: 752, message: 'NotInGameGroup' } }) });
    expect((await confirmed({ to: ['Bob', 'Cat'], group_id: 77 })).isError).toBe(true);
    expect(s.sent).toHaveLength(1);
  });

  it('the message refused after the group was created: the error names the group, says it exists and that nothing was sent', async () => {
    const s = await start({ groups: [], send: () => ({ error: { code: 752, message: 'NotInGameGroup' } }) });
    const res = await confirmed({ to: ['Bob', 'Cat'] });
    expect(res.isError).toBe(true);
    // Tried once, then once per retry delay.
    expect(s.sent).toHaveLength(4);
    expect(textOf(res)).toMatch(
      new RegExp(`war.app refused the message to game group ${NEW_GROUP} \\(you are not in that group; war.app error 752\\)\\. The group was created and stays.*nothing was sent`),
    );
    expect(s.created).toHaveLength(1);
  });

  it('the message refused in a group given by id: the error names it, no group was created', async () => {
    await start({ groups: [], send: () => ({ error: { code: 752, message: 'NotInGameGroup' } }) });
    const res = await confirmed({ to: ['Bob', 'Cat'], group_id: 77 });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/war.app refused the message to game group 77 \(you are not in that group; war.app error 752\): nothing was sent/);
  });

  it('warapp_get_chat names each group message\'s group', async () => {
    await start({ groups: [], messages: [{ id: 3, from: BOB.inGame, group: 77, text: 'hi all' }] });
    const res = payload<{ messages: Array<Record<string, unknown>> }>(await h!.call('warapp_get_chat', { game_id: GAME }));
    expect(res.messages).toEqual([expect.objectContaining({ channel: 'unknown', group: 77 })]);
  });

  it('my message not in the reply on that group: unconfirmed', async () => {
    await start({ groups: [], send: (_g, text) => ({ body: (w) => writeSendChatReply(w, [{ id: 5, from: ANN.inGame, group: 12, text }]) }) });
    expect(payload(await confirmed({ to: ['Bob', 'Cat'] }))).toMatchObject({ outcome: 'unconfirmed', group: { id: NEW_GROUP, created: true } });
  });

  it('a list of one player with `group_name` (or `group_id`) is a game group of me and that player', async () => {
    const s = await start({ groups: [] });
    const preview = payload<{ preview: Record<string, unknown> }>(await call({ to: ['Bob'], group_name: 'Talks' }));
    expect(preview.preview).toMatchObject({ channel: 'group', recipients: [{ id: Number(BOB.feed) }] });
    const p = payload<Record<string, unknown>>(await confirmed({ to: ['Bob'], group_name: 'Talks' }));
    expect(s.created).toEqual([expect.objectContaining({ name: 'Talks', members: [BOB.inGame] })]);
    expect(s.sent).toEqual([expect.objectContaining({ recipient: null, group: expect.any(Number) })]);
    expect(p).toMatchObject({ channel: 'group', group: { created: true } });
    await confirmed({ to: ['Bob'], group_id: 77 });
    expect(s.sent.at(-1)).toMatchObject({ recipient: null, group: 77 });
  });

  it('a list of one player is an ordinary private message', async () => {
    const s = await start();
    const p = payload<Record<string, unknown>>(await confirmed({ to: ['Bob'] }));
    expect(p).toMatchObject({ channel: 'private' });
    expect(s.refreshes).toEqual([]);
    expect(s.sent).toEqual([{ gameId: GAME, text: 'a message', channel: -1, recipient: BOB.inGame, group: null }]);
  });

  describe('refused before any request to war.app', () => {
    const refused = async (args: Record<string, unknown>, why: RegExp, pm = true) => {
      const s = await start({ groups: [] }, pm);
      const res = await call(args);
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatch(why);
      expect([s.refreshes, s.created, s.sent]).toEqual([[], [], []]);
      await h!.harness.close();
      h = undefined;
    };

    it('me in the list, a player twice, an unknown player, a blank list, the team channel, a name without a list, private messaging off', async () => {
      await refused({ to: ['Bob', 'Ann'] }, /is you: list only the other players/);
      await refused({ to: ['Bob', BOB.feed] }, new RegExp(`Player ${BOB.feed} is named twice`));
      await refused({ to: ['Bob', 'Zed'] }, /Zed/);
      await refused({ to: [' '] }, /lists no player/);
      await refused({ to: ['Bob', 'Cat'], channel: 'team' }, /cannot also go to the team channel/);
      await refused({ to: 'Bob', group_name: 'Talks' }, /`group_name` names a game group/);
      await refused({ to: ['Bob', 'Cat'] }, /turns private messaging off/, false);
    });
  });

  describe('the group cannot be made', () => {
    it("war.app refuses it (a player blocked me): nothing was sent, in the client's words", async () => {
      const s = await start({ groups: [], create: { error: { code: 227, message: 'Blocked' } } });
      const res = await confirmed({ to: ['Bob', 'Cat'] });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatch(/refused to create the game group \(a player in it has blocked you; war.app error 227\): nothing was sent/);
      expect(s.sent).toEqual([]);
    });

    it('neither its reply nor the chat names the group: unknown, and the message is NOT sent', async () => {
      const s = await start({ groups: [], create: { body: (w) => w.bool(false) }, afterCreate: { groups: [] } });
      const p = payload<Record<string, unknown>>(await confirmed({ to: ['Bob', 'Cat'] }));
      expect(p).toMatchObject({
        status: 'unknown',
        outcome: 'unknown',
        group: { id: null, created: 'unknown' },
        warning: expect.stringMatching(/a group may now exist.*message was NOT sent.*warapp_get_chat.*group_id/),
      });
      expect(s.created).toHaveLength(1);
      expect(s.sent).toEqual([]);
    });

    it('with commitments: the result says none were recorded because the message was not sent (as an unconfirmed send does)', async () => {
      const s = await start({ groups: [], create: { body: (w) => w.bool(false) }, afterCreate: { groups: [] } });
      const commitments = [{ kind: 'propose', player: 'Bob', notice_turns: 1 }];
      const p = payload<Record<string, unknown>>(await confirmed({ to: ['Bob', 'Cat'], commitments }));
      expect(p).toMatchObject({ outcome: 'unknown', commitments: { recorded: [], why: expect.stringMatching(/NOT sent.*nothing to record/) } });
      expect(s.sent).toEqual([]);
      expect(await readLedger(h!.dataDir, GAME, Number(ANN.feed))).toBeUndefined();
    });
  });

  it('commitments: a truce proposed to each member (notice 1 turn) is carried and recorded per player', async () => {
    const s = await start({ groups: [] });
    const commitments = [
      { kind: 'propose', player: 'Bob', notice_turns: 1 },
      { kind: 'propose', player: 'Cat', notice_turns: 1 },
    ];
    const p = payload<{ outcome: string; commitments: { recorded: Array<{ kind: string; id: string }> } }>(
      await confirmed({ to: ['Bob', 'Cat'], commitments }),
    );
    expect(p.outcome).toBe('confirmed');
    expect(p.commitments.recorded.map((r) => r.kind)).toEqual(['propose', 'propose']);
    expect(s.sent).toHaveLength(1);
    const l = await readLedger(h!.dataDir, GAME, Number(ANN.feed));
    expect(l?.agreements.map((a) => [a.with, a.terms.noticeTurns, a.status])).toEqual([
      [Number(BOB.feed), 1, 'proposed-by-me'],
      [Number(CAT.feed), 1, 'proposed-by-me'],
    ]);
  });

  it('commitments: a propose to a player outside the group is refused, nothing sent', async () => {
    // Four seats: Dee is not in the group.
    const s = server({ groups: [] });
    const g = game();
    const f = lobbyFixture();
    const dee = { ...(f.players as Array<Record<string, string>>)[3]!, id: '4434567822', name: 'Dee' };
    h = await liveHarness({ feed: [{ ...g, players: [...g.players, dee] }], pages: SIGNED_IN, warapp: s.warapp });
    const res = await call({ to: ['Bob', 'Cat'], commitments: [{ kind: 'propose', player: 'Dee' }] });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(new RegExp(`goes to a group of players ${BOB.feed} and ${CAT.feed}, so player 4434567822, the truce's partner, would never read it`));
    expect(s.sent).toEqual([]);
  });
});

describe('warapp_send_chat disclosure warnings (#833)', () => {
  // Four seats: Dee is no member of the group of Bob and Cat.
  const DEE = { feed: '4434567822', inGame: 345678 };
  async function startWithDee(o: Opts = {}) {
    const s = server(o);
    const g = game();
    const f = lobbyFixture();
    const dee = { ...(f.players as Array<Record<string, string>>)[3]!, id: DEE.feed, name: 'Dee' };
    h = await liveHarness({ feed: [{ ...g, players: [...g.players, dee] }], pages: SIGNED_IN, warapp: s.warapp });
    return s;
  }
  const truceWithDee = (o: Partial<Agreement> = {}): Agreement => ({
    ...newAgreement('a1', Number(DEE.feed), 'agreed', 2, { scope: 'all', noticeTurns: 1 }),
    ...o,
  });
  const seed = async (a: Agreement) =>
    expect(await writeLedger(h!.dataDir, { ...emptyLedger(GAME, Number(ANN.feed)), agreements: [a] })).toBe(true);
  const MESSAGE = "Let's both push east next turn. I'll keep my truce with Dee so my flank is safe.";
  const bobAndCat = [Number(BOB.feed), Number(CAT.feed)].sort((a, b) => a - b);

  it("the live case: a group message to two allies naming a private truce's partner warns first, by id; the send still goes", async () => {
    const s = await startWithDee({ groups: [] });
    await seed(truceWithDee());
    const first = payload<{ preview: Record<string, unknown>; confirmToken: string }>(await call({ to: ['Bob', 'Cat'], message: MESSAGE }));
    // The warnings lead the preview's own fields and the summary.
    expect(String(first.preview.action)).toMatch(/^WARNING, 1 possible disclosure/);
    const own = Object.keys(first.preview).filter((k) => k !== 'action' && k !== 'willSend');
    expect(own[0]).toBe('disclosures');
    expect(first.preview.disclosures).toMatchObject({
      count: 1,
      items: [{ kind: 'agreement', agreement: 'a1', players: [Number(DEE.feed)], unaware: bobAndCat, dealWords: true }],
    });
    const item = (first.preview.disclosures as { items: Array<{ warning: string }> }).items[0]!;
    expect(item.warning).toContain(DEE.feed);
    expect(item.warning).not.toContain('Dee');
    // Warnings only: the confirm gate is unchanged and the message goes out once confirmed.
    const p = payload<Record<string, unknown>>(await call({ to: ['Bob', 'Cat'], message: MESSAGE, confirmToken: first.confirmToken }));
    expect(p).toMatchObject({ status: 'sent', outcome: 'confirmed' });
    expect(s.sent).toHaveLength(1);
  });

  it('#837 item 5: a name alone ("gg dee") is a low-weight note, not a WARNING; the gate is unchanged', async () => {
    const s = await startWithDee({ groups: [] });
    await seed(truceWithDee());
    const first = payload<{ preview: Record<string, unknown>; confirmToken: string }>(await call({ to: ['Bob', 'Cat'], message: 'gg dee' }));
    expect(String(first.preview.action)).toMatch(/^Note, 1 low-weight possible disclosure/);
    expect(first.preview.disclosures).toMatchObject({ count: 1, lowWeight: 1, items: [{ kind: 'agreement', level: 'low' }] });
    const p = payload<Record<string, unknown>>(await call({ to: ['Bob', 'Cat'], message: 'gg dee', confirmToken: first.confirmToken }));
    expect(p).toMatchObject({ status: 'sent' });
    expect(s.sent).toHaveLength(1);
  });

  it('#849 item 3: an attack with a turn but no target ("I will attack next turn") is a low-weight note; the gate is unchanged', async () => {
    const s = await startWithDee({ groups: [] });
    const first = payload<{ preview: Record<string, unknown>; confirmToken: string }>(await call({ to: ['Bob', 'Cat'], message: 'I will attack next turn' }));
    expect(String(first.preview.action)).toMatch(/^Note, 1 low-weight possible disclosure/);
    expect(first.preview.disclosures).toMatchObject({ count: 1, lowWeight: 1, items: [{ kind: 'plans', level: 'low', concern: 'no-target' }] });
    const p = payload<Record<string, unknown>>(await call({ to: ['Bob', 'Cat'], message: 'I will attack next turn', confirmToken: first.confirmToken }));
    expect(p).toMatchObject({ status: 'sent' });
    expect(s.sent).toHaveLength(1);
  });

  it('no warning when the recipients are recorded as knowing it (knownTo), and none for a message that names nothing', async () => {
    await startWithDee({ groups: [] });
    await seed(truceWithDee({ knownTo: bobAndCat }));
    const known = payload<{ preview: Record<string, unknown> }>(await call({ to: ['Bob', 'Cat'], message: MESSAGE }));
    expect(known.preview.disclosures).toBeUndefined();
    expect(String(known.preview.action)).not.toMatch(/WARNING/);
    await seed(truceWithDee());
    const plain = payload<{ preview: Record<string, unknown> }>(await call({ to: ['Bob', 'Cat'], message: 'a message' }));
    expect(plain.preview.disclosures).toBeUndefined();
  });

  it("repeats a private message from another player that the group's members did not read: a quote warning, its words delimited", async () => {
    const said = 'meet me at the river crossing on turn nine and we split the gold';
    await startWithDee({ groups: [], messages: [{ id: 700, from: DEE.inGame, privateTo: ANN.inGame, text: said }] });
    const res = payload<{ preview: Record<string, unknown> }>(
      await call({ to: ['Bob', 'Cat'], message: 'Heads up: meet me at the river crossing on turn nine is their plan' }),
    );
    expect(res.preview.disclosures).toMatchObject({ items: [{ kind: 'quote', from: Number(DEE.feed), excerpt: expect.stringContaining('river crossing') }] });
    const q = (res.preview.disclosures as { items: Array<{ excerpt: string }> }).items[0]!;
    expect(q.excerpt).toMatch(/^⟦.*⟧$/u);
  });

  it('a private message of six words or more reads the chat once itself; a scoped truce has the map read so a covered territory is named', async () => {
    const s = await startWithDee({ messages: [{ id: 701, from: CAT.inGame, channel: 4, text: 'our team holds the line at the river until turn nine' }] });
    await seed({ ...newAgreement('a2', Number(CAT.feed), 'agreed', 2, { scope: { territories: [159] }, noticeTurns: 1 }) });
    const res = payload<{ preview: Record<string, unknown> }>(await call({ to: 'Bob', message: 'I will stay out of Hornwood for now, nothing more to say' }));
    expect(res.preview.disclosures).toMatchObject({ items: [{ kind: 'agreement', agreement: 'a2', territories: [159], players: [], unaware: [Number(BOB.feed)] }] });
    expect(s.refreshes).toEqual([{ gameId: GAME, chat: true, nonChat: false }]);
    // A short message reads no chat.
    await call({ to: 'Bob', message: 'hi there' });
    expect(s.refreshes).toHaveLength(1);
  });

  it("a propose sent to a group widens the new truce's knownTo to the other members", async () => {
    await start({ groups: [] });
    await confirmed({ to: ['Bob', 'Cat'], commitments: [{ kind: 'propose', player: 'Bob', notice_turns: 1 }] });
    const l = await readLedger(h!.dataDir, GAME, Number(ANN.feed));
    expect(l?.agreements).toEqual([expect.objectContaining({ with: Number(BOB.feed), knownTo: [Number(CAT.feed)] })]);
  });
});

describe('warapp_send_chat commitments on an n-way truce (#685)', () => {
  const sorted = (...ids: string[]) => ids.map(Number).sort((a, b) => a - b);
  const seed = async (pact: Partial<Agreement>) => {
    const p: Agreement = {
      ...newAgreement('p1', sorted(BOB.feed, CAT.feed)[0]!, 'agreed', 2, { scope: 'all', noticeTurns: 1 }),
      parties: sorted(ANN.feed, BOB.feed, CAT.feed),
      source: 'ledger',
      ...pact,
    };
    expect(await writeLedger(h!.dataDir, { ...emptyLedger(GAME, Number(ANN.feed)), pacts: [p] })).toBe(true);
  };

  it('propose with `players`: one pact with me in it, recorded once the group message is confirmed', async () => {
    const s = await start({ groups: [] });
    const commitments = [{ kind: 'propose', players: ['Bob', 'Cat'], notice_turns: 1 }];
    const preview = payload<{ preview: { commitments: { carried: Array<{ carried: string }> } } }>(await call({ to: ['Bob', 'Cat'], commitments }));
    expect(preview.preview.commitments.carried[0]!.carried).toMatch(/^pact p1 with players \d+ and \d+ \(proposed-by-me\)/);
    expect(s.sent).toEqual([]);
    const p = payload<{ outcome: string; commitments: { recorded: Array<{ kind: string; agreement?: { id: string; status: string } }> } }>(
      await confirmed({ to: ['Bob', 'Cat'], commitments }),
    );
    expect(p.outcome).toBe('confirmed');
    expect(p.commitments.recorded).toEqual([expect.objectContaining({ kind: 'propose', agreement: expect.objectContaining({ id: 'p1', status: 'proposed-by-me' }) })]);
    const l = await readLedger(h!.dataDir, GAME, Number(ANN.feed));
    expect(l?.agreements).toEqual([]);
    expect(l?.pacts).toEqual([expect.objectContaining({ id: 'p1', parties: sorted(ANN.feed, BOB.feed, CAT.feed), source: 'ledger', status: 'proposed-by-me' })]);
    expect(l?.commitments).toEqual([expect.objectContaining({ kind: 'propose', agreement: 'p1', parties: sorted(BOB.feed, CAT.feed) })]);
  });

  it('every party must read it: a group without one of them is refused, nothing sent; `player` and `players` together too', async () => {
    const s = await start({ groups: [] });
    const res = await call({ to: ['Bob'], group_name: 'two of us', commitments: [{ kind: 'propose', players: ['Bob', 'Cat'] }] });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(new RegExp(`player ${CAT.feed}, a party to the truce, would never read it`));
    const both = await call({ to: ['Bob', 'Cat'], commitments: [{ kind: 'propose', player: 'Bob', players: ['Bob', 'Cat'] }] });
    expect(textOf(both)).toMatch(/names `player` .* or `players` .*one of them/);
    expect(s.sent).toEqual([]);
  });

  it('accept a recorded pact proposal by its id', async () => {
    await start({ groups: [] });
    await seed({ status: 'proposed-by-them' });
    const p = payload<{ outcome: string }>(await confirmed({ to: ['Bob', 'Cat'], commitments: [{ kind: 'accept', agreement: 'p1' }] }));
    expect(p.outcome).toBe('confirmed');
    expect((await readLedger(h!.dataDir, GAME, Number(ANN.feed)))?.pacts?.[0]).toMatchObject({ id: 'p1', status: 'agreed' });
  });

  it("notice on a pact of three needs `rest` (the owner's choice); with it, my notice is recorded", async () => {
    const s = await start({ groups: [] });
    await seed({});
    const res = await call({ to: ['Bob', 'Cat'], commitments: [{ kind: 'notice', agreement: 'p1' }] });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/needs `rest`.*Ask the owner/);
    expect(s.sent).toEqual([]);
    const p = payload<{ outcome: string }>(
      await confirmed({ to: ['Bob', 'Cat'], commitments: [{ kind: 'notice', agreement: 'p1', rest: 'end', ends_turn: TURN + 1 }] }),
    );
    expect(p.outcome).toBe('confirmed');
    const l = await readLedger(h!.dataDir, GAME, Number(ANN.feed));
    expect(l?.pacts?.[0]?.notices).toEqual([{ player: Number(ANN.feed), turn: TURN, rest: 'end' }]);
    expect(l?.commitments).toEqual([expect.objectContaining({ kind: 'notice', agreement: 'p1', endsTurn: TURN + 1, parties: sorted(BOB.feed, CAT.feed) })]);
  });
});

describe('warapp_send_chat is confirmed by token, never by an elicitation prompt (live 2026-11-30)', () => {
  it('a client that declares elicitation gets the preview and a confirmToken, is never prompted, and nothing is sent until the token comes back', async () => {
    const s = server({ groups: [] });
    const asked: string[] = [];
    h = await liveHarness({
      feed: [game()],
      pages: SIGNED_IN,
      warapp: s.warapp,
      elicitation: (req) => {
        asked.push(JSON.stringify(req));
        return { action: 'accept', content: { confirmed: true } };
      },
    });
    const first = payload<Record<string, unknown>>(await call({ to: ['Bob', 'Cat'] }));
    expect(first).toMatchObject({ status: 'confirmation-required', confirmToken: expect.any(String) });
    expect(asked).toEqual([]);
    expect([s.created, s.sent]).toEqual([[], []]);
    const p = payload<Record<string, unknown>>(await call({ to: ['Bob', 'Cat'], confirmToken: first.confirmToken }));
    expect(p).toMatchObject({ status: 'sent', outcome: 'confirmed' });
    expect(asked).toEqual([]);
    expect(s.sent).toHaveLength(1);
  });
});

describe('defaultGroupName', () => {
  it('names the members, the first (me) first', () => {
    expect(defaultGroupName(['Ann', 'Bob'])).toBe('Ann and Bob');
    expect(defaultGroupName(['Ann', 'Bob', 'Cat'])).toBe('Ann, Bob and Cat');
  });

  it('over 50 characters: as many names as fit, then "and N more"; still too long, cut to 49 and an ellipsis', () => {
    const long = ['Annabelle Longname', 'Bob Longername', 'Cat Longestname', 'Dee', 'Eve'];
    expect(defaultGroupName(long)).toBe('Annabelle Longname, Bob Longername and 3 more');
    const huge = ['A'.repeat(60), 'Bob'];
    const name = defaultGroupName(huge);
    expect(name).toHaveLength(50);
    expect(name).toBe(`${'A'.repeat(49)}…`);
  });

  it('strips control characters; with fewer than two names left, the fallback', () => {
    expect(defaultGroupName(['An\u0007n', 'B\nob'])).toBe('Ann and Bob');
    expect(defaultGroupName(['Ann', '\u0000 '])).toBe(DEFAULT_GROUP_NAME);
    expect(defaultGroupName([])).toBe(DEFAULT_GROUP_NAME);
  });
});
