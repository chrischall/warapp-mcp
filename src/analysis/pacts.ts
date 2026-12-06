// #680: pacts — agreements among three or more players with me, and agreements between other players.
//
// A pact is an `Agreement` with `parties` (src/analysis/relations.ts). Pure and deterministic like the rest of
// the ledger's model (ties on ascending id, no I/O).
//
// - **N-way with me.** Every party other than me is planned exactly as a two-party partner is today: the pact
//   is read as one pairwise agreement per partner (`pairwiseView`), so T1–T9, the submit refusal and
//   warapp_check_plan's truce marks see a set of pairwise truces and nothing else changes. A party's notice is
//   its own (`notices`), and on a pact of three or more it carries the owner's choice for the rest (`rest`, never
//   decided automatically): `continue` — it leaves once its notice has run, the rest go on while two or more
//   remain — or `end`, the whole pact ends then. A party out of the game or turned AI still leaves automatically,
//   the rest going on.
// - **Without me** (`reported` by hand, a pact I left, a Diplomacy card between two others, a Diplomacy 2
//   alliance between two others): report only (owner decision P1 for every unmeasured hook). The planner never
//   reads them and no order changes; warapp_plan_turn warns of a joint threat, warapp_check_plan's stress test
//   tries their joint attack, the coalition advice leaves a player at peace with the leader out, and the
//   outlook's basis and warapp_advise_diplomacy name them.
import type { BoardState } from '../board.js';
import { neighborsOf, type MapGraph } from './graph.js';
import type { TurnBoard } from './opponents.js';
import { ownerShown } from './plan/shared.js';
import { breachWatch, type Agreement, type AgreementPhase, type OverReason, type PactSource, type PartyNotice, type RelationPlayer } from './relations.js';

const byNum = (a: number, b: number) => a - b;
const alive = (p: RelationPlayer | undefined) => p !== undefined && (p.state === undefined || p.state === 'Playing');
const turnedAI = (p: RelationPlayer) => p.isAI === true || p.humanTurnedIntoAI === true;
const bound = (players: readonly RelationPlayer[], id: number) => {
  const p = players.find((x) => x.id === id);
  return alive(p) && !turnedAI(p!);
};

/** Whether `a` is a pact (it carries `parties`), not a two-party agreement between me and `with`. */
export const isPact = (a: Pick<Agreement, 'parties'>): boolean => a.parties !== undefined;

/** Every party of `a`, ascending: its `parties`, else me and `with`. */
export const partiesOf = (a: Pick<Agreement, 'parties' | 'with'>, me: number): number[] =>
  a.parties ? [...a.parties] : [me, a.with].sort(byNum);

/** The first turn a party's notice on `a` no longer binds it: the notice turn + the notice turns, capped by `untilTurn` + 1. */
export function noticeEnds(a: Pick<Agreement, 'terms'>, n: PartyNotice): number {
  const ends = n.turn + a.terms.noticeTurns;
  return a.terms.untilTurn !== undefined ? Math.min(ends, a.terms.untilTurn + 1) : ends;
}

/** The first turn the whole pact no longer binds because a notice chose `rest: 'end'` (the earliest such); `undefined` with none. */
export function pactEndByNotice(a: Pick<Agreement, 'terms' | 'notices'>): number | undefined {
  const ends = (a.notices ?? []).filter((n) => n.rest === 'end').map((n) => noticeEnds(a, n));
  return ends.length ? Math.min(...ends) : undefined;
}

/** A pact's state on a turn (see {@link pactState}). */
export interface PactState {
  phase: AgreementPhase;
  reason?: OverReason;
  /** In notice: the first turn fewer than two parties are left, so the pact no longer binds anyone. */
  endsTurn?: number;
  /** The parties it still binds this turn, ascending. */
  remaining: number[];
  /** Remaining parties whose notice is running, with the first turn each is gone. */
  leaving: { player: number; endsTurn: number }[];
  /** Parties gone: their notice ran, or they are out of the game or an AI. */
  left: number[];
  /** I am among the remaining parties. */
  includesMe: boolean;
}

