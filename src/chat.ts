// Game chat as data: one line shape for both sources, with the channel each message was sent on.
//
// - The web client's GameRefresh (method 39) answers `warlight.shared.GameDetailsAndChat`, whose first
//   field is the chat: a list of `warlight.shared.GameMessage`. Both are decoded by the client bundle's
//   own readers, found by their stable registered type names; fields are taken by read order and
//   checked by type, never by their minified names (docs/WEB-PROTOCOL.md, Chat). The SendChat reply is
//   the same message list. UNVERIFIED live: the field meanings come from how the client's chat UI uses
//   them (the sender, the channel, -1 public, else a team; the private counterpart; the turn).
// - GameFeed's `GetChat=true` list is read loosely: it is not documented, and whether it carries team
//   or private messages, or any channel field, is unknown. A message with no channel field is `unknown`.
//
// Readers here never throw: a reply in a shape they do not understand is `undefined`, and the caller
// falls back (GameRefresh to GameFeed) or reports the outcome as unreadable.

import type { ClassReader } from './live.js';
import type { Reader } from './protocol/codec.js';
import { fields, isObj } from './protocol/decoded.js';
import { parseFeedTime } from './normalize.js';
import { asInt, isInt, isIntOrNull, isRecord } from './scalars.js';

export const GAME_DETAILS_AND_CHAT = 'warlight.shared.GameDetailsAndChat';
export const GAME_MESSAGE = 'warlight.shared.GameMessage';
export const MESSAGE_REACTION = 'warlight.shared.MessageReaction';
export const GAME_GROUP = 'warlight.shared.GameGroup';

/**
 * `warlight.shared.ReactionType`, one byte, by its value (#634): the client's reaction menu lists exactly these five
 * (its labels "Thumbs up", "Thumbs down", "Heart", "Laugh", "Angry").
 */
export const REACTION_TYPES = ['thumbs-up', 'thumbs-down', 'heart', 'laugh', 'angry'] as const;
export type ReactionType = (typeof REACTION_TYPES)[number];

/** One reaction on a message, as war.app carries it (`MessageReaction`: who, their name, the kind). */
export interface ChatReaction {
  /** Who reacted: the in-game id (the client matches it to the signed-in account's id). */
  by: number;
  /** Their name as war.app sends it beside the reaction: their own words (untrusted). */
  name: string | null;
  type: ReactionType | 'unknown';
  /** An unknown kind's value. */
  code?: number;
}

/** GameDetailsAndChat's reactions (243): a dict of message id → that message's reactions, read by position. */
const GDC_REACTIONS = 5;
/** GameDetailsAndChat's game groups: a list of optional `GameGroup`, last. */
const GDC_GROUPS = 6;

/**
 * GameGroup field positions in read order (docs/WEB-PROTOCOL.md, Chat): colour, creator, moderator, game id, the group
 * id, metadata, name, then the members as text (a JSON array of in-game ids, the creator included).
 */
const GG = { creator: 1, gameId: 3, id: 4, name: 6, members: 7 } as const;
const GAME_GROUP_FIELDS = 8;

/** A game group: a private conversation of several players in one game (war.app's "Game Groups"). */
export interface GameGroupInfo {
  id: number;
  gameId: number;
  /** Its creator's in-game id. */
  creator: number;
  /** Its name: the creator's words (untrusted). */
  name: string;
  /** Its members' in-game ids, the creator included; `null` when the text is not a JSON list of ids. */
  members: number[] | null;
}

/**
 * GameMessage field positions in read order, and its whole field count (protocol 243: the shared images,
 * an optional list of strings, at 5, and the reactions, an optional list of records, at 7).
 */
const GM = { date: 0, sender: 1, group: 2, id: 4, images: 5, text: 6, reactions: 7, channel: 8, to: 9, turn: 11 } as const;
export const GAME_MESSAGE_FIELDS = 12;

/** The public channel's value (any other is a team). */
export const PUBLIC_CHANNEL = -1;

export type ChatChannel = 'public' | 'team' | 'private' | 'unknown';
export const CHAT_CHANNELS: readonly ChatChannel[] = ['public', 'team', 'private', 'unknown'];

