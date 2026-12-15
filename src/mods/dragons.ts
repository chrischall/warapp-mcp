import { defineMod, MOD_PLUGIN_API_VERSION, exposedSites, ModPhase, numField, payloadNumbers, records, type ModTable } from '../mod-sdk.js';

const PREFIX = 'Dragons_';

const name = (d: ModTable): string => String(d.get('Name') ?? '');
/** A dragon's share of its side's power, when it has one. */
const share = (d: ModTable, key: string): string => (numField(d, key, 0) ? ` and ${numField(d, key, 0)}%` : '');
const forSale = (settings: ModTable): ModTable[] => (records(settings, 'Dragons') ?? []).filter((d) => d.get('CanBeBought') === true && name(d) !== '');

/** What a dragon fights as; `undefined` for one that multiplies its side's power, which no plain sum gives. */
function fightsAs(d: ModTable): { attack: number; defence: number; toughness: number; wears?: true } | undefined {
  if (numField(d, 'AttackPowerPercentage', 0) || numField(d, 'DefensePowerPercentage', 0) || d.get('DynamicDefencePower') === true) return undefined;
  const health = d.get('UseHealth') === true;
  return {
    attack: numField(d, 'AttackPower', 0),
    defence: numField(d, 'DefensePower', 0),
    toughness: numField(d, health ? 'Health' : 'DamageToKill', 0),
    ...(health ? { wears: true as const } : {}),
  };
}

/** Read 2026-12-15 from the published source JustMe003/WarzoneMods, folder `Dragons`; that mod 594 runs it is UNVERIFIED. */
export default defineMod({
  apiVersion: MOD_PLUGIN_API_VERSION,
  id: 594,
  name: 'Dragons',
  turnRules: true,
  short: 'dragons, strong units bought with gold; an attack with one also burns armies next to its target',
  note:
    'This game runs Dragons (mod 594): the host\'s dragon types (the settings here) are strong units, bought with gold on a ' +
    'territory of yours and standing from the deploys on, so one can fight the turn you buy it. With Dragon Breath, every ' +
    'attack a dragon takes part in also removes armies from each territory next to the target that the attacker does not ' +
    'own, whoever owns it. A dragon with health is worn down over several fights. You may have `MaxNumOfDragon` of a type at ' +
    'once. The plan counts a dragon on the board by its power and health, the checks its breath too, but neither a dragon ' +
    'that multiplies its side\'s power; the plan buys none (`modAdvice`).',
  splash: (settings, unit) => {
    const d = (records(settings, 'Dragons') ?? []).find((x) => name(x) !== '' && unit.startsWith(name(x)));
    return d?.get('DragonBreathAttack') === true ? Math.max(0, numField(d, 'DragonBreathAttackDamage', 0)) : 0;
  },
  advise: ({ settings, sites, units, gold, armiesFor, turnsToSave }) => {
    // One worth its price: attack and health together beat twice the armies the gold buys, and it keeps its power while worn down.
    const worth = forSale(settings)
      .map((d) => ({ d, cost: numField(d, 'Cost', Number.NaN), fights: fightsAs(d) }))
      .filter(({ d, cost, fights }) => cost > 0 && fights !== undefined && fights.attack + fights.toughness >= 2 * armiesFor(cost) && units(name(d)) < numField(d, 'MaxNumOfDragon', 1))
      .sort((a, b) => a.cost - b.cost);
    const pick = worth.filter((w) => gold !== undefined && w.cost <= gold).at(-1) ?? worth[0];
    const site = exposedSites(sites)[0] ?? sites.filter((s) => !s.interior).sort((a, b) => b.armies - a.armies || a.id - b.id)[0];
    const wait = pick && turnsToSave(pick.cost);
    if (!pick || !site || wait === undefined) return [];
    return [
      {
        action: 'buy-dragon',
        target: site.id,
        option: String(numField(pick.d, 'ID', 0)),
        ...(wait > 0 ? { saveTurns: wait } : {}),
        why: `${pick.cost} gold buys attack ${pick.fights!.attack} and ${pick.fights!.toughness} health against ${armiesFor(pick.cost)} armies; it defends territory ${site.id} this turn and can attack from the next`,
      },
    ];
  },
  actions: [
    {
      name: 'buy-dragon',
      description: 'Buy a dragon on a territory of yours, at its price. It stands there from the deploys of this turn on.',
      target: 'mine',
      options: (settings) =>
        forSale(settings).map((d) => ({
          id: String(numField(d, 'ID', 0)),
          name: name(d),
          detail:
            `${numField(d, 'Cost', 0)} gold; attack ${numField(d, 'AttackPower', 0)}${share(d, 'AttackPowerPercentage')}, ` +
            `defence ${numField(d, 'DefensePower', 0)}${share(d, 'DefensePowerPercentage')}` +
            `${d.get('UseHealth') === true ? `, health ${numField(d, 'Health', 0)}` : ''}` +
            `${d.get('DragonBreathAttack') === true ? `, breath ${numField(d, 'DragonBreathAttackDamage', 0)}` : ''}; at most ${numField(d, 'MaxNumOfDragon', 1)}`,
        })),
      build: ({ settings, target, option }) => {
        const d = forSale(settings).find((x) => String(numField(x, 'ID', 0)) === option);
        const cost = d ? numField(d, 'Cost', Number.NaN) : Number.NaN;
        if (!d || !(cost >= 0)) return 'that dragon\'s price could not be read.';
        const unit = fightsAs(d);
        return {
          ...(unit ? { effect: { unit } } : {}),
          message: `Purchase ${d.get('IncludeABeforeName') === true ? 'a ' : ''}'${name(d)}' on ${target.name}`,
          payload: `${PREFIX}${option}_${target.id}`,
          gold: cost,
          phase: ModPhase.Deploys,
          unit: { name: name(d), max: numField(d, 'MaxNumOfDragon', 1) },
        };
      },
      parse: (payload) => {
        const n = payloadNumbers(payload, PREFIX, 2, '_');
        return n && { option: String(n[0]), target: n[1]! };
      },
    },
  ],
});
