/**
 * #833: what a chat message would disclose to its readers — the warnings `warapp_send_chat`'s preview leads with.
 * Pure and deterministic (the preview is bound into the confirm token). Warnings only: nothing here refuses a send.
 *
 * Four kinds, each a heuristic over the message's words (the text is never parsed into a promise):
 * - `agreement`: the message names a party to a recorded agreement (by name, whole word and case-insensitive, or by
 *   GameFeed id), or a territory or bonus its terms, caps or exceptions cover (a link token, or the name when the caller
 *   gives the map's names), and some reader is neither a party nor in its `knownTo`. A pact between other players
 *   (`reported`) counts only beside deal words (truce, pact, peace, …): naming a player is otherwise everyday talk.
 * - `numbers`: a sentence in the first person with a number beside an army word (income, armies, stack, deploy, …).
 * - `plans`: a sentence announcing my attack (I will / I'm going to … attack, hit, take, …) whose target, a player it
 *   names, is a reader or a reader's partner (an agreement or pact between them), or any such sentence posted publicly.
 * - `quote`: a run of `QUOTE_RUN` (6) or more words, or `QUOTE_SHARE` (60%) of the word trigrams, of another player's
 *   line on a private, team or group channel that some reader of this message did not read.
 *
 * Players are GameFeed ids throughout; readers are the players reading the message other than me (`public`: every
 * other player). The warnings name players, agreements and territories by id only, never by name.
 */
import { TERMINAL_STATUSES, MAX_KNOWN_TO, type Agreement } from './relations.js';

/** A run of this many consecutive words of another channel's line is a quote. */
export const QUOTE_RUN = 6;
/** Or this share of a line's word trigrams (lines of `QUOTE_RUN` words or more). */
export const QUOTE_SHARE = 0.6;
/** A player name shorter than this is matched by id only (a short name is an everyday word too often). */
export const MIN_NAME_LENGTH = 3;

export interface DisclosurePlayer {
  id: number;
  name: string;
}

/** A line of the game's chat: its sender and every player who read it (GameFeed ids, the sender included). */
export interface DisclosureLine {
  sender: number;
  text: string;
  readers: readonly number[];
}

export interface DisclosureInput {
  /** The message as it goes out (link tokens `<a t=N>` / `<a b=N>` included). */
  text: string;
  me: number;
  /** Who reads it besides me: `public` (every other player) or the players. */
  readers: 'public' | readonly number[];
  /** Every player of the game (names are matched; never shown). */
  players: readonly DisclosurePlayer[];
  /** The ledger's agreements and pacts. */
  agreements: readonly Agreement[];
  /** The map's territory names, by id (absent: territories are matched by link token only). */
  territories?: ReadonlyMap<number, string>;
  /** The map's bonuses: name and member territories, by id. */
  bonuses?: ReadonlyMap<number, { name: string; territories: readonly number[] }>;
  /** The chat lines read (any channel); a public line is never a disclosure. */
  lines?: readonly DisclosureLine[];
}

export type Disclosure =
  | {
      kind: 'agreement';
      agreement: string;
      /** The agreement's parties the message names (me left out). */
      players: number[];
      /** The covered territories it names. */
      territories: number[];
      /** The covered bonuses it names. */
      bonuses: number[];
      /** Readers neither party nor in `knownTo`. */
      unaware: number[];
      /** The message uses a deal word (truce, pact, peace, deal, …). */
      dealWords: boolean;
      warning: string;
    }
  | { kind: 'numbers'; phrases: string[]; warning: string }
  | { kind: 'plans'; phrase: string; targets: number[]; concern: 'reader' | 'reader-partner' | 'public'; warning: string }
  | {
      kind: 'quote';
      from: number;
      /** The words repeated (the other player's: the caller shows them delimited). */
      excerpt: string;
      words: number;
      unaware: number[];
      warning: string;
    };

