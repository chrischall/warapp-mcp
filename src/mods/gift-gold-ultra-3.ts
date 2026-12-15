import { defineMod, MOD_PLUGIN_API_VERSION, intField, numField, records, type ModGift, type ModTable } from '../mod-sdk.js';

/** What a gift, a repeated gift and a cancellation all carry; the mod's menu fills every field each time. */
const base = (from: number, fields: [string, string | number | boolean][]): ModTable =>
  new Map<string | number, string | number | boolean | ModTable>([
    ['TargetPlayerID', from],
    ['Gold', 0],
    ['multiplier', 0],
    ['ourID', from],
    ['reveal', false],
    ['hidden', false],
    ['percent', 0],
    ['setgold', 0],
    ['setturn', 0],
    ['Cont', false],
    ['setup', 0],
    ['planid', 0],
    ['owners', new Map()],
    ['members', new Map()],
    ['Accountname', ''],
    ['Rate', 0],
    ['Desc', ''],
    ...fields,
  ]);

const gift = (g: ModGift): [string, string | number | boolean][] => [
  ['TargetPlayerID', g.to],
  ['multiplier', numField(g.settings, 'GoldTax', 0)],
  ['percent', numField(g.settings, 'Percent', 0)],
  ['hidden', g.settings.get('Hidden') === true],
  ['reveal', g.reveal === true],
  ['Desc', g.message ?? ''],
];

/**
 * Read 2026-12-15 from the published source of Gift Gold Ultra 3; that mod 566 runs it is UNVERIFIED. Its shared accounts
 * are left to the web client: they have owners, votes and their own tax.
 */
export default defineMod({
  apiVersion: MOD_PLUGIN_API_VERSION,
  id: 566,
  name: 'Gift Gold Ultra 3',
  turnRules: true,
  short: 'players can give each other gold at any moment, once or every turn',
  note:
    'This game runs Gift Gold Ultra 3 (mod 566): a player can give another gold at any moment, outside the turn\'s orders, ' +
    'once or every turn (warapp_mod_gift_gold). It moves at once. The host may tax it: `Percent` of it is lost, or with ' +
    '`GoldTax` each further lot of that many gold in a turn is worth half, a third and so on. So an opponent can have more gold than ' +
    'their income explains. Repeated gifts may not pass 75% of your income. Shared accounts work in the web client only.',
  gifts: {
    received: ({ settings, gold }) => {
      const lot = numField(settings, 'GoldTax', 0);
      if (lot <= 0) return Math.floor((gold * (100 - numField(settings, 'Percent', 0))) / 100);
      let sum = 0;
      for (let n = 1, left = gold; left > 0 && n <= 10_000; n++, left -= lot) sum += Math.min(left, lot) / n;
      return Math.floor(sum);
    },
    given: (reply) => numField(reply, 'realGold', -1) < 0 ? undefined : numField(reply, 'realGold', 0),
    send: (g) => base(g.from, [...gift(g), ['Gold', g.gold]]),
    repeat: (g, turns) => base(g.from, [...gift(g), ['setgold', g.gold], ['setturn', turns ?? 2], ['Cont', turns !== undefined], ['setup', 2]]),
    maxTurns: (settings) => numField(settings, 'Plan', 20),
    plans: (data) => {
      const pay = data.get('PayP');
      if (pay === undefined) return [];
      if (!(pay instanceof Map)) return undefined;
      return records(pay, 'Plan')?.flatMap((p, i) => {
        const [from, to, gold] = [intField(p, 'ID'), intField(p, 'targetplayer'), intField(p, 'goldsent')];
        return from === undefined || to === undefined || gold === undefined ? [] : [{ id: i + 1, from, to, gold, locked: intField(p, 'cont') === 2 }];
      });
    },
    cancel: (plan, from) => base(from, [['setup', 5], ['planid', plan]]),
  },
});