/** One chat message from either source, players by in-game id as the source gave them. */
export interface ChatLine {
  /** The message id (web source). */
  id?: string;
  /** #996: read from GameFeed's chat, which carries no message ids. */
  fromFeed?: true;
  /** The sender's in-game id; `null` for a system line or when the source named no id. */
  sender: number | null;
  /** GameFeed only: a sender given as a name rather than an id. */
  senderName?: string;
  text: string;
  /** The time as the source gave it (the web source: ISO). */
  time?: string;
  /** The time in epoch ms, when it could be read. */
  timeMs?: number;
  turn: number | null;
  channel: ChatChannel;
  /** A team message's team. */
  team?: number;
  /** A private message's recipient (in-game id). */
  to?: number;
  /** A game-group message's group (web source; its channel is `unknown`). */
  group?: number;
  /** The shared images' references (web source, 243; absent when none): war.app's image keys, the sender's choice. */
  images?: string[];
  /** The reactions on the message (web source, 243; absent when none). */
  reactions?: ChatReaction[];
  /** The message's reactions were in a shape this server does not read: they are left out. */
  reactionsUnread?: true;
}


/** One decoded MessageReaction; `undefined` when it is not one. */
function reactionOf(r: unknown): ChatReaction | undefined {
  if (!isObj(r) || r.$type !== MESSAGE_REACTION) return undefined;
  const f = fields(r);
  if (f.length !== 3) return undefined;
  const [by, name, kind] = f;
  if (!isInt(by) || !(name === null || typeof name === 'string') || !isInt(kind)) return undefined;
  const type = REACTION_TYPES[kind];
  return type ? { by, name, type } : { by, name, type: 'unknown', code: kind };
}

/** A decoded reaction list (`null` items skipped): the reactions, or `undefined` when any is not one. */
function reactionsOf(list: readonly unknown[]): ChatReaction[] | undefined {
  const out: ChatReaction[] = [];
  for (const r of list) {
    if (r === null) continue;
    const reaction = reactionOf(r);
    if (!reaction) return undefined;
    out.push(reaction);
  }
  return out;
}

/** Set a line's reactions from a decoded list: none is no field, an unreadable list is `reactionsUnread`. */
function setReactions(line: ChatLine, list: readonly unknown[] | null): void {
  delete line.reactions;
  delete line.reactionsUnread;
  if (list === null) return;
  const reactions = reactionsOf(list);
  if (!reactions) line.reactionsUnread = true;
  else if (reactions.length) line.reactions = reactions;
}

/** One decoded GameMessage as a line; `undefined` when a field is not what it should be. */
function webLine(m: unknown): ChatLine | undefined {
  if (!isObj(m) || m.$type !== GAME_MESSAGE) return undefined;
  const f = fields(m);
  if (f.length !== GAME_MESSAGE_FIELDS) return undefined;
  const date = f[GM.date];
  const sender = f[GM.sender];
  const group = f[GM.group];
  const id = f[GM.id];
  const text = f[GM.text];
  const channel = f[GM.channel];
  const to = f[GM.to];
  const turn = f[GM.turn];
  const images = f[GM.images];
  const reactions = f[GM.reactions];
  if (!(date === null || date instanceof Date) || !isIntOrNull(sender) || !isIntOrNull(group) || !isIntOrNull(to) || !isIntOrNull(turn)) return undefined;
  // A field of another type here means the layout is not 243's.
  if (!(images === null || Array.isArray(images)) || !(reactions === null || Array.isArray(reactions))) return undefined;
  // #957: an absent text (a message that is only a shared image, say) reads as empty text, not an unreadable chat.
  if (!(id === null || typeof id === 'string' || isInt(id)) || !(text === null || typeof text === 'string') || !isInt(channel)) return undefined;
  const line: ChatLine = { sender, text: text ?? '', turn, channel: 'unknown' };
  if (id !== null) line.id = String(id);
  const shared = images === null ? [] : images.filter((s): s is string => typeof s === 'string' && s !== '');
  if (shared.length) line.images = shared;
  if (date !== null && Number.isFinite(date.getTime())) {
    line.time = date.toISOString();
    line.timeMs = date.getTime();
  }
  // The client sorts a message into a tab the same way: a private counterpart first, then a game
  // group (no channel of ours), then the channel (-1 public, else the team).
  if (to !== null) {
    line.channel = 'private';
    line.to = to;
  } else if (group !== null) {
    line.channel = 'unknown';
    line.group = group;
  } else if (channel === PUBLIC_CHANNEL) {
    line.channel = 'public';
  } else {
    line.channel = 'team';
    line.team = channel;
  }
  setReactions(line, reactions);
  return line;
}

