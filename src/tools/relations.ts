// The agreement ledger's tools (docs/PLAN-TEAMS.md A2): `warapp_get_relations` (read-only on war.app;
// it caches the board it read, like warapp_track_opponents) and `warapp_record_agreement`, which
// writes only the server's own ledger (`<dataDir>/relations/<gameId>-<playerId>.json`) and the
// cross-game player record (src/player-record-store.ts; owner decision D5 of 2026-11-14: on, local
// and hosted, name-free per-agreement entries and tallies) — nothing is sent to war.app or to any
// player, so it is not confirm-gated. An agreement exists only because the player recorded it here with
// structured terms: chat is never parsed into one, and words change no flag — only the board does.
import { modPacts, modRelationsView, readModAlliances } from './mod-alliances.js';
import { boardCardsInEffect } from './card-effects.js';
import { McpToolError, toolAnnotations, type EnvSource } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { boardIncome, incomeRules, trackGame, trackOpponents, type MapGraph, type TurnBoard } from '../analysis/index.js';
import { agreementChange, cardPlayLapsed, MAX_MESSAGE_COMMITMENTS, type Commitment, type CommitmentRecord, type RecordedCommitment } from '../analysis/commitments.js';
import { backfillCommitmentArg, checkBackfillCommitments, type BackfillCommitmentArg } from './commitments.js';
import { playerRecord, recordDelta, recordEntryFor, type BreakContext, type RecordEntry, type RecordLeader } from '../analysis/player-record.js';
import {
  AGREEMENT_STATUSES,
  agreementState,
  breachWatch,
  capSelfCheck,
  EXCEPTION_DIRECTIONS,
  MAX_CAPS,
  MAX_KNOWN_TO,
  MAX_EXCEPTION_NOTE,
  MAX_NOTICE_TURNS,
  MAX_PARTIES,
  newAgreement,
  PACT_RESTS,
  OPENING_STATUSES,
  partyRefusal,
  scopeRefusal,
  tacitTruces,
  TERMINAL_STATUSES,
  transitionAgreement,
  reverseBreak,
  amendTerms,
  TRUCE_OUTGROW_RATIO,
  trust,
  truceEndgame,
  withCaps,
  withExceptions,
  type Agreement,
  type AgreementCap,
  type AgreementException,
  type AgreementScope,
  type AgreementTerms,
  type PartyNotice,
  type RelationPlayer,
  type WatchFlag,
  type WatchFlagKind,
} from '../analysis/relations.js';
import { pactState, pactsWithoutMe, pactViews, pairwiseView } from '../analysis/pacts.js';
import { widenKnownTo } from '../analysis/disclosure.js';
import { AVOID_REASONS, emptyIntel, INCOME_STALE_TURNS, intelIsEmpty, type StoredIntel } from '../analysis/intel.js';
import type { BoardState } from '../board.js';
import { boardStateFromLive } from '../live.js';
import type { Game, GameMap, Player } from '../normalize.js';
import { entryKey, legacyEntryKey, playerRecordEnabled, playerRecordState, readPlayerRecord, updatePlayerRecord } from '../player-record-store.js';
import {
  emptyLedger,
  ledgerTruces,
  nextAgreementId,
  nextCommitmentId,
  nextPactId,
  readLedger,
  readLedgerForWrite,
  withLedgerLock,
  writeLedger,
  type RelationsLedger,
} from '../relations-store.js';
import { carriesTeam, isTeamGame, teammatesOf } from '../teams.js';
import { readBoardHistory, readCachedOrders, writeBoardCache } from '../trend.js';
import { writeGameRecord } from '../replay.js';
import { currentTurn, gameIdArg, graphOf, namer, readAnnotations, respond, untrustedDescription, untrustedText, viewArg } from './common.js';
import { lookupMeta, mintMeta } from './hints.js';
import { loadLiveGame, type LiveContext } from './live-context.js';
import { playerArg, resolveMe } from './live.js';
import { mapOf } from './map.js';
import { cardsInPlay, recordProfile } from './profile-hook.js';
import { resolveBonus, resolvePlayer, resolveTerritory } from './resolve.js';
import { plannerSettings } from '../analysis/planner-settings.js';
import { boardHistory } from './turn.js';
import { captureObservation } from './decision-capture.js';
import { scrubNames } from '../decision-log.js';
import { coordinationDue, MAX_COORDINATION_NOTE, nextCoordinationId, type Coordination } from '../analysis/coordination.js';
import { resolveTeamsFor } from './team-source.js';
import { privateMessagingFields, privateMessagingOf } from '../private-messaging.js';
import { withLastTurn } from '../seen-deploys.js';

const VIEWS = ['compact', 'full'] as const;
const MAX_SCOPE_ITEMS = 200;

/** #386: what warapp_record_intel writes, and where. */
export const INTEL_NOTE =
  "Written only to the server's data directory (the game's agreement ledger: ids, turns and reason codes, no name or " +
  'message); nothing was sent to war.app or to any player. warapp_plan_turn and warapp_check_plan apply it by default.';

/** What the results say about the board-derived parts. */
export const RELATIONS_NOTE =
  'Flags come from your own board history (the boards warapp_plan_turn, warapp_track_opponents and this tool ' +
  'cached, with the orders warapp_submit_turn sent): a fog reveal is never an event, and an event the fog leaves ' +
  'open is `massing`, never `broken`. Chat is never read into an agreement and never moves a flag. A truce ' +
  'that two players agree to but the game does not enforce (no Diplomacy card) is a promise, not a rule.';

/** How the write is described: the server's data directory only (local or a hosted child's per-user dir), never war.app or a player. */
export const LEDGER_NOTE =
  "Written only to the server's data directory (the agreement ledger and the partner's name-free player record); " +
  'nothing is sent to war.app or to any player.';

const playerRef = z.union([z.string(), z.number()]);

/** The players as the ledger needs them. */
export const relationPlayers = (players: readonly Player[]) =>
  players.map((p) => ({
    id: p.id,
    isAI: p.isAI,
    humanTurnedIntoAI: p.humanTurnedIntoAI,
    ...(p.state !== undefined ? { state: p.state } : {}),
    ...(p.team !== undefined ? { team: p.team } : {}),
  }));

const alive = (p: Player) => p.state === undefined || p.state === 'Playing';

/** Incomes on the newest board: mine (from the board) and each opponent's tracked estimate. */
interface Incomes {
  mine: number | null;
  /** By opponent id: its estimate (`income`, else what it visibly earns); `null` when never seen. */
  opponents: Map<number, number | null>;
}

function incomesOf(graph: MapGraph, boards: readonly TurnBoard[], game: Game, me: Player, map: GameMap): Incomes {
  const newest = [...boards].sort((a, b) => a.turn - b.turn).at(-1);
  const opponents = new Map<number, number | null>();
  // A teammate is no opponent: its income is no rival's (#246).
  const mates = new Set(teammatesOf(game.players, me).map((p) => p.id));
  for (const p of game.players) if (p.id !== me.id && !mates.has(p.id) && alive(p)) opponents.set(p.id, null);
  if (!newest) return { mine: null, opponents };
  const held = new Set(
    newest.board.territories.filter((t) => t.owner.kind === 'player' && t.owner.playerId === me.id).map((t) => t.territoryId),
  );
  const mine = boardIncome(graph, held, incomeRules(game.settings)).total;
  const tracks = trackOpponents(graph, boards, me.id, plannerSettings(game.settings), trackGame(game.players, game.settings, map, game.endRules));
  for (const t of tracks) if (opponents.has(t.playerId)) opponents.set(t.playerId, t.firstSeen === null ? null : (t.income ?? t.visibleIncome));
  return { mine, opponents };
}

/** Whether the truce with `partner` is in its endgame; `null` when an income it needs is unknown. */
function endgameOf(incomes: Incomes, partner: number): boolean | null {
  const p = incomes.opponents.get(partner);
  if (incomes.mine === null || p === null || p === undefined) return null;
  const others = [...incomes.opponents].filter(([id]) => id !== partner);
  if (others.some(([, v]) => v === null)) return null;
  return truceEndgame({ mine: incomes.mine, partner: p, others: others.map(([, v]) => v!) });
}

/** Who leads by estimated income on the newest board: me, the partner or another; `unknown` when an income is. */
function leaderOf(incomes: Incomes, partner: number): RecordLeader {
  if (incomes.mine === null) return 'unknown';
  let best: { who: RecordLeader; v: number } = { who: 'me', v: incomes.mine };
  for (const [id, v] of [...incomes.opponents].sort(([a], [b]) => a - b)) {
    if (v === null) return 'unknown';
    if (v > best.v) best = { who: id === partner ? 'partner' : 'other', v };
  }
  return best.who;
}

/** The most territories a watch flag lists in a tool's answer; the rest are counted. */
export const MAX_FLAG_TERRITORIES = 5;

/**
 * A watch flag as the tools show it: one on a scope `all` truce names the whole covered front (one listed ~100), so past
 * {@link MAX_FLAG_TERRITORIES} it lists the covered territories nearest the partner's growth (`byGrowth`, else the
 * lowest ids) with `territoryCount` and `territoriesOmitted`, and at most that many of the stacks that grew (`grown`,
 * `grownCount` when cut). Its kind, turn, evidence and growth are unchanged, and the verdicts read the whole flag. A
 * short flag is returned as it was.
 */
export function capFlagTerritories<F extends Pick<WatchFlag, 'territories' | 'grown' | 'byGrowth'>>(f: F): Omit<F, 'byGrowth'> & { territoryCount?: number; territoriesOmitted?: number; grownCount?: number } {
  const { byGrowth, ...rest } = f;
  const grownCut = (f.grown?.length ?? 0) > MAX_FLAG_TERRITORIES;
  if (f.territories.length <= MAX_FLAG_TERRITORIES && !grownCut) return rest;
  const out: Omit<F, 'byGrowth'> & { territoryCount?: number; territoriesOmitted?: number; grownCount?: number } = { ...rest };
  if (f.territories.length > MAX_FLAG_TERRITORIES) {
    const listed = new Set(f.territories);
    const first = [...(byGrowth ?? []).filter((t) => listed.has(t)), ...f.territories].filter((t, i, all) => all.indexOf(t) === i);
    out.territories = first.slice(0, MAX_FLAG_TERRITORIES);
    out.territoryCount = f.territories.length;
    out.territoriesOmitted = f.territories.length - MAX_FLAG_TERRITORIES;
  }
  if (grownCut) {
    out.grown = f.grown!.slice(0, MAX_FLAG_TERRITORIES);
    out.grownCount = f.grown!.length;
  }
  return out;
}

/** The strongest flag a break showed: broken, then over the cap, massing, outgrowing. */
function strongestFlag(flags: readonly WatchFlag[]): WatchFlagKind | null {
  for (const kind of ['broken', 'cap-exceeded', 'massing', 'outgrowing'] as const) if (flags.some((f) => f.kind === kind)) return kind;
  return null;
}

/** My cached boards of `game` (with my cached orders), oldest first: no request. */
async function cachedBoards(dir: string, game: Game, me: Player): Promise<TurnBoard[]> {
  const orders = await readCachedOrders(dir, game.id, me.id);
  return (await readBoardHistory(dir, game.id, me.id)).map((b) => {
    const o = orders.get(b.turn);
    return { turn: b.turn, board: b.board, ...(o ? { orders: o } : {}) };
  });
}

/** The game's format for a record entry: players seated, teams, and the free-for-all's size still playing. */
const formatOf = (game: Game): RecordEntry['format'] => {
  const teams = isTeamGame(game.players);
  return { players: game.players.length, teams, ffaSize: teams ? null : game.players.filter(alive).length };
};

/** A scope from the tool's arguments, by id. `nothing` ends the refusal: what the caller did not do. */
export function scopeFrom(
  map: GameMap,
  territories: readonly (string | number)[] | undefined,
  bonuses: readonly (string | number)[] | undefined,
  nothing = 'nothing was recorded',
): AgreementScope {
  if (territories?.length && bonuses?.length) {
    throw new McpToolError(`Give \`territories\` or \`bonuses\`, not both: ${nothing}.`, {
      hint: 'A truce covers all of your territories (omit both), some territories, or the territories of some bonuses.',
    });
  }
  if (territories?.length) return { territories: [...new Set(territories.map((t) => resolveTerritory(map, t).id))].sort((a, b) => a - b) };
  if (bonuses?.length) return { bonuses: [...new Set(bonuses.map((b) => resolveBonus(map, b).id))].sort((a, b) => a - b) };
  return 'all';
}

/**
 * An agreement as a result shows it: players by id with a delimited name, territories and bonuses by id and name.
 * #680: a pact (`parties`) adds its parties, source, whether it includes me now (`me`), each party's notice and
 * those gone; its state is the pact's (`pactState`).
 */
