// #814: valid orders from intents. A model that decides its own turn says what it wants — take a territory, hold a
// border, strike a stack, move armies, deploy — and this turns it into the deploys and moves warapp_submit_turn
// accepts, by the rules the planner already keeps:
//
// - a `take` is sized at this game's kill rates, luck and rounding (`armiesForChance` at the turn brief's capture
//   chance — certain without luck, LUCK_WIN_CHANCE with it — as `freeCaptures` sizes it), a `strike` the same against
//   the defenders plus the owner's whole deploy estimate (the attack lands even if the owner deploys there first);
// - its source is the stack beside it with the most armies free to move (or the one named), and the shortfall is
//   deployed there, within the income and, under Local Deployment, within the pools (`deployPools` / `chargeDeploys`:
//   a held bonus's armies land only inside it);
// - one army stays behind as the guard (when the game keeps one), and a `hold` keeps what it needs standing;
// - without Multi-Attack, armies that moved in this turn never move on (the source's own armies and deploys only);
//   under Multi-Attack a transfer's armies may move on from where they land;
// - the moves are put in the order to send them (`scheduleMoves`: transfers first, captures that land even if the
//   owner deploys there, filler neutrals, attacks into stacks last; a move out of a territory after the moves into
//   it), and the `late` territories' moves after everything;
// - two intents on one source and target are one order carrying both (#829: war.app refuses a pair listed twice);
// - under No-Split a territory sends one order, sized for its whole stack once every deploy has landed (war.app moves
//   it all), and a hold on it and an order out of it are never both ordered: the later one is refused (#829);
// - every army of the income is deployed: what the intents leave goes inside each pool, then where asked.
//
// An intent that cannot be ordered in full is not ordered at all (no partial attack, no deploy spent on it) and is
// reported in `unfunded` with what it needs, what it could have and the shortfall; the one exception is a `deploy`,
// which places the part the income or its Local Deployment pool allows (`deploy` on its row, #829). Pure and
// deterministic (ties on ascending ids); no planner decision reads it.

import type { BoardState, TerritoryState } from '../board.js';
import { armiesForChance, specialUnitStrength, winChance } from './combat.js';
import type { MapGraph } from './graph.js';
import { neighborsOf } from './graph.js';
import { chargeDeploys, deployPools, type DeployPools } from './local-deploy.js';
import { MoveSlot, scheduleMoves } from './schedule.js';
import { captureChance, combatOf, holdAgainst, type BriefSettings } from './turn-brief.js';

export type BuildIntent =
  | { kind: 'deploy'; territory: number; armies: number }
  | { kind: 'take'; territory: number; armies?: number; winChance?: number; from?: number }
  | { kind: 'strike'; territory: number; winChance?: number; from?: number }
  | { kind: 'hold'; territory: number; against?: 'stacks' | 'deploy' | number }
  | { kind: 'move'; from: number; to: number; armies: number | 'all' };

export interface BuildSettings extends BriefSettings {
  localDeployments?: boolean;
  noSplit?: boolean;
}

export interface BuildInput {
  graph: MapGraph;
  /** The start-of-turn board (GameFeed ids). */
  board: BoardState;
  me: number;
  friends?: ReadonlySet<number>;
  /** Everything to deploy this turn, the card armies played included. */
  income: number;
  /** Each opponent's deploy estimate. */
  estimateOf: (player: number) => number | undefined;
  settings?: BuildSettings;
  /** Funded in this order (the caller's priority). */
  intents: readonly BuildIntent[];
  /** Territories whose moves go after every other move (moves into them, or out of them). */
  late?: readonly number[];
  /** Where armies no intent used are deployed (after each Local Deployment pool's own). */
  leftover?: number;
}

export type BuildRefusal =
  | 'unknown-territory'
  | 'mine'
  | 'not-mine'
  | 'teammate'
  | 'not-enemy'
  | 'fogged'
  | 'not-adjacent'
  | 'no-source'
  | 'no-split'
  | 'nothing-to-move'
  | 'cannot-win'
  | 'income'
  | 'local-deployment';

export interface BuildRow {
  intent: number;
  kind: BuildIntent['kind'];
  territory: number;
  status: 'ok' | 'unfunded';
  from?: number;
  /** Armies sent (a move), or what must stand (a hold). */
  armies?: number;
  /** Armies deployed for it. */
  deploy?: number;
  /** A capture's chance at the armies sent (the defenders it was sized for). */
  winChance?: number;
  /** What it needs: attackers (take, strike, move), defenders (hold), armies (deploy). */
  need?: number;
  /** The most it could have: free armies at the source (or standing, for a hold) plus what could still be deployed there. */
  have?: number;
  short?: number;
  reason?: BuildRefusal;
  /** A hold beside armies the board hides: judged on what is seen. */
  hidden?: true;
  /**
   * #829: sent in the order of this earlier intent (same source and target): war.app refuses a pair listed twice, so
   * the two are one order carrying both armies (`armies` here is this intent's share).
   */
  mergedWith?: number;
}