/**
 * A pact's state on `turn`: `over` when recorded ended or broken, once two players remain in the game, its
 * `untilPlayerOut` player is out, past its `untilTurn`, once a notice whose `rest` is `end` has run
 * (`notice-served`), or fewer than two parties are still bound (each party leaves once its own notice has run, or
 * when it is out of the game or turned AI — automatically, the rest going on); else `proposed`, or `active` —
 * `notice` when a notice running would end it, by `rest: 'end'` or by leaving fewer than two (`endsTurn`, the first
 * turn that is so).
 */
export function pactState(a: Agreement, turn: number, players: readonly RelationPlayer[], me: number): PactState {
  const parties = partiesOf(a, me);
  const over = (reason: OverReason): PactState => ({ phase: 'over', reason, remaining: [], leaving: [], left: parties, includesMe: false });
  const s = a.status;
  if (s === 'ended' || s === 'broken-by-them' || s === 'broken-by-me') return over(s);
  if (players.filter(alive).length <= 2) return over('two-left');
  const out = a.terms.untilPlayerOut;
  if (out !== undefined && !alive(players.find((p) => p.id === out))) return over('player-out');
  if (a.terms.untilTurn !== undefined && turn > a.terms.untilTurn) return over('until-turn');
  const ends = new Map((a.notices ?? []).map((n) => [n.player, noticeEnds(a, n)]));
  // A notice whose `rest` is `end` ends the whole pact once it has run (the owner's choice; never decided here).
  const endAll = pactEndByNotice(a);
  if (endAll !== undefined && turn >= endAll) return over('notice-served');
  const left = parties.filter((p) => !bound(players, p) || (ends.has(p) && turn >= ends.get(p)!));
  const remaining = parties.filter((p) => !left.includes(p));
  if (remaining.length < 2) return over('too-few-parties');
  const includesMe = remaining.includes(me);
  if (s === 'proposed-by-me' || s === 'proposed-by-them') return { phase: 'proposed', remaining, leaving: [], left, includesMe };
  const leaving = remaining
    .filter((p) => ends.has(p))
    .map((player) => ({ player, endsTurn: ends.get(player)! }))
    .sort((x, y) => x.endsTurn - y.endsTurn || x.player - y.player);
  let count = remaining.length;
  let endsTurn: number | undefined = endAll;
  for (const l of leaving) {
    count--;
    if (count < 2) {
      endsTurn = endsTurn === undefined ? l.endsTurn : Math.min(endsTurn, l.endsTurn);
      break;
    }
  }
  return { phase: endsTurn !== undefined ? 'notice' : 'active', ...(endsTurn !== undefined ? { endsTurn } : {}), remaining, leaving, left, includesMe };
}

/**
 * The pairwise agreement between me and `partner` that a pact I am in amounts to — what a two-party truce with
 * the same terms would be: `with` the partner; while agreed, in notice when either of us gave notice (the
 * earlier, mine on a tie), `notice-by-me` or `notice-by-them` from that turn; the history without the other
 * parties' notices. A third party's notice whose `rest` is `end` ends the truce with this partner too: its
 * `terms.untilTurn` is capped at the turn before that notice runs, so it ends on its own (`until-turn`) without
 * crediting the partner with a notice it never gave. Exceptions are the pact's that name no partners or name this one
 * (`AgreementException.parties`), the key dropped when none are left. Everything else (id, terms, caps, turns) is the pact's.
 */
export function pairwiseView(a: Agreement, me: number, partner: number): Agreement {
  const { parties: _p, notices, source: _s, ...rest } = a;
  const history = a.history
    .filter((h) => h.by === undefined || h.by === me || h.by === partner)
    .map(({ by: _by, ...h }) => h);
  const view: Agreement = { ...rest, with: partner, history };
  // An exception that names its partners covers those alone; one that names none covers every partner.
  if (a.exceptions) {
    // One whose partners the store could not read: a `mine` one reaches nobody (the truce binds); a `theirs` one stays in
    // every view, opening nothing, so a take there reads as open, never a break (`breachWatch`).
    const exceptions = a.exceptions.filter((e) =>
      e.partiesUnread ? e.direction === 'theirs' : e.parties === undefined || e.parties.includes(partner),
    );
    if (exceptions.length) view.exceptions = exceptions;
    else delete view.exceptions;
  }
  if (view.status === 'agreed') {
    const mine = notices?.find((n) => n.player === me);
    const theirs = notices?.find((n) => n.player === partner);
    const pick = [mine, theirs].filter((n): n is PartyNotice => n !== undefined).sort((x, y) => x.turn - y.turn)[0];
    if (pick) {
      view.status = pick.player === me ? 'notice-by-me' : 'notice-by-them';
      view.noticeTurn = pick.turn;
    }
    const end = pactEndByNotice({ terms: a.terms, notices: notices?.filter((n) => n.player !== me && n.player !== partner) });
    if (end !== undefined && (view.terms.untilTurn === undefined || end - 1 < view.terms.untilTurn)) view.terms = { ...view.terms, untilTurn: end - 1 };
  }
  return view;
}

