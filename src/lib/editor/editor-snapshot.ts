/**
 * 编辑器保存快照与字数口径。
 *
 * 快照（getJSON 深拷贝 + getText + JSON.stringify）是全文档量级的工作，只能在
 * 保存防抖到点时取一次，不能每键取——长文档里那是打字卡顿的直接来源。
 * 每键只记 revision，保存时由 `takeEditorSnapshot` 现取。
 */

export interface EditorSnapshot {
  content: unknown;
  plainText: string;
  wordCount: number;
  contentStr: string;
}

/** 「某文档的某版内容已落库/已同步派生表」的记账标记：必须带 documentId，
 * 切文档不重挂载时上一文档的标记不能替新文档结账。 */
export interface SavedMark {
  documentId: string;
  contentStr: string;
}

export function markMatches(
  mark: SavedMark | null,
  documentId: string,
  contentStr: string,
): boolean {
  return mark !== null && mark.documentId === documentId && mark.contentStr === contentStr;
}

/**
 * 正文已与上次保存相同（打了又删回）时能不能直接报「已保存」：只有派生表也
 * 同步到这一版才行。保存进行中打字又删回时，派生同步会被 revision 推进跳过，
 * 此时 derivedSynced 还停在旧版 ⇒ 必须补跑，不能借相等早退把账抹掉。
 */
export function needsDerivedSync(
  derivedSynced: SavedMark | null,
  documentId: string,
  contentStr: string,
): boolean {
  return !markMatches(derivedSynced, documentId, contentStr);
}

/**
 * 待存项的快照从哪来：排程时记下的 documentId 与当前文档一致才能现取编辑器
 * 快照；不一致说明已切文档，编辑器里是新文档内容，现取会把 B 写进 A——
 * 只能用切文档那一刻捕获的旧快照，没有捕获就丢弃这趟（绝不串写）。
 */
export function pendingSnapshotSource(
  pending: { documentId: string; snapshot?: EditorSnapshot },
  currentDocumentId: string,
): 'captured' | 'editor' | 'drop' {
  if (pending.snapshot) return 'captured';
  return pending.documentId === currentDocumentId ? 'editor' : 'drop';
}

export interface SnapshotSource {
  getJSON: () => unknown;
  getText: () => string;
  characters: () => number;
}

/**
 * 取一次保存快照。内容深拷贝：派生表投影（collectTaskItems）会往节点上写
 * taskId，快照必须是与编辑器隔离的副本。contentStr 在拷贝上算，与落库的
 * content 逐字对应，供「与上次保存相同就跳过」判定。
 */
export function takeEditorSnapshot(source: SnapshotSource): EditorSnapshot {
  const content = JSON.parse(JSON.stringify(source.getJSON())) as unknown;
  return {
    content,
    plainText: source.getText(),
    wordCount: source.characters(),
    contentStr: JSON.stringify(content),
  };
}

/**
 * 原子/叶子节点类型：CharacterCount 的 `characters()` 是
 * `textBetween(0, size, undefined, ' ')` 的长度，叶子节点在其中占一枚空格。
 * 从 JSON 数初始字数时要复刻这一口径，否则打开时的数字与保存回灌的数字对不上。
 * 清单与 extensions 里 `atom: true` 的节点对应，另加 hardBreak（叶子）。
 */
const LEAF_NODE_TYPES = new Set([
  'attachment',
  'audioBlock',
  'blockLink',
  'collectionBlock',
  'dayAtom',
  'divider',
  'drawing',
  'hardBreak',
  'htmlBlock',
  'imageBlock',
  'imageGallery',
  'inlineMath',
  'linkPreview',
  'mathBlock',
  'mention',
  'mirrorBlock',
  'pageBlock',
  'tableOfContents',
  'tagAtom',
  'videoEmbed',
  'whiteboardEmbed',
  'whiteboardLink',
]);

/**
 * 块节点类型：`getText()`（getTextBetween）给每个 pos>0 的块节点前加
 * `\n\n` 分隔符，文本节点产字，hardBreak 走 renderText（`attrs.text ?? '\n'`），
 * 其余原子/叶子节点（mention 等）不产字。清单与 extensions 里 group:'block'
 * 的节点对应，另加 StarterKit/表格/任务列表的块节点。
 */
