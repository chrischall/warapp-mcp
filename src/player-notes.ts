// The signed-in account's own private note on a player, from war.app's server-rendered page
// `/Discussion/Notes?p=<bare player id>` (docs/WARAPP-API.md "Private notes page"). The page is asked for by the bare
// in-game id, never the invite token (which wraps it in check digits, and redirects or fails there).
//
// Only the raw text of `TextArea_0` is ever read: the rendered `PostForDisplay_0` adds an "Edited <date>" line that is
// not the owner's words, and the header's time is not a written date. The page is untrusted input, so it is walked once
// as tags (comments and script bodies skipped, so an id inside them is no element), and it must be recognisably the
// notes page with exactly one of each element. Anything else (a redirect's page, an error, a signed-out page, a page cut
// short) is `unreadable`, which is never the same answer as `none`.
import { McpToolError } from '@chrischall/mcp-utils';
import { cleanNoteText } from './game-note-store.js';
import { inGameId } from './live.js';
import { checkToken, cleanHtmlText, decodeEntities, MAX_PAGE_CHARS } from './scout.js';

/** The bare in-game id of an invite token (= GameFeed player id); refused when there is none in it. */
export function bareId(token: string): number {
  const id = inGameId({ id: Number(checkToken(token)), feedId: token });
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new McpToolError(`${JSON.stringify(token)} is not a war.app invite token (a GameFeed player id).`, {
      hint: 'Pass the player id from warapp_get_game, or game_id plus the player name.',
    });
  }
  return id;
}

/** The notes page of the player with this invite token. */
export const notesUrl = (token: string): string => `https://war.app/Discussion/Notes?p=${bareId(token)}`;

export type NotesPageRead = { status: 'note'; text: string } | { status: 'none' } | { status: 'unreadable' };

const UNREADABLE: NotesPageRead = { status: 'unreadable' };
const PRIVACY_LINE = 'Nobody can read what you enter here except you.';
/** Elements whose body is text up to their own closing tag, never markup. */
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title']);
const SPACE = ' \t\n\r\f';

interface Tag {
  name: string;
  closing: boolean;
  id: string | undefined;
  end: number;
}

/** The tag starting at `at`, read as a browser reads one; `undefined` when the page ends inside it. Linear. */
function tagAt(html: string, at: number): Tag | undefined {
  const closing = html[at + 1] === '/';
  let i = at + (closing ? 2 : 1);
  const until = (stop: string): string => {
    const from = i;
    while (i < html.length && !stop.includes(html[i]!)) i++;
    return html.slice(from, i);
  };
  const skip = (chars: string) => {
    while (i < html.length && chars.includes(html[i]!)) i++;
  };
  const name = until(`${SPACE}/>`).toLowerCase();
  let id: string | undefined;
  for (;;) {
    skip(`${SPACE}/`);
    if (i >= html.length) return undefined;
    if (html[i] === '>') return { name, closing, id, end: i + 1 };
    const first = html[i++]!;
    const attr = (first + until(`${SPACE}/>=`)).toLowerCase();
    skip(SPACE);
    if (html[i] !== '=') continue;
    i++;
    skip(SPACE);
    const quote = html[i];
    let value: string;
    if (quote === '"' || quote === "'") {
      const shut = html.indexOf(quote, i + 1);
      if (shut < 0) return undefined;
      value = html.slice(i + 1, shut);
      i = shut + 1;
    } else {
      value = until(`${SPACE}>`);
    }
    if (attr === 'id' && id === undefined) id = decodeEntities(value);
  }
}

/** The note a page carries: `none` only when it is the notes page and its one text box is blank. */
export function parseNotesPage(html: string): NotesPageRead {
  if (html.length > MAX_PAGE_CHARS) return UNREADABLE;
  let title: string | undefined;
  let headings = 0;
  let headingText: string | undefined;
  let displays = 0;
  let boxes = 0;
  let raw: string | undefined;
  /** The page's text runs, and where the open heading's start. */
  const text: string[] = [];
  let headingFrom = -1;

  for (let pos = 0; pos < html.length; ) {
    const lt = html.indexOf('<', pos);
    text.push(html.slice(pos, lt < 0 ? html.length : lt));
    if (lt < 0) break;
    if (html.startsWith('<!--', lt)) {
      const shut = html.indexOf('-->', lt + 4);
      if (shut < 0) return UNREADABLE;
      pos = shut + 3;
      continue;
    }
    if (!/^<\/?[a-z]/i.test(html.slice(lt, lt + 3))) {
      // A doctype or another declaration runs to its `>`; any other `<` is text.
      const shut = /^<[!?/]/.test(html.slice(lt, lt + 2)) ? html.indexOf('>', lt) : lt;
      if (shut < 0) return UNREADABLE;
      pos = shut + 1;
      continue;
    }
    const tag = tagAt(html, lt);
    if (!tag) return UNREADABLE;
    pos = tag.end;
    if (tag.closing) {
      if (tag.name === 'h1' && headingFrom >= 0) {
        headingText = cleanHtmlText(text.slice(headingFrom).join(' '));
        headingFrom = -1;
      }
      continue;
    }
    if (tag.name === 'h1') {
      headings++;
      headingFrom = text.length;
    }
    if (tag.id?.startsWith('PostForDisplay_')) displays += tag.id === 'PostForDisplay_0' ? 1 : 2;
    const isBox = tag.id === 'TextArea_0';
    if (isBox) boxes++;
    if (!RAW_TEXT.has(tag.name)) continue;
    const closer = new RegExp(`</${tag.name}(?=[\\s/>])`, 'gi');
    closer.lastIndex = pos;
    const shut = closer.exec(html);
    if (!shut) return UNREADABLE;
    const body = html.slice(pos, shut.index);
    if (tag.name === 'title') title ??= cleanHtmlText(body);
    if (tag.name === 'textarea' && isBox) raw = body;
    pos = shut.index;
  }

  const isNotesPage =
    title?.startsWith('Private Notes - ') &&
    headings === 1 &&
    headingText?.startsWith('Private Notes on') &&
    cleanHtmlText(text.join(' ')).includes(PRIVACY_LINE);
  if (!isNotesPage || displays !== 1 || boxes !== 1 || raw === undefined) return UNREADABLE;
  // HTML drops one line break straight after `<textarea>`.
  const note = decodeEntities(raw.replace(/^\r?\n/, ''));
  return cleanNoteText(note) ? { status: 'note', text: note } : { status: 'none' };
}
