import type { PluginContext } from '@toast-ui/editor';
import type { EditorState } from 'prosemirror-state';
import { NodeSelection, TextSelection } from 'prosemirror-state';
import { closeHistory } from 'prosemirror-history';

function selectedCell(state: EditorState) {
  const { $from, $to } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const cell = $from.node(depth);
    if (!['tableHeadCell', 'tableBodyCell'].includes(cell.type.name)) continue;
    const tableDepth = depth - 3;
    if (tableDepth < 1 || $from.node(tableDepth).type.name !== 'table') return null;
    const from = $from.before(tableDepth);
    if ($to.pos > from + $from.node(tableDepth).nodeSize - 1) return null;
    return {
      from,
      node: $from.node(tableDepth),
      header: cell.type.name === 'tableHeadCell',
    };
  }
  return null;
}

/** Reuse Toast UI's table commands and undo history; controls never enter document content. */
export function tableControls(
  { pmState, eventEmitter }: PluginContext,
  { host }: { host: HTMLElement },
) {
  return {
    wysiwygPlugins: [
      () =>
        new pmState.Plugin({
          view(view) {
            const controls = document.createElement('div');
            controls.className = 'table-edit-controls';
            controls.setAttribute('role', 'group');
            controls.setAttribute('aria-label', '表格编辑');
            controls.hidden = true;
            host.append(controls);
            const actions = [
              ['上方加行', 'addRowToUp'],
              ['下方加行', 'addRowToDown'],
              ['左侧加列', 'addColumnToLeft'],
              ['右侧加列', 'addColumnToRight'],
              ['表格源码', 'source'],
            ] as const;
            const buttons = actions.map(([label, command]) => {
              const button = document.createElement('button');
              button.type = 'button';
              button.textContent = label;
              button.addEventListener('mousedown', (event) => event.preventDefault());
              button.addEventListener('click', () => {
                const cell = selectedCell(view.state);
                if (!cell || !view.editable || view.composing) return;
                view.focus();
                if (command === 'source') {
                  view.dispatch(
                    view.state.tr.setSelection(NodeSelection.create(view.state.doc, cell.from)),
                  );
                  return;
                }
                if (cell.header && command === 'addRowToUp') return;
                let actualCommand: string = command;
                // Markdown keeps a single header row; insert beneath it via the first body row.
                if (cell.header && command === 'addRowToDown') {
                  let target: number | undefined;
                  cell.node.descendants((node, position) => {
                    if (target === undefined && node.type.name === 'tableBodyCell')
                      target = cell.from + 1 + position + 2;
                  });
                  if (target === undefined) return;
                  view.dispatch(
                    view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(target))),
                  );
                  actualCommand = 'addRowToUp';
                }
                view.dispatch(closeHistory(view.state.tr));
                eventEmitter.emit('command', actualCommand);
              });
              controls.append(button);
              return button;
            });
            const update = () => {
              const cell = selectedCell(view.state);
              const focused = view.hasFocus() || controls.contains(document.activeElement);
              const wasHidden = controls.hidden;
              controls.hidden =
                !cell || !view.editable || !focused || !view.dom.getClientRects().length;
              if (wasHidden && !controls.hidden)
                controls.scrollIntoView({ block: 'nearest', inline: 'nearest' });
              buttons[0].disabled = !!cell?.header;
              buttons[0].title = cell?.header
                ? 'Markdown 表格首行保留为表头，请在正文行上方加行'
                : '在当前行上方添加一行';
            };
            const focus = () => queueMicrotask(update);
            document.addEventListener('focusin', focus);
            return {
              update,
              destroy() {
                document.removeEventListener('focusin', focus);
                controls.remove();
              },
            };
          },
        }),
    ],
  };
}
