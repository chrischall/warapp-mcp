// #722: is the rebuilt fogged view (`fogView`, src/analysis/fog-view.ts) right outside plain Foggy? On every scored game
// this server saw, each turn's board it kept (board cache, decision log, captured fog history) is compared, territory
// by territory, with the board `fogView` rebuilds from the finished game's history — as the #568 check did (124 turns,
// 17,456 visible territories, no difference) — and the differences are counted by the game's fog setting, whether a
// vision card (Reconnaissance, Spy, Surveillance) of mine was in play and on which boards it shows, team play and mods.
// Report only: nothing reads it, fogView is unchanged. Name-free: games by their place in the harness run. Pure.
import type { BoardState, TerritoryState } from '../board.js';
import type { GameSettings } from '../normalize.js';
import { ownerShown } from './plan/observe.js';

/**
 * How a territory differs: the rebuilt view shows more than was seen, less, another owner, other armies, or the armies of
 * a territory shown at the same level read on one side only (`armiesUnread`: a count the record did not read, such as a
 * territory a commander stands on in an older record — no fog question).
 */
export type FogMismatchKind = 'shownButHidden' | 'hiddenButShown' | 'owner' | 'armies' | 'armiesUnread';

const OWNER_ONLY = /owneronly|^\s*3\s*$/i;
/**
 * A territory's level by its fog level and owner (`ownerShown`'s reading), its count aside (a count may be unread where
 * nothing hides it): 2 shown whole; 1 owner only (`OwnerOnly`, `3`); 0 nothing.
 */
const tierOf = (t: TerritoryState): number => (!ownerShown(t) ? 0 : t.fogLevel !== undefined && OWNER_ONLY.test(t.fogLevel) ? 1 : 2);
const sameOwner = (a: TerritoryState['owner'], b: TerritoryState['owner']): boolean =>
  a.kind === b.kind && (a.kind !== 'player' || (b.kind === 'player' && a.playerId === b.playerId));

/**
 * One turn: `seen` (the board this server kept) against `rebuilt` (fogView of the history), over the territories on
 * both. `visible`: those `seen` shows whole. A territory shown at different levels is one difference (shown or
 * hidden); at the same level its owner, and shown whole on both, its armies are compared. Pure.
 */
export function compareFogTurn(seen: BoardState, rebuilt: BoardState): { territories: number; visible: number; diffs: { territory: number; kind: FogMismatchKind }[] } {
  const other = new Map(rebuilt.territories.map((t) => [t.territoryId, t]));
  let territories = 0;
  let visible = 0;
  const diffs: { territory: number; kind: FogMismatchKind }[] = [];
  for (const s of [...seen.territories].sort((a, b) => a.territoryId - b.territoryId)) {
    const r = other.get(s.territoryId);
    if (!r) continue;
    territories++;
    const a = tierOf(s);
    const c = tierOf(r);
    if (a === 2) visible++;
    if (c > a) diffs.push({ territory: s.territoryId, kind: 'shownButHidden' });
    else if (c < a) diffs.push({ territory: s.territoryId, kind: 'hiddenButShown' });
    else if (a > 0) {
      if (!sameOwner(s.owner, r.owner)) diffs.push({ territory: s.territoryId, kind: 'owner' });
      if (a === 2 && (s.armies === null) !== (r.armies === null)) diffs.push({ territory: s.territoryId, kind: 'armiesUnread' });
      else if (a === 2 && s.armies !== r.armies) diffs.push({ territory: s.territoryId, kind: 'armies' });
    }
  }
  return { territories, visible, diffs };
}

/** The vision cards: each shows me more than my fog. */
export const VISION_CARDS = ['Reconnaissance', 'Spy', 'Surveillance'] as const;

/**
 * A game's vision cards: `off` (none in its settings), `played` (I played one), `notPlayed` (in play, and every turn
 * seen has my card plays recorded, none a vision card), `unrecorded` (in play, some turn's card plays not recorded),
 * `unknown` (its settings did not read).
 */
export type VisionClass = 'off' | 'played' | 'notPlayed' | 'unrecorded' | 'unknown';

/** What a game is, for the buckets. */
export interface FogGameInfo {
  /** Its place in the harness run (1-based), as `counts.slow` numbers games. */
  game: number;
  /** GameFeed's fog setting, `Foggy` when absent (as fogView reads it), `unknown` with no settings read. */
  fog: string;
  vision: VisionClass;
  /** The boards (turns) a vision card of mine shows on. */
  visionTurns: number[];
  /** My vision card plays: the turn played and the card. */
  visionPlays: { turn: number; card: string }[];
  /** `team`: a teammate of mine in the game (team vision). */
  team: 'team' | 'solo';
  mods: 'none' | 'present' | 'unknown';
}

/** The boards a vision card played on `turn` shows on: the next `duration` turns (1 when the settings give none). */
export function visionWindow(turn: number, duration: number | undefined): number[] {
  return Array.from({ length: duration ?? 1 }, (_, i) => turn + 1 + i);
}

const durationOf = (settings: GameSettings, card: string): number | undefined => {
  const raw = settings.raw?.[`${card}Card`];
  const d = typeof raw === 'object' && raw !== null ? Number((raw as Record<string, unknown>).Duration) : Number.NaN;
  return Number.isInteger(d) && d >= 1 ? d : undefined;
};

/**
 * A game's buckets: its fog setting, my vision cards (`plays`: my card plays by turn played; `cardTurns`: the turns
 * whose card plays were recorded; `seenTurns`: the turns compared), team play and mods. Pure.
 */
