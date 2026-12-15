// A war.app mod's stored data (`Mod.PublicGameData`, `Mod.PlayerGameData`), as the web client keeps it:
// one XML string per mod id. Read from the client bundle (its mod-table serializer and parser), the
// format VERIFIED live 2026-11-23 on a lobby's public data (mod 336's table):
//
//   <m><e k="s|ModVersion" v="s|3.0" /><e k="s|Map"><v><e k="d|2.0" v="d|665.0" /></v></e></m>
//
// Each `<e>` is one key and value of a Lua table: a scalar in an attribute (`s|` text, `i|` integer,
// `d|`/`f|` number, `b|1`/`b|0` a bool, `null`), or a nested table as a child element (`<v>`, or `<k>`
// for a table key) holding its own `<e>` entries. Lua arrays are tables keyed 1..n.
//
// Pure. Never throws: a document this parser does not understand is `undefined` (unknown).

/** One value of a mod table. */
export type ModValue = string | number | boolean | null | ModTable;
/** One Lua table: its keys (text or numbers) in document order. */
export type ModTable = Map<string | number, ModValue>;

interface Node {
  name: string;
  attrs: Map<string, string>;
  children: Node[];
}

const ENTITY: Record<string, string> = { quot: '"', amp: '&', lt: '<', gt: '>', apos: "'" };

/** An attribute value with its XML escapes undone; `undefined` on an escape this parser does not know. */
function unescapeXml(s: string): string | undefined {
  let bad = false;
  const out = s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (_, e: string) => {
    if (e.startsWith('#x')) return String.fromCodePoint(parseInt(e.slice(2), 16));
    if (e.startsWith('#')) return String.fromCodePoint(parseInt(e.slice(1), 10));
    const v = ENTITY[e];
    if (v === undefined) bad = true;
    return v ?? '';
  });
  // A bare `&` (no entity after it) is not well-formed XML.
  if (bad || /&(?!(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);)/.test(s)) return undefined;
  return out;
}

/** The element tree of `xml` (its root), or `undefined` when it is not well formed as far as this reads. */
function parseXml(xml: string): Node | undefined {
  const tag = /<\?[^>]*\?>|<(\/?)([A-Za-z_][\w.-]*)((?:\s+[A-Za-z_][\w.-]*\s*=\s*"[^"]*")*)\s*(\/?)>|([^<]+)/gy;
  const attr = /([A-Za-z_][\w.-]*)\s*=\s*"([^"]*)"/g;
  const stack: Node[] = [];
  let root: Node | undefined;
  let m: RegExpExecArray | null;
  let at = 0;
  while (at < xml.length) {
    tag.lastIndex = at;
    m = tag.exec(xml);
    if (!m) return undefined;
    at = tag.lastIndex;
    if (m[0].startsWith('<?')) continue;
    if (m[5] !== undefined) {
      // Text between elements: only whitespace belongs in this format.
      if (m[5].trim()) return undefined;
      continue;
    }
    const [, close, name, attrs, self] = m;
    if (close) {
      const top = stack.pop();
      if (!top || top.name !== name) return undefined;
      if (!stack.length) {
        if (root) return undefined;
        root = top;
      }
      continue;
    }
    const node: Node = { name: name!, attrs: new Map(), children: [] };
    for (const a of attrs!.matchAll(attr)) {
      const v = unescapeXml(a[2]!);
      if (v === undefined) return undefined;
      node.attrs.set(a[1]!, v);
    }
    if (stack.length) stack[stack.length - 1]!.children.push(node);
    if (self) {
      if (!stack.length) {
        if (root) return undefined;
        root = node;
      }
    } else stack.push(node);
  }
  return stack.length ? undefined : root;
}