const numericId = (id: string | undefined): number => {
  const n = id === undefined ? Number.NaN : Number(id);
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
};

/** Oldest first: by time where both have one, else by id. */
function byAge(a: ChatLine, b: ChatLine): number {
  if (a.timeMs !== undefined && b.timeMs !== undefined && a.timeMs !== b.timeMs) return a.timeMs - b.timeMs;
  return numericId(a.id) - numericId(b.id);
}

/** A decoded message list as lines, oldest first; `undefined` when any message is unreadable. */
function webLines(list: unknown): ChatLine[] | undefined {
  if (!Array.isArray(list)) return undefined;
  const out: ChatLine[] = [];
  for (const m of list) {
    if (m === null) continue;
    const line = webLine(m);
    if (!line) return undefined;
    out.push(line);
  }
  return out.sort(byAge);
}

/**
 * Why a GameRefresh reply gave no chat (#957): `no-result` war.app sent no GameDetailsAndChat, `no-chat` it sent one
 * with no chat list — both war.app's own answer about the game — and `decode` a reply this server does not understand.
 */
export type RefreshChatFailure = 'no-result' | 'no-chat' | 'decode';

/**
 * The chat of a GameRefresh reply (the body positioned at the result-present flag), oldest first, or why there is
 * none ({@link RefreshChatFailure}). Never throws.
 */
export function readGameRefreshChatOrWhy(
  bundle: ClassReader,
  body: Reader,
): { lines: ChatLine[]; reactionsDict?: unknown } | { failure: RefreshChatFailure } {
  try {
    if (!body.bool()) return { failure: 'no-result' };
    const ret = bundle.readClass(GAME_DETAILS_AND_CHAT, body);
    if (!isObj(ret) || ret.$type !== GAME_DETAILS_AND_CHAT) return { failure: 'decode' };
    const rf = fields(ret);
    const list = rf[0];
    if (list === null) return { failure: 'no-chat' };
    const lines = webLines(list);
    if (!lines) return { failure: 'decode' };
    applyReactionsDict(lines, rf[GDC_REACTIONS]);
    // Live 2026-12-11: the dict also names messages GameRefresh left out (a seen group message), which the history
    // reads bring back; the caller applies it to those too, as the client does to any message it holds by id.
    return rf[GDC_REACTIONS] == null ? { lines } : { lines, reactionsDict: rf[GDC_REACTIONS] };
  } catch {
    return { failure: 'decode' };
  }
}

/**
 * The chat of a GameRefresh reply (the body positioned at the result-present flag), oldest first;
 * `undefined` when there is no result, no chat list, or a shape this server does not understand.
 */
export function readGameRefreshChat(bundle: ClassReader, body: Reader): ChatLine[] | undefined {
  const read = readGameRefreshChatOrWhy(bundle, body);
  return 'lines' in read ? read.lines : undefined;
}

/**
 * The details' reactions dict (message id → its reactions), when present and readable: as the client shows a
 * message, an entry there replaces the message's own list. A dict in another shape is ignored.
 */
export function applyReactionsDict(lines: ChatLine[], dict: unknown): void {
  if (!Array.isArray(dict)) return;
  const byId = new Map<string, readonly unknown[] | null>();
  for (const pair of dict) {
    if (!Array.isArray(pair) || pair.length !== 2) return;
    const [key, list] = pair;
    if (!(typeof key === 'string' || isInt(key)) || !(list === null || Array.isArray(list))) return;
    byId.set(String(key), list);
  }
  for (const line of lines) {
    if (line.id !== undefined && byId.has(line.id)) setReactions(line, byId.get(line.id)!);
  }
}

