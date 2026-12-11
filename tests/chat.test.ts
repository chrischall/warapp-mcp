import { describe, expect, it } from 'vitest';
import { chatViewMarks, feedChatLines, fillFromFeed, readCreateGameGroupReply, readGameGroups, readGameRefreshChat, readGameRefreshChatOrWhy, readSendChatReply, type ChatLine } from '../src/chat.js';
import { Reader, Writer } from '../src/protocol/codec.js';
import { WarappBundle } from '../src/protocol/bundle.js';
import {
  CHAT_BUNDLE,
  writeCreateGameGroupReply,
  writeGameDetailsAndChat,
  writeSendChatReply,
  type SyntheticGroup,
  type SyntheticMessage,
} from './protocol/chat-bundle.js';

const bundle = new WarappBundle(CHAT_BUNDLE, 'test');
const bytes = (write: (w: Writer) => void) => {
  const w = new Writer();
  write(w);
  return new Reader(w.bytes());
};

const ANN = 123456;
const BOB = 765432;
const at = (min: number) => new Date(Date.UTC(2026, 10, 1, 10, min));

describe('readGameRefreshChat', () => {
  it('reads each message: sender, text, time, turn, and its channel', () => {
    const messages: SyntheticMessage[] = [
      { id: 3, date: at(3), from: BOB, text: 'team plan', channel: 4, turn: 2 },
      { id: 1, date: at(1), from: ANN, text: 'gl hf', turn: 1 },
      { id: 2, date: at(2), from: BOB, text: 'psst', privateTo: ANN, turn: 1 },
      { id: 4, date: at(4), text: 'Bob was booted' },
      { id: 5, date: at(5), from: ANN, group: 9, text: 'group line' },
    ];
    const lines = readGameRefreshChat(bundle, bytes((w) => writeGameDetailsAndChat(w, messages)));
    // Oldest first, whatever order war.app sent them in.
    expect(lines).toEqual([
      { id: '1', sender: ANN, text: 'gl hf', time: at(1).toISOString(), timeMs: at(1).getTime(), turn: 1, channel: 'public' },
      { id: '2', sender: BOB, text: 'psst', time: at(2).toISOString(), timeMs: at(2).getTime(), turn: 1, channel: 'private', to: ANN },
      { id: '3', sender: BOB, text: 'team plan', time: at(3).toISOString(), timeMs: at(3).getTime(), turn: 2, channel: 'team', team: 4 },
      { id: '4', sender: null, text: 'Bob was booted', time: at(4).toISOString(), timeMs: at(4).getTime(), turn: null, channel: 'public' },
      { id: '5', sender: ANN, text: 'group line', time: at(5).toISOString(), timeMs: at(5).getTime(), turn: null, channel: 'unknown', group: 9 },
    ]);
  });

  it("reads 243's message layout: the shared images and the reactions, reported beside the text (#634)", () => {
    const lines = readGameRefreshChat(
      bundle,
      bytes((w) =>
        writeGameDetailsAndChat(w, [
          {
            id: 7,
            date: at(7),
            from: BOB,
            text: 'look',
            images: ['img-1', 'img-2'],
            reactions: [
              { by: ANN, name: 'Ann', type: 2 },
              { by: 99, name: null, type: 0 },
            ],
            channel: 4,
            turn: 3,
          },
          { id: 8, date: at(8), from: ANN, text: 'nice', images: [], reactions: [], turn: 3 },
        ]),
      ),
    );
    expect(lines).toEqual([
      {
        id: '7',
        sender: BOB,
        text: 'look',
        time: at(7).toISOString(),
        timeMs: at(7).getTime(),
        turn: 3,
        channel: 'team',
        team: 4,
        images: ['img-1', 'img-2'],
        reactions: [
          { by: ANN, name: 'Ann', type: 'heart' },
          { by: 99, name: null, type: 'thumbs-up' },
        ],
      },
      // Empty lists are no field at all.
      { id: '8', sender: ANN, text: 'nice', time: at(8).toISOString(), timeMs: at(8).getTime(), turn: 3, channel: 'public' },
    ]);
  });

  it('names every reaction kind, and an unknown kind by its code', () => {
    const lines = readGameRefreshChat(
      bundle,
      bytes((w) =>
        writeGameDetailsAndChat(w, [
          { id: 1, date: at(1), from: BOB, text: 'x', reactions: [0, 1, 2, 3, 4, 9].map((type) => ({ by: ANN, name: 'Ann', type })) },
        ]),
      ),
    );
    expect(lines?.[0]?.reactions?.map((r) => [r.type, r.code])).toEqual([
      ['thumbs-up', undefined],
      ['thumbs-down', undefined],
      ['heart', undefined],
      ['laugh', undefined],
      ['angry', undefined],
      ['unknown', 9],
    ]);
  });

  it("the details' reactions dict replaces a message's own reactions, as the client shows them", () => {
    const reactions = new Map([
      [7, [{ by: ANN, name: 'Ann', type: 3 }]],
      [8, []],
      [42, [{ by: ANN, name: 'Ann', type: 1 }]],
    ]);
    const lines = readGameRefreshChat(
      bundle,
      bytes((w) =>
        writeGameDetailsAndChat(
          w,
          [
            { id: 7, date: at(7), from: BOB, text: 'a', reactions: [{ by: BOB, name: 'Bob', type: 0 }] },
            { id: 8, date: at(8), from: BOB, text: 'b', reactions: [{ by: BOB, name: 'Bob', type: 0 }] },
            { id: 9, date: at(9), from: BOB, text: 'c', reactions: [{ by: BOB, name: 'Bob', type: 4 }] },
          ],
          null,
          {},
          { reactions },
        ),
      ),
    );
    expect(lines?.map((l) => l.reactions)).toEqual([[{ by: ANN, name: 'Ann', type: 'laugh' }], undefined, [{ by: BOB, name: 'Bob', type: 'angry' }]]);
  });

  it("a reaction in another shape drops that message's reactions, never the chat", () => {
    const odd = new WarappBundle(CHAT_BUNDLE.replace('e.x0=P.Ya(a);e.x1=P.wc(a);', 'e.x0=P.wc(a);e.x1=P.wc(a);'), 'odd');
    const lines = readGameRefreshChat(
      odd,
      bytes((w) => {
        // The odd reader takes a string where the reactor id was: write one, so the bytes still line up.
        w.bool(true).bool(true).list([1], (ww) => {
          ww.bool(true).date(at(1)).bool(true).int32(BOB).bool(false).bool(false).string('1').bool(false).string('x');
          ww.bool(true).list([1], (x) => x.bool(true).string('77').string('Ann').u8(2));
          ww.int32(-1).bool(false).bool(false).bool(false);
        });
        w.bool(false).string('0').bool(false).bool(false).bool(false).bool(false);
      }),
    );
    expect(lines).toEqual([
      { id: '1', sender: BOB, text: 'x', time: at(1).toISOString(), timeMs: at(1).getTime(), turn: null, channel: 'public', reactionsUnread: true },
    ]);
  });

  it('the SendChat and history replies carry images and reactions too', () => {
    const lines = readSendChatReply(
      bundle,
      bytes((w) => writeSendChatReply(w, [{ id: 3, date: at(3), from: ANN, text: 'pic', images: ['k'], reactions: [{ by: BOB, name: 'Bob', type: 2 }] }])),
    );
    expect(lines?.[0]).toMatchObject({ images: ['k'], reactions: [{ by: BOB, name: 'Bob', type: 'heart' }] });
  });

  it('a message without a date keeps its place by id and has no time', () => {
    const lines = readGameRefreshChat(
      bundle,
      bytes((w) => writeGameDetailsAndChat(w, [{ id: 2, date: null, from: ANN, text: 'b' }, { id: 1, date: null, from: ANN, text: 'a' }])),
    );
    expect(lines?.map((l) => [l.text, l.time])).toEqual([
      ['a', undefined],
      ['b', undefined],
    ]);
  });

  it('no result, or no chat list, is undefined; an empty list is empty', () => {
    expect(readGameRefreshChat(bundle, bytes((w) => w.bool(false)))).toBeUndefined();
    expect(readGameRefreshChat(bundle, bytes((w) => writeGameDetailsAndChat(w, null)))).toBeUndefined();
    expect(readGameRefreshChat(bundle, bytes((w) => writeGameDetailsAndChat(w, [])))).toEqual([]);
  });

  it('#957: says why there is no chat — no result, no chat list, or a shape not understood', () => {
    expect(readGameRefreshChatOrWhy(bundle, bytes((w) => w.bool(false)))).toEqual({ failure: 'no-result' });
    expect(readGameRefreshChatOrWhy(bundle, bytes((w) => writeGameDetailsAndChat(w, null)))).toEqual({ failure: 'no-chat' });
    expect(readGameRefreshChatOrWhy(bundle, bytes((w) => w.bool(true).bool(true).int32(3)))).toEqual({ failure: 'decode' });
    expect(readGameRefreshChatOrWhy(bundle, bytes((w) => writeGameDetailsAndChat(w, [])))).toEqual({ lines: [] });
  });

  it('#957: a message whose text is absent (an image only) reads as empty text, its images kept', () => {
    const lines = readGameRefreshChat(
      bundle,
      bytes((w) => writeGameDetailsAndChat(w, [{ id: 1, date: at(1), from: BOB, text: null, images: ['k1'] }, { id: 2, date: at(2), from: ANN, text: 'hi' }])),
    );
    expect(lines?.map((l) => [l.id, l.text, l.images])).toEqual([
      ['1', '', ['k1']],
      ['2', 'hi', undefined],
    ]);
  });

  it('never throws: a truncated reply or a bundle without the class is undefined', () => {
    expect(readGameRefreshChat(bundle, bytes((w) => w.bool(true).bool(true).int32(3)))).toBeUndefined();
    const other = new WarappBundle('var P={};P.Ya=function(a){return a.Og()};P.Yc=function(a){return a.Ua()};P.uq=function(a){return a.bc()};', 'x');
    expect(readGameRefreshChat(other, bytes((w) => writeGameDetailsAndChat(w, [])))).toBeUndefined();
  });

  it('a message whose text is not a string makes the whole list unreadable', () => {
    const odd = new WarappBundle(CHAT_BUNDLE.replace('b.m5=P.wc(a)', 'b.m5=P.Ya(a)'), 'odd');
    const r = bytes((w) => {
      w.bool(true).bool(true).list([1], (ww) => {
        ww.bool(true).date(at(1)).bool(false).bool(false).bool(false).string('1').int32(5).int32(-1);
        ww.bool(false).bool(false).bool(false);
      });
      w.bool(false).int32(0);
    });
    expect(readGameRefreshChat(odd, r)).toBeUndefined();
  });
});

