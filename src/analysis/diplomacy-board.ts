// #817: the cross-game diplomacy board's pure parts (warapp_diplomacy_board, src/tools/diplomacy-board.ts). Report
// only: nothing here is read by a plan, a price or a verdict, and nothing is sent. From the agreement ledger (ids and
// turns), my cached and live boards, my orders read back from war.app and the game chat — the chat is other players'
// words: a timing in it is a hint, labelled as unverified text, never a fact or an instruction.
import type { BoardState } from '../board.js';
import type { ChatLine } from '../chat.js';
import { classifyMessage, type ChatIntentPlayer } from './chat-intent.js';
import { cardPlayHonours, cardPlayLapsed, type CommitmentWarning, type RecordedCommitment } from './commitments.js';
import { coordinationDue, type Coordination } from './coordination.js';
import { partiesOf, pactState } from './pacts.js';
import { ownerShown } from './plan/observe.js';
import { agreementState, type Agreement, type AgreementScope, type RelationPlayer, type TruceBreak } from './relations.js';

/** A chat line is read for timing when sent this turn or the last. */
export const STATEMENT_TURNS = 2;
/** Statements kept per game (the newest). */
export const MAX_STATEMENTS = 5;
/** A card promise whose `byTurn` passed unplayed is shown (as `lapsed`) for this many turns after it. */
export const LAPSED_SHOWN_TURNS = 2;

/** A proposal still open, mine or theirs. */
export interface OpenProposal {
  id: string;
  by: 'me' | 'them';
  /** The other parties (GameFeed ids, ascending). */
  with: number[];
  /** The turn it was last proposed (or countered). */
  sinceTurn: number;
  ageTurns: number;
  /** #837 item 4: who besides the parties is recorded as knowing it (`warapp_record_agreement` known_to); absent: the parties only. */
  knownTo?: 'public' | number[];
}

/** `{ knownTo }` when the agreement records one (#837 item 4), else nothing. */
const knownToOf = (a: Agreement) => (a.knownTo === undefined ? {} : { knownTo: a.knownTo === 'public' ? ('public' as const) : [...a.knownTo] });

/** The proposals in the ledger still open on `turn`, two-party truces first, then pacts; by id. */
export function openProposals(
  agreements: readonly Agreement[],
  pacts: readonly Agreement[] | undefined,
  turn: number,
  players: readonly RelationPlayer[],
  me: number,
): OpenProposal[] {
  const out: OpenProposal[] = [];
  for (const a of [...agreements, ...(pacts ?? [])]) {
    if (a.status !== 'proposed-by-me' && a.status !== 'proposed-by-them') continue;
    const phase = a.parties !== undefined ? pactState(a, turn, players, me).phase : agreementState(a, turn, players).phase;
    if (phase !== 'proposed') continue;
    const sinceTurn = [...a.history].reverse().find((h) => h.status === a.status)?.turn ?? a.createdTurn;
    out.push({
      id: a.id,
      by: a.status === 'proposed-by-me' ? 'me' : 'them',
      with: a.parties !== undefined ? partiesOf(a, me).filter((p) => p !== me) : [a.with],
      sinceTurn,
      ageTurns: Math.max(0, turn - sinceTurn),
      ...knownToOf(a),
    });
  }
  return out;
}

/** One thing that binds me (or a partner) this turn. Ids only. */
export type DueItem =
  | { kind: 'truce'; agreement: string; with: number; state: 'active' | 'notice'; endsTurn?: number; untilTurn?: number; scope: AgreementScope; borderCap?: number; knownTo?: 'public' | number[] }
  /** `leave`: the most armies I promised to keep there; `commitment`: the chat commitment that promised it (it is then checked); `backfilled`: that commitment was recorded after the fact (warapp_record_agreement). */
  | { kind: 'exception'; agreement: string; id: string; with: number; direction: 'mine' | 'theirs'; territories: number[]; toTurn: number; leave?: number; commitment?: string; backfilled?: true }
  /**
   * A card I promised to play (warapp_send_chat `card-play`), not yet played: `held` whether I hold a whole one now
   * (`null`: the hand was not read), `byTurn` its last turn (absent: once complete), `lapsed` once that turn passed,
   * `backfilled` when it was recorded after the fact (warapp_record_agreement).
   */
  | { kind: 'card-play'; commitment: string; card: string; with?: number; players?: number[]; among?: number[]; held: boolean | null; byTurn?: number; lapsed?: true; backfilled?: true }
  | { kind: 'cap'; agreement: string; with: number; territory: number; max: number }
  | { kind: 'no-attack'; commitment: string; with: number; scope: AgreementScope; toTurn: number }
  | { kind: 'will-attack'; commitment: string; with?: number; territory?: number }
  | { kind: 'coordination'; id: string; with: number; target: number; mine: number[]; theirs: number[]; turn?: number };

