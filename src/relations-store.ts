// The agreement ledger on disk (docs/PLAN-TEAMS.md A2): per game and account, at
// `<dataDir>/relations/<gameId>-<playerId>.json` (a second account in the same game has its own file),
// the agreements the player recorded with `warapp_record_agreement` — name-free (player, territory
// and bonus ids, turns, statuses; never a name or a message), 0600 in a 0700 directory, written
// atomically. It is the only file `warapp_record_agreement` writes besides the cross-game player
// record (src/player-record-store.ts); nothing is sent to war.app. Reads are loose: an unusable
// file or entry is dropped, never thrown on.
//
// An agreement's `exceptions` (partner-approved attacks that are no break: territory ids, turns, a
// direction) may carry a short `note` — the owner's own words, never a chat message, with every player
// name scrubbed to `Player <id>` before it is written (`scrubNames`). Files written before it have none.
// So may a territory cap in `caps` (an amendment: territory id, max, the turn it was set).
//
// `commitments` (part B4): what my chat messages promised (warapp_send_chat's declared commitments,
// never the text), recorded once a message is sent; warapp_submit_turn warns when orders break one.
// Forward-compatible: a commitment of a kind this build does not know is kept as written (`foreignCommitments`, put
// back in id order on write), and so is an exception field it does not know, so no build drops another's entries.
//
// `coordination`: joint attacks agreed with a partner (warapp_record_agreement `coordination`; ids,
// turns and a scrubbed note), reported by warapp_get_relations and warapp_plan_turn, never an order.
//
// `intel` (#386): avoid targets and stated incomes from diplomacy (warapp_record_intel), applied by
// warapp_plan_turn and warapp_check_plan by default.
//
// `pacts` (#680): agreements among three or more with me, or between other players (`parties`, ids `p<n>`, a
// `source` of ledger or reported, each party's notice), kept apart from `agreements` so that every reader of
// the two-party truces reads exactly what it did; `ledgerTruces` adds the pacts I am in as one pairwise
// agreement per partner for the planner, the submit refusal and the checks. Files written before it have none.
//
// `usage` (part B2): per planned turn, what each honoured truce freed and what a break would have
// cost (rule T6: the armies and the income); warapp_plan_turn calls `recordTruceUsage`.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeJsonAtomic } from './map-store.js';
import { withPathLock } from './path-lock.js';
import {
  AGREEMENT_STATUSES,
  EXCEPTION_DIRECTIONS,
  MAX_CAPS,
  MAX_AMENDMENTS,
  MAX_REVERSALS,
  type BreakReversal,
  type TermsAmendment,
  MAX_KNOWN_TO,
  MAX_EXCEPTION_NOTE,
  MAX_EXCEPTIONS,
  MAX_NOTICE_TURNS,
  type Agreement,
  type AgreementCap,
  type AgreementException,
  type AgreementScope,
  type AgreementStatus,
  type AgreementTerms,
  MAX_PARTIES,
  type PartyNotice,
} from './analysis/relations.js';
import { trucesWithMe } from './analysis/pacts.js';
import { cardPlayHonours, cardPlayLapsed, COMMITMENT_KINDS, PROMISED_CARDS, type CardPlayDue, type PromisedCard, type RecordedCommitment } from './analysis/commitments.js';
import { coordinationOf, MAX_COORDINATION, type Coordination } from './analysis/coordination.js';
import { AVOID_REASONS, intelIsEmpty, type AvoidReason, type StoredIntel } from './analysis/intel.js';
import { finiteOrNull, isInt, isRecord } from './scalars.js';

type Rec = Record<string, unknown>;
const ints = (v: unknown): number[] | undefined => (Array.isArray(v) && v.every(isInt) ? [...v] : undefined);

/** Agreements kept per game (the oldest over ones dropped first). */
export const MAX_AGREEMENTS = 50;
/** Planned turns of usage kept per game (the newest). */
export const MAX_USAGE_TURNS = 200;
/** Commitments kept per game (the newest). */
export const MAX_COMMITMENTS = 200;
/** #386: intel entries kept per game and kind (the newest). */
export const MAX_INTEL_TERRITORIES = 200;
export const MAX_INTEL_PLAYERS = 50;

