// B4 (docs/PLAN-TEAMS.md section 8): a message promises only what the plan does. The commitments a
// chat message declares — never read from its text, which is not parsed — are checked against this
// turn's orders (the plan made in the call, the orders the caller means to submit, or those already submitted) and the agreement ledger,
// recorded in the ledger as mine once the message is sent, and checked again when later orders are
// submitted (`commitmentWarnings`).
//
// Kinds:
// - `no-attack`: I will not attack the player's territories in `scope` this turn and the next
//   `turns - 1`. No order this turn may attack one.
// - `will-attack`: I will attack the player (any of its territories) or a territory this turn. An
//   order this turn must. Only this turn: no plan covers a later one.
// - `notice`: I am ending agreement A. It must be agreed (or already in my notice); the truce binds
//   until its agreed notice has run, so no order this turn may attack a covered territory, and a turn
//   the message names as its end must be the one the agreed notice gives: earlier is a surprise break,
//   later a promise the ledger does not keep (it frees the territories when the notice has run). A
//   truce with no notice (0 turns) ends with the message: it binds no more from this turn, so an
//   attack this turn breaks nothing.
// - `propose` / `accept`: a truce on structured terms. No order this turn may attack a territory it
//   covers. On send it creates or advances the agreement as warapp_record_agreement would. A truce
//   whose last turn (`untilTurn`) is before this one is refused; an accept compares only the terms it
//   restates.
//
// - `card-play` (promises that run past this turn): I will play a Diplomacy or Sanctions card on these players
//   (`players`, fixed) and one the partner picks (`among`), once a whole card is complete (`when-complete`) or by a turn
//   (`byTurn`). Refused when the card is not in the game, a target is not a player still playing or is on the wrong side
//   for the card (Sanctions on my side only when the game's percentage raises income; Diplomacy never between two of my
//   side), or `byTurn` is past. No order can carry it now, so it is checked against later orders only, by warnings:
//   held and due, not played. One whose `byTurn` passed unplayed is `lapsed` (owner decision: shown, never counted as a
//   break). A confirmed submit that plays it records `fulfilledTurn`.
// - `exception`: my partner on agreement A may take these covered territories of mine on these turns — written to the
//   agreement as a `theirs` exception (with `leave`, the most armies I keep there: "at most N", owner decision) and linked
//   from the commitment. Refused unless A is active or in notice, every territory mine and covered by A, the turns not
//   past, and the partner reads the message. Later orders are warned on (never refused) when they leave more than
//   `leave` there, or attack one the partner holds in the window.
//
// Audience (`MessageAudience`): a propose, accept or notice binds the ledger to the truce's partner,
// so the partner must read the message — the private recipient, any player on the public channel, a
// teammate on the team channel. Otherwise it is refused: recorded, it would put a truce in notice (or
// agree or propose one) that the partner never saw, and the ledger would later free its territories
// for a surprise break (D3). A no-attack or will-attack promise binds no agreement: it is a promise to
// whoever reads it, recorded and warned on whoever that is.
//
// N-way truces (#685, pacts of src/analysis/pacts.ts): `propose` with `players` (two or more others) creates one
// pact `p<n>` with me in it, `accept` agrees a pact proposal (by `agreement: "p<n>"` or by `players`), and
// `notice` on `p<n>` records my own notice — with `rest`, the owner's choice for the others, required while three
// or more parties are bound. Every party must read the message (a group holding all of them, or public), and no
// order this turn may attack a territory any party's truce covers.
//
// Fog: a territory a promise names (an explicit scope) whose owner is not shown may be the player's,
// so an order attacking it conflicts; under the scope `all`, orders into territories whose owner is not
// shown are named in the carried sentence, and in `commitmentWarnings`' (soft) warning, as not checked.
//
// Pure and deterministic like the planner (ids ascending, no I/O). Sentences name players and
// territories by id only: names are third-party text.
import type { BoardState } from '../board.js';
import type { MapGraph } from './graph.js';
import { ownerShown } from './plan/shared.js';
import { bonusTerritories } from './bonuses.js';
import { carriesTeam } from '../teams.js';
import { isPact, noticeEnds, pactState, partiesOf } from './pacts.js';
import {
  agreementState,
  coveredTerritories,
  MAX_PARTIES,
  newAgreement,
  partyRefusal,
  scopeRefusal,
  TERMINAL_STATUSES,
  transitionAgreement,
  type Agreement,
  type AgreementScope,
  type AgreementTerms,
  type PactRest,
  type RelationPlayer,
  withExceptions,
} from './relations.js';

/** Every commitment kind a message may declare. */
export const COMMITMENT_KINDS = ['no-attack', 'will-attack', 'notice', 'propose', 'accept', 'card-play', 'exception'] as const;
/** The cards a `card-play` promise may name: those played on players. */
export const PROMISED_CARDS = ['Diplomacy', 'Sanctions'] as const;
export type PromisedCard = (typeof PROMISED_CARDS)[number];
/** When a `card-play` promise is due: once a whole card is complete, or by a turn (inclusive). */
export type CardPlayDue = 'when-complete' | { byTurn: number };
/** The players a promised card goes on (Diplomacy two, Sanctions one). */
const CARD_SLOTS: Record<PromisedCard, number> = { Diplomacy: 2, Sanctions: 1 };
/** The game's cards as a `card-play` check reads them (`undefined`: the settings were not read). */
export interface CardsInPlay {
  /** The card names in play (`Diplomacy`, `Sanctions`, …). */
  inPlay: readonly string[];
  /** The Sanctions card's percentage (positive cuts income, negative raises it); `null` when unread. */
  sanctionsPercentage: number | null;
}
export type CommitmentKind = (typeof COMMITMENT_KINDS)[number];

/** The most turns a `no-attack` promise may run. */
export const MAX_NO_ATTACK_TURNS = 10;
/** The most commitments one message may declare. */
export const MAX_MESSAGE_COMMITMENTS = 10;

/** A commitment as a message declares it (players by GameFeed id, territories and bonuses by id). */
export type Commitment =
  | { kind: 'no-attack'; with: number; scope: AgreementScope; turns: number }
  | { kind: 'will-attack'; with?: number; territory?: number; turn?: number }
  /** `rest`: on a pact (#685), what becomes of the others (required while three or more parties are bound). */
  | { kind: 'notice'; agreement: string; endsTurn?: number; rest?: PactRest }
  | { kind: 'propose'; with: number; players?: undefined; terms: AgreementTerms }
  /** #685: a pact with me and `players` (two or more others). */
  | { kind: 'propose'; players: number[]; with?: undefined; terms: AgreementTerms }
  /** `terms`: what the message restates; a field not given is not compared (new terms take the defaults). `players`: a pact's other parties (#685). */
  | { kind: 'accept'; agreement?: string; with?: number; players?: number[]; terms?: Partial<AgreementTerms> }
  /** `with`: the player promised (optional); `players` fixed targets, `among` the partner's pick of one. */
  | { kind: 'card-play'; card: PromisedCard; with?: number; players?: number[]; among?: number[]; due: CardPlayDue }
  /** The partner on `agreement` may take `territories` (mine) on turns `fromTurn`–`toTurn`; `leave`: at most N armies kept there. */
  | {
      kind: 'exception';
      agreement: string;
      territories: number[];
      fromTurn: number;
      toTurn: number;
      leave?: number;
      /** On a pact: the partners it covers (absent: every partner); kept on the exception, and only they need read the message. On a truce: only its partner. */
      parties?: number[];
    };

/** A commitment as the ledger keeps it: name-free, with the turn it was sent and the turns it binds. */
export type RecordedCommitment = { id: string; sentTurn: number } & (
  | { kind: 'no-attack'; with: number; scope: AgreementScope; fromTurn: number; toTurn: number }
  | { kind: 'will-attack'; with?: number; territory?: number; turn: number }
  | { kind: 'notice'; agreement: string; with: number; endsTurn: number; parties?: number[] }
  | { kind: 'propose' | 'accept'; agreement: string; with: number; parties?: number[] }
  /** `fulfilledTurn`: the turn a confirmed submit played it. `backfilled`: recorded after the fact by warapp_record_agreement (no message sent then). */
  | { kind: 'card-play'; card: PromisedCard; with?: number; players?: number[]; among?: number[]; due: CardPlayDue; fulfilledTurn?: number; backfilled?: true }
  /** The link to the `theirs` exception (`exception`, its id on the agreement) the message wrote; `backfilled` as above. */
  | { kind: 'exception'; agreement: string; with: number; exception: string; parties?: number[]; backfilled?: true }
);
// #685: `parties` (a pact's other parties, ascending) is set only on a pact's commitment; `with` is then its lowest.