/**
 * What binds this turn: each truce with me active or in notice (a pact as its pairwise truces, `ledgerTruces`), with
 * its exceptions in force and territory caps; my `no-attack` promises still running and `will-attack` ones for this
 * turn; and the coordination notes due (`coordinationDue`). In that order.
 */
export function dueThisTurn(input: {
  truces: readonly Agreement[];
  commitments: readonly RecordedCommitment[] | undefined;
  coordination: readonly Coordination[] | undefined;
  turn: number;
  players: readonly RelationPlayer[];
  /** The whole cards I hold (names), when the hand was read: a card promise's `held`. */
  held?: readonly string[] | undefined;
}): DueItem[] {
  const { turn } = input;
  const out: DueItem[] = [];
  for (const a of input.truces) {
    const st = agreementState(a, turn, input.players);
    if (st.phase !== 'active' && st.phase !== 'notice') continue;
    out.push({
      kind: 'truce',
      agreement: a.id,
      with: a.with,
      state: st.phase,
      ...(st.endsTurn !== undefined ? { endsTurn: st.endsTurn } : {}),
      ...(a.terms.untilTurn !== undefined ? { untilTurn: a.terms.untilTurn } : {}),
      scope: a.terms.scope,
      ...(a.terms.borderCap !== undefined ? { borderCap: a.terms.borderCap } : {}),
      ...knownToOf(a),
    });
    for (const e of a.exceptions ?? [])
      if (e.fromTurn <= turn && turn <= e.toTurn) {
        const link = input.commitments?.find((c) => c.kind === 'exception' && c.agreement === a.id && c.exception === e.id);
        out.push({
          kind: 'exception',
          agreement: a.id,
          id: e.id,
          with: a.with,
          direction: e.direction,
          territories: [...e.territories],
          toTurn: e.toTurn,
          ...(e.leave !== undefined ? { leave: e.leave } : {}),
          ...(link ? { commitment: link.id, ...(link.kind === 'exception' && link.backfilled ? { backfilled: true as const } : {}) } : {}),
        });
      }
    for (const c of a.caps ?? []) out.push({ kind: 'cap', agreement: a.id, with: a.with, territory: c.territory, max: c.max });
  }
  for (const c of input.commitments ?? []) {
    if (c.kind === 'will-attack' && c.turn === turn)
      out.push({ kind: 'will-attack', commitment: c.id, ...(c.with !== undefined ? { with: c.with } : {}), ...(c.territory !== undefined ? { territory: c.territory } : {}) });
    else if (c.kind === 'no-attack' && c.fromTurn <= turn && turn <= c.toTurn)
      out.push({ kind: 'no-attack', commitment: c.id, with: c.with, scope: c.scope, toTurn: c.toTurn });
    else if (c.kind === 'card-play' && c.fulfilledTurn === undefined && (c.due === 'when-complete' || turn <= c.due.byTurn + LAPSED_SHOWN_TURNS))
      out.push({
        kind: 'card-play',
        commitment: c.id,
        card: c.card,
        ...(c.with !== undefined ? { with: c.with } : {}),
        ...(c.players ? { players: [...c.players] } : {}),
        ...(c.among ? { among: [...c.among] } : {}),
        held: input.held ? input.held.includes(c.card) : null,
        ...(c.due !== 'when-complete' ? { byTurn: c.due.byTurn } : {}),
        ...(cardPlayLapsed(c, turn) ? { lapsed: true as const } : {}),
        ...(c.backfilled ? { backfilled: true as const } : {}),
      });
  }
  for (const k of input.coordination ?? [])
    if (coordinationDue(k, turn))
      out.push({ kind: 'coordination', id: k.id, with: k.with, target: k.target, mine: [...k.mine], theirs: [...k.theirs], ...(k.turn !== undefined ? { turn: k.turn } : {}) });
  return out;
}

