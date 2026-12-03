import { NodeSelection, TextSelection, type EditorState } from 'prosemirror-state';
import { Fragment, type Node as PMNode } from 'prosemirror-model';
export function currentSourceBlock(state: EditorState): { from: number; node: PMNode } | null {
  if (state.selection instanceof NodeSelection) {
    const node = state.selection.node;
    if (node.type.name === 'image') return null;
    if (node.isBlock && !node.type.spec.code) return { from: state.selection.from, node };
  }
  const { $from, $to } = state.selection;
  if (
    !$from.sameParent($to) ||
    !$from.parent.isTextblock ||
    $from.parent.type.spec.code ||
    !$from.depth
  )
    return null;
  // Cells stay editable as a grid; selecting the table node explicitly opens its source.
  for (let depth = 1; depth < $from.depth; depth++) {
    if ($from.node(depth).type.name === 'table') return null;
  }
  // Container syntax (list markers and quotes) belongs to its Markdown block.
  for (let depth = 1; depth < $from.depth; depth++) {
    const node = $from.node(depth);
    if (['bulletList', 'orderedList', 'blockQuote'].includes(node.type.name))
      return { from: $from.before(depth), node };
  }
  return { from: $from.before(), node: $from.parent };
}
export function replaceSourceBlock(
  state: EditorState,
  from: number,
  size: number,
  parsed: Fragment,
) {
  const $pos = state.doc.resolve(from),
    $end = state.doc.resolve(from + size);
  if ($pos.parent !== $end.parent || $pos.textOffset || $end.textOffset || size < 1)
    throw new Error('段落已变化，当前源码草稿仍保留，请先复制草稿再重新打开文档。');
  const fragment = parsed.childCount
    ? parsed
    : Fragment.from(state.schema.nodes.paragraph.create());
  if (!$pos.parent.canReplace($pos.index(), $end.index(), fragment))
    throw new Error('该格式不能放入当前位置，请调整 Markdown。');
  const tr = state.tr.replaceWith(from, from + size, fragment);
  tr.setSelection(TextSelection.near(tr.doc.resolve(from + Math.max(1, fragment.size - 1))));
  return { tr, size: fragment.size };
}

/** Serialization escapes and whitespace changes do not make plain text formatted. */
export function hasSourceSyntax(node: PMNode): boolean {
  if (node.type.name !== 'paragraph') return true;
  let formatted = false;
  node.descendants((child) => {
    if ((child.isText && child.marks.length > 0) || (child.isInline && !child.isText))
      formatted = true;
  });
  return formatted;
}