/** A recorded commitment before the ledger gives it an id. */
type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;
export type CommitmentRecord = WithoutId<RecordedCommitment>;

/** One order of mine this turn, as the check reads it. */
export interface OrderMove {
  from: number;
  to: number;
  /** A transfer-only order attacks nothing. */
  transferOnly?: boolean;
  /** The armies it sends, when known (an exception's leave count reads them). */
  armies?: number;
}

/** What an agreement change does to the ledger: the agreement after it, and as it stood. */
export interface AgreementChange {
  agreement: Agreement;
  before: Agreement | undefined;
  created: boolean;
}

/** Who reads a message: the whole game, one player privately (GameFeed id), a game group of players, or one team. */
export type MessageAudience =
  | { kind: 'public' }
  | { kind: 'private'; to: number }
  | { kind: 'group'; to: readonly number[] }
  | { kind: 'team'; team: number };

/**
 * Why a propose, accept or notice with `partner` cannot go to `audience`: the partner would never read
 * it. `undefined` when it reads it (the private recipient, a member of the game group, anyone on the public
 * channel, a player on the team the message goes to).
 */
export function audienceRefusal(audience: MessageAudience, partner: number, players: readonly RelationPlayer[], role = "the truce's partner"): string | undefined {
  const d3 = role === "the truce's partner" ? 'D3: a truce changes only with the partner told' : 'D3: a truce changes only with every party told';
  if (audience.kind === 'public') return undefined;
  if (audience.kind === 'private')
    return audience.to === partner ? undefined : `the message goes privately to player ${audience.to}, so player ${partner}, ${role}, would never read it (${d3})`;
  if (audience.kind === 'group') {
    return audience.to.includes(partner) ? undefined : `the message goes to a group of players ${listIds(audience.to)}, so player ${partner}, ${role}, would never read it (${d3})`;
  }
  const p = players.find((x) => x.id === partner);
  return p?.team === audience.team ? undefined : `the message goes to team ${audience.team} only, and player ${partner}, ${role}, is not on it: it would never read it (${d3})`;
}

/** Ids as a sentence lists them: `1`, `1 and 2`, `1, 2 and 3`. */
const listIds = (ids: readonly number[]) => (ids.length > 1 ? `${ids.slice(0, -1).join(', ')} and ${ids.at(-1)}` : String(ids[0]));

/** #685: the parties of `a` other than me, ascending: a pact's, else its partner. */
const partnersOf = (a: Agreement, me: number): number[] => (isPact(a) ? partiesOf(a, me).filter((p) => p !== me) : [a.with]);

/** #685: how a sentence names `a`: `pact p1 with players 20 and 30`, or `agreement a1 with player 20`. */
const agreementName = (a: Agreement, me: number) => (isPact(a) ? `pact ${a.id} with players ${listIds(partnersOf(a, me))}` : `agreement ${a.id} with player ${a.with}`);

export interface CommitmentContext {
  graph: MapGraph;
  /** My board at the start of this turn: whose a target is. */
  board: BoardState;
  me: number;
  turn: number;
  players: readonly RelationPlayer[];
  /** The ledger's agreements. */
  agreements: readonly Agreement[];
  /** The next agreement id for a ledger holding `agreements`. */
  nextAgreementId: (agreements: readonly Agreement[]) => string;
  /** #685: the ledger's pacts. */
  pacts?: readonly Agreement[] | undefined;
  /** #685: the next pact id for a ledger holding `pacts` (default: one above the highest). */
  nextPactId?: ((pacts: readonly Agreement[]) => string) | undefined;
  /** The game's cards, for a `card-play` (absent: not read, and a card promise is refused). */
  cards?: CardsInPlay | undefined;
  /**
   * warapp_record_agreement's backfill: the turn the promise was sent. An exception may then start on that turn or later
   * (not only this one) and is refused only when wholly over before this turn.
   */
  sentTurn?: number | undefined;
}

/** #685: `p<n>` one above the highest pact id. */
export const defaultNextPactId = (pacts: readonly Agreement[]) => `p${pacts.reduce((m, a) => Math.max(m, Number(/^p(\d+)$/.exec(a.id)?.[1] ?? 0)), 0) + 1}`;

export interface CommitmentCheck {
  /** Its place in the message's list (0-based). */
  index: number;
  kind: CommitmentKind;
  /** Why the plan and the ledger carry it (ids only). */
  carried?: string;
  /** Why they do not (ids only): the send is refused. */
  refused?: string;
  /** What the ledger records once the message is sent. */
  record?: CommitmentRecord;
  /** For propose, accept and notice: the agreement change it makes. */
  change?: AgreementChange;
}

const ownerOf = (board: BoardState, t: number): number | null => {
  const s = board.territories.find((x) => x.territoryId === t);
  return s && ownerShown(s) && s.owner.kind === 'player' ? s.owner.playerId : null;
};

const heldBy = (board: BoardState, p: number): Set<number> =>
  new Set(board.territories.filter((t) => ownerShown(t) && t.owner.kind === 'player' && t.owner.playerId === p).map((t) => t.territoryId));

/** The territories `scope` names (none for `all`) whose owner my board does not show: they may be anyone's. */
function unseenNamed(graph: MapGraph, board: BoardState, scope: AgreementScope): Set<number> {
  if (scope === 'all') return new Set();
  const ids = 'territories' in scope ? scope.territories : scope.bonuses.flatMap((b) => [...bonusTerritories(graph, b)]);
  const shown = new Map(board.territories.map((t) => [t.territoryId, t]));
  return new Set(ids.filter((t) => !ownerShown(shown.get(t))));
}

/** Every territory on the map whose owner my board does not show. */
function unseenAll(graph: MapGraph, board: BoardState): Set<number> {
  const shown = new Map(board.territories.map((t) => [t.territoryId, t]));
  return new Set([...graph.territoryById.keys()].filter((t) => !ownerShown(shown.get(t))));
}

const intoFog = (hit: readonly { index: number; from: number; to: number }[]) =>
  `${hit.map((h) => `move ${h.index + 1} (${h.from} → ${h.to})`).join(', ')} ${hit.length === 1 ? 'goes into a territory' : 'go into territories'} whose owner is not shown`;

/** The orders among `moves` that attack one of `targets` (by index), transfers-only aside. */
function attacksOn(moves: readonly OrderMove[], targets: ReadonlySet<number>): { index: number; from: number; to: number }[] {
  return moves.flatMap((m, index) => (!m.transferOnly && targets.has(m.to) ? [{ index, from: m.from, to: m.to }] : []));
}

const normScope = (s: AgreementScope) =>
  JSON.stringify(s === 'all' ? 'all' : 'territories' in s ? { territories: [...s.territories].sort((x, y) => x - y) } : { bonuses: [...s.bonuses].sort((x, y) => x - y) });
/** Whether `given` (the terms an accept restates) agrees with `t` on every field it gives. */
function sameGivenTerms(given: Partial<AgreementTerms>, t: AgreementTerms): boolean {
  return (Object.keys(given) as (keyof AgreementTerms)[]).every((k) =>
    given[k] === undefined ? true : k === 'scope' ? normScope(given.scope!) === normScope(t.scope) : given[k] === t[k],
  );
}
/** New terms from what an accept gives: the scope `all` and 1 turn of notice unless stated. */
const fullTerms = (t: Partial<AgreementTerms>): AgreementTerms => ({ ...t, scope: t.scope ?? 'all', noticeTurns: t.noticeTurns ?? 1 });
/** A truce whose last turn has passed is over before it begins. */
const pastUntil = (t: AgreementTerms, turn: number) =>
  t.untilTurn !== undefined && t.untilTurn < turn ? `the truce would bind only until turn ${t.untilTurn}, before this turn (${turn})` : undefined;

const openWith = (agreements: readonly Agreement[], p: number) => agreements.find((a) => a.with === p && !TERMINAL_STATUSES.has(a.status));