describe('chatViewMarks (RegisterChatView, #311)', () => {
  const line = (id: string | undefined, channel: ChatLine['channel'], over: Partial<ChatLine> = {}): ChatLine => ({
    ...(id === undefined ? {} : { id }),
    sender: BOB,
    text: 'x',
    turn: null,
    channel,
    ...over,
  });
  const ALL = ['public', 'team', 'private', 'unknown'] as const;

  it('takes the highest id per channel, mine included, compared as numbers', () => {
    const marks = chatViewMarks(
      [
        line('9', 'public'),
        line('10', 'public', { sender: ANN }),
        line('3', 'team', { team: 2 }),
        line('12', 'private', { to: ANN }),
        line('15', 'private', { sender: ANN, to: BOB }),
        line('4', 'private', { sender: 555, to: ANN }),
        line('20', 'unknown', { group: 7 }),
        line('21', 'unknown', { group: 8 }),
        line('19', 'unknown', { group: 7 }),
      ],
      ANN,
      ALL,
    );
    expect(marks).toEqual({
      public: '10',
      team: '3',
      private: new Map([
        [BOB, '15'],
        [555, '4'],
      ]),
      groups: new Map([
        [7, '20'],
        [8, '21'],
      ]),
      channels: ['public', 'team', 'private', 'unknown'],
    });
  });

  it('marks only the channels asked for, and nothing a line without a message id carries', () => {
    const lines = [line('5', 'public'), line('6', 'team'), line(undefined, 'private', { to: ANN }), line('7', 'unknown')];
    expect(chatViewMarks(lines, ANN, ['public'])).toEqual({ public: '5', private: new Map(), groups: new Map(), channels: ['public'] });
    // GameFeed's lines (no id) and an `unknown` line with no group give nothing to mark.
    expect(chatViewMarks(lines, ANN, ['private', 'unknown'])).toBeUndefined();
    expect(chatViewMarks([], ANN, ALL)).toBeUndefined();
    expect(chatViewMarks([line('x1', 'public')], ANN, ALL)).toBeUndefined();
    // A system line in a private channel with no counterpart is skipped.
    expect(chatViewMarks([line('3', 'private', { sender: ANN })], ANN, ALL)).toBeUndefined();
  });
});