/**
 * #842 item 4: each `hold` intent's state, in intent order: `holds` (it stands already: no deploy, no order), `funded`
 * (`deploy` armies placed on it) or `unfunded` (the reason is in `unfunded`). A hold makes no move, so without this a
 * hold that stands already leaves no trace in the orders.
 */
export function holdStates(rows: readonly BuildRow[]): { intent: number; territory: number; state: 'holds' | 'funded' | 'unfunded'; deploy?: number }[] {
  return rows
    .filter((r) => r.kind === 'hold')
    .sort((a, b) => a.intent - b.intent)
    .map((r) =>
      r.status !== 'ok'
        ? { intent: r.intent, territory: r.territory, state: 'unfunded' as const }
        : r.deploy
          ? { intent: r.intent, territory: r.territory, state: 'funded' as const, deploy: r.deploy }
          : { intent: r.intent, territory: r.territory, state: 'holds' as const },
    );
}

export interface BuildMove {
  from: number;
  to: number;
  armies: number;
}

export interface BuildResult {
  deploys: { territory: number; armies: number }[];
  moves: BuildMove[];
  rows: BuildRow[];
  unfunded: BuildRow[];
  /** Armies no intent used, by where they were deployed. */
  leftover: { territory: number; armies: number }[];
}

interface Pending extends BuildMove {
  kind: 'attack' | 'transfer';
  slot: MoveSlot;
  /** The intent that opened the order, and its row (No-Split resizes both). */
  intent: number;
  row: BuildRow;
  /**
   * #837 item 2: every row in the order (the opening one first, then each merged into it) with the defenders it was
   * sized for, when it is a capture: each reports the whole order's chance, read again after a merge or a No-Split resize.
   */
  chances: { row: BuildRow; sizedFor: number }[];
}

/** Each capture row of an order reports the chance of the order as sent (`armies`), against what it was sized for. */
const rechance = (p: Pending, combat: Parameters<typeof winChance>[2]) => {
  for (const c of p.chances) c.row.winChance = winChance(p.armies, c.sizedFor, combat);
};

/** After every other slot: the `late` moves. */
const LATE_SLOT = (MoveSlot.Last + 1) as MoveSlot;