/** Options shared by {@link agreementChange}'s callers. */
export interface AgreementChangeOptions {
  agreements: readonly Agreement[];
  turn: number;
  me: number;
  players?: readonly RelationPlayer[];
  graph?: MapGraph;
  nextAgreementId: (agreements: readonly Agreement[]) => string;
  /** #685: the ledger's pacts. */
  pacts?: readonly Agreement[] | undefined;
  nextPactId?: ((pacts: readonly Agreement[]) => string) | undefined;
  /** A backfill's sent turn (`CommitmentContext.sentTurn`): an exception is dated from it. */
  sentTurn?: number | undefined;
}

/** #685: a pact not ended that binds me and `p` (mine while my own notice has not run). */
function pactBinding(o: AgreementChangeOptions, p: number, except?: string): Agreement | undefined {
  return (o.pacts ?? []).find((a) => {
    if (a.id === except || TERMINAL_STATUSES.has(a.status) || !a.parties?.includes(o.me) || !a.parties.includes(p)) return false;
    if (!o.players) return true;
    const st = pactState(a, o.turn, o.players, o.me);
    return st.phase !== 'over' && st.includesMe && st.remaining.includes(p);
  });
}

/** #685: why the other parties `ids` named for a new pact with me cannot be (me, twice, too few or many, not a party). */
function pactPartiesRefusal(ids: readonly number[], o: AgreementChangeOptions): string | undefined {
  if (ids.includes(o.me)) return 'you are a party already: name the other players only';
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  if (twice !== undefined) return `player ${twice} is named twice`;
  if (ids.length < 2) return 'a pact names two or more other players: a truce with one is a propose or accept with `player`';
  if (ids.length + 1 > MAX_PARTIES) return `a pact has at most ${MAX_PARTIES} parties, you included`;
  if (o.players)
    for (const p of [...ids].sort((x, y) => x - y)) {
      const why = partyRefusal(o.players, o.me, p);
      if (why) return why;
    }
  return undefined;
}

/** #685: why a party of a new pact is bound to me already: an open two-party truce, or another pact. */
function alreadyBound(ids: readonly number[], o: AgreementChangeOptions, except?: string): string | undefined {
  for (const p of [...ids].sort((x, y) => x - y)) {
    const open = openWith(o.agreements, p);
    if (open) return `agreement ${open.id} with player ${p} is still ${open.status}: end it before a pact with player ${p}`;
    const pact = pactBinding(o, p, except);
    if (pact) return `pact ${pact.id} already binds you and player ${p}: end it first`;
  }
  return undefined;
}

const samePartiesPact = (o: AgreementChangeOptions, parties: readonly number[]) =>
  (o.pacts ?? []).find((a) => !TERMINAL_STATUSES.has(a.status) && a.parties?.length === parties.length && a.parties.every((p, i) => p === parties[i]));

/**
 * The agreement change a `propose`, `accept` or `notice` makes to `agreements` (or, #685, to `pacts`) on `turn`, or
 * why it cannot. Shared by the check (`checkCommitments`) and the write once the message is sent, so both
 * apply the same rule to the ledger as it then stands. `players` is checked for a new commitment
 * (`partyRefusal`) only when given. The change's agreement is a pact (`parties`) when the commitment is a pact's.
 */
export function agreementChange(c: Extract<Commitment, { kind: 'propose' | 'accept' | 'notice' | 'exception' }>, o: AgreementChangeOptions): AgreementChange | { refused: string } {
  if (c.kind === 'exception') return exceptionChange(c, o);
  const { agreements, turn, me } = o;
  const pacts = o.pacts ?? [];
  const party = (p: number) => (o.players ? partyRefusal(o.players, me, p) : undefined);
  const scopeBad = (t: AgreementTerms) => (o.graph ? scopeRefusal(o.graph, t.scope) : undefined);
  const move = (a: Agreement, status: Agreement['status']) => {
    const r = transitionAgreement(a, status, turn);
    return 'refused' in r ? r : { agreement: r.agreement, before: a, created: false };
  };
  const newPact = (ids: readonly number[], status: 'proposed-by-me' | 'agreed', terms: AgreementTerms): AgreementChange => {
    const others = [...ids].sort((x, y) => x - y);
    const id = (o.nextPactId ?? defaultNextPactId)(pacts);
    return {
      agreement: { ...newAgreement(id, others[0]!, status, turn, terms), parties: [me, ...others].sort((x, y) => x - y), source: 'ledger' },
      before: undefined,
      created: true,
    };
  };
  if (c.kind === 'notice') {
    const p = pacts.find((x) => x.id === c.agreement);
    if (p) {
      if (!p.parties?.includes(me)) return { refused: `pact ${p.id} does not include you: there is no notice of yours to give` };
      if (p.notices?.some((n) => n.player === me)) return { agreement: p, before: p, created: false };
      if (p.status !== 'agreed') return { refused: `pact ${p.id} is ${p.status}: notice is given on an agreed truce` };
      const st = o.players ? pactState(p, turn, o.players, me) : undefined;
      if (st && (st.phase === 'over' || !st.includesMe))
        return { refused: `pact ${p.id} no longer binds you${st.reason ? ` (${st.reason})` : ''}: there is nothing to give notice on` };
      const bound = st ? st.remaining.length : p.parties.length;
      // The owner's decision: what becomes of the rest of a truce of three or more is never decided automatically.
      if (c.rest === undefined && bound >= 3)
        return {
          refused:
            `notice on pact ${p.id} (${bound} parties still bound) needs \`rest\`: what becomes of the rest of the truce. Ask the owner, then ` +
            'declare rest "continue" (you leave once your notice has run; the others stay bound) or "end" (the whole pact ends then)',
        };
      const notice = { player: me, turn, ...(c.rest !== undefined ? { rest: c.rest } : {}) };
      return {
        agreement: { ...p, notices: [...(p.notices ?? []), notice], history: [...p.history, { turn, status: 'notice-by-me', by: me }] },
        before: p,
        created: false,
      };
    }
    if (c.rest !== undefined) return { refused: '`rest` applies only to a pact (an agreement "p<n>"): a two-party truce ends with its notice' };
    const a = agreements.find((x) => x.id === c.agreement);
    if (!a) return { refused: `there is no agreement ${c.agreement} in the ledger` };
    if (a.status === 'notice-by-me') return { agreement: a, before: a, created: false };
    if (a.status !== 'agreed') return { refused: `agreement ${a.id} is ${a.status}: notice is given on an agreed truce` };
    return move(a, 'notice-by-me');
  }
  if (c.kind === 'propose' && c.players !== undefined) {
    const why = pactPartiesRefusal(c.players, o) ?? scopeBad(c.terms) ?? pastUntil(c.terms, turn);
    if (why) return { refused: why };
    const parties = [me, ...c.players].sort((x, y) => x - y);
    const same = samePartiesPact(o, parties);
    if (same) {
      if (same.status !== 'proposed-by-me' && same.status !== 'proposed-by-them')
        return { refused: `${agreementName(same, me)} is already ${same.status}: end it before proposing new terms` };
      const withTerms = { ...same, terms: c.terms };
      if (same.status === 'proposed-by-me') return { agreement: withTerms, before: same, created: false };
      const r = transitionAgreement(withTerms, 'proposed-by-me', turn);
      return 'refused' in r ? r : { agreement: r.agreement, before: same, created: false };
    }
    const bound = alreadyBound(c.players, o);
    if (bound) return { refused: bound };
    return newPact(c.players, 'proposed-by-me', c.terms);
  }
  if (c.kind === 'propose') {
    const why = party(c.with) ?? scopeBad(c.terms) ?? pastUntil(c.terms, turn);
    if (why) return { refused: why };
    const pact = pactBinding(o, c.with);
    if (pact) return { refused: `pact ${pact.id} already binds you and player ${c.with}: end it first` };
    const open = openWith(agreements, c.with);
    if (!open) return { agreement: newAgreement(o.nextAgreementId(agreements), c.with, 'proposed-by-me', turn, c.terms), before: undefined, created: true };
    if (open.status !== 'proposed-by-me' && open.status !== 'proposed-by-them')
      return { refused: `agreement ${open.id} with player ${c.with} is already ${open.status}: end it before proposing new terms` };
    const withTerms = { ...open, terms: c.terms };
    if (open.status === 'proposed-by-me') return { agreement: withTerms, before: open, created: false };
    const r = transitionAgreement(withTerms, 'proposed-by-me', turn);
    return 'refused' in r ? r : { agreement: r.agreement, before: open, created: false };
  }
  // accept
  if (c.players !== undefined || (c.agreement !== undefined && pacts.some((x) => x.id === c.agreement))) return acceptPact(c, o, move, newPact);
  let target: Agreement | undefined;
  if (c.agreement !== undefined) {
    target = agreements.find((x) => x.id === c.agreement);
    if (!target) return { refused: `there is no agreement ${c.agreement} in the ledger` };
    if (c.with !== undefined && c.with !== target.with) return { refused: `agreement ${target.id} is with player ${target.with}, not player ${c.with}` };
  } else if (c.with !== undefined) {
    const open = openWith(agreements, c.with);
    if (open && (open.status === 'proposed-by-me' || open.status === 'proposed-by-them')) target = open;
    else if (open) return { refused: `agreement ${open.id} with player ${c.with} is already ${open.status}` };
  } else {
    return { refused: 'an acceptance names the agreement, or the player and the terms' };
  }
  if (target) {
    if (target.status !== 'proposed-by-me' && target.status !== 'proposed-by-them')
      return { refused: `agreement ${target.id} is ${target.status}: only a proposal is accepted` };
    if (c.terms && !sameGivenTerms(c.terms, target.terms))
      return { refused: `the terms differ from agreement ${target.id}'s: a counter-offer is a propose, not an accept` };
    const why = party(target.with) ?? pastUntil(target.terms, turn);
    if (why) return { refused: why };
    return move(target, 'agreed');
  }
  if (!c.terms) return { refused: `no proposal from player ${c.with} is recorded: give the terms accepted` };
  const terms = fullTerms(c.terms);
  const why = party(c.with!) ?? scopeBad(terms) ?? pastUntil(terms, turn);
  if (why) return { refused: why };
  const pact = pactBinding(o, c.with!);
  if (pact) return { refused: `pact ${pact.id} already binds you and player ${c.with}: end it first` };
  return { agreement: newAgreement(o.nextAgreementId(agreements), c.with!, 'agreed', turn, terms), before: undefined, created: true };
}

