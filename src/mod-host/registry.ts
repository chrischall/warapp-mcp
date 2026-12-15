// The active mod plugins: what every tool looks a game's mods up in. They start as the built-ins (src/mods/, through
// the generated index); at boot index.ts adds the mods folder's (./loader.ts). One process serves one set, so this is
// module state.
import type { ModAllianceRules, ModGiftRules, ModPlugin } from '../mod-sdk.js';
import { BUILTIN_MODS } from './builtins.generated.js';

/** A plugin whose mod keeps alliances. */
export type AllianceMod = ModPlugin & { alliances: ModAllianceRules };

/** A plugin whose mod lets a player give gold away. */
export type GiftMod = ModPlugin & { gifts: ModGiftRules };

const keepsAlliances = (p: ModPlugin | undefined): p is AllianceMod => p?.alliances !== undefined;

let active = new Map(BUILTIN_MODS.map((p) => [p.id, p]));

/** Replace the active plugins. */
export function activateMods(list: readonly ModPlugin[]): void {
  active = new Map(list.map((p) => [p.id, p]));
}

export const mods = (): ModPlugin[] => [...active.values()];

export const modPlugin = (id: number): ModPlugin | undefined => active.get(id);

/** The mod of a game (GameFeed settings' `modIds`) that keeps alliances: the first, when two somehow do. */
export const allianceModOf = (modIds: readonly number[] | undefined): AllianceMod | undefined =>
  modIds?.map((id) => active.get(id)).find(keepsAlliances);

/** What a mod order's payload asks for, by whichever active plugin wrote it. */
export function modActionOf(payload: string): { mod: number; action: string; target: number; option?: string; gold?: number } | undefined {
  for (const p of active.values()) {
    for (const a of p.actions ?? []) {
      const read = a.parse(payload);
      if (read) return { mod: p.id, action: a.name, ...read };
    }
  }
  return undefined;
}

/** The mod of a game that lets a player give gold away. */
export const giftModOf = (modIds: readonly number[] | undefined): GiftMod | undefined =>
  modIds?.map((id) => active.get(id)).find((p): p is GiftMod => p?.gifts !== undefined);

/** Whose alliance a custom order's payload breaks (an in-game id), by whichever mod wrote it. */
export function breakTargetOf(payload: string): number | undefined {
  for (const p of active.values()) {
    const id = p.alliances?.breakTarget(payload);
    if (id !== undefined && Number.isInteger(id) && id > 0) return id;
  }
  return undefined;
}
