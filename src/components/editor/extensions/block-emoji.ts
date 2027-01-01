import { Extension } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export const BLOCK_EMOJI_KEY = new PluginKey<DecorationSet>('blockEmoji');

function buildDecorations(doc: ProseMirrorNode): DecorationSet {
  const widgets: Decoration[] = [];
  doc.forEach((node, offset) => {
    const emoji = node.attrs.emoji;
    if (typeof emoji !== 'string' || !emoji) return;
    const badge = document.createElement('span');
    badge.className = 'block-emoji';
    badge.textContent = emoji;
    widgets.push(Decoration.widget(offset + 1, badge, { side: -1 }));
  });
  return DecorationSet.create(doc, widgets);
}

/**
 * The emoji a block carries (G1470's 添加表情). It is one attribute on every top-level block and a
 * widget in front of the block, so it shows without each block type knowing about it.
 */
export const BlockEmoji = Extension.create({
  name: 'blockEmoji',

  addGlobalAttributes() {
    return [
      {
        types: [
          'paragraph',
          'heading',
          'codeBlock',
          'blockquote',
          'bulletList',
          'orderedList',
          'taskList',
          'callout',
          'toggleBlock',
        ],
        attributes: {
          emoji: {
            default: null,
            parseHTML: (element) => element.getAttribute('data-emoji'),
            renderHTML: (attributes) => (attributes.emoji ? { 'data-emoji': attributes.emoji } : {}),
          },
        },
      },
    ];
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: BLOCK_EMOJI_KEY,
        state: {
          init: (_config, state) => buildDecorations(state.doc),
          // 徽标只取决于文档本身：选区/悬停等未改文档的事务直接复用旧集，
          // 不再每事务全扫顶层块（位置也未变，无需映射）。
          apply: (tr, prev) => {
            if (!tr.docChanged) return prev;
            return buildDecorations(tr.doc);
          },
        },
        props: {
          decorations(state) {
            return BLOCK_EMOJI_KEY.getState(state) ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});
