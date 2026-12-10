// Territory and bonus links in chat (docs/WEB-PROTOCOL.md "Territory and bonus links in chat").
//
// war.app's chat editor shows a link as <span class="ujsChatLink" data-link="t_<id>">Name</span>
// (`b_<id>` for a bonus). Before posting, the client serializes the editor to `<a t_<id>>Name</a>` and
// rewrites that (ChatTab's send) to the bare token `<a t=<id>>` — the name and `</a>` are dropped — and the
// receiving client (ChatChunk's parser) splits a message on `<a t=…>` / `<a b=…>` and renders the id
// through the map: the territory's or bonus's name, "(???)" for an id the map lacks. The territory token
// and the bonus token are VERIFIED live (owner, 2026-11-23: sent messages read back through GameRefresh, the
// links decoded and the text rendered by name).
//
// A caller writes `[[t:<id or name>]]` / `[[b:<id or name>]]` in a message; auto-linking (warapp_send_chat's default
// since #995, owner decision 2026-12-09) also links every whole-word mention of a territory or bonus name. Names are
// other players' maps' words: callers delimit them.

import { McpToolError } from '@chrischall/mcp-utils';
import type { GameMap } from './normalize.js';
import { UNTRUSTED_LIST_MAX, untrustedList, untrustedText } from './tools/common.js';

export type ChatLinkKind = 'territory' | 'bonus';

export interface ChatLink {
  kind: ChatLinkKind;
  id: number;
  /** The territory's or bonus's name on the game's map; `null` when the map is not known or lacks the id. */
  name: string | null;
}

/** A caller's link marker: `[[t:…]]` or `[[b:…]]`. */
const MARKER = /\[\[([tb]):([^[\]]*)\]\]/g;
/** The wire token war.app's client sends and parses (its parser takes 1–10 characters of id). */
const TOKEN = /<a ([tb])=(\d{1,10})>/g;
/** A marker or a wire token: never auto-linked inside. */
const PROTECTED = /\[\[[tb]:[^[\]]*\]\]|<a [tb]=\d{1,10}>/g;

const kindOf = (c: string): ChatLinkKind => (c === 't' ? 'territory' : 'bonus');
const token = (kind: ChatLinkKind, id: number) => `<a ${kind === 'territory' ? 't' : 'b'}=${id}>`;
const plural = (kind: ChatLinkKind) => (kind === 'territory' ? 'territories' : 'bonuses');

export const hasChatLinkMarkers = (text: string): boolean => new RegExp(MARKER.source).test(text);

type Named = { id: number; name: string };
const itemsOf = (map: GameMap, kind: ChatLinkKind): readonly Named[] => (kind === 'territory' ? map.territories : map.bonuses);

function ambiguous(kind: ChatLinkKind, raw: string, hits: readonly Named[]): McpToolError {
  const label = (i: Named) => `${untrustedText(i.name)} (${i.id})`;
  return new McpToolError(
    `${JSON.stringify(raw)} matches ${hits.length} ${plural(kind)}: ${untrustedList(hits, UNTRUSTED_LIST_MAX, label)}; nothing was sent.`,
    { hint: `Link the one you mean by its id: [[${kind === 'territory' ? 't' : 'b'}:<id>]].` },
  );
}

/** A marker's target: an id on the map first, else the one case-insensitive exact name (never part of a name). */
export function resolveChatLink(map: GameMap, kind: ChatLinkKind, input: string): Named {
  const raw = input.trim();
  if (!raw) throw new McpToolError(`Name a ${kind} in the link (an id or a name); nothing was sent.`);
  const items = itemsOf(map, kind);
  if (/^\d+$/.test(raw)) {
    const byId = items.find((i) => i.id === Number(raw));
    if (byId) return byId;
  }
  const q = raw.toLowerCase();
  const hits = items.filter((i) => i.name.toLowerCase() === q);
  if (hits.length === 1) return hits[0]!;
  if (hits.length === 0) {
    throw new McpToolError(`No ${kind} on this game's map matches ${JSON.stringify(raw)}; nothing was sent.`, {
      hint: `Use the ${kind}'s id, or its full name as the map spells it (warapp_get_map lists them).`,
    });
  }
  throw ambiguous(kind, raw, hits);
}

const WORD = /[\p{L}\p{N}_]/u;
const isWord = (c: string | undefined) => c !== undefined && WORD.test(c);

/** #995: a name the default auto-linking leaves as plain text because two territories (or two bonuses) share it. */
export interface SkippedChatLink {
  kind: ChatLinkKind;
  /** The text as the message wrote it. */
  text: string;
  /** Every id the name matches. */
  ids: number[];
}

/** #995: in the lenient default, a name shorter than this, or with no letter, is never auto-linked ("12", "A"). */
export const AUTO_LINK_MIN_NAME = 3;
const linkable = (name: string) => name.length >= AUTO_LINK_MIN_NAME && /\p{L}/u.test(name);

export interface AutoLinkOptions {
  /** Link bonus names too (a name a territory also carries links the territory). */
  bonuses: boolean;
  /**
   * Refuse a shared territory name (an explicit `link_territories: true`); else, and for a shared bonus name always,
   * leave it plain and report it in `skipped`.
   */
  strict: boolean;
}

