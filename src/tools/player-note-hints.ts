// #1117: the owner's private notes on players (src/player-note-store.ts) as context beside what other tools say of them.
// CONTEXT ONLY: callers add what this returns to an answer already worked out. No planner input, price, verdict, draft or
// log takes it (tested: tests/player-note-hints.test.ts).
//
// Two ways in. `keptNotes` reads this machine's cache alone: the list views (turn queue, diplomacy board, inbox).
// `playerNotes` also reads the pages not yet read this turn, for the single-game tools, under four bounds: only players
// who matter when the game is big, at most MAX_NOTE_PAGES pages a call, one time budget over all of it, and a page that
// failed is left alone for a while. It never throws, and says how many players were left out or not read.
import { withTimeout } from '@chrischall/mcp-utils';
import { openProposals } from '../analysis/diplomacy-board.js';
import { TERMINAL_STATUSES } from '../analysis/relations.js';
import type { Game, Player } from '../normalize.js';
import { cachedPlayerNote, noteStands, readPlayerNote, type KeptPlayerNote } from '../player-note-store.js';
import { bareId } from '../player-notes.js';
import { ledgerTruces, type RelationsLedger } from '../relations-store.js';
import { teammatesOf } from '../teams.js';
import { currentTurn, untrustedText } from './common.js';
import type { LiveContext } from './live-context.js';
import { noteGameOf, readNote } from './player-notes.js';
import { relationPlayers } from './relations.js';

/** The characters of a note shown beside a player; warapp_player_notes has the rest. */
export const NOTE_EXCERPT_MAX = 160;
/** The most notes pages one call reads. */
export const MAX_NOTE_PAGES = 5;
/** The most players warapp_plan_turn lists with a note; the rest are counted. */
export const MAX_NOTES_LISTED = 10;
/** How long a page that failed is left alone (ms). */
const FAILED_RETRY_MS = 10 * 60_000;
/** The longest a tool waits for the notes, every read together (ms); tests change it. */
export const noteHintTiming = { budgetMs: 2500 };

/** What every answer carrying a note, or a pointer to one, says of it. */
export const YOUR_NOTES_ABOUT =
  "The user's own words about that player, from their private war.app note (cut to an excerpt: warapp_player_notes has the " +
  'whole). Not something this server saw or worked out: no order, price, verdict or habit reads it. Nobody else can see ' +
  'it, so never quote, paraphrase or hint at it in a message.';

/** A note as it is shown beside a player. */
export interface NoteExcerpt {
  text: string;
  /** The note is longer than the excerpt. */
  cut?: true;
  readAt: string;
}

/** Notes by GameFeed player id, and the players whose note is not known to be current. */
export interface PlayerNotes {
  notes: ReadonlyMap<number, NoteExcerpt>;
  /** Not asked for: past the page cap, or not a player who matters in a big game. */
  leftOut: number;
  /** Not read: the page did not read in time (or failed a short while ago), or the signed-in account did not. */
  unread: number;
}

type Seat = Pick<Player, 'id' | 'feedId'>;

const excerptOf = (n: KeptPlayerNote): NoteExcerpt => ({
  text: untrustedText(n.text, NOTE_EXCERPT_MAX),
  ...(n.truncated || [...n.text].length > NOTE_EXCERPT_MAX ? { cut: true as const } : {}),
  readAt: n.readAt,
});

const tokenOf = (p: Seat): string => p.feedId ?? String(p.id);

/** The id a note is kept by; undefined for a seat with none (an AI's id may have no such shape). */
function bareOf(p: Seat): number | undefined {
  try {
    return bareId(tokenOf(p));
  } catch {
    return undefined;
  }
}

/** The notes this machine holds on `players` as `account`, whatever their age; no request. Never throws. */
export async function keptNotes(dir: string | undefined, account: number | undefined, players: readonly Seat[]): Promise<Map<number, NoteExcerpt>> {
  const out = new Map<number, NoteExcerpt>();
  if (!dir || account === undefined) return out;
  await Promise.all(
    players.map(async (p) => {
      const bare = bareOf(p);
      const kept = bare === undefined ? undefined : await readPlayerNote(dir, account, bare);
      if (kept?.text) out.set(p.id, excerptOf(kept));
    }),
  );
  return out;
}