const DEAL = /\b(truces?|pacts?|peace|deals?|treat(?:y|ies)|ceasefire|cease-fire|nap|non-aggression|alliances?|allied|allies|agreements?|agreed|promised?)\b/i;
const FIRST_PERSON = /(?:^|[^\p{L}\p{N}'])(i|i'm|im|i've|i'll|i'd|my|me|mine|we|we're|we'll|our|ours|us)(?![\p{L}\p{N}'])/iu;
const ARMY_WORD = '(?:income|incomes|armies|army|troops?|units?|stacks?|deploy(?:s|ing|ed)?|reinforcements?|per turn|a turn|/turn|bonus(?:es)?)';
const NUMBER_BESIDE = new RegExp(
  `(?:\\+?\\d+(?:\\W+[\\p{L}']+){0,3}?\\W*${ARMY_WORD}(?![\\p{L}])|${ARMY_WORD}(?:\\W+[\\p{L}']+){0,3}?\\W+\\+?\\d+)`,
  'iu',
);
const INTENT =
  /\b(?:(?:i|we)\s*(?:'ll|will|shall|am going to|'m going to|are going to|'re going to|plan to|intend to|am about to|'m about to|gonna|want to|mean to)|(?:i'm|i am|we're|we are|im)\s+(?:attacking|hitting|taking|striking|invading|going after|moving on|pushing|hunting|finishing)|(?:my|our) (?:plan|next move|target) is|next turn (?:i|we))\b/i;