/** The pairwise views of a pact I am a party to, one per other party (ascending); `[]` when I am not one. */
export function pactViews(a: Agreement, me: number): Agreement[] {
  const parties = partiesOf(a, me);
  if (!parties.includes(me)) return [];
  return parties.filter((p) => p !== me).map((p) => pairwiseView(a, me, p));
}

/**
 * Every truce with me as the planner, the submit refusal and the checks read it: the two-party agreements as they
 * are, then each pact I am a party to as one pairwise agreement per partner. A pact without me is left out.
 */
export function trucesWithMe(agreements: readonly Agreement[], pacts: readonly Agreement[] | undefined, me: number): Agreement[] {
  return [...agreements, ...(pacts ?? []).flatMap((p) => pactViews(p, me))];
}

/** A pact between other players that binds this turn, from any source (report only). */
export interface KnownPact {
  /** The parties it binds now, ascending (never me). */
  parties: number[];
  source: PactSource;
  /** The ledger's pact (`reported`, or `ledger` for one I left). */
  agreement?: string;
  /** `card`: the turn the card is gone by. */
  untilTurn?: number;
  /** In notice: the first turn fewer than two parties are left. */
  endsTurn?: number;
  /**
   * #686: what my boards show of the parties keeping it. Owner decision of 2026-12-01: card and mod pacts are watched
   * too (the game enforces them, so a take between the parties shows the card wore off, a Gift, or a misread).
   */
  flags?: PactWatchFlag[];
  /**
   * #686, owner decision of 2026-12-01: the pairs of parties one of which took, in view, a territory the other held while
   * it bound them (ascending pairs). Only those two stop counting as at peace; the pact's other pairs still do.
   */
  brokenPairs?: [number, number][];
  /** #686: every pair of its parties has broken with each other: it no longer counts as a pact at all. */
  broken?: boolean;
}

const pairOf = (x: number, y: number): [number, number] => (x < y ? [x, y] : [y, x]);

/** #686: whether parties `x` and `y` of `k` have broken with each other. */
export const pairBroken = (k: Pick<KnownPact, 'brokenPairs'>, x: number, y: number): boolean => {
  const [a, b] = pairOf(x, y);
  return (k.brokenPairs ?? []).some(([p, q]) => p === a && q === b);
};

/** #686: the watch's verdict on a pact's parties: its broken pairs, and `broken` once every pair is. */
function watched(parties: readonly number[], flags: readonly PactWatchFlag[]): Pick<KnownPact, 'flags' | 'brokenPairs' | 'broken'> {
  const keys = new Map<string, [number, number]>();
  for (const f of flags) if (f.kind === 'broken') keys.set(pairOf(f.by, f.against).join(','), pairOf(f.by, f.against));
  const brokenPairs = [...keys.values()].filter(([a, b]) => parties.includes(a) && parties.includes(b)).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const pairs = (parties.length * (parties.length - 1)) / 2;
  return { flags: [...flags], ...(brokenPairs.length ? { brokenPairs } : {}), ...(pairs > 0 && brokenPairs.length >= pairs ? { broken: true } : {}) };
}

/** #686: one event my boards show between two parties of a pact I am not in. */
export interface PactWatchFlag {
  /** `broken`: `by` took, in view, a territory `against` held; `massing`: one lost or hit beside `by` that the fog (or a possible Gift) leaves open. */
  kind: 'broken' | 'massing';
  by: number;
  against: number;
  /** The turn whose orders did it. */
  turn: number;
  territories: number[];
  evidence: string;
  ambiguous?: true;
}

/** #686: whether a Gift may be in play (`cards` from the settings; unknown: any card may be). */
const giftPossible = (cards: readonly string[] | undefined) => cards === undefined || cards.includes('Gift');

