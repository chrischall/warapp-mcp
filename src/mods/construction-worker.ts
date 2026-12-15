import { defineMod, MOD_PLUGIN_API_VERSION, numField, payloadNumbers } from '../mod-sdk.js';

const PREFIX = 'BuyWorker_';

/** Read 2026-12-15 from the published source JackoMillar's ConstructionWorker; that mod 639 runs it is UNVERIFIED. */
export default defineMod({
  apiVersion: MOD_PLUGIN_API_VERSION,
  id: 639,
  name: 'ConstructionWorker Unit',
  turnRules: true,
  short: 'a Worker unit, bought with gold, adds cities where it stands at the end of every turn',
  note:
    'This game runs ConstructionWorker Unit (mod 639): for `CostToBuyWorker` gold you buy a Worker (attack 3, defence 3) on a ' +
    'territory of yours; at the end of every turn each Worker adds `NumCities` cities to the territory it stands on, as long ' +
    'as it lives. You may have `MaxWorkers` at a time. It appears after every order of the turn, and only if the territory is ' +
    'still yours, and adds its first cities that same turn. Bought early and kept away from the front it earns for the rest of ' +
    'the game; an enemy Worker is worth killing.',
  homeUnits: ['Worker'],
  advise: ({ settings, sites, units, cityIncome, turnsToSave, armiesFor }) => {
    const cost = numField(settings, 'CostToBuyWorker', Number.NaN);
    const cities = numField(settings, 'NumCities', 0);
    if (!(cost >= 0) || cities <= 0 || units('Worker') >= numField(settings, 'MaxWorkers', 1)) return [];
    // Away from every enemy: inside my land first, else where none is beside it; never where it would fall.
    const site = sites.filter((s) => s.enemy === undefined && !s.falls).sort((a, b) => Number(b.interior) - Number(a.interior) || b.armies - a.armies || a.id - b.id)[0];
    const wait = turnsToSave(cost);
    if (!site || wait === undefined) return [];
    const perTurn = cities * (cityIncome ?? 1);
    if (!(perTurn > 0)) return [];
    let turns = 1;
    while ((perTurn * turns * (turns + 1)) / 2 < cost) turns++;
    return [
      {
        action: 'buy-worker',
        target: site.id,
        ...(wait > 0 ? { saveTurns: wait } : {}),
        why:
          `it adds ${cities} cities a turn${cityIncome === undefined ? ' (taken as 1 gold each: the settings do not say)' : ` at ${cityIncome} gold each`}, so ` +
          `its ${cost} gold (${armiesFor(cost)} armies) is back in about ${turns} turns and it earns more every turn it lives; ${site.interior ? 'every neighbour is yours' : 'no enemy in view is beside it'}`,
      },
    ];
  },
  actions: [
    {
      name: 'buy-worker',
      description: 'Buy a Worker on a territory of yours, at the host\'s price. It adds cities where it stands at the end of every turn.',
      target: 'mine',
      build: ({ settings, target }) => {
        const cost = numField(settings, 'CostToBuyWorker', Number.NaN);
        if (!(cost >= 0)) return 'the host\'s price could not be read.';
        return { message: `Buy a Worker on ${target.name}`, payload: `${PREFIX}${target.id}`, gold: cost, unit: { name: 'Worker', max: numField(settings, 'MaxWorkers', 1) } };
      },
      parse: (payload) => {
        const id = payloadNumbers(payload, PREFIX, 1)?.[0];
        return id === undefined ? undefined : { target: id };
      },
    },
  ],
});
