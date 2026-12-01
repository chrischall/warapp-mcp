// Third-party text made safe to show beside instructions. A leaf module (no imports) so the
// protocol layer can clean war.app's own error text without depending on the tools layer;
// src/tools/common.ts re-exports it.

/** The most characters of one third-party name `untrustedText` keeps (the ellipsis included). */
export const UNTRUSTED_NAME_MAX = 80;

/** The delimiters `untrustedText` wraps a name in: never produced by the text inside. */
export const OPEN = '⟦';
export const CLOSE = '⟧';

/**
 * Third-party text (a game, player, territory or bonus name; a chat line) made
 * safe to show beside instructions — in a confirmation preview, which sits next
 * to the confirmToken, or in a thrown error, neither of which is inside the
 * untrusted-content envelope. The text is NFKC-normalised first (folding
 * fullwidth and other compatibility forms onto plain ones), control and format
 * characters and every other default-ignorable code point go (zero-width
 * characters, bidi controls, tag characters, variation selectors, Hangul
 * fillers: anything that renders as nothing and could hide text inside the
 * delimiters; line breaks become spaces), whitespace collapses, the ASCII and
 * typographic quote marks, the primes and the backtick become look-alike letters
 * so the text cannot close the quoting around it, the ⟦ ⟧ delimiter becomes
 * ASCII brackets, every other non-ASCII character in the Unicode opening,
 * closing, initial-quote and final-quote punctuation categories is removed (so
 * no bracket that could pass for the delimiter survives; a quote-like letter
 * outside those categories may, which is harmless — the delimiter is what marks
 * where the text ends), the length is capped with an ellipsis, and the result is
 * wrapped in ⟦ ⟧.
 */
export function untrustedText(value: unknown, max = UNTRUSTED_NAME_MAX): string {
  let raw: string;
  try {
    raw = String(value ?? '');
  } catch {
    raw = '';
  }
  const cleaned = raw
    .normalize('NFKC')
    .replace(/[\r\n\t\v\f\u0085\u2028\u2029]/g, ' ')
    .replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '')
    .replace(/["“”„‟″‴‶‷〝〞〟⹂«»]/g, 'ʺ')
    .replace(/['`‘’‚‛′‵‹›]/g, 'ʼ')
    .replace(/⟦/g, '[')
    .replace(/⟧/g, ']')
    .replace(/[\p{Ps}\p{Pe}\p{Pi}\p{Pf}]/gu, (c) => (c.charCodeAt(0) < 0x80 ? c : ''))
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...cleaned];
  const capped = chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : cleaned;
  return `${OPEN}${capped}${CLOSE}`;
}
