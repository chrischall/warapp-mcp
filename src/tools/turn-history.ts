// warapp_turn_history (#570): a game turn by turn as this player saw it, beside what this server planned, sent
// and expected — read from the game's decision log (src/decision-log.ts), so an agent can plan from the turns
// before or compare an outcome with its plan. Per turn: the board seen (summary, or whole with `board: true`),
// what changed hands since the turn before among the territories in view both times, every player's visible
// orders on that turn (kept since #570, `seen`), the plan, the orders sent and whether they differ, the outcome
// next turn, cards, events, and once the game is finished its truth and accuracy. Ids and counts only (players
// by GameFeed id, territories and bonuses by id: warapp_get_map names them). Read-only; it makes no request,
// except `read_last_turn`, which reads the live board once to keep the turn just resolved first.
import { McpToolError } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { BoardState, TerritoryState } from '../board.js';
import { parseGameId } from '../client.js';
import { keptRightDirection, type AccuracySummary, type TurnAccuracy, type TurnTruth } from '../analysis/decision-truth.js';
import { readStoredMap } from '../map-store.js';
import type { GameMap } from '../normalize.js';
import { boardAt, ordersDiffer, readDecisionLog, type DecisionEntry, type DecisionLog, type GameEvent } from '../decision-log.js';
import type { SeenOrder } from '../turn-orders.js';
import { currentTurn, gameIdArg, readAnnotations, respond, untrustedDescription } from './common.js';
import { captureSeenTurn } from './decision-capture.js';
import { lookupMeta } from './hints.js';
import { readLatestBoard, type LiveContext } from './live-context.js';
import { BRIDGE_NOTE } from './live.js';
import { accountUnknown, refuse } from './write-kit.js';

/** Turns returned per call at most, and by default. */
export const MAX_HISTORY_TURNS = 20;
export const DEFAULT_HISTORY_TURNS = 5;
/**
 * #757: the compact view's size bound, in characters of the result: past it the turns page on (`next`), at least
 * one turn shown. View "full" and `board: true` ask for the bulk and are not bounded.
 */
export const COMPACT_HISTORY_BUDGET = 40_000;
/** #757: the hidden territories named per opponent and turn in the compact truth. */
export const MAX_NOTABLE_HIDDEN = 12;

/** The map read for the compact truth: each territory's neighbours, and the members of each bonus it is in. */
export interface HiddenGraph {
  neighbours: ReadonlyMap<number, readonly number[]>;
  bonusesOf: ReadonlyMap<number, readonly (readonly number[])[]>;
}

export const hiddenGraphOf = (m: GameMap): HiddenGraph => {
  const bonusesOf = new Map<number, number[][]>();
  for (const b of m.bonuses) for (const t of b.territoryIds) (bonusesOf.get(t) ?? bonusesOf.set(t, []).get(t)!).push(b.territoryIds);
  return { neighbours: new Map(m.territories.map((t) => [t.id, t.connectedTo])), bonusesOf };
};

type NotableWhy = 'border' | 'bonus' | 'stack';
const WHY_RANK: Record<NotableWhy, number> = { border: 0, bonus: 1, stack: 2 };

/**
 * #757: an opponent's `truth.hidden` (every territory my board hid, with its true armies) summarised: how many, their
 * armies, and the ones that matter, at most {@link MAX_NOTABLE_HIDDEN}: a `border` of mine, a member of a `bonus` with a
 * member mine or beside mine (both need the map), else a `stack` of at least my income (the `hiddenStacks` test);
 * in that order, then the larger stack, then the id. Pure.
 */
