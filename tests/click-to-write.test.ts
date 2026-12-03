import test from 'node:test';
import assert from 'node:assert/strict';
import { Schema } from 'prosemirror-model';
import { EditorState, NodeSelection, TextSelection } from 'prosemirror-state';
import { history, undo } from 'prosemirror-history';
import {
  lineAtBoundary,
  lineBesideSelection,
  lineAtArrowEdge,
  removeEmptyFirstLine,
} from '../src/click-to-write.ts';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'inline*', group: 'block' },
    codeBlock: { content: 'text*', group: 'block', code: true },
    image: { inline: true, group: 'inline', atom: true, attrs: { src: {} } },
    text: { group: 'inline' },
  },
});
function state(nodes: ReturnType<typeof schema.node>[]) {
  return EditorState.create({ schema, doc: schema.node('doc', null, nodes), plugins: [history()] });
}
const code = () => schema.node('codeBlock', null, schema.text('st=>start: 开始\nst->e'));
const line = (text = '') => schema.node('paragraph', null, text ? schema.text(text) : undefined);

test('clicking before/after a lone code block inserts a paragraph and selects its start', () => {
  for (const side of ['before', 'after']) {
    const initial = state([code()]);
    const next = initial.apply(
      lineAtBoundary(initial, side === 'before' ? 0 : initial.doc.content.size)!,
    );
    assert.equal(next.doc.childCount, 2);
    assert.equal(next.doc.child(side === 'before' ? 0 : 1).type.name, 'paragraph');
    assert.equal(next.selection.$from.parentOffset, 0);
    assert.equal(next.selection.$from.parent.type.name, 'paragraph');
    assert.equal(
      next.doc.child(side === 'before' ? 1 : 0).textContent,
      initial.doc.firstChild!.textContent,
    );
    assert.ok(undo(next, (tr) => assert.ok(next.apply(tr).doc.eq(initial.doc))));
  }
});

test('existing empty paragraphs are reused, repeated clicks do not pile up blank lines', () => {
  let current = state([line(), code(), line()]);
  for (let i = 0; i < 5; i++) {
    current = current.apply(lineAtBoundary(current, 2)!);
    assert.equal(current.doc.childCount, 3);
    assert.equal(current.selection.from, 1);
    current = current.apply(lineAtBoundary(current, current.doc.content.size - 2)!);
    assert.equal(current.doc.childCount, 3);
    assert.equal(current.selection.$from.parentOffset, 0);
  }
});

test('nonempty text is preserved when inserting between blocks; invalid boundaries are rejected', () => {
  const initial = state([line('已有文字'), code()]);
  const next = initial.apply(lineAtBoundary(initial, initial.doc.firstChild!.nodeSize)!);
  assert.equal(next.doc.firstChild!.textContent, '已有文字');
  assert.equal(next.doc.childCount, 3);
  assert.equal(next.doc.child(1).type.name, 'paragraph');
  assert.equal(lineAtBoundary(initial, -1), null);
  assert.equal(lineAtBoundary(initial, initial.doc.content.size + 1), null);
});

test('backspace removes only the empty first line and preserves the following code', () => {
  const initial = state([line(), code(), line('正文')]);
  const next = initial.apply(removeEmptyFirstLine(initial)!);
  assert.equal(next.doc.childCount, 2);
  assert.equal(next.doc.firstChild!.type.name, 'codeBlock');
  assert.equal(next.doc.firstChild!.textContent, initial.doc.child(1).textContent);
  assert.equal(next.doc.lastChild!.textContent, '正文');
  assert.ok(undo(next, (tr) => assert.ok(next.apply(tr).doc.eq(initial.doc))));
});

test('a wholly empty body keeps the schema placeholder without adding content', () => {
  const initial = state([line()]);
  const next = initial.apply(removeEmptyFirstLine(initial)!);
  assert.equal(next.doc.childCount, 1);
  assert.equal(next.doc.firstChild!.type.name, 'paragraph');
  assert.equal(next.doc.textContent, '');
});

test('text, non-first lines, nested/selected content do not trigger title navigation', () => {
  assert.equal(removeEmptyFirstLine(state([line('文字'), code()])), null);
  assert.equal(removeEmptyFirstLine(state([code(), line()])), null);
  const initial = state([line(), line(), code()]);
  const second = initial.apply(initial.tr.setSelection(TextSelection.create(initial.doc, 3)));
  assert.equal(removeEmptyFirstLine(second), null);
  const selected = initial.apply(initial.tr.setSelection(TextSelection.create(initial.doc, 1, 3)));
  assert.equal(removeEmptyFirstLine(selected), null);
});

test('explicit block shortcuts insert above/below and remain undoable without changing the block', () => {
  for (const direction of [-1, 1] as const) {
    const initial = state([line('正文'), code()]);
    const next = initial.apply(lineBesideSelection(initial, direction)!);
    assert.equal(next.doc.childCount, 3);
    assert.equal(next.doc.child(direction < 0 ? 0 : 1).content.size, 0);
    assert.equal(next.doc.child(direction < 0 ? 1 : 0).textContent, '正文');
    assert.ok(undo(next, (tr) => assert.ok(next.apply(tr).doc.eq(initial.doc))));
  }
});
test('ordinary middle navigation and empty document do not accumulate blank paragraphs', () => {
  const initial = state([line('第一段'), line('中间段'), line('最后段')]);
  const middle = initial.apply(initial.tr.setSelection(TextSelection.create(initial.doc, 6)));
  assert.equal(lineAtArrowEdge(middle, -1), null);
  assert.equal(lineAtArrowEdge(middle, 1), null);
  assert.equal(lineAtArrowEdge(state([line()]), -1), null);
  assert.equal(lineAtArrowEdge(state([line()]), 1), null);
  const top = initial.apply(lineAtArrowEdge(initial, -1)!);
  assert.equal(top.doc.firstChild!.content.size, 0);
});
test('selected images retain their content while direction keys supply missing input paragraphs', () => {
  const image = schema.node('image', { src: 'fixture.png' });
  for (const direction of [-1, 1] as const) {
    let initial = state([schema.node('paragraph', null, image)]);
    initial = initial.apply(initial.tr.setSelection(NodeSelection.create(initial.doc, 1)));
    const next = initial.apply(lineAtArrowEdge(initial, direction)!);
    assert.equal(next.doc.childCount, 2);
    assert.equal(next.doc.child(direction < 0 ? 1 : 0).firstChild!.attrs.src, 'fixture.png');
    assert.equal(next.selection.$from.parent.content.size, 0);
  }
});
test('code edge navigates an existing neighbor and inserts only when no writable neighbor exists', () => {
  let initial = state([code(), line('正文')]);
  initial = initial.apply(
    initial.tr.setSelection(
      TextSelection.create(initial.doc, initial.doc.firstChild!.nodeSize - 1),
    ),
  );
  const next = initial.apply(lineAtArrowEdge(initial, 1)!);
  assert.equal(next.doc.childCount, 2);
  assert.equal(next.selection.$from.parent.textContent, '正文');
  const lone = state([code()]);
  assert.equal(lone.apply(lineAtArrowEdge(lone, -1)!).doc.firstChild!.type.name, 'paragraph');
});