/**
 * #686 (report only): what my boards show of the parties of `a` — a pact I am not in now — keeping it, over the turns it
 * bound them: read exactly as my own truces (`breachWatch`, each party in turn as the one taken from): a party taking, in
 * view, a territory another party held on the board before is `broken`; one lost into the fog beside the other party is
 * `massing` (ambiguous), never `broken`, and a fog reveal is no event. With a Gift possibly in play (or the cards unknown)
 * a take may be a gift: `massing`. A pair counts from the turn it was agreed until the pact ended, either party's own
 * notice had run, or a `rest: 'end'` notice ended it. I am never a party watched here. Writes nothing: the ledger keeps a
 * reported pact's status unless the owner records it.
 */
export function pactBreachWatch(
  a: Agreement,
  o: { graph: MapGraph; boards: readonly TurnBoard[]; me: number; turn: number; players: readonly RelationPlayer[]; cards?: readonly string[] | undefined },
): PactWatchFlag[] {
  if (a.agreedTurn === undefined) return [];
  const parties = partiesOf(a, o.me).filter((p) => p !== o.me);
  const leaves = new Map((a.notices ?? []).map((n) => [n.player, noticeEnds(a, n)]));
  const endAll = pactEndByNotice(a);
  const ends = [a.endedTurn, endAll].filter((t): t is number => t !== undefined);
  const out: PactWatchFlag[] = [];
  for (const against of parties)
    for (const by of parties) {
      if (by === against) continue;
      const until = [...ends, leaves.get(by), leaves.get(against)].filter((t): t is number => t !== undefined);
      const { parties: _p, notices: _n, exceptions: _e, caps: _c, source: _s, ...rest } = a;
      // No cap: a border cap is a term of mine, never one between them.
      const { borderCap: _b, ...terms } = a.terms;
      const pair: Agreement = { ...rest, with: by, terms, ...(until.length ? { endedTurn: Math.min(...until) } : {}) };
      // The party taken from stands where I stand in breachWatch; its orders are never known.
      const boards = o.boards.map(({ turn, board }) => ({ turn, board }));
      for (const f of breachWatch({ agreement: pair, graph: o.graph, boards, me: against, ...(o.cards !== undefined ? { cards: o.cards } : {}) })) {
        if (f.kind === 'broken') {
          const ids = f.territories.join(', ');
          out.push(
            giftPossible(o.cards)
              ? { kind: 'massing', by, against, turn: f.turn, territories: f.territories, ambiguous: true, evidence: `player ${by} took territories ${ids} from player ${against} on turn ${f.turn}, but a Gift may have handed ${f.territories.length === 1 ? 'it' : 'them'} over` }
              : { kind: 'broken', by, against, turn: f.turn, territories: f.territories, evidence: `player ${by} took territories ${ids} from player ${against} on turn ${f.turn}` },
          );
        } else if (f.kind === 'massing' && f.ambiguous) {
          out.push({
            kind: 'massing',
            by,
            against,
            turn: f.turn,
            territories: f.territories,
            ambiguous: true,
            evidence: `player ${against}'s territories ${f.territories.join(', ')} were lost or hit on turn ${f.turn} beside player ${by}, but the fog or another player leaves who did it open`,
          });
        }
      }
    }
  return out.sort((x, y) => x.turn - y.turn || x.by - y.by || x.against - y.against || (x.kind < y.kind ? -1 : x.kind > y.kind ? 1 : 0));
}

/**
 * The pacts between other players that bind this turn, report only: the ledger's pacts that do not include me
 * now (reported, or one whose notice of mine has run), the Diplomacy cards between two other players that the
 * decoder is sure of (`diplomacy`, src/analysis/cards-in-effect.ts) and the Diplomacy 2 alliances between two
 * other players (`mod`, GameFeed ids). A party out of the game is never named. Sorted by parties, then source.
 */