export function summariseHidden(
  hidden: readonly (readonly [number, number])[],
  opts: { mine: ReadonlySet<number>; myIncome: number; graph?: HiddenGraph },
): { territories: number; armies: number; notable: [number, number, NotableWhy][]; notableOmitted?: number } {
  const { mine, myIncome, graph } = opts;
  const border = (t: number) => (graph?.neighbours.get(t) ?? []).some((n) => mine.has(n));
  const nearMine = (t: number) => mine.has(t) || border(t);
  const why = (t: number, a: number): NotableWhy | undefined =>
    graph && border(t) ? 'border' : graph && (graph.bonusesOf.get(t) ?? []).some((ms) => ms.some(nearMine)) ? 'bonus' : a >= myIncome && a > 0 ? 'stack' : undefined;
  const all: [number, number, NotableWhy][] = [];
  let armies = 0;
  for (const [t, a] of hidden) {
    armies += a;
    const w = why(t, a);
    if (w) all.push([t, a, w]);
  }
  all.sort((x, y) => WHY_RANK[x[2]] - WHY_RANK[y[2]] || y[1] - x[1] || x[0] - y[0]);
  const notable = all.slice(0, MAX_NOTABLE_HIDDEN);
  return { territories: hidden.length, armies, notable, ...(all.length > notable.length ? { notableOmitted: all.length - notable.length } : {}) };
}

/** #757: a turn's truth with each opponent's `hidden` summarised ({@link summariseHidden}); the rest as kept. */
function compactTruth(truth: TurnTruth, mine: ReadonlySet<number>, myIncome: number, graph: HiddenGraph | undefined): Record<string, unknown> {
  return {
    ...truth,
    opponents: (truth.opponents ?? []).map((o) => ({
      ...o,
      hidden: summariseHidden(Array.isArray(o.hidden) ? o.hidden : [], { mine, myIncome, ...(graph ? { graph } : {}) }),
    })),
  };
}

type Owner = number | 'neutral' | null;
const ownerOf = (t: TerritoryState): Owner => (t.owner.kind === 'player' ? t.owner.playerId : t.owner.kind === 'neutral' ? 'neutral' : null);

/** A board's summary for `me`: my territories and armies, and each other player's in view. */
export function boardSummary(board: BoardState, me: number) {
  const players = new Map<number, { territories: number; armies: number; hiddenArmies: number }>();
  let neutral = 0;
  let hidden = 0;
  for (const t of board.territories) {
    const o = ownerOf(t);
    if (o === null) hidden++;
    else if (o === 'neutral') neutral++;
    else {
      const p = players.get(o) ?? { territories: 0, armies: 0, hiddenArmies: 0 };
      p.territories++;
      if (t.armies === null) p.hiddenArmies++;
      else p.armies += t.armies;
      players.set(o, p);
    }
  }
  const mine = players.get(me) ?? { territories: 0, armies: 0, hiddenArmies: 0 };
  players.delete(me);
  return {
    mine: { territories: mine.territories, armies: mine.armies },
    others: [...players]
      .sort((a, b) => a[0] - b[0])
      .map(([player, p]) => ({ player, territories: p.territories, armies: p.armies, ...(p.hiddenArmies ? { armiesHiddenOn: p.hiddenArmies } : {}) })),
    neutral,
    hidden,
  };
}

