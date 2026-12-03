import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Schema, Fragment } from 'prosemirror-model';
import { EditorState, NodeSelection, TextSelection } from 'prosemirror-state';
import { history, undo } from 'prosemirror-history';
import {
  currentSourceBlock,
  replaceSourceBlock,
  hasSourceSyntax,
} from '../src/active-line-model.ts';
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'inline*', group: 'block' },
    blockQuote: { content: 'block+', group: 'block' },
    bulletList: { content: 'listItem+', group: 'block' },
    listItem: { content: 'paragraph block*' },
    heading: { content: 'inline*', group: 'block', attrs: { level: { default: 2 } } },
    codeBlock: { content: 'text*', group: 'block', code: true },
    image: { inline: true, group: 'inline', atom: true, attrs: { src: {} } },
    table: { content: 'tableBody', group: 'block' },
    tableBody: { content: 'tableRow+' },
    tableRow: { content: 'tableBodyCell+' },
    tableBodyCell: { content: 'paragraph+' },
    text: { group: 'inline' },
  },
  marks: { strong: {}, link: { attrs: { linkUrl: {} } } },
});
const p = (text: string) => schema.node('paragraph', null, text ? schema.text(text) : undefined);
function state() {
  const doc = schema.node('doc', null, [p('before'), p('middle'), p('after')]);
  return EditorState.create({
    schema,
    doc,
    selection: TextSelection.create(doc, 9),
    plugins: [history()],
  });
}
test('source replacement preserves neighbors, marks and supports native undo', () => {
  const initial = state();
  const selected = currentSourceBlock(initial)!;
  assert.equal(selected.node.textContent, 'middle');
  const link = schema.text('label', [
    schema.marks.link.create({ linkUrl: 'https://example.com/new' }),
  ]);
  const bold = schema.text('bold', [schema.marks.strong.create()]);
  const { tr } = replaceSourceBlock(
    initial,
    selected.from,
    selected.node.nodeSize,
    Fragment.from(schema.node('paragraph', null, [link, bold])),
  );
  const next = initial.apply(tr);
  assert.equal(next.doc.child(0).textContent, 'before');
  assert.equal(next.doc.child(2).textContent, 'after');
  assert.equal(next.doc.child(1).firstChild!.marks[0].attrs.linkUrl, 'https://example.com/new');
  assert.equal(next.doc.child(1).lastChild!.marks[0].type.name, 'strong');
  assert.ok(undo(next, (t) => assert.ok(next.apply(t).doc.eq(initial.doc))));
});
test('empty content leaves a caret paragraph; heading changes remain local', () => {
  const initial = state(),
    block = currentSourceBlock(initial)!;
  const empty = initial.apply(
    replaceSourceBlock(initial, block.from, block.node.nodeSize, Fragment.empty).tr,
  );
  assert.equal(empty.doc.child(1).content.size, 0);
  assert.equal(empty.doc.childCount, 3);
  const heading = schema.node('heading', { level: 2 }, schema.text('title'));
  const next = initial.apply(
    replaceSourceBlock(initial, block.from, block.node.nodeSize, Fragment.from(heading)).tr,
  );
  assert.equal(next.doc.child(1).type.name, 'heading');
  assert.equal(next.doc.child(0).textContent, 'before');
});
test('multi-paragraph selections and code keep the native editor; stale boundaries are rejected', () => {
  const initial = state(),
    block = currentSourceBlock(initial)!;
  assert.equal(
    currentSourceBlock(
      initial.apply(initial.tr.setSelection(TextSelection.create(initial.doc, 1, 12))),
    ),
    null,
  );
  const doc = schema.node('doc', null, [schema.node('codeBlock', null, schema.text('let a=1'))]);
  assert.equal(
    currentSourceBlock(
      EditorState.create({ schema, doc, selection: TextSelection.create(doc, 2) }),
    ),
    null,
  );
  assert.throws(
    () => replaceSourceBlock(initial, block.from, 1, Fragment.from(p('new'))),
    /段落已变化/,
  );
  const multiple = replaceSourceBlock(
    initial,
    block.from,
    block.node.nodeSize,
    Fragment.from([p('one'), p('two')]),
  );
  const next = initial.apply(multiple.tr);
  assert.equal(next.doc.childCount, 4);
  assert.equal(next.doc.child(3).textContent, 'after');
  const final = next.apply(
    replaceSourceBlock(next, block.from, multiple.size, Fragment.from(p('rejoined'))).tr,
  );
  assert.equal(final.doc.childCount, 3);
  assert.equal(final.doc.child(1).textContent, 'rejoined');
});

test('list and quote source include their containing Markdown block', () => {
  for (const container of [
    schema.node('bulletList', null, [schema.node('listItem', null, p('item'))]),
    schema.node('blockQuote', null, p('quote')),
  ]) {
    const doc = schema.node('doc', null, [container, p('after')]);
    const selected = EditorState.create({
      schema,
      doc,
      selection: TextSelection.create(doc, container.type.name === 'bulletList' ? 4 : 3),
    });
    const block = currentSourceBlock(selected)!;
    assert.equal(block.from, 0);
    assert.equal(block.node.type.name, container.type.name);
  }
});

test('plain text and trailing spaces do not activate a lossy source conversion', () => {
  assert.equal(hasSourceSyntax(p('New ')), false);
  assert.equal(hasSourceSyntax(p('abc.def [literal]')), false);
  assert.equal(
    hasSourceSyntax(
      schema.node('paragraph', null, schema.text('bold', [schema.marks.strong.create()])),
    ),
    true,
  );
  assert.equal(hasSourceSyntax(schema.node('heading', { level: 2 }, schema.text('title'))), true);
});

test('selected images keep the native node selection instead of opening Markdown source', () => {
  const doc = schema.node('doc', null, [
    schema.node('paragraph', null, schema.node('image', { src: 'fixture.png' })),
  ]);
  const selected = EditorState.create({ schema, doc, selection: NodeSelection.create(doc, 1) });
  assert.equal(currentSourceBlock(selected), null);
});

test('table cells keep native editing while explicit table selection opens its Markdown source', () => {
  const table = schema.node(
    'table',
    null,
    schema.node(
      'tableBody',
      null,
      schema.node('tableRow', null, schema.node('tableBodyCell', null, p('cell'))),
    ),
  );
  const doc = schema.node('doc', null, [table, p('after')]);
  const native = EditorState.create({ schema, doc, selection: TextSelection.create(doc, 5) });
  assert.equal(currentSourceBlock(native), null);
  const selected = native.apply(native.tr.setSelection(NodeSelection.create(doc, 0)));
  assert.equal(currentSourceBlock(selected)?.node.type.name, 'table');
});
