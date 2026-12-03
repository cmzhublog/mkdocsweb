import { lineAtBoundary } from './click-to-write.ts';
import { TextSelection } from 'prosemirror-state';
import { currentSourceBlock, replaceSourceBlock, hasSourceSyntax } from './active-line-model.ts';
import type { PluginContext } from '@toast-ui/editor';
import { blockMarkdown, markdownFragment } from './editor-markdown.ts';

/** One source input overlays the selected text block; the ProseMirror document stays structured. */
export function activeLineSource(
  { pmState, pmView }: PluginContext,
  options?: { host?: HTMLElement },
) {
  const key = new pmState.PluginKey('active-line-source');
  let range: { from: number; size: number } | null = null;
  let height = 0,
    visible = false;
  let refresh: (() => void) | undefined;
  let initialized = false;
  return {
    wysiwygPlugins: [
      () =>
        new pmState.Plugin({
          key,
          filterTransaction(tr) {
            // Constructor content is the baseline, never an undoable user deletion.
            if (!initialized) tr.setMeta('addToHistory', false);
            return true;
          },
          props: {
            decorations(state) {
              if (!visible || !range || !state.doc.nodeAt(range.from)) return null;
              const decorations = [];
              for (let pos = range.from; pos < range.from + range.size;) {
                const node = state.doc.nodeAt(pos);
                if (!node) break;
                decorations.push(
                  pmView.Decoration.node(pos, pos + node.nodeSize, {
                    class: pos === range.from ? 'active-source-original' : 'active-source-extra',
                    style: pos === range.from ? `min-height:${height}px` : '',
                  }),
                );
                pos += node.nodeSize;
              }
              return pmView.DecorationSet.create(state.doc, decorations);
            },
            handleDOMEvents: {
              focus() {
                queueMicrotask(() => refresh?.());
                return false;
              },
              compositionend() {
                setTimeout(() => refresh?.(), 50);
                return false;
              },
            },
          },
          view(view) {
            queueMicrotask(() => {
              initialized = true;
            });
            const host =
              options?.host ??
              view.dom.closest<HTMLElement>('.editor-instance') ??
              view.dom.parentElement!;
            const input = document.createElement('textarea');
            input.className = 'active-line-source';
            input.setAttribute('aria-label', '当前段落 Markdown 源码');
            input.spellcheck = false;
            input.hidden = true;
            const error = document.createElement('div');
            error.className = 'active-line-source-error';
            error.setAttribute('role', 'alert');
            error.hidden = true;
            const layer = document.createElement('div');
            layer.className = 'active-line-layer';
            layer.hidden = true;
            layer.append(input, error);
            host.append(layer);
            let applying = false,
              composing = false,
              scheduled = false,
              destroyed = false;
            let baseline = '',
              suspended = false,
              pointerDown = false;
            const redraw = () =>
              view.dispatch(view.state.tr.setMeta(key, true).setMeta('addToHistory', false));
            const position = () => {
              if (!visible || !range) return;
              const dom = view.nodeDOM(range.from);
              if (!(dom instanceof HTMLElement)) return;
              // The view may not be mounted when the plugin is constructed. Resolve the live scroll viewport here.
              const viewport =
                view.dom.closest<HTMLElement>('.toastui-editor-ww-container') ??
                view.dom.parentElement!;
              const r = dom.getBoundingClientRect(),
                h = host.getBoundingClientRect(),
                v = viewport.getBoundingClientRect();
              layer.style.left = `${v.left - h.left + host.scrollLeft}px`;
              layer.style.top = `${v.top - h.top + host.scrollTop}px`;
              layer.style.width = `${viewport.clientWidth}px`;
              layer.style.height = `${viewport.clientHeight}px`;
              const font = getComputedStyle(dom);
              input.style.fontFamily = font.fontFamily;
              input.style.fontSize = font.fontSize;
              input.style.fontWeight = font.fontWeight;
              input.style.fontStyle = font.fontStyle;
              input.style.lineHeight = font.lineHeight;
              input.style.letterSpacing = font.letterSpacing;
              input.style.left = `${r.left - v.left}px`;
              input.style.top = `${r.top - v.top}px`;
              input.style.width = `${r.width}px`;
              input.style.height = '0px';
              input.style.height = `${Math.max(input.scrollHeight, 32)}px`;
              error.style.left = input.style.left;
              error.style.top = `${r.top - v.top + input.scrollHeight}px`;
              const next = Math.ceil(input.scrollHeight);
              if (height !== next) {
                height = next;
                redraw();
              }
            };
            const hide = () => {
              if (!visible) return;
              visible = false;
              range = null;
              layer.hidden = true;
              input.hidden = true;
              error.hidden = true;
              redraw();
            };
            const commit = () => {
              if (!range || composing || input.value === baseline) return true;
              try {
                const { state } = view;
                const fragment = markdownFragment(input.value, state);
                const from = range.from;
                const { tr, size } = replaceSourceBlock(state, from, range.size, fragment);
                range = { from, size };
                baseline = input.value;
                applying = true;
                view.dispatch(tr);
                applying = false;
                error.hidden = true;
                position();
                return true;
              } catch (e) {
                applying = false;
                error.textContent = (e as Error).message;
                error.hidden = false;
                position();
                return false;
              }
            };
            const update = () => {
              if (destroyed || applying || composing || view.composing || pointerDown) return;
              if (document.activeElement === input) {
                position();
                return;
              }
              if (!view.hasFocus()) {
                if (!commit()) {
                  input.focus();
                  return;
                }
                hide();
                return;
              }
              const block = currentSourceBlock(view.state);
              if (!block) {
                hide();
                return;
              }
              if (visible && range?.from === block.from) return;
              if (!commit()) {
                input.focus();
                return;
              }
              hide();
              if (suspended) {
                suspended = false;
                return;
              }
              // Plain text keeps native typing, whitespace and IME handling.
              if (!hasSourceSyntax(block.node)) return;
              const source = blockMarkdown(block.node, view.state);
              range = { from: block.from, size: block.node.nodeSize };
              baseline = source;
              input.value = source;
              visible = true;
              layer.hidden = false;
              input.hidden = false;
              height = 32;
              redraw();
              position();
              input.focus({ preventScroll: true });
              input.setSelectionRange(input.value.length, input.value.length);
            };
            const schedule = () => {
              if (scheduled) return;
              scheduled = true;
              queueMicrotask(() => {
                scheduled = false;
                update();
              });
            };
            refresh = schedule;
            const pointerStart = (event: PointerEvent) => {
              if (event.target instanceof Node && view.dom.contains(event.target))
                pointerDown = true;
            };
            const pointerEnd = () => {
              if (pointerDown) {
                pointerDown = false;
                setTimeout(schedule, 0);
              }
            };
            host.addEventListener('pointerdown', pointerStart, true);
            document.addEventListener('pointerup', pointerEnd, true);
            document.addEventListener('pointercancel', pointerEnd, true);
            input.addEventListener('input', () => {
              if (!composing) commit();
              position();
            });
            input.addEventListener('compositionstart', () => {
              composing = true;
            });
            input.addEventListener('compositionend', () => {
              composing = false;
              commit();
              position();
            });
            input.addEventListener('blur', () => {
              if (composing) return;
              if (!commit()) {
                queueMicrotask(() => input.focus());
                return;
              }
              queueMicrotask(() => {
                if (document.activeElement !== input) hide();
              });
            });
            input.addEventListener('keydown', (event) => {
              if (event.isComposing || composing) return;
              if (event.key === 'Escape') {
                event.preventDefault();
                if (!commit()) return;
                suspended = true;
                hide();
                view.focus();
                return;
              }
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey) {
                event.preventDefault();
                if (!commit() || !range) return;
                const boundary = event.shiftKey ? range.from : range.from + range.size;
                const tr = lineAtBoundary(view.state, boundary, false);
                if (!tr) return;
                hide();
                view.dispatch(tr);
                view.focus();
                schedule();
                return;
              }
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                if (input.selectionStart < input.value.length) {
                  // Native insertion keeps this split in the textarea's undo buffer.
                  if (!document.execCommand('insertText', false, '\n\n'))
                    input.setRangeText('\n\n', input.selectionStart, input.selectionEnd, 'end');
                  commit();
                  position();
                  return;
                }
                if (!commit() || !range) return;
                const end = Math.min(view.state.doc.content.size, range.from + range.size - 1);
                hide();
                view.dispatch(
                  view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(end))),
                );
                view.focus();
                view.dom.dispatchEvent(
                  new KeyboardEvent('keydown', {
                    key: 'Enter',
                    code: 'Enter',
                    bubbles: true,
                    cancelable: true,
                  }),
                );
                schedule();
                return;
              }
              if (
                !event.shiftKey &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey &&
                ((event.key === 'ArrowUp' &&
                  input.selectionStart === 0 &&
                  input.selectionEnd === 0) ||
                  (event.key === 'ArrowDown' &&
                    input.selectionStart === input.value.length &&
                    input.selectionEnd === input.value.length))
              ) {
                event.preventDefault();
                if (!commit() || !range) return;
                const up = event.key === 'ArrowUp';
                const boundary = up ? range.from : range.from + range.size;
                if (boundary === 0 || boundary === view.state.doc.content.size) {
                  const tr = lineAtBoundary(view.state, boundary);
                  if (!tr) return;
                  hide();
                  view.dispatch(tr);
                  view.focus();
                  schedule();
                  return;
                }
                const target = up ? range.from - 1 : range.from + range.size + 1;
                hide();
                view.dispatch(
                  view.state.tr.setSelection(
                    TextSelection.near(
                      view.state.doc.resolve(
                        Math.max(0, Math.min(view.state.doc.content.size, target)),
                      ),
                      event.key === 'ArrowUp' ? -1 : 1,
                    ),
                  ),
                );
                view.focus();
                schedule();
              }
            });
            host.addEventListener('scroll', position, true);
            window.addEventListener('resize', position);
            const observer = new ResizeObserver(position);
            observer.observe(host);
            return {
              update: schedule,
              destroy() {
                destroyed = true;
                refresh = undefined;
                host.removeEventListener('pointerdown', pointerStart, true);
                document.removeEventListener('pointerup', pointerEnd, true);
                document.removeEventListener('pointercancel', pointerEnd, true);
                observer.disconnect();
                host.removeEventListener('scroll', position, true);
                window.removeEventListener('resize', position);
                layer.remove();
              },
            };
          },
        }),
    ],
  };
}
