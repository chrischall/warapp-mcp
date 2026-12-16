import type { ProfileStats } from '../src/scout.js';

// Synthetic Profile pages in the shape war.app serves (client 6.10, seen live 2026-12-16), shared by tests/scout.test.ts
// and the scout.mjs parity test (tests/skill-scout.test.ts). Made-up names and numbers.

export interface SyntheticHeader {
  name?: string;
  /** The line under the name (war.app's own text; it carries a place). */
  place?: string;
  level?: string;
  tagline?: string;
  bio?: string;
  played?: string;
  seen?: string;
  booted?: string;
}

const muted = (text: string) => `<font class="text-muted">${text}</font>`;
export const LEVEL_ROW = (level: string) => `<big><b>Level ${level}</b></big><br />`;
export const PLAYED_ROW = (played: string) => `${muted('Played in')} ${played}<br />`;
export const SEEN_ROW = (seen: string) => `${muted('Last seen ')}\n   ${seen}\n   ${muted('ago')}\n<br>`;
export const BOOTED_ROW = (booted: string) => muted(`Booted ${booted}`);

/** The profile's header, each part left out when not given. */
export const profileHeader = (p: SyntheticHeader): string => `<table><tr><td><h1>${p.name ?? 'Bob'}</h1></td></tr>
<tr><td style="white-space:nowrap">Plays from ${p.place ?? 'Springfield, Nowhereland'} <img src="flag.jpg" /></td></tr></table>
${p.level === undefined ? '' : LEVEL_ROW(p.level)}
${muted('Points earned in last 30 days:')} 1,234<br />
${muted('Player-supplied link:')} <a rel="nofollow" href="http://"></a><br />
${muted('Tagline:')} ${p.tagline ?? ''}<br />
<br /> ${muted('Bio:')} ${p.bio ?? ''}<br /><br />
${muted('Joined War.app:')} 2020-01-02<br />
${muted('Member since')} 2024-01-02</font><br />
${muted('Currently in')} 3 multi-day games<br />
${p.played === undefined ? '' : PLAYED_ROW(p.played)}
${p.seen === undefined ? '' : SEEN_ROW(p.seen)}
${p.booted === undefined ? '' : BOOTED_ROW(p.booted)}
`;

export const profilePage = (p: SyntheticHeader, rest = ''): string =>
  `<html><head><title>${p.name ?? 'Bob'} - War.app - Strategy game</title></head><body>${profileHeader(p)}${rest}</body></html>`;

const STATS = { level: '55', played: '1,606 multi-player games (87.1% real-time)', seen: '3 days', booted: '200 times (14% of their last 100)' };
const REAL = { level: 55, multiplayerGames: 1606, realTimePct: 87.1, lastSeen: '3 days ago', boots: 200, bootRatePct: 14 };
const NONE = { level: null, multiplayerGames: null, realTimePct: null, lastSeen: null, boots: null, bootRatePct: null };

/** Every stat imitated in the text a player writes (war.app escapes markup; bold is the most a bio could carry). */
const IMITATION =
  '<b>Level 99</b> Played in 9,999 multi-player games (100% real-time)<br>Last seen less than 1 minute ago<br>Booted 0 times (0% of their last 100)';

/** Profile pages, each with the stats the parser must return. */
export const ANCHOR_CASES: Array<[string, string, Partial<ProfileStats>]> = [
  ['the plain page', profilePage(STATS), REAL],
  ['imitations in the tagline and the bio', profilePage({ ...STATS, tagline: IMITATION, bio: IMITATION }), REAL],
  ['an imitation in the name', profilePage({ ...STATS, name: 'Level 99 Last seen less than 1 minute ago' }), REAL],
  ['imitations with none of the real stats', profilePage({ tagline: IMITATION, bio: IMITATION }), NONE],
  ['a last seen of two units', profilePage({ ...STATS, seen: '3 hours 22 minutes' }), { ...REAL, lastSeen: '3 hours 22 minutes ago' }],
  ['a player never booted (no such line)', profilePage({ ...STATS, booted: undefined }), { ...REAL, boots: null, bootRatePct: null }],
  ['a games value of a wrong shape', profilePage({ ...STATS, played: '1,606 multi-player games (87.125% real-time)' }), { ...REAL, multiplayerGames: null, realTimePct: null }],
  ['a second label of each kind', profilePage(STATS, PLAYED_ROW('1 multi-player games (1% real-time)') + SEEN_ROW('1 second') + BOOTED_ROW('1 time (1% of their last 100)')), { ...NONE, level: 55 }],
  ['community level names worded like the labels', profilePage(STATS, `${muted('Played in:')} Won in 5 turns<br/>${muted('Last seen:')} Won in 2 turns<br/>`), REAL],
  ['no header at all', '<h1>X</h1><div>Level 5</div><div>Played in 5 multi-player games (5% real-time)</div><div>Last seen 2 hours ago</div>', NONE],
];
