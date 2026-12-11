/**
 * #833: what a chat message would disclose to its readers — the warnings `warapp_send_chat`'s preview leads with.
 * Pure and deterministic (the preview is bound into the confirm token). Warnings only: nothing here refuses a send.
 *
 * Four kinds, each a heuristic over the message's words (the text is never parsed into a promise):
 * - `agreement`: the message names a party to a recorded agreement (by name, whole word and case-insensitive, or by
 *   GameFeed id), or a territory or bonus its terms, caps or exceptions cover (a link token, or the name when the caller
 *   gives the map's names), and some reader is neither a party nor in its `knownTo`. A pact between other players
 *   (`reported`) counts only beside deal words (truce, pact, peace, …): naming a player is otherwise everyday talk.
 *   #837 item 5: a party named with no deal word (besides the parties' own names) and no covered territory or bonus is
 *   `level: 'low'` ("gg charlie", a name that is an everyday word), listed after every other warning.
 * - `numbers`: a sentence in the first person with a number beside an army word (income, armies, stack, deploy, …),
 *   or (#844 item 4) a number on/at/in a territory or bonus named ("I have 40 on Alaska"; not "on turn 5"; #849: also
 *   near/beside/next to/by/around, and never with a time unit between, "40 minutes in Kenya"; #851: "at 40 on Alaska");
 *   a bonus value ("+5 bonus") is public and never counts (#837 item 5).
 * - `plans`: a sentence announcing my attack (I will / I'm going to … attack, hit, take, break, …) with a target after
 *   the attack word (#844: a territory, bonus, link token, player, pronoun or game noun such as "bonus" or "east"; never
 *   "take a short break") whose target, a player it names, is a reader or a reader's partner (an agreement or pact
 *   between them), or any such sentence posted publicly. #849 item 3: with no target but a time or turn ("I will attack
 *   next turn") it is `level: 'low'`, on any channel, listed last; a pronoun then "up" is no target ("take you up on").
 *   #851: past "up" the sentence is still read ("hit you up in Alaska"); an attack word with no object and a place or
 *   player named later is a full plan ("move on turn 40 in Peru"); the low weight needs a real attack verb (not "finish").
 * - `quote`: a run of `QUOTE_RUN` (6) or more words, or `QUOTE_SHARE` (60%) of the word trigrams, of a line on a
 *   private, team or group channel — another player's or (#837 item 8) my own — that some reader of this message did not read.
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
      /** The message uses a deal word (truce, pact, peace, deal, …) besides the parties' names. */
      dealWords: boolean;
      /**
       * #837 item 5: `high` when a deal word or a covered territory or bonus is beside the mention; `low` when only a
       * party is named ("gg charlie", or a name that is an everyday word: "Ace", "Peace"), listed after every other warning.
       */
      level: 'high' | 'low';
      warning: string;
    }
  | { kind: 'numbers'; phrases: string[]; warning: string }
  | {
      kind: 'plans';
      phrase: string;
      targets: number[];
      /** #849 item 3: `no-target` — an attack with a time or turn and no target, read in private. */
      concern: 'reader' | 'reader-partner' | 'public' | 'no-target';
      /** #849 item 3: `low` for an attack with a time or turn but no target ("I will attack next turn"), listed last. */
      level?: 'low';
      warning: string;
    }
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
// #837 item 5: "bonus" is no army word — a map's bonus values are public ("I will grab that +5 bonus").
const ARMY_WORD = '(?:income|incomes|armies|army|troops?|units?|stacks?|deploy(?:s|ing|ed)?|reinforcements?|per turn|a turn|/turn)';
/** A bonus value ("+5 bonus", "5 bonus"): public, blanked before my numbers are looked for. */
const BONUS_VALUE = /\+?\d+\s*bonus(?:es)?\b/giu;
const NUMBER_BESIDE = new RegExp(
  `(?:\\+?\\d+(?:\\W+[\\p{L}']+){0,3}?\\W*${ARMY_WORD}(?![\\p{L}])|${ARMY_WORD}(?:\\W+[\\p{L}']+){0,3}?\\W+\\+?\\d+)`,
  'iu',
);
const INTENT =
  /\b(?:(?:i|we)\s*(?:'ll|will|shall|am going to|'m going to|are going to|'re going to|plan to|intend to|am about to|'m about to|gonna|want to|mean to)|(?:i'm|i am|we're|we are|im)\s+(?:attacking|hitting|taking|striking|invading|going after|moving on|pushing|hunting|finishing)|(?:my|our) (?:plan|next move|target) is|next turn (?:i|we))\b/i;