const ATTACK = /\b(attack\w*|hit\w*|take|taking|strike\w*|invad\w*|break\w*|push\w*|kill\w*|eliminat\w*|crush\w*|go(?:ing)? after|move on|move into|hunt\w*|finish\w*|wipe\w*)\b/i;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A whole-word, case-insensitive matcher for `name` (letters, digits or an apostrophe never touch it). */
const wordRe = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(name)}(?![\\p{L}\\p{N}_])`, 'iu');
const ascending = (xs: Iterable<number>) => [...new Set(xs)].sort((a, b) => a - b);
const list = (ids: readonly number[]) => (ids.length === 1 ? String(ids[0]) : `${ids.slice(0, -1).join(', ')} and ${ids.at(-1)}`);

/** The message's sentences (a full stop, question or exclamation mark, semicolon or line break ends one). */
const sentencesOf = (text: string) =>
  text
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** The players `text` names: by name (whole word, `MIN_NAME_LENGTH`+) or by GameFeed id. */
function playersNamed(text: string, players: readonly DisclosurePlayer[]): Set<number> {
  const out = new Set<number>();
  for (const p of players) {
    const name = p.name.trim();
    if ((name.length >= MIN_NAME_LENGTH && wordRe(name).test(text)) || new RegExp(`(?<!\\d)${p.id}(?!\\d)`).test(text)) out.add(p.id);
  }
  return out;
}

function tokenIds(text: string, kind: 't' | 'b'): Set<number> {
  return new Set([...text.matchAll(new RegExp(`<a ${kind}=(\\d{1,10})>`, 'g'))].map((m) => Number(m[1])));
}

/** The territories and bonuses an agreement covers by name: its scope, caps and exceptions (scope `all`: none). */
function coveredOf(a: Agreement): { territories: Set<number>; bonuses: Set<number> } {
  const territories = new Set<number>();
  const bonuses = new Set<number>();
  const s = a.terms.scope;
  if (s !== 'all') {
    if ('territories' in s) for (const t of s.territories) territories.add(t);
    else for (const b of s.bonuses) bonuses.add(b);
  }
  for (const c of a.caps ?? []) territories.add(c.territory);
  for (const e of a.exceptions ?? []) for (const t of e.territories) territories.add(t);
  return { territories, bonuses };
}

const words = (text: string) =>
  text
    .replace(/<a [tb]=\d+>/g, ' ')
    .toLowerCase()
    .split(/[^\p{L}\p{N}']+/u)
    .map((w) => w.replace(/^'+|'+$/g, ''))
    .filter(Boolean);

/** The longest run of consecutive words `line` and `msg` share: its start in `line` and its length. */
function longestRun(line: readonly string[], msg: readonly string[]): { at: number; length: number } {
  let best = { at: 0, length: 0 };
  let prev = new Array<number>(msg.length + 1).fill(0);
  for (let i = 1; i <= line.length; i++) {
    const cur = new Array<number>(msg.length + 1).fill(0);
    for (let j = 1; j <= msg.length; j++) {
      if (line[i - 1] === msg[j - 1]) {
        cur[j] = prev[j - 1]! + 1;
        if (cur[j]! > best.length) best = { at: i - cur[j]!, length: cur[j]! };
      }
    }
    prev = cur;
  }
  return best;
}

const trigrams = (ws: readonly string[]) => new Set(ws.slice(0, -2).map((w, i) => `${w} ${ws[i + 1]} ${ws[i + 2]}`));

/** Every disclosure the message would make, agreements first, then numbers, plans and quotes. Never throws. */
export function detectDisclosures(input: DisclosureInput): Disclosure[] {
  const { text, me } = input;
  const readers = ascending(input.readers === 'public' ? input.players.map((p) => p.id).filter((id) => id !== me) : input.readers.filter((id) => id !== me));
  if (!readers.length) return [];
  const out: Disclosure[] = [];
  const others = input.players.filter((p) => p.id !== me);
  const named = playersNamed(text, others);
  const deal = DEAL.test(text);
  const tTokens = tokenIds(text, 't');
  const bTokens = tokenIds(text, 'b');
  const territoryNamed = (id: number) => {
    if (tTokens.has(id)) return true;
    const n = input.territories?.get(id)?.trim();
    return !!n && n.length >= MIN_NAME_LENGTH && wordRe(n).test(text);
  };
  const bonusNamed = (id: number) => {
    if (bTokens.has(id)) return true;
    const n = input.bonuses?.get(id)?.name.trim();
    return !!n && n.length >= MIN_NAME_LENGTH && wordRe(n).test(text);
  };

  // 1. Private agreements.
  for (const a of input.agreements) {
    if (TERMINAL_STATUSES.has(a.status) || a.knownTo === 'public') continue;
    const parties = a.parties ?? [me, a.with];
    const mine = parties.includes(me);
    const aware = new Set([...parties, ...(a.knownTo ?? [])]);
    const unaware = readers.filter((r) => !aware.has(r));
    if (!unaware.length) continue;
    const cov = coveredOf(a);
    const bonusTerritories = new Set<number>();
    for (const b of cov.bonuses) for (const t of input.bonuses?.get(b)?.territories ?? []) bonusTerritories.add(t);
    const ps = parties.filter((p) => p !== me && named.has(p));
    const ts = ascending([...cov.territories, ...bonusTerritories].filter(territoryNamed));
    const bs = ascending([...cov.bonuses].filter(bonusNamed));
    if (!ps.length && !ts.length && !bs.length) continue;
    if (!mine && !deal) continue;
    const what = [
      ...(ps.length ? [`player${ps.length > 1 ? 's' : ''} ${list(ps)}`] : []),
      ...(ts.length ? [`territor${ts.length > 1 ? 'ies' : 'y'} ${list(ts)}`] : []),
      ...(bs.length ? [`bonus${bs.length > 1 ? 'es' : ''} ${list(bs)}`] : []),
    ].join(', ');
    const kind = mine ? (a.parties ? `your pact ${a.id}` : `your truce ${a.id}`) : `pact ${a.id} between players ${list(parties)}`;
    out.push({
      kind: 'agreement',
      agreement: a.id,
      players: ascending(ps),
      territories: ts,
      bonuses: bs,
      unaware,
      dealWords: deal,
      warning:
        `Names ${what}, part of ${kind}${deal ? ', and speaks of a deal' : ''}: reader${unaware.length > 1 ? 's' : ''} ${list(unaware)} ` +
        `${unaware.length > 1 ? 'are' : 'is'} not recorded as knowing it (knownTo), so this may reveal it. If they already know, record it with warapp_record_agreement known_to.`,
    });
  }

  const sentences = sentencesOf(text);
  // 2. My numbers.
  const phrases = sentences.filter((s) => FIRST_PERSON.test(s) && NUMBER_BESIDE.test(s)).map((s) => (s.length > 80 ? `${s.slice(0, 79)}…` : s));
  if (phrases.length) {
    out.push({
      kind: 'numbers',
      phrases,
      warning: `States your own numbers (income, armies or a stack) in ${phrases.length} sentence${phrases.length > 1 ? 's' : ''}: every reader learns them.`,
    });
  }

  // 3. My plans, against a reader or a reader's partner (or anyone, posted publicly).
  const partnersOf = (r: number) =>
    input.agreements
      .filter((a) => !TERMINAL_STATUSES.has(a.status))
      .flatMap((a) => {
        const parties = a.parties ?? [me, a.with];
        return parties.includes(r) ? parties.filter((p) => p !== r && p !== me) : [];
      });
  for (const s of sentences) {
    if (!INTENT.test(s) || !ATTACK.test(s)) continue;
    const targets = ascending([...playersNamed(s, others)]);
    const atReader = targets.filter((t) => readers.includes(t));
    const atPartner = targets.filter((t) => readers.some((r) => partnersOf(r).includes(t)));
    const concern = atReader.length ? 'reader' : atPartner.length ? 'reader-partner' : input.readers === 'public' ? 'public' : undefined;
    if (!concern) continue;
    const phrase = s.length > 80 ? `${s.slice(0, 79)}…` : s;
    out.push({
      kind: 'plans',
      phrase,
      targets,
      concern,
      warning:
        concern === 'reader'
          ? `Announces an attack on player${atReader.length > 1 ? 's' : ''} ${list(atReader)}, who read${atReader.length > 1 ? '' : 's'} this message.`
          : concern === 'reader-partner'
            ? `Announces an attack on player${atPartner.length > 1 ? 's' : ''} ${list(atPartner)}, a recorded partner of a reader: the reader may pass it on.`
            : 'Announces an attack plan to everyone in the game.',
    });
  }

  // 4. Words from another private channel.
  const msg = words(text);
  if (msg.length >= QUOTE_RUN) {
    const seen = new Set<number>();
    for (const l of input.lines ?? []) {
      if (l.sender === me || seen.has(l.sender)) continue;
      const lineReaders = new Set(l.readers);
      const unaware = readers.filter((r) => !lineReaders.has(r));
      if (!unaware.length) continue;
      const lw = words(l.text);
      if (lw.length < QUOTE_RUN) continue;
      const run = longestRun(lw, msg);
      const lt = trigrams(lw);
      const mt = trigrams(msg);
      const share = lt.size ? [...lt].filter((g) => mt.has(g)).length / lt.size : 0;
      if (run.length < QUOTE_RUN && share < QUOTE_SHARE) continue;
      seen.add(l.sender);
      const excerpt = lw.slice(run.at, run.at + Math.min(run.length, 12)).join(' ');
      out.push({
        kind: 'quote',
        from: l.sender,
        excerpt,
        words: run.length,
        unaware,
        warning:
          `Repeats ${run.length >= QUOTE_RUN ? `${run.length} words in a row` : 'most'} of a message from player ${l.sender} that reader${unaware.length > 1 ? 's' : ''} ` +
          `${list(unaware)} did not read (a private, team or group channel).`,
      });
    }
  }
  return out;
}

/**
 * `a` once `readers` (GameFeed ids other than me, or `public`) were told of it: its `knownTo` grows by every reader not
 * a party; `public` is final. A message read only by parties changes nothing.
 */
export function widenKnownTo(a: Agreement, readers: 'public' | readonly number[], me: number): Agreement {
  if (a.knownTo === 'public') return a;
  if (readers === 'public') return { ...a, knownTo: 'public' };
  const parties = new Set(a.parties ?? [me, a.with]);
  const add = readers.filter((r) => !parties.has(r) && r !== me);
  if (!add.length) return a;
  return { ...a, knownTo: ascending([...(a.knownTo ?? []), ...add]).slice(0, MAX_KNOWN_TO) };
}
