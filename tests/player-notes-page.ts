// A synthetic war.app private-notes page in the shape seen live (docs/WARAPP-API.md "Private notes page"), with
// personal lines and controls around the note that must never come through. All names, ids and text are made up.
export const PRIVACY_LINE = 'Nobody can read what you enter here except you.';

export interface NotesPage {
  /** The raw (HTML-escaped) contents of TextArea_0. */
  raw?: string;
  /** The rendered display element's contents. */
  display?: string;
  title?: string;
  h1?: string;
  line?: string;
  /** Replaces the whole editor block. */
  post?: string;
}

export const editor = (raw: string, display = raw) =>
  `<table id="PostTbl_0"><tr><td><div><font>: 1/2/2026 10:00:00</font></div>
<div id="PostForDisplay_0">${display}</div>
<div id="PostForEdit_0" style="display:none"><textarea id="TextArea_0" rows="10" cols="80">${raw}</textarea></div></td></tr></table>`;

export const notesPage = (p: NotesPage = {}): string => `<!DOCTYPE html><html><head>
<title>${p.title ?? 'Private Notes - Bob &amp; Co - War.app'}</title>
<script>var x = '<textarea id="TextArea_0">from a script</textarea>';</script></head>
<body><!-- <textarea id="TextArea_0">from a comment</textarea> -->
<div>Plays from Springfield, Nowhereland</div><input id="Email" value="test@example.com">
<h1>${p.h1 ?? 'Private Notes on <a href="/Profile?p=7176543229">Bob &amp; Co</a>'}</h1>
<p>${p.line ?? PRIVACY_LINE}</p>
${p.post ?? editor(p.raw ?? '', p.display)}
<textarea id="OtherBox">another box</textarea></body></html>`;

/** A synthetic Profile page whose "Private Notes" link carries `notesId` (no link when undefined). */
export const profilePage = (notesId?: number, name = 'Bob &amp; Co'): string => `<!DOCTYPE html><html><head>
<title>${name} - War.app - Strategy game</title></head><body><h1>${name}</h1>
<big><b>Level 55</b></big><br /><font class="text-muted">Bio:</font> <a href="https://example.com/">a link</a>
<div>Plays from Springfield, Nowhereland</div>
${notesId === undefined ? '' : `<a class="btn" href="/Discussion/Notes?p=${notesId}">Private Notes</a>`}</body></html>`;
