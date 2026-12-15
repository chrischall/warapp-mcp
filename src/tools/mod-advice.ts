// What a game's mods offer this turn, beside the plan (warapp_plan_turn's `modAdvice`): the purchases and cards the mods'
// plugins think worth it (src/mod-sdk.ts `advise`), and the attacks my mod units could join. Advice only: the plan's
// `orders` hold none of it. Each comes as an order warapp_submit_turn takes, already through its own checks, or with the
// turns of saving it needs.
import { breaksLuckFree } from '../analysis/chains.js';
import type { HeadroomRow } from '../analysis/headroom.js';
import { neighborsOf, type MapGraph } from '../analysis/graph.js';
import { specialUnitStrength } from '../analysis/combat.js';
import type { Card } from '../cards.js';
import { armiesForGold, commerceRules } from '../commerce.js';
import { combatUnits, unitCombatOf, type LiveSpecialUnit, type LiveTerritory } from '../live.js';
import { modPlugin } from '../mod-host/registry.js';
import type { ModAdviceFacts, ModAdviceSite, ModPlugin } from '../mod-sdk.js';
import type { GameModSettings } from '../mod-state.js';
import type { Game, GameMap } from '../normalize.js';
import { untrustedText } from './common.js';
import { failureText, type LiveContext } from './live-context.js';
import { buildModOrders } from './mod-orders.js';
import { modSettingsOf, settingsTable } from './mod-state.js';
import { movingUnits } from './order-options.js';

/** Saving longer than this is no advice for a turn. */
const MAX_SAVE_TURNS = 8;

export const MOD_ADVICE_NOTE =
  "What the game's mods offer this turn, advice only: the plan's `orders` hold none of it, and each is weighed alone, not " +
  'with the others. `order` goes into warapp_submit_turn or warapp_check_plan `orders` as it is. One with `gold` is paid ' +
  "from the gold the plan's deploys use: cut them by what it costs. `saveTurns` is how many turns of saving everything it " +
  "takes (the mods' tax on saved gold counted); such a one is not for this turn. The mods' rules are read from their " +
  'published sources, UNVERIFIED live.';

export interface ModAdviceInput {
  game: Game;
  map: GameMap;
  graph: MapGraph;
  territories: readonly LiveTerritory[];
  /** Me, by in-game id. */
  me: number;
  myName: string;
  hand: readonly Card[];
  /** My teammates' in-game ids. */
  friends: ReadonlySet<number>;
  /** Commerce: my gold this turn, and what comes in each turn. */
  gold?: { now: number; perTurn: number };
  headroom: readonly HeadroomRow[];
  /** An opponent's estimated deploy, by GameFeed id. */
  estimateOf: (player: number) => number | undefined;
  /** The plan's moves. */
  moves: readonly { from: number; to: number; armies: number; commander?: boolean }[];
  killRates: { offensiveKillRate?: number; defensiveKillRate?: number };
}

interface AdviceRow {
  mod?: number;
  order: Record<string, unknown>;
  why: string;
  gold?: number;
  saveTurns?: number;
}

/** My units that are better off in an attack than at home. */
const fighters = (t: LiveTerritory, me: number): LiveSpecialUnit[] => {
  if (!t.specialUnits?.some((u) => u.kind === 'custom' && u.owner === me)) return [];
  try {
    return movingUnits(t, me, true).filter((u) => unitCombatOf(u) && !modPlugin(u.mod ?? 0)?.homeUnits?.some((n) => u.name?.startsWith(n)));
  } catch {
    return [];
  }
};