/**
 * A chat `exception`: agreement (or pact) `c.agreement`, active or in notice on `turn`, with a `theirs` exception added
 * (my covered territories its partner may take on `fromTurn`–`toTurn`; `leave` the most armies I keep there). Whether
 * the territories are mine and covered is the check's (it holds the board); this is the ledger's half, re-applied
 * after the send as the ledger then stands.
 */
function exceptionChange(c: Extract<Commitment, { kind: 'exception' }>, o: AgreementChangeOptions): AgreementChange | { refused: string } {
  const { turn, me } = o;
  const pact = (o.pacts ?? []).find((x) => x.id === c.agreement);
  const a = pact ?? o.agreements.find((x) => x.id === c.agreement);
  if (!a) return { refused: `there is no agreement ${c.agreement} in the ledger` };
  if (pact) {
    if (!pact.parties?.includes(me)) return { refused: `pact ${pact.id} does not include you: there is no truce of yours to make an exception to` };
    const st = o.players ? pactState(pact, turn, o.players, me) : undefined;
    if (st && (st.phase === 'over' || !st.includesMe)) return { refused: `pact ${pact.id} no longer binds you${st.reason ? ` (${st.reason})` : ''}: there is nothing to make an exception to` };
    if (st?.phase === 'proposed' || pact.status === 'proposed-by-me' || pact.status === 'proposed-by-them')
      return { refused: `pact ${pact.id} is ${pact.status}: an exception is made to an agreed truce` };
  } else {
    if (a.status === 'proposed-by-me' || a.status === 'proposed-by-them') return { refused: `agreement ${a.id} is ${a.status}: an exception is made to an agreed truce` };
    const st = o.players ? agreementState(a, turn, o.players) : undefined;
    if (TERMINAL_STATUSES.has(a.status) || st?.phase === 'over')
      return { refused: `agreement ${a.id} is over (${st?.reason ?? a.status}): there is nothing to make an exception to` };
  }
  if (c.fromTurn > c.toTurn) return { refused: `the exception's turns [${c.fromTurn}, ${c.toTurn}] run backwards` };
  if (o.sentTurn !== undefined) {
    // A backfill: dated from the turn the promise was sent; refused only when nothing of it is left to track.
    if (c.fromTurn < o.sentTurn) return { refused: `the exception would start on turn ${c.fromTurn}, before the turn it was sent (${o.sentTurn})` };
    if (c.toTurn < turn) return { refused: `the exception ended on turn ${c.toTurn}, before this turn (${turn}): there is nothing left to track` };
  } else if (c.fromTurn < turn) return { refused: `the exception would start on turn ${c.fromTurn}, before this turn (${turn})` };
  if (c.leave !== undefined && (!Number.isInteger(c.leave) || c.leave < 0)) return { refused: '`leave` is a count of armies, 0 or more' };
  const territories = [...new Set(c.territories)].sort((x, y) => x - y);
  if (!territories.length) return { refused: 'an exception names one or more territories' };
  // Its partners, as warapp_record_agreement takes them: on a pact, partners other than me (kept on the exception, so
  // `pairwiseView` drops it from the rest); on a truce, only its partner (nothing to keep).
  let parties: number[] | undefined;
  if (c.parties !== undefined) {
    const partners = pact ? partnersOf(pact, me) : [a.with];
    const ids = [...new Set(c.parties)].sort((x, y) => x - y);
    const bad = ids.find((p) => !partners.includes(p));
    if (bad !== undefined || !ids.length)
      return {
        refused: `an exception's \`parties\` must be ${pact ? `partners of pact ${pact.id}` : `the partner of agreement ${a.id}`}: ${bad === undefined ? 'none given' : `player ${bad} is ${bad === me ? 'you' : 'not one'}`}`,
      };
    if (pact) parties = ids;
  }
  const agreement = withExceptions(a, [
    { direction: 'theirs', territories, fromTurn: c.fromTurn, toTurn: c.toTurn, recordedTurn: turn, ...(c.leave !== undefined ? { leave: c.leave } : {}), ...(parties ? { parties } : {}) },
  ]);
  return { agreement, before: a, created: false };
}

/** #685: an accept of a pact: a recorded pact proposal (by id or by its other parties), or offered terms as a new agreed pact. */
function acceptPact(
  c: Extract<Commitment, { kind: 'accept' }>,
  o: AgreementChangeOptions,
  move: (a: Agreement, status: Agreement['status']) => AgreementChange | { refused: string },
  newPact: (ids: readonly number[], status: 'proposed-by-me' | 'agreed', terms: AgreementTerms) => AgreementChange,
): AgreementChange | { refused: string } {
  const { me, turn } = o;
  let target: Agreement | undefined;
  if (c.agreement !== undefined) {
    target = (o.pacts ?? []).find((x) => x.id === c.agreement);
    // `players` beside an id that is no pact (a two-party truce, or none): refused, never read as one.
    if (!target) return { refused: `there is no pact ${c.agreement} in the ledger: an n-way accept names a pact "p<n>", or only \`players\`` };
    if (!target.parties?.includes(me)) return { refused: `pact ${target.id} does not include you: there is nothing of yours to accept` };
    const named = c.players !== undefined ? [...c.players].sort((x, y) => x - y) : c.with !== undefined ? [c.with] : undefined;
    const partners = partnersOf(target, me);
    if (named && (named.length !== partners.length || named.some((p, i) => p !== partners[i])))
      return { refused: `pact ${target.id} is with players ${listIds(partners)}, not ${named.length === 1 ? 'player' : 'players'} ${listIds(named)}` };
  } else {
    const why = pactPartiesRefusal(c.players!, o);
    if (why) return { refused: why };
    const open = samePartiesPact(o, [me, ...c.players!].sort((x, y) => x - y));
    if (open && (open.status === 'proposed-by-me' || open.status === 'proposed-by-them')) target = open;
    else if (open) return { refused: `${agreementName(open, me)} is already ${open.status}` };
  }
  if (target) {
    if (target.status !== 'proposed-by-me' && target.status !== 'proposed-by-them') return { refused: `pact ${target.id} is ${target.status}: only a proposal is accepted` };
    if (c.terms && !sameGivenTerms(c.terms, target.terms)) return { refused: `the terms differ from pact ${target.id}'s: a counter-offer is a propose, not an accept` };
    const partners = partnersOf(target, me);
    for (const p of partners) {
      const why = o.players ? partyRefusal(o.players, me, p) : undefined;
      if (why) return { refused: why };
    }
    const why = alreadyBound(partners, o, target.id) ?? pastUntil(target.terms, turn);
    if (why) return { refused: why };
    return move(target, 'agreed');
  }
  const ids = [...c.players!].sort((x, y) => x - y);
  if (!c.terms) return { refused: `no pact proposal from players ${listIds(ids)} is recorded: give the terms accepted` };
  const terms = fullTerms(c.terms);
  const why = (o.graph ? scopeRefusal(o.graph, terms.scope) : undefined) ?? pastUntil(terms, turn) ?? alreadyBound(ids, o);
  if (why) return { refused: why };
  return newPact(ids, 'agreed', terms);
}

