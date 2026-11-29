// #638: the quickmatch readers (settings, templates and votes, voters, leaderboards, template lengths), read
// through allowlists: ids, counts, settings and ratings, and of a player only the id and name. Synthetic bytes only.
import { describe, expect, it } from 'vitest';
import { Reader, Writer } from '../src/protocol/codec.js';
import { WarappBundle } from '../src/protocol/bundle.js';
import {
  GAME_TEMPLATE_INFO,
  GET_SETTINGS_RETURN,
  GET_TEMPLATES_RETURN,
  GET_VOTES_RETURN,
  LEADERBOARD,
  LEADERBOARD_PLAYER,
  PLAYER_INFO2,
  PLAYER_SETTINGS,
  QUICKMATCH_TEMPLATE,
  TEMPLATE_VOTE,
  parseRatings,
  parseTemplateSettings,
  QuickmatchFormatError,
  readLeaderboard,
  readQuickmatchSettings,
  readQuickmatchTemplates,
  readTemplateLengths,
  readTemplateVoters,
  settingPlays,
} from '../src/quickmatch.js';
import { MAIL_BUNDLE } from './protocol/mail-bundle.js';
import {
  QUICKMATCH_BUNDLE,
  writeLeaderboardReturn,
  writeQuickmatchSettingsReturn,
  writeQuickmatchTemplatesReturn,
  writeTemplateLengthsReturn,
  writeTemplateVotesReturn,
} from './protocol/quickmatch-bundle.js';

const bundle = new WarappBundle(`${MAIL_BUNDLE}\n${QUICKMATCH_BUNDLE}`, 'test');
const bytes = (write: (w: Writer) => void) => {
  const w = new Writer();
  write(w);
  return new Reader(w.bytes());
};

describe('parseTemplateSettings / parseRatings (#638)', () => {
  it('reads the templates dict the client way: a number is the setting, true is on, false is off', () => {
    expect([...parseTemplateSettings('{"11":1,"12":4,"13":true,"14":false,"15":3,"x":1,"16":9,"17":"on"}')]).toEqual([
      [11, 1],
      [12, 4],
      [13, 1],
      [14, 2],
      [15, 3],
    ]);
    expect(parseTemplateSettings('not json').size).toBe(0);
    expect(parseTemplateSettings(null).size).toBe(0);
    expect(parseTemplateSettings('[1,2]').size).toBe(0);
  });

  it('keeps the game ratings and drops the per-country one (it says where a player is)', () => {
    const got = parseRatings(
      '{"Global":{"r":1520.5,"d":80,"m":3},"MD":{"r":1490},"Template 11":{"r":1600},"Country Narnia":{"r":1550},"Odd":{"r":1},"RT":{"d":1}}',
    );
    expect(got).toEqual({ Global: 1520.5, MD: 1490, 'template:11': 1600 });
    expect(JSON.stringify(got)).not.toMatch(/Narnia|Country/);
    expect(parseRatings('{')).toEqual({});
  });

  it('settingPlays follows the client rule', () => {
    expect([1, 2, 3, 4].map((v) => settingPlays(v, true))).toEqual([true, false, true, false]);
    expect([1, 2, 3, 4].map((v) => settingPlays(v, false))).toEqual([true, false, false, true]);
  });
});

describe('readQuickmatchSettings (#638)', () => {
  it('reads my settings and the templates unlocked, nothing about the template maker', () => {
    const got = readQuickmatchSettings(
      bundle,
      bytes((w) =>
        writeQuickmatchSettingsReturn(
          w,
          {
            playerId: 123456,
            wins: 4,
            multiDayGames: 2,
            minCoins: 1,
            maxCoins: 5,
            newTemplatesOnByDefault: true,
            speed: 1,
            templateRank: 5,
            votesUnlocked: 3,
            templatesJson: '{"11":4,"12":1}',
            ratingsJson: '{"Global":{"r":1500},"Country Narnia":{"r":1}}',
          },
          [{ id: 11, name: 'Synthetic Duel', mapId: 9 }, { id: 12, name: 'Synthetic Trio' }],
        ),
      ),
    );
    expect(got.settings).toMatchObject({
      playerId: 123456,
      wins: 4,
      multiDayGames: 2,
      coins: { min: 1, max: 5 },
      newTemplatesOnByDefault: true,
      speed: 1,
      templateRank: 5,
      votesUnlocked: 3,
      ratings: { Global: 1500 },
    });
    expect([...got.settings.templates]).toEqual([
      [11, 4],
      [12, 1],
    ]);
    expect(got.unlocked).toEqual([
      { id: 11, name: 'Synthetic Duel', mapId: 9 },
      { id: 12, name: 'Synthetic Trio', mapId: 77 },
    ]);
    expect(JSON.stringify(got)).not.toMatch(/Template Maker|Synthetic Clan|Narnia|synthetic unknown/);
  });

  it('refuses a reply with no result', () => {
    expect(() => readQuickmatchSettings(bundle, bytes((w) => w.bool(false)))).toThrow(QuickmatchFormatError);
  });
});

