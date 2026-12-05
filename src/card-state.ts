// My card state for a person: the whole cards I hold (by type, with how many) and the pieces toward the next
// card of each type, read from the current GameStanding's `PlayerCards` (docs/WEB-PROTOCOL.md "A team's hand":
// `PlayerID`, `Pieces`, `WholeCards` by GUID, per player, keyed by the in-game id). Shown by warapp_get_game and
// warapp_begin_turn.
//
// The whole cards are `readHand`'s (VERIFIED live, #20, #310). The pieces are UNVERIFIED live: `Pieces` is a
// dict card type → count, and the decoder keeps field names minified, so it is found by shape — the one field of
// the player's PlayerCards that is a list of `[card type, count]` pairs (a type id, or a record whose one integer
// is the type id). Several ids (a team) sum the pieces, as the client's merged team hand does. Pure; never throws.

import { cardTypeByName, cardTypeName, handReadable, readHand, type Card } from './cards.js';
import { sanctionsSettings, type SanctionsSettings } from './analysis/cards-in-effect.js';
import { currentStanding, standingFromInfo } from './live.js';
import type { GameSettings } from './normalize.js';
import { fields, isObj } from './protocol/decoded.js';
import { cardClock, cardOddsWithin, turnsToCard, type CardClock } from './strategy/card-clock.js';
import { asInt, isInt } from './scalars.js';

/** One card type I hold. */
export interface HeldCards {
  type: number;
  name: string;
  count: number;
  /** A Reinforcement card's armies, when the instances say (the largest). */
  armies?: number;
}

/** Pieces toward my next card of one type. */
export interface CardPieces {
  type: number;
  name: string;
  pieces: number;
  /** Pieces one whole card needs (the game's settings); `null` when they do not say. */
  of: number | null;
  /**
   * Capturing turns until the next card of this type, from the pieces held now (see `turnsAwayNote`): `guaranteed` from
   * what every capturing turn is sure to bring, `fastest` when every random piece is its own; `null` in a field when it
   * never comes that way. `null` when the game's pieces per turn are not in its settings.
   */
  turnsAway: { guaranteed: number | null; fastest: number | null } | null;
  /** The first turn it can be played (the turn after its last piece arrives); `null` when unknown. */
  firstPlayableTurn: { guaranteed: number | null; fastest: number | null } | null;
  /**
   * The chance (0–1, 2 places) the next card of this type completes within 1, 2 and 3 capturing turns, from a GUESSED draw
   * model (see `oddsNote`); `null` when the game's pieces per turn are not in its settings.
   */
  odds: { within1: number; within2: number; within3: number } | null;
}

export interface CardState {
  /** Whole cards held, by type (ascending type id). */
  held: HeldCards[];
  /** Whole cards held in all. */
  total: number;
  /** Most whole cards the hand may hold before one must be played or discarded; `null` when unknown. */
  maxCardsHold: number | null;
  /** Pieces toward the next card of each type in play; `null` when they could not be read. */
  pieces: CardPieces[] | null;
  /**
   * Owner request 2026-11-24: each card in play whose settings change how it plays — its `Duration`, and for
   * Sanctions the `percentage` (a fraction; negative raises the target's income), its `effect` and whom it goes
   * on (`targets`). Absent when no card in play has one.
   */
  settings?: CardSetting[];
  note: string;
  /** What `turnsAway` assumes, and why it is `null` when it is. Present with `pieces`. */
  turnsAwayNote?: string;
  /** What `odds` assumes (a capture every turn, an UNVERIFIED draw model), and why it is `null` when it is. Present with `pieces`. */
  oddsNote?: string;
  /**
   * `none-earned-yet`: the standing carries no entry for me and the game's card rules say no whole card can exist yet
   * ({@link handEmptyByRule}), so the hand is read as empty (on turn 1 the pieces as the starting pieces).
   */
  handBasis?: 'none-earned-yet';
  /**
   * The pieces shown are INFERRED from the settings (each owner's `InitialPieces`, with no entry to read on turn 1),
   * not read from war.app. Present only then.
   */
  piecesInferred?: true;
}

/** One card's settings, as the game's settings give them. */
export interface CardSetting {
  type: number;
  name: string;
  duration?: number;
  percentage?: number | null;
  effect?: SanctionsSettings['effect'];
  targets?: SanctionsSettings['targets'];
}

const MAX_DEPTH = 32;
const GUID_RE = /^[0-9a-f-]{32,38}$/i;

/** The card type a dict key names: an integer, or a record whose one integer field is it. */
function typeKey(k: unknown): number | undefined {
  if (isInt(k)) return k;
  if (isObj(k)) {
    const ints = fields(k).filter(isInt);
    return ints.length === 1 ? ints[0] : undefined;
  }
  return undefined;
}