/** Whose orders a check read: the plan made in the call, the orders the caller means to submit (#1133), or those already submitted. */
export type OrdersSource = 'plan' | 'intended' | 'submitted';
const ORDERS_WORD: Record<OrdersSource, string> = { plan: 'planned', intended: 'intended', submitted: 'submitted' };

/**
 * B4: each commitment checked against this turn's orders (`moves`: the plan made in the call, the orders the caller
 * means to submit, or the orders already submitted — `source` says which; `bombs`: the territories their Bomb cards
 * hit, an attack on the holder as warapp_submit_turn counts it) and the ledger, in the message's order: a change an
 * earlier commitment makes to an agreement is seen by a later one. A commitment the orders or the
 * ledger do not carry is `refused`, with the reason, and so is a propose, accept or notice whose
 * partner is not among the message's readers (`audience`, {@link audienceRefusal}).
 */
export function checkCommitments(
  input: CommitmentContext & { commitments: readonly Commitment[]; moves: readonly OrderMove[]; bombs?: readonly number[] | undefined; source: OrdersSource; audience: MessageAudience },
): { checks: CommitmentCheck[]; agreements: Agreement[]; pacts: Agreement[] } {
  const { graph, board, me, turn, players, moves, source, audience } = input;
  let agreements = [...input.agreements];
  let pacts = [...(input.pacts ?? [])];
  const orders = ORDERS_WORD[source];
  const named = (a: { from: number; to: number; index: number }) => `the ${orders} move ${a.index + 1} (${a.from} → ${a.to})`;
  /** Why a Bomb of these orders breaks a promise over `covered` (or a territory `scope` names whose owner is not shown). */
  const bombed = (covered: ReadonlySet<number>, scope: AgreementScope, what: string): string | undefined => {
    const unseen = unseenNamed(graph, board, scope);
    const t = input.bombs?.find((x) => covered.has(x) || unseen.has(x));
    return t === undefined ? undefined : `the ${orders} Bomb hits territory ${t}, which ${what} covers${covered.has(t) ? '' : ' and whose owner is not shown'}`;
  };
  const checks: CommitmentCheck[] = [];
  const player = (p: number) => players.find((x) => x.id === p);
  // Under the scope `all`, orders into territories whose owner is not shown are said, never assumed safe.
  const fogAll = attacksOn(moves, unseenAll(graph, board));
  const unchecked = (scope: AgreementScope) => (scope === 'all' && fogAll.length ? `; ${intoFog(fogAll)}, which ${fogAll.length === 1 ? 'was' : 'were'} not checked` : '');
  input.commitments.forEach((c, index) => {
    const out = (rest: Omit<CommitmentCheck, 'index' | 'kind'>) => checks.push({ index, kind: c.kind, ...rest });
    if (c.kind === 'no-attack') {
      if (c.with === me) return out({ refused: 'a promise not to attack yourself carries nothing' });
      if (!player(c.with)) return out({ refused: `player ${c.with} is not in this game` });
      const bad = scopeRefusal(graph, c.scope);
      if (bad) return out({ refused: bad });
      const covered = new Set(coveredTerritories(graph, c.scope, heldBy(board, c.with)));
      const hit = attacksOn(moves, covered);
      if (hit.length) return out({ refused: `${named(hit[0]!)} attacks player ${c.with}'s territory ${hit[0]!.to}, which the promise covers` });
      const fog = attacksOn(moves, unseenNamed(graph, board, c.scope));
      if (fog.length) return out({ refused: `${named(fog[0]!)} attacks territory ${fog[0]!.to}, which the promise names and whose owner is not shown: it may be player ${c.with}'s` });
      const bomb = bombed(covered, c.scope, 'the promise');
      if (bomb) return out({ refused: bomb });
      const toTurn = turn + c.turns - 1;
      return out({
        carried: `no ${orders} order this turn attacks player ${c.with}'s territories it covers (${covered.size} on the board now); it binds through turn ${toTurn}${unchecked(c.scope)}`,
        record: { sentTurn: turn, kind: 'no-attack', with: c.with, scope: c.scope, fromTurn: turn, toTurn },
      });
    }
    if (c.kind === 'will-attack') {
      if (c.with === undefined && c.territory === undefined) return out({ refused: 'a promise to attack names a player or a territory' });
      const when = c.turn ?? turn;
      if (when !== turn)
        return out({ refused: `only this turn's orders (turn ${turn}) can carry a promise to attack: turn ${when} is not planned yet — send it on that turn` });
      if (c.with !== undefined) {
        if (c.with === me) return out({ refused: 'you cannot attack yourself' });
        if (!player(c.with)) return out({ refused: `player ${c.with} is not in this game` });
      }
      let targets: Set<number>;
      if (c.territory !== undefined) {
        if (!graph.territoryById.has(c.territory)) return out({ refused: `territory ${c.territory} is not on this map` });
        const owner = ownerOf(board, c.territory);
        if (owner === me) return out({ refused: `territory ${c.territory} is yours: there is nothing to attack` });
        if (c.with !== undefined && owner !== c.with) return out({ refused: `territory ${c.territory} is not player ${c.with}'s on your board` });
        targets = new Set([c.territory]);
      } else {
        targets = heldBy(board, c.with!);
      }
      const hit = attacksOn(moves, targets);
      const what = c.territory !== undefined ? `territory ${c.territory}` : `player ${c.with}`;
      if (!hit.length) {
        const fog = attacksOn(moves, unseenAll(graph, board));
        return out({ refused: `no ${orders} order this turn attacks ${what}${fog.length ? ` (${intoFog(fog)}, which does not count)` : ''}` });
      }
      return out({
        carried: `${named(hit[0]!)} attacks ${what}`,
        record: {
          sentTurn: turn,
          kind: 'will-attack',
          ...(c.with !== undefined ? { with: c.with } : {}),
          ...(c.territory !== undefined ? { territory: c.territory } : {}),
          turn,
        },
      });
    }
    if (c.kind === 'card-play') {
      const why = cardPlayRefusal(c, { me, turn, players, cards: input.cards });
      if (why) return out({ refused: why });
      if (c.with !== undefined) {
        const unread = audienceRefusal(audience, c.with, players, 'the player promised');
        if (unread) return out({ refused: unread });
      }
      return out({
        carried: `${c.with !== undefined ? `a promise to player ${c.with}` : 'a promise'} to play ${c.card} on ${targetsText(c)} ${dueText(c.due)}; no order now can carry it, so later orders are warned on while a whole card is held and not played`,
        record: {
          sentTurn: turn,
          kind: 'card-play',
          card: c.card,
          ...(c.with !== undefined ? { with: c.with } : {}),
          ...(c.players?.length ? { players: [...c.players] } : {}),
          ...(c.among?.length ? { among: [...c.among].sort((x, y) => x - y) } : {}),
          due: c.due === 'when-complete' ? 'when-complete' : { byTurn: c.due.byTurn },
        },
      });
    }
    if (c.kind === 'exception') {
      const change = agreementChange(c, {
        agreements,
        pacts,
        turn,
        me,
        players,
        graph,
        nextAgreementId: input.nextAgreementId,
        nextPactId: input.nextPactId,
        sentTurn: input.sentTurn,
      });
      if ('refused' in change) return out({ refused: change.refused });
      const a = change.agreement;
      const pactOne = isPact(a);
      const partners = partnersOf(a, me);
      const mineNow = heldBy(board, me);
      const covered = new Set(coveredTerritories(graph, a.terms.scope, mineNow));
      const e = a.exceptions!.at(-1)!;
      const notMine = e.territories.find((t) => !mineNow.has(t));
      if (notMine !== undefined) return out({ refused: `territory ${notMine} is not yours on your board: an exception gives the partner only territory of yours` });
      const outside = e.territories.find((t) => !covered.has(t));
      if (outside !== undefined) return out({ refused: `${agreementName(a, me)} does not cover territory ${outside}: there is nothing to except` });
      // An exception for some partners only goes to them: the rest need not read it (nor should, if it is private).
      const told = e.parties ?? partners;
      for (const p of told) {
        const unread = audienceRefusal(audience, p, players, pactOne ? 'a party to the truce' : undefined);
        if (unread) return out({ refused: unread });
      }
      if (pactOne) pacts = [...pacts.filter((x) => x.id !== a.id), a];
      else agreements = [...agreements.filter((x) => x.id !== a.id), a];
      const who = pactOne ? `${told.length === 1 ? 'player' : 'players'} ${listIds(told)}` : `player ${a.with}`;
      return out({
        carried:
          `${agreementName(a, me)}: ${who} may take ${e.territories.length === 1 ? 'territory' : 'territories'} ${listIds(e.territories)} on turns ${e.fromTurn}–${e.toTurn} ` +
          `(a \`theirs\` exception ${e.id}, no break)${e.leave !== undefined ? `, with at most ${e.leave} ${e.leave === 1 ? 'army' : 'armies'} left on each` : ''}; later orders are warned on when they leave more or attack one`,
        record: { sentTurn: turn, kind: 'exception', agreement: a.id, with: pactOne ? told[0]! : a.with, exception: e.id, ...(pactOne ? { parties: told } : {}) },
        change,
      });
    }
    // notice, propose, accept: the ledger first, then the orders against what the agreement covers.
    const change = agreementChange(c, { agreements, pacts, turn, me, players, graph, nextAgreementId: input.nextAgreementId, nextPactId: input.nextPactId });
    if ('refused' in change) return out({ refused: change.refused });
    const a = change.agreement;
    const pactOne = isPact(a);
    // #685: a pact binds every party: each must read the message, and no order may attack any party's covered land.
    const partners = partnersOf(a, me);
    for (const p of partners) {
      const unread = audienceRefusal(audience, p, players, pactOne ? 'a party to the truce' : undefined);
      if (unread) return out({ refused: unread });
    }
    const covered = new Set(partners.flatMap((p) => coveredTerritories(graph, a.terms.scope, heldBy(board, p))));
    const hit = attacksOn(moves, covered);
    const fog = attacksOn(moves, unseenNamed(graph, board, a.terms.scope));
    const whose = pactOne ? `a party's (players ${listIds(partners)})` : `player ${a.with}'s`;
    const fogText = (what: string) => `${named(fog[0]!)} attacks territory ${fog[0]!.to}, which ${what} names and whose owner is not shown: it may be ${whose}`;
    const name = agreementName(a, me);
    const keep = () => {
      if (pactOne) pacts = [...pacts.filter((x) => x.id !== a.id), a];
      else agreements = [...agreements.filter((x) => x.id !== a.id), a];
    };
    const withParties = pactOne ? { parties: partners } : {};
    if (c.kind === 'notice') {
      let endsNow: boolean;
      let endsTurn: number | undefined;
      let noticeTurn: number | undefined;
      if (pactOne) {
        // My own notice on a pact: it binds me until it has run (`noticeEnds`), whatever the rest choose.
        const mine = a.notices?.find((n) => n.player === me);
        noticeTurn = mine?.turn;
        endsTurn = mine ? noticeEnds(a, mine) : undefined;
        if (endsTurn !== undefined && endsTurn < turn) return out({ refused: `your notice on pact ${a.id} has run (turn ${endsTurn}): there is nothing to give notice on` });
        endsNow = endsTurn === turn && mine?.turn === turn;
      } else {
        const state = agreementState(a, turn, players);
        // A truce with no notice (0 turns, an agreed term) ends with the message: notice served this turn
        // has already run, so it binds no more from this turn and an attack this turn breaks nothing.
        endsNow = a.status === 'notice-by-me' && a.noticeTurn === turn && state.phase === 'over' && state.reason === 'notice-served';
        endsTurn = endsNow ? turn : state.endsTurn;
        noticeTurn = a.noticeTurn;
        if (endsTurn === undefined || (!endsNow && state.phase !== 'notice'))
          return out({ refused: `agreement ${a.id} is over (${state.reason ?? state.phase}): there is nothing to give notice on` });
      }
      if (endsTurn === undefined) return out({ refused: `pact ${a.id} carries no notice of yours` });
      if (c.endsTurn !== undefined && c.endsTurn !== endsTurn)
        return out({
          refused:
            `${pactOne ? 'pact' : 'agreement'} ${a.id} carries ${a.terms.noticeTurns} turn${a.terms.noticeTurns === 1 ? '' : 's'} of notice: given on turn ${noticeTurn}, ` +
            `it binds until turn ${endsTurn}, so the message cannot say it ends on turn ${c.endsTurn}` +
            (c.endsTurn > endsTurn ? ` (the ledger frees its territories on turn ${endsTurn}: to keep the truce longer, propose new terms)` : ''),
        });
      const record: CommitmentRecord = { sentTurn: turn, kind: 'notice', agreement: a.id, with: a.with, ...withParties, endsTurn };
      const restSaid = pactOne && c.rest !== undefined ? (c.rest === 'end' ? '; the whole pact ends then (rest: end)' : '; the others stay bound (rest: continue)') : '';
      if (endsNow) {
        keep();
        return out({
          carried: `${name} carries no notice: ${pactOne ? 'you leave it' : 'it ends'} with this message, so it no longer binds ${pactOne ? 'you ' : ''}from this turn (${turn}) and an attack on its territories this turn breaks nothing${restSaid}`,
          record,
          change,
        });
      }
      if (hit.length) return out({ refused: `${named(hit[0]!)} attacks territory ${hit[0]!.to}, which ${pactOne ? 'pact' : 'agreement'} ${a.id} covers while its notice runs` });
      if (fog.length) return out({ refused: fogText(`${pactOne ? 'pact' : 'agreement'} ${a.id}`) });
      const bomb = bombed(covered, a.terms.scope, `${pactOne ? 'pact' : 'agreement'} ${a.id}`);
      if (bomb) return out({ refused: bomb });
      keep();
      return out({
        carried: `${name}: ${pactOne ? 'my ' : ''}notice from turn ${noticeTurn}, binding until turn ${endsTurn}${restSaid}, and no ${orders} order this turn attacks a territory it covers${unchecked(a.terms.scope)}`,
        record,
        change,
      });
    }
    const what = `the ${c.kind === 'propose' ? 'proposed' : 'accepted'} truce`;
    if (hit.length) return out({ refused: `${named(hit[0]!)} attacks player ${pactOne ? (ownerOf(board, hit[0]!.to) ?? a.with) : a.with}'s territory ${hit[0]!.to}, which ${what} covers` });
    if (fog.length) return out({ refused: fogText(what) });
    const bomb = bombed(covered, a.terms.scope, what);
    if (bomb) return out({ refused: bomb });
    keep();
    return out({
      carried: `${name} (${a.status}), and no ${orders} order this turn attacks a territory it covers${unchecked(a.terms.scope)}`,
      record: { sentTurn: turn, kind: c.kind, agreement: a.id, with: a.with, ...withParties },
      change,
    });
  });
  return { checks, agreements, pacts };
}