/** A timing a chat line states: a move number (or the first/last move), or a turn (absolute, or from the turn sent). */
export type Timing = { kind: 'move'; move: number | 'last'; bound?: 'by' | 'after' | 'before' } | { kind: 'turn'; turn?: number; offset?: number };

const WORD_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
const ORDINAL_WORDS: Record<string, number> = {
  second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
};
/** A preposition that makes "move N" a timing ("by move 4"), not a verb ("I'll move 4 armies"). */
const PREP = '(by|before|after|on|at|in|until|till)';
const OWNER = '(?:(my|our|your|his|her|their|the)\\s+)?';
/** A count of armies after the number: "move 10 armies" is a verb with an amount, never a move number (#829 item 2). */
const AMOUNT = '(?!\\s*(?:armies|army|troops?|units?|men|soldiers|stacks?|guys)\\b)';
const POST = '(?:\\s*or\\s*(earlier|sooner|before|later|after))?';
/**
 * #837 item 6: a move told in the past tense ("the last move I made", "my last move was", "on move 3 you took") is no
 * timing: the phrase is followed by a subject and a past verb, or by was/were. #844: a comma may come first ("my last
 * move, which I made, hit X"; "on move 3, I took").
 */
const PAST =
  "(?!\\s*,?\\s+(?:(?:that|which)\\s+)?(?:(?:i|you|he|she|they|we|it|u)\\s+(?:just\\s+)?(?:made|did|played|had|sent|took|used|hit|attacked|tried|moved|went)|was|were)\\b)";
const NUMBERED = new RegExp(`\\b(?:${PREP}\\s+)?${OWNER}(?:move|order)\\s*(#\\s*|no\\.?\\s*|number\\s*)?(\\d{1,3})\\b${AMOUNT}${POST}${PAST}`, 'g');
const ORDINAL = new RegExp(
  `\\b(?:${PREP}\\s+)?${OWNER}(first|1st|last|final|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|(\\d{1,2})(?:st|nd|rd|th))\\s+(?:move|order)s?\\b${POST}${PAST}`,
  'g',
);

function boundOf(pre: string | undefined, post: string | undefined): 'by' | 'after' | 'before' | undefined {
  if (pre === 'by' || pre === 'until' || pre === 'till' || post === 'earlier' || post === 'sooner' || post === 'before') return 'by';
  if (pre === 'after' || post === 'later' || post === 'after') return 'after';
  return pre === 'before' ? 'before' : undefined;
}

/**
 * The timings `text` states, move numbers first (in the order written), then first/last move, then turns. Never throws.
 * #829 item 2: "move" and "order" are verbs too, so a number is a move number only in timing phrasing — after a
 * preposition ("by/after/on/before move N", "on my move N"), before "or earlier/later", or marked ("move #N") — and
 * never when armies follow it ("I'll move 10 armies", "order 5 troops"). Ordinals count ("my 2nd move", "the third
 * order"; "first"/"last" alone as before), one past the first only with an owner or a preposition ("a second move" is
 * no position). Every timing on the line is kept, each once (item 15).
 */
export function timingsIn(text: string): Timing[] {
  const s = ` ${String(text).toLowerCase().replace(/\s+/g, ' ')} `;
  const numbered: { at: number; t: Timing }[] = [];
  const ends: Timing[] = [];
  const add = (list: { at: number; t: Timing }[] | Timing[], at: number, t: Timing) => {
    const all = [...numbered.map((x) => x.t), ...ends];
    if (all.some((e) => e.kind === 'move' && t.kind === 'move' && e.move === t.move && e.bound === t.bound)) return;
    if (list === ends) ends.push(t);
    else numbered.push({ at, t });
  };
  for (const m of s.matchAll(NUMBERED)) {
    const [, pre, , marker, n, post] = m;
    if (!pre && !marker && !post) continue;
    const bound = boundOf(pre, post);
    add(numbered, m.index, { kind: 'move', move: Number(n), ...(bound ? { bound } : {}) });
  }
  for (const m of s.matchAll(ORDINAL)) {
    const [, pre, owner, word, digits, post] = m;
    const n = word === 'first' || word === '1st' ? 1 : word === 'last' || word === 'final' ? 'last' : digits !== undefined ? Number(digits) : ORDINAL_WORDS[word!];
    if (n === undefined) continue;
    const bound = boundOf(pre, post);
    const t: Timing = { kind: 'move', move: n, ...(bound ? { bound } : {}) };
    if (n === 1 || n === 'last') add(ends, m.index, t);
    else if (pre || owner) add(numbered, m.index, t);
  }
  const turns: Timing[] = [];
  if (/\bthis turn\b/.test(s)) turns.push({ kind: 'turn', offset: 0 });
  if (/\bnext turn\b/.test(s)) turns.push({ kind: 'turn', offset: 1 });
  for (const m of s.matchAll(/\bin (\d|one|two|three|four|five) turns?\b/g)) turns.push({ kind: 'turn', offset: WORD_NUMBERS[m[1]!] ?? Number(m[1]) });
  for (const m of s.matchAll(/\bturn (\d{1,4})\b/g)) turns.push({ kind: 'turn', turn: Number(m[1]) });
  return [...numbered.sort((a, b) => a.at - b.at).map((x) => x.t), ...ends, ...turns];
}