/**
 * #844 items 2 and 5: an attack word counts only with a target after it (`targetFollows`): "take a short break",
 * "hit the sack" and "break for lunch" are no plans.
 */
const ATTACK =
  /\b(?:attack\w*|hit\w*|take|taking|strike\w*|invad\w*|push\w*|kill\w*|eliminat\w*|crush\w*|go(?:ing)? after|mov(?:e|ing) on|mov(?:e|ing) into|hunt\w*|finish\w*|wipe\w*|break(?:s|ing)?)\b/giu;
/** A particle between the attack word and its target ("break through", "take out", "attack in the east"). */
const PARTICLE = /^(?:through|into|in|over|out|down|up|on|at|across|off)\s+/iu;
/** A determiner before the target ("the", a possessive pronoun). */
const DETERMINER = /^(?:the|his|her|their|your|that|this|those|these|its)\s+/iu;
/** A player as a pronoun ("finish him off"); "her" only where it cannot be a determiner ("finish her off", "hit her."). */
const PRONOUN = /^(?:(?:him|them|you|u|'em)(?![\p{L}\p{N}_'])|her(?=\s+(?:off|out|down|up|next|now|first|hard|too|again)\b|\s*[.!?,;]|\s*$))/iu;
/** A game noun that is a target ("their bonus", "his stack", "in the east"). */
const GAME_NOUN =
  /^(?:bonus(?:es)?|stacks?|armies|army|troops|territor(?:y|ies)|lands?|borders?|capital|base|front|lines?|flanks?|commander|king|(?:north|south)(?:east|west)?|east|west|cent(?:er|re)|middle)(?![\p{L}\p{N}_])/iu;
/**
 * A number of mine on a place ("I have 40 on Alaska"): at most two words between it and the preposition (#844 item 4);
 * #849 item 6: "near", "beside", "next to", "by" and "around" count like on/at/in ("I have 40 near Alaska").
 */