/** Part B2's per-turn log for one truce. */
export interface TruceUsage {
  agreementId: string;
  /** Armies the truce freed from the covered border this turn. */
  armiesFreed: number | null;
  /** Rule T6: the armies the plan would lose if the partner broke the truce this turn (`null`: no break to try). */
  lossIfBroken: number | null;
  /** Rule T6: the income (bonus values) that break would take; absent in entries written before it. */
  incomeLostIfBroken?: number | null;
}

export interface RelationsLedger {
  gameId: number;
  /** My GameFeed id: the ledger is mine. */
  playerId: number;
  agreements: Agreement[];
  /** #680: the pacts (n-way with me, or between other players), ids `p<n>`; absent when none. */
  pacts?: Agreement[];
  /** Per planned turn (as a string key), each truce's {@link TruceUsage}. */
  usage: Record<string, TruceUsage[]>;
  /** B4: what my sent messages committed me to, oldest first (absent when none). */
  commitments?: RecordedCommitment[];
  /** Commitments of a kind this build does not know, kept as written and written back in id order (absent when none). */
  foreignCommitments?: Record<string, unknown>[];
  /** #386: avoid targets and stated incomes `warapp_record_intel` kept (ids, turns and a reason code only; absent when none). */
  intel?: StoredIntel;
  /** Joint attacks agreed with a partner (`warapp_record_agreement` `coordination`; report only), oldest first; absent when none. */
  coordination?: Coordination[];
}

export const relationsDir = (dir: string) => join(dir, 'relations');
export const relationsPath = (dir: string, gameId: number, playerId: number) => join(relationsDir(dir), `${gameId}-${playerId}.json`);

const AGREEMENT_ID = /^a(\d{1,9})$/;
/** #680: a pact's id. */
const PACT_ID = /^p(\d{1,9})$/;
/** An agreement or pact id's number (`a7` and `p7` are 7); ids are made by {@link nextAgreementId} and {@link nextPactId}. */
const idNumber = (id: string) => Number((AGREEMENT_ID.exec(id) ?? PACT_ID.exec(id))?.[1] ?? 0);

function scopeOf(v: unknown): AgreementScope | undefined {
  if (v === 'all') return 'all';
  if (!isRecord(v)) return undefined;
  const t = ints(v.territories);
  if (t) return { territories: t };
  const b = ints(v.bonuses);
  return b ? { bonuses: b } : undefined;
}

const isStatus = (v: unknown): v is AgreementStatus => typeof v === 'string' && (AGREEMENT_STATUSES as readonly string[]).includes(v);

function termsOf(v: unknown): AgreementTerms | undefined {
  if (!isRecord(v)) return undefined;
  const scope = scopeOf(v.scope);
  if (!scope || !isInt(v.noticeTurns) || v.noticeTurns < 0 || v.noticeTurns > MAX_NOTICE_TURNS) return undefined;
  const t: AgreementTerms = { scope, noticeTurns: v.noticeTurns };
  if (isInt(v.borderCap)) t.borderCap = v.borderCap;
  if (isInt(v.untilTurn)) t.untilTurn = v.untilTurn;
  if (isInt(v.untilPlayerOut)) t.untilPlayerOut = v.untilPlayerOut;
  if (isInt(v.against)) t.against = v.against;
  return t;
}

/**
 * An agreement read back, or `undefined` when it is unusable. A two-party agreement (`a<n>`) reads exactly as
 * before #680: any `parties`, `source` or `notices` on it is ignored.
 */
export function agreementOf(v: unknown): Agreement | undefined {
  return agreementLike(v, AGREEMENT_ID);
}

