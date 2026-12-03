import type { PluginContext } from '@toast-ui/editor';
import { NodeSelection, TextSelection, type EditorState } from 'prosemirror-state';
import { closeHistory } from 'prosemirror-history';

/** Reuse a neighboring empty line; never change the surrounding blocks. */
export function lineAtBoundary(state: EditorState, position: number, reuse = true) {
  if (position < 0 || position > state.doc.content.size) return null;
  const boundary = state.doc.resolve(position);
  const paragraph = state.schema.nodes.paragraph;
  if (!paragraph) return null;
  let cursor = position + 1;
  if (reuse && boundary.nodeAfter?.type === paragraph && boundary.nodeAfter.content.size === 0) {
    return state.tr
      .setSelection(TextSelection.create(state.doc, cursor))
      .setStoredMarks([])
      .scrollIntoView();
  }
  if (reuse && boundary.nodeBefore?.type === paragraph && boundary.nodeBefore.content.size === 0) {
    cursor = position - boundary.nodeBefore.nodeSize + 1;
    return state.tr
      .setSelection(TextSelection.create(state.doc, cursor))
      .setStoredMarks([])
      .scrollIntoView();
  }
  if (!boundary.parent.canReplaceWith(boundary.index(), boundary.index(), paragraph)) return null;
  const tr = closeHistory(state.tr).insert(position, paragraph.create());
  return tr.setSelection(TextSelection.create(tr.doc, cursor)).setStoredMarks([]).scrollIntoView();
}

/** Explicit insertion acts on the surrounding document block, never inside a table/image. */
export function lineBesideSelection(state: EditorState, direction: -1 | 1) {
  const position =
    direction < 0
      ? state.selection.from
      : Math.max(state.selection.from, state.selection.to - (state.selection.empty ? 0 : 1));
  const $point = state.doc.resolve(position);
  const boundary = $point.depth
    ? direction < 0
      ? $point.before(1)
      : $point.after(1)
    : direction < 0
      ? position
      : position + ($point.nodeAfter?.nodeSize ?? 0);
  return lineAtBoundary(state, boundary, false);
}

/** Direction keys navigate existing neighbors; only missing input boundaries get a paragraph. */
export function lineAtArrowEdge(state: EditorState, direction: -1 | 1, visualEdge = false) {
  const selection = state.selection,
    { $from } = selection;
  const atomic = selection instanceof NodeSelection && selection.node.type.name === 'image';
  if (!selection.empty && !atomic) return null;
  if (!$from.depth) return null;
  const root = $from.node(1),
    before = $from.before(1),
    after = $from.after(1);
  const boundary = direction < 0 ? before : after;
  const edge =
    direction < 0 ? $from.parentOffset === 0 : $from.parentOffset === $from.parent.content.size;
  if (!atomic && !edge && !visualEdge) return null;
  const code = $from.parent.type.spec.code;
  // Keep ordinary text navigation and nested table/list navigation native.
  if (!atomic && !code && boundary !== 0 && boundary !== state.doc.content.size) return null;
  if (!atomic && !code && $from.depth !== 1) return null;
  if (root.type.name === 'paragraph' && root.content.size === 0) return null;
  const $boundary = state.doc.resolve(boundary);
  const neighbor = direction < 0 ? $boundary.nodeBefore : $boundary.nodeAfter;
  if (neighbor?.isTextblock && !neighbor.type.spec.code) {
    const cursor = direction < 0 ? boundary - 1 : boundary + 1;
    return state.tr
      .setSelection(TextSelection.near(state.doc.resolve(cursor), direction))
      .setStoredMarks([])
      .scrollIntoView();
  }
  return lineAtBoundary(state, boundary);
}

