/** Shorten display text to at most `max` UTF-16 units without cutting a surrogate pair in half. */
export function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  let end = max - 1;
  const last = value.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return value.slice(0, end) + '…';
}

/** Strip Markdown noise from a single line for previews and notifications. */
function lineWords(line: string): string {
  return line
    .replace(/^[ \t]*(?:`{3,}|~{3,}).*$/, '')
    .replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/, '')
    .replace(/^[ \t]*\|.*$/, row => row.replace(/\|/g, ' '))
    .replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/\[([^\]\n]+)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, '$1')
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?)/, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/`([^`\n]+)`/g, '$1')
    .replace(/\s+/g, ' ').trim();
}

/**
 * A cat's Markdown as one line of everyday words, for the contact list's
 * preview and for search snippets: the marks that would show as noise there
 * (fences, table rules and pipes, heading / quote / list markers, bold, inline
 * code, link targets) are dropped, the words stay. Display only.
 */
export function plainLine(value: string): string {
  return value.split(/\r?\n/).map(lineWords).filter(Boolean).join(' ');
}

/**
 * The first non-empty visible line of a cat's reply (with code-fence delimiter
 * lines, table separator lines and Markdown noise stripped per line, and
 * optionally the speaking cat's own standalone paw signature when `catName` is
 * given), clipped to `max` UTF-16 units. Used for desktop notification bodies.
 */
export function firstPlainLine(raw: string, max = 140, catName?: string): string {
  let fence = '';
  for (const line of raw.split(/\r?\n/)) {
    const mark = /^[ \t>]*(?:(?:[-+*]|\d+[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/.exec(line);
    if (mark) {
      const marker = mark[1]!;
      if (!fence) {
        if (marker[0] !== '`' || !mark[2]!.includes('`')) { fence = marker; continue; }
      } else if (marker[0] === fence[0] && marker.length >= fence.length && !mark[2]!.trim()) {
        fence = '';
        continue;
      }
    }
    if (!fence && catName) {
      const own = /^ {0,3}\[([^\[\]\r\n/]{1,80})(?:\/[^\[\]\r\n]{0,80})?\s?🐾\][ \t]*$/u.exec(line);
      if (own && own[1]!.trim() === catName) continue;
    }
    const cleaned = lineWords(line);
    if (cleaned) return clip(cleaned, max);
  }
  return '';
}

/** The first non-empty line as typed (collapsing internal runs of spaces/tabs), clipped to `max`. */
export function firstRawLine(raw: string, max = 140): string {
  for (const line of raw.split(/\r?\n/)) {
    const cleaned = line.replace(/\s+/g, ' ').trim();
    if (cleaned) return clip(cleaned, max);
  }
  return '';
}