/** The targets a card promise names, as a sentence says them. */
function targetsText(c: { players?: readonly number[] | undefined; among?: readonly number[] | undefined }): string {
  const fixed = c.players?.length ? `${c.players.length === 1 ? 'player' : 'players'} ${listIds(c.players)}` : '';
  const pick = c.among?.length ? `one of players ${listIds([...c.among].sort((x, y) => x - y))}` : '';
  return fixed && pick ? `${fixed} and ${pick}` : fixed || pick;
}
const dueText = (d: CardPlayDue) => (d === 'when-complete' ? 'once a whole card is complete' : `by turn ${d.byTurn}`);

/** Why a `card-play` promise cannot be made (the card rules warapp_submit_turn enforces, src/tools/card-plays.ts), or `undefined`. */
function cardPlayRefusal(
  c: Extract<Commitment, { kind: 'card-play' }>,
  o: { me: number; turn: number; players: readonly RelationPlayer[]; cards: CardsInPlay | undefined },
): string | undefined {
  if (!(PROMISED_CARDS as readonly string[]).includes(c.card)) return `only Diplomacy and Sanctions, the cards played on players, can be promised (not ${c.card})`;
  if (!o.cards) return "the game's cards in play could not be read, so a card promise cannot be checked";
  if (!o.cards.inPlay.includes(c.card)) return `${c.card} is not in this game's cards`;
  if (c.with !== undefined) {
    if (c.with === o.me) return 'a promise to yourself carries nothing: `player` is the player promised';
    if (!o.players.some((p) => p.id === c.with)) return `player ${c.with} is not in this game`;
  }
  if (c.due !== 'when-complete' && c.due.byTurn < o.turn) return `turn ${c.due.byTurn} is before this turn (${o.turn}): a promise is for this turn or a later one`;
  const fixed = c.players ?? [];
  const among = c.among ?? [];
  const slots = CARD_SLOTS[c.card];
  if (among.length === 1) return '`among` names two or more players, the partner picking one: name a single target in `players`';
  if (fixed.length + (among.length ? 1 : 0) !== slots)
    return `${c.card} names ${slots === 1 ? 'one player' : 'two players'}: give ${slots === 1 ? 'it in `players`, or the choices in `among`' : 'both in `players`, or one there and the choices for the other in `among`'}`;
  const all = [...fixed, ...among];
  const twice = all.find((id, i) => all.indexOf(id) !== i);
  if (twice !== undefined) return `player ${twice} is named twice`;
  for (const id of all) {
    const p = o.players.find((x) => x.id === id);
    if (!p) return `player ${id} is not in this game`;
    if (p.state !== undefined && p.state !== 'Playing') return `player ${id} is no longer playing: the card cannot go on it`;
  }
  const myTeam = o.players.find((p) => p.id === o.me)?.team;
  const friendly = (id: number) => id === o.me || (carriesTeam(myTeam) && o.players.find((p) => p.id === id)?.team === myTeam);
  if (c.card === 'Diplomacy') {
    // Two of my side make a Diplomacy card that does nothing (war.app refuses it: error 214); an `among` pick may not make one.
    const side = fixed.filter(friendly).length;
    if (side === 2 || (side === 1 && among.some(friendly)) || (side === 0 && among.filter(friendly).length > 1))
      return 'a Diplomacy card between two players of one side (you and a teammate) does nothing (war.app refuses it: error 214)';
    return undefined;
  }
  // Sanctions: the side follows the game's percentage, as warapp_submit_turn refuses it.
  const pct = o.cards.sanctionsPercentage;
  for (const id of all) {
    const mineSide = friendly(id);
    const whom = id === o.me ? 'you' : `player ${id}, of your side`;
    if (pct === null && mineSide) return `this game's Sanctions percentage could not be read, so whether it cuts or raises income is not known: it is not promised on ${whom}`;
    if (pct !== null && pct > 0 && mineSide) return `this game's Sanctions cuts the target's income, so it is not on ${whom}`;
    if (pct !== null && pct < 0 && !mineSide) return `this game's Sanctions raises the target's income, so it does not go on an opponent (player ${id})`;
  }
  return undefined;
}