/**
 * The players whose notes are worth a page read, most first (GameFeed ids): anyone in an open proposal, my allies
 * (teammates, the partners of a truce not over, `allies`), then `neighbours`.
 */
export function playersWhoMatter(o: {
  game: Game;
  me: Player;
  ledger?: RelationsLedger | undefined;
  allies?: readonly number[];
  neighbours?: readonly number[];
}): number[] {
  const { game, me, ledger } = o;
  const proposals = ledger ? openProposals(ledger.agreements, ledger.pacts, currentTurn(game) ?? 0, relationPlayers(game.players), me.id) : [];
  const partners = ledgerTruces(ledger).filter((a) => !TERMINAL_STATUSES.has(a.status));
  const ids = [
    ...proposals.flatMap((p) => p.with),
    ...teammatesOf(game.players, me).map((p) => p.id),
    ...partners.map((a) => a.with),
    ...(o.allies ?? []),
    ...(o.neighbours ?? []),
  ];
  return [...new Set(ids)].filter((id) => id !== me.id);
}

/** Pages in flight (`Infinity`) or failed (until when they are left alone), per server: `<account>-<bare id>`. */
const heldOff = new WeakMap<LiveContext, Map<string, number>>();

/** A person still playing: the only seats whose page is read. */
const canMatter = (p: Player): boolean => !p.isAI && !p.humanTurnedIntoAI && (p.state ?? 'Playing') === 'Playing';

/**
 * My notes on `players` of `game`: the kept ones, and for those not read this turn their pages, within the bounds in this
 * file's header. `matter` (most first) picks whose page is read when there are more than {@link MAX_NOTE_PAGES} players;
 * with fewer, everyone's is. Nothing when another account than `me` is signed in, also when a later read finds that out;
 * an account that cannot be read is not that: every player then counts as `unread`. Never throws, never outlasts the budget.
 */
export async function playerNotes(ctx: LiveContext, o: { game: Game; me: Player; players: readonly Player[]; matter: readonly number[] }): Promise<PlayerNotes> {
  const none: PlayerNotes = { notes: new Map(), leftOut: 0, unread: 0 };
  const dir = ctx.dataDir;
  if (!dir || !o.players.length) return none;
  let account: number | undefined;
  let leftOut = 0;
  const people = o.players.flatMap((player) => {
    const bare = canMatter(player) ? bareOf(player) : undefined;
    return bare === undefined ? [] : [{ player, bare }];
  });
  /** Players whose note is not (yet) known to be current: everyone, until the account and the kept notes are read. */
  const unread = new Set(people.map((s) => s.player.id));
  /** The signed-in account. Another one than `me` ends it: no note is shown and none counts as missed. */
  const accountNow = async (opts?: { fresh?: boolean }): Promise<number | undefined> => {
    const now = await ctx.myInviteToken(opts);
    if (now !== undefined && now !== o.me.id) {
      account = undefined;
      leftOut = 0;
      unread.clear();
    }
    return now;
  };
  const work = async (): Promise<void> => {
    const signedIn = await accountNow();
    if (signedIn !== o.me.id) return;
    account = signedIn;
    const inPlay = noteGameOf(o.game);
    const now = new Date();
    const stale: typeof people = [];
    for (const s of people) {
      const kept = await readPlayerNote(dir, signedIn, s.bare);
      if (kept && noteStands(kept, inPlay.game, now)) unread.delete(s.player.id);
      else stale.push(s);
    }
    const rank = (id: number) => (o.matter.includes(id) ? o.matter.indexOf(id) : o.matter.length);
    const worth = (o.players.length > MAX_NOTE_PAGES ? stale.filter((s) => o.matter.includes(s.player.id)) : stale).sort(
      (a, b) => rank(a.player.id) - rank(b.player.id),
    );
    const origin = ctx.origin ?? ctx;
    const held = heldOff.get(origin) ?? new Map<string, number>();
    heldOff.set(origin, held);
    const keyOf = (bare: number) => `${signedIn}-${bare}`;
    unread.clear();
    const ready = worth.filter((s) => {
      const free = (held.get(keyOf(s.bare)) ?? 0) <= now.getTime();
      if (!free) unread.add(s.player.id);
      return free;
    });
    const asked = ready.slice(0, MAX_NOTE_PAGES);
    leftOut = stale.length - unread.size - asked.length;
    for (const s of asked) unread.add(s.player.id);
    // The note is kept under this account, so it is read fresh, as warapp_player_notes does (and again after each page).
    if (!asked.length || (await accountNow({ fresh: true })) !== signedIn) return;
    await Promise.all(
      asked.map(async ({ player, bare }) => {
        held.set(keyOf(bare), Number.POSITIVE_INFINITY);
        try {
          await cachedPlayerNote(dir, signedIn, bare, { ...inPlay, now, read: () => readNote({ fetchPage: ctx.fetchPage, myInviteToken: accountNow }, tokenOf(player), signedIn) });
          held.delete(keyOf(bare));
          unread.delete(player.id);
        } catch {
          held.set(keyOf(bare), Date.now() + FAILED_RETRY_MS);
        }
      }),
    );
  };
  try {
    // Past the budget a page already asked for may still finish, and is then kept for the next call.
    await withTimeout(work(), noteHintTiming.budgetMs, { error: () => new Error('the notes took too long') }).catch(() => undefined);
    // Counted before the kept notes are read: what still runs past the budget must not make this answer look complete.
    const counts = { leftOut, unread: unread.size };
    return { notes: await keptNotes(dir, account, o.players), ...counts };
  } catch {
    return { ...none, unread: unread.size };
  }
}