describe('readQuickmatchTemplates and readTemplateVoters (#638)', () => {
  it('reads the voting list, names, my settings and my votes', () => {
    const got = readQuickmatchTemplates(
      bundle,
      bytes((w) =>
        writeQuickmatchTemplatesReturn(w, {
          info: [{ id: 11, name: 'Synthetic Duel' }],
          templates: [
            { templateId: 11, votes: 40, rank: 2 },
            { templateId: 12, votes: 0, rank: 41, fixedRank: true },
            { templateId: 13, votes: 3, rank: null },
          ],
          settings: { playerId: 123456, votesUnlocked: 4 },
          myVotes: [{ playerId: 123456, templateId: 11, votes: 2 }],
        }),
      ),
    );
    expect(got.templates).toEqual([
      { templateId: 11, votes: 40, rank: 2, fixedRank: false, created: '2026-11-20T12:00:00.000Z' },
      { templateId: 12, votes: 0, rank: 41, fixedRank: true, created: '2026-11-20T12:00:00.000Z' },
      { templateId: 13, votes: 3, rank: null, fixedRank: false, created: '2026-11-20T12:00:00.000Z' },
    ]);
    expect(got.info.get(11)?.name).toBe('Synthetic Duel');
    expect(got.settings?.votesUnlocked).toBe(4);
    expect(got.myVotes).toEqual([{ playerId: 123456, templateId: 11, votes: 2 }]);
  });

  it('lists voters by id and name, leaving zero votes and nested records out', () => {
    const got = readTemplateVoters(
      bundle,
      bytes((w) =>
        writeTemplateVotesReturn(
          w,
          [
            { id: 111, name: 'Ann', clan: 'Hidden Clan', votes: 3 },
            { id: 222, name: 'Ben', votes: 0 },
          ],
          11,
        ),
      ),
    );
    expect(got).toEqual([{ playerId: 111, name: 'Ann', votes: 3 }]);
    expect(JSON.stringify(got)).not.toContain('Hidden Clan');
  });
});

describe('readLeaderboard and readTemplateLengths (#638)', () => {
  it('numbers the rows from the start rank, with id, name and rating only', () => {
    const got = readLeaderboard(
      bundle,
      bytes((w) =>
        writeLeaderboardReturn(
          w,
          50,
          [
            { id: 111, name: 'Ann', rating: 1800.25, clan: 'Hidden Clan' },
            { id: 222, name: 'Ben', rating: 1790 },
          ],
          1234,
        ),
      ),
    );
    expect(got).toEqual({
      rows: [
        { rank: 51, playerId: 111, name: 'Ann', rating: 1800.25 },
        { rank: 52, playerId: 222, name: 'Ben', rating: 1790 },
      ],
      total: 1234,
    });
    expect(JSON.stringify(got)).not.toContain('Hidden Clan');
  });

  it('reads the template lengths dict', () => {
    expect([...readTemplateLengths(bytes((w) => writeTemplateLengthsReturn(w, [[11, 2880.5], [12, 90]])))]).toEqual([
      [11, 2880.5],
      [12, 90],
    ]);
    expect(readTemplateLengths(bytes((w) => w.bool(false))).size).toBe(0);
    expect(readTemplateLengths(bytes((w) => w.bool(true).int32(-1))).size).toBe(0);
    // A length that is not a finite number is left out.
    expect([...readTemplateLengths(bytes((w) => writeTemplateLengthsReturn(w, [[11, Number.NaN], [12, 60]])))]).toEqual([[12, 60]]);
  });
});

// Hand-built decoded records (`$type` plus fields in read order), for shapes the synthetic bundle cannot produce.
const rec = (type: string, values: unknown[]): Record<string, unknown> => {
  const o: Record<string, unknown> = { $type: type };
  values.forEach((v, i) => {
    o[`f${i}`] = v;
  });
  return o;
};
const fake = (out: unknown) => ({ readClass: () => out });
const present = () => bytes((w) => w.bool(true));
const settingsRec = (over: Record<number, unknown> = {}) => {
  const f: unknown[] = [4, null, 5, 2, 1, true, 123456, null, '{}', null, 1, 5, '{}', null, 3];
  for (const [k, v] of Object.entries(over)) f[Number(k)] = v;
  return rec(PLAYER_SETTINGS, f);
};
const infoRec = (id: unknown, name: unknown, mapId: unknown) => rec(GAME_TEMPLATE_INFO, [0, 0, 0, 0, id, 0, mapId, 0, name, 0, 0, 0, 0, 0]);