/** Whether `play` (a card play: its card name and players, GameFeed ids) keeps card promise `c`: its card, the fixed targets and one of `among`. */
export function cardPlayHonours(
  c: { card: string; players?: readonly number[] | undefined; among?: readonly number[] | undefined },
  play: { card: string; players: readonly number[] },
): boolean {
  if (play.card !== c.card) return false;
  const rest = [...play.players];
  for (const p of c.players ?? []) {
    const i = rest.indexOf(p);
    if (i < 0) return false;
    rest.splice(i, 1);
  }
  const among = c.among ?? [];
  return among.length ? rest.length === 1 && among.includes(rest[0]!) : rest.length === 0;
}

/** A card promise whose `byTurn` has passed unplayed (owner decision: shown as lapsed, never counted as a break). */
export const cardPlayLapsed = (c: { due: CardPlayDue; fulfilledTurn?: number | undefined }, turn: number): boolean =>
  c.fulfilledTurn === undefined && c.due !== 'when-complete' && c.due.byTurn < turn;

/** One recorded commitment a list of orders breaks (`commitmentWarnings`). */
export interface CommitmentWarning {
  commitment: string;
  kind: CommitmentKind;
  with?: number;
  /** The orders (index in the list given) that break it; none for a promise to attack they do not carry. */
  moves: { index: number; from: number; to: number }[];
  /** What it says (ids only). */
  text: string;
  /** The orders only go into territories whose owner is not shown, under the scope `all`: they may break it, unchecked. */
  unchecked?: true;
}

/**
 * B4 (warapp_submit_turn): the commitments I sent that `moves` would break on `turn` — an order that
 * attacks a territory a `no-attack` still covers, or that a truce I proposed (still a proposal) covers;
 * and a `will-attack` for this turn that no order carries. Notice and accepted truces are the ledger's
 * own (`truceBreaksIn`). Under the scope `all`, orders that only go into territories whose owner is not
 * shown are a soft warning (`unchecked`): they may land on the player. Warnings, never a refusal. Pure.
 */