/** A partner's chat line that states a timing: unverified text. */
export interface Statement {
  /** The sender (GameFeed id). */
  from: number;
  /** Whether the sender is a partner (the ledger names it); else another player (#829 item 11). */
  partner: boolean;
  /** The turn being played when it was sent (GameFeed's chat turn + 1, UNVERIFIED numbering); null when not given. */
  sentTurn: number | null;
  /** The turn its first turn timing names, else the turn sent; null when unknown. */
  forTurn: number | null;
  timings: Timing[];
  /** Territory ids it names (the chat classifier's mentions). */
  territories: number[];
  /** The line's index in the chat (oldest first), for the caller to show its text. */
  line: number;
}

/**
 * The partners' chat lines (`partners`, GameFeed ids) that state a timing, newest first, then (#829 item 11) those of
 * `others` (the other players, so a timing stated in a game with nothing recorded shows), newest first; at most `max`
 * ({@link MAX_STATEMENTS}) in all, partners' first: sent this turn or the last when the feed gives a turn (and not
 * about a turn already past), else the newest lines. Never throws on a strange line.
 */
export function partnerStatements(
  lines: readonly ChatLine[],
  ctx: {
    partners: ReadonlySet<number>;
    /** A sender's GameFeed id from its in-game id (`undefined`: not a seat). */
    feedIdOf: (inGame: number) => number | undefined;
    turn: number;
    players: readonly ChatIntentPlayer[];
    territories: readonly { id: number; name: string }[];
    /** Other players whose lines are read after the partners' (GameFeed ids). */
    others?: ReadonlySet<number>;
    max?: number;
  },
): Statement[] {
  const out: Statement[] = [];
  const max = ctx.max ?? MAX_STATEMENTS;
  let partnerCount = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (l.sender === null) continue;
    const from = ctx.feedIdOf(l.sender);
    if (from === undefined) continue;
    const partner = ctx.partners.has(from);
    if (!partner && !ctx.others?.has(from)) continue;
    if (partner ? partnerCount >= max : out.length - partnerCount >= max) continue;
    const sentTurn = l.turn === null ? null : l.turn + 1;
    if (sentTurn !== null && sentTurn < ctx.turn - (STATEMENT_TURNS - 1)) continue;
    const timings = timingsIn(l.text);
    if (!timings.length) continue;
    const t = timings.find((x): x is Extract<Timing, { kind: 'turn' }> => x.kind === 'turn');
    const forTurn = t?.turn ?? (t?.offset !== undefined ? (sentTurn === null ? null : sentTurn + t.offset) : sentTurn);
    if (forTurn !== null && forTurn < ctx.turn) continue;
    const territories = classifyMessage(l.text, { players: ctx.players, territories: ctx.territories }).mentions.territories;
    out.push({ from, partner, sentTurn, forTurn, timings, territories, line: i });
    if (partner) partnerCount++;
  }
  // Partners' lines first, each group newest first (the order read), cut to `max`.
  return [...out.filter((x) => x.partner), ...out.filter((x) => !x.partner)].slice(0, max);
}

/** What a partner did on the turn just played, read from my board before it and the board after. */
export interface AllyMove {
  with: number;
  kind: 'took-from-me' | 'coordination-kept' | 'coordination-not-taken' | 'coordination-unseen';
  territories: number[];
  /** `took-from-me`: the `theirs` exception that allowed it (`agreement/exception`). */
  allowedBy?: string;
  coordination?: string;
}