/** #680: a pact read back (`p<n>`, 2–{@link MAX_PARTIES} distinct parties), or `undefined` when it is unusable. */
export function pactOf(v: unknown): Agreement | undefined {
  const a = agreementLike(v, PACT_ID);
  if (!a || !isRecord(v)) return undefined;
  const parties = ints(v.parties);
  if (!parties || parties.length < 2 || parties.length > MAX_PARTIES || new Set(parties).size !== parties.length) return undefined;
  a.parties = [...parties].sort((x, y) => x - y);
  if (v.source === 'reported') a.source = 'reported';
  else if (v.source === 'ledger') a.source = 'ledger';
  const notices = Array.isArray(v.notices)
    ? v.notices.filter((n): n is PartyNotice => isRecord(n) && isInt(n.player) && isInt(n.turn) && a.parties!.includes(n.player))
    : [];
  const restOf = (r: unknown): Pick<PartyNotice, 'rest'> => (r === 'continue' || r === 'end' ? { rest: r } : {});
  if (notices.length) a.notices = [...new Map(notices.map((n) => [n.player, { player: n.player, turn: n.turn, ...restOf(n.rest) }])).values()];
  return a;
}

function agreementLike(v: unknown, idPattern: RegExp): Agreement | undefined {
  if (!isRecord(v) || typeof v.id !== 'string' || !idPattern.test(v.id) || !isInt(v.with) || v.kind !== 'truce' || !isStatus(v.status) || !isInt(v.createdTurn))
    return undefined;
  const terms = termsOf(v.terms);
  if (!terms || !Array.isArray(v.history)) return undefined;
  const pact = idPattern === PACT_ID;
  const history = v.history
    .filter((h): h is { turn: number; status: AgreementStatus; by?: unknown } => isRecord(h) && isInt(h.turn) && isStatus(h.status))
    .map((h) => (pact && isInt(h.by) ? { turn: h.turn, status: h.status, by: h.by } : { turn: h.turn, status: h.status }));
  const a: Agreement = { id: v.id, with: v.with, kind: 'truce', status: v.status, createdTurn: v.createdTurn, terms, history };
  if (isInt(v.agreedTurn)) a.agreedTurn = v.agreedTurn;
  if (isInt(v.noticeTurn)) a.noticeTurn = v.noticeTurn;
  if (isInt(v.endedTurn)) a.endedTurn = v.endedTurn;
  if (typeof v.enforced === 'boolean') a.enforced = v.enforced;
  if (typeof v.retaliated === 'boolean') a.retaliated = v.retaliated;
  // #998: breaks of mine reversed (absent in files before it).
  const reversals = Array.isArray(v.reversals) ? v.reversals.map(reversalOf).filter((r): r is BreakReversal => r !== undefined).slice(-MAX_REVERSALS) : [];
  if (reversals.length) a.reversals = reversals;
  // #998 item 2: dated amendments of the terms (absent in files before them). An unreadable one is dropped: the turns
  // before it then read the terms after it.
  const amendments = Array.isArray(v.amendments)
    ? v.amendments.map(amendmentOf).filter((m): m is TermsAmendment => m !== undefined).slice(-MAX_AMENDMENTS)
    : [];
  if (amendments.length) a.amendments = amendments;
  const exceptions = Array.isArray(v.exceptions) ? v.exceptions.map(exceptionOf).filter((e): e is AgreementException => e !== undefined).slice(-MAX_EXCEPTIONS) : [];
  if (exceptions.length) a.exceptions = exceptions;
  const caps = Array.isArray(v.caps) ? v.caps.map(capOf).filter((c): c is AgreementCap => c !== undefined).slice(-MAX_CAPS) : [];
  if (caps.length) a.caps = caps;
  // #833: who knows of it (absent in files before it: its parties only).
  if (v.knownTo === 'public') a.knownTo = 'public';
  else {
    const known = ints(v.knownTo);
    if (known?.length) a.knownTo = [...new Set(known)].sort((x, y) => x - y).slice(0, MAX_KNOWN_TO);
  }
  return a;
}

/** #998 item 2: a terms amendment read back, or `undefined` when it is unusable. */
function amendmentOf(v: unknown): TermsAmendment | undefined {
  if (!isRecord(v) || !isInt(v.turn)) return undefined;
  const previous = termsOf(v.previous);
  if (!previous) return undefined;
  const m: TermsAmendment = { turn: v.turn, previous };
  if (typeof v.note === 'string' && v.note.length) m.note = v.note.slice(0, MAX_EXCEPTION_NOTE);
  return m;
}

