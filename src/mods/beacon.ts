import { defineMod, MOD_PLUGIN_API_VERSION, cardAction, ModPhase } from '../mod-sdk.js';

/** Read 2026-12-15 from the published source krinid/Warzone, folder `Beacon`; that mod 1097 runs it is UNVERIFIED. */
export default defineMod({
  apiVersion: MOD_PLUGIN_API_VERSION,
  id: 1097,
  name: 'Beacon',
  turnRules: true,
  short: 'a Beacon card reveals the land around any territory for some turns, to its player only',
  note:
    "This game runs Beacon (mod 1097): a Beacon card, played on any territory, shows its player every territory within the host's " +
    '`Range` of it for `Duration` turns (both in the settings here). It changes no armies: an opponent may see more of ' +
    'your land than the fog suggests.',
  actions: [
    cardAction({
      name: 'play-beacon',
      description: "Play a Beacon card on any territory: you see everything within the host's `Range` of it for `Duration` turns.",
      card: 'Beacon',
      target: 'any',
      prefix: 'Beacon|',
      phase: ModPhase.Deploys,
      text: (t) => `Create a Beacon on ${t}`,
    }),
  ],
  advise: ({ cards, lookout }) =>
    cards('Beacon') > 0 && lookout !== undefined
      ? [{ action: 'play-beacon', target: lookout, why: `territory ${lookout} has the most fog next to it, so a Beacon there shows the most new land` }]
      : [],
});