/** The members text of a GameGroup: a JSON array of in-game ids, else `null`. */
function groupMembers(text: unknown): number[] | null {
  if (typeof text !== 'string') return null;
  try {
    const v: unknown = JSON.parse(text);
    if (!Array.isArray(v)) return null;
    const ids = v.map((x) => (typeof x === 'string' && /^-?\d+$/.test(x) ? Number(x) : x));
    return ids.every(isInt) ? (ids as number[]) : null;
  } catch {
    return null;
  }
}

/**
 * The game's groups from a GameRefresh reply (the body at the result-present flag): `[]` when the list is there and
 * empty, `undefined` when it is absent, there is no result, or the shape is not understood. Never throws.
 */
export function readGameGroups(bundle: ClassReader, body: Reader): GameGroupInfo[] | undefined {
  const r = readGameGroupsOrWhy(bundle, body);
  return Array.isArray(r) ? r : undefined;
}

/**
 * {@link readGameGroups}, telling apart a reply that carries no groups list (`absent`: no result, or the list sent
 * null — a game with no groups, or a chat-only read) from one this server cannot read (`unreadable`). Never throws.
 */
export function readGameGroupsOrWhy(bundle: ClassReader, body: Reader): GameGroupInfo[] | 'absent' | 'unreadable' {
  try {
    if (!body.bool()) return 'absent';
    const ret = bundle.readClass(GAME_DETAILS_AND_CHAT, body);
    if (!isObj(ret) || ret.$type !== GAME_DETAILS_AND_CHAT) return 'unreadable';
    const list = fields(ret)[GDC_GROUPS];
    if (list === null || list === undefined) return 'absent';
    if (!Array.isArray(list)) return 'unreadable';
    const out: GameGroupInfo[] = [];
    for (const g of list) {
      if (g === null) continue;
      if (!isObj(g) || g.$type !== GAME_GROUP) return 'unreadable';
      const f = fields(g);
      if (f.length !== GAME_GROUP_FIELDS) return 'unreadable';
      const [id, gameId, creator, name] = [f[GG.id], f[GG.gameId], f[GG.creator], f[GG.name]];
      if (!isInt(id) || !isInt(gameId) || !isInt(creator) || typeof name !== 'string') return 'unreadable';
      out.push({ id, gameId, creator, name, members: groupMembers(f[GG.members]) });
    }
    return out;
  } catch {
    return 'unreadable';
  }
}

/**
 * The CreateGameGroup reply: a present flag, then the group's first message, whose game-group field is the new group's
 * id. `undefined` when there is no result or no group id in it. Never throws.
 */
export function readCreateGameGroupReply(bundle: ClassReader, body: Reader): number | undefined {
  try {
    if (!body.bool()) return undefined;
    const line = webLine(bundle.readClass(GAME_MESSAGE, body));
    return line?.group;
  } catch {
    return undefined;
  }
}

/**
 * The SendChat reply: the updated message list, read straight after the result-present flag (each
 * message behind its own present flag), oldest first; `undefined` when it cannot be read. The replies of
 * RetrieveChat and RetrievePrivateMessageHistory have the same shape (the client reads them alike).
 */
export function readSendChatReply(bundle: ClassReader, body: Reader): ChatLine[] | undefined {
  try {
    if (!body.bool()) return undefined;
    const list = body.list((r) => (r.bool() ? bundle.readClass(GAME_MESSAGE, r) : null));
    return list === null ? undefined : webLines(list);
  } catch {
    return undefined;
  }
}

/**
 * The SetReaction reply (#634): a present flag, then the message's reactions now (a list of optional
 * `MessageReaction`; absent: none). `undefined` when it cannot be read. Never throws.
 */