/** #998: a break reversal read back, or `undefined` when it is unusable. */
function reversalOf(v: unknown): BreakReversal | undefined {
  if (!isRecord(v) || !isInt(v.turn) || !isInt(v.breakTurn) || !isStatus(v.restored)) return undefined;
  const r: BreakReversal = { turn: v.turn, breakTurn: v.breakTurn, restored: v.restored };
  if (typeof v.note === 'string' && v.note.length) r.note = v.note.slice(0, MAX_EXCEPTION_NOTE);
  return r;
}

/** A territory cap read back, or `undefined` when it is unusable (files before it have none). */
function capOf(v: unknown): AgreementCap | undefined {
  if (!isRecord(v) || !isInt(v.territory) || !isInt(v.max) || v.max < 0 || !isInt(v.addedTurn)) return undefined;
  const c: AgreementCap = { territory: v.territory, max: v.max, addedTurn: v.addedTurn };
  if (typeof v.note === 'string' && v.note.length) c.note = v.note.slice(0, MAX_EXCEPTION_NOTE);
  return c;
}

/**
 * A partner-approved exception read back, or `undefined` when it is unusable (files before it have none). Fields this
 * build does not know are kept as written (forward compatibility); an unusable `leave` is dropped, and an unusable
 * `parties` reads as `[]` (covering no partner: fail safe).
 */
function exceptionOf(v: unknown): AgreementException | undefined {
  if (!isRecord(v) || typeof v.id !== 'string' || !/^e\d{1,9}$/.test(v.id)) return undefined;
  if (typeof v.direction !== 'string' || !(EXCEPTION_DIRECTIONS as readonly string[]).includes(v.direction)) return undefined;
  const territories = ints(v.territories);
  if (!territories?.length || !isInt(v.fromTurn) || !isInt(v.toTurn) || v.fromTurn > v.toTurn || !isInt(v.recordedTurn)) return undefined;
  const { id: _i, direction: _d, territories: _t, fromTurn: _f, toTurn: _o, recordedTurn: _r, note: _n, leave: _l, parties: _p, partiesUnread: _u, ...extras } = v;
  const e: AgreementException = {
    ...extras,
    id: v.id,
    direction: v.direction as AgreementException['direction'],
    territories,
    fromTurn: v.fromTurn,
    toTurn: v.toTurn,
    recordedTurn: v.recordedTurn,
  };
  if (typeof v.note === 'string' && v.note.length) e.note = v.note.slice(0, MAX_EXCEPTION_NOTE);
  if (v.direction === 'theirs' && isInt(v.leave) && v.leave >= 0) e.leave = v.leave;
  // A pact exception's partners (distinct, ascending). Fail safe: a `parties` present but unusable (not a list of ids,
  // or empty) covers no partner, so the truce still binds every one; only an absent field means every partner.
  if ('parties' in v) {
    const parties = ints(v.parties);
    e.parties = parties?.length ? [...new Set(parties)].sort((x, y) => x - y) : [];
    // Marked, so a `theirs` one taken is never read as a break (see `AgreementException.partiesUnread`).
    if (!parties?.length) e.partiesUnread = true;
  }
  return e;
}

const COMMITMENT_ID = /^c(\d{1,9})$/;

/**
 * #685: a pact commitment's other parties (2+ distinct ids, ascending; `min` 1 for an exception, which may be for one
 * partner of a pact only); nothing when absent or unusable.
 */
function partiesOf(v: unknown, min = 2): { parties?: number[] } {
  const ids = ints(v);
  return ids && ids.length >= min && ids.length < MAX_PARTIES && new Set(ids).size === ids.length ? { parties: [...ids].sort((x, y) => x - y) } : {};
}