/** A `[card type, count]` dict: every item a pair of a type key and an integer count. */
function piecesDict(v: unknown): Map<number, number> | undefined {
  if (!Array.isArray(v) || v.length === 0) return undefined;
  const out = new Map<number, number>();
  for (const item of v) {
    if (!Array.isArray(item) || item.length !== 2) return undefined;
    const [k, n] = item as [unknown, unknown];
    if (typeof k === 'string' && GUID_RE.test(k)) return undefined;
    const type = typeKey(k);
    if (type === undefined || !isInt(n) || n < 0) return undefined;
    out.set(type, (out.get(type) ?? 0) + n);
  }
  return out;
}

/**
 * The pieces under the given in-game ids, summed by card type: `undefined` when no PlayerCards entry of theirs
 * shows a pieces dict. An entry whose lists are all empty but for its whole cards reads as no pieces.
 */
export function readPieces(info: unknown, ids: number | readonly number[]): Map<number, number> | undefined {
  const owners = new Set(typeof ids === 'number' ? [ids] : ids);
  const total = new Map<number, number>();
  let found = false;
  const playerCards = (v: unknown): void => {
    if (!isObj(v)) return;
    const values = fields(v);
    const dict = values.map(piecesDict).find((d) => d !== undefined);
    if (dict) {
      found = true;
      for (const [t, n] of dict) total.set(t, (total.get(t) ?? 0) + n);
      return;
    }
    // Pieces empty: every list is empty, or a list of whole cards (GUID keys), and at least two lists stand.
    const lists = values.filter(Array.isArray);
    if (lists.length >= 2 && lists.filter((l) => l.length === 0).length >= 1) found = true;
  };
  const walk = (v: unknown, depth: number): void => {
    if (depth > MAX_DEPTH) return;
    if (Array.isArray(v)) {
      for (const item of v) {
        if (Array.isArray(item) && item.length === 2 && isInt(item[0]) && owners.has(item[0]) && isObj(item[1]) && /PlayerCards$/.test(String(item[1].$type))) {
          playerCards(item[1]);
        } else walk(item, depth + 1);
      }
      return;
    }
    if (!isObj(v)) return;
    for (const [k, f] of Object.entries(v)) if (k !== '$type') walk(f, depth + 1);
  };
  const standing = currentStanding(info);
  if (standing) walk(standing, 0);
  return found ? total : undefined;
}

/**
 * Whether a hand with no PlayerCards entry is empty by the game's own card rules: war.app appears to write a player's
 * entry only once it has pieces (seen live on turn 1; docs/WEB-PROTOCOL.md "An unreadable hand"), so a missing entry
 * reads as "no cards" only when no whole card can exist yet. True only when ALL hold: the standing decoded with its
 * territories; the game runs no mods (`modIds` read and empty); every card in play has its `<X>Card` record with
 * `NumPieces`; on turn 1 every card starts short of a whole one (`InitialPieces < NumPieces`; a team — several
 * owners, or `team` — the owners' starting pieces SUMMED, since a team's pieces may pool), on a later turn (never a
 * team's: it stays unknown) the pieces per turn are in the settings and the turn is before every card's fastest first
 * playable turn; and no player's entry in the standing shows a whole card, or more pieces of a card than the clock
 * allows by this turn. Pure; never throws.
 */
export function handEmptyByRule(
  info: unknown,
  owners: number | readonly number[],
  settings: GameSettings | undefined,
  turn: number | null | undefined,
  opts: { team?: boolean } = {},
): boolean {
  try {
    const ownerCount = typeof owners === 'number' ? 1 : new Set(owners).size;
    if (ownerCount < 1) return false;
    const team = opts.team === true || ownerCount > 1;
    if (!settings?.cards.length || typeof turn !== 'number' || !Number.isInteger(turn) || turn < 1) return false;
    if (!settings.modIds || settings.modIds.length > 0) return false;
    const standing = currentStanding(info);
    if (!standing || !standingFromInfo(info)?.length) return false;
    // Every card in play has its record with its pieces.
    for (const key of settings.cards) {
      const r = settings.raw[`${key}Card`];
      if (!isObj(r) || asInt(r.NumPieces) === undefined) return false;
    }
    const clock = cardClock(settings);
    if (!clock || clock.cards.length !== settings.cards.length) return false;
    if (!clock.cards.every((c) => ownerCount * c.initialPieces < c.pieces)) return false;
    if (turn > 1) {
      if (team) return false;
      if (!clock.piecesPerTurnKnown) return false;
      if (!clock.cards.every((c) => c.firstPlayableTurn.fastest === null || turn < c.firstPlayableTurn.fastest)) return false;
    }
    // The most pieces of each card any player can hold at the start of this turn.
    const allowed = new Map<number, number>();
    for (const c of clock.cards) {
      const type = cardTypeByName(c.card);
      if (type === undefined) return false;
      const rate = c.minimumPerTurn + (c.weight > 0 ? clock.randomPerTurn : 0);
      allowed.set(type, c.initialPieces + (turn - 1) * rate);
    }
    // Sanity: no entry in the standing contradicts the rule (a whole card anywhere, or pieces past the clock).
    let contradicted = false;
    const walk = (v: unknown, depth: number): void => {
      if (contradicted || depth > MAX_DEPTH) return;
      if (Array.isArray(v)) {
        for (const item of v) walk(item, depth + 1);
        return;
      }
      if (!isObj(v)) return;
      const type = String(v.$type ?? '');
      if (/CardInstance$/.test(type)) {
        contradicted = true;
        return;
      }
      if (/PlayerCards$/.test(type)) {
        const dict = fields(v).map(piecesDict).find((d) => d !== undefined);
        for (const [t, n] of dict ?? []) if (n > (allowed.get(t) ?? 0)) contradicted = true;
      }
      for (const [k, f] of Object.entries(v)) if (k !== '$type') walk(f, depth + 1);
    };
    walk(standing, 0);
    return !contradicted;
  } catch {
    return false;
  }
}