export function readSetReactionReply(bundle: ClassReader, body: Reader): ChatReaction[] | undefined {
  try {
    if (!body.bool()) return [];
    const list = body.list((r) => (r.bool() ? bundle.readClass(MESSAGE_REACTION, r) : null));
    return list === null ? [] : reactionsOf(list);
  } catch {
    return undefined;
  }
}

/** RetrieveChat's and RetrievePrivateMessageHistory's reply: a message list as SendChat's. */
export const readMessageHistoryReply = readSendChatReply;

/**
 * `lines` with `more` added, each message once (by id; a line with no id is kept as it is), oldest first.
 * GameRefresh and the history reads may both return a message.
 */
export function mergeChatLines(lines: readonly ChatLine[], more: readonly ChatLine[]): ChatLine[] {
  const ids = new Set(lines.flatMap((l) => (l.id === undefined ? [] : [l.id])));
  const out = [...lines];
  for (const l of more) {
    if (l.id !== undefined) {
      if (ids.has(l.id)) continue;
      ids.add(l.id);
    }
    out.push(l);
  }
  return out.sort(byAge);
}

/**
 * The oldest message id received among `lines` that `pick` keeps (decimal text), the "older than" marker of a
 * history read; `undefined` when there is none (the read then asks from the newest).
 */
export function oldestId(lines: readonly ChatLine[], pick: (l: ChatLine) => boolean): string | undefined {
  let best: string | undefined;
  for (const l of lines) {
    if (l.id === undefined || !/^\d{1,20}$/.test(l.id) || !pick(l)) continue;
    if (best === undefined || BigInt(l.id) < BigInt(best)) best = l.id;
  }
  return best;
}

// ---------- Read marks (RegisterChatView, #311) ----------

/** What RegisterChatView is sent to mark a game's chat read: per channel, the highest message id read. */
export interface ChatViewMarks {
  /** Absent: the public channel is not marked (sent as `-1`). */
  public?: string;
  /** Absent: the team channel is not marked (sent as `-1`). */
  team?: string;
  /** Per private conversation: the counterpart's in-game id → its mark. */
  private: Map<number, string>;
  /** Per game group: the group id → its mark. */
  groups: Map<number, string>;
  /** The channels a mark covers, in CHAT_CHANNELS order (`unknown` = the game groups). */
  channels: ChatChannel[];
}

const MESSAGE_ID = /^\d{1,20}$/;
const higher = (a: string | undefined, b: string): string => (a === undefined || BigInt(b) > BigInt(a) ? b : a);

/**
 * The read marks of web-client `lines` on `channels` (pure): per channel the highest message id among
 * them, mine included, as the client keeps it. A private conversation is keyed by its counterpart — the
 * recipient of a message I sent, else its sender — and a game group (`unknown`) by its group. Lines
 * without a message id (GameFeed's) mark nothing. `undefined` when nothing would be marked.
 */
export function chatViewMarks(lines: readonly ChatLine[], meInGame: number, channels: readonly ChatChannel[]): ChatViewMarks | undefined {
  const want = new Set(channels);
  const out: ChatViewMarks = { private: new Map(), groups: new Map(), channels: [] };
  for (const l of lines) {
    if (l.id === undefined || !MESSAGE_ID.test(l.id) || !want.has(l.channel)) continue;
    if (l.channel === 'public') out.public = higher(out.public, l.id);
    else if (l.channel === 'team') out.team = higher(out.team, l.id);
    else if (l.channel === 'private') {
      const other = l.sender === meInGame ? l.to : l.sender;
      if (other === undefined || other === null) continue;
      out.private.set(other, higher(out.private.get(other), l.id));
    } else if (l.group !== undefined) out.groups.set(l.group, higher(out.groups.get(l.group), l.id));
  }
  const has: Record<ChatChannel, boolean> = {
    public: out.public !== undefined,
    team: out.team !== undefined,
    private: out.private.size > 0,
    unknown: out.groups.size > 0,
  };
  out.channels = CHAT_CHANNELS.filter((c) => has[c]);
  return out.channels.length ? out : undefined;
}

// ---------- GameFeed ----------