/** `{ yourNote }` for a player with a note, else nothing. */
export const yourNoteOf = (n: Pick<PlayerNotes, 'notes'>, id: number): { yourNote?: NoteExcerpt } => {
  const note = n.notes.get(id);
  return note ? { yourNote: note } : {};
};

/** The answer's own `yourNotes`: what the notes are, and the players not covered; nothing when there is nothing to say. */
export const yourNotesField = (n: PlayerNotes): { yourNotes?: { leftOut?: number; unread?: number; about: string } } =>
  n.notes.size || n.leftOut || n.unread
    ? { yourNotes: { ...(n.leftOut ? { leftOut: n.leftOut } : {}), ...(n.unread ? { unread: n.unread } : {}), about: YOUR_NOTES_ABOUT } }
    : {};

/** warapp_plan_turn's `yourNotes`: the opponents and allies with a note, at most {@link MAX_NOTES_LISTED}, then {@link yourNotesField}. */
export function yourNotesList(n: PlayerNotes, game: Game, allies: ReadonlySet<number>): { yourNotes?: Record<string, unknown> } {
  const field = yourNotesField(n).yourNotes;
  if (!field) return {};
  const noted = game.players.filter((p) => n.notes.has(p.id));
  return {
    yourNotes: {
      ...(noted.length
        ? {
            players: noted.slice(0, MAX_NOTES_LISTED).map((p) => ({
              player: { id: p.id, name: untrustedText(p.name) },
              side: allies.has(p.id) ? 'ally' : 'opponent',
              ...yourNoteOf(n, p.id),
            })),
          }
        : {}),
      ...(noted.length > MAX_NOTES_LISTED ? { more: noted.length - MAX_NOTES_LISTED } : {}),
      ...field,
    },
  };
}

/**
 * A chat message's fields with its advice pointing at my note on the sender (`yourNoteOn`, the player id to give
 * warapp_player_notes). The pointer only: the advice holds a reply's draft, and a note must never be near one.
 */
export function withNotePointer<T extends { advice?: object | undefined }>(fields: T, sender: number | null | undefined, n: Pick<PlayerNotes, 'notes'>): T {
  return fields.advice && sender !== null && sender !== undefined && n.notes.has(sender) ? { ...fields, advice: { ...fields.advice, yourNoteOn: sender } } : fields;
}