describe('readSendChatReply', () => {
  it('reads the updated list that follows the result flag', () => {
    const lines = readSendChatReply(bundle, bytes((w) => writeSendChatReply(w, [{ id: 8, from: ANN, text: 'hello' }])));
    expect(lines).toMatchObject([{ id: '8', sender: ANN, text: 'hello', channel: 'public' }]);
    expect(readSendChatReply(bundle, bytes((w) => writeSendChatReply(w, null)))).toBeUndefined();
    expect(readSendChatReply(bundle, bytes(() => {}))).toBeUndefined();
  });
});

describe('feedChatLines (GameFeed)', () => {
  it('reads a zone-less feed date as UTC, as every other feed time is, never as local time', () => {
    const [us, iso] = feedChatLines([
      { playerID: ANN, message: 'a', date: '11/14/2026 16:52:00' },
      { playerID: ANN, message: 'b', date: '2026-11-14 16:52:00' },
    ])!;
    expect(us!.timeMs).toBe(Date.UTC(2026, 10, 14, 16, 52));
    expect(iso!.timeMs).toBe(Date.UTC(2026, 10, 14, 16, 52));
  });

  it('a message with no channel field is unknown; turn and time are kept', () => {
    expect(
      feedChatLines([
        { playerID: ANN, message: 'gl', date: '2026-11-01T10:00:00Z', turn: '3' },
        { playerID: String(BOB), message: 'hi' },
        { sender: 'Ann', text: 'by name' },
      ]),
    ).toEqual([
      // #996: GameFeed lines are marked, since they carry no message id.
      { sender: ANN, text: 'gl', time: '2026-11-01T10:00:00Z', timeMs: Date.UTC(2026, 10, 1, 10), turn: 3, channel: 'unknown', fromFeed: true },
      { sender: BOB, text: 'hi', turn: null, channel: 'unknown', fromFeed: true },
      { sender: null, senderName: 'Ann', text: 'by name', turn: null, channel: 'unknown', fromFeed: true },
    ]);
  });

  it('reads a channel or a recipient when GameFeed sends one (UNVERIFIED shapes, read loosely)', () => {
    expect(
      feedChatLines([
        { playerID: ANN, message: 'all', channel: '-1' },
        { playerID: ANN, message: 'us', teamID: 2 },
        { playerID: ANN, message: 'you', recipientID: BOB },
      ])?.map((l) => [l.channel, l.team, l.to]),
    ).toEqual([
      ['public', undefined, undefined],
      ['team', 2, undefined],
      ['private', undefined, BOB],
    ]);
  });

  it('accepts a wrapped list; an unrecognisable shape is undefined', () => {
    expect(feedChatLines({ messages: [{ sender: 'Ann', text: 'hi', date: 5 }] })).toEqual([
      { sender: null, senderName: 'Ann', text: 'hi', time: '5', turn: null, channel: 'unknown', fromFeed: true },
    ]);
    expect(feedChatLines([{ odd: 1 }])).toBeUndefined();
    expect(feedChatLines([7])).toBeUndefined();
    expect(feedChatLines('x')).toBeUndefined();
  });
});