/** A commitment read back, or `undefined` when it is unusable. */
export function commitmentOf(v: unknown): RecordedCommitment | undefined {
  if (!isRecord(v) || typeof v.id !== 'string' || !COMMITMENT_ID.test(v.id) || !isInt(v.sentTurn)) return undefined;
  if (typeof v.kind !== 'string' || !(COMMITMENT_KINDS as readonly string[]).includes(v.kind)) return undefined;
  const base = { id: v.id, sentTurn: v.sentTurn };
  switch (v.kind) {
    case 'no-attack': {
      const scope = scopeOf(v.scope);
      if (!scope || !isInt(v.with) || !isInt(v.fromTurn) || !isInt(v.toTurn)) return undefined;
      return { ...base, kind: 'no-attack', with: v.with, scope, fromTurn: v.fromTurn, toTurn: v.toTurn };
    }
    case 'will-attack':
      if (!isInt(v.turn) || (!isInt(v.with) && !isInt(v.territory))) return undefined;
      return { ...base, kind: 'will-attack', turn: v.turn, ...(isInt(v.with) ? { with: v.with } : {}), ...(isInt(v.territory) ? { territory: v.territory } : {}) };
    case 'card-play': {
      if (typeof v.card !== 'string' || !(PROMISED_CARDS as readonly string[]).includes(v.card)) return undefined;
      const due: CardPlayDue | undefined = v.due === 'when-complete' ? 'when-complete' : isRecord(v.due) && isInt(v.due.byTurn) ? { byTurn: v.due.byTurn } : undefined;
      if (!due) return undefined;
      const players = ints(v.players);
      const among = ints(v.among);
      return {
        ...base,
        kind: 'card-play',
        card: v.card as PromisedCard,
        ...(isInt(v.with) ? { with: v.with } : {}),
        ...(players?.length ? { players } : {}),
        ...(among?.length ? { among } : {}),
        due,
        ...(isInt(v.fulfilledTurn) ? { fulfilledTurn: v.fulfilledTurn } : {}),
        ...(v.backfilled === true ? { backfilled: true as const } : {}),
      };
    }
    case 'exception':
      if (typeof v.agreement !== 'string' || !isInt(v.with) || typeof v.exception !== 'string' || !/^e\d{1,9}$/.test(v.exception)) return undefined;
      return { ...base, kind: 'exception', agreement: v.agreement, with: v.with, exception: v.exception, ...partiesOf(v.parties, 1), ...(v.backfilled === true ? { backfilled: true as const } : {}) };
    case 'notice':
      if (typeof v.agreement !== 'string' || !isInt(v.with) || !isInt(v.endsTurn)) return undefined;
      return { ...base, kind: 'notice', agreement: v.agreement, with: v.with, ...partiesOf(v.parties), endsTurn: v.endsTurn };
    default:
      if (typeof v.agreement !== 'string' || !isInt(v.with)) return undefined;
      return { ...base, kind: v.kind as 'propose' | 'accept', agreement: v.agreement, with: v.with, ...partiesOf(v.parties) };
  }
}

/** A commitment of a kind this build does not know, with a usable id and turn: kept as written. */
const foreignCommitment = (v: unknown): v is Record<string, unknown> =>
  isRecord(v) && typeof v.id === 'string' && COMMITMENT_ID.test(v.id) && isInt(v.sentTurn) && typeof v.kind === 'string' && !(COMMITMENT_KINDS as readonly string[]).includes(v.kind);

/** The commitments of a ledger file, the unusable dropped, those of a kind unknown here kept apart; absent when none. */
function commitmentsOf(v: unknown): { commitments?: RecordedCommitment[]; foreignCommitments?: Record<string, unknown>[] } {
  if (!Array.isArray(v)) return {};
  const list = v.map(commitmentOf).filter((c): c is RecordedCommitment => c !== undefined);
  const foreign = v.filter(foreignCommitment);
  return { ...(list.length ? { commitments: list } : {}), ...(foreign.length ? { foreignCommitments: foreign } : {}) };
}

