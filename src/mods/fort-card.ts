import { defineMod, MOD_PLUGIN_API_VERSION, cardAction, exposedSites, ModPhase, siteRisk } from '../mod-sdk.js';

/** Read 2026-12-15 from the published source krinid/Warzone, folder `Fort Card`; that mod 1071 runs it is UNVERIFIED. */
export default defineMod({
  apiVersion: MOD_PLUGIN_API_VERSION,
  id: 1071,
  name: 'Fort Card',
  turnRules: true,
  short: 'a fort stops one attack: it kills no defender and takes nothing, then one fort is gone; cards build them at turn end',
  note:
    'This game runs Fort Card (mod 1071): a Fort card builds a fort on a territory of yours at the very end of the turn, so ' +
    'it protects from the next turn. While a fort stands, an attack with any army kills no defenders, cannot take the ' +
    'territory, and destroys one fort (two forts stop two attacks); the attacker still takes its losses. Break an enemy ' +
    'fort with a 1-army attack first, then send the real one. Lost before the turn ends, the territory gets no fort and ' +
    'you keep the card. The plan attacks no fort, and the checks resolve them.',
  wards: { structures: { Fort: 'stops-one-attack' } },
  // Built at the end of the turn: never where the territory would fall first.
  advise: ({ sites, cards }) =>
    exposedSites(sites)
      .filter((s) => !s.falls)
      .slice(0, cards('Fort Card'))
      .map((s) => ({ action: 'play-fort', target: s.id, why: `${siteRisk(s)}; a fort there stops the first attack from the next turn on, if you still hold it at the end of this one` })),
  actions: [
    cardAction({
      name: 'play-fort',
      description: 'Play a Fort card: a fort on a territory of yours, built at the end of the turn. It stops one attack from the next turn on.',
      card: 'Fort Card',
      target: 'mine',
      prefix: 'BuildFortCard_',
      phase: ModPhase.ReceiveCards,
      text: (t) => `Create a fort on ${t}`,
    }),
  ],
  check: ({ attacks }) =>
    attacks.flatMap(({ to, structures }) => {
      const forts = structures.Fort ?? 0;
      return forts > 0
        ? [`Territory ${to} has ${forts} fort${forts === 1 ? '' : 's'}: each of the first ${forts} attack${forts === 1 ? '' : 's'} on it kills no defenders and only destroys one fort. Send small attacks first (mod 1071).`]
        : [];
    }),
});