const ownerOf = (b: BoardState, id: number): number | 'neutral' | null => {
  const t = ownerShown(b.territories.find((x) => x.territoryId === id));
  if (!t) return null;
  return t.owner.kind === 'player' ? t.owner.playerId : 'neutral';
};

/**
 * Each partner's moves on `lastTurn`: territories it took from me (an allowed one apart, by the `theirs` exception in
 * force that turn), and for each coordination due that turn which of its `theirs` territories it now holds, does not,
 * or the fog hides. Partners in the order given.
 */
export function alliesLastTurn(input: {
  me: number;
  partners: readonly number[];
  before: BoardState;
  after: BoardState;
  lastTurn: number;
  truces: readonly Agreement[];
  coordination: readonly Coordination[] | undefined;
}): AllyMove[] {
  const { me, before, after, lastTurn } = input;
  const out: AllyMove[] = [];
  const minePrev = before.territories.filter((t) => ownerOf(before, t.territoryId) === me).map((t) => t.territoryId);
  for (const p of input.partners) {
    const taken = minePrev.filter((id) => ownerOf(after, id) === p).sort((a, b) => a - b);
    const allowed = new Map<string, number[]>();
    for (const a of input.truces.filter((x) => x.with === p))
      for (const e of a.exceptions ?? [])
        if (e.direction === 'theirs' && e.fromTurn <= lastTurn && lastTurn <= e.toTurn)
          for (const id of taken) if (e.territories.includes(id) && ![...allowed.values()].some((v) => v.includes(id))) allowed.set(`${a.id}/${e.id}`, [...(allowed.get(`${a.id}/${e.id}`) ?? []), id]);
    const plain = taken.filter((id) => ![...allowed.values()].some((v) => v.includes(id)));
    if (plain.length) out.push({ with: p, kind: 'took-from-me', territories: plain });
    for (const [by, ts] of allowed) out.push({ with: p, kind: 'took-from-me', territories: ts, allowedBy: by });
    for (const k of input.coordination ?? []) {
      if (k.with !== p || !(k.turn === undefined ? k.doneTurn === undefined || k.doneTurn >= lastTurn : k.turn === lastTurn)) continue;
      const kept = k.theirs.filter((id) => ownerOf(after, id) === p);
      const not = k.theirs.filter((id) => {
        const o = ownerOf(after, id);
        return o !== null && o !== p;
      });
      const unseen = k.theirs.filter((id) => ownerOf(after, id) === null);
      if (kept.length) out.push({ with: p, kind: 'coordination-kept', coordination: k.id, territories: kept });
      if (not.length) out.push({ with: p, kind: 'coordination-not-taken', coordination: k.id, territories: not });
      if (unseen.length) out.push({ with: p, kind: 'coordination-unseen', coordination: k.id, territories: unseen });
    }
  }
  return out;
}

/** One verdict on my orders: an item of {@link dueThisTurn} by id, or a statement by its chat line. */
export interface OrderCheck {
  /** The agreement, commitment or coordination id; `line <n>` for a statement. */
  item: string;
  /** `pending`: a card promise not yet due or not yet held; `lapsed`: one whose last turn passed unplayed (never a break). */
  verdict: 'honours' | 'breaks' | 'missing' | 'unchecked' | 'timing' | 'pending' | 'lapsed';
  /** My move orders involved, by position among my moves (1-based, as the move sequence counts them). */
  orders?: number[];
  /** A coordination: the territories of mine no order attacks. */
  missing?: number[];
  /** A statement: the partner's stated move, and where each of `orders` runs against it. */
  theirMove?: number;
  runs?: ('before' | 'same-round' | 'after')[];
}

/**
 * My orders against what binds this turn: each truce (`breaks`: `truceBreaksIn`), each `no-attack` and `will-attack`
 * (`warnings`: `commitmentWarnings`; an `unchecked` warning stays unchecked), each coordination's `mine` territories
 * (each attacked, or `missing`); and for each statement naming a move number and territories, my attacks into those
 * territories and whether each runs before, in the same round as, or after that move (the verified snake: a player's
 * j-th move runs in round j; card plays not counted). Caps and exceptions are not checked here. `moves`: my move
 * orders in order (a `transfer-only` attacks nothing). Only statements for `turn` are checked (#821): one about another
 * turn ("move 2 next turn") says nothing of this turn's orders; one whose turn is unknown (`forTurn` null) is checked.
 */