export function commitmentWarnings(input: {
  commitments: readonly RecordedCommitment[];
  agreements: readonly Agreement[];
  /** #685: the ledger's pacts (a pact I proposed, still open). */
  pacts?: readonly Agreement[] | undefined;
  graph: MapGraph;
  board: BoardState;
  me: number;
  turn: number;
  moves: readonly OrderMove[];
  /** My deploys this turn: given, an exception's leave count is checked (armies on the board + deploys − moves out). */
  deploys?: readonly { territory: number; armies: number }[] | undefined;
  /** My card plays this turn (card name, players by GameFeed id): given with `held`, card promises are checked. */
  cardPlays?: readonly { card: string; players: readonly number[] }[] | undefined;
  /** The whole cards I hold this turn, by name (`Sanctions`, …). */
  held?: readonly string[] | undefined;
  /** The armies on a territory at the start of the turn (default: `board`'s). */
  armiesAt?: ((territory: number) => number | null | undefined) | undefined;
}): CommitmentWarning[] {
  const { graph, board, me, turn, moves } = input;
  const out: CommitmentWarning[] = [];
  const said = (c: RecordedCommitment) => `commitment ${c.id} (sent turn ${c.sentTurn})`;
  const list = (hit: { index: number; from: number; to: number }[]) => hit.map((h) => `move ${h.index + 1} (${h.from} → ${h.to})`).join(', ');
  // A territory the scope names whose owner is not shown may be the partner's: an attack there counts.
  const hitsOn = (scope: AgreementScope, p: number) => {
    const covered = new Set(coveredTerritories(graph, scope, heldBy(board, p)));
    const unseen = unseenNamed(graph, board, scope);
    const hit = attacksOn(moves, new Set([...covered, ...unseen]));
    const fogged = [...new Set(hit.filter((h) => unseen.has(h.to)).map((h) => h.to))];
    const note = fogged.length ? ` (territory ${fogged.join(', ')}'s owner is not shown)` : '';
    // Under the scope `all` any territory whose owner is not shown may be the player's: said, never assumed safe.
    const fog = scope === 'all' && !hit.length ? attacksOn(moves, unseenAll(graph, board)) : [];
    return { hit, note, fog, fogText: fog.length ? `${intoFog(fog)} — it may be player ${p}'s, which was not checked` : '' };
  };
  for (const c of [...input.commitments].sort((x, y) => x.id.localeCompare(y.id, 'en', { numeric: true }))) {
    if (c.kind === 'no-attack') {
      if (turn < c.fromTurn || turn > c.toTurn || c.with === me) continue;
      const { hit, note, fog, fogText } = hitsOn(c.scope, c.with);
      if (hit.length)
        out.push({ commitment: c.id, kind: c.kind, with: c.with, moves: hit, text: `${said(c)} promised player ${c.with} no attack there through turn ${c.toTurn}: ${list(hit)} attacks it${note}` });
      else if (fog.length)
        out.push({ commitment: c.id, kind: c.kind, with: c.with, moves: fog, unchecked: true, text: `${said(c)} promised player ${c.with} no attack on any of its territories through turn ${c.toTurn}: ${fogText}` });
    } else if (c.kind === 'will-attack') {
      if (c.turn !== turn) continue;
      const targets = c.territory !== undefined ? new Set([c.territory]) : heldBy(board, c.with!);
      if (attacksOn(moves, targets).length) continue;
      const what = c.territory !== undefined ? `territory ${c.territory}` : `player ${c.with}`;
      out.push({
        commitment: c.id,
        kind: c.kind,
        ...(c.with !== undefined ? { with: c.with } : {}),
        moves: [],
        text: `${said(c)} said you would attack ${what} this turn: no order here does`,
      });
    } else if (c.kind === 'propose' && c.parties !== undefined) {
      // #685: a pact I proposed, still open: an attack on any party's covered territory.
      const a = input.pacts?.find((x) => x.id === c.agreement);
      if (!a || (a.status !== 'proposed-by-me' && a.status !== 'proposed-by-them')) continue;
      const partners = partnersOf(a, me);
      const each = partners.map((p) => hitsOn(a.terms.scope, p));
      const hit = [...new Map(each.flatMap((e) => e.hit).map((h) => [h.index, h])).values()].sort((x, y) => x.index - y.index);
      const note = [...new Set(each.map((e) => e.note).filter(Boolean))].join('');
      const said2 = `${said(c)} proposed pact ${a.id} to players ${listIds(partners)}, still open`;
      if (hit.length) out.push({ commitment: c.id, kind: c.kind, with: a.with, moves: hit, text: `${said2}: ${list(hit)} attacks a territory it covers${note}` });
      else if (each[0]?.fog.length)
        out.push({ commitment: c.id, kind: c.kind, with: a.with, moves: each[0].fog, unchecked: true, text: `${said2}: ${intoFog(each[0].fog)} — it may be a party's, which was not checked` });
    } else if (c.kind === 'propose') {
      const a = input.agreements.find((x) => x.id === c.agreement);
      if (!a || (a.status !== 'proposed-by-me' && a.status !== 'proposed-by-them')) continue;
      const { hit, note, fog, fogText } = hitsOn(a.terms.scope, a.with);
      if (hit.length)
        out.push({ commitment: c.id, kind: c.kind, with: a.with, moves: hit, text: `${said(c)} proposed truce ${a.id} to player ${a.with}, still open: ${list(hit)} attacks a territory it covers${note}` });
      else if (fog.length)
        out.push({ commitment: c.id, kind: c.kind, with: a.with, moves: fog, unchecked: true, text: `${said(c)} proposed truce ${a.id} to player ${a.with}, still open: ${fogText}` });
    } else if (c.kind === 'card-play') {
      const w = cardPromiseWarning(c, input, said(c));
      if (w) out.push(w);
    } else if (c.kind === 'exception') {
      out.push(...exceptionWarnings(c, input, said(c), list));
    }
  }
  return out;
}

type WarningInput = Parameters<typeof commitmentWarnings>[0];

/**
 * A card promise due this turn and not kept: due when it waits on a whole card (`when-complete`) or this is its last turn
 * (`byTurn`); only while I hold one (`held`) and no play here goes on a promised target. Nothing without `cardPlays` and
 * `held` (today's output), nor once fulfilled or lapsed.
 */
function cardPromiseWarning(c: Extract<RecordedCommitment, { kind: 'card-play' }>, input: WarningInput, said: string): CommitmentWarning | undefined {
  const { cardPlays, held, turn } = input;
  if (!cardPlays || !held || c.fulfilledTurn !== undefined || cardPlayLapsed(c, turn)) return undefined;
  if (c.due !== 'when-complete' && c.due.byTurn !== turn) return undefined;
  if (!held.includes(c.card) || cardPlays.some((p) => cardPlayHonours(c, p))) return undefined;
  const wrong = cardPlays.find((p) => p.card === c.card);
  const to = c.with !== undefined ? `promised player ${c.with}` : 'promised';
  return {
    commitment: c.id,
    kind: c.kind,
    ...(c.with !== undefined ? { with: c.with } : {}),
    moves: [],
    text:
      `${said} ${to} to play ${c.card} on ${targetsText(c)} ${dueText(c.due)}: you hold one and no order here plays it` +
      (wrong ? ` (the ${c.card} played goes on ${wrong.players.length === 1 ? 'player' : 'players'} ${listIds(wrong.players)}, not a target promised)` : ''),
  };
}

/**
 * A territory exception I promised, while it runs: my own attack on a territory it cedes that a partner holds now, and
 * (with `deploys`) more than `leave` armies left on one still mine — its armies, plus my deploys there, less my moves out
 * (a move out whose armies are unknown leaves it unchecked; a move in is named, not counted: `unchecked` when the count
 * is within `leave` only without it). Fewer never warns (owner decision: "at most N").
 */
function exceptionWarnings(
  c: Extract<RecordedCommitment, { kind: 'exception' }>,
  input: WarningInput,
  said: string,
  list: (hit: { index: number; from: number; to: number }[]) => string,
): CommitmentWarning[] {
  const { board, me, turn, moves, deploys } = input;
  const a = [...input.agreements, ...(input.pacts ?? [])].find((x) => x.id === c.agreement);
  const e = a?.exceptions?.find((x) => x.id === c.exception);
  if (!a || !e || turn < e.fromTurn || turn > e.toTurn) return [];
  const base = { commitment: c.id, kind: c.kind, with: c.with } as const;
  const lead = `${said} let ${c.parties ? `players ${listIds(c.parties)}` : `player ${c.with}`} take ${e.territories.length === 1 ? 'territory' : 'territories'} ${listIds(e.territories)} on turns ${e.fromTurn}–${e.toTurn} (exception ${e.id} of ${a.id})`;
  const out: CommitmentWarning[] = [];
  const owner = (t: number) => ownerOf(board, t);
  // Only a partner's hold is the exception at work: retaking it from a third player breaks no promise.
  const partners = new Set(c.parties ?? [c.with]);
  const ceded = new Set(e.territories.filter((t) => {
    const o = owner(t);
    return o !== null && o !== me && partners.has(o);
  }));
  const hit = attacksOn(moves, ceded);
  if (hit.length) out.push({ ...base, moves: hit, text: `${lead}: ${list(hit)} attacks it` });
  if (e.leave === undefined || !deploys) return out;
  const armiesAt = input.armiesAt ?? ((t: number) => board.territories.find((x) => x.territoryId === t)?.armies);
  for (const t of e.territories) {
    if (owner(t) !== me) continue;
    const start = armiesAt(t);
    if (start === null || start === undefined) continue;
    const outs = moves.map((m, index) => ({ ...m, index })).filter((m) => m.from === t && m.to !== t);
    if (outs.some((m) => m.armies === undefined)) continue;
    const ins = moves.map((m, index) => ({ ...m, index })).filter((m) => m.to === t && m.from !== t);
    const left = start + deploys.filter((d) => d.territory === t).reduce((n, d) => n + d.armies, 0) - outs.reduce((n, m) => n + m.armies!, 0);
    const inText = ins.length ? `; ${list(ins)} ${ins.length === 1 ? 'brings' : 'bring'} armies in, not counted` : '';
    const promise = `${lead}, with at most ${e.leave} ${e.leave === 1 ? 'army' : 'armies'} on territory ${t}`;
    if (left > e.leave) out.push({ ...base, moves: outs.map(({ index, from, to }) => ({ index, from, to })), text: `${promise}: these orders leave ${left} there${inText}` });
    else if (ins.length)
      out.push({ ...base, moves: ins.map(({ index, from, to }) => ({ index, from, to })), unchecked: true, text: `${promise}: these orders leave ${left} there before the moves in${inText}, so it may be more` });
  }
  return out;
}