/** For each stack of my units: the plan's attack they can join, else the strongest territory they take alone. */
function unitMoves(a: ModAdviceInput): AdviceRow[] {
  const at = new Map(a.territories.map((t) => [t.territoryId, t]));
  return a.territories.flatMap((t) => {
    const units = t.owner === a.me ? fighters(t, a.me) : [];
    if (!units.length) return [];
    const hostile = (id: number) => {
      const x = at.get(id);
      return x !== undefined && !x.fogged && x.owner !== a.me && !a.friends.has(x.owner) && !x.wards;
    };
    const ids = units.map((u) => u.id);
    const what = units.map((u) => untrustedText(u.name ?? 'unit')).join(', ');
    const planned = a.moves.filter((m) => m.from === t.territoryId && hostile(m.to)).sort((x, y) => y.armies - x.armies)[0];
    if (planned) {
      return [
        {
          order: { kind: 'move', from: planned.from, to: planned.to, armies: planned.armies, ...(planned.commander ? { commander: true } : {}), units: ids },
          why: `${what} on territory ${t.territoryId} can join this attack of the plan (send this in place of that move)`,
        },
      ];
    }
    const alone = neighborsOf(a.graph, t.territoryId)
      .filter((n) => {
        const x = at.get(n);
        if (!x || !hostile(n) || x.armies === null || x.specialUnits?.some((u) => u.kind !== 'commander' && !unitCombatOf(u))) return false;
        const armies = x.armies + specialUnitStrength(combatUnits(x.specialUnits));
        return breaksLuckFree(0, false, { owner: x.owner, armies }, a.killRates, units.map((u) => unitCombatOf(u)!));
      })
      .sort((x, y) => (at.get(y)!.armies ?? 0) - (at.get(x)!.armies ?? 0) || x - y)[0];
    return alone === undefined
      ? []
      : [
          {
            order: { kind: 'move', from: t.territoryId, to: alone, armies: 0, units: ids },
            why: `${what} on territory ${t.territoryId} takes territory ${alone} (${at.get(alone)!.armies} armies now) without any army, if nothing more lands there`,
          },
        ];
  });
}

/** The territory in view with the most territories out of view beside it; `undefined` when none has any. */
function lookoutOf(a: ModAdviceInput): number | undefined {
  const dark = new Set(a.territories.filter((t) => t.fogged || t.armies === null).map((t) => t.territoryId));
  let best: { id: number; n: number } | undefined;
  for (const t of a.territories) {
    if (dark.has(t.territoryId)) continue;
    const n = neighborsOf(a.graph, t.territoryId).filter((x) => dark.has(x)).length;
    if (n > (best?.n ?? 0)) best = { id: t.territoryId, n };
  }
  return best?.id;
}

function sitesOf(a: ModAdviceInput): ModAdviceSite[] {
  const at = new Map(a.territories.map((t) => [t.territoryId, t]));
  const rows = new Map(a.headroom.map((r) => [r.territory, r]));
  return a.territories
    .filter((t) => t.owner === a.me)
    .map((t) => {
      const beside = neighborsOf(a.graph, t.territoryId).map((n) => at.get(n));
      const enemies = beside.filter((x) => x !== undefined && !x.fogged && x.owner > 0 && x.owner !== a.me && !a.friends.has(x.owner));
      const row = rows.get(t.territoryId);
      const deploy = row ? a.estimateOf(row.opponent) : undefined;
      return {
        id: t.territoryId,
        armies: t.armies ?? 0,
        commander: t.specialUnits?.some((u) => u.kind === 'commander' && u.owner === a.me) === true,
        interior: beside.every((x) => x?.owner === a.me),
        warded: t.wards !== undefined,
        ...(enemies.length ? { enemy: Math.max(...enemies.map((x) => (x!.armies ?? 0) + specialUnitStrength(combatUnits(x!.specialUnits)))) } : {}),
        ...(row && row.deploy !== null && deploy !== undefined && row.deploy <= deploy ? { falls: { needs: row.deploy, deploy } } : {}),
        income: row ? row.bonuses.reduce((n, b) => n + Math.max(0, b.value), 0) : 0,
      };
    });
}

/**
 * `{ modAdvice }` for a game whose mods have something to say, else `{}`; `unread` when their settings could not be read.
 * No request unless a mod of the game gives advice. Never throws for a failed read.
 */