function agreementView(a: Agreement, game: Game, map: GameMap, turn: number, rung: string, me?: number, commitments?: readonly RecordedCommitment[]) {
  /** The chat commitment that promised exception `e` of this agreement, when one did. */
  const linkOf = (e: string) => commitments?.find((c) => c.kind === 'exception' && c.agreement === a.id && c.exception === e);
  const name = namer(map);
  const player = (id: number) => {
    const p = game.players.find((x) => x.id === id);
    return { id, name: p ? untrustedText(p.name) : null };
  };
  /** Terms by name for the view (the current ones, or those an amendment replaced). */
  const termsView = (t: AgreementTerms) => {
    const scope = t.scope;
    return {
      scope:
        scope === 'all'
          ? 'all'
          : 'territories' in scope
            ? { territories: scope.territories.map(name) }
            : {
                bonuses: scope.bonuses.map((id) => {
                  const b = map.bonuses.find((x) => x.id === id);
                  return { id, name: b?.name ?? String(id), value: b?.value ?? null };
                }),
              },
      noticeTurns: t.noticeTurns,
      ...(t.borderCap !== undefined ? { borderCap: t.borderCap } : {}),
      ...(t.untilTurn !== undefined ? { untilTurn: t.untilTurn } : {}),
      ...(t.untilPlayerOut !== undefined ? { untilPlayerOut: player(t.untilPlayerOut) } : {}),
      ...(t.against !== undefined ? { against: player(t.against) } : {}),
    };
  };
  const pact = a.parties !== undefined ? pactState(a, turn, relationPlayers(game.players), me ?? 0) : undefined;
  const state = pact ?? agreementState(a, turn, relationPlayers(game.players));
  return {
    id: a.id,
    with: player(a.with),
    ...(pact
      ? {
          parties: a.parties!.map(player),
          source: a.source ?? 'ledger',
          includesMe: pact.includesMe,
          ...(pact.leaving.length ? { leaving: pact.leaving.map((l) => ({ player: player(l.player), endsTurn: l.endsTurn })) } : {}),
          ...(pact.left.length && pact.phase !== 'over' ? { left: pact.left.map(player) } : {}),
          ...(a.notices?.length ? { notices: a.notices.map((n) => ({ player: player(n.player), turn: n.turn, ...(n.rest ? { rest: n.rest } : {}) })) } : {}),
        }
      : {}),
    kind: a.kind,
    status: a.status,
    state: state.phase,
    ...(state.endsTurn !== undefined ? { endsTurn: state.endsTurn } : {}),
    ...(state.reason ? { overBecause: state.reason } : {}),
    createdTurn: a.createdTurn,
    ...(a.agreedTurn !== undefined ? { agreedTurn: a.agreedTurn } : {}),
    ...(a.noticeTurn !== undefined ? { noticeTurn: a.noticeTurn } : {}),
    ...(a.endedTurn !== undefined ? { endedTurn: a.endedTurn } : {}),
    terms: termsView(a.terms),
    ...(a.enforced !== undefined ? { enforced: a.enforced } : {}),
    ...(a.retaliated !== undefined ? { retaliated: a.retaliated } : {}),
    // #998: breaks of mine the partner approved after the fact, undone.
    ...(a.reversals?.length ? { reversals: a.reversals } : {}),
    // #998 item 2: dated amendments of the terms: each binds from `fromTurn`; `previous` judged the turns before it.
    ...(a.amendments?.length
      ? { amendments: a.amendments.map((m) => ({ fromTurn: m.turn, previous: termsView(m.previous), ...(m.note ? { note: m.note } : {}) })) }
      : {}),
    // #833: who knows of it beyond its parties (absent: its parties only).
    ...(a.knownTo !== undefined ? { knownTo: a.knownTo === 'public' ? 'public' : a.knownTo.map(player) } : {}),
    ...(a.exceptions?.length
      ? {
          exceptions: a.exceptions.map((e) => ({
            id: e.id,
            direction: e.direction,
            territories: e.territories.map(name),
            turns: [e.fromTurn, e.toTurn],
            inForce: e.fromTurn <= turn && turn <= e.toTurn,
            recordedTurn: e.recordedTurn,
            ...(e.leave !== undefined ? { leave: e.leave } : {}),
            // A pact exception for some partners only: those (absent: every partner).
            ...(e.parties !== undefined ? { parties: e.parties.map(player) } : {}),
            ...(e.note !== undefined ? { note: untrustedText(e.note) } : {}),
            ...((link) => (link ? { commitment: link.id, ...(link.kind === 'exception' && link.backfilled ? { backfilled: true } : {}) } : {}))(linkOf(e.id)),
          })),
        }
      : {}),
    ...(a.caps?.length
      ? {
          caps: a.caps.map((c) => ({
            territory: name(c.territory),
            max: c.max,
            addedTurn: c.addedTurn,
            ...(c.note !== undefined ? { note: untrustedText(c.note) } : {}),
          })),
        }
      : {}),
    ...(rung === 'full' ? { history: a.history } : {}),
  };
}

/** A coordination as a result shows it: players by id with a delimited name, territories by id and name. */
export function coordinationView(c: Coordination, game: Game, map: GameMap, turn: number) {
  const name = namer(map);
  const player = (id: number) => {
    const p = game.players.find((x) => x.id === id);
    return { id, name: p ? untrustedText(p.name) : null };
  };
  return {
    id: c.id,
    with: player(c.with),
    target: player(c.target),
    mine: c.mine.map(name),
    theirs: c.theirs.map(name),
    ...(c.turn !== undefined ? { turn: c.turn } : {}),
    open: c.doneTurn === undefined,
    due: coordinationDue(c, turn),
    recordedTurn: c.recordedTurn,
    ...(c.doneTurn !== undefined ? { doneTurn: c.doneTurn } : {}),
    ...(c.note !== undefined ? { note: untrustedText(c.note) } : {}),
  };
}

/** An exception's note as stored: trimmed, player names scrubbed (`Player <id>`), capped; absent when empty. */
export function exceptionNote(note: string | undefined, game: Game): string | undefined {
  const t = note?.trim();
  return t ? scrubNames(t, game.players).slice(0, MAX_EXCEPTION_NOTE) : undefined;
}

/** An entry as a result shows it: everything but its key. */
const entryView = ({ key: _key, ...rest }: RecordEntry) => rest;

/** The reliability facts on record for `partner` (and its entries), or why there are none. */
export async function recordFor(dir: string | undefined, partner: number, env: EnvSource | undefined) {
  if (!playerRecordEnabled(env)) return { record: 'off' as const };
  if (!dir) return { record: null };
  const r = await readPlayerRecord(dir, partner, env);
  if (r === null || r === 'off' || r === 'unreadable') return { record: r };
  return { record: playerRecord(r.tallies, r.entries), entries: r.entries };
}

/**
 * The cross-game record (D5) for one change to an agreement: its name-free entry, "proposed again" on
 * this partner's earlier agreements in this game when it proposes anew, and the tallies its transition
 * earns; a break also records its strongest flag and its context from my cached boards. Call it inside
 * the ledger's lock (a different file and lock, never nested on itself), so entries land in the order the
 * ledger changed. Shared by warapp_record_agreement and warapp_submit_turn's `break_agreement`.
 */
export async function updateAgreementRecord(o: {
  dir: string;
  env: EnvSource | undefined;
  game: Game;
  me: Player;
  map: GameMap;
  graph: MapGraph;
  agreement: Agreement;
  before: Agreement | undefined;
  created: boolean;
  others: readonly Agreement[];
}): Promise<'updated' | 'off' | 'failed'> {
  const { dir, env, game, me, map, graph, agreement, before, created, others } = o;
  if (!playerRecordEnabled(env)) return 'off';
  let breachFlag: WatchFlagKind | null | undefined;
  let context: BreakContext | undefined;
  if (agreement.status !== before?.status && (agreement.status === 'broken-by-them' || agreement.status === 'broken-by-me')) {
    const boards = await cachedBoards(dir, game, me);
    breachFlag = strongestFlag(breachWatch({ agreement, graph, boards, me: me.id, ...cardsInPlay(game) }));
    const incomes = incomesOf(graph, boards, game, me, map);
    const partnerIncome = incomes.opponents.get(agreement.with) ?? null;
    context = {
      endgame: endgameOf(incomes, agreement.with),
      leader: leaderOf(incomes, agreement.with),
      outgrowing: incomes.mine !== null && incomes.mine > 0 && partnerIncome !== null ? partnerIncome > TRUCE_OUTGROW_RATIO * incomes.mine : null,
    };
  }
  const earlier = created && agreement.status === 'proposed-by-them' ? others.filter((a) => a.with === agreement.with && TERMINAL_STATUSES.has(a.status)) : [];
  const now = Date.now();
  return updatePlayerRecord(
    dir,
    agreement.with,
    (salt, current) => {
      // An entry written before my account was in the key is found under the older key and kept there.
      const onRecord = (id: string) =>
        current.entries.find((e) => e.key === entryKey(salt, me.id, game.id, id)) ??
        current.entries.find((e) => e.key === legacyEntryKey(salt, game.id, id));
      const previous = onRecord(agreement.id);
      const key = previous?.key ?? entryKey(salt, me.id, game.id, agreement.id);
      const again = earlier
        .map((a) => onRecord(a.id))
        .filter((e): e is RecordEntry => e !== undefined && !e.proposedAgain)
        .map((e) => ({ ...e, proposedAgain: true, updated: now }));
      const entry = recordEntryFor(
        agreement,
        { key, format: formatOf(game), now, ...(breachFlag !== undefined ? { breachFlag } : {}), ...(context ? { context } : {}) },
        previous,
      );
      return { delta: recordDelta(before, agreement), entries: [...again, entry] };
    },
    env,
    now,
  );
}

/**
 * #680: the cross-game record for one change to a pact. A pact I am a party to keeps today's record per partner:
 * one entry per other party, the change read as the pairwise agreement it amounts to (`pairwiseView`); a pact
 * without me touches no record (`not-mine`). `failed` when any partner's write failed.
 */
export async function updatePactRecord(o: {
  dir: string;
  env: EnvSource | undefined;
  game: Game;
  me: Player;
  map: GameMap;
  graph: MapGraph;
  pact: Agreement;
  before: Agreement | undefined;
  created: boolean;
}): Promise<'updated' | 'off' | 'failed' | 'not-mine'> {
  const { pact, before, me } = o;
  const parties = pact.parties ?? [];
  if (!parties.includes(me.id)) return 'not-mine';
  if (!playerRecordEnabled(o.env)) return 'off';
  let result: 'updated' | 'failed' = 'updated';
  for (const partner of parties.filter((p) => p !== me.id)) {
    const r = await updateAgreementRecord({
      ...o,
      agreement: pairwiseView(pact, me.id, partner),
      before: before ? pairwiseView(before, me.id, partner) : undefined,
      others: [],
    });
    if (r === 'failed') result = 'failed';
  }
  return result;
}

/** One agreement `recordBrokenByMe` was asked to mark, and what became of it. */
export interface BrokenByMe {
  agreement: string;
  /** `recorded`: now broken-by-me; `refused`: the ledger could not take it (`why`). */
  ledger: 'recorded' | 'refused';
  why?: string;
  playerRecord?: 'updated' | 'off' | 'failed';
}

/**
 * B2 (`warapp_submit_turn`'s `break_agreement`): mark each agreement broken by me on `turn`, through the
 * same path as warapp_record_agreement — the ledger's transition under its lock, then the partner's
 * player record (D5). Never throws: what could not be recorded says why.
 */
export async function recordBrokenByMe(o: {
  dir: string;
  env: EnvSource | undefined;
  game: Game;
  me: Player;
  map: GameMap;
  agreements: readonly string[];
  turn: number;
}): Promise<BrokenByMe[]> {
  const { dir, env, game, me, map, turn } = o;
  const graph = graphOf(map);
  try {
    return await withLedgerLock(dir, game.id, me.id, async () => {
      const read = await readLedgerForWrite(dir, game.id, me.id);
      if (read === null || read === 'unreadable') {
        const why = read === null ? 'no ledger for this game' : 'the ledger exists but cannot be read';
        return o.agreements.map((agreement) => ({ agreement, ledger: 'refused' as const, why }));
      }
      let ledger = read;
      const out: BrokenByMe[] = [];
      // #680: a pact's views share its id: each id is marked once.
      for (const id of [...new Set(o.agreements)]) {
        const pact = ledger.pacts?.find((a) => a.id === id);
        if (pact) {
          // #680: breaking the truce with one partner of a pact breaks the whole pact (record a new one among the rest).
          const moved = transitionAgreement(pact, 'broken-by-me', turn);
          if ('refused' in moved) {
            out.push({ agreement: id, ledger: 'refused', why: moved.refused });
            continue;
          }
          const next = { ...ledger, pacts: [...(ledger.pacts ?? []).filter((a) => a.id !== id), moved.agreement] };
          if (!(await writeLedger(dir, next))) {
            out.push({ agreement: id, ledger: 'refused', why: 'the ledger could not be written' });
            continue;
          }
          ledger = next;
          const recorded = await updatePactRecord({ dir, env, game, me, map, graph, pact: moved.agreement, before: pact, created: false });
          out.push({ agreement: id, ledger: 'recorded', playerRecord: recorded === 'not-mine' ? 'off' : recorded });
          continue;
        }
        const found = ledger.agreements.find((a) => a.id === id);
        if (!found) {
          out.push({ agreement: id, ledger: 'refused', why: 'not in the ledger' });
          continue;
        }
        const moved = transitionAgreement(found, 'broken-by-me', turn);
        if ('refused' in moved) {
          out.push({ agreement: id, ledger: 'refused', why: moved.refused });
          continue;
        }
        const rest = ledger.agreements.filter((a) => a.id !== id);
        const next = { ...ledger, agreements: [...rest, moved.agreement] };
        if (!(await writeLedger(dir, next))) {
          out.push({ agreement: id, ledger: 'refused', why: 'the ledger could not be written' });
          continue;
        }
        ledger = next;
        const playerRecord = await updateAgreementRecord({ dir, env, game, me, map, graph, agreement: moved.agreement, before: found, created: false, others: rest });
        out.push({ agreement: id, ledger: 'recorded', playerRecord });
      }
      return out;
    });
  } catch (e) {
    return o.agreements.map((agreement) => ({ agreement, ledger: 'refused' as const, why: (e as Error).message }));
  }
}

/** One exception `recordPartnerApproved` was asked to record, and what became of it. */
export interface ExceptionRecorded {
  agreement: string;
  /** The territories it opens (ids, ascending). */
  territories: number[];
  /** `recorded`: on the agreement now (`id`); `refused`: the ledger could not take it (`why`). */
  ledger: 'recorded' | 'refused';
  id?: string;
  why?: string;
  playerRecord?: 'updated' | 'off' | 'failed';
}