type Rec = Record<string, unknown>;
const pick = (r: Rec, keys: readonly string[]): unknown => {
  for (const k of keys) if (r[k] !== undefined && r[k] !== null) return r[k];
  return undefined;
};

const SENDER_KEYS = ['playerID', 'playerId', 'sender', 'senderID', 'from', 'player'] as const;
const TEXT_KEYS = ['message', 'text', 'chat', 'msg', 'body'] as const;
const TIME_KEYS = ['time', 'date', 'dateTime', 'created', 'sent', 'when'] as const;
const LIST_KEYS = ['chat', 'messages', 'Chat'] as const;
const TURN_KEYS = ['turn', 'turnNumber', 'Turn'] as const;
// None of these has been seen in a GameFeed reply (V2 in docs/PLAN-TEAMS.md): read only to be tolerant.
const CHANNEL_KEYS = ['channel', 'Channel', 'teamID', 'teamId', 'team', 'Team'] as const;
const RECIPIENT_KEYS = ['recipientID', 'recipientId', 'recipient', 'toPlayerID', 'toPlayerId', 'privateTo', 'to'] as const;

/**
 * GameFeed's chat as lines, in the order sent (most recent last): a message is anything with a text
 * field, its sender an id (GameFeed's `playerID` is the in-game id) or a name. `undefined` when
 * nothing recognisable is there, so the caller can pass the raw value through instead.
 */
export function feedChatLines(raw: unknown): ChatLine[] | undefined {
  let list: unknown = raw;
  if (isRecord(list)) list = pick(list, LIST_KEYS);
  if (!Array.isArray(list)) return undefined;
  const out: ChatLine[] = [];
  for (const item of list) {
    if (!isRecord(item)) return undefined;
    const text = pick(item, TEXT_KEYS);
    if (typeof text !== 'string') return undefined;
    const from = pick(item, SENDER_KEYS);
    const id = asInt(from);
    const line: ChatLine = { sender: id ?? null, text, turn: asInt(pick(item, TURN_KEYS)) ?? null, channel: 'unknown', fromFeed: true };
    if (id === undefined && typeof from === 'string' && from !== '') line.senderName = from;
    const time = pick(item, TIME_KEYS);
    if (typeof time === 'string' || typeof time === 'number') {
      line.time = String(time);
      // A feed time with no zone is UTC, as every other GameFeed time (parseFeedTime); Date.parse would read it as local time.
      const ms = typeof time === 'string' ? (parseFeedTime(time) ?? Date.parse(time)) : Number.NaN;
      if (Number.isFinite(ms)) line.timeMs = ms;
    }
    const to = asInt(pick(item, RECIPIENT_KEYS));
    const channel = asInt(pick(item, CHANNEL_KEYS));
    if (to !== undefined) {
      line.channel = 'private';
      line.to = to;
    } else if (channel !== undefined) {
      if (channel === PUBLIC_CHANNEL) line.channel = 'public';
      else {
        line.channel = 'team';
        line.team = channel;
      }
    }
    out.push(line);
  }
  return out;
}

// ---------- A short web read, filled from GameFeed (#313) ----------

/** Two times this close (ms) are one message's: GameFeed may give whole seconds where the web client gives ms. */
const SAME_MESSAGE_MS = 1000;

const sameMessage = (web: ChatLine, feed: ChatLine): boolean => {
  if (web.sender !== feed.sender) return false;
  if (web.timeMs !== undefined && feed.timeMs !== undefined) return Math.abs(web.timeMs - feed.timeMs) < SAME_MESSAGE_MS;
  return web.text === feed.text;
};

/**
 * The web client's `web` lines with GameFeed's `feed` lines that no web line matches (same sender, and
 * times within a second — or the same text when either has no time), each match used once. The added
 * lines keep GameFeed's `unknown` channel and go in by time (after every web line of the same or an
 * earlier time); one with no time goes last. Pure: `added` is how many GameFeed lines were added.
 */
