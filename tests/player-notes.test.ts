// The owner's private note on a player: the page's URL and its parser. Synthetic pages only.
import { describe, expect, it } from 'vitest';
import { notesUrl, parseNotesPage, profileOfToken } from '../src/player-notes.js';
import { MAX_PAGE_CHARS } from '../src/scout.js';
import { editor, notesPage, profilePage } from './player-notes-page.js';

describe('notesUrl', () => {
  it('asks by the bare player id, never the token', () => {
    expect(notesUrl('7176543229')).toBe('https://war.app/Discussion/Notes?p=765432');
    expect(notesUrl('0412345601')).toBe('https://war.app/Discussion/Notes?p=123456');
    expect(notesUrl('7176543229')).not.toContain('7176543229');
  });

  it.each(['', 'Bob', '1234', '71765432x9', '7176543229&x=1', '-176543229', '1'.repeat(21), '7100029'])('refuses %j', (bad) => {
    expect(() => notesUrl(bad)).toThrow(/not a war\.app/);
  });
});

describe('profileOfToken', () => {
  const TOKEN = '7176543229';
  const page = profilePage(765432);

  it.each([
    ['relative', page],
    ['absolute', page.replace('href="/Disc', 'href="https://war.app/Disc')],
    ['single-quoted, with another argument', page.replace(/href="(\/Disc[^"]*)"/, "href='/Discussion/Notes?x=1&amp;p=765432'")],
  ])('a profile whose notes link carries the id in the token confirms it (%s)', (_what, html) => {
    expect(profileOfToken(html, TOKEN)).toEqual({ name: 'Bob & Co' });
  });

  it.each([
    ['nothing', ''],
    ['a page that is not a profile', page.replace('Level 55', 'Sign in')],
    ['no notes link', profilePage()],
    ["another player's notes link", profilePage(65432)],
    ['a longer id', profilePage(7654321)],
    ['two notes links to different players', page.replace('</body>', '<a href="/Discussion/Notes?p=999">x</a></body>')],
    ['a notes link with no id', page.replace('</body>', '<a href="/Discussion/Notes">x</a></body>')],
    ['a page over the size cap', page + ' '.repeat(MAX_PAGE_CHARS)],
  ])('%s does not confirm it', (_what, html) => {
    expect(profileOfToken(html, TOKEN)).toBeUndefined();
  });

  it('stays fast on hostile input', () => {
    for (const s of ['<a ', '<a href="', '<a href="/Discussion/Notes?p=']) {
      const t = performance.now();
      profileOfToken('<big><b>Level 5</b></big>' + s.repeat(Math.floor((MAX_PAGE_CHARS - 40) / s.length)), TOKEN);
      expect(performance.now() - t, s).toBeLessThan(2000);
    }
  });
});

describe('parseNotesPage', () => {
  it('reads the raw text alone', () => {
    expect(parseNotesPage(notesPage({ raw: 'keeps truces' }))).toEqual({ status: 'note', text: 'keeps truces' });
  });

  it('decodes entities once, keeps lines and BBCode, and drops the line break HTML drops', () => {
    const raw = '\n[b]Fast[/b] &amp; &quot;fair&quot; &#39;26\r\n&lt;textarea id=&quot;TextArea_0&quot;&gt; &amp;lt;';
    expect(parseNotesPage(notesPage({ raw }))).toEqual({
      status: 'note',
      text: '[b]Fast[/b] & "fair" \'26\r\n<textarea id="TextArea_0"> &lt;',
    });
  });

  it.each(['', ' \n\t ', '&nbsp;', '&#8203;'])('an empty or blank note (%j) is none', (raw) => {
    expect(parseNotesPage(notesPage({ raw, display: '' }))).toEqual({ status: 'none' });
  });

  it('a cleared note is none: the edited line in the display element is not the note', () => {
    expect(parseNotesPage(notesPage({ raw: '', display: 'Edited 1/2/2026 10:00:00' }))).toEqual({ status: 'none' });
  });

  it('lets nothing outside the note through', () => {
    const seen = JSON.stringify(parseNotesPage(notesPage({ raw: 'x', display: 'x<br>Edited 1/2/2026' })));
    expect(seen).toBe('{"status":"note","text":"x"}');
  });

  const TWO = `${editor('one')}${editor('two')}`;
  it.each<[string, string]>([
    ['nothing', ''],
    ['a signed-out page', '<html><head><title>Sign in - War.app</title></head><body><h1>Sign in</h1><form></form></body></html>'],
    ['an error page', '<html><head><title>Error</title></head><body><h1>Server Error</h1></body></html>'],
    ['another page with the same box', notesPage({ title: 'Forum - War.app', raw: '' })],
    ['another heading', notesPage({ h1: 'Discussion', raw: 'x' })],
    ['a second heading', notesPage({ h1: 'Private Notes on Bob</h1><h1>Other', raw: 'x' })],
    ['no line saying only I can read it', notesPage({ line: 'Everybody can read this.', raw: 'x' })],
    ['no editor', notesPage({ post: '' })],
    ['two editors', notesPage({ post: TWO })],
    ['an editor whose box is missing', notesPage({ post: '<div id="PostForDisplay_0">x</div>' })],
    ['no display element', notesPage({ post: '<textarea id="TextArea_0">x</textarea>' })],
    ['two display elements', notesPage({ post: `${editor('x')}<div id="PostForDisplay_1"></div>` })],
    ['a box that is not a textarea', notesPage({ post: '<div id="PostForDisplay_0"></div><div id="TextArea_0"></div>' })],
    ['a box used twice', notesPage({ post: `${editor('')}<div id=TextArea_0></div>` })],
    ['a page cut off in the note', notesPage({ raw: 'half a note' }).split(' note</textarea>')[0]!],
    ['a page cut off in a tag', notesPage({ raw: '' }).replace(/<textarea id="OtherBox">[\s\S]*/, '<textarea id="Oth')],
    ['a page over the size cap', notesPage({ raw: 'x' }) + ' '.repeat(MAX_PAGE_CHARS)],
  ])('%s is unreadable, never none', (_what, html) => {
    expect(parseNotesPage(html)).toEqual({ status: 'unreadable' });
  });

  it('stays fast on hostile input', () => {
    for (const s of ['<', '<a "', '<!--', '<textarea ', '<h1>', "<a b='"]) {
      const t = performance.now();
      parseNotesPage(s.repeat(Math.floor((MAX_PAGE_CHARS - 10) / s.length)));
      expect(performance.now() - t, s).toBeLessThan(2000);
    }
  });
});