const BLOCK_NODE_TYPES = new Set([
  'attachment',
  'audioBlock',
  'blockquote',
  'bulletList',
  'callout',
  'cardBlock',
  'codeBlock',
  'collectionBlock',
  'column',
  'columns',
  'divider',
  'drawing',
  'heading',
  'horizontalRule',
  'htmlBlock',
  'imageBlock',
  'imageGallery',
  'linkPreview',
  'listItem',
  'mathBlock',
  'mirrorBlock',
  'orderedList',
  'pageBlock',
  'paragraph',
  'table',
  'tableCell',
  'tableHeader',
  'tableOfContents',
  'tableRow',
  'taskItem',
  'taskList',
  'toggleBlock',
  'videoEmbed',
  'whiteboardEmbed',
]);

/** 行内叶子节点：getText 里不产字（mention 标签也不进 plainText，与正常保存一致）。 */
const INLINE_NODE_TYPES = new Set([
  'blockLink',
  'dayAtom',
  'hardBreak',
  'inlineMath',
  'mention',
  'tagAtom',
  'text',
  'whiteboardLink',
]);

/**
 * 只凭 JSON 复刻 `editor.getText()` 的口径：先序遍历，首个节点之外的每个
 * 块节点前加 `\n\n`（嵌套块也算——列表项、表格单元格与正常保存一样带分隔），
 * hardBreak 产换行，原子节点不产字。未知容器节点按块处理。这样销毁兜底
 * 落库的 plainText 与正常保存逐字一致，不会永久停在近似值上等下次编辑覆盖。
 */
export function plainTextFromContent(content: unknown): string {
  const root = content as ContentNode | null;
  const blocks = root && Array.isArray(root.content) ? root.content : [];
  let text = '';
  let first = true;
  const walk = (node: ContentNode): void => {
    const type = typeof node.type === 'string' ? node.type : '';
    const isBlock =
      BLOCK_NODE_TYPES.has(type) ||
      (!INLINE_NODE_TYPES.has(type) && Array.isArray(node.content));
    if (isBlock && !first) text += '\n\n';
    first = false;
    if (type === 'text') {
      text += typeof node.text === 'string' ? node.text : '';
      return;
    }
    if (type === 'hardBreak') {
      const attrs = node.attrs as { text?: unknown } | undefined;
      text += typeof attrs?.text === 'string' ? attrs.text : '\n';
      return;
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) {
        if (child && typeof child === 'object') walk(child as ContentNode);
      }
    }
  };
  for (const block of blocks) {
    if (block && typeof block === 'object') walk(block as ContentNode);
  }
  return text;
}

/**
 * 编辑器已销毁时只凭 JSON 凑快照：`getJSON()` 在销毁后仍可用（state 还在），
 * 但 `getText()`/`characters()` 依赖已被清掉的 schema/storage 会抛。
 * plainText/wordCount 都按编辑器同口径从 JSON 复刻（见 plainTextFromContent
 * 与 countCharactersInContent），这一趟落库后不需要下一趟正常保存来纠正。
 */
export function snapshotFromContent(rawContent: unknown): EditorSnapshot {
  const content = JSON.parse(JSON.stringify(rawContent ?? null)) as unknown;
  return {
    content,
    plainText: plainTextFromContent(content),
    wordCount: countCharactersInContent(content),
    contentStr: JSON.stringify(content),
  };
}

interface ContentNode {
  type?: unknown;
  text?: unknown;
  attrs?: unknown;
  content?: unknown;
}

/**
 * 从已存的文档 JSON 数初始字数，与编辑器里 `characters()` 同口径：
 * 文本按长度、叶子节点按 1、块间无分隔符。空段落（无 content 的非叶子）
 * 是 0。内容不是 JSON 树（null/字符串等）时返回 0，等编辑器防抖回灌纠正。
 */
export function countCharactersInContent(content: unknown): number {
  if (!content || typeof content !== 'object') return 0;
  const walk = (node: ContentNode): number => {
    if (node.type === 'text') return typeof node.text === 'string' ? node.text.length : 0;
    if (Array.isArray(node.content)) {
      return node.content.reduce(
        (sum: number, child: unknown) =>
          sum + (child && typeof child === 'object' ? walk(child as ContentNode) : 0),
        0,
      );
    }
    return typeof node.type === 'string' && LEAF_NODE_TYPES.has(node.type) ? 1 : 0;
  };
  return walk(content as ContentNode);
}