export async function modAdviceView(ctx: Pick<LiveContext, 'rpc' | 'bundle' | 'gameFacts'>, a: ModAdviceInput): Promise<{ modAdvice?: Record<string, unknown> }> {
  const plugins = (a.game.settings?.modIds ?? []).map(modPlugin).filter((p): p is ModPlugin => p !== undefined);
  const advisers = plugins.filter((p): p is ModPlugin & { advise: NonNullable<ModPlugin['advise']> } => p.advise !== undefined);
  const rows = unitMoves(a);
  let unread: string | undefined;
  if (advisers.length) {
    let read: GameModSettings | undefined;
    try {
      read = await modSettingsOf(ctx, a.game);
      if (!read) unread = 'the mod settings arrived in a shape this server does not understand';
    } catch (e) {
      unread = failureText(e);
    }
    if (read) rows.push(...(await pluginRows(ctx, a, plugins, advisers, read)));
  }
  if (!rows.length && unread === undefined) return {};
  return { modAdvice: { suggestions: rows, ...(unread !== undefined ? { unread } : {}), note: MOD_ADVICE_NOTE } };
}

async function pluginRows(
  ctx: Pick<LiveContext, 'rpc' | 'bundle' | 'gameFacts'>,
  a: ModAdviceInput,
  plugins: readonly ModPlugin[],
  advisers: readonly (ModPlugin & { advise: NonNullable<ModPlugin['advise']> })[],
  read: GameModSettings,
): Promise<AdviceRow[]> {
  const rules = commerceRules(a.game.settings);
  const kept = (gold: number, income: number): number =>
    plugins.reduce((left, p) => {
      const table = p.keepsOf && settingsTable(read, p.id);
      return table ? p.keepsOf!(table, left, income) : left;
    }, gold);
  const turnsToSave = (price: number): number | undefined => {
    if (!a.gold) return undefined;
    let gold = a.gold.now;
    for (let turn = 0; turn <= MAX_SAVE_TURNS; turn++) {
      if (gold >= price) return turn;
      gold = kept(gold, a.gold.perTurn) + a.gold.perTurn;
    }
    return undefined;
  };
  const sites = sitesOf(a);
  const lookout = lookoutOf(a);
  const mine = a.territories.filter((t) => t.owner === a.me).flatMap((t) => t.specialUnits ?? []);
  const out: AdviceRow[] = [];
  for (const p of advisers) {
    const settings = settingsTable(read, p.id);
    if (!settings) continue;
    const facts: ModAdviceFacts = {
      settings,
      ...(a.gold ? { gold: a.gold.now } : {}),
      armiesFor: (gold) => armiesForGold(gold, rules?.armyCostMultiplier ?? 0),
      turnsToSave,
      ...(a.game.settings?.commerceRules?.cityIncome !== undefined ? { cityIncome: a.game.settings.commerceRules.cityIncome } : {}),
      sites,
      cards: (name) => {
        const type = read.cards.find((c) => c.mod === p.id && c.name === name)?.id;
        return type === undefined ? 0 : a.hand.filter((c) => c.type === type).length;
      },
      units: (name) => mine.filter((u) => u.name?.startsWith(name)).length,
      ...(lookout !== undefined ? { lookout } : {}),
    };
    const used = new Set<string>();
    for (const s of p.advise(facts)) {
      const order = { mod: p.id, action: s.action, target: s.target, ...(s.option !== undefined ? { option: s.option } : {}), ...(s.gold !== undefined ? { gold: s.gold } : {}) };
      try {
        // The submit's own checks: what it would refuse is never advised.
        const [built] = await buildModOrders(ctx, a.game, [order], { map: a.map, board: a.territories, me: a.me, myName: a.myName, hand: a.hand, used });
        if (built!.card) used.add(built!.card.id);
        out.push({ mod: p.id, order: { kind: 'mod', ...order }, why: s.why, ...(built!.gold !== undefined ? { gold: built!.gold } : {}), ...(s.saveTurns ? { saveTurns: s.saveTurns } : {}) });
      } catch {
        // Not possible in this game.
      }
    }
  }
  return out;
}