export function fogGameInfo(input: {
  game: number;
  settings: GameSettings;
  me: number;
  players: readonly { id: number; team?: number }[];
  plays: readonly { turn: number; card: string }[];
  cardTurns: readonly number[];
  seenTurns: readonly number[];
}): FogGameInfo {
  const { settings } = input;
  const read = Object.keys(settings.raw ?? {}).length > 0;
  const fog = settings.fog ?? (read ? 'Foggy' : 'unknown');
  const inPlay = VISION_CARDS.filter((c) => settings.cards.includes(c));
  const visionPlays = input.plays.filter((p) => (VISION_CARDS as readonly string[]).includes(p.card)).map((p) => ({ turn: p.turn, card: p.card }));
  const recorded = new Set(input.cardTurns);
  const vision: VisionClass = !read
    ? 'unknown'
    : visionPlays.length
      ? 'played'
      : !inPlay.length
        ? 'off'
        : input.seenTurns.every((turn) => recorded.has(turn))
          ? 'notPlayed'
          : 'unrecorded';
  const visionTurns = [...new Set(visionPlays.flatMap((p) => visionWindow(p.turn, durationOf(settings, p.card))))].sort((a, b) => a - b);
  const mine = input.players.find((p) => p.id === input.me)?.team;
  const team = typeof mine === 'number' && mine >= 0 && input.players.some((p) => p.id !== input.me && p.team === mine) ? 'team' : 'solo';
  const mods = settings.mods === undefined ? (read ? 'none' : 'unknown') : settings.mods === 0 ? 'none' : 'present';
  return { game: input.game, fog, vision, visionTurns, visionPlays, team, mods };
}

/** One example difference: the game's place in the run, the turn, the territory id, the kind. */
export interface FogCheckExample {
  game: number;
  turn: number;
  territory: number;
  kind: FogMismatchKind;
}

/** One bucket's figures. */
export interface FogCheckBucket {
  games: number;
  turns: number;
  /** Territories compared, and of them those the seen board showed whole (by fog level). */
  territories: number;
  visible: number;
  mismatches: Record<FogMismatchKind, number>;
  examples: FogCheckExample[];
}

/** `fogViewCheck` in the harness result. */
export interface FogViewCheckResult {
  all: FogCheckBucket;
  byFog: Record<string, FogCheckBucket>;
  byVision: Partial<Record<VisionClass, FogCheckBucket>>;
  /** The turns of games with a vision card of mine played: on a board it shows on, and the rest. */
  visionEffect: { inEffect?: FogCheckBucket; outside?: FogCheckBucket };
  /** My vision card plays (game, turn played, card), the first {@link MAX_PLAYS}. */
  visionPlays: { game: number; turn: number; card: string }[];
  byTeam: Partial<Record<'team' | 'solo', FogCheckBucket>>;
  byMods: Partial<Record<'none' | 'present' | 'unknown', FogCheckBucket>>;
}

/** Examples kept per bucket. */
export const MAX_EXAMPLES = 3;
/** Vision plays listed. */
export const MAX_PLAYS = 20;

const bucket = (): FogCheckBucket => ({ games: 0, turns: 0, territories: 0, visible: 0, mismatches: { shownButHidden: 0, hiddenButShown: 0, owner: 0, armies: 0, armiesUnread: 0 }, examples: [] });

/** One turn's comparison, as it is added to a bucket. */
type TurnResult = { turn: number } & ReturnType<typeof compareFogTurn>;

function addTurns(into: FogCheckBucket, game: number, turns: readonly TurnResult[]): void {
  if (!turns.length) return;
  into.games++;
  for (const r of turns) {
    into.turns++;
    into.territories += r.territories;
    into.visible += r.visible;
    for (const d of r.diffs) {
      into.mismatches[d.kind]++;
      if (into.examples.length < MAX_EXAMPLES) into.examples.push({ game, turn: r.turn, territory: d.territory, kind: d.kind });
    }
  }
}

/** Gathers the comparison one game at a time (only the figures are kept, never a board). */
export class FogViewCheck {
  private readonly out: FogViewCheckResult = { all: bucket(), byFog: {}, byVision: {}, visionEffect: {}, visionPlays: [], byTeam: {}, byMods: {} };

  /** A game: its boards seen and the rebuilt ones, compared on every turn both have. */
  add(info: FogGameInfo, seen: readonly { turn: number; board: BoardState }[], rebuilt: readonly { turn: number; board: BoardState }[]): void {
    const other = new Map(rebuilt.map((x) => [x.turn, x.board]));
    const turns: TurnResult[] = [];
    for (const s of seen) {
      const r = other.get(s.turn);
      if (r) turns.push({ turn: s.turn, ...compareFogTurn(s.board, r) });
    }
    if (!turns.length) return;
    const o = this.out;
    addTurns(o.all, info.game, turns);
    addTurns((o.byFog[info.fog] ??= bucket()), info.game, turns);
    addTurns((o.byVision[info.vision] ??= bucket()), info.game, turns);
    addTurns((o.byTeam[info.team] ??= bucket()), info.game, turns);
    addTurns((o.byMods[info.mods] ??= bucket()), info.game, turns);
    if (info.vision === 'played') {
      const shows = new Set(info.visionTurns);
      const inEffect = turns.filter((r) => shows.has(r.turn));
      const outside = turns.filter((r) => !shows.has(r.turn));
      if (inEffect.length) addTurns((o.visionEffect.inEffect ??= bucket()), info.game, inEffect);
      if (outside.length) addTurns((o.visionEffect.outside ??= bucket()), info.game, outside);
      for (const p of info.visionPlays) if (o.visionPlays.length < MAX_PLAYS) o.visionPlays.push({ game: info.game, ...p });
    }
  }

  result(): FogViewCheckResult {
    return this.out;
  }
}
