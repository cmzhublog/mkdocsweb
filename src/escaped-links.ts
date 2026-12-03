/** Compatibility for imported links and the fully escaped text saved by older rich editors.
 * Keep code, HTML and all unrelated Markdown byte-for-byte intact.
 */
function links(text: string): string {
  return text.replace(
    /(?<![!\\])(?:\[([^\]\r\n]+)\]|\\\[([^\]\r\n]+?)\\\])\\\((https?(?:\\)?:[^\s<>()]*?)\\?\)/gi,
    (original, label: string | undefined, savedLabel: string | undefined, destination: string) => {
      const href = destination.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1');
      try {
        const url = new URL(href);
        if (
          !['https:', 'http:'].includes(url.protocol) ||
          !url.hostname ||
          url.username ||
          url.password
        )
          return original;
      } catch {
        return original;
      }
      // The match excludes whitespace and parentheses from the destination.
      return `[${label ?? savedLabel}](${href})`;
    },
  );
}
function inline(text: string): string {
  const protectedParts =
    /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|<!--[\s\S]*?-->|<([a-z][a-z0-9-]*)\b[^>]*>[\s\S]*?<\/\2\s*>|<[^>\n]*>/gi;
  let result = '',
    end = 0;
  for (const match of text.matchAll(protectedParts)) {
    result += links(text.slice(end, match.index)) + match[0];
    end = match.index! + match[0].length;
  }
  return result + links(text.slice(end));
}
export function normalizeEscapedLinks(markdown: string): string {
  let result = '',
    pending = '',
    fence = '',
    length = 0;
  const flush = () => {
    result += inline(pending);
    pending = '';
  };
  for (const line of markdown.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const candidate = line
      .replace(/^(?: {0,3}>[ \t]?)+/, '')
      .replace(/^ {0,3}(?:[-+*]|\d+[.)])[ \t]+/, '');
    const marker = /^ {0,3}(`{3,}|~{3,})(.*?)(?:\r?\n)?$/.exec(candidate);
    if (fence) {
      result += line;
      if (marker && marker[1][0] === fence && marker[1].length >= length && !marker[2].trim())
        fence = '';
    } else if (marker) {
      flush();
      fence = marker[1][0];
      length = marker[1].length;
      result += line;
    } else if (/^(?: {4}|\t)/.test(line)) {
      flush();
      result += line;
    } else pending += line;
  }
  flush();
  return result;
}
