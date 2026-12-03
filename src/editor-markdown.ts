import Editor from '@toast-ui/editor';
import { createID } from './ids.ts';
import { DOMParser, DOMSerializer, type Node as PMNode, type Fragment } from 'prosemirror-model';
import type { EditorState } from 'prosemirror-state';
import { normalizeEditorMarkdown } from './markdown-compat.ts';

// Use the same Markdown parser/serializer as the document, including tables and HTML sanitation.
let converter: Editor | undefined;
function codec(): Editor {
  if (!converter) {
    const el = document.createElement('div');
    converter = new Editor({
      el,
      height: '100px',
      initialEditType: 'wysiwyg',
      initialValue: '',
      toolbarItems: [],
      usageStatistics: false,
      autofocus: false,
    });
  }
  return converter;
}
export function blockMarkdown(node: PMNode, state: EditorState): string {
  const el = document.createElement('div');
  const dom = DOMSerializer.fromSchema(state.schema).serializeNode(node);
  // A terminal marker prevents the HTML parser from trimming a trailing editable space.
  const marker = node.isTextblock ? `\uE000${createID().replaceAll('-', '')}\uE001` : '';
  if (marker) dom.appendChild(document.createTextNode(marker));
  el.append(dom);
  codec().setHTML(el.innerHTML, false);
  return marker ? codec().getMarkdown().replace(marker, '') : codec().getMarkdown();
}
export function markdownFragment(source: string, state: EditorState): Fragment {
  codec().setMarkdown(normalizeEditorMarkdown(source), false);
  const el = document.createElement('div');
  el.innerHTML = codec().getHTML();
  return DOMParser.fromSchema(state.schema).parse(el).content;
}
