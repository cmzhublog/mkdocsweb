import { normalizeEscapedLinks } from './escaped-links.ts';
import { clipboardMarkdown } from './markdown-paste-source.ts';
/** Recognize table paragraphs saved as escaped plain text by older rich paste. */
export function normalizeEditorMarkdown(markdown: string): string {
  return normalizeEscapedLinks(clipboardMarkdown(markdown, true) ?? markdown);
}