describe('fillFromFeed (#313)', () => {
  const web = (sender: number, ms: number, text: string, channel: ChatLine['channel'] = 'public'): ChatLine => ({
    sender,
    text,
    turn: null,
    channel,
    timeMs: ms,
  });
  const feed = (sender: number | null, text: string, ms?: number): ChatLine => ({
    sender,
    text,
    turn: null,
    channel: 'unknown',
    ...(ms !== undefined ? { timeMs: ms } : {}),
  });

  it('adds the GameFeed lines no web line matches by sender and time (within a second), by time, under unknown', () => {
    const w = [web(ANN, 1_000_500, 'a'), web(BOB, 3_000_000, 'c', 'team')];
    const f = [feed(ANN, 'a', 1_000_000), feed(BOB, 'b', 2_000_000), feed(BOB, 'c', 3_000_000), feed(BOB, 'z', 9_000_000)];
    const { lines, added } = fillFromFeed(w, f);
    expect(added).toBe(2);
    expect(lines.map((l) => [l.text, l.channel])).toEqual([
      ['a', 'public'],
      ['b', 'unknown'],
      ['c', 'team'],
      ['z', 'unknown'],
    ]);
  });

  it('matches each web line once; a line without a time matches on sender and text, else goes last', () => {
    const w = [web(BOB, 1_000_000, 'gg')];
    const { lines, added } = fillFromFeed(w, [feed(BOB, 'gg'), feed(BOB, 'gg'), feed(null, 'system')]);
    expect(added).toBe(2);
    expect(lines.map((l) => [l.sender, l.text])).toEqual([
      [BOB, 'gg'],
      [BOB, 'gg'],
      [null, 'system'],
    ]);
  });

  it('a different sender at the same time is another message', () => {
    expect(fillFromFeed([web(ANN, 5_000, 'x')], [feed(BOB, 'x', 5_000)]).added).toBe(1);
  });
});