/** #680: the pacts of a ledger file, the unusable dropped; absent when none. */
function pactsOf(v: unknown): { pacts?: Agreement[] } {
  if (!Array.isArray(v)) return {};
  const list = v.map(pactOf).filter((a): a is Agreement => a !== undefined);
  return list.length ? { pacts: list } : {};
}

/** The next commitment id in `ledger`: `c1`, `c2`, … */
export function nextCommitmentId(ledger: Pick<RelationsLedger, 'commitments' | 'foreignCommitments'>): string {
  const ids = [...(ledger.commitments ?? []), ...(ledger.foreignCommitments ?? [])].map((c) => String(c.id));
  const n = ids.reduce((m, id) => Math.max(m, Number(COMMITMENT_ID.exec(id)?.[1] ?? 0)), 0);
  return `c${n + 1}`;
}

/** The coordination notes of a ledger file, the unusable dropped; absent when none. */
function coordinationsOf(v: unknown): { coordination?: Coordination[] } {
  if (!Array.isArray(v)) return {};
  const list = v.map(coordinationOf).filter((c): c is Coordination => c !== undefined);
  return list.length ? { coordination: list.slice(-MAX_COORDINATION) } : {};
}

/** #386: the intel of a ledger file, the unusable entries dropped; absent when none. */
export function intelOf(v: unknown): { intel?: StoredIntel } {
  if (!isRecord(v)) return {};
  const list = (x: unknown): Rec[] => (Array.isArray(x) ? x.filter(isRecord) : []);
  const intel: StoredIntel = {
    avoidTerritories: list(v.avoidTerritories)
      .filter((a) => isInt(a.territory) && isInt(a.turn))
      .map((a) => ({ territory: a.territory as number, turn: a.turn as number, ...(isInt(a.promisedTo) ? { promisedTo: a.promisedTo } : {}) })),
    avoidPlayers: list(v.avoidPlayers)
      .filter((a) => isInt(a.player) && isInt(a.turn) && typeof a.reason === 'string' && (AVOID_REASONS as readonly string[]).includes(a.reason))
      .map((a) => ({ player: a.player as number, turn: a.turn as number, reason: a.reason as AvoidReason })),
    incomes: list(v.incomes)
      .filter((a) => isInt(a.player) && isInt(a.income) && a.income >= 0 && isInt(a.turn))
      .map((a) => ({ player: a.player as number, income: a.income as number, turn: a.turn as number })),
  };
  return intelIsEmpty(intel) ? {} : { intel };
}

function usageOf(v: unknown): Record<string, TruceUsage[]> {
  if (!isRecord(v)) return {};
  const out: Record<string, TruceUsage[]> = {};
  for (const [k, list] of Object.entries(v)) {
    if (!/^\d+$/.test(k) || !Array.isArray(list)) continue;
    out[k] = list
      .filter((u): u is Rec => isRecord(u) && typeof u.agreementId === 'string')
      .map((u) => ({
        agreementId: u.agreementId as string,
        armiesFreed: finiteOrNull(u.armiesFreed),
        lossIfBroken: finiteOrNull(u.lossIfBroken),
        ...('incomeLostIfBroken' in u ? { incomeLostIfBroken: finiteOrNull(u.incomeLostIfBroken) } : {}),
      }));
  }
  return out;
}

/** An empty ledger for `gameId` as `playerId`. */
export const emptyLedger = (gameId: number, playerId: number): RelationsLedger => ({ gameId, playerId, agreements: [], usage: {} });

/**
 * The ledger of `gameId` as `playerId` recorded it; `undefined` when there is none, it is another
 * account's, or it is unusable. Never throws.
 */
export async function readLedger(dir: string, gameId: number, playerId: number): Promise<RelationsLedger | undefined> {
  try {
    const c: unknown = JSON.parse(await readFile(relationsPath(dir, gameId, playerId), 'utf8'));
    if (!isRecord(c) || c.gameId !== gameId || c.playerId !== playerId || !Array.isArray(c.agreements)) return undefined;
    const agreements = c.agreements.map(agreementOf).filter((a): a is Agreement => a !== undefined);
    return { gameId, playerId, agreements, ...pactsOf(c.pacts), usage: usageOf(c.usage), ...commitmentsOf(c.commitments), ...intelOf(c.intel), ...coordinationsOf(c.coordination) };
  } catch {
    return undefined;
  }
}