/**
 * Every whole-word, case-insensitive mention of a territory (and with `bonuses`, a bonus) name in `text`, the longest
 * name first where names overlap at one place, scanning left to right (a match is never re-entered). A territory's
 * name wins over a bonus of the same name. A name two territories (or two bonuses) share is refused when `strict`,
 * else left as plain text and reported through `skip`; the lenient default also skips names under
 * {@link AUTO_LINK_MIN_NAME} characters or with no letter.
 */
function autoLink(
  text: string,
  map: GameMap,
  push: (wire: string, rendered: string, link?: ChatLink) => void,
  opts: AutoLinkOptions,
  skip: (s: SkippedChatLink) => void,
): void {
  const byName = new Map<string, { kind: ChatLinkKind; items: Named[] }>();
  const index = (kind: ChatLinkKind, items: readonly Named[]) => {
    for (const t of items) {
      const k = t.name.trim().toLowerCase();
      if (!k || (!opts.strict && !linkable(k))) continue;
      const had = byName.get(k);
      if (!had) byName.set(k, { kind, items: [t] });
      else if (had.kind === kind) had.items.push(t);
    }
  };
  index('territory', map.territories);
  if (opts.bonuses) index('bonus', map.bonuses);
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const lower = text.toLowerCase();
  let plain = '';
  for (let i = 0; i < text.length; ) {
    let hit: string | undefined;
    if (!isWord(text[i - 1])) {
      hit = names.find((n) => lower.startsWith(n, i) && !isWord(text[i + n.length]) && n.length > 0);
    }
    if (hit === undefined) {
      plain += text[i]!;
      i++;
      continue;
    }
    const { kind, items: hits } = byName.get(hit)!;
    const written = text.slice(i, i + hit.length);
    if (hits.length > 1) {
      // A shared bonus name is never refused: an explicit `true` used to link territories only (#1004 review).
      if (opts.strict && kind === 'territory') throw ambiguous(kind, written, hits);
      skip({ kind, text: written, ids: hits.map((h) => h.id) });
      plain += written;
      i += hit.length;
      continue;
    }
    const t = hits[0]!;
    if (plain) push(plain, plain);
    plain = '';
    push(token(kind, t.id), t.name, { kind, id: t.id, name: t.name });
    i += hit.length;
  }
  if (plain) push(plain, plain);
}

export interface EncodedChat {
  /** The text war.app is sent: each link as the client's `<a t=ID>` / `<a b=ID>` token. */
  wire: string;
  /** The text as players see it: each link as its name. */
  rendered: string;
  /** The links, in the order they appear. */
  links: ChatLink[];
  /** #995: shared names the lenient auto-linking left as plain text (absent when none). */
  skipped?: SkippedChatLink[];
}

/**
 * A caller's message with its `[[t:…]]` / `[[b:…]]` markers (and, with `linkTerritories`, every territory name it
 * mentions; with `linkBonuses` too, every bonus name) turned into the client's link tokens. With nothing to link the
 * message comes back unchanged. Throws a `McpToolError` (nothing sent) on a marker that is unknown or ambiguous, and
 * on an ambiguous auto-linked name unless `lenient` (#995: then it stays plain and is listed in `skipped`).
 */
export function encodeChatLinks(
  message: string,
  map: GameMap,
  opts: { linkTerritories?: boolean; linkBonuses?: boolean; lenient?: boolean } = {},
): EncodedChat {
  const skipped: SkippedChatLink[] = [];
  let wire = '';
  let rendered = '';
  const links: ChatLink[] = [];
  const push = (w: string, r: string, link?: ChatLink) => {
    wire += w;
    rendered += r;
    if (link) links.push(link);
  };
  const autoOpts: AutoLinkOptions = { bonuses: opts.linkBonuses === true, strict: opts.lenient !== true };
  const plainPart = (s: string) => (opts.linkTerritories ? autoLink(s, map, push, autoOpts, (x) => skipped.push(x)) : push(s, s));
  let at = 0;
  for (const m of message.matchAll(PROTECTED)) {
    plainPart(message.slice(at, m.index));
    at = m.index + m[0].length;
    const marker = /^\[\[([tb]):([^[\]]*)\]\]$/.exec(m[0]);
    if (marker) {
      const kind = kindOf(marker[1]!);
      const it = resolveChatLink(map, kind, marker[2]!);
      push(token(kind, it.id), it.name, { kind, id: it.id, name: it.name });
    } else {
      // A token already in the message passes as written (a caller's own `<a t=ID>`).
      push(m[0], m[0]);
    }
  }
  plainPart(message.slice(at));
  const extra = skipped.length ? { skipped } : {};
  if (!links.length) return { wire: message, rendered: message, links: [], ...extra };
  return { wire, rendered, links, ...extra };
}

/**
 * A received message's link tokens decoded: `text` with each token rendered as its name (an id the map lacks,
 * or no map, keeps the raw token) and `links` in order. A message with no token comes back unchanged.
 */
export function decodeChatLinks(text: string, map: GameMap | undefined): { text: string; links: ChatLink[] } {
  const links: ChatLink[] = [];
  const out = text.replace(TOKEN, (raw, c: string, digits: string) => {
    const kind = kindOf(c);
    const id = Number(digits);
    const it = map ? itemsOf(map, kind).find((i) => i.id === id) : undefined;
    links.push({ kind, id, name: it?.name ?? null });
    return it ? it.name : raw;
  });
  return { text: out, links };
}