export function fillFromFeed(web: readonly ChatLine[], feed: readonly ChatLine[]): { lines: ChatLine[]; added: number } {
  const used = new Set<number>();
  const extra: ChatLine[] = [];
  for (const f of feed) {
    const k = web.findIndex((w, i) => !used.has(i) && sameMessage(w, f));
    if (k >= 0) used.add(k);
    else extra.push({ ...f, channel: 'unknown' });
  }
  const lines = [...web];
  for (const e of extra) {
    const at = e.timeMs === undefined ? -1 : lines.findIndex((l) => l.timeMs !== undefined && l.timeMs > e.timeMs!);
    if (at < 0) lines.push(e);
    else lines.splice(at, 0, e);
  }
  return { lines, added: extra.length };
}

/** #1041: one message's reactions as the debug view shows them: its id and the kinds (an unknown kind by its code). */
export interface ReactionsProbeEntry {
  id: string;
  kinds: string[];
  /** The list was in a shape this server does not read. */
  unreadable?: true;
}

/** #1041: what one reply carried for reactions — the messages' own field 7, the details' dict, the bytes left after. */
export interface ReactionsProbe {
  messages: number;
  field7: ReactionsProbeEntry[];
  /** GameRefresh only: `absent`, `unreadable`, else each entry of the dict. */
  dict?: 'absent' | 'unreadable' | ReactionsProbeEntry[];
  trailingBytes: number;
}

const kindsOf = (list: readonly ChatReaction[]): string[] => list.map((r) => (r.type === 'unknown' ? `unknown:${r.code}` : r.type));

function field7Of(lines: readonly ChatLine[]): ReactionsProbeEntry[] {
  return lines.flatMap((l) =>
    l.reactionsUnread ? [{ id: l.id ?? '?', kinds: [], unreadable: true as const }] : l.reactions?.length ? [{ id: l.id ?? '?', kinds: kindsOf(l.reactions) }] : [],
  );
}

function dictOf(dict: unknown): ReactionsProbe['dict'] {
  if (dict == null) return 'absent';
  if (!Array.isArray(dict)) return 'unreadable';
  const out: ReactionsProbeEntry[] = [];
  for (const pair of dict) {
    if (!Array.isArray(pair) || pair.length !== 2) return 'unreadable';
    const [key, list] = pair;
    if (!(typeof key === 'string' || isInt(key)) || !(list === null || Array.isArray(list))) return 'unreadable';
    const reactions = list === null ? [] : reactionsOf(list);
    out.push(reactions ? { id: String(key), kinds: kindsOf(reactions) } : { id: String(key), kinds: [], unreadable: true });
  }
  return out;
}

/**
 * #1041: a GameRefresh reply's reactions (the body at the result-present flag), before the dict is applied: each
 * message's own field 7, the dict, and the bytes after the result. A failure names why. Never throws.
 */
export function probeRefreshReactions(bundle: ClassReader, body: Reader): ReactionsProbe | { failure: RefreshChatFailure } {
  try {
    if (!body.bool()) return { failure: 'no-result' };
    const ret = bundle.readClass(GAME_DETAILS_AND_CHAT, body);
    if (!isObj(ret) || ret.$type !== GAME_DETAILS_AND_CHAT) return { failure: 'decode' };
    const rf = fields(ret);
    const lines = rf[0] === null ? [] : webLines(rf[0]);
    if (!lines) return { failure: 'decode' };
    return { messages: lines.length, field7: field7Of(lines), dict: dictOf(rf[GDC_REACTIONS]), trailingBytes: body.remaining };
  } catch {
    return { failure: 'decode' };
  }
}

/** #1041: a history reply's reactions (RetrieveChat's shape): field 7 per message and the bytes after the list. Never throws. */
export function probeHistoryReactions(bundle: ClassReader, body: Reader): ReactionsProbe | { failure: 'no-result' | 'decode' } {
  try {
    if (!body.bool()) return { failure: 'no-result' };
    const list = body.list((r) => (r.bool() ? bundle.readClass(GAME_MESSAGE, r) : null));
    const lines = list === null ? [] : webLines(list);
    if (!lines) return { failure: 'decode' };
    return { messages: lines.length, field7: field7Of(lines), trailingBytes: body.remaining };
  } catch {
    return { failure: 'decode' };
  }
}