describe('game groups (several players, one conversation)', () => {
  const g = (over: Partial<SyntheticGroup> = {}): SyntheticGroup => ({ id: 41, gameId: 777, creator: ANN, name: 'Talks', members: [ANN, BOB, 3333], ...over });

  it("reads the game's groups from GameRefresh's details: id, game, creator, name and members", () => {
    const groups = readGameGroups(bundle, bytes((w) => writeGameDetailsAndChat(w, [], null, {}, { groups: [g(), null, g({ id: 42, members: [ANN, BOB] })] })));
    expect(groups).toEqual([
      { id: 41, gameId: 777, creator: ANN, name: 'Talks', members: [ANN, BOB, 3333] },
      { id: 42, gameId: 777, creator: ANN, name: 'Talks', members: [ANN, BOB] },
    ]);
  });

  it('no group list: an empty list is none, an absent one is unknown', () => {
    expect(readGameGroups(bundle, bytes((w) => writeGameDetailsAndChat(w, [], null, {}, { groups: [] })))).toEqual([]);
    expect(readGameGroups(bundle, bytes((w) => writeGameDetailsAndChat(w, [])))).toBeUndefined();
    expect(readGameGroups(bundle, bytes((w) => w.bool(false)))).toBeUndefined();
  });

  it('a members text that is not a JSON list of ids reads as unknown members, never a guess', () => {
    const groups = readGameGroups(bundle, bytes((w) => writeGameDetailsAndChat(w, [], null, {}, { groups: [g({ raw: 'not json' }), g({ id: 43, raw: '["x"]' })] })));
    expect(groups?.map((x) => x.members)).toEqual([null, null]);
  });

  it("reads CreateGameGroup's reply: the new group's id from the message it returns", () => {
    expect(readCreateGameGroupReply(bundle, bytes((w) => writeCreateGameGroupReply(w, { id: 9, from: ANN, group: 55, text: 'created' })))).toBe(55);
    expect(readCreateGameGroupReply(bundle, bytes((w) => writeCreateGameGroupReply(w, { id: 9, from: ANN, text: 'no group' })))).toBeUndefined();
    expect(readCreateGameGroupReply(bundle, bytes((w) => writeCreateGameGroupReply(w, null)))).toBeUndefined();
    expect(readCreateGameGroupReply(bundle, bytes(() => undefined))).toBeUndefined();
  });
});