export function pactsWithoutMe(input: {
  pacts?: readonly Agreement[] | undefined;
  me: number;
  turn: number;
  players: readonly RelationPlayer[];
  /** `fromTurn`: the first turn the card binds (its expiry less the game's Diplomacy duration), when known. */
  diplomacy?: readonly { players: readonly [number, number]; untilTurn: number; fromTurn?: number }[] | undefined;
  mod?: readonly (readonly [number, number])[] | undefined;
  /** #686: my boards, to watch the ledger's pacts (`pactBreachWatch`); absent: not watched. */
  watch?: { graph: MapGraph; boards: readonly TurnBoard[]; cards?: readonly string[] | undefined } | undefined;
}): KnownPact[] {
  const { me, turn, players } = input;
  const out: KnownPact[] = [];
  for (const a of input.pacts ?? []) {
    const st = pactState(a, turn, players, me);
    if ((st.phase !== 'active' && st.phase !== 'notice') || st.includesMe) continue;
    const flags = input.watch ? pactBreachWatch(a, { ...input.watch, me, turn, players }) : undefined;
    out.push({
      parties: st.remaining,
      source: a.source ?? 'ledger',
      agreement: a.id,
      ...(st.endsTurn !== undefined ? { endsTurn: st.endsTurn } : {}),
      ...(flags ? watched(st.remaining, flags) : {}),
    });
  }
  const pair = (x: number, y: number) => (x === y || x === me || y === me || !bound(players, x) || !bound(players, y) ? undefined : [x, y].sort(byNum));
  // #686, owner decision of 2026-12-01: a pact the game enforces is watched too, as one agreed from `from` (a card: the
  // first turn it binds; the mod's alliance, whose start is not read: the turn just resolved only) until `until`.
  const watchGame = (parties: number[], from: number, until: number | undefined): Pick<KnownPact, 'flags' | 'brokenPairs' | 'broken'> => {
    if (!input.watch) return {};
    const a: Agreement = {
      id: 'game',
      with: parties[1]!,
      parties,
      kind: 'truce',
      status: 'agreed',
      createdTurn: from,
      agreedTurn: from,
      ...(until !== undefined ? { endedTurn: until } : {}),
      terms: { scope: 'all', noticeTurns: 0 },
      history: [],
    };
    return watched(parties, pactBreachWatch(a, { ...input.watch, me, turn, players }));
  };
  for (const d of input.diplomacy ?? []) {
    const p = pair(d.players[0], d.players[1]);
    if (p && d.untilTurn > turn) out.push({ parties: p, source: 'card', untilTurn: d.untilTurn, ...watchGame(p, d.fromTurn ?? turn - 1, d.untilTurn) });
  }
  for (const m of input.mod ?? []) {
    const p = pair(m[0], m[1]);
    if (p) out.push({ parties: p, source: 'mod', ...watchGame(p, turn - 1, undefined) });
  }
  const key = (k: KnownPact) => k.parties.join(',');
  return out.sort((x, y) => (key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : x.source.localeCompare(y.source)));
}

/** #686: the pacts that still count: one every pair of which has broken does not (a pact with some pairs broken does). */
export const pactsInForce = (pacts: readonly KnownPact[]): KnownPact[] => pacts.filter((k) => !k.broken);

/** The parties of `k` that `player` is still at peace with (its broken pairs aside), ascending. */
export const peersOf = (k: KnownPact, player: number): number[] => k.parties.filter((p) => p !== player && !pairBroken(k, p, player)).sort(byNum);

/** The players `player` is at peace with by `pacts` (every other party of a pact naming it, a broken pair aside), ascending. */
export function atPeaceWith(pacts: readonly KnownPact[], player: number): number[] {
  return [...new Set(pactsInForce(pacts).filter((k) => k.parties.includes(player)).flatMap((k) => peersOf(k, player)))].sort(byNum);
}

/** Pairs of players at peace with each other by `pacts` (a broken pair aside), as `a,b` keys (a < b). */
export function pactPairs(pacts: readonly KnownPact[]): [number, number][] {
  const out = new Map<string, [number, number]>();
  for (const k of pactsInForce(pacts))
    for (let i = 0; i < k.parties.length; i++)
      for (let j = i + 1; j < k.parties.length; j++)
        if (!pairBroken(k, k.parties[i]!, k.parties[j]!)) out.set(`${k.parties[i]},${k.parties[j]}`, [k.parties[i]!, k.parties[j]!]);
  return [...out.values()].sort((x, y) => x[0] - y[0] || x[1] - y[1]);
}