export function buildOrders(input: BuildInput): BuildResult {
  const { graph, board, me, income } = input;
  const settings = input.settings ?? {};
  const combat = combatOf(settings);
  const chance = captureChance(settings);
  const guard = settings.oneArmyStandsGuard === false ? 0 : 1;
  const at = new Map(board.territories.map((t) => [t.territoryId, t]));
  const isMine = (t: TerritoryState | undefined) => t?.owner.kind === 'player' && t.owner.playerId === me;
  const isFriend = (t: TerritoryState | undefined) => t?.owner.kind === 'player' && (input.friends?.has(t.owner.playerId) ?? false);
  const isEnemy = (t: TerritoryState | undefined) => t?.owner.kind === 'player' && !isMine(t) && !isFriend(t);
  const mineAtStart = new Set(board.territories.filter(isMine).map((t) => t.territoryId));

  const deployed = new Map<number, number>();
  const sent = new Map<number, number>();
  const reserved = new Map<number, number>();
  /** Multi-Attack only: armies transferred in earlier, free to move on. */
  const inflow = new Map<number, number>();
  const movedFrom = new Set<number>();
  const pending: Pending[] = [];
  const rows: BuildRow[] = [];
  let total = 0;

  const pools: DeployPools | undefined = settings.localDeployments ? deployPools(graph, mineAtStart, income) : undefined;
  const fits = (t: number, n: number): boolean => {
    if (total + n > income) return false;
    if (!pools) return true;
    const trial = new Map(deployed);
    trial.set(t, (trial.get(t) ?? 0) + n);
    return chargeDeploys(pools, trial).anywhereUsed <= pools.anywhere;
  };
  /** The most of `n` that can still be deployed on `t` (the pools make it monotone). */
  const deployable = (t: number, n: number): number => {
    if (!mineAtStart.has(t) || n <= 0) return 0;
    if (fits(t, n)) return n;
    let lo = 0;
    let hi = n;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (fits(t, mid)) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  const deploy = (t: number, n: number) => {
    if (n <= 0) return;
    deployed.set(t, (deployed.get(t) ?? 0) + n);
    total += n;
  };
  /** What still stands on a territory of mine once the moves out so far have left. */
  const standing = (t: number) => (mineAtStart.has(t) ? (at.get(t)?.armies ?? 0) : 0) + (deployed.get(t) ?? 0) - (sent.get(t) ?? 0);
  /** Armies free to move from `t`: its own and its deploys, less what already left and what must stay. */
  const free = (t: number) => Math.max(0, standing(t) - Math.max(guard, reserved.get(t) ?? 0)) + (settings.multiAttack ? (inflow.get(t) ?? 0) : 0);
  const canSource = (t: number) => mineAtStart.has(t) || (settings.multiAttack === true && (inflow.get(t) ?? 0) > 0);
  /** Why the income could not cover `short` more on `t`: the pools when the plain income would have. */
  const shortReason = (short: number): BuildRefusal => (pools && total + short <= income ? 'local-deployment' : 'income');

  const refuse = (i: number, kind: BuildIntent['kind'], territory: number, reason: BuildRefusal, extra: Partial<BuildRow> = {}) =>
    rows.push({ intent: i, kind, territory, status: 'unfunded', reason, ...extra });

  /** Send `need` from `src` to `to`, deploying the shortfall there; false (and a row) when it cannot be funded. */
  const send = (i: number, kind: BuildIntent['kind'], src: number, to: number, need: number, row: Partial<BuildRow>, sizedFor?: number): boolean => {
    const own = free(src);
    const short = Math.max(0, need - own);
    const can = deployable(src, short);
    if (can < short) {
      refuse(i, kind, to, shortReason(short), { ...row, from: src, need, have: own + can, short: short - can });
      return false;
    }
    deploy(src, short);
    // Multi-Attack: what moved in is spent first (it may move on), then the territory's own armies.
    const fromInflow = settings.multiAttack ? Math.min(inflow.get(src) ?? 0, need) : 0;
    if (fromInflow) inflow.set(src, (inflow.get(src) ?? 0) - fromInflow);
    sent.set(src, (sent.get(src) ?? 0) + need - fromInflow);
    movedFrom.add(src);
    const target = at.get(to);
    const transfer = isMine(target) || isFriend(target);
    if (transfer && settings.multiAttack && isMine(target)) inflow.set(to, (inflow.get(to) ?? 0) + need);
    const slot = transfer
      ? MoveSlot.Early
      : kind === 'strike'
        ? MoveSlot.Sure
        : target?.owner.kind === 'neutral'
          ? MoveSlot.Filler
          : MoveSlot.Last;
    // #829: a second intent on the same source and target joins the first's order (war.app refuses a pair listed
    // twice). Both are attacks or both transfers (the start-of-turn owner decides), so the sum keeps the meaning.
    const same = pending.find((p) => p.from === src && p.to === to);
    if (same) {
      same.armies += need;
      const joined: BuildRow = { intent: i, kind, territory: to, status: 'ok', from: src, armies: need, ...(short ? { deploy: short } : {}), ...row, mergedWith: same.intent };
      if (sizedFor !== undefined) same.chances.push({ row: joined, sizedFor });
      rechance(same, combat);
      rows.push(joined);
      return true;
    }
    const made: BuildRow = { intent: i, kind, territory: to, status: 'ok', from: src, armies: need, ...(short ? { deploy: short } : {}), ...row };
    pending.push({ from: src, to, armies: need, kind: transfer ? 'transfer' : 'attack', slot, intent: i, row: made, chances: sizedFor !== undefined ? [{ row: made, sizedFor }] : [] });
    rows.push(made);
    return true;
  };

  /** The best source beside `to`: the named one, else the stack with the most free armies (ties: lower id). */
  const sourceFor = (to: number, named: number | undefined): { src?: number; reason?: BuildRefusal } => {
    // No-Split (#829): an order carries the whole stack, so a territory that sent one, or must stand as a hold, sends no other.
    const splitBlocked = (s: number) => settings.noSplit === true && (movedFrom.has(s) || (reserved.get(s) ?? 0) > 0);
    const ok = (s: number) => canSource(s) && !splitBlocked(s);
    if (named !== undefined) {
      if (!canSource(named)) return { reason: 'not-mine' };
      if (!neighborsOf(graph, named).includes(to)) return { reason: 'not-adjacent' };
      if (splitBlocked(named)) return { reason: 'no-split' };
      return { src: named };
    }
    const beside = neighborsOf(graph, to).filter(canSource);
    const usable = beside.filter(ok).sort((a, b) => free(b) - free(a) || a - b);
    if (usable.length) return { src: usable[0]! };
    return { reason: beside.length ? 'no-split' : 'no-source' };
  };

  // Explicit deploys first: they are what the caller fixed.
  const order = input.intents.map((intent, i) => ({ intent, i }));
  order.sort((a, b) => Number(b.intent.kind === 'deploy') - Number(a.intent.kind === 'deploy') || a.i - b.i);

  for (const { intent, i } of order) {
    if (intent.kind === 'deploy') {
      const t = intent.territory;
      if (!at.has(t)) refuse(i, 'deploy', t, 'unknown-territory');
      else if (!mineAtStart.has(t)) refuse(i, 'deploy', t, 'not-mine');
      else {
        const can = deployable(t, intent.armies);
        if (can < intent.armies) {
          // #829: what the income (or the pool) allows is placed here and the rest reported, rather than all of it
          // going to the leftover.
          const reason = shortReason(intent.armies);
          deploy(t, can);
          refuse(i, 'deploy', t, reason, { need: intent.armies, have: can, short: intent.armies - can, ...(can ? { deploy: can } : {}) });
        } else {
          deploy(t, intent.armies);
          rows.push({ intent: i, kind: 'deploy', territory: t, status: 'ok', deploy: intent.armies });
        }
      }
      continue;
    }
    if (intent.kind === 'hold') {
      const t = intent.territory;
      const here = at.get(t);
      if (!here) {
        refuse(i, 'hold', t, 'unknown-territory');
        continue;
      }
      if (!mineAtStart.has(t)) {
        refuse(i, 'hold', t, 'not-mine');
        continue;
      }
      // No-Split (#829): an order out of it takes the whole stack, its deploys too: nothing can stand there.
      if (settings.noSplit && movedFrom.has(t)) {
        refuse(i, 'hold', t, 'no-split');
        continue;
      }
      const against = intent.against ?? 'deploy';
      let attackers: number;
      let hidden = false;
      if (typeof against === 'number') attackers = against;
      else {
        const byOpponent = new Map<number, number>();
        for (const n of neighborsOf(graph, t)) {
          const x = at.get(n);
          if (!x) continue;
          if (x.armies === null && (x.owner.kind === 'unknown' || isEnemy(x))) hidden = true;
          if (!isEnemy(x) || x.owner.kind !== 'player') continue;
          const p = x.owner.playerId;
          const movable = x.armies === null ? 0 : Math.max(0, x.armies - guard) + specialUnitStrength(x.specialUnits);
          byOpponent.set(p, (byOpponent.get(p) ?? 0) + movable);
        }
        attackers = Math.max(
          0,
          ...[...byOpponent].map(([p, stacks]) => stacks + (against === 'deploy' ? Math.max(0, input.estimateOf(p) ?? 0) : 0)),
        );
      }
      const d = holdAgainst(attackers, settings);
      if (d === null) {
        refuse(i, 'hold', t, 'cannot-win', { ...(hidden ? { hidden: true as const } : {}) });
        continue;
      }
      const need = Math.max(0, d - specialUnitStrength(here.specialUnits));
      const now = standing(t);
      const short = Math.max(0, need - now);
      const can = deployable(t, short);
      if (can < short) {
        refuse(i, 'hold', t, shortReason(short), { need, have: now + can, short: short - can, ...(hidden ? { hidden: true as const } : {}) });
        continue;
      }
      // Reserved only once funded (#824): a refused hold leaves its armies free for later intents.
      reserved.set(t, Math.max(reserved.get(t) ?? 0, need));
      deploy(t, short);
      rows.push({ intent: i, kind: 'hold', territory: t, status: 'ok', armies: need, ...(short ? { deploy: short } : {}), need, ...(hidden ? { hidden: true as const } : {}) });
      continue;
    }
    if (intent.kind === 'move') {
      const { from, to } = intent;
      if (!at.has(from) || !at.has(to)) {
        refuse(i, 'move', to, 'unknown-territory', { from });
        continue;
      }
      const s = sourceFor(to, from);
      if (s.src === undefined) {
        refuse(i, 'move', to, s.reason!, { from });
        continue;
      }
      const armies = intent.armies === 'all' ? free(from) : intent.armies;
      if (armies <= 0) {
        refuse(i, 'move', to, 'nothing-to-move', { from, need: 0, have: 0 });
        continue;
      }
      const target = at.get(to)!;
      const capture = !isMine(target) && !isFriend(target) && target.armies !== null;
      const defenders = capture ? target.armies! + specialUnitStrength(target.specialUnits) : 0;
      send(i, 'move', from, to, armies, capture ? { winChance: winChance(armies, defenders, combat) } : {}, capture ? defenders : undefined);
      continue;
    }
    // take / strike
    const to = intent.territory;
    const target = at.get(to);
    const kind = intent.kind;
    if (!target) refuse(i, kind, to, 'unknown-territory');
    else if (isMine(target)) refuse(i, kind, to, 'mine');
    else if (isFriend(target)) refuse(i, kind, to, 'teammate');
    else if (kind === 'strike' && !isEnemy(target)) refuse(i, kind, to, 'not-enemy');
    else if (target.armies === null && !(kind === 'take' && intent.armies !== undefined)) refuse(i, kind, to, 'fogged');
    else {
      const s = sourceFor(to, intent.from);
      if (s.src === undefined) {
        refuse(i, kind, to, s.reason!);
        continue;
      }
      const defenders = (target.armies ?? 0) + specialUnitStrength(target.specialUnits);
      const owner = target.owner.kind === 'player' ? target.owner.playerId : undefined;
      const sizedFor = kind === 'strike' && owner !== undefined ? defenders + Math.max(0, input.estimateOf(owner) ?? 0) : defenders;
      const need = kind === 'take' && intent.armies !== undefined ? intent.armies : armiesForChance(sizedFor, intent.winChance ?? chance, combat);
      if (need === null) {
        refuse(i, kind, to, 'cannot-win', { from: s.src });
        continue;
      }
      send(i, kind, s.src, to, need, target.armies === null ? {} : { winChance: winChance(need, sizedFor, combat) }, target.armies === null ? undefined : sizedFor);
    }
  }

  // Every army of the income is deployed: each pool's rest inside its bonus, then the free rest where asked.
  const leftover = new Map<number, number>();
  const place = (t: number, n: number) => {
    const can = deployable(t, n);
    deploy(t, can);
    if (can) leftover.set(t, (leftover.get(t) ?? 0) + can);
    return can;
  };
  const enemyBeside = (t: number) => neighborsOf(graph, t).some((n) => isEnemy(at.get(n)));
  const preferred = (cands: number[]): number[] =>
    [...cands].sort(
      (a, b) =>
        (deployed.get(b) ?? 0) - (deployed.get(a) ?? 0) ||
        Number(enemyBeside(b)) - Number(enemyBeside(a)) ||
        (at.get(b)?.armies ?? 0) - (at.get(a)?.armies ?? 0) ||
        a - b,
    );
  if (pools) {
    for (const p of pools.bonuses) {
      const used = chargeDeploys(pools, deployed).used.get(p.bonusId) ?? 0;
      let room = p.value - used;
      for (const t of preferred(p.territoryIds.filter((x) => mineAtStart.has(x)))) {
        if (room <= 0) break;
        room -= place(t, room);
      }
    }
  }
  if (total < income) {
    const cands = input.leftover !== undefined && mineAtStart.has(input.leftover) ? [input.leftover] : [];
    for (const t of [...cands, ...preferred([...mineAtStart])]) {
      if (total >= income) break;
      place(t, income - total);
    }
  }

  // No-Split (#829): war.app sends the whole stack, whatever the order says, so each order carries what stands on its
  // source once every deploy (the leftover's included) has landed, less the guard. A source entered earlier under
  // Multi-Attack is left as sized: what moves on there is an attack's survivors.
  if (settings.noSplit) {
    for (const p of pending) {
      if (!mineAtStart.has(p.from)) continue;
      const whole = Math.max(p.armies, (at.get(p.from)?.armies ?? 0) + (deployed.get(p.from) ?? 0) - guard);
      if (whole === p.armies) continue;
      p.armies = whole;
      p.row.armies = whole;
      rechance(p, combat);
    }
  }

  const late = new Set(input.late ?? []);
  const ordered = scheduleMoves(pending, (m) => (late.has(m.to) || late.has(m.from) ? LATE_SLOT : m.slot));
  return {
    deploys: [...deployed].filter(([, n]) => n > 0).map(([territory, armies]) => ({ territory, armies })),
    moves: ordered.map(({ from, to, armies }) => ({ from, to, armies })),
    rows: rows.sort((a, b) => a.intent - b.intent),
    unfunded: rows.filter((r) => r.status === 'unfunded'),
    leftover: [...leftover].map(([territory, armies]) => ({ territory, armies })),
  };
}

