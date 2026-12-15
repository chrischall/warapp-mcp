import { defineMod, MOD_PLUGIN_API_VERSION, cardAction, ModPhase, type ModTable } from '../mod-sdk.js';

const on = (key: string) => (settings: ModTable): boolean => settings.get(`${key}Enabled`) === true;

/** Read 2026-12-15 from the published source krinid/Warzone, folder `customCardPack - Disasters`; that mod 999 runs it is UNVERIFIED. */
export default defineMod({
  apiVersion: MOD_PLUGIN_API_VERSION,
  id: 999,
  name: 'CardPack - Disasters',
  turnRules: true,
  short: 'cards that damage or trap territories (quicksand, tornado, earthquake, wildfire); the host enables each',
  note:
    'This game runs CardPack - Disasters (mod 999); each card works only when the host enabled it (`<card>Enabled`; with none ' +
    'enabled the mod does nothing), for `<card>Duration` turns. Quicksand: armies can enter the territory but not leave, and ' +
    'its defenders deal less and take more damage. Tornado: damage to one territory every turn, double on the first. ' +
    'Earthquake: damage to every territory of a bonus. Wildfire: burns a territory and spreads to its neighbours each turn ' +
    '(`ForestFire…` in the settings), yours included when `ForestFireAllowFriendlyFire` is on. The plan models none of them.',
  actions: [
    cardAction({
      name: 'play-quicksand',
      description: 'Play a Quicksand card on any territory: armies there cannot leave and defend worse for `QuicksandDuration` turns.',
      card: 'Quicksand',
      target: 'any',
      prefix: 'Quicksand|',
      phase: ModPhase.Gift,
      text: (t, me) => `${me} transforms ${t} into quicksand`,
      enabled: on('Quicksand'),
    }),
    cardAction({
      name: 'play-tornado',
      description: 'Play a Tornado card on any territory: `TornadoStrength` damage each turn for `TornadoDuration` turns, double on the first.',
      card: 'Tornado',
      target: 'any',
      prefix: 'Tornado|',
      phase: ModPhase.Gift,
      text: (t, me) => `${me} invokes a Tornado on ${t}`,
      enabled: on('Tornado'),
    }),
    cardAction({
      name: 'play-earthquake',
      description: 'Play an Earthquake card on a bonus: `EarthquakeStrength` damage to each of its territories for `EarthquakeDuration` turns, from the end of this one.',
      card: 'Earthquake',
      target: 'bonus',
      prefix: 'Earthquake|',
      phase: ModPhase.ReceiveCards,
      text: (t, me) => `${me} invokes an Earthquake on bonus ${t}`,
      enabled: on('Earthquake'),
    }),
    cardAction({
      name: 'play-wildfire',
      description: 'Play a Wildfire card on any territory: it burns, and spreads to its neighbours each turn (`ForestFire…` settings).',
      card: 'Wildfire',
      target: 'any',
      prefix: 'Wildfire|',
      phase: ModPhase.Attacks,
      text: (t, me) => `${me} ignites wildfire on ${t}`,
      enabled: on('ForestFire'),
    }),
  ],
});