/** A pact as a sentence names its source. */
export function pactLabel(k: KnownPact): string {
  switch (k.source) {
    case 'reported':
      return `a reported pact, ${k.agreement}`;
    case 'ledger':
      return `pact ${k.agreement}, which you left`;
    case 'card':
      return `a Diplomacy card${k.untilTurn !== undefined ? ` until turn ${k.untilTurn}` : ''}`;
    case 'mod':
      return 'a Diplomacy 2 alliance';
  }
}

/** One territory of mine two or more parties of one pact each have a stack beside (see {@link pactJointThreats}). */
export interface PactThreat {
  territory: number;
  pact: KnownPact;
  /** Per party with a stack beside it: its largest stack there (armies shown). */
  stacks: { player: number; from: number; armies: number }[];
}

/**
 * #680 (report only): each territory of mine on `board` beside which two or more parties of one pact each show a
 * stack (a territory of theirs with 2 armies or more, owner and armies shown) — they may strike it together. By
 * pact, then territory. Changes nothing.
 */
export function pactJointThreats(graph: MapGraph, board: BoardState, me: number, pacts: readonly KnownPact[]): PactThreat[] {
  const at = new Map(board.territories.map((t) => [t.territoryId, t]));
  const ownerOf = (id: number): number | undefined => {
    const t = at.get(id);
    return t && ownerShown(t) && t.owner.kind === 'player' ? t.owner.playerId : undefined;
  };
  const mine = board.territories.filter((t) => ownerOf(t.territoryId) === me).map((t) => t.territoryId).sort(byNum);
  const out: PactThreat[] = [];
  // #686: a broken pact is no longer a reason to expect a joint strike.
  for (const pact of pactsInForce(pacts)) {
    const parties = new Set(pact.parties);
    for (const t of mine) {
      const best = new Map<number, { player: number; from: number; armies: number }>();
      for (const n of [...neighborsOf(graph, t)].sort(byNum)) {
        const owner = ownerOf(n);
        const armies = at.get(n)?.armies;
        if (owner === undefined || !parties.has(owner) || armies === null || armies === undefined || armies < 2) continue;
        const was = best.get(owner);
        if (!was || armies > was.armies) best.set(owner, { player: owner, from: n, armies });
      }
      // #686: only parties still at peace with another party beside it strike together.
      const stacks = [...best.values()].filter((s) => [...best.keys()].some((q) => q !== s.player && !pairBroken(pact, s.player, q)));
      if (stacks.length >= 2) out.push({ territory: t, pact, stacks: stacks.sort((x, y) => x.player - y.player) });
    }
  }
  return out;
}

/** #680: the warnings warapp_plan_turn adds for {@link pactJointThreats}, one per pact (report only). */
export function pactThreatWarnings(threats: readonly PactThreat[]): string[] {
  const byPact = new Map<KnownPact, PactThreat[]>();
  for (const t of threats) byPact.set(t.pact, [...(byPact.get(t.pact) ?? []), t]);
  return [...byPact].map(([pact, ts]) => {
    const who = pact.parties.length === 2 ? `Players ${pact.parties[0]} and ${pact.parties[1]}` : `Players ${pact.parties.join(', ')}`;
    const where = ts
      .map((t) => `territory ${t.territory} (${t.stacks.map((s) => `player ${s.player} from ${s.from} with ${s.armies}`).join(', ')})`)
      .join('; ');
    return (
      `${who} are at peace (${pactLabel(pact)}), and two or more of them each have a stack beside ${ts.length === 1 ? 'a territory' : `${ts.length} territories`} ` +
      `of yours: ${where}. They may strike together (#680). Report only: the plan's orders do not change — warapp_check_plan tries their joint attack.`
    );
  });
}

/** #680: the sentence the outlook's basis gains when pacts between other players are known; `''` with none. */
export function pactsBasis(all: readonly KnownPact[]): string {
  const pacts = pactsInForce(all);
  if (!pacts.length) return '';
  const list = pacts
    .map((k) => `players ${k.parties.join(' and ')} (${pactLabel(k)}${k.brokenPairs?.length ? `; ${k.brokenPairs.map(([a, b]) => `${a} and ${b}`).join(', ')} broke with each other` : ''})`)
    .join('; ');
  return ` Known pacts between other players: ${list} — they may act together; each opponent's strength above is its own (report only, #680).`;
}
