/** Resolve only browser web links; never execute a document-supplied scheme. */
export function webLinkURL(href: string, base: string): string | null {
  if (!href.trim() || href.trim().startsWith('#')) return null;
  try {
    const url = new URL(href, base);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** contenteditable anchors need explicit activation. Keep the writing tab open. */
export function bindEditorLinks(host: HTMLElement): () => void {
  const activate = (event: MouseEvent) => {
    // Alt-click and Shift-click remain available for placing/extending the caret.
    if (
      event.altKey ||
      event.shiftKey ||
      (event.type === 'mousedown'
        ? ![0, 1].includes(event.button)
        : event.type === 'auxclick'
          ? event.button !== 1
          : event.button !== 0)
    )
      return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest<HTMLAnchorElement>('a[href]');
    if (
      !anchor ||
      !host.contains(anchor) ||
      !anchor.closest(
        '.toastui-editor-ww-container .toastui-editor-contents, .toastui-editor-md-preview',
      )
    )
      return;
    const rich = anchor.closest('.toastui-editor-ww-container');
    const modified = event.ctrlKey || event.metaKey;
    if (event.type === 'mousedown' && (!rich || (!modified && event.button !== 1))) return;
    if (rich && event.type === 'auxclick') {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (rich && event.type === 'click') {
      if (modified) {
        event.preventDefault();
        event.stopPropagation();
      }
      return; // Modified navigation runs before selection can activate source editing.
    }
    if (!modified && event.type === 'click' && window.getSelection()?.isCollapsed === false) return;
    const href = anchor.getAttribute('href') ?? '';
    if (href.trim().startsWith('#')) return;
    event.preventDefault();
    event.stopPropagation();
    const url = webLinkURL(href, document.baseURI);
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  };
  host.addEventListener('mousedown', activate, true);
  host.addEventListener('click', activate, true);
  host.addEventListener('auxclick', activate, true);
  return () => {
    host.removeEventListener('mousedown', activate, true);
    host.removeEventListener('click', activate, true);
    host.removeEventListener('auxclick', activate, true);
  };
}
