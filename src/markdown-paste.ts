import type { PluginContext } from '@toast-ui/editor';
import { Fragment, Slice } from 'prosemirror-model';
import { closeHistory } from 'prosemirror-history';
import { clipboardMarkdown } from './markdown-paste-source.ts';
import { markdownFragment } from './editor-markdown.ts';

export function markdownPaste({ pmState }: PluginContext) {
  return {
    wysiwygPlugins: [
      () =>
        new pmState.Plugin({
          props: {
            handlePaste(view, event) {
              const { state } = view;
              if (
                state.selection.$from.parent.type.spec.code ||
                state.selection.$from.marks().some((mark) => mark.type.name === 'code')
              )
                return false;
              const clipboard = event.clipboardData;
              if (!clipboard) return false;
              // Preserve native rich table paste, including styling and cell metadata.
              if (/<table\b/i.test(clipboard.getData('text/html'))) return false;
              const explicit = clipboard.getData('text/markdown');
              const text = explicit || clipboard.getData('text/plain');
              if (text.length > 1 << 20) return false;
              const prepared = clipboardMarkdown(text);
              if (prepared === null && !explicit) return false;
              try {
                let fragment = markdownFragment(prepared ?? text, state);
                if (!fragment.childCount) return false;
                let table = false;
                fragment.descendants((node) => {
                  if (node.type.name === 'table') table = true;
                });
                if (!explicit && !table) return false;
                // Keep the caret after the table so pasted cells render immediately.
                if (fragment.lastChild?.type.name === 'table')
                  fragment = fragment.append(Fragment.from(state.schema.nodes.paragraph.create()));
                const tr = closeHistory(state.tr)
                  .replaceSelection(new Slice(fragment, 0, 0))
                  .setMeta('paste', true)
                  .setMeta('uiEvent', 'paste')
                  .scrollIntoView();
                event.preventDefault();
                view.dispatch(tr);
                return true;
              } catch {
                return false;
              }
            },
          },
        }),
    ],
  };
}