export function orderChecks(input: {
  /** The turn being played. */
  turn: number;
  due: readonly DueItem[];
  moves: readonly { from: number; to: number; mode?: string }[];
  breaks: readonly TruceBreak[];
  warnings: readonly CommitmentWarning[];
  statements: readonly (Omit<Statement, 'partner'> & { partner?: boolean })[];
  /** My card plays this turn (card name, players by GameFeed id): a card promise is checked only with them. */
  cardPlays?: readonly { card: string; players: readonly number[] }[] | undefined;
}): OrderCheck[] {
  const attacks = (targets: ReadonlySet<number>) =>
    input.moves.flatMap((m, i) => (m.mode !== 'transfer-only' && targets.has(m.to) ? [i + 1] : []));
  const out: OrderCheck[] = [];
  for (const d of input.due) {
    if (d.kind === 'truce') {
      const b = input.breaks.find((x) => x.agreement === d.agreement && x.with === d.with);
      out.push(b ? { item: d.agreement, verdict: 'breaks', orders: b.moves.map((m) => m.index + 1) } : { item: d.agreement, verdict: 'honours' });
    } else if (d.kind === 'no-attack' || d.kind === 'will-attack') {
      const w = input.warnings.find((x) => x.commitment === d.commitment);
      if (!w) {
        const hit = d.kind === 'will-attack' && d.territory !== undefined ? attacks(new Set([d.territory])) : [];
        out.push({ item: d.commitment, verdict: 'honours', ...(hit.length ? { orders: hit } : {}) });
      } else if (d.kind === 'will-attack') out.push({ item: d.commitment, verdict: 'missing' });
      else out.push({ item: d.commitment, verdict: w.unchecked ? 'unchecked' : 'breaks', orders: w.moves.map((m) => m.index + 1) });
    } else if (d.kind === 'card-play') {
      // Kept (a play on a promised target), lapsed, or not: missing when held and due now, pending otherwise.
      const played = input.cardPlays?.some((p) => cardPlayHonours(d, p));
      const verdict: OrderCheck['verdict'] = d.lapsed
        ? 'lapsed'
        : input.cardPlays === undefined
          ? 'unchecked'
          : played
            ? 'honours'
            : d.held === null
              ? 'unchecked'
              : !d.held
                ? 'pending'
                : d.byTurn === undefined || d.byTurn === input.turn
                  ? 'missing'
                  : 'pending';
      out.push({ item: d.commitment, verdict });
    } else if (d.kind === 'exception' && d.commitment !== undefined) {
      // A handover I promised in chat: my orders leave more than `leave` there, or attack one the partner holds.
      const ws = input.warnings.filter((w) => w.commitment === d.commitment);
      const hard = ws.filter((w) => !w.unchecked);
      const orders = [...new Set((hard.length ? hard : ws).flatMap((w) => w.moves.map((m) => m.index + 1)))].sort((x, y) => x - y);
      out.push(ws.length ? { item: d.commitment, verdict: hard.length ? 'breaks' : 'unchecked', ...(orders.length ? { orders } : {}) } : { item: d.commitment, verdict: 'honours' });
    } else if (d.kind === 'coordination' && d.mine.length) {
      const hit = attacks(new Set(d.mine));
      const missing = d.mine.filter((t) => !attacks(new Set([t])).length);
      out.push({ item: d.id, verdict: missing.length ? 'missing' : 'honours', ...(hit.length ? { orders: hit } : {}), ...(missing.length ? { missing } : {}) });
    }
  }
  for (const s of input.statements) {
    if (!s.territories.length) continue;
    if (s.forTurn !== null && s.forTurn !== input.turn) continue;
    const orders = attacks(new Set(s.territories));
    if (!orders.length) continue;
    // #829 item 15: every move number the line states, each once.
    const numbers = [...new Set(s.timings.flatMap((t) => (t.kind === 'move' && typeof t.move === 'number' ? [t.move] : [])))];
    for (const n of numbers)
      out.push({
        item: `line ${s.line}`,
        verdict: 'timing',
        orders,
        theirMove: n,
        runs: orders.map((k) => (k < n ? 'before' : k === n ? 'same-round' : 'after')),
      });
  }
  return out;
}