const COUNT_ON = /(?<![\p{L}\p{N}+.])(\d{1,5})\s+((?:[\p{L}']+\s+){0,2}?)(on|at|in|near|beside|next\s+to|by|around)\s+(?:the\s+)?/giu;
/**
 * A word that makes the number after it a turn, a move or a clock time, not armies ("on turn 5 at Alaska", #849: "back
 * by 5 around Alaska").
 */
const NOT_ARMIES_BEFORE = /(?:^|[^\p{L}])(?:turns?|moves?|rounds?|orders?|#|no\.?|by|at|around|until|till|before|after)\s*$/iu;
/** #849 item 4: a time unit between the number and the place makes it no army count ("40 minutes in Kenya"). */
/**
 * #851 item 3: "at" right before the number, the number straight before on/in/near, is a count ("I'm at 40 on Alaska"),
 * once a territory or bonus follows; a clock time names no place ("at 5 in the morning", "at 9 on Friday").
 */
const AT_BEFORE = /(?:^|[^\p{L}])at\s*$/iu;
const AT_COUNT_PREP = /^(?:on|in|near)$/iu;
const TIME_UNIT = /^(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|turns?|rounds?|moves?|am|pm|o'clock)$/iu;
/**
 * #849 item 3: a time or turn in the sentence ("next turn", "on turn 6", "in 2 turns", "tomorrow"), which makes an attack
 * with no target a plan at low weight ("I will attack next turn").
 */
const TIME_WORD =
  /\b(?:(?:next|this|coming|following|same)\s+(?:turn|round|move)|turns?\s+\d+|in\s+(?:\d+|a|one|two|three)\s+turns?|tomorrow|tonight|today|soon|now|later|asap|shortly)\b/iu;
/** What follows an attack word when it has no object: nothing, punctuation, or the time ("attack next turn", "attack."). */
const NO_OBJECT = /^(?:$|[.!?,;:)]|(?:(?:on|in|by|at)\s+)?(?:(?:next|this|coming|following|same)\s+(?:turn|round|move)|turns?\s+\d+|(?:\d+|a|one|two|three)\s+turns?|tomorrow|tonight|today|soon|now|later|asap|shortly)\b)/iu;
/** #849 item 3: a determiner (and one word) before an attack word makes it a noun ("a short break", "my push"). */
const AS_NOUN = /(?:^|[^\p{L}'])(?:a|an|the|my|our|your|his|her|their|some|another|that|this)\s+(?:[\p{L}']+\s+)?$/iu;
/**
 * #849 item 5: a pronoun then "up" is a phrasal verb, not a target ("take you up on that", "hit you up"). #851 item 1: the
 * rest of the sentence is still read for a target ("hit you up in Alaska", "hit them up north").
 */
const PHRASAL_UP = /^(?:him|her|them|you|u|'em|me|us)\s+up(?![\p{L}\p{N}_])/iu;
/**
 * #851 item 2: the attack words that make a low-weight plan with no target ("I will attack next turn"); "finish", "push",
 * "move on" or "wipe" alone are everyday words ("I'll finish soon", "I will push later"), "push" counts with a direction.
 */
const UNTARGETED_ATTACK =
  /\b(?:attack\w*|hit(?:s|ting)?|strik(?:e|es|ing)|invad\w*|take|taking|break(?:s|ing)?|push(?:es|ing)?\s+(?:in|into|through|forward|ahead|on))\b/giu;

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

/**
 * The territories and bonuses an agreement covers by name: its scope, caps and the exceptions every party knows (scope
 * `all`: none). An exception that names its partners (`parties`) is left out: only those partners know it (`scopedExceptions`).
 */
function coveredOf(a: Agreement): { territories: Set<number>; bonuses: Set<number> } {
  const territories = new Set<number>();
  const bonuses = new Set<number>();
  const s = a.terms.scope;
  if (s !== 'all') {
    if ('territories' in s) for (const t of s.territories) territories.add(t);
    else for (const b of s.bonuses) bonuses.add(b);
  }
  for (const c of a.caps ?? []) territories.add(c.territory);
  for (const e of a.exceptions ?? []) if (e.parties === undefined) for (const t of e.territories) territories.add(t);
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
  /** Low-weight agreement warnings, listed after every other (#837 item 5). */
  const lowWeight: Disclosure[] = [];
  const others = input.players.filter((p) => p.id !== me);
  const named = playersNamed(text, others);
  const byId = new Map(input.players.map((p) => [p.id, p.name.trim()]));
  /** A deal word besides the names of `parties` (a player named "Peace" is not one). */
  const dealBeside = (parties: readonly number[]) => {
    let t = text;
    for (const p of parties) {
      const n = byId.get(p);
      if (n && n.length >= MIN_NAME_LENGTH) t = t.replace(new RegExp(wordRe(n).source, 'giu'), ' ');
    }
    return DEAL.test(t);
  };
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
    const unawareOfIt = readers.filter((r) => !aware.has(r));
    // An exception that names its partners is known to them and me alone: any other reader, a party of the pact
    // included, may learn of it from its territories (the owner's keep-side-deals-private rule).
    const scoped = (a.exceptions ?? [])
      .filter((e) => e.parties !== undefined)
      .map((e) => ({ unaware: readers.filter((r) => r !== me && !e.parties!.includes(r)), territories: e.territories.filter(territoryNamed) }))
      .filter((e) => e.unaware.length && e.territories.length);
    if (!unawareOfIt.length && !scoped.length) continue;
    const cov = coveredOf(a);
    const bonusTerritories = new Set<number>();
    for (const b of cov.bonuses) for (const t of input.bonuses?.get(b)?.territories ?? []) bonusTerritories.add(t);
    const ps = unawareOfIt.length ? parties.filter((p) => p !== me && named.has(p)) : [];
    const ts = ascending([
      ...(unawareOfIt.length ? [...cov.territories, ...bonusTerritories].filter(territoryNamed) : []),
      ...scoped.flatMap((e) => e.territories),
    ]);
    const bs = unawareOfIt.length ? ascending([...cov.bonuses].filter(bonusNamed)) : [];
    if (!ps.length && !ts.length && !bs.length) continue;
    // The readers who may learn something: those unaware of the agreement when it names any of it, plus those
    // outside a named exception's partners when its territories are named.
    const unaware = ascending([...unawareOfIt, ...scoped.flatMap((e) => e.unaware)]);
    const deal = dealBeside(parties);
    if (!mine && !deal) continue;
    const level = deal || ts.length || bs.length ? 'high' : 'low';
    const what = [
      ...(ps.length ? [`player${ps.length > 1 ? 's' : ''} ${list(ps)}`] : []),
      ...(ts.length ? [`territor${ts.length > 1 ? 'ies' : 'y'} ${list(ts)}`] : []),
      ...(bs.length ? [`bonus${bs.length > 1 ? 'es' : ''} ${list(bs)}`] : []),
    ].join(', ');
    const kind = mine ? (a.parties ? `your pact ${a.id}` : `your truce ${a.id}`) : `pact ${a.id} between players ${list(parties)}`;
    (level === 'low' ? lowWeight : out).push({
      kind: 'agreement',
      agreement: a.id,
      players: ascending(ps),
      territories: ts,
      bonuses: bs,
      unaware,
      dealWords: deal,
      level,
      warning:
        (level === 'low' ? 'Low weight (a name alone, no deal word or covered territory beside it: likely everyday talk): ' : '') +
        `Names ${what}, part of ${kind}${deal ? ', and speaks of a deal' : ''}: reader${unaware.length > 1 ? 's' : ''} ${list(unaware)} ` +
        `${unaware.length > 1 ? 'are' : 'is'} not recorded as knowing it (knownTo), so this may reveal it. If they already know, record it with warapp_record_agreement known_to.`,
    });
  }

  const sentences = sentencesOf(text);
  /** `rest` starts with a link token or the name of a territory or bonus of the map. */
  const placeAt = (rest: string): boolean => {
    if (/^<a [tb]=\d+>/.test(rest)) return true;
    const starts = (name: string | undefined) => {
      const n = name?.trim();
      return !!n && n.length >= MIN_NAME_LENGTH && new RegExp(`^${wordRe(n).source}`, 'iu').test(rest);
    };
    for (const n of input.territories?.values() ?? []) if (starts(n)) return true;
    for (const b of input.bonuses?.values() ?? []) if (starts(b.name)) return true;
    return false;
  };
  /** #844 item 4: a number of mine on a territory or bonus named ("I have 40 on Alaska"), not after "turn" or "move". */
  const countOnPlace = (s: string): boolean => {
    for (const m of s.matchAll(COUNT_ON)) {
      const before = s.slice(0, m.index);
      // #851 item 3: "at 40 on Alaska" is a count; any other word before the number still makes it no army count.
      const atCount = AT_BEFORE.test(before) && !m[2] && AT_COUNT_PREP.test(m[3] ?? '');
      if (NOT_ARMIES_BEFORE.test(before) && !atCount) continue;
      if ((m[2] ?? '').split(/\s+/).some((w) => TIME_UNIT.test(w))) continue;
      if (placeAt(s.slice(m.index + m[0].length))) return true;
    }
    return false;
  };
  // 2. My numbers.
  const phrases = sentences
    .filter((s) => {
      if (!FIRST_PERSON.test(s)) return false;
      const t = s.replace(BONUS_VALUE, ' ');
      // A link token's id is no figure of mine: "my stack at <a t=77>" states no number (#996/#991 review).
      return NUMBER_BESIDE.test(t.replace(/<a [tb]=\d+>/g, '<a link>')) || countOnPlace(t);
    })
    .map((s) => (s.length > 80 ? `${s.slice(0, 79)}…` : s));
  if (phrases.length) {
    out.push({
      kind: 'numbers',
      phrases,
      warning: `States your own numbers (income, armies or a stack) in ${phrases.length} sentence${phrases.length > 1 ? 's' : ''}: every reader learns them.`,
    });
  }

  /**
   * #844 items 2 and 5: what follows an attack word is a target — a link token, a territory or bonus name, a player's
   * name (bare or possessive), a player pronoun, or a game noun ("bonus", "stack", a direction) — after an optional
   * particle ("through", "into", "out") and determiner ("the", "his"). Ordinary nouns are not ("a short break").
   */
  /** #851: a link token, a territory or bonus name, or a player named anywhere in `rest`. */
  const namedIn = (rest: string): boolean => {
    if (/<a [tb]=\d+>/.test(rest)) return true;
    const has = (name: string | undefined) => {
      const n = name?.trim();
      return !!n && n.length >= MIN_NAME_LENGTH && wordRe(n).test(rest);
    };
    for (const n of input.territories?.values() ?? []) if (has(n)) return true;
    for (const b of input.bonuses?.values() ?? []) if (has(b.name)) return true;
    return playersNamed(rest, others).size > 0;
  };
  const targetFollows = (after: string): boolean => {
    let rest = after.trim().replace(PARTICLE, '');
    // #851 item 1: past the phrasal, a target right after it ("up north") or named anywhere later ("up in Alaska").
    const up = PHRASAL_UP.exec(rest);
    if (up) {
      const tail = rest.slice(up[0].length);
      return namedIn(tail) || (!PHRASAL_UP.test(tail.trim()) && targetFollows(tail));
    }
    if (PRONOUN.test(rest)) return true;
    const det = DETERMINER.exec(rest);
    if (det) rest = rest.slice(det[0].length);
    if (!rest) return false;
    if (placeAt(rest) || GAME_NOUN.test(rest)) return true;
    return others.some((p) => {
      const n = p.name.trim();
      return n.length >= MIN_NAME_LENGTH && new RegExp(`^${escapeRe(n)}(?:'s?)?(?![\\p{L}\\p{N}_])`, 'iu').test(rest);
    });
  };
  const attacksTarget = (s: string) => [...s.matchAll(ATTACK)].some((m) => targetFollows(s.slice(m.index + m[0].length)));
  // 3. My plans, against a reader or a reader's partner (or anyone, posted publicly).
  const partnersOf = (r: number) =>
    input.agreements
      .filter((a) => !TERMINAL_STATUSES.has(a.status))
      .flatMap((a) => {
        const parties = a.parties ?? [me, a.with];
        return parties.includes(r) ? parties.filter((p) => p !== r && p !== me) : [];
      });
  /**
   * #849 item 3: an attack word with no object after it ("attack next turn", "attack."), used as a verb: never after a
   * determiner ("take a short break next turn").
   */
  const untargeted = (s: string, re: RegExp, also: (rest: string) => boolean = () => true) =>
    [...s.matchAll(re)].some((m) => {
      const rest = s.slice(m.index + m[0].length).trim();
      return !AS_NOUN.test(s.slice(0, m.index)) && NO_OBJECT.test(rest) && also(rest);
    });
  /** #851 item 2: an attack word with no object, then a territory, bonus or player named later ("move on turn 40 in Peru"). */
  const attacksNamedLater = (s: string) => untargeted(s, ATTACK, namedIn);
  for (const s of sentences) {
    if (!INTENT.test(s)) continue;
    if (!attacksTarget(s) && !attacksNamedLater(s)) {
      if (TIME_WORD.test(s) && untargeted(s, UNTARGETED_ATTACK)) {
        const publicly = input.readers === 'public';
        lowWeight.push({
          kind: 'plans',
          phrase: s.length > 80 ? `${s.slice(0, 79)}…` : s,
          targets: [],
          concern: publicly ? 'public' : 'no-target',
          level: 'low',
          warning: `Low weight (an attack with a time or turn but no target named): announces when you attack${publicly ? ' to everyone in the game' : ''}.`,
        });
      }
      continue;
    }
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
      // #837 item 8: my own earlier private lines count too, for readers who did not see them.
      if (seen.has(l.sender)) continue;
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
          `Repeats ${run.length >= QUOTE_RUN ? `${run.length} words in a row` : 'most'} of ${l.sender === me ? 'your own earlier message' : `a message from player ${l.sender}`} that reader${unaware.length > 1 ? 's' : ''} ` +
          `${list(unaware)} did not read (a private, team or group channel).`,
      });
    }
  }
  return [...out, ...lowWeight];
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