/** Whole cards grouped by type. */
export function heldCards(hand: readonly Card[]): HeldCards[] {
  const by = new Map<number, HeldCards>();
  for (const c of hand) {
    const h = by.get(c.type) ?? { type: c.type, name: c.name, count: 0 };
    h.count += 1;
    if (c.armies !== undefined) h.armies = Math.max(h.armies ?? 0, c.armies);
    by.set(c.type, h);
  }
  return [...by.values()].sort((a, b) => a.type - b.type);
}

/** How many whole cards of `name` (`Airlift`, …) the hand holds. */
export const countOf = (state: Pick<CardState, 'held'>, name: string): number => state.held.find((h) => h.name === name)?.count ?? 0;

/**
 * My card state from a decoded LatestGameInfo: the whole cards held under `ids` (a team's merged hand when
 * several) and the pieces toward the next card of each type in play (`settings`), `undefined` when no card is
 * in play.
 */
export function cardState(info: unknown, ids: number | readonly number[], settings: GameSettings | undefined, turn?: number | null): CardState | undefined {
  const clock = cardClock(settings);
  if (!clock) return undefined;
  const hand = readHand(info, ids);
  const held = heldCards(hand);
  const emptyByRule = hand.length === 0 && !handReadable(info, ids) && handEmptyByRule(info, ids, settings, turn);
  // On turn 1 an empty hand by rule holds every card's starting pieces (no capturing turn has passed).
  const readOnBoard = readPieces(info, ids);
  const owners = typeof ids === 'number' ? 1 : new Set(ids).size;
  const inferred = readOnBoard === undefined && emptyByRule && turn === 1;
  const read = readOnBoard ?? (inferred ? startingPieces(clock, owners) : undefined);
  const pieces = read
    ? clock.cards.flatMap((c) => {
        const type = cardTypeByName(c.card);
        if (type === undefined) return [];
        const held = read.get(type) ?? 0;
        const away = turnsToCard(clock, c.card, held) ?? null;
        const at = (n: number | null): number | null => (n === null || turn === undefined || turn === null ? null : turn + n);
        const firstPlayableTurn = away && turn !== undefined && turn !== null ? { guaranteed: at(away.guaranteed), fastest: at(away.fastest) } : null;
        const odds = cardOddsWithin(clock, c.card, held) ?? null;
        return [{ type, name: cardTypeName(type), pieces: held, of: c.pieces, turnsAway: away, firstPlayableTurn, odds }];
      })
    : null;
  const settingsOf = cardSettings(settings, clock.cards.map((c) => c.card));
  return {
    held,
    total: hand.length,
    maxCardsHold: clock.maxCardsHold,
    pieces,
    ...(settingsOf.length ? { settings: settingsOf } : {}),
    note:
      'Whole cards are read from the live board (verified). ' +
      (inferred
        ? 'No card entry is on the board yet: the pieces shown are INFERRED from the starting pieces in the settings, not read.'
        : pieces
        ? 'Pieces are read from it too, by their shape: UNVERIFIED live — check one against the web client before relying on it.'
        : 'Pieces could not be read from the live board (their encoding is unverified), so none are shown.'),
    ...(pieces ? { turnsAwayNote: turnsAwayNote(clock.piecesPerTurnKnown), oddsNote: oddsNote(clock.piecesPerTurnKnown) } : {}),
    ...(emptyByRule ? { handBasis: 'none-earned-yet' as const } : {}),
    ...(inferred ? { piecesInferred: true as const } : {}),
  };
}