describe('quickmatch readers: malformed and edge records (#638)', () => {
  it('a record of another type, another field count, or without a required integer throws', () => {
    expect(() => readQuickmatchSettings(fake('nope'), present())).toThrow(/expected a GetQuickmatchSettingsReturn/);
    expect(() => readQuickmatchSettings(fake(rec(GET_SETTINGS_RETURN, [null, null])), present())).toThrow(/has 2 fields, not 3/);
    expect(() => readQuickmatchSettings(fake(rec(GET_SETTINGS_RETURN, [null, settingsRec({ 6: 'me' }), null])), present())).toThrow(/no player id/);
  });

  it('a settings reply without the settings throws; an unlocked list that is not a list reads as empty', () => {
    expect(() => readQuickmatchSettings(fake(rec(GET_SETTINGS_RETURN, [null, null, null])), present())).toThrow(/no settings/);
    const got = readQuickmatchSettings(fake(rec(GET_SETTINGS_RETURN, [null, settingsRec({ 5: 'yes', 8: '"str"' }), 'templates'])), present());
    expect(got.unlocked).toEqual([]);
    expect(got.settings.newTemplatesOnByDefault).toBe(false);
    expect(got.settings.ratings).toEqual({});
  });

  it('a template info whose name or map is not of its kind reads it as null', () => {
    const got = readQuickmatchSettings(fake(rec(GET_SETTINGS_RETURN, [null, settingsRec(), [infoRec(11, 42, 'map'), null]])), present());
    expect(got.unlocked).toEqual([{ id: 11, name: null, mapId: null }]);
  });

  it('ratings whose entries are not records are skipped', () => {
    expect(parseRatings('{"Global":1500,"MD":{"r":1400}}')).toEqual({ MD: 1400 });
    expect(parseRatings(7)).toEqual({});
  });

  it('templates: no result throws; no settings is null; a creation time that is not a date is null', () => {
    expect(() => readQuickmatchTemplates(bundle, bytes((w) => w.bool(false)))).toThrow(/no result/);
    const tmpl = rec(QUICKMATCH_TEMPLATE, [5, null, 'yesterday', null, null, null, null, 'top', 'no', null, 11]);
    const got = readQuickmatchTemplates(fake(rec(GET_TEMPLATES_RETURN, [null, [tmpl], null, null])), present());
    expect(got).toEqual({
      templates: [{ templateId: 11, votes: 5, rank: null, fixedRank: false, created: null }],
      info: new Map(),
      settings: null,
      myVotes: [],
    });
  });

  it('voters: no result is empty; malformed name entries are skipped and the voter keeps a null name', () => {
    expect(readTemplateVoters(bundle, bytes((w) => w.bool(false)))).toEqual([]);
    const vote = (id: number, votes: number) => rec(TEMPLATE_VOTE, [votes, id, 11]);
    const named = rec(PLAYER_INFO2, [null, null, false, 0, 'Cal', 0, 0, 0]);
    const nameless = rec(PLAYER_INFO2, [null, null, false, 0, 99, 0, 0, 0]);
    const got = readTemplateVoters(
      fake(rec(GET_VOTES_RETURN, [['junk', [1], ['x', named], [333, named], [444, nameless], [555, null]], [vote(333, 1), vote(444, 2), vote(555, 1), vote(666, 4)]])),
      present(),
    );
    expect(got).toEqual([
      { playerId: 333, name: 'Cal', votes: 1 },
      { playerId: 444, name: null, votes: 2 },
      { playerId: 555, name: null, votes: 1 },
      { playerId: 666, name: null, votes: 4 },
    ]);
    expect(readTemplateVoters(fake(rec(GET_VOTES_RETURN, [null, [vote(1, 1)]])), present())).toEqual([{ playerId: 1, name: null, votes: 1 }]);
  });

  it('leaderboard: no result throws; a row without a rating throws', () => {
    expect(() => readLeaderboard(bundle, bytes((w) => w.bool(false)))).toThrow(/no result/);
    const row = rec(LEADERBOARD_PLAYER, [null, 111, 'high']);
    expect(() => readLeaderboard(fake(rec(LEADERBOARD, [0, [row], 1])), present())).toThrow(/has no rating/);
  });
});