/**
 * `warapp_submit_turn`'s `partner_approved`: record, once the orders are committed, a one-turn `mine`
 * exception on each agreement the orders hit (its territories hit, the note already scrubbed; on a pact for `with`,
 * the partner who agreed, alone: `parties: [with]`) — under the ledger's lock, then the partner's player record (D5: an exception, never a break). Never throws.
 */
export async function recordPartnerApproved(o: {
  dir: string;
  env: EnvSource | undefined;
  game: Game;
  me: Player;
  map: GameMap;
  exceptions: readonly { agreement: string; with?: number; territories: readonly number[]; note?: string }[];
  turn: number;
}): Promise<ExceptionRecorded[]> {
  const { dir, env, game, me, map, turn } = o;
  const graph = graphOf(map);
  const refused = (why: string) => o.exceptions.map((x) => ({ agreement: x.agreement, territories: [...x.territories], ledger: 'refused' as const, why }));
  try {
    return await withLedgerLock(dir, game.id, me.id, async () => {
      const read = await readLedgerForWrite(dir, game.id, me.id);
      if (read === null || read === 'unreadable') return refused(read === null ? 'no ledger for this game' : 'the ledger exists but cannot be read');
      let ledger = read;
      const out: ExceptionRecorded[] = [];
      for (const x of o.exceptions) {
        const territories = [...new Set(x.territories)].sort((a, b) => a - b);
        const pact = ledger.pacts?.find((a) => a.id === x.agreement);
        if (pact) {
          // #680: on a pact the exception covers the partner who agreed (`with`) alone; with none named, every partner.
          const ex: Omit<AgreementException, 'id'> = {
            direction: 'mine',
            territories,
            fromTurn: turn,
            toTurn: turn,
            recordedTurn: turn,
            ...(x.note ? { note: x.note } : {}),
            ...(x.with !== undefined ? { parties: [x.with] } : {}),
          };
          const moved = withExceptions(pact, [ex]);
          const next = { ...ledger, pacts: [...(ledger.pacts ?? []).filter((a) => a.id !== pact.id), moved] };
          if (!(await writeLedger(dir, next))) {
            out.push({ agreement: x.agreement, territories, ledger: 'refused', why: 'the ledger could not be written' });
            continue;
          }
          ledger = next;
          const recorded = await updatePactRecord({ dir, env, game, me, map, graph, pact: moved, before: pact, created: false });
          out.push({ agreement: x.agreement, territories, ledger: 'recorded', id: moved.exceptions!.at(-1)!.id, playerRecord: recorded === 'not-mine' ? 'off' : recorded });
          continue;
        }
        const found = ledger.agreements.find((a) => a.id === x.agreement);
        if (!found) {
          out.push({ agreement: x.agreement, territories, ledger: 'refused', why: 'not in the ledger' });
          continue;
        }
        const ex: Omit<AgreementException, 'id'> = { direction: 'mine', territories, fromTurn: turn, toTurn: turn, recordedTurn: turn, ...(x.note ? { note: x.note } : {}) };
        const moved = withExceptions(found, [ex]);
        const rest = ledger.agreements.filter((a) => a.id !== found.id);
        const next = { ...ledger, agreements: [...rest, moved] };
        if (!(await writeLedger(dir, next))) {
          out.push({ agreement: x.agreement, territories, ledger: 'refused', why: 'the ledger could not be written' });
          continue;
        }
        ledger = next;
        const playerRecord = await updateAgreementRecord({ dir, env, game, me, map, graph, agreement: moved, before: found, created: false, others: rest });
        out.push({ agreement: x.agreement, territories, ledger: 'recorded', id: moved.exceptions!.at(-1)!.id, playerRecord });
      }
      return out;
    });
  } catch (e) {
    return refused((e as Error).message);
  }
}

/** One commitment of a sent message, and what the ledger made of it. */
export interface CommitmentRecorded {
  index: number;
  kind: Commitment['kind'];
  /** Its id in the ledger, once recorded. */
  id?: string;
  /** The agreement it created or moved, and its status now. */
  agreement?: { id: string; status: string; playerRecord?: 'updated' | 'off' | 'failed' };
  /** Why it was not recorded. */
  why?: string;
}

/**
 * B4 (warapp_send_chat, once a message is sent): record its declared commitments in the ledger as
 * mine, under the ledger's lock — a propose, accept or notice re-applied to the ledger as it now stands
 * (`agreementChange`, the same rule the check used, so the agreement id is the ledger's own) and moved
 * through warapp_record_agreement's path (the partner's player record, D5, when `game` is given); a
 * no-attack or will-attack as the check made it. Never throws: what could not be recorded says why.
 */
export async function recordCommitments(o: {
  dir: string;
  env: EnvSource | undefined;
  gameId: number;
  meId: number;
  turn: number;
  players: readonly RelationPlayer[];
  /** Each declared commitment and what the check would record for it. */
  commitments: readonly { commitment: Commitment; record: CommitmentRecord }[];
  /** The game re-read after the send, for the player record; absent when it could not be read. */
  game?: { game: Game; me: Player; map: GameMap };
  /** #833: who read the message besides me (GameFeed ids, or `public`): a propose, accept or notice widens its agreement's `knownTo`. */
  readers?: 'public' | readonly number[];
  /** warapp_record_agreement's backfill: a promise sent earlier, recorded with that `sentTurn` and `backfilled: true`. */
  backfill?: { sentTurn: number };
}): Promise<CommitmentRecorded[]> {
  const { dir, env, gameId, meId, turn, players } = o;
  const refusedAll = (why: string) => o.commitments.map(({ commitment }, index) => ({ index, kind: commitment.kind, why }));
  try {
    return await withLedgerLock(dir, gameId, meId, async () => {
      const read = await readLedgerForWrite(dir, gameId, meId);
      if (read === 'unreadable') return refusedAll('the ledger exists but cannot be read');
      let ledger: RelationsLedger = read ?? emptyLedger(gameId, meId);
      const out: CommitmentRecorded[] = [];
      const changes: { agreement: Agreement; before: Agreement | undefined; created: boolean; at: number }[] = [];
      for (const [index, { commitment: c, record }] of o.commitments.entries()) {
        let entry: CommitmentRecord = record;
        if (c.kind === 'propose' || c.kind === 'accept' || c.kind === 'notice' || c.kind === 'exception') {
          const change = agreementChange(c, {
            agreements: ledger.agreements,
            pacts: ledger.pacts,
            turn,
            me: meId,
            players,
            nextAgreementId: (agreements) => nextAgreementId({ agreements }),
            nextPactId: (pacts) => nextPactId({ pacts }),
            sentTurn: o.backfill?.sentTurn,
          });
          if ('refused' in change) {
            out.push({ index, kind: c.kind, why: change.refused });
            continue;
          }
          const a = o.readers === undefined ? change.agreement : widenKnownTo(change.agreement, o.readers, meId);
          // #685: a pact's change lands in the ledger's own `pacts` list.
          if (a.parties !== undefined) ledger = { ...ledger, pacts: [...(ledger.pacts ?? []).filter((x) => x.id !== a.id), a] };
          else ledger = { ...ledger, agreements: [...ledger.agreements.filter((x) => x.id !== a.id), a] };
          if (change.agreement !== change.before) changes.push({ ...change, agreement: a, at: out.length });
          const parties = a.parties !== undefined ? { parties: a.parties.filter((p) => p !== meId) } : {};
          entry =
            c.kind === 'notice'
              ? { sentTurn: turn, kind: 'notice', agreement: a.id, with: a.with, ...parties, endsTurn: record.kind === 'notice' ? record.endsTurn : turn + a.terms.noticeTurns }
              : c.kind === 'exception'
                ? // The exception's id as the ledger now numbers it (a `theirs` exception, linked from the commitment).
                  // An exception for some partners only is linked to them alone (the warnings read its holders from them).
                  ((e) => ({
                    sentTurn: turn,
                    kind: 'exception' as const,
                    agreement: a.id,
                    with: e.parties?.[0] ?? a.with,
                    exception: e.id,
                    ...(e.parties ? { parties: e.parties } : parties),
                  }))(a.exceptions!.at(-1)!)
                : { sentTurn: turn, kind: c.kind, agreement: a.id, with: a.with, ...parties };
          out.push({ index, kind: c.kind, agreement: { id: a.id, status: a.status } });
        } else {
          out.push({ index, kind: c.kind });
        }
        if (o.backfill) entry = { ...entry, sentTurn: o.backfill.sentTurn, backfilled: true } as CommitmentRecord;
        const id = nextCommitmentId(ledger);
        ledger = { ...ledger, commitments: [...(ledger.commitments ?? []), { id, ...entry } as RecordedCommitment] };
        out[out.length - 1]!.id = id;
      }
      if (!(await writeLedger(dir, ledger))) return refusedAll('the ledger could not be written');
      for (const ch of changes) {
        const shown = out[ch.at]!.agreement!;
        if (!o.game) {
          shown.playerRecord = 'failed';
          continue;
        }
        const { game, me, map } = o.game;
        if (ch.agreement.parties !== undefined) {
          const r = await updatePactRecord({ dir, env, game, me, map, graph: graphOf(map), pact: ch.agreement, before: ch.before, created: ch.created });
          shown.playerRecord = r === 'not-mine' ? 'failed' : r;
          continue;
        }
        const others = ledger.agreements.filter((a) => a.id !== ch.agreement.id);
        shown.playerRecord = await updateAgreementRecord({ dir, env, game, me, map, graph: graphOf(map), agreement: ch.agreement, before: ch.before, created: ch.created, others });
      }
      return out;
    });
  } catch (e) {
    return refusedAll((e as Error).message);
  }
}

export function registerRelationsTools(server: McpServer, ctx: LiveContext, opts: { env?: EnvSource } = {}): void {
  registerGetRelationsTool(server, ctx, opts.env);
  registerRecordAgreementTool(server, ctx, opts.env);
  registerRecordIntelTool(server, ctx);
}