/** Text as an attribute value, so that {@link unescapeXml} gives it back; throws on a character XML 1.0 cannot carry. */
function escapeXml(s: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: exactly the characters XML 1.0 forbids, and lone surrogates.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s)) {
    throw new RangeError('a mod table text holds a character XML cannot carry');
  }
  return s.replace(/[&<>"\t\n\r]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : `&#${c.charCodeAt(0)};`));
}

function scalarText(v: Exclude<ModValue, ModTable>): string {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return v ? 'b|1' : 'b|0';
  if (typeof v === 'string') return `s|${v}`;
  if (!Number.isFinite(v)) throw new RangeError(`a mod table number must be finite: ${v}`);
  return Number.isInteger(v) && Math.abs(v) <= 0x7fffffff ? `i|${v}` : `d|${v}`;
}

/**
 * A table as the client's serializer writes it (read from the bundle, UNVERIFIED live): the payload of a mod's
 * custom message. {@link parseModTable} reads it back. Throws a `RangeError` on a value the format cannot carry.
 */
export function modTableXml(t: ModTable): string {
  const entries = (x: ModTable): string =>
    [...x]
      .map(([k, v]) => {
        const key = `<e k="${escapeXml(scalarText(k))}"`;
        return v instanceof Map ? `${key}><v>${entries(v)}</v></e>` : `${key} v="${escapeXml(scalarText(v))}" />`;
      })
      .join('');
  return `<m>${entries(t)}</m>`;
}

const NOT = Symbol('not understood');

/** One scalar as the client's parser reads it. */
function scalar(s: string): Exclude<ModValue, ModTable> | typeof NOT {
  if (s === 'null') return null;
  const kind = s.slice(0, 2);
  const body = s.slice(2);
  if (kind === 's|') return body;
  if (kind === 'i|') {
    const n = Number.parseInt(body, 10);
    return Number.isFinite(n) ? n : NOT;
  }
  if (kind === 'd|' || kind === 'f|') {
    const n = Number(body);
    return body.trim() !== '' && Number.isFinite(n) ? n : NOT;
  }
  if (kind === 'b|') return s === 'b|1';
  return NOT;
}

/** A table element's `<e>` entries, as the client's parser reads them. */
function tableOf(node: Node): ModTable | undefined {
  const out: ModTable = new Map();
  for (const e of node.children) {
    if (e.name !== 'e') continue;
    const part = (n: 'k' | 'v'): ModValue | typeof NOT => {
      const a = e.attrs.get(n);
      if (a !== undefined) return scalar(a);
      const child = e.children.find((c) => c.name === n);
      if (!child) return NOT;
      return tableOf(child) ?? NOT;
    };
    const k = part('k');
    const v = part('v');
    if (k === NOT || v === NOT) return undefined;
    if (typeof k !== 'string' && typeof k !== 'number') return undefined;
    out.set(k, v);
  }
  return out;
}

/**
 * A mod's stored table from its XML; `undefined` when the text is not one this parser understands. `anyRoot`: read the
 * root's entries whatever the root is called, as the client's parser does — a mod's settings (`Mod.Settings`, a game's
 * `ModGame.SettingsSerialized`, #860) are `<Root/>` until the host saves some, and are otherwise written under `m`; the
 * stored data keep the stricter check.
 */
export function parseModTable(xml: string, opts: { anyRoot?: boolean } = {}): ModTable | undefined {
  try {
    const root = parseXml(xml);
    if (!root || (!opts.anyRoot && root.name !== 'm')) return undefined;
    return tableOf(root);
  } catch {
    return undefined;
  }
}

/** A Lua array (a table keyed 1..n) as a list; `undefined` when `v` is no such table. An empty table is `[]`. */
export function luaArray(v: ModValue | undefined): ModValue[] | undefined {
  if (!(v instanceof Map)) return undefined;
  const out: ModValue[] = [];
  for (let i = 1; i <= v.size; i++) {
    if (!v.has(i)) return undefined;
    out.push(v.get(i)!);
  }
  return out;
}

/** A table's integer field; `undefined` when absent or not an integer. */
export function intField(t: ModTable, key: string): number | undefined {
  const v = t.get(key);
  return typeof v === 'number' && Number.isInteger(v) ? v : undefined;
}

/** #860: the most entries one table shows, all tables of one view together, and how deep tables nest in a view. */
export const MOD_VIEW_TABLE_ENTRIES = 40;
export const MOD_VIEW_TOTAL_ENTRIES = 200;
export const MOD_VIEW_DEPTH = 4;
/** The key a view puts where it stopped. */
const MORE = '…';
/** A key shown as it is: a plain name (any other key is third-party text and goes through `text`). */
const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,40}$/;

/**
 * #860: a mod table as plain keys and values for a tool result, bounded: at most {@link MOD_VIEW_TABLE_ENTRIES} entries
 * per table and {@link MOD_VIEW_TOTAL_ENTRIES} in all, tables nested at most {@link MOD_VIEW_DEPTH} deep (where it stops,
 * a `…` entry says what was left out). A Lua array (keys 1..n) shown whole is a list. Every string value, and every key
 * that is not a plain name, goes through `text` (the caller's untrusted-text cleaner): a mod's tables are written by its
 * author's code and the game's host. Pure.
 */
export function modTableView(t: ModTable, text: (s: string) => string): unknown {
  let budget = MOD_VIEW_TOTAL_ENTRIES;
  const value = (v: ModValue, depth: number): unknown => {
    if (!(v instanceof Map)) return typeof v === 'string' ? text(v) : v;
    if (depth >= MOD_VIEW_DEPTH) return { [MORE]: `a table of ${v.size} ${v.size === 1 ? 'entry' : 'entries'} not shown` };
    const list = luaArray(v);
    const shown: [string, unknown][] = [];
    for (const [k, x] of v) {
      if (shown.length >= MOD_VIEW_TABLE_ENTRIES || budget <= 0) break;
      budget--;
      const key = typeof k === 'number' ? String(k) : PLAIN_KEY.test(k) ? k : text(k);
      shown.push([key, value(x, depth + 1)]);
    }
    const left = v.size - shown.length;
    if (list?.length && !left) return shown.map(([, x]) => x);
    if (left) shown.push([MORE, `${left} more ${left === 1 ? 'entry' : 'entries'}`]);
    // Own data properties only: a key such as `__proto__` stays a key and never sets a prototype.
    return Object.fromEntries(shown);
  };
  return value(t, 0);
}
