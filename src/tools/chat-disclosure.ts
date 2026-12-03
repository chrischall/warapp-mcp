/**
 * #833: the disclosure warnings `warapp_send_chat`'s preview leads with (the pure part is `src/analysis/disclosure.ts`).
 * It gathers what the check needs — the ledger (this server's own file), the map's names when a recorded agreement
 * covers named territories or bonuses, the chat lines the plan step already read (a group send's read) or one chat
 * read of its own for a message long enough to quote — and shapes the warnings for the preview: by id, and any words
 * of another player through `untrustedText`. Warnings only: it never refuses a send and never throws.
 */
import { detectDisclosures, QUOTE_RUN, type Disclosure, type DisclosureLine } from '../analysis/disclosure.js';
import type { Agreement } from '../analysis/relations.js';
import type { ChatLine, GameGroupInfo } from '../chat.js';
import { readGameGroups, readGameRefreshChat } from '../chat.js';
import { inGameOf } from '../live.js';
import type { Game, GameMap } from '../normalize.js';
import { Method, writeGameRefreshParams } from '../protocol/methods.js';
import { readLedger } from '../relations-store.js';
import { untrustedText } from './common.js';
import type { LiveContext } from './live-context.js';

/** One chat read: its lines and the game's groups (either may be missing). */
export interface ChatSnapshot {
  lines?: ChatLine[];
  groups?: GameGroupInfo[];
}

/** What the preview carries: each warning (`excerpt` delimited), and what the check could not read. */
export interface DisclosureView {
  count: number;
  /** #837 item 5: how many of them are low weight (a name alone; #849: an attack with no target), listed last; absent when none. */
  lowWeight?: number;
  note: string;
  items: Array<Omit<Disclosure, 'excerpt'> & { excerpt?: string }>;
}

export const DISCLOSURE_NOTE =
  'Possible disclosures, found by matching words (names, ids, territory names, numbers beside army words, attack ' +
  'plans, repeated lines): check each before confirming. Nothing is refused for them. An agreement counts as known ' +
  'to its parties and its knownTo (set with warapp_record_agreement known_to). `level: "low"` marks an agreement ' +
  'warning that rests on a name alone, with no deal word or covered territory beside it (often everyday talk), and ' +
  'an attack plan with a time or turn but no target named.';

/**
 * The send preview's summary lead (#837 item 5): "WARNING, N possible disclosures" when any is full weight, else
 * "Note, N low-weight possible disclosures" (names alone).
 */
export function disclosureLead(v: DisclosureView): string {
  const s = (n: number) => (n > 1 ? 's' : '');
  const full = v.count - (v.lowWeight ?? 0);
  return full > 0
    ? `WARNING, ${v.count} possible disclosure${s(v.count)} (see disclosures): `
    : `Note, ${v.count} low-weight possible disclosure${s(v.count)} (see disclosures): `;
}

/** One chat GameRefresh (chat only): its lines and groups. `undefined` when it cannot be read. Never throws. */
export async function readChatSnapshot(ctx: LiveContext, game: Game): Promise<ChatSnapshot | undefined> {
  try {
    const env = await ctx.rpc.call('GameRefresh', Method.GameRefresh, (w) =>
      writeGameRefreshParams(w, { gameId: game.id, chat: true, nonChat: false, lobby: game.state === 'WaitingForPlayers' }),
    );
    const bundle = await ctx.bundle();
    const groups = readGameGroups(bundle, env.body.fork());
    const lines = readGameRefreshChat(bundle, env.body);
    return { ...(lines ? { lines } : {}), ...(groups ? { groups } : {}) };
  } catch {
    return undefined;
  }
}

/** The chat lines as the check reads them: GameFeed ids, every reader known; public and unread channels left out. */
export function disclosureLines(game: Game, snap: ChatSnapshot): DisclosureLine[] {
  const byInGame = new Map<number, number>();
  for (const p of game.players) {
    const ig = inGameOf(p);
    if (ig !== undefined) byInGame.set(ig, p.id);
  }
  const feed = (ig: number | null | undefined) => (ig == null ? undefined : byInGame.get(ig));
  const out: DisclosureLine[] = [];
  for (const l of snap.lines ?? []) {
    const sender = feed(l.sender);
    if (sender === undefined) continue;
    let readers: number[] | undefined;
    if (l.group !== undefined) {
      const g = snap.groups?.find((x) => x.id === l.group);
      if (g?.members) readers = g.members.map(feed).filter((x): x is number => x !== undefined);
    } else if (l.channel === 'private' && l.to !== undefined) {
      const to = feed(l.to);
      if (to !== undefined) readers = [sender, to];
    } else if (l.channel === 'team' && l.team !== undefined) {
      readers = game.players.filter((p) => p.team === l.team).map((p) => p.id);
    }
    if (readers) out.push({ sender, text: l.text, readers: [...new Set([sender, ...readers])] });
  }
  return out;
}

const scoped = (a: Agreement) => a.terms.scope !== 'all' || !!a.caps?.length || !!a.exceptions?.length;

/**
 * The disclosure warnings for a message: `undefined` when there are none. `snap` is a chat read the caller made already
 * (a group send's); without one, a message of `QUOTE_RUN` words or more gets one chat read of its own.
 */
export async function sendDisclosures(
  ctx: LiveContext,
  o: { game: Game; me: number; text: string; readers: 'public' | readonly number[]; snap?: ChatSnapshot },
): Promise<DisclosureView | undefined> {
  try {
    const { game, me, text } = o;
    const ledger = ctx.dataDir ? await readLedger(ctx.dataDir, game.id, me) : undefined;
    const agreements = [...(ledger?.agreements ?? []), ...(ledger?.pacts ?? [])];
    let map: GameMap | undefined = game.map;
    if (!map && agreements.some(scoped)) {
      try {
        map = (await ctx.client.getGame(game.id, { map: true })).map;
      } catch {
        // Territories are then matched by link token only.
      }
    }
    const longEnough = text.split(/\s+/).filter(Boolean).length >= QUOTE_RUN;
    const snap = o.snap ?? (longEnough ? await readChatSnapshot(ctx, game) : undefined);
    const found = detectDisclosures({
      text,
      me,
      readers: o.readers,
      players: game.players.map((p) => ({ id: p.id, name: p.name })),
      agreements,
      ...(map
        ? {
            territories: new Map(map.territories.map((t) => [t.id, t.name])),
            bonuses: new Map(map.bonuses.map((b) => [b.id, { name: b.name, territories: b.territoryIds }])),
          }
        : {}),
      ...(snap ? { lines: disclosureLines(game, snap) } : {}),
    });
    if (!found.length) return undefined;
    const low = found.filter((d) => (d.kind === 'agreement' || d.kind === 'plans') && d.level === 'low').length;
    return {
      count: found.length,
      ...(low ? { lowWeight: low } : {}),
      note: DISCLOSURE_NOTE,
      items: found.map((d) => (d.kind === 'quote' ? { ...d, excerpt: untrustedText(d.excerpt) } : d)),
    };
  } catch {
    return undefined;
  }
}