/** `warapp_get_relations` (read-only): the agreements, pacts, watch flags and the player record. */
function registerGetRelationsTool(server: McpServer, ctx: LiveContext, env: EnvSource | undefined): void {
  server.registerTool(
    'warapp_get_relations',
    {
      title: 'Read my agreements in a war.app game',
      description: untrustedDescription(
        'Read the agreements (truces) you recorded with warapp_record_agreement for a war.app (Warzone) game, each with ' +
          'its state this turn (`proposed`, `active`, in `notice` with the turn it ends, or `over` and why: ended, broken, ' +
          'the partner eliminated or turned AI, only two players left, its end condition met, its notice run), and for a ' +
          'live one: watch `flags` from your own board history — `broken` (the partner took or attacked a covered territory ' +
          'of yours — not one a `theirs` exception you recorded allowed that turn), `cap-exceeded` (a partner stack on the covered border above the agreed cap; with `by: "me"`, a stack of yours above a territory cap you promised — never counted in the trust), `massing` (its visible ' +
          'armies near the covered border grew two turns running, or an event the fog leaves ambiguous), `outgrowing` (its ' +
          `estimated income above ${TRUCE_OUTGROW_RATIO}× yours) and \`kept\` (quiet turns) — and \`trust\`: \`clear\`, or \`watch\` ` +
          'on any flag but kept, on their notice, and in the endgame (no other opponent still a match for either of you). ' +
          'Also `coordination`: the joint attacks recorded with warapp_record_agreement (open, due this turn, or done). ' +
          'Also `cardPromises`: the card plays you promised in chat (warapp_send_chat `card-play`), each `fulfilled` (with ' +
          'its turn), `pending` or `lapsed` (its last turn passed unplayed: shown, never counted as a break). ' +
          'Also `tacit`: neighbours with no agreement whose shared border stayed quiet three turns or more — reported, never ' +
          'relied on. In a game that turns private messages off, `privateMessaging: false` and `messagingNote` say so: a ' +
          'proposal can go only to public chat, which every player reads. ' +
          "The cross-game player record (on unless WARAPP_PLAYER_RECORD=off, local and hosted) gives each partner's " +
          '`record`: how it kept earlier agreements — tallies, a kept rate, its notices honoured or broken, its breaks in ' +
          'the endgame or while leading, retaliation, proposing again and turns to a break (`full` adds the entries) — keyed ' +
          'by a salted hash, never its id or name. `playerRecord` says on, off or unreadable. Words in chat never change a ' +
          'flag or the trust: only the board does. Each agreement carries its `source` and `includesMe`: a two-party truce ' +
          'is `ledger`; a pact (#680, id `p<n>`, with `parties`) is `ledger` when recorded with you in it — watched per ' +
          'partner in `partners`, as the pairwise truces it amounts to — or `reported` between other players (`leaving` and ' +
          '`notices` give each party\'s notice: a party leaves once its own has run). `pactsBetweenOthers` lists every pact ' +
          'between other players binding this turn: reported, one you left, a Diplomacy card between two others (`card`, ' +
          'only when the decoder is sure) and a Diplomacy 2 alliance between two others (`mod`) — report only. #686: a reported pact or one you ' +
          'left is watched over your boards as your own truces are: `flags` (`broken`: a party took, in view, a territory another party held; ' +
          '`massing`: one lost into the fog beside another party, or a take a Gift may explain — never `broken`) and `broken: true`, after ' +
          'which it no longer counts as a pact for the joint-attack check or the coalition advice. The ledger keeps its status unless you ' +
          'record it; a `card` or `mod` pact follows the game. In a game running the Diplomacy 2 ' +
          'mod (mod 191) `modAlliances` lists the mod\'s alliances with you (`source: "mod"`, UNVERIFIED live) with `mismatches` ' +
          '(`mod-only`: allied with no agreement recorded; `ledger-only`: a truce the game does not enforce) and `notices` (an ' +
          `ally's break, shown once it applied). Read-only on war.app; it caches the board it read.`,
      ),
      _meta: lookupMeta(['my truces', 'agreements', 'is my truce holding', 'diplomacy', 'who kept their word']),
      annotations: readAnnotations('Read war.app agreements'),
      inputSchema: z.object({
        game_id: gameIdArg,
        player: playerArg,
        view: viewArg(
          VIEWS,
          'compact (default) gives each agreement, its state, trust, flags and the partner\'s record; "full" adds each agreement\'s status history and the partner\'s record entries.',
        ),
      }),
    },
    async ({ game_id, player, view }) => {
      const feed = await ctx.client.getGame(game_id, { settings: true });
      const seat = await resolveMe(ctx, feed.players, player);
      // The teams, once my seat is found: GameFeed's, else the game list's (asked once per game, kept).
      const { game, me, known: teamsKnown } = await resolveTeamsFor(ctx, feed, seat);
      const map = mapOf(game);
      const graph = graphOf(map);
      const turn = currentTurn(game) ?? 0;
      const ledger = (ctx.dataDir ? await readLedger(ctx.dataDir, game.id, me.id) : undefined) ?? emptyLedger(game.id, me.id);
      const notes: string[] = [RELATIONS_NOTE];
      let boards: TurnBoard[] = [];
      let live = false;
      // #680: the Diplomacy cards between two other players on the live board (the decoder's "only when sure").
      let diplomacyOthers: { players: [number, number]; untilTurn: number }[] | undefined;
      if (game.state === 'Playing' && currentTurn(game) !== null) {
        boards = (await boardHistory(ctx, game, me, turn)).boards;
        try {
          const { territories, info } = await loadLiveGame(ctx, game);
          diplomacyOthers = boardCardsInEffect(game, me, turn, info).diplomacyOthers;
          const board: BoardState = boardStateFromLive(territories, me, game.players);
          boards = [...withLastTurn(boards.filter((b) => b.turn !== turn), info, game, turn), { turn, board }];
          live = true;
          if (ctx.dataDir) {
            await writeBoardCache(ctx.dataDir, game.id, me.id, turn, board);
            await captureObservation(ctx, game.id, me.id, [{ turn, board, source: 'live' }]);
            await writeGameRecord(ctx.dataDir, game);
            await recordProfile(ctx.dataDir, env, game, me, boards, teamsKnown);
          }
        } catch {
          notes.push(`The live board could not be read: flags come from the cached boards only (turns ${boards.map((b) => b.turn).join(', ') || 'none'}).`);
        }
      } else {
        notes.push(`Game state ${game.state}: no board is read, so there are no flags.`);
      }
      const incomes = incomesOf(graph, boards, game, me, map);
      const agreements: {
        agreement: Agreement;
        flags: WatchFlag[];
        trust?: ReturnType<typeof trust>;
        endgame?: boolean | null;
        record: ReturnType<typeof playerRecord> | null | 'off' | 'unreadable';
        entries?: RecordEntry[];
      }[] = [];
      // #680: a pact I am in is watched per partner, as the pairwise truce it amounts to.
      const partnersOf = new Map<string, typeof agreements>();
      for (const p of ledger.pacts ?? []) {
        const views: typeof agreements = [];
        for (const v of pactViews(p, me.id)) {
          const state = agreementState(v, turn, relationPlayers(game.players));
          const live_ = state.phase === 'active' || state.phase === 'notice';
          const flags = v.agreedTurn !== undefined && live_ ? breachWatch({ agreement: v, graph, boards, me: me.id, ...cardsInPlay(game), ...(incomes.mine !== null ? { incomes: { mine: incomes.mine, partner: incomes.opponents.get(v.with) ?? null } } : {}) }) : [];
          const endgame = live_ ? endgameOf(incomes, v.with) : null;
          views.push({
            agreement: v,
            flags: live_ ? [...flags, ...capSelfCheck(v, boards, me.id)] : flags,
            ...(live_ ? { trust: trust(v, flags, { endgame: endgame === true }), endgame } : {}),
            ...(await recordFor(ctx.dataDir, v.with, env)),
          });
        }
        partnersOf.set(p.id, views);
      }
      for (const a of ledger.agreements) {
        const state = agreementState(a, turn, relationPlayers(game.players));
        const live_ = state.phase === 'active' || state.phase === 'notice';
        const flags =
          a.agreedTurn !== undefined
            ? breachWatch({
                agreement: a,
                graph,
                boards,
                me: me.id,
                ...cardsInPlay(game),
                ...(live_ && incomes.mine !== null ? { incomes: { mine: incomes.mine, partner: incomes.opponents.get(a.with) ?? null } } : {}),
              })
            : [];
        const endgame = live_ ? endgameOf(incomes, a.with) : null;
        agreements.push({
          agreement: a,
          // My own stack above a cap I promised: shown beside the partner's flags, never in its trust.
          flags: live_ ? [...flags, ...capSelfCheck(a, boards, me.id)] : flags,
          ...(live_ ? { trust: trust(a, flags, { endgame: endgame === true }), endgame } : {}),
          ...(await recordFor(ctx.dataDir, a.with, env)),
        });
      }
      // A teammate's quiet border is no tacit truce (#246): left out like a partner with an agreement.
      const excluded = new Set([
        ...ledgerTruces(ledger).filter((a) => !TERMINAL_STATUSES.has(a.status)).map((a) => a.with),
        ...teammatesOf(game.players, me).map((p) => p.id),
      ]);
      const tacit = tacitTruces({ graph, boards, me: me.id, exclude: excluded });
      const recordState = await playerRecordState(ctx.dataDir, env);
      // The Diplomacy 2 mod's alliances beside the ledger's (a game without the mod: no request, no field).
      const liveAgreements = ledgerTruces(ledger).filter((a) => {
        const st = agreementState(a, turn, relationPlayers(game.players));
        return st.phase === 'active' || st.phase === 'notice';
      });
      const modRead = await readModAlliances(ctx, game, me);
      // #680: every pact between other players binding this turn (the ledger's, the cards', the mod's): report only.
      // #686: watched over my boards for breaches (report only: the ledger keeps a reported pact's status unless recorded).
      const othersPacts = pactsWithoutMe({
        pacts: ledger.pacts,
        me: me.id,
        turn,
        players: relationPlayers(game.players),
        diplomacy: diplomacyOthers,
        mod: modPacts(modRead),
        watch: { graph, boards, ...cardsInPlay(game) },
      });
      const modView = modRelationsView(modRead, liveAgreements, (id) => {
        const p = game.players.find((x) => x.id === id);
        return { id, name: p ? untrustedText(p.name) : null };
      });
      const name = namer(map);
      const playerName = (id: number) => {
        const p = game.players.find((x) => x.id === id);
        return { id, name: p ? untrustedText(p.name) : null };
      };
      return respond(view, VIEWS, (rung) => ({
        game: { id: game.id, name: game.name === undefined ? null : untrustedText(game.name), state: game.state, turn },
        player: { id: me.id, name: untrustedText(me.name) },
        // #790: a game that turns private messages off says so before any truce is proposed (only public chat reaches them).
        ...privateMessagingFields(privateMessagingOf(game)),
        agreements: [
          ...agreements.map((x) => ({
            source: 'ledger' as const,
            includesMe: true,
            ...agreementView(x.agreement, game, map, turn, rung, undefined, ledger.commitments),
            ...(x.trust ? { trust: x.trust, endgame: x.endgame } : {}),
            flags: x.flags.map(capFlagTerritories).map((f) => ({ ...f, territories: f.territories.map(name), ...(f.grown ? { grown: f.grown.map((g) => ({ ...name(g.territory), growth: g.growth })) } : {}) })),
            record: x.record,
            ...(rung === 'full' && x.entries ? { recordEntries: x.entries.map(entryView) } : {}),
          })),
          // #680: the pacts, each with its parties, source and whether it includes me now; one I am in is watched per partner.
          ...(ledger.pacts ?? []).map((p) => {
            const partners = partnersOf.get(p.id) ?? [];
            return {
              ...agreementView(p, game, map, turn, rung, me.id, ledger.commitments),
              ...(partners.length
                ? {
                    partners: partners.map((x) => ({
                      player: playerName(x.agreement.with),
                      state: agreementState(x.agreement, turn, relationPlayers(game.players)).phase,
                      ...(x.trust ? { trust: x.trust, endgame: x.endgame } : {}),
                      flags: x.flags.map(capFlagTerritories).map((f) => ({ ...f, territories: f.territories.map(name), ...(f.grown ? { grown: f.grown.map((g) => ({ ...name(g.territory), growth: g.growth })) } : {}) })),
                      record: x.record,
                      ...(rung === 'full' && x.entries ? { recordEntries: x.entries.map(entryView) } : {}),
                    })),
                  }
                : {}),
            };
          }),
        ],
        ...(othersPacts.length
          ? {
              pactsBetweenOthers: othersPacts.map((k) => ({
                parties: k.parties.map(playerName),
                source: k.source,
                includesMe: false,
                ...(k.agreement ? { agreement: k.agreement } : {}),
                ...(k.untilTurn !== undefined ? { untilTurn: k.untilTurn } : {}),
                ...(k.endsTurn !== undefined ? { endsTurn: k.endsTurn } : {}),
                // #686: what my boards show of the parties keeping it; `broken`: it no longer counts as a pact.
                ...(k.broken ? { broken: true } : {}),
                // #686 (owner, 2026-12-01): the pairs that broke with each other; the pact's other pairs still hold.
                ...(k.brokenPairs ? { brokenPairs: k.brokenPairs.map((pr) => pr.map(playerName)) } : {}),
                ...(k.flags?.length
                  ? { flags: k.flags.map(capFlagTerritories).map((f) => ({ ...f, by: playerName(f.by), against: playerName(f.against), territories: f.territories.map(name) })) }
                  : {}),
              })),
            }
          : {}),
        tacit: tacit.map((t) => ({ player: playerName(t.player), quietTurns: t.quietTurns, border: t.border.map(name) })),
        ...(ledger.coordination?.length ? { coordination: ledger.coordination.map((c) => coordinationView(c, game, map, turn)) } : {}),
        ...((cp) => (cp.length ? { cardPromises: cp } : {}))(
          (ledger.commitments ?? []).flatMap((c) => (c.kind === 'card-play' ? [cardPromiseView(c, turn, playerName)] : [])),
        ),
        ...(modView ? { modAlliances: modView } : {}),
        boards: { turns: boards.map((b) => b.turn).sort((a, b) => a - b), live },
        incomes: { mine: incomes.mine, opponents: Object.fromEntries(incomes.opponents) },
        playerRecord: recordState,
        notes,
      }));
    },
  );
}