/** Territories in view on both boards that changed owner, ascending: `[territory, from, to]`. Pure. */
export function ownerChanges(before: BoardState, after: BoardState): [number, Owner, Owner][] {
  const was = new Map(before.territories.map((t) => [t.territoryId, ownerOf(t)]));
  const out: [number, Owner, Owner][] = [];
  for (const t of after.territories) {
    const now = ownerOf(t);
    const prev = was.get(t.territoryId);
    if (prev === undefined || prev === null || now === null || prev === now) continue;
    out.push([t.territoryId, prev, now]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/** A turn's visible orders grouped by player (`unknown` for none read). */
export function seenByPlayer(orders: readonly SeenOrder[]) {
  const out: Record<string, { deploys: [number, number][]; moves: { from: number; to: number; armies: number; mode?: string; percent?: true; commander?: true }[]; cards: string[]; discards: number; other: string[] }> = {};
  for (const o of orders) {
    const k = o.player === null ? 'unknown' : String(o.player);
    const p = (out[k] ??= { deploys: [], moves: [], cards: [], discards: 0, other: [] });
    if (o.kind === 'deploy') p.deploys.push([o.territoryId!, o.armies!]);
    else if (o.kind === 'move')
      p.moves.push({
        from: o.from!,
        to: o.to!,
        armies: o.armies!,
        ...(o.mode && o.mode !== 'attack-transfer' ? { mode: o.mode } : {}),
        ...(o.percent ? { percent: true as const } : {}),
        ...(o.commander ? { commander: true as const } : {}),
      });
    else if (o.kind === 'card') p.cards.push(o.card ?? 'card');
    else if (o.kind === 'discard') p.discards++;
    else p.other.push(o.cls ?? 'unknown');
  }
  return out;
}

const boardRows = (b: BoardState): [number, Owner, number | null][] =>
  [...b.territories].sort((x, y) => x.territoryId - y.territoryId).map((t) => [t.territoryId, ownerOf(t), t.armies]);

/**
 * #756: why a kept turn has no plan, most specific first. `sent-without-plan`: orders went through
 * warapp_submit_turn with no plan logged for the turn; `played-outside`: my orders are in view on the resolved
 * turn but none were sent here (entered by hand on war.app, or through another client); `seen-only`: the server
 * tracked, read or checked the turn but neither planned nor sent it; `not-seen`: it never saw the turn while it was
 * played (only the end-of-game history knows it). A turn with no plan is never a silent gap.
 */
export type UnplannedReason = 'sent-without-plan' | 'played-outside' | 'seen-only' | 'not-seen';

const UNPLANNED_WHY: Readonly<Record<UnplannedReason, string>> = {
  'sent-without-plan': 'Orders were sent through warapp_submit_turn with no plan logged for this turn (`override.by` says who chose them, when said).',
  'played-outside':
    'My orders are in view on the resolved turn, but none were planned or sent through this server: they were entered outside it (by hand on war.app, or through another client).',
  'seen-only': 'This server tracked, read or checked the turn but neither planned nor sent it: any orders of mine were entered outside it.',
  'not-seen':
    'This server neither saw, planned nor sent this turn while it was played (only the end-of-game history knows it): any orders of mine were entered outside it (by hand on war.app, or through another client).',
};

/** Why a kept turn has no plan (`undefined` when it has one). Pure. */
export function unplannedReason(e: DecisionEntry, me: number): UnplannedReason | undefined {
  if (e.decision) return undefined;
  if (e.sent) return 'sent-without-plan';
  if (e.seen?.orders.some((o) => o.player === me && o.kind !== 'other')) return 'played-outside';
  if (e.kind || e.board || e.seen || e.checks || e.chat || e.cards || e.times) return 'seen-only';
  return 'not-seen';
}

const turnKeys = (log: Pick<DecisionLog, 'turns'>) =>
  Object.keys(log.turns)
    .filter((k) => /^\d+$/.test(k))
    .map(Number)
    .sort((a, b) => a - b);

/** #756: every kept turn without a plan, ascending. Pure. */
export const unplannedTurns = (log: Pick<DecisionLog, 'turns'>): number[] => turnKeys(log).filter((t) => !log.turns[String(t)]!.decision);

/** A turn's accuracy with the right-direction grade beside the strict one, read from its readings when written before it. */
function withRightDirection(a: TurnAccuracy): TurnAccuracy {
  return a.outlook.rightDirection !== undefined ? a : { ...a, outlook: { ...a.outlook, rightDirection: keptRightDirection(a.outlook) } };
}

/**
 * The game's accuracy summary with the right-direction tally beside the strict one: a summary written before the
 * tally counts it from the turns' kept grades (compaction never drops a turn's `accuracy`).
 */
function summaryWithRightDirection(log: DecisionLog): AccuracySummary {
  const s = log.accuracySummary!;
  if (s.outlook.rightDirection !== undefined) return s;
  let rightDirection = 0;
  let wrongDirection = 0;
  for (const e of Object.values(log.turns)) {
    const d = e.accuracy ? keptRightDirection(e.accuracy.outlook) : null;
    if (d === true) rightDirection++;
    if (d === false) wrongDirection++;
  }
  return { ...s, outlook: { ...s.outlook, rightDirection, wrongDirection } };
}

/** One turn as the tool shows it. Pure. */
export function historyTurn(
  log: Pick<DecisionLog, 'turns' | 'playerId' | 'events'>,
  turn: number,
  opts: { board?: boolean; full?: boolean; graph?: HiddenGraph } = {},
): Record<string, unknown> {
  const e: DecisionEntry = log.turns[String(turn)] ?? {};
  const me = log.playerId;
  const board = e.board ? boardAt(log, turn) : undefined;
  const prevBoard = log.turns[String(turn - 1)]?.board ? boardAt(log, turn - 1) : undefined;
  const d = e.decision;
  const events = (log.events ?? []).filter((x: GameEvent) => x.turn === turn);
  const unplanned = unplannedReason(e, me);
  // #756: a plan's outcome is measured when the next turn is planned; say so when that turn was kept unplanned.
  const nextEntry = log.turns[String(turn + 1)];
  const outcomeMissing = d && !e.next && nextEntry && !nextEntry.decision ? ('next-turn-not-planned' as const) : undefined;
  return {
    turn,
    planned: !unplanned,
    ...(unplanned ? { unplanned: { reason: unplanned, why: UNPLANNED_WHY[unplanned] } } : {}),
    ...(e.kind ? { kind: e.kind } : {}),
    ...(board ? { seen: boardSummary(board, me) } : e.board ? { seen: null, boardUnreadable: true } : {}),
    ...(board && opts.board ? { board: boardRows(board) } : {}),
    ...(board && prevBoard ? { changedHands: ownerChanges(prevBoard, board) } : {}),
    ...(e.seen ? { orders: seenByPlayer(e.seen.orders), ...(e.seen.omitted ? { ordersOmitted: e.seen.omitted } : {}) } : {}),
    ...(d
      ? {
          plan: {
            goal: d.goal,
            ...(d.income !== undefined ? { income: d.income } : {}),
            deploys: d.deploys,
            moves: d.moves,
            expected: d.expected,
            conceded: d.conceded,
            ...(d.estimates ? { estimates: d.estimates } : {}),
            outlook: d.outlook,
            ...(d.outlookLean ? { outlookLean: d.outlookLean } : {}),
            ...(opts.full ? { rationale: d.rationale, warnings: d.warnings } : { warnings: d.warnings.length }),
          },
        }
      : {}),
    ...(e.sent ? { sent: e.sent, ...(d ? { differsFromPlan: ordersDiffer(d, e.sent) } : {}) } : {}),
    ...(e.override ? { override: e.override } : {}),
    ...(e.next ? { outcome: e.next } : outcomeMissing ? { outcomeMissing } : {}),
    ...(e.cards ? { cards: e.cards } : {}),
    ...(events.length ? { events } : {}),
    ...(e.truth
      ? {
          truth:
            opts.board || opts.full
              ? e.truth
              : compactTruth(
                  e.truth,
                  new Set(board ? board.territories.filter((t) => ownerOf(t) === me).map((t) => t.territoryId) : []),
                  e.accuracy?.myIncome ?? e.truth.mine?.income ?? 0,
                  opts.graph,
                ),
        }
      : {}),
    ...(e.accuracy ? { accuracy: withRightDirection(e.accuracy) } : {}),
    ...(opts.full && e.checks ? { checks: e.checks } : {}),
    ...(opts.full && e.times ? { times: e.times } : {}),
    ...(opts.full && e.firstMover !== undefined ? { firstMover: e.firstMover } : {}),
  };
}

const turnsOf = turnKeys;

export function registerTurnHistoryTool(server: McpServer, ctx: LiveContext): void {
  server.registerTool(
    'warapp_turn_history',
    {
      title: 'A war.app game turn by turn, as I saw it',
      description: untrustedDescription(
        'A war.app (Warzone) game turn by turn as you saw it, beside what this server planned, sent and expected: ' +
          'per turn, the board in view (`seen`: your territories and armies, each other player\'s in view, neutral and ' +
          'hidden counts; whole with `board: true`, rows of [territory, owner, armies], owner a GameFeed id, "neutral" or ' +
          'null when fogged), `changedHands` since the turn before (territories in view both times: [territory, from, ' +
          'to]), every player\'s visible `orders` that turn (deploys [territory, armies], moves, card plays by name, ' +
          'discards; kept from the next turn\'s board since #570, so earlier turns have none), the `plan` (goal, income, ' +
          'deploys, moves, expected income and captures, conceded borders, the per-opponent income estimates, the outlook), ' +
          'the orders `sent` and `differsFromPlan`, any `override`, the `outcome` next turn (income, gained, lost, captures ' +
          'made and missed, bonuses held), cards, game events, and once the game is finished each turn\'s `truth` and ' +
          '`accuracy` (compact: each opponent\'s hidden territories summarised — count, armies, and the ones that matter: ' +
          'my borders, members of bonuses beside mine, stacks of my income or more, as [territory, armies, why]; the whole ' +
          '[territory, armies] list with `board: true` or view "full"). Every turn says whether this server `planned` it; one it did not carries `unplanned` (`reason`: ' +
          '`sent-without-plan`, `played-outside` — my orders in view, none sent here —, `seen-only` or `not-seen` — known ' +
          'only from the end-of-game history —, and `why`), `keptTurns.unplanned` lists them, and a planned turn whose next ' +
          'turn was not planned has `outcomeMissing`. Only turns this server saw, or the end-of-game history filled, are kept. Turns `from_turn`..`to_turn` (default ' +
          `the newest ${DEFAULT_HISTORY_TURNS}, at most ${MAX_HISTORY_TURNS} per call, and compact pages sooner on a large ` +
          `map to stay readable (\`pagedBySize\`); \`next\` pages on); view "full" adds ` +
          'the plan\'s rationale and warnings, the checks run, times and the first mover. Ids only: name territories and ' +
          'bonuses with warapp_get_map, players with warapp_get_game. Attack results are not decoded: the next turn\'s board ' +
          'and `outcome` show what an attack achieved. `read_last_turn: true` first reads the live board once to keep the ' +
          `turn just resolved (game being played, your seat). ${BRIDGE_NOTE} Read-only on war.app.`,
      ),
      _meta: lookupMeta(['turn history', 'what happened last turn', 'past turns', 'replay my game', 'compare to the plan']),
      annotations: readAnnotations('War.app game turn by turn'),
      inputSchema: z.object({
        game_id: gameIdArg,
        from_turn: z.number().int().min(1).optional().describe('First turn to show (default: the newest turns).'),
        to_turn: z.number().int().min(1).optional().describe('Last turn to show (default: the newest kept).'),
        board: z.boolean().optional().describe('Include each turn\'s whole board as seen (default false: a summary).'),
        read_last_turn: z.boolean().optional().describe('First read the live board once to keep the turn just resolved (default false).'),
        view: z.enum(['compact', 'full']).optional().describe('"compact" (default) or "full" (adds rationale, warnings, checks, times, first mover).'),
      }),
    },
    async ({ game_id, from_turn, to_turn, board, read_last_turn, view }) => {
      const gameId = parseGameId(game_id);
      if (!ctx.dataDir) refuse('This server has no data directory, so no turn history is kept.', 'Nothing to read here.');
      const warnings: string[] = [];
      let me: number | undefined;
      if (read_last_turn) {
        const game = await ctx.client.getGame(gameId);
        const token = await ctx.myInviteToken().catch(() => undefined);
        if (token === undefined) throw accountUnknown(ctx, 'the last turn cannot be read');
        if (!game.players.some((p) => p.id === token))
          throw new McpToolError(`The signed-in war.app account is not a player in game ${game.id}.`, { hint: 'Check the game id with warapp_my_games.' });
        me = token;
        try {
          const { info } = await readLatestBoard(ctx, gameId);
          if (!(await captureSeenTurn(ctx, game, token, info, currentTurn(game))))
            warnings.push('The live board carried no resolved turn to keep (no turn resolved yet, or not this game\'s last one).');
        } catch (e) {
          warnings.push(`The live board could not be read (${e instanceof Error ? e.message : String(e)}): showing what is kept.`);
        }
      }
      const log = await readDecisionLog(ctx.dataDir!, gameId, me);
      if (!log)
        refuse(
          `No turn history is kept for game ${gameId}${me !== undefined ? ' for the signed-in account' : ''}.`,
          'History is kept from the turns this server sees: plan or track a turn (warapp_plan_turn, warapp_track_opponents) first.',
        );
      const kept = turnsOf(log!);
      if (!kept.length) refuse(`No turn of game ${gameId} is kept yet.`, 'Plan or track a turn first.');
      const hi = to_turn ?? kept.at(-1)!;
      const lo = from_turn ?? Math.max(1, hi - DEFAULT_HISTORY_TURNS + 1);
      const inRange = kept.filter((t) => t >= lo && t <= hi);
      const bulk = board === true || view === 'full';
      // #757: the compact truth names the hidden territories near mine from the game's stored map (pinned while the
      // log is kept, #586; any age: adjacency is all it reads). None stored: stacks of my income or more only.
      const map = !bulk && log!.mapId !== undefined && inRange.some((t) => log!.turns[String(t)]?.truth)
        ? await readStoredMap(ctx.dataDir!, log!.mapId, { maxAgeMs: Number.POSITIVE_INFINITY })
        : undefined;
      const graph = map ? hiddenGraphOf(map) : undefined;
      const head = {
        game: { id: gameId, status: log!.status },
        player: log!.playerId,
        keptTurns: { first: kept[0], last: kept.at(-1), count: kept.length, unplanned: unplannedTurns(log!) },
      };
      const tail = {
        ...(log!.accuracySummary ? { accuracySummary: summaryWithRightDirection(log!) } : {}),
        ...(warnings.length ? { warnings } : {}),
      };
      const turns: Record<string, unknown>[] = [];
      let size = JSON.stringify(head).length + JSON.stringify(tail).length + 1_000; // the untrusted envelope, `next` and `pagedBySize`
      let bySize = false;
      for (const t of inRange.slice(0, MAX_HISTORY_TURNS)) {
        const shownTurn = historyTurn(log!, t, { board: board === true, full: view === 'full', ...(graph ? { graph } : {}) });
        if (!bulk) {
          // The result is minified JSON: a turn's own length, plus its separator.
          const len = JSON.stringify(shownTurn).length + 1;
          if (turns.length && size + len > COMPACT_HISTORY_BUDGET) {
            bySize = true;
            break;
          }
          size += len;
        }
        turns.push(shownTurn);
      }
      const more = inRange.length > turns.length ? inRange[turns.length] : undefined;
      return respond(undefined, ['compact'], () => ({
        ...head,
        turns,
        ...(more !== undefined ? { next: { from_turn: more, to_turn: hi } } : {}),
        ...(bySize ? { pagedBySize: { budget: COMPACT_HISTORY_BUDGET, note: 'Fewer turns than asked, to keep the result readable: `next` pages on.' } } : {}),
        ...tail,
      }));
    },
  );
}