/**
 * The ledger for a write: `null` when there is no file yet, `'unreadable'` when a file exists but
 * cannot be read as this game's and account's ledger (bad JSON, another shape, a read error), so a
 * caller never replaces recorded agreements with an empty ledger.
 */
export async function readLedgerForWrite(
  dir: string,
  gameId: number,
  playerId: number,
): Promise<RelationsLedger | null | 'unreadable'> {
  let text: string;
  try {
    text = await readFile(relationsPath(dir, gameId, playerId), 'utf8');
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unreadable';
  }
  try {
    const c: unknown = JSON.parse(text);
    if (!isRecord(c) || c.gameId !== gameId || c.playerId !== playerId || !Array.isArray(c.agreements)) return 'unreadable';
    const agreements = c.agreements.map(agreementOf).filter((a): a is Agreement => a !== undefined);
    return { gameId, playerId, agreements, ...pactsOf(c.pacts), usage: usageOf(c.usage), ...commitmentsOf(c.commitments), ...intelOf(c.intel), ...coordinationsOf(c.coordination) };
  } catch {
    return 'unreadable';
  }
}

/**
 * The ledger with its agreements in id order, at most {@link MAX_AGREEMENTS} of them (over ones
 * dropped oldest first), and at most {@link MAX_USAGE_TURNS} usage turns.
 */
export function boundLedger(ledger: RelationsLedger): RelationsLedger {
  const bounded = (list: readonly Agreement[]): Agreement[] => {
    let out = [...list].sort((a, b) => idNumber(a.id) - idNumber(b.id) || (a.id < b.id ? -1 : 1));
    if (out.length > MAX_AGREEMENTS) {
      const over = out.filter((a) => a.endedTurn !== undefined).sort((a, b) => a.endedTurn! - b.endedTurn! || (a.id < b.id ? -1 : 1));
      const drop = new Set(over.slice(0, out.length - MAX_AGREEMENTS).map((a) => a.id));
      out = out.filter((a) => !drop.has(a.id)).slice(-MAX_AGREEMENTS);
    }
    return out;
  };
  const agreements = bounded(ledger.agreements);
  const pacts = ledger.pacts?.length ? { pacts: bounded(ledger.pacts) } : {};
  const turns = Object.keys(ledger.usage)
    .map(Number)
    .sort((a, b) => b - a)
    .slice(0, MAX_USAGE_TURNS)
    .sort((a, b) => a - b);
  // A commitment of a kind unknown here goes back in id order beside the others, so no build drops another's.
  const allCommitments = [...(ledger.commitments ?? []), ...((ledger.foreignCommitments ?? []) as unknown as RecordedCommitment[])].sort(
    (a, b) => Number(COMMITMENT_ID.exec(a.id)?.[1] ?? 0) - Number(COMMITMENT_ID.exec(b.id)?.[1] ?? 0),
  );
  const commitments = allCommitments.length ? { commitments: allCommitments.slice(-MAX_COMMITMENTS) } : {};
  const { commitments: _all, foreignCommitments: _foreign, intel: _intel, coordination: _coord, pacts: _pacts, ...rest } = ledger;
  const coordination = ledger.coordination?.length ? { coordination: ledger.coordination.slice(-MAX_COORDINATION) } : {};
  const intel = intelIsEmpty(ledger.intel)
    ? {}
    : {
        intel: {
          avoidTerritories: ledger.intel!.avoidTerritories.slice(-MAX_INTEL_TERRITORIES),
          avoidPlayers: ledger.intel!.avoidPlayers.slice(-MAX_INTEL_PLAYERS),
          incomes: ledger.intel!.incomes.slice(-MAX_INTEL_PLAYERS),
        },
      };
  return { ...rest, agreements, ...pacts, usage: Object.fromEntries(turns.map((t) => [String(t), ledger.usage[String(t)]!])), ...commitments, ...intel, ...coordination };
}