/** Only the empty first top-level paragraph can cross back into the title. */
export function removeEmptyFirstLine(state: EditorState) {
  const { $from, empty } = state.selection;
  if (
    !empty ||
    $from.depth !== 1 ||
    $from.parent.type.name !== 'paragraph' ||
    $from.parent.content.size !== 0 ||
    $from.before() !== 0
  )
    return null;
  // ProseMirror keeps a placeholder paragraph when the document would be empty.
  return closeHistory(state.tr).delete(0, $from.parent.nodeSize).scrollIntoView();
}

/** Keyboard block insertion and mouse continuation only below the final document block. */
export function clickToWrite({ pmState }: Pick<PluginContext, 'pmState'>) {
  return {
    wysiwygPlugins: [
      () =>
        new pmState.Plugin({
          props: {
            handleKeyDown(view, event) {
              if (!event.isComposing && !view.composing && view.editable) {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey) {
                  const tr = lineBesideSelection(view.state, event.shiftKey ? -1 : 1);
                  if (tr) {
                    view.dispatch(tr);
                    return true;
                  }
                }
                if (
                  ['ArrowUp', 'ArrowDown'].includes(event.key) &&
                  !event.ctrlKey &&
                  !event.metaKey &&
                  !event.altKey &&
                  !event.shiftKey
                ) {
                  const direction = event.key === 'ArrowUp' ? -1 : 1;
                  const tr = lineAtArrowEdge(
                    view.state,
                    direction,
                    view.endOfTextblock(direction < 0 ? 'up' : 'down'),
                  );
                  if (tr) {
                    view.dispatch(tr);
                    return true;
                  }
                }
              }
              if (
                event.key !== 'Backspace' ||
                event.isComposing ||
                view.composing ||
                event.ctrlKey ||
                event.metaKey ||
                event.altKey ||
                event.shiftKey ||
                !view.editable
              )
                return false;
              const title = view.dom
                .closest('.writing-pane')
                ?.querySelector<HTMLInputElement>('#doc-title');
              if (!title || title.disabled || title.readOnly) return false;
              const tr = removeEmptyFirstLine(view.state);
              if (!tr) return false;
              view.dispatch(tr);
              title.focus();
              title.setSelectionRange(title.value.length, title.value.length);
              return true;
            },
          },
          view(view) {
            const pane =
              view.dom.closest<HTMLElement>('.writing-pane') ??
              document.querySelector<HTMLElement>('.writing-pane');
            const click = (event: MouseEvent) => {
              if (
                event.button ||
                event.ctrlKey ||
                event.metaKey ||
                event.altKey ||
                event.shiftKey ||
                event.detail > 1 ||
                event.defaultPrevented
              )
                return;
              if (!view.editable || !view.dom.getClientRects().length) return;
              const target = event.target;
              if (!(target instanceof Element)) return;
              if (
                target.closest(
                  'button,input,textarea,select,a,dialog,.document-heading,.outline,.editor-bar,.toastui-editor-popup,.toastui-editor-code-block-language,.flow-node',
                )
              )
                return;
              if (window.getSelection()?.isCollapsed === false) return;
              // Clicking between blocks or inside pictures/code/diagrams never creates paragraphs.
              if (view.dom.contains(target) && target !== view.dom) return;
              const last = view.state.doc.lastChild;
              if (!last) return;
              const lastDOM = view.nodeDOM(view.state.doc.content.size - last.nodeSize);
              if (!(lastDOM instanceof Element)) return;
              const rect = lastDOM.getBoundingClientRect();
              const viewport = view.dom
                .closest('.toastui-editor-ww-container')
                ?.getBoundingClientRect();
              if (
                event.clientY < rect.bottom ||
                (viewport &&
                  (event.clientX < viewport.left ||
                    event.clientX > viewport.right ||
                    event.clientY > viewport.bottom))
              )
                return;
              const position = view.state.doc.content.size;
              const tr = lineAtBoundary(view.state, position);
              if (!tr) return;
              event.preventDefault();
              view.dispatch(tr);
              view.focus();
            };
            pane?.addEventListener('click', click);
            return {
              destroy() {
                pane?.removeEventListener('click', click);
              },
            };
          },
        }),
    ],
  };
}