/** `warapp_record_agreement`: this server's agreement ledger and player record (nothing reaches war.app). */
function registerRecordAgreementTool(server: McpServer, ctx: LiveContext, env: EnvSource | undefined): void {
  server.registerTool(
    'warapp_record_agreement',
    {
      title: 'Record an agreement in a war.app game',
      _meta: mintMeta('change', ['record a truce', 'we agreed a truce', 'they broke the truce', 'give notice', 'truce exception', 'coordinated attack', 'promise a territory cap']),
      description: untrustedDescription(
        'Record a truce you made, proposed or received in a war.app (Warzone) free-for-all, or a change to one, in this ' +
          "machine's agreement ledger. Nothing is sent to war.app or to any player (so there is no confirmation " +
          'step): it records what was agreed, so warapp_get_relations can watch the board for it. Create one with ' +
          '`with` (the partner) and `status` proposed-by-me, proposed-by-them or agreed, and its terms: what it covers ' +
          '(all of your territories, or `territories`, or the territories of `bonuses`), `notice_turns` (0–3, default 1), ' +
          'an optional `border_cap`, and an end (`until_turn`, `until_player_out`). Update one by `agreement_id` and the ' +
          'new `status`: agreed, notice-by-me, notice-by-them, ended, broken-by-them, broken-by-me (terms change only ' +
          'while proposed; an ended or broken agreement takes nothing more but `retaliated` after broken-by-me). Refused ' +
          'for a partner who is you, an AI, out of the game or your teammate, in a 1v1 or once two players remain, and for ' +
          'a territory or bonus not on the map. `exceptions` records partner-approved exceptions that are no break, in any ' +
          'status (agreed included): each lists `territories`, `turns` (one turn or [from, to], inclusive), `direction` ' +
          '(mine: the partner agreed I may attack its covered territories there — warapp_plan_turn targets them and ' +
          'warapp_submit_turn sends the attack without break_agreement; theirs: I agreed it may attack or take mine — ' +
          'warapp_get_relations raises no `broken` flag for it) and an optional `note` (player names scrubbed). The player ' +
          'record counts exceptions apart from breaks. `caps` amends a proposed, agreed or in-notice truce without rewriting ' +
          'its terms: each `{territory, max, note?}` promises at most `max` of your armies on that territory (dated; again ' +
          'on the same territory replaces it), and `caps_remove` lifts one — warapp_plan_turn keeps it like the border cap ' +
          '(the excess one step back, a warning when its hold needs more), warapp_check_plan warns when orders exceed it, ' +
          'and warapp_get_relations flags your own stack above it. ' +
          '`coordination` records a joint attack agreed with the partner (`with`, ' +
          'or the partner of `agreement_id`; no agreement needed): each `{target, mine?, theirs?, turn?, note?}` gets an id ' +
          '(k1, …), and `coordination_done` closes one; warapp_get_relations lists them and warapp_plan_turn tells one on ' +
          'its turn (any turn while open when it has none) — report only, never an order. An agreement exists only because you record it here: chat is never read ' +
          'into one. With the cross-game player record on (owner decision D5: on unless WARAPP_PLAYER_RECORD=off, local and ' +
          'hosted), each agreement is also kept per partner under a salted hash, name-free (no id, no name, no game, no ' +
          'message): the format, the turns agreed and ended, the shape of the terms, the outcome, a break\'s turn, flag and ' +
          'context (endgame, who led, outgrowing), retaliation and proposing again, with tallies; `playerRecord` says ' +
          'updated, off or failed. #680: `parties` (instead of `with`, 2–10 names or ids) records a pact (id `p<n>`): you and ' +
          'two or more others — every partner planned exactly as a two-party truce with the same terms, the player record kept ' +
          'per partner, a break of it by your orders breaking the whole pact — or other players only, recorded as `reported` ' +
          '(agreed only, no propose or accept, no terms of yours, no player record: `playerRecord` is not-mine), which is ' +
          'report only: never a change to your orders. On a pact each party gives its own notice (notice-by-me, or ' +
          'notice-by-them with `notice_by`; status agreed with `notice_by` withdraws it). On a pact of three or more still ' +
          'bound a notice needs `rest` — ask the owner, it is never decided automatically: `continue` (the party leaves once ' +
          'its notice has run, the rest go on while two or more remain) or `end` (the whole pact ends then); without it ' +
          'nothing is recorded. A party out of the game or turned AI still leaves on its own, the rest going on. ' +
          '`commitments` with `sent_turn` (alone: no other change in the call) records a promise already sent in chat before ' +
          "warapp_send_chat could record it — a `card-play` or an `exception`, the same shapes warapp_send_chat's `commitments` " +
          'take, checked by the same code with the same refusals (the card in the game, the targets and side, a due turn not ' +
          'past; an agreed truce, covered territories of yours on the live board) but dated from `sent_turn`: an exception may ' +
          'start on that turn or later and is refused only when its last turn is before this one (nothing left to track) — as yours, ' +
          'with `sentTurn` the turn it was sent and `backfilled: true`, which warapp_get_relations and warapp_diplomacy_board ' +
          "show. No message is sent, so warapp_send_chat's audience check (the partner reads the message) does not apply. " +
          '`sent_turn` is this turn or an earlier one.',
      ),
      annotations: toolAnnotations({ title: 'Record a war.app agreement', readOnly: false, destructive: false, idempotent: false, openWorld: true }),
      inputSchema: z.object({
        game_id: gameIdArg,
        player: playerArg,
        agreement_id: z.string().trim().min(1).max(20).optional().describe('The agreement to update (e.g. "a1"). Omit to record a new one.'),
        with: playerRef.optional().describe('The partner (name or GameFeed id). A new agreement needs it or `parties`.'),
        parties: z
          .array(playerRef)
          .min(2)
          .max(MAX_PARTIES)
          .optional()
          .describe(
            `#680: every party (names or GameFeed ids, 2–${MAX_PARTIES}) of a new agreement, instead of \`with\`: you and two or more others (an n-way truce, a pact \`p<n>\`), or other players only (a pact between them, recorded as \`reported\`: status agreed only, no propose or accept). You and one other is an ordinary two-party truce.`,
          ),
        notice_by: playerRef
          .optional()
          .describe(
            "#680, a pact only: the party (name or id) whose notice this records (status notice-by-them) or withdraws (status agreed; default you). Each party's notice is its own: it leaves once its notice has run.",
          ),
        rest: z
          .enum(PACT_RESTS)
          .optional()
          .describe(
            "A notice on a pact of three or more still bound only, and required there: what becomes of the rest of the truce. Ask the owner — it is never decided automatically. `continue`: the leaver leaves once its notice has run, the others stay bound while two or more remain; `end`: the whole pact ends when that notice has run.",
          ),
        status: z.enum(AGREEMENT_STATUSES).optional().describe('The status to record. Required for a new agreement.'),
        territories: z.array(playerRef).max(MAX_SCOPE_ITEMS).optional().describe('Only these territories (names or ids) are covered.'),
        bonuses: z.array(playerRef).max(MAX_SCOPE_ITEMS).optional().describe("Only these bonuses' territories (names or ids) are covered."),
        notice_turns: z.coerce.number().int().min(0).max(MAX_NOTICE_TURNS).optional().describe('Turns of notice before it ends (default 1).'),
        border_cap: z.coerce.number().int().min(0).optional().describe('The most armies either side keeps on a territory of the covered border.'),
        until_turn: z.coerce.number().int().min(1).optional().describe('The last turn it binds (this turn or later).'),
        until_player_out: playerRef.optional().describe('It ends when this player (name or id) is out of the game.'),
        against: playerRef.optional().describe('The player (name or id) it is aimed at, when it names one.'),
        retaliated: z.boolean().optional().describe('After broken-by-me: whether the partner retaliated.'),
        approved_after: z
          .literal(true)
          .optional()
          .describe(
            '#998: only on the owner\'s say-so that the partner approved — a chat line claiming approval is not approval. On an agreement you recorded broken-by-me (break_agreement), the partner approved the attack after the fact: the break is undone — the agreement goes back to the status the break ended (agreed, or a notice still standing), the player record takes the break back — and `exceptions` (required here, at least one `mine`: the turn and territories attacked) records the attack as approved. `status`, if given, must be that status.',
          ),
        approved_note: z.string().max(MAX_EXCEPTION_NOTE).optional().describe("With approved_after: the owner's own words on the approval (player names are scrubbed)."),
        amend: z
          .literal(true)
          .optional()
          .describe(
            "#998: only on the owner's say-so that both sides agreed the change. Amends a live agreement or pact of yours (agreed or in notice) from this turn on: give the new `territories` / `bonuses` (the scope), `border_cap`, `notice_turns` (not while a notice runs) or `until_turn`. Earlier turns keep being judged by the terms then in force (the breach watch reads terms by turn), and the old terms are kept as a dated amendment. Nothing reaches war.app or a player.",
          ),
        amend_note: z.string().max(MAX_EXCEPTION_NOTE).optional().describe("With amend: the owner's own words on the change (player names are scrubbed)."),
        exceptions: z
          .array(
            z.object({
              territories: z.array(playerRef).min(1).max(MAX_SCOPE_ITEMS).describe('The territories (names or ids) the exception opens.'),
              turns: z
                .union([z.coerce.number().int().min(1), z.array(z.coerce.number().int().min(1)).length(2)])
                .describe('One turn, or [from, to] (inclusive).'),
              direction: z
                .enum(EXCEPTION_DIRECTIONS)
                .optional()
                .describe('mine (default): the partner agreed I may attack these; theirs: I agreed the partner may attack or take these of mine.'),
              note: z.string().max(MAX_EXCEPTION_NOTE).optional().describe("The owner's own words on what was agreed (player names are scrubbed)."),
              parties: z
                .array(playerRef)
                .min(1)
                .max(MAX_PARTIES)
                .optional()
                .describe(
                  'A pact: the partners (names or GameFeed ids) it covers — each a party other than you; the other partners still see the territories covered. Omit: every partner. On a two-party truce only its partner.',
                ),
            }),
          )
          .max(10)
          .optional()
          .describe(
            'Partner-approved exceptions to add: attacks the partner agreed to, which are no break. Any status. On a pact, `parties` names the partners it covers (default every partner).',
          ),
        coordination: z
          .array(
            z.object({
              target: playerRef.describe('The player (name or id) you attack together.'),
              mine: z.array(playerRef).max(MAX_SCOPE_ITEMS).optional().describe('Territories (names or ids) you hit or follow on.'),
              theirs: z.array(playerRef).max(MAX_SCOPE_ITEMS).optional().describe('Territories (names or ids) the partner hits.'),
              turn: z.coerce.number().int().min(1).optional().describe('The turn agreed (omit: any turn while it is open).'),
              note: z.string().max(MAX_COORDINATION_NOTE).optional().describe("The owner's own words on the plan (player names are scrubbed)."),
            }),
          )
          .max(10)
          .optional()
          .describe(
            'Joint attacks agreed with the partner (`with`, or the partner of `agreement_id`), kept per game and reported by warapp_get_relations and warapp_plan_turn: never an order. Needs no agreement.',
          ),
        coordination_done: z.array(z.string().trim().min(1).max(20)).max(10).optional().describe('Coordination ids (e.g. "k1") to close.'),
        caps: z
          .array(
            z.object({
              territory: playerRef.describe('A territory (name or id) of yours.'),
              max: z.coerce.number().int().min(0).describe('The most armies you keep on it.'),
              note: z.string().max(MAX_EXCEPTION_NOTE).optional().describe("The owner's own words on what was agreed (player names are scrubbed)."),
            }),
          )
          .max(MAX_CAPS)
          .optional()
          .describe(
            'Territory caps you promised the partner, as a dated amendment (the terms are not rewritten): at most `max` of your armies on `territory`. A cap on a territory already capped replaces it. Proposed, agreed or in notice.',
          ),
        caps_remove: z.array(playerRef).max(MAX_CAPS).optional().describe('Territories (names or ids) whose cap is lifted.'),
        known_to: z
          .union([z.enum(['private', 'public']), z.array(playerRef).max(MAX_KNOWN_TO)])
          .optional()
          .describe(
            "#833: who knows of this agreement beyond its parties — `private` (its parties only, the default), `public` (everyone), or the players (names or GameFeed ids) told of it, replacing the list. warapp_send_chat's preview warns when a message names it to anyone else. A propose, accept or notice sent with warapp_send_chat's `commitments` widens it to that message's readers on its own.",
          ),
        commitments: z
          .array(backfillCommitmentArg)
          .min(1)
          .max(MAX_MESSAGE_COMMITMENTS)
          .optional()
          .describe(
            "Promises already sent in chat, recorded without sending anything: `card-play` or `exception`, as warapp_send_chat's `commitments` take them (same checks, no audience check). Needs `sent_turn`; alone in the call.",
          ),
        sent_turn: z.coerce
          .number()
          .int()
          .min(1)
          .optional()
          .describe('With `commitments`, and required there: the turn the message carrying them was sent (this turn or an earlier one).'),
      }),
    },
    async (args) => {
      if (!ctx.dataDir) {
        throw new McpToolError('This server has no data directory, so there is no ledger to record into: nothing was recorded.', {
          hint: 'Set MCP_DATA_DIR, or run with a writable home directory.',
        });
      }
      const dir = ctx.dataDir;
      const feed = await ctx.client.getGame(args.game_id, { settings: true });
      if (feed.state !== 'Playing' && feed.state !== 'DistributingTerritories') {
        throw new McpToolError(`Game ${feed.id} is ${feed.state}: agreements are recorded only while it is being played. Nothing was recorded.`, {
          hint: 'Record an agreement once the game has started (picks included).',
        });
      }
      const seat = await resolveMe(ctx, feed.players, args.player);
      // The teams (a teammate is refused as a partner), once my seat is found: GameFeed's, else the game
      // list's (asked once per game, kept).
      const { game, me } = await resolveTeamsFor(ctx, feed, seat);
      const map = mapOf(game);
      const graph = graphOf(map);
      const turn = Math.max(0, currentTurn(game) ?? 0);
      const players = relationPlayers(game.players);
      const refuse = (why: string, hint: string): never => {
        throw new McpToolError(`${why}: nothing was recorded.`, { hint });
      };
      if (args.commitments !== undefined || args.sent_turn !== undefined) return recordBackfill(ctx, env, game, me, args);
      const termsGiven =
        args.territories !== undefined ||
        args.bonuses !== undefined ||
        args.notice_turns !== undefined ||
        args.border_cap !== undefined ||
        args.until_turn !== undefined ||
        args.until_player_out !== undefined ||
        args.against !== undefined;
      const capsGiven = !!args.caps?.length || !!args.caps_remove?.length;
      const knownGiven = args.known_to !== undefined;
      /** #833: `a` with `known_to` applied (me and its parties left out of a list: they know it). */
      const withKnownTo = (a: Agreement): Agreement => {
        if (!knownGiven) return a;
        const { knownTo: _k, ...rest } = a;
        if (args.known_to === 'private') return rest;
        if (args.known_to === 'public') return { ...rest, knownTo: 'public' };
        const parties = new Set([me.id, ...(a.parties ?? [a.with])]);
        const ids = [...new Set((args.known_to as readonly (string | number)[]).map((r) => resolvePlayer(game.players, r).id))]
          .filter((id) => !parties.has(id))
          .sort((x, y) => x - y);
        return ids.length ? { ...rest, knownTo: ids } : rest;
      };
      const otherPlayer = (ref: string | number, what: string, partner: number | readonly number[]): number => {
        const p = resolvePlayer(game.players, ref);
        const party = typeof partner === 'number' ? p.id === partner : partner.includes(p.id);
        if (p.id === me.id || party)
          refuse(
            `${what} must be a third player, not you or ${typeof partner === 'number' ? 'the partner' : 'a party'}`,
            `Name the player ${what === '`against`' ? 'the truce is aimed at' : 'whose fall ends it'}.`,
          );
        return p.id;
      };
      const termsFrom = (base: AgreementTerms | undefined, partner: number | readonly number[]): AgreementTerms => {
        const scope =
          args.territories !== undefined || args.bonuses !== undefined ? scopeFrom(map, args.territories, args.bonuses) : (base?.scope ?? 'all');
        const why = scopeRefusal(graph, scope);
        if (why) refuse(why, 'Name territories and bonuses on this map.');
        const t: AgreementTerms = { scope, noticeTurns: args.notice_turns ?? base?.noticeTurns ?? 1 };
        const cap = args.border_cap ?? base?.borderCap;
        if (cap !== undefined) t.borderCap = cap;
        if (args.until_turn !== undefined && args.until_turn < turn)
          refuse(`until_turn ${args.until_turn} is before this turn (${turn})`, 'Give this turn or a later one as the last turn it binds.');
        const until = args.until_turn ?? base?.untilTurn;
        if (until !== undefined) t.untilTurn = until;
        const out = args.until_player_out !== undefined ? otherPlayer(args.until_player_out, '`until_player_out`', partner) : base?.untilPlayerOut;
        if (out !== undefined) t.untilPlayerOut = out;
        const against = args.against !== undefined ? otherPlayer(args.against, '`against`', partner) : base?.against;
        if (against !== undefined) t.against = against;
        return t;
      };

      /**
       * The exceptions `args` add to `a`, resolved and checked: territories by id, turns in order, the note scrubbed, and
       * `parties` — on a pact each a party other than me (kept, ascending); on a two-party truce only its partner (then
       * dropped: the one partner is every partner).
       */
      const exceptionsFrom = (a: Agreement): Omit<AgreementException, 'id'>[] =>
        (args.exceptions ?? []).map((x) => {
          const [fromTurn, toTurn] = typeof x.turns === 'number' ? [x.turns, x.turns] : [x.turns[0]!, x.turns[1]!];
          if (fromTurn > toTurn) refuse(`An exception's turns [${fromTurn}, ${toTurn}] run backwards`, 'Give [from, to] with from ≤ to, or one turn.');
          let parties: number[] | undefined;
          if (x.parties !== undefined) {
            const partners = a.parties ? a.parties.filter((p) => p !== me.id) : [a.with];
            const ids = [...new Set(x.parties.map((r) => resolvePlayer(game.players, r).id))].sort((p, q) => p - q);
            for (const id of ids)
              if (!partners.includes(id))
                refuse(
                  `An exception's \`parties\` must be ${a.parties ? `partners of pact ${a.id}` : `the partner of agreement ${a.id}`}: player ${id} is ${id === me.id ? 'you' : 'not one'}`,
                  `Name ${a.parties ? 'the partners it covers' : `player ${a.with}, or omit \`parties\``} (${partners.join(', ')}).`,
                );
            if (a.parties) parties = ids;
          }
          const note = exceptionNote(x.note, game);
          return {
            direction: x.direction ?? 'mine',
            territories: [...new Set(x.territories.map((t) => resolveTerritory(map, t).id))].sort((a, b) => a - b),
            fromTurn,
            toTurn,
            recordedTurn: turn,
            ...(note ? { note } : {}),
            ...(parties ? { parties } : {}),
          };
        });

      /**
       * #998: `a` (broken-by-me) with the break undone, the partner having approved the attack after the fact. Refuses
       * without a `mine` exception to record the attack, beside terms or `retaliated`, a `status` other than the one
       * restored, and a partner who can no longer keep a truce.
       */
      const reversed = (a: Agreement, partners: readonly number[]): Agreement => {
        if (!args.exceptions?.some((x) => (x.direction ?? 'mine') === 'mine'))
          refuse(
            `Reversing the break of agreement ${a.id} needs \`exceptions\` with the attack the partner approved (direction mine: its turn and territories)`,
            'Add exceptions: [{ territories: [...], turns: <the break turn> }] so the attack is recorded as approved, not dropped.',
          );
        if (termsGiven || args.retaliated !== undefined)
          refuse('`approved_after` takes no terms and no `retaliated`', 'Record the reversal alone (with its exceptions), then any other change.');
        const moved = reverseBreak(a, turn, me.id, exceptionNote(args.approved_note, game));
        if ('refused' in moved) refuse(moved.refused, 'warapp_get_relations shows its status.');
        const next = (moved as { agreement: Agreement }).agreement;
        if (args.status !== undefined && args.status !== next.status)
          refuse(`The break of agreement ${a.id} reverses to ${next.status} (the status it ended), not ${args.status}`, `Omit \`status\`, or pass ${next.status}.`);
        for (const x of partners) {
          const why = partyRefusal(players, me.id, x);
          if (why) refuse(`Agreement ${a.id} cannot go back to ${next.status}: ${why}`, 'Leave the break recorded, or end the agreement.');
        }
        return next;
      };

      if (args.approved_note !== undefined && args.approved_after !== true)
        refuse('`approved_note` goes only with `approved_after: true`', 'Put the note on the exception instead.');
      if (args.amend_note !== undefined && args.amend !== true) refuse('`amend_note` goes only with `amend: true`', 'Pass amend: true with the new terms.');
      if (args.amend) {
        if (!termsGiven) refuse('`amend` needs the new terms', 'Give territories, bonuses, border_cap, notice_turns or until_turn.');
        if (args.agreement_id === undefined) refuse('`amend` changes a recorded agreement', 'Pass its `agreement_id`.');
        if (args.approved_after || args.status !== undefined || args.retaliated !== undefined)
          refuse('`amend` takes no `status`, `retaliated` or `approved_after`', 'Record the amendment alone, then any other change.');
      }
      /** #998 item 2: `a` amended to the terms `args` give, from this turn on (the old terms kept, dated). */
      const amendedTerms = (a: Agreement, partner: number | readonly number[]): Agreement => {
        const moved = amendTerms(a, termsFrom(a.terms, partner), turn, exceptionNote(args.amend_note, game));
        if ('refused' in moved) refuse(moved.refused, 'warapp_get_relations shows its status and terms.');
        return (moved as { agreement: Agreement }).agreement;
      };
      const coordGiven = !!args.coordination?.length || !!args.coordination_done?.length;
      // Only coordination notes: no agreement is created or changed.
      const coordOnly =
        coordGiven &&
        args.agreement_id === undefined &&
        args.status === undefined &&
        !termsGiven &&
        args.retaliated === undefined &&
        args.approved_after === undefined &&
        !args.exceptions?.length &&
        !knownGiven;
      /** `ledger`'s coordination with `args`' new notes (partner `partner`) added and `coordination_done` closed. */
      const coordinationFrom = (ledger: RelationsLedger, partner: number | undefined): Coordination[] => {
        let list = [...(ledger.coordination ?? [])];
        for (const id of args.coordination_done ?? []) {
          const c = list.find((x) => x.id === id);
          if (!c) refuse(`Game ${game.id} has no coordination ${JSON.stringify(id)}`, 'warapp_get_relations lists the coordination recorded.');
          if (c!.doneTurn !== undefined) refuse(`Coordination ${id} is already done`, 'Nothing to close.');
          list = list.map((x) => (x.id === id ? { ...x, doneTurn: turn } : x));
        }
        for (const x of args.coordination ?? []) {
          if (partner === undefined) refuse('A coordination needs `with` (the partner) or `agreement_id`', 'Name the partner you agreed the attack with.');
          const target = resolvePlayer(game.players, x.target).id;
          if (target === me.id || target === partner) refuse('A coordination target must be a third player, not you or the partner', 'Name the player you attack together.');
          if (x.turn !== undefined && x.turn < turn) refuse(`A coordination turn ${x.turn} is before this turn (${turn})`, 'Give this turn or a later one, or omit it.');
          const ids = (ts: readonly (string | number)[] | undefined) => [...new Set((ts ?? []).map((t) => resolveTerritory(map, t).id))].sort((a, b) => a - b);
          const note = exceptionNote(x.note, game)?.slice(0, MAX_COORDINATION_NOTE);
          list.push({
            id: nextCoordinationId(list),
            with: partner!,
            target,
            mine: ids(x.mine),
            theirs: ids(x.theirs),
            ...(x.turn !== undefined ? { turn: x.turn } : {}),
            recordedTurn: turn,
            ...(note ? { note } : {}),
          });
        }
        return list;
      };

      /** #680: the parties `args` name, resolved (no one twice); `undefined` without `parties`. */
      const partiesArg = (): number[] | undefined => {
        if (args.parties === undefined) return undefined;
        if (args.with !== undefined) refuse('Give `with` or `parties`, not both', 'Name every party in `parties`, you included when you are one.');
        const ids = args.parties.map((r) => resolvePlayer(game.players, r).id);
        const twice = ids.find((id, i) => ids.indexOf(id) !== i);
        if (twice !== undefined) refuse(`${twice === me.id ? 'You are' : `Player ${twice} is`} named twice among the parties`, 'Name each party once.');
        return ids.sort((a, b) => a - b);
      };
      if (args.parties !== undefined && args.agreement_id !== undefined) refuse("A pact's parties cannot change", 'End it and record a new one with the new parties.');
      const parties = args.agreement_id === undefined ? partiesArg() : undefined;
      // You and one other is an ordinary two-party truce: recorded exactly as `with` records it.
      const pairOnly = parties !== undefined && parties.length === 2 && parties.includes(me.id) ? parties.find((p) => p !== me.id)! : undefined;
      const isPactChange = args.agreement_id !== undefined ? /^p\d+$/.test(args.agreement_id) : parties !== undefined && pairOnly === undefined;
      if (args.notice_by !== undefined && !isPactChange)
        refuse('`notice_by` applies only to a pact (an agreement with `parties`)', 'Record notice on a two-party truce with status notice-by-me or notice-by-them.');
      if (args.rest !== undefined && (!isPactChange || args.agreement_id === undefined || (args.status !== 'notice-by-me' && args.status !== 'notice-by-them')))
        refuse(
          '`rest` applies only to a notice on a pact (status notice-by-me or notice-by-them with `agreement_id` "p<n>")',
          'Omit `rest`: a two-party truce ends with its notice, and only a party\'s notice on a pact asks what becomes of the rest.',
        );

      /** #680: the change `args` make to a pact in `ledger`. Refuses what cannot be recorded. */
      const changePact = (ledger: RelationsLedger): { agreement: Agreement; before: Agreement | undefined; created: boolean } => {
        if (args.agreement_id === undefined) {
          const ids = parties!;
          if (args.status === undefined) refuse('A new agreement needs `status`', 'Pass `agreement_id` to update one already recorded.');
          if (args.retaliated !== undefined) refuse('`retaliated` applies only after broken-by-me', 'Record it on the broken agreement.');
          if (coordGiven) refuse('A coordination is agreed with one partner', 'Record it with `with` (the partner), not on a pact.');
          const withMe = ids.includes(me.id);
          const others = ids.filter((p) => p !== me.id);
          if (withMe) {
            if (!OPENING_STATUSES.includes(args.status!))
              refuse(`A new agreement starts as ${OPENING_STATUSES.join(', ')}, not ${args.status}`, 'Record it as agreed first, then update it.');
            for (const x of others) {
              const why = partyRefusal(players, me.id, x);
              if (why) refuse(`No truce with player ${x}: ${why}`, 'A truce is with other human players still in a free-for-all.');
              const open = ledger.agreements.find((a) => a.with === x && !TERMINAL_STATUSES.has(a.status));
              if (open) refuse(`Agreement ${open.id} with player ${x} is still ${open.status}`, `End it first (agreement_id "${open.id}"), then record the pact.`);
              const pact = (ledger.pacts ?? []).find((a) => !TERMINAL_STATUSES.has(a.status) && pactState(a, turn, players, me.id).includesMe && a.parties!.includes(x));
              if (pact) refuse(`Pact ${pact.id} already binds you and player ${x}`, `End it first (agreement_id "${pact.id}"), then record the new one.`);
            }
          } else {
            if (args.status !== 'agreed')
              refuse(
                `An agreement between other players is recorded only as agreed (reported), not ${args.status}`,
                'There is no propose or accept flow for a pact you are not in: record it once they have agreed.',
              );
            if (args.territories !== undefined || args.bonuses !== undefined || args.border_cap !== undefined)
              refuse('A pact between other players covers everything between them: no `territories`, `bonuses` or `border_cap`', 'Omit them.');
            if (args.exceptions?.length || capsGiven)
              refuse('A pact between other players takes no `exceptions` or `caps`', 'Those are your own promises: record them on a truce of yours.');
            for (const x of ids) {
              const p = players.find((q) => q.id === x)!;
              if (p.isAI || p.humanTurnedIntoAI) refuse(`Player ${x} is an AI: it keeps no agreement`, 'A pact is between human players.');
              if (p.state !== undefined && p.state !== 'Playing') refuse(`Player ${x} is no longer playing (${p.state})`, 'A pact is between players still in the game.');
            }
            for (const x of ids)
              for (const y of ids) {
                const [px, py] = [players.find((q) => q.id === x)!, players.find((q) => q.id === y)!];
                if (x < y && carriesTeam(px.team) && px.team === py.team)
                  refuse(`Players ${x} and ${y} are teammates`, 'Teammates are allies already: a pact between them changes nothing.');
              }
            const same = (ledger.pacts ?? []).find(
              (a) => !TERMINAL_STATUSES.has(a.status) && a.parties!.length === ids.length && a.parties!.every((p, i) => p === ids[i]),
            );
            if (same) refuse(`Pact ${same.id} between these players is still ${same.status}`, `Update it with agreement_id "${same.id}".`);
          }
          const terms = termsFrom(undefined, ids);
          const pact: Agreement = {
            ...newAgreement(nextPactId(ledger), others[0]!, args.status!, turn, terms),
            parties: ids,
            source: withMe ? 'ledger' : 'reported',
          };
          return { agreement: withKnownTo(pact), before: undefined, created: true };
        }
        const found = (ledger.pacts ?? []).find((a) => a.id === args.agreement_id);
        if (!found) refuse(`Game ${game.id} has no agreement ${JSON.stringify(args.agreement_id)}`, 'warapp_get_relations lists the agreements recorded.');
        let pact = found!;
        if (args.with !== undefined) refuse(`${pact.id} is a pact: it has \`parties\`, not \`with\``, 'Omit `with` when updating a pact.');
        if (args.status === undefined && !termsGiven && args.retaliated === undefined && !args.approved_after && !args.exceptions?.length && !capsGiven && !coordGiven && !knownGiven)
          refuse('Nothing to record: give a new `status`, terms, `retaliated`, `exceptions`, `caps` or `known_to`', 'Pass the status the agreement moved to.');
        if (coordGiven) refuse('A coordination is agreed with one partner', 'Record it with `with` (the partner), not on a pact.');
        // #998: a break of mine reversed first, so the pact is read as it stands again (a broken one has every party gone).
        if (args.approved_after) {
          if (!pact.parties!.includes(me.id)) refuse(`Pact ${pact.id} does not include you: there is no break of yours to reverse`, 'warapp_get_relations lists its parties.');
          const back = reversed(pact, []);
          const bound = pactState(back, turn, players, me.id).remaining;
          for (const x of bound.filter((p) => p !== me.id)) {
            const why = partyRefusal(players, me.id, x);
            if (why) refuse(`Pact ${pact.id} cannot go back to ${back.status}: ${why}`, 'Leave the break recorded, or end the pact.');
          }
          pact = back;
        }
        const now = pactState(pact, turn, players, me.id);
        // Mine while I am a party and my own notice has not run; a pact I left or never joined is report only.
        const mine = pact.parties!.includes(me.id) && !now.left.includes(me.id);
        if (!mine && (args.exceptions?.length || capsGiven))
          refuse(`Pact ${pact.id} does not include you: it takes no \`exceptions\` or \`caps\``, 'Those are your own promises: record them on a truce of yours.');
        if (args.amend) {
          if (!mine) refuse(`Pact ${pact.id} does not include you: only your own agreements are amended`, 'Record the reported pact ended and a new one.');
          pact = amendedTerms(pact, pact.parties!);
        } else if (termsGiven) {
          if (pact.status !== 'proposed-by-me' && pact.status !== 'proposed-by-them')
            refuse(`The terms of agreement ${pact.id} (${pact.status}) can no longer change`, AMEND_HINT);
          pact = { ...pact, terms: termsFrom(pact.terms, pact.parties!) };
        }
        const by = args.notice_by !== undefined ? resolvePlayer(game.players, args.notice_by).id : undefined;
        const status = args.approved_after ? undefined : args.status;
        if (status === 'notice-by-me' || status === 'notice-by-them') {
          if (status === 'notice-by-me' && !mine)
            refuse(`Pact ${pact.id} does not include you: there is no notice of yours to give`, 'Record theirs with notice-by-them and `notice_by`.');
          if (status === 'notice-by-me' && by !== undefined && by !== me.id) refuse('notice-by-me is your own notice', 'Record theirs with notice-by-them and `notice_by`.');
          const who = status === 'notice-by-me' ? me.id : by;
          if (who === undefined) refuse('notice-by-them on a pact needs `notice_by`: the party that gave it', 'Name the party giving notice.');
          if (who === me.id && status === 'notice-by-them') refuse('notice-by-them names another party', 'Record your own with notice-by-me.');
          if (!now.remaining.includes(who!)) refuse(`Player ${who} is not a party still bound by pact ${pact.id}`, 'warapp_get_relations lists its parties.');
          if (pact.status !== 'agreed') refuse(`Pact ${pact.id} is ${pact.status}: notice applies only once it is agreed`, 'Record it as agreed first, or end it.');
          if (pact.notices?.some((n) => n.player === who)) refuse(`Player ${who} already gave notice on pact ${pact.id}`, 'Its notice is running.');
          // The owner's decision: what becomes of the rest of a truce of three or more is never decided automatically.
          if (args.rest === undefined && now.remaining.length >= 3)
            refuse(
              `A notice on pact ${pact.id} (${now.remaining.length} parties still bound) needs \`rest\`: what becomes of the rest of the truce`,
              `Ask the owner how the rest of the truce should be handled, then record the notice again with rest "continue" (player ${who} leaves once its notice has run; the others stay bound) or rest "end" (the whole pact ends when the notice has run).`,
            );
          const notice: PartyNotice = { player: who!, turn, ...(args.rest !== undefined ? { rest: args.rest } : {}) };
          pact = { ...pact, notices: [...(pact.notices ?? []), notice], history: [...pact.history, { turn, status, by: who! }] };
        } else if (status === 'agreed' && pact.status === 'agreed') {
          const who = by ?? me.id;
          if (!pact.notices?.some((n) => n.player === who)) refuse(`Player ${who} has no notice running on pact ${pact.id}`, 'Nothing to withdraw.');
          const rest = pact.notices!.filter((n) => n.player !== who);
          const { notices: _n, ...base } = pact;
          pact = { ...base, ...(rest.length ? { notices: rest } : {}), history: [...pact.history, { turn, status: 'agreed', by: who }] };
        } else if (status !== undefined && status !== pact.status) {
          if (!mine && status !== 'ended')
            refuse(`Pact ${pact.id} does not include you: it can only be recorded as ended (or a party's notice)`, 'Record ended, or notice-by-them with `notice_by`.');
          const moved = transitionAgreement(pact, status, turn);
          if ('refused' in moved) refuse(moved.refused, 'warapp_get_relations shows its status.');
          pact = (moved as { agreement: Agreement }).agreement;
          if (status === 'agreed' || status === 'proposed-by-me' || status === 'proposed-by-them')
            for (const x of now.remaining.filter((p) => p !== me.id)) {
              const why = partyRefusal(players, me.id, x);
              if (why) refuse(`Pact ${pact.id} cannot become ${status}: ${why}`, 'Record it as ended instead.');
            }
        }
        if (args.retaliated !== undefined) {
          if (pact.status !== 'broken-by-me') refuse('`retaliated` applies only after broken-by-me', 'Record it on the agreement you broke.');
          pact = { ...pact, retaliated: args.retaliated };
        }
        if (args.exceptions?.length) pact = withExceptions(pact, exceptionsFrom(pact));
        if (capsGiven) {
          if (TERMINAL_STATUSES.has(pact.status))
            refuse(`Agreement ${pact.id} is ${pact.status}: caps apply only while it is proposed, agreed or in notice`, 'Record a new agreement to promise a cap.');
          const remove = (args.caps_remove ?? []).map((t) => resolveTerritory(map, t).id);
          for (const t of remove)
            if (!pact.caps?.some((c) => c.territory === t)) refuse(`Agreement ${pact.id} has no cap on territory ${t}`, 'warapp_get_relations lists the caps recorded.');
          const caps = (args.caps ?? []).map((c): AgreementCap => {
            const note = exceptionNote(c.note, game);
            return { territory: resolveTerritory(map, c.territory).id, max: c.max, addedTurn: turn, ...(note ? { note } : {}) };
          });
          pact = withCaps(pact, caps, remove);
        }
        return { agreement: withKnownTo(pact), before: found, created: false };
      };

      /** The change `args` make to `ledger`: the agreement after it, and as it stood. Refuses what cannot be recorded. */
      const change = (ledger: RelationsLedger): { agreement: Agreement; before: Agreement | undefined; created: boolean } => {
        let agreement: Agreement;
        let before: Agreement | undefined;
        let created = false;
        if (args.agreement_id === undefined) {
          if ((args.with === undefined && pairOnly === undefined) || args.status === undefined)
            refuse('A new agreement needs `with` (the partner) or `parties`, and `status`', 'Pass `agreement_id` to update one already recorded.');
          if (!OPENING_STATUSES.includes(args.status!))
            refuse(`A new agreement starts as ${OPENING_STATUSES.join(', ')}, not ${args.status}`, 'Record it as agreed first, then update it.');
          const partner = resolvePlayer(game.players, pairOnly ?? args.with!);
          const why = partyRefusal(players, me.id, partner.id);
          if (why) refuse(`No truce with player ${partner.id}: ${why}`, 'A truce is with another human player still in a free-for-all.');
          const open = ledger.agreements.find((a) => a.with === partner.id && !TERMINAL_STATUSES.has(a.status));
          if (open)
            refuse(`Agreement ${open.id} with player ${partner.id} is still ${open.status}`, `Update it with agreement_id "${open.id}", or end it first.`);
          // #680: a pact of mine that already binds the partner.
          const pact = (ledger.pacts ?? []).find((a) => !TERMINAL_STATUSES.has(a.status) && pactState(a, turn, players, me.id).includesMe && a.parties!.includes(partner.id));
          if (pact) refuse(`Pact ${pact.id} already binds you and player ${partner.id}`, `Update it with agreement_id "${pact.id}", or end it first.`);
          if (args.retaliated !== undefined) refuse('`retaliated` applies only after broken-by-me', 'Record it on the broken agreement.');
          if (args.approved_after) refuse('`approved_after` reverses a break recorded on an agreement', 'Pass its `agreement_id`.');
          agreement = newAgreement(nextAgreementId(ledger), partner.id, args.status!, turn, termsFrom(undefined, partner.id));
          created = true;
        } else {
          const found = ledger.agreements.find((a) => a.id === args.agreement_id);
          if (!found) refuse(`Game ${game.id} has no agreement ${JSON.stringify(args.agreement_id)}`, 'warapp_get_relations lists the agreements recorded.');
          agreement = found!;
          before = found;
          if (args.with !== undefined && resolvePlayer(game.players, args.with).id !== agreement.with)
            refuse(`Agreement ${agreement.id} is with player ${agreement.with}`, 'Omit `with` when updating, or record a new agreement.');
          if (args.status === undefined && !termsGiven && args.retaliated === undefined && !args.approved_after && !args.exceptions?.length && !capsGiven && !coordGiven && !knownGiven)
            refuse('Nothing to record: give a new `status`, terms, `retaliated`, `exceptions`, `caps`, `coordination` or `known_to`', 'Pass the status the agreement moved to.');
          if (args.amend) agreement = amendedTerms(agreement, agreement.with);
          else if (termsGiven) {
            if (agreement.status !== 'proposed-by-me' && agreement.status !== 'proposed-by-them')
              refuse(`The terms of agreement ${agreement.id} (${agreement.status}) can no longer change`, AMEND_HINT);
            agreement = { ...agreement, terms: termsFrom(agreement.terms, agreement.with) };
          }
          if (args.approved_after) agreement = reversed(agreement, [agreement.with]);
          else if (args.status !== undefined && args.status !== agreement.status) {
            const moved = transitionAgreement(agreement, args.status, turn);
            if ('refused' in moved) refuse(moved.refused, 'warapp_get_relations shows its status.');
            agreement = (moved as { agreement: Agreement }).agreement;
            // A new commitment needs a party who can still keep it; ending or recording a break does not.
            if (args.status === 'agreed' || args.status === 'proposed-by-me' || args.status === 'proposed-by-them') {
              const why = partyRefusal(players, me.id, agreement.with);
              if (why) refuse(`Agreement ${agreement.id} cannot become ${args.status}: ${why}`, 'Record it as ended instead.');
            }
          }
          if (args.retaliated !== undefined) {
            if (agreement.status !== 'broken-by-me') refuse('`retaliated` applies only after broken-by-me', 'Record it on the agreement you broke.');
            agreement = { ...agreement, retaliated: args.retaliated };
          }
        }
        if (args.exceptions?.length) agreement = withExceptions(agreement, exceptionsFrom(agreement));
        if (capsGiven) {
          if (TERMINAL_STATUSES.has(agreement.status))
            refuse(`Agreement ${agreement.id} is ${agreement.status}: caps apply only while it is proposed, agreed or in notice`, 'Record a new agreement to promise a cap.');
          const remove = (args.caps_remove ?? []).map((t) => resolveTerritory(map, t).id);
          for (const t of remove)
            if (!agreement.caps?.some((c) => c.territory === t))
              refuse(`Agreement ${agreement.id} has no cap on territory ${t}`, 'warapp_get_relations lists the caps recorded.');
          const caps = (args.caps ?? []).map((c): AgreementCap => {
            const note = exceptionNote(c.note, game);
            return { territory: resolveTerritory(map, c.territory).id, max: c.max, addedTurn: turn, ...(note ? { note } : {}) };
          });
          agreement = withCaps(agreement, caps, remove);
        }
        return { agreement: withKnownTo(agreement), before, created };
      };

      const updateRecord = (agreement: Agreement, before: Agreement | undefined, created: boolean, others: readonly Agreement[]) =>
        updateAgreementRecord({ dir, env, game, me, map, graph, agreement, before, created, others });

      // Read, change and write the ledger under its in-process lock: two calls never lose each other's change.
      const result = await withLedgerLock(dir, game.id, me.id, async (): Promise<
        | { coordination: Coordination[] }
        | {
            agreement: Agreement;
            before: Agreement | undefined;
            created: boolean;
            coordination: Coordination[] | undefined;
            recorded: Awaited<ReturnType<typeof updateRecord>> | 'not-mine';
          }
      > => {
        const read = await readLedgerForWrite(dir, game.id, me.id);
        if (read === 'unreadable') {
          throw new McpToolError(`The ledger for game ${game.id} exists but cannot be read: nothing was recorded, and the file was left as it is.`, {
            hint: "Inspect or move aside the game's file under the server's data directory (relations/), then record again.",
          });
        }
        const ledger: RelationsLedger = read ?? emptyLedger(game.id, me.id);
        const unwritable = () =>
          new McpToolError(`The ledger for game ${game.id} could not be written: nothing was recorded.`, {
            hint: "Check that the server's data directory is writable.",
          });
        if (coordOnly) {
          const partner = args.with !== undefined ? resolvePlayer(game.players, args.with).id : undefined;
          if (partner === me.id) refuse('A coordination partner must be another player', 'Name the partner you agreed the attack with.');
          const coordination = coordinationFrom(ledger, partner);
          if (!(await writeLedger(dir, { ...ledger, coordination }))) throw unwritable();
          return { coordination };
        }
        if (isPactChange) {
          const c = changePact(ledger);
          const pacts = [...(ledger.pacts ?? []).filter((a) => a.id !== c.agreement.id), c.agreement];
          if (!(await writeLedger(dir, { ...ledger, pacts }))) throw unwritable();
          const recorded = await updatePactRecord({ dir, env, game, me, map, graph, pact: c.agreement, before: c.before, created: c.created });
          return { ...c, coordination: ledger.coordination, recorded };
        }
        const c = change(ledger);
        const coordination = coordGiven ? coordinationFrom(ledger, c.agreement.with) : ledger.coordination;
        const rest = ledger.agreements.filter((a) => a.id !== c.agreement.id);
        if (!(await writeLedger(dir, { ...ledger, agreements: [...rest, c.agreement], ...(coordination?.length ? { coordination } : {}) }))) throw unwritable();
        return { ...c, coordination, recorded: await updateRecord(c.agreement, c.before, c.created, rest) };
      });
      const coordView = result.coordination?.length && coordGiven ? { coordination: result.coordination.map((x) => coordinationView(x, game, map, turn)) } : {};
      if (!('agreement' in result)) {
        return respond(undefined, ['compact'], () => ({ game: { id: game.id, turn }, recorded: 'coordination', ...coordView, written: LEDGER_NOTE }));
      }
      const { agreement, created, recorded } = result;
      return respond(undefined, ['compact'], () => ({
        game: { id: game.id, turn },
        recorded: created ? 'created' : 'updated',
        agreement: agreementView(agreement, game, map, turn, 'full', me.id),
        ...coordView,
        playerRecord: recorded,
        written: LEDGER_NOTE,
      }));
    },
  );
}

/** #998: what to do when an agreed truce's terms are given without `amend`. */
const AMEND_HINT =
  'If both sides agreed the change, record it with amend: true (dated: earlier turns keep the old terms); otherwise end it and record a new agreement.';

/** The arguments of warapp_record_agreement that change an agreement: none goes beside `commitments`. */
const BACKFILL_ALONE = [
  'agreement_id',
  'with',
  'parties',
  'notice_by',
  'rest',
  'status',
  'territories',
  'bonuses',
  'notice_turns',
  'border_cap',
  'until_turn',
  'until_player_out',
  'against',
  'retaliated',
  'approved_after',
  'approved_note',
  'amend',
  'amend_note',
  'exceptions',
  'coordination',
  'coordination_done',
  'caps',
  'caps_remove',
  'known_to',
] as const;

/**
 * warapp_record_agreement's `commitments` + `sent_turn`: promises already sent in chat, recorded as mine with that
 * `sentTurn` and `backfilled: true` after the same check warapp_send_chat makes (no audience check: nothing is sent).
 * An exception goes through `recordCommitments`' path (the `theirs` exception on the agreement, the link back, the
 * partner's player record). Writes only the ledger and the player record; nothing reaches war.app or a player.
 */
async function recordBackfill(
  ctx: LiveContext,
  env: EnvSource | undefined,
  game: Game,
  me: Player,
  args: { commitments?: BackfillCommitmentArg[] | undefined; sent_turn?: number | undefined } & { [K in (typeof BACKFILL_ALONE)[number]]?: unknown },
) {
  const refuse = (why: string, hint: string): never => {
    throw new McpToolError(`${why}: nothing was recorded.`, { hint });
  };
  const beside = BACKFILL_ALONE.filter((k) => args[k] !== undefined);
  if (beside.length)
    refuse(
      `\`commitments\` is recorded alone, not beside ${beside.map((k) => `\`${k}\``).join(', ')}`,
      'Record the promises already sent in one call and the agreement change in another.',
    );
  if (!args.commitments?.length) return refuse('`sent_turn` goes with `commitments`', 'Give the promises already sent as `commitments`, or leave out `sent_turn`.');
  if (args.sent_turn === undefined) return refuse('`commitments` needs `sent_turn`, the turn the message was sent', 'Give `sent_turn`: this turn or an earlier one.');
  const checked = await checkBackfillCommitments(ctx, game, me, args.commitments, args.sent_turn);
  const recorded = await recordCommitments({
    dir: ctx.dataDir!,
    env,
    gameId: game.id,
    meId: me.id,
    turn: checked.turn,
    players: checked.players,
    commitments: checked.commitments.map((commitment, index) => ({ commitment, record: checked.checks.find((c) => c.index === index)!.record! })),
    game: { game, me, map: mapOf(game) },
    backfill: { sentTurn: checked.sentTurn },
  });
  if (recorded.every((r) => r.id === undefined)) {
    throw new McpToolError(`The promises could not be recorded — ${recorded.map((r) => `commitment ${r.index + 1} (${r.kind}): ${r.why}`).join('; ')}. Nothing was recorded.`, {
      hint: "Check that the server's data directory is writable and the ledger reads, then record again.",
    });
  }
  return respond(undefined, ['compact'], () => ({
    game: { id: game.id, turn: checked.turn },
    recorded: 'commitments',
    commitments: { backfilled: true, sentTurn: checked.sentTurn, recorded, carried: checked.checks.map((c) => c.carried) },
    sent: 'nothing: recorded only in the ledger',
    written: LEDGER_NOTE,
  }));
}

/** `warapp_record_intel`: the avoid lists and stated incomes the planner applies by default (#386). */
function registerRecordIntelTool(server: McpServer, ctx: LiveContext): void {
  server.registerTool(
    'warapp_record_intel',
    {
      title: 'Record avoid targets and stated incomes for a war.app game',
      _meta: mintMeta('change', ['remember not to attack', 'they said their income', 'promised them a territory', 'forget the intel']),
      description: untrustedDescription(
        "Keep what diplomacy told you for a war.app (Warzone) game in this server's agreement ledger, so every " +
          'warapp_plan_turn and warapp_check_plan call applies it without being told again (another session or the ' +
          'hosted connector included): `avoid_territories` (territories never to attack — a neutral promised to ' +
          '`promised_to`, say), `avoid_players` (players never to attack outside any truce, each with a `reason` code: ' +
          `${AVOID_REASONS.join(', ')}) and \`known_income\` (a player's stated income, kept with the turn it was stated: ` +
          '`stated_turn`, default this turn). Recording a territory, player or income again replaces its entry; `forget` ' +
          'removes entries. The plans apply them by default and report it as `intel`; an explicit `avoid_territories`, ' +
          '`avoid_players` or `known_income` argument replaces the stored list of its kind for that call (an empty list ' +
          `included), and a stored income more than ${INCOME_STALE_TURNS} turns old is not applied (the estimate stands, ` +
          'with a warning). Nothing is sent to war.app or to any player (no confirmation step), and the ledger keeps ids, ' +
          'turns and reason codes only: no name, no message. Refused for yourself as a player, and outside a game being played.',
      ),
      annotations: toolAnnotations({ title: 'Record war.app intel', readOnly: false, destructive: false, idempotent: true, openWorld: true }),
      inputSchema: z.object({
        game_id: gameIdArg,
        player: playerArg,
        avoid_territories: z.array(playerRef).max(MAX_SCOPE_ITEMS).optional().describe('Territories (names or ids) never to attack.'),
        promised_to: playerRef.optional().describe('The player (name or id) `avoid_territories` were promised to, when one.'),
        avoid_players: z
          .array(z.object({ player: playerRef.describe('The player (name or GameFeed id).'), reason: z.enum(AVOID_REASONS).describe('Why.') }))
          .max(50)
          .optional()
          .describe('Players never to attack outside any truce, each with a reason code.'),
        known_income: z
          .array(
            z.object({
              player: playerRef.describe('The player (name or GameFeed id).'),
              income: z.coerce.number().int().min(0).max(10_000).describe('The income it stated, per turn, card armies aside.'),
            }),
          )
          .max(50)
          .optional()
          .describe("Players' stated incomes."),
        stated_turn: z.coerce.number().int().min(0).optional().describe('The turn the incomes were stated (default this turn; never later).'),
        forget: z
          .object({
            territories: z.array(playerRef).max(MAX_SCOPE_ITEMS).optional().describe('Territories to stop avoiding.'),
            players: z.array(playerRef).max(50).optional().describe('Players to stop avoiding.'),
            incomes: z.array(playerRef).max(50).optional().describe('Players whose stated income to drop.'),
          })
          .optional()
          .describe('Entries to remove.'),
      }),
    },
    async (args) => {
      if (!ctx.dataDir) {
        throw new McpToolError('This server has no data directory, so there is no ledger to record into: nothing was recorded.', {
          hint: 'Set MCP_DATA_DIR, or run with a writable home directory.',
        });
      }
      const dir = ctx.dataDir;
      const refuse = (why: string, hint: string): never => {
        throw new McpToolError(`${why}: nothing was recorded.`, { hint });
      };
      const given =
        args.avoid_territories?.length || args.avoid_players?.length || args.known_income?.length ||
        args.forget?.territories?.length || args.forget?.players?.length || args.forget?.incomes?.length;
      if (!given) refuse('Nothing to record', 'Give `avoid_territories`, `avoid_players`, `known_income` or `forget`.');
      const feed = await ctx.client.getGame(args.game_id, { settings: true });
      if (feed.state !== 'Playing' && feed.state !== 'DistributingTerritories')
        refuse(`Game ${feed.id} is ${feed.state}: intel is recorded only while it is being played`, 'Record it once the game has started (picks included).');
      const me = await resolveMe(ctx, feed.players, args.player);
      const map = mapOf(feed);
      const turn = Math.max(0, currentTurn(feed) ?? 0);
      const other = (ref: string | number, what: string): number => {
        const p = resolvePlayer(feed.players, ref);
        if (p.id === me.id) refuse(`${what} must be another player, not yourself`, 'Name another player in the game.');
        return p.id;
      };
      if (args.stated_turn !== undefined && args.stated_turn > turn)
        refuse(`stated_turn ${args.stated_turn} is after this turn (${turn})`, 'Give the turn the income was stated, this one or earlier.');
      const statedTurn = args.stated_turn ?? turn;
      const promisedTo = args.promised_to !== undefined ? other(args.promised_to, '`promised_to`') : undefined;
      const addT = (args.avoid_territories ?? []).map((t) => resolveTerritory(map, t).id);
      const addP = (args.avoid_players ?? []).map((a) => ({ player: other(a.player, 'A player to avoid'), reason: a.reason }));
      const addI = (args.known_income ?? []).map((k) => ({ player: other(k.player, 'A player whose income'), income: k.income }));
      const dropT = new Set((args.forget?.territories ?? []).map((t) => resolveTerritory(map, t).id));
      const dropP = new Set((args.forget?.players ?? []).map((p) => resolvePlayer(feed.players, p).id));
      const dropI = new Set((args.forget?.incomes ?? []).map((p) => resolvePlayer(feed.players, p).id));

      const intel = await withLedgerLock(dir, feed.id, me.id, async () => {
        const read = await readLedgerForWrite(dir, feed.id, me.id);
        if (read === 'unreadable') {
          throw new McpToolError(`The ledger for game ${feed.id} exists but cannot be read: nothing was recorded, and the file was left as it is.`, {
            hint: "Inspect or move aside the game's file under the server's data directory (relations/), then record again.",
          });
        }
        const ledger: RelationsLedger = read ?? emptyLedger(feed.id, me.id);
        const was = ledger.intel ?? emptyIntel();
        const tNew = new Set(addT);
        const pNew = new Set(addP.map((a) => a.player));
        const iNew = new Set(addI.map((a) => a.player));
        const next: StoredIntel = {
          avoidTerritories: [
            ...was.avoidTerritories.filter((a) => !tNew.has(a.territory) && !dropT.has(a.territory)),
            ...[...tNew].filter((t) => !dropT.has(t)).map((territory) => ({ territory, turn, ...(promisedTo !== undefined ? { promisedTo } : {}) })),
          ],
          avoidPlayers: [
            ...was.avoidPlayers.filter((a) => !pNew.has(a.player) && !dropP.has(a.player)),
            ...addP.filter((a) => !dropP.has(a.player)).map((a) => ({ player: a.player, turn, reason: a.reason })),
          ],
          incomes: [
            ...was.incomes.filter((a) => !iNew.has(a.player) && !dropI.has(a.player)),
            ...addI.filter((a) => !dropI.has(a.player)).map((a) => ({ player: a.player, income: a.income, turn: statedTurn })),
          ],
        };
        const { intel: _old, ...rest } = ledger;
        if (!(await writeLedger(dir, { ...rest, ...(intelIsEmpty(next) ? {} : { intel: next }) }))) {
          throw new McpToolError(`The ledger for game ${feed.id} could not be written: nothing was recorded.`, {
            hint: "Check that the server's data directory is writable.",
          });
        }
        return next;
      });
      const name = namer(map);
      const playerName = (id: number) => {
        const p = feed.players.find((x) => x.id === id);
        return { id, name: p ? untrustedText(p.name) : null };
      };
      return respond(undefined, ['compact'], () => ({
        game: { id: feed.id, turn },
        intel: {
          avoidTerritories: intel.avoidTerritories.map((a) => ({
            territory: name(a.territory),
            turn: a.turn,
            ...(a.promisedTo !== undefined ? { promisedTo: playerName(a.promisedTo) } : {}),
          })),
          avoidPlayers: intel.avoidPlayers.map((a) => ({ player: playerName(a.player), reason: a.reason, turn: a.turn })),
          incomes: intel.incomes.map((a) => ({ player: playerName(a.player), income: a.income, statedTurn: a.turn })),
        },
        incomeStaleAfterTurns: INCOME_STALE_TURNS,
        written: INTEL_NOTE,
      }));
    },
  );
}

/** A card promise as warapp_get_relations shows it: its card, targets, due turn and status (fulfilled, pending, lapsed). */
function cardPromiseView(c: Extract<RecordedCommitment, { kind: 'card-play' }>, turn: number, playerName: (id: number) => unknown) {
  return {
    id: c.id,
    sentTurn: c.sentTurn,
    card: c.card,
    ...(c.with !== undefined ? { with: playerName(c.with) } : {}),
    ...(c.players ? { players: c.players.map(playerName) } : {}),
    ...(c.among ? { among: c.among.map(playerName) } : {}),
    due: c.due === 'when-complete' ? 'when-complete' : { byTurn: c.due.byTurn },
    status: c.fulfilledTurn !== undefined ? 'fulfilled' : cardPlayLapsed(c, turn) ? 'lapsed' : 'pending',
    ...(c.fulfilledTurn !== undefined ? { fulfilledTurn: c.fulfilledTurn } : {}),
    ...(c.backfilled ? { backfilled: true } : {}),
  };
}