/** Write the ledger (bounded), atomically, 0600. `true` when written; never throws. */
export async function writeLedger(dir: string, ledger: RelationsLedger): Promise<boolean> {
  try {
    // No path lock here: the tools that read-modify-write a ledger hold it around this call (src/tools/relations.ts).
    await writeJsonAtomic(relationsPath(dir, ledger.gameId, ledger.playerId), relationsDir(dir), boundLedger(ledger));
    return true;
  } catch {
    return false;
  }
}

/** The next agreement id in `ledger`: `a1`, `a2`, … */
export function nextAgreementId(ledger: { agreements: readonly Agreement[] }): string {
  const n = ledger.agreements.reduce((m, a) => Math.max(m, idNumber(a.id)), 0);
  return `a${n + 1}`;
}

/** #680: the next pact id in `ledger`: `p1`, `p2`, … */
export function nextPactId(ledger: { pacts?: readonly Agreement[] | undefined }): string {
  const n = (ledger.pacts ?? []).reduce((m, a) => Math.max(m, idNumber(a.id)), 0);
  return `p${n + 1}`;
}

/**
 * #680: every truce with me in `ledger` as the planner, the submit refusal and the checks read it: the two-party
 * agreements, then each pact I am a party to as one pairwise agreement per partner (`trucesWithMe`). `[]` without a ledger.
 */
export const ledgerTruces = (ledger: Pick<RelationsLedger, 'agreements' | 'pacts' | 'playerId'> | undefined): Agreement[] =>
  ledger ? trucesWithMe(ledger.agreements, ledger.pacts, ledger.playerId) : [];

/**
 * Part B2: record what each truce freed and would cost on `turn`. Writes only when a ledger
 * exists for the game. `true` when written; never throws.
 */
export async function recordTruceUsage(dir: string, gameId: number, playerId: number, turn: number, usage: readonly TruceUsage[]): Promise<boolean> {
  return withLedgerLock(dir, gameId, playerId, async () => {
    const ledger = await readLedger(dir, gameId, playerId);
    if (!ledger) return false;
    return writeLedger(dir, { ...ledger, usage: { ...ledger.usage, [String(turn)]: [...usage] } });
  });
}

/**
 * Run a read-modify-write of one ledger under the in-process lock for its file (src/path-lock.ts),
 * so two calls in this process never lose each other's change. Not re-entrant: never nest it on
 * the same ledger.
 */
export const withLedgerLock = <T>(dir: string, gameId: number, playerId: number, fn: () => Promise<T>): Promise<T> =>
  withPathLock(relationsPath(dir, gameId, playerId), fn);

/**
 * A confirmed submit's card plays (card name, players by GameFeed id) against my card promises: each unfulfilled,
 * not lapsed, that a play keeps gets `fulfilledTurn` = `turn` (one play keeps one promise, oldest first). The ids
 * fulfilled; `[]` when none or no ledger, `null` when the ledger could not be read or written. Never throws.
 */
export async function recordCardPlaysFulfilled(
  dir: string,
  gameId: number,
  playerId: number,
  turn: number,
  plays: readonly { card: string; players: readonly number[] }[],
): Promise<string[] | null> {
  if (!plays.length) return [];
  try {
    return await withLedgerLock(dir, gameId, playerId, async () => {
      const read = await readLedgerForWrite(dir, gameId, playerId);
      if (read === null) return [];
      if (read === 'unreadable') return null;
      const left = [...plays];
      const done: string[] = [];
      const commitments = (read.commitments ?? []).map((c) => {
        if (c.kind !== 'card-play' || c.fulfilledTurn !== undefined || cardPlayLapsed(c, turn)) return c;
        const i = left.findIndex((p) => cardPlayHonours(c, p));
        if (i < 0) return c;
        left.splice(i, 1);
        done.push(c.id);
        return { ...c, fulfilledTurn: turn };
      });
      if (!done.length) return [];
      return (await writeLedger(dir, { ...read, commitments })) ? done : null;
    });
  } catch {
    return null;
  }
}
