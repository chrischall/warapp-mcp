import { defineMod, MOD_PLUGIN_API_VERSION, cardAction, exposedSites, ModPhase, siteRisk, numField, payloadNumbers, type ModTable } from '../mod-sdk.js';

const on = (key: string) => (settings: ModTable): boolean => settings.get(`${key}Enabled`) === true;

/** Read 2026-12-15 from the published source krinid/Warzone, folder `customCardPack - Utility`; that mod 1001 runs it is UNVERIFIED. */
export default defineMod({
  apiVersion: MOD_PLUGIN_API_VERSION,
  id: 1001,
  name: 'CardPack-Utility',
  turnRules: true,
  short: 'cards that shield a territory, stop its capture, hide it, or turn it neutral or back; the host enables each',
  note:
    'This game runs CardPack-Utility (mod 1001); each card works only when the host enabled it (`<card>Enabled`, with its ' +
    '`<card>Duration` in turns). Shield: a unit that takes all damage from armies, so the territory cannot fall to them, and ' +
    'kills no attacker. Monolith: the territory cannot be captured, but its armies can still be killed. Neither unit moves. ' +
    'Phantom: hides a territory from your enemies. Neutralize: turns a player\'s territory neutral for a while. Deneutralize: gives you a neutral ' +
    'one. Shield and Phantom work before the attacks of the turn they are played; Monolith and Neutralize do too, after the ' +
    'deploys. The plan attacks no territory under a Shield or a Monolith, and the checks resolve both; the other cards it does not count.',
  wards: { units: { Shield: 'no-damage', Monolith: 'no-capture' } },
  actions: [
    cardAction({
      name: 'play-shield',
      description: 'Play a Shield card on a territory of yours: it takes no damage from armies for `ShieldDuration` turns, this one included, and kills no attackers.',
      card: 'Shield',
      target: 'mine',
      prefix: 'Shield|',
      phase: ModPhase.OrderPriorityCards,
      text: (t, me) => `${me} creates a Shield on ${t}`,
      enabled: on('Shield'),
      ward: 'no-damage',
    }),
    cardAction({
      name: 'play-monolith',
      description: 'Play a Monolith card on a territory of yours: it cannot be captured for `MonolithDuration` turns, this one included, but its armies can be killed.',
      card: 'Monolith',
      target: 'mine',
      prefix: 'Monolith|',
      phase: ModPhase.Gift,
      text: (t, me) => `${me} creates a Monolith on ${t}`,
      enabled: on('Monolith'),
      ward: 'no-capture',
    }),
    cardAction({
      name: 'play-phantom',
      description: 'Play a Phantom card on a territory of yours: your enemies cannot see it for `PhantomDuration` turns.',
      card: 'Phantom',
      target: 'mine',
      prefix: 'Phantom|',
      phase: ModPhase.OrderPriorityCards,
      text: (t, me) => `${me} creates a Phantom on ${t}`,
      enabled: on('Phantom'),
    }),
    cardAction({
      name: 'play-neutralize',
      description: "Play a Neutralize card on a player's territory within `NeutralizeRange` of yours: it turns neutral for `NeutralizeDuration` turns.",
      card: 'Neutralize',
      target: 'any',
      prefix: 'Neutralize|',
      phase: ModPhase.Gift,
      text: (t, me) => `${me} neutralized ${t}`,
      enabled: on('Neutralize'),
    }),
    {
      name: 'play-deneutralize',
      description: 'Play a Deneutralize card on a neutral territory within `DeneutralizeRange` of yours: it becomes yours.',
      card: 'Deneutralize',
      target: 'any',
      enabled: (settings) => on('Deneutralize')(settings) && settings.get('DeneutralizeCanAssignToSelf') !== false,
      build: ({ settings, target, me }) => ({
        message: `${me.name} deneutralized ${target.name}, assigned to ${me.name}`,
        payload: `Deneutralize|${target.id}|${me.id}`,
        phase: numField(settings, 'DeneutralizeImplementationPhase', ModPhase.Gift),
      }),
      parse: (payload) => {
        const n = payloadNumbers(payload, 'Deneutralize|', 2);
        return n && { target: n[0]! };
      },
    },
  ],
  advise: ({ settings, sites, cards }) => {
    const falling = exposedSites(sites).filter((s) => s.falls && (s.commander || s.income > 0));
    const held = (['Shield', 'Monolith'] as const).flatMap((c) => (on(c)(settings) ? Array.from({ length: cards(c) }, () => c) : []));
    return falling.slice(0, held.length).map((s, i) => ({
      action: held[i] === 'Shield' ? 'play-shield' : 'play-monolith',
      target: s.id,
      why: `${siteRisk(s)}; a ${held[i]} keeps it from this turn on${held[i] === 'Monolith' ? ', though its armies can still die' : ''}`,
    }));
  },
  check: ({ attacks }) =>
    attacks.flatMap(({ to, units }) => [
      ...(units.includes('Shield') ? [`Territory ${to} is under a Shield: armies do no damage there, so an attack only loses yours (mod 1001).`] : []),
      ...(units.includes('Monolith') ? [`Territory ${to} has a Monolith: an attack can kill its armies but cannot capture it (mod 1001).`] : []),
    ]),
});