/** Every card's starting pieces, by type, summed over `owners` hand owners (a team's pieces pool). */
function startingPieces(clock: CardClock, owners: number): Map<number, number> {
  const out = new Map<number, number>();
  for (const c of clock.cards) {
    const type = cardTypeByName(c.card);
    if (type !== undefined) out.set(type, owners * c.initialPieces);
  }
  return out;
}

const turnsAwayNote = (known: boolean): string =>
  known
    ? '`turnsAway` counts capturing turns from the pieces held now and assumes a capture every turn (a turn without one ' +
      'brings no piece); a card completed by this turn\'s capture is playable next turn (`firstPlayableTurn`). It ' +
      'inherits the pieces\' UNVERIFIED read. Per player: a team\'s cards can come sooner.'
    : '`turnsAway` is null: the game\'s pieces per turn are not in its settings, so the turns cannot be counted.';

const oddsNote = (known: boolean): string =>
  known
    ? '`odds` is the chance the next card completes within 1, 2 and 3 capturing turns, assuming a capture every turn. ' +
      'The draw model is an UNVERIFIED guess: each turn brings the card\'s minimum for certain, and each random piece is ' +
      'drawn on its own, by card weight, with replacement (a completed card, or one at the held limit, still drawn). ' +
      'The live piece counts it starts from are UNVERIFIED too. Per player: a team\'s cards can come sooner.'
    : '`odds` is null: the game\'s pieces per turn are not in its settings, so the chances cannot be worked out.';

/**
 * One line of the capturing turns to each next card, for warapp_turn_queue's brief; `undefined` without a pieces read.
 * `in N` when guaranteed and fastest agree, `in F–G` when they differ, `in F at best, not guaranteed` with no minimum;
 * then the chance within 1 and 2 capturing turns (`(60%/84%)`), when known.
 */
export function cardsNextLine(state: CardState | undefined): string | undefined {
  if (!state?.pieces?.length) return undefined;
  if (state.pieces.every((p) => p.turnsAway === null)) return "Turns to the next card unknown: the game's pieces per turn are not in its settings.";
  const when = (p: CardPieces): string => {
    const a = p.turnsAway;
    if (!a || a.fastest === null) return a ? 'never' : 'unknown';
    if (a.guaranteed === null) return `in ${a.fastest} at best, not guaranteed`;
    return a.guaranteed === a.fastest ? `in ${a.fastest}` : `in ${a.fastest}–${a.guaranteed}`;
  };
  const pct = (n: number): string => `${Math.round(n * 100)}%`;
  const odds = (p: CardPieces): string => (p.odds ? ` (${pct(p.odds.within1)}/${pct(p.odds.within2)})` : '');
  return `Capturing turns to the next card, with the chance within 1/2 of them (a capture every turn; pieces and draw model UNVERIFIED): ${state.pieces.map((p) => `${p.name} ${p.pieces}/${p.of ?? '?'} ${when(p)}${odds(p)}`).join('; ')}.`;
}

/** The settings of the cards in play (`names`, as the clock lists them) that carry a duration, and Sanctions always. */
function cardSettings(settings: GameSettings | undefined, names: readonly string[]): CardSetting[] {
  return names
    .flatMap((name): CardSetting[] => {
      const type = cardTypeByName(name);
      if (type === undefined) return [];
      if (name === 'Sanctions') {
        const san = sanctionsSettings(settings);
        if (!san) return [];
        return [{ type, name: cardTypeName(type), ...(san.duration !== null ? { duration: san.duration } : {}), percentage: san.percentage, effect: san.effect, targets: san.targets }];
      }
      const raw = settings?.raw[`${name}Card`];
      const d = isObj(raw) ? Number(raw.Duration) : NaN;
      return Number.isInteger(d) && d >= 1 ? [{ type, name: cardTypeName(type), duration: d }] : [];
    })
    .sort((a, b) => a.type - b.type);
}

/**
 * Data audit 2026-12-01: the cards each seat's PlayerCards entry in the current standing shows — whole cards and pieces
 * by type — for every seat war.app sends one for (mine always; others' under fog UNVERIFIED live: a seat with no entry
 * is left out, never read as none). GameFeed ids; ids and counts only. Pure; never throws.
 */
export function cardsSeen(info: unknown, players: readonly { id: number; inGameId?: number }[]): { player: number; whole: number; pieces: Record<string, number> }[] {
  const out: { player: number; whole: number; pieces: Record<string, number> }[] = [];
  try {
    for (const p of players) {
      if (p.inGameId === undefined) continue;
      const pieces = readPieces(info, p.inGameId);
      if (pieces === undefined) continue;
      out.push({ player: p.id, whole: readHand(info, p.inGameId).length, pieces: Object.fromEntries([...pieces].sort((a, b) => a[0] - b[0]).map(([t, n]) => [String(t), n])) });
    }
  } catch {
    // what read so far
  }
  return out;
}
