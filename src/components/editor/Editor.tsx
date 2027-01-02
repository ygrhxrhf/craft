'use client';

import { craftHrefTarget } from '@/lib/links/craft-schemes';
import { craftSchemeRoute } from '@/lib/links/internal-scheme';
import { toast } from '@/components/ui/toast';
import { PASTE_FAILED } from '@/lib/errors/alert-copy';
import { useEditor, EditorContent, ReactNodeViewRenderer } from '@tiptap/react';
import type { Editor as TiptapEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { disableKeyDefs, enableKeyDefs, nextTextEditorId } from '@/lib/focus/focus-stack';
import TextAlign from '@tiptap/extension-text-align';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Highlight from '@tiptap/extension-highlight';
import Placeholder from '@tiptap/extension-placeholder';
import CharacterCount from '@tiptap/extension-character-count';
import Typography from '@tiptap/extension-typography';
import { TextStyle } from '@tiptap/extension-text-style';
import Color from '@tiptap/extension-color';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { Table } from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import { createLowlight } from 'lowlight';
import { useCallback, useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { updateDocument } from '@/actions/document/update';
import { uploadFile } from '@/lib/upload-client';
import { syncBacklinks } from '@/actions/document/backlinks';
import { syncDocumentTasks } from '@/actions/task/task';
import { syncDocumentBlockReminders } from '@/actions/notification/block-reminders';
import { pmNodeText } from '@/lib/search/extract';
import { shouldReplaceCellOnPaste } from '@/lib/editor/cell-paste';
import { ALIGNABLE_TYPES } from '@/lib/editor/format-presence';
import { useCompletedTaskAppearance } from '@/components/task/use-completed-appearance';
import { EditorBubbleMenu } from './bubble-menu/BubbleMenu';
import { AiBubbleMenu } from './bubble-menu/AiBubbleMenu';
import { RemindMenuHost } from './RemindMenuHost';
import { CardConfigHost } from './CardConfigHost';
import { ImageGenDialogHost } from './ai/ImageGenDialog';
import { Lightbox } from './lightbox/Lightbox';
import { TableToolbar } from './table/TableToolbar';
import { DragHandle } from './drag-handle/DragHandle';
import { SlashCommand } from './slash-menu/SlashCommandExtension';
import { slashCommands } from './slash-menu/slash-commands';
import { MarkdownShortcuts } from './extensions/markdown-shortcuts';
import { Callout } from './extensions/callout';
import { ToggleBlock } from './extensions/toggle-block';
import { GradientHighlight } from './extensions/gradient-highlight';
import { FocusStyle } from './extensions/focus-style';
import { altColorValue, readAlternating } from '@/lib/editor/table-alternating';
import { ShadedStyle } from './extensions/shaded-style';
import { BlockFont } from './extensions/block-font';
import { ImageBlock } from './extensions/image-block';
import { Attachment } from './extensions/attachment';
import { OfficialHardBreak } from './extensions/hard-break';
import { LinkPreview } from './extensions/link-preview';
import { ImageGallery } from './extensions/image-gallery';
import { Drawing } from './extensions/drawing';
import { VideoEmbed } from './extensions/video-embed';
import { AudioEmbed } from './extensions/audio-embed';
import { HtmlEmbed } from './extensions/html-embed';
import { Divider } from './extensions/divider';
import { BlockIndent } from './extensions/block-indent';
import { CodeBlockView } from './extensions/code-block-view';
import { ReminderPill } from './extensions/reminder-pill';
import { MathBlock } from './extensions/math-block';
import { InlineMath } from './extensions/math-inline';
import { DayAtom } from './extensions/day-atom';
import { TagAtom } from './extensions/tag-atom';
import { Mention } from './extensions/mention';
import { BlockLink } from './extensions/block-link';
import { BlockId } from './extensions/block-id';
import { BlockReminderAttr } from './extensions/block-reminder';
import { TaskItemId } from './extensions/task-id';
import { BlockSelectionChrome } from './extensions/block-selection-chrome';
import { BlockEmoji } from './extensions/block-emoji';
import { MirrorBlock } from './extensions/mirror-block';
import { BlockLinkSuggestion } from './extensions/block-link-suggestion';
import { MentionUserSuggestion } from './extensions/mention-user-suggestion';
import { EmojiSuggestion } from './extensions/emoji-suggestion';
import { FontSize } from './extensions/font-size';
import { WritingDirection } from './extensions/writing-direction';
import { Columns, Column } from './extensions/columns';
import { TableOfContents } from './extensions/toc';
import { WhiteboardLink } from './extensions/whiteboard-link';
import { WhiteboardEmbed } from './extensions/whiteboard-embed';
import { SidebarDrop } from './extensions/sidebar-drop';
import { CardBlock } from './extensions/card-block';
import { CollectionBlock } from './extensions/collection-block';
import { PageBlock } from './extensions/page-block';
import { CommentMark } from './extensions/comment-mark';
import { FindReplace } from './extensions/find-replace';
import { CraftKeymap } from './extensions/craft-keymap';
import { saveDraft, getDraft, deleteDraft } from '@/lib/offline/draft-store';
import {
  markMatches,
  needsDerivedSync,
  pendingSnapshotSource,
  snapshotFromContent,
  takeEditorSnapshot,
  type EditorSnapshot,
  type SavedMark,
} from '@/lib/editor/editor-snapshot';
import { jumpToAnchor, readAnchorHash } from '@/lib/editor/block-anchor';
import { useCollabSession } from '@/lib/collaboration/use-collab-session';
import { isEffectivelyEmptyFragment } from '@/lib/collaboration/empty-fragment';
import { plainFallbackLowlight } from '@/lib/editor/plain-fallback-lowlight';
import { codeLowlight } from '@/lib/editor/code-grammars';
import { CursorLayer } from './collab/CursorLayer';
import Collaboration from '@tiptap/extension-collaboration';

// G1180：未注册语言按纯文本渲染（官方「无 grammar 就单色」），不回落到自动检测。
// G1179：语法表与别名走 `code-grammars` 这一份，覆盖判定（`grammar-coverage`）与渲染同源。
const lowlight = plainFallbackLowlight(codeLowlight);

function collectLinkedDocIds(content: unknown): string[] {
  const ids = new Set<string>();
  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (
      (node.type === 'mention' || node.type === 'blockLink' || node.type === 'mirrorBlock') &&
      typeof (node.attrs?.documentId ?? node.attrs?.sourceDocumentId) === 'string'
    ) {
      ids.add(node.attrs.documentId ?? node.attrs.sourceDocumentId);
    }
    if (Array.isArray(node.content)) node.content.forEach(walk);
  };
  if (content && typeof content === 'object' && 'type' in (content as object)) {
    walk(content);
  }
  return [...ids];
}

function collectTaskItems(content: unknown): { taskId: string; title: string; isCompleted: boolean; remindAt: string | null; scheduleDate: string | null; dueDate: string | null; cancelled: boolean; cancelledAt: string | null }[] {
  const tasks: { taskId: string; title: string; isCompleted: boolean; remindAt: string | null; scheduleDate: string | null; dueDate: string | null; cancelled: boolean; cancelledAt: string | null }[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'taskItem' && Array.isArray(node.content)) {
      const title = node.content.map(pmNodeText).join(' ').trim();
      if (title) {
        // 真源＝文档里那枚 `taskId`（`extensions/task-id.ts` 在同一批事务里钉好）。
        // 这里的兜底只服务"正文来自一枚没跑过该插件的旧文档"这一档：临时副本上补一枚，
        // 让这一趟投影有个键可对账，但下次保存仍会由插件写回文档而稳定下来。
        const taskId = typeof node.attrs?.taskId === 'string' && node.attrs.taskId
          ? node.attrs.taskId
          : crypto.randomUUID();
        node.attrs = { ...node.attrs, taskId };
        tasks.push({
          taskId,
          title,
          isCompleted: !!node.attrs.checked,
          remindAt: typeof node.attrs?.remindAt === 'string' ? node.attrs.remindAt : null,
          // G357: the other two time semantics ride the task item as well.
          scheduleDate: typeof node.attrs?.scheduleDate === 'string' ? node.attrs.scheduleDate : null,
          dueDate: typeof node.attrs?.dueDate === 'string' ? node.attrs.dueDate : null,
          cancelled: !!node.attrs?.cancelled,
          cancelledAt: typeof node.attrs?.cancelledAt === 'string' ? node.attrs.cancelledAt : null,
        });
      }
    }
    if (Array.isArray(node.content)) node.content.forEach(walk);
  };
  if (content && typeof content === 'object' && 'type' in (content as object)) {
    walk(content);
  }
  return tasks;
}

export type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

/**
 * G252 —— 非任务块的提醒投影输入。与 `collectTaskItems` 分开走：任务块的 `remindAt` 随任务行投影
 * （`Task.remindAt`），普通段落／标题块没有任务行可依，得靠自己的 `(documentId, blockId)` 地址。
 * 判据＝块上有 `blockId`（深链要它寻址）与 `remindAt`（时间），缺任一枚就跳过。
 *
 * G703 —— 顺手带上 `completedAt`：完成戳与提醒时刻并存，「标记为已解决」只打戳不删提醒。
 */
function collectBlockReminders(content: unknown): { blockId: string; title: string; remindAt: string; completedAt: string | null }[] {
  const reminders: { blockId: string; title: string; remindAt: string; completedAt: string | null }[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    const attrs = node.attrs ?? {};
    if (
      node.type !== 'taskItem' &&
      typeof attrs.blockId === 'string' && attrs.blockId &&
      typeof attrs.remindAt === 'string' && attrs.remindAt
    ) {
      reminders.push({
        blockId: attrs.blockId,
        title: pmNodeText(node).trim(),
        remindAt: attrs.remindAt,
        completedAt: typeof attrs.reminderCompletedAt === 'string' ? attrs.reminderCompletedAt : null,
      });
    }
    if (Array.isArray(node.content)) node.content.forEach(walk);
  };
  if (content && typeof content === 'object' && 'type' in (content as object)) walk(content);
  return reminders;
}
/**
 * 从编辑器实例取一份保存快照。已销毁时 getText/characters() 会抛，退到只凭
 * JSON 的同口径复刻（snapshotFromContent），不能把这版丢掉。
 */
function captureEditorSnapshot(editor: TiptapEditor): EditorSnapshot {
  return editor.isDestroyed
    ? snapshotFromContent(editor.getJSON())
    : takeEditorSnapshot({
        getJSON: () => editor.getJSON(),
        getText: () => editor.getText(),
        characters: () => editor.storage.characterCount.characters(),
      });
}

interface PendingSave {
  revision: number;
  /** 排程时所属文档。切文档不重挂载时保存闭包可能还绑着旧 documentId，
   * 写入目标只能认这一枚，不能认闭包/当前 prop。 */
  documentId: string;
  /** 切文档那一刻捕获的旧文档快照：之后编辑器里是新文档内容，
   * 旧文档的待存只能用这份兜底，绝不能现取。 */
  snapshot?: EditorSnapshot;
}

interface EditorProps {
  documentId: string;
  initialContent?: any;
  readOnly?: boolean;
  collaborative?: boolean;
  onUpdate?: (content: any, plainText: string, wordCount: number) => void;
  /** 打字时节流回灌的字数（不等保存成功）；保存成功仍经 onUpdate 带同一数字。 */
  onWordCountChange?: (wordCount: number) => void;
  onEditorReady?: (editor: TiptapEditor | null) => void;
  onSaveStateChange?: (state: SaveState) => void;
  onSaveNowReady?: (saveNow: (() => void) | null) => void;
  /** Page-level spell check (G65). Off unless the page turns it on. */
  spelling?: boolean;
  spellingLang?: string;
  /**
   * G145：访客可否跟随**跨文档**区块链接（官方 `enableObjectLinks`）。公开页把分享行的开关传进来；
   * 文档页不传（默认 true）。
   */
  followBlockLinks?: boolean;
}

/**
 * 块链接的开关写在编辑器的插件 storage 上（不重建 editor，也就不丢撤销栈与协作房间）。
 * 写入收在模块函数里：组件体只表达"这次写入"，不直接改从 prop 上取到的对象。
 */
function writeBlockLinkStore(
  editor: TiptapEditor,
  documentId: string,
  followBlockLinks: boolean,
): void {
  const storage = editor.storage.blockLink as
    | { hostDocumentId?: string; followOtherDocuments?: boolean }
    | undefined;
  if (!storage) return;
  storage.hostDocumentId = documentId;
  storage.followOtherDocuments = followBlockLinks;
}

export function Editor({
  documentId,
  initialContent,
  readOnly = false,
  collaborative = false,
  onUpdate,
  onWordCountChange,
  onEditorReady,
  onSaveStateChange,
  onSaveNowReady,
  spelling = false,
  spellingLang,
  followBlockLinks = true,
}: EditorProps) {
  // Created during the first render so the Collaboration extension can be built
  // synchronously; a ref write here would violate the rules of hooks.
  const [collabYdoc] = useState<Y.Doc | null>(() => (collaborative ? new Y.Doc() : null));
  const {
    ydoc: collabDoc,
    state: collabState,
    readOnly: collabReadOnly,
    awareness: collabAwareness,
  } = useCollabSession(documentId, collabYdoc, collaborative);
  // Server-side collab grants can arrive after mount, so every write path keys off
  // `locked` rather than the `readOnly` prop alone.
  const locked = readOnly || collabReadOnly;

  const saveTimerRef = useRef<NodeJS.Timeout | null>(null);
  // 每键只记 revision（脏标记）：全量快照（getJSON 深拷贝+getText+stringify）
  // 移到保存防抖到点时现取，长文档打字不再每键付全文档的序列化账。
  // pending 同时记排程时的 documentId：切文档不重挂载时防抖定时器可能在
  // 新文档内容已经换进来之后才响，写入目标与快照来源都得先对这枚 id。
  const pendingRef = useRef<PendingSave | null>(null);
  // 保存时现取快照要摸到编辑器实例；不清理成 null——卸载 flush 与保存重排
  // 都可能在编辑器销毁后跑，那时靠 isDestroyed 走 JSON 兜底快照。
  const editorRef = useRef<TiptapEditor | null>(null);
  const wordCountTimerRef = useRef<NodeJS.Timeout | null>(null);
  // 当前 prop 的 documentId（effect 里跟随）：onUpdate/savePending 闭包可能
  // 是编辑器创建时那一版，判断「现在是哪篇文档」只能认这枚 ref。
  const documentIdRef = useRef(documentId);
  useEffect(() => {
    documentIdRef.current = documentId;
  });
  // 正文与派生表是两张账，各记一枚带 documentId 的标记：正文落库不等于
  // 派生表跟上（见 needsDerivedSync），上一文档的标记也不能替新文档结账。
  const lastSavedRef = useRef<SavedMark | null>(null);
  const derivedSyncedRef = useRef<SavedMark | null>(null);
  const revisionRef = useRef(0);
  const savingRef = useRef(false);

  const setSaveState = useCallback((state: SaveState) => {
    onSaveStateChange?.(state);
  }, [onSaveStateChange]);

  /**
   * 反链与任务行这两张派生表谁都不许把"保存"本身拖下水，但也不能**静默**失败：一台拿着旧契约的
   * dev server 会让 `syncDocumentTasks` 整批 500（`Unknown column "cancelledAt"`），而屏上一直写着
   * 「已保存」⇒ 本机库里 `documentId` 非空的任务行数＝0 这件事从来没人看得见（G1497 的教训）。
   * ☆ 但这两张表是**另一张账**：正文行已经写进去了，就不能因为派生表没跟上而报「这版没保存」——
   *   那会把 `onUpdate`（标题/字数回灌）与 `deleteDraft` 一起扣下，把成功说成失败。
   *   所以正文的账照常结，派生表的失败单独记一枚脏标 ⇒ 徽标翻红，「重试」在没有 pending 时只补跑
   *   派生表那一路（不清脏标＝徽标一直红着，用户不会误以为已经同步好）。
   */
  const derivedDirtyRef = useRef<{ documentId: string; content: unknown; contentStr: string } | null>(null);

  // G966: the official editor registers under `textEditor-${++instanceCount}` and disables its
  // key defs during composition under `${id}disabled-for-ime`, so two live editors never share
  // one disabled entry.
  const [textEditorId] = useState(nextTextEditorId);

  const syncDerivedTables = async (targetDocumentId: string, content: unknown): Promise<boolean> => {
    try {
      const results = await Promise.allSettled([
        syncBacklinks(targetDocumentId, collectLinkedDocIds(content)),
        syncDocumentTasks(targetDocumentId, collectTaskItems(content)),
        syncDocumentBlockReminders(targetDocumentId, collectBlockReminders(content)),
      ]);
      const failed = results.filter((one): one is PromiseRejectedResult => one.status === 'rejected');
      for (const failure of failed) console.error('[save] 派生表同步失败', failure.reason);
      return failed.length === 0;
    } catch (error) {
      // collect* 在 allSettled 之前同步抛错也算派生同步失败，走脏标/补跑，
      // 不能冒泡成「正文保存失败」更不能被相等早退抹掉。
      console.error('[save] 派生表同步失败', error);
      return false;
    }
  };

  /** 记派生表这张账（不碰徽标）：成功推进 derivedSynced，失败写脏标待补跑/重试。 */
  const recordDerivedOutcome = (targetDocumentId: string, snapshot: EditorSnapshot, ok: boolean): void => {
    if (ok) {
      derivedSyncedRef.current = { documentId: targetDocumentId, contentStr: snapshot.contentStr };
      if (derivedDirtyRef.current?.documentId === targetDocumentId) derivedDirtyRef.current = null;
    } else {
      derivedDirtyRef.current = {
        documentId: targetDocumentId,
        content: snapshot.content,
        contentStr: snapshot.contentStr,
      };
    }
  };

  const applyDerivedOutcome = (targetDocumentId: string, snapshot: EditorSnapshot, ok: boolean): void => {
    recordDerivedOutcome(targetDocumentId, snapshot, ok);
    // 旧文档的派生结果不许翻新文档的徽标。
    if (targetDocumentId === documentIdRef.current) setSaveState(ok ? 'saved' : 'error');
  };

  const retryDerived = async (): Promise<void> => {
    const dirty = derivedDirtyRef.current;
    if (!dirty) return;
    setSaveState('saving');
    if (await syncDerivedTables(dirty.documentId, dirty.content)) {
      derivedSyncedRef.current = { documentId: dirty.documentId, contentStr: dirty.contentStr };
      if (derivedDirtyRef.current === dirty) derivedDirtyRef.current = null;
      setSaveState('saved');
    } else {
      setSaveState('error');
    }
  };

  const savePending = async () => {
    const pending = pendingRef.current;
    if (!pending || savingRef.current) return;
    // 写入目标认排程时记下的 documentId，不认闭包捕获的 prop。
    const targetDocumentId = pending.documentId;
    const source = pendingSnapshotSource(pending, documentIdRef.current);
    if (source === 'drop' || (source === 'editor' && !editorRef.current)) {
      // 已切文档且没有切走那一刻捕获的快照：编辑器里是新文档内容，
      // 现取会把 B 写进 A。宁可丢弃这趟并报 error，也绝不串写。
      if (pendingRef.current === pending) pendingRef.current = null;
      setSaveState('error');
      return;
    }
    // 快照在保存这一刻同步取：卸载 flush 的 cleanup 在 useEditor 的销毁之前跑，
    // 所以这里摸到的编辑器还活着；若是保存重排跑到销毁之后（保存进行中又打了字
    // 随即离开），captureEditorSnapshot 退到 JSON 复刻。之后所有 await 用的
    // 都是这份副本，不再碰编辑器。
    const snapshot = pending.snapshot ?? captureEditorSnapshot(editorRef.current!);
    // 保存期间又有新编辑（或切了文档）：pending 已被新的一项顶替，
    // 这一趟不结账（不清 pending、不回灌旧字数），finally 会接着存新版。
    const superseded = () => pendingRef.current !== pending;
    const settle = () => {
      if (!superseded()) pendingRef.current = null;
      if (targetDocumentId === documentIdRef.current) {
        onUpdate?.(snapshot.content, snapshot.plainText, snapshot.wordCount);
      }
    };

    savingRef.current = true;
    try {
      if (markMatches(lastSavedRef.current, targetDocumentId, snapshot.contentStr)) {
        // 打了又删回已保存的样子：正文没有要写的。但派生表可能还欠着这一版
        // （保存进行中打字又删回时派生同步被 revision 推进跳过、或上次同步
        // 失败），欠着就先补跑，成功才许报「已保存」。
        if (needsDerivedSync(derivedSyncedRef.current, targetDocumentId, snapshot.contentStr)) {
          if (targetDocumentId === documentIdRef.current) setSaveState('saving');
          const synced = await syncDerivedTables(targetDocumentId, snapshot.content);
          recordDerivedOutcome(targetDocumentId, snapshot, synced);
          if (superseded()) return;
          settle();
          if (!collaborative) void deleteDraft(targetDocumentId).catch(() => {});
          if (targetDocumentId === documentIdRef.current) setSaveState(synced ? 'saved' : 'error');
          return;
        }
        settle();
        if (!collaborative) void deleteDraft(targetDocumentId).catch(() => {});
        if (targetDocumentId === documentIdRef.current) {
          setSaveState(derivedDirtyRef.current?.documentId === targetDocumentId ? 'error' : 'saved');
        }
        return;
      }

      if (targetDocumentId === documentIdRef.current) setSaveState('saving');
      if (collaborative) {
        // The Yjs room is the source of truth, and the collab server mirrors it
        // into Document.content. Writing that row from every open tab is what
        // used to clobber newer edits with a stale full-document overwrite, so
        // only the side tables that nothing else derives are synced here.
        const synced = await syncDerivedTables(targetDocumentId, snapshot.content);
        lastSavedRef.current = { documentId: targetDocumentId, contentStr: snapshot.contentStr };
        // 同步期间又有新编辑也要记账：删回这一版时靠 derivedSynced 判断
        // 派生表是否已跟上，失败则靠脏标补跑，不能把 synced 丢掉。
        recordDerivedOutcome(targetDocumentId, snapshot, synced);
        if (superseded()) return;
        settle();
        applyDerivedOutcome(targetDocumentId, snapshot, synced);
        return;
      }

      await updateDocument(targetDocumentId, {
        content: snapshot.content,
        plainText: snapshot.plainText,
        wordCount: snapshot.wordCount,
      });
      lastSavedRef.current = { documentId: targetDocumentId, contentStr: snapshot.contentStr };
      // 同文档又有新编辑：派生同步留给新版那趟（若新版删回这一版，相等
      // 早退会发现 derivedSynced 没跟上并补跑）。已切到别的文档则没有
      // 下一趟替旧文档同步，必须在这里把派生表跑完再走。
      if (superseded() && pendingRef.current?.documentId === targetDocumentId) return;
      const synced = await syncDerivedTables(targetDocumentId, snapshot.content);
      recordDerivedOutcome(targetDocumentId, snapshot, synced);
      if (superseded()) return;
      settle();
      void deleteDraft(targetDocumentId).catch(() => {});
      applyDerivedOutcome(targetDocumentId, snapshot, synced);
    } catch {
      if (targetDocumentId === documentIdRef.current) setSaveState('error');
      void saveDraft({
        documentId: targetDocumentId,
        content: snapshot.content,
        plainText: snapshot.plainText,
        wordCount: snapshot.wordCount,
        contentStr: snapshot.contentStr,
        savedAt: Date.now(),
      }).catch(() => {});
    } finally {
      savingRef.current = false;
      if (pendingRef.current && pendingRef.current !== pending) {
        queueMicrotask(() => void savePendingRef.current());
      }
    }
  };

  const savePendingRef = useRef(savePending);
  useEffect(() => {
    savePendingRef.current = savePending;
  });

  // 切文档不重挂载的防线：documentId 一变，先把旧文档待存的快照在编辑器
  // 内容被新文档换掉之前捕获下来并立即 flush（写入目标是旧 id），之后
  // 编辑器里再怎么变都不会串写进旧文档。DocumentEditor 已给 Editor 加
  // key={doc.id} 正常会重挂载，这条防线兜住其它不带 key 的宿主。
  const prevDocumentIdRef = useRef(documentId);
  useEffect(() => {
    const prevDocumentId = prevDocumentIdRef.current;
    prevDocumentIdRef.current = documentId;
    if (prevDocumentId === documentId) return;
    const pending = pendingRef.current;
    if (pending && pending.documentId === prevDocumentId && !pending.snapshot && editorRef.current) {
      pending.snapshot = captureEditorSnapshot(editorRef.current);
    }
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (pendingRef.current) void savePendingRef.current();
  }, [documentId]);

  /**
   * 字数回灌走节流而不是每键：首键排一趟 500ms 后的计数，持续打字时至多
   * 每 500ms 数一次（characters() 是全文档 textBetween，不能每键跑），
   * 停手后最后一趟自然带上最终数字；保存成功时 onUpdate 还会再带一次。
   */
  const scheduleWordCount = () => {
    if (!onWordCountChange || wordCountTimerRef.current) return;
    wordCountTimerRef.current = setTimeout(() => {
      wordCountTimerRef.current = null;
      const current = editorRef.current;
      if (current && !current.isDestroyed) {
        onWordCountChange(current.storage.characterCount.characters());
      }
    }, 500);
  };

  const scheduleSave = (delay = 2000) => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      // 走 ref 拿最新一版 savePending，不用排程时闭包捕获的旧 documentId。
      void savePendingRef.current();
    }, delay);
  };

  // The room keeps its own copy of the content, but `Document.content` — which the
  // public page, export, search and version snapshots read — only moves when this
  // debounced write lands. Leaving the editor inside the debounce window used to drop
  // it, so flush instead of clearing the timer.
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (wordCountTimerRef.current) {
        clearTimeout(wordCountTimerRef.current);
        wordCountTimerRef.current = null;
      }
      void savePendingRef.current();
    };
  }, []);

  const editor = useEditor({
    // The editor only ever mounts client-side; opting out avoids a hydration mismatch.
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        codeBlock: false,
        // Official Shift-Enter does nothing on a document page. StarterKit's HardBreak
        // binds that key, so drop the shortcut and keep the node via OfficialHardBreak.
        hardBreak: false,
        // Our divider carries four weights; StarterKit's plain <hr> would compete
        // for the `---` input rule and produce a second, featureless node.
        horizontalRule: false,
        heading: {
          // h1–h4 are the four official style slots (title/subtitle/heading/strong), so
          // `Ctrl-Shift-4` needs level 4 in the schema. The `#### ` markdown entry stays
          // MarkdownShortcuts' (Strong = bold text, G1557) — that extension runs first by priority.
          levels: [1, 2, 3, 4],
        },
        underline: {},
        // StarterKit's TrailingNode appends an empty paragraph whenever the doc's last
        // block isn't a paragraph, so wrapping the tail blocks in a list left a stray
        // empty line (G1485). A list item already holds a paragraph, so the caret is
        // reachable without it — Enter on an empty item still exits the list.
        trailingNode: { notAfter: ['bulletList', 'orderedList', 'taskList', 'linkPreview', 'heading'] },
        link: {
          openOnClick: false,
          HTMLAttributes: {
            class: 'text-primary underline-offset-4 hover:underline',
          },
        },
        dropcursor: {
          width: 2,
          class: 'ProseMirror-dropcursor',
        },
        // Yjs owns history in collaborative rooms; its own undo would revert
        // another editor's changes.
        undoRedo: collaborative ? false : {},
      }),
      OfficialHardBreak,
      TextAlign.configure({
        // 与「格式」面板的对齐判定同源（`format-presence.ts`）：面板点亮某一档，正文就必须写得进这一档。
        types: ALIGNABLE_TYPES,
      }),
      TaskList.configure({
        HTMLAttributes: {
          class: 'task-list',
        },
      }),
      ReminderPill,
      TaskItem.extend({
        // G1563: the official AX tree has no checkbox at all. Local keeps it on purpose (a screen
        // reader should learn the row is checkable); the label uses the task text instead of
        // TipTap's English synthetic string.
        addOptions(): any {
          return {
            ...(this.parent?.() as any),
            a11y: {
              checkboxLabel: (node: { textContent: string }, checked: boolean) =>
                `${checked ? '已完成' : '未完成'}：${node.textContent || '任务'}`,
            },
          };
        },
        addAttributes() {
          return {
            ...this.parent?.(),
            taskId: {
              default: null,
              parseHTML: (element) => element.getAttribute('data-task-id'),
              renderHTML: (attributes) => attributes.taskId
                ? { 'data-task-id': attributes.taskId }
                : {},
            },
            // The reminder lives on the task item and rides the existing task sync, which already
            // carries remindAt. It is not a document transaction of its own.
            remindAt: {
              default: null,
              parseHTML: (element) => element.getAttribute('data-remind-at'),
              renderHTML: (attributes) => attributes.remindAt
                ? { 'data-remind-at': attributes.remindAt }
                : {},
            },
            // G703: 「标记为已解决」在提醒上打完成戳，remindAt 原样留着（官方 completionDate 与
            // dueDate 并存）。两枚属性一起进 doc JSON，完成态才谈得上持久。
            reminderCompletedAt: {
              default: null,
              parseHTML: (element) => element.getAttribute('data-reminder-completed-at'),
              renderHTML: (attributes) => attributes.reminderCompletedAt
                ? { 'data-reminder-completed-at': attributes.reminderCompletedAt }
                : {},
            },
            // 官方是「一条轴、三档」（tasks.md:11）：取消不是第二个勾选框，它把完成态让出来，
            // 并且自己记一个时间戳（`tasks.canceled.on`）。两枚属性都得进 doc JSON，取消才谈得上持久。
            cancelled: {
              default: false,
              parseHTML: (element) => element.getAttribute('data-cancelled') === 'true',
              renderHTML: (attributes) => attributes.cancelled
                ? { 'data-cancelled': 'true' }
                : {},
            },
            cancelledAt: {
              default: null,
              parseHTML: (element) => element.getAttribute('data-cancelled-at'),
              renderHTML: (attributes) => attributes.cancelledAt
                ? { 'data-cancelled-at': attributes.cancelledAt }
                : {},
            },
            // G357: the two other time semantics ride the task item next to `remindAt`, so the row
            // can show the calendar (schedule) and flag (deadline) icons beside the reminder pill.
            scheduleDate: {
              default: null,
              parseHTML: (element) => element.getAttribute('data-schedule-date'),
              renderHTML: (attributes) => attributes.scheduleDate
                ? { 'data-schedule-date': attributes.scheduleDate }
                : {},
            },
            dueDate: {
              default: null,
              parseHTML: (element) => element.getAttribute('data-due-date'),
              renderHTML: (attributes) => attributes.dueDate
                ? { 'data-due-date': attributes.dueDate }
                : {},
            },
          };
        },
      }).configure({
        nested: true,
        HTMLAttributes: {
          class: 'task-list-item',
        },
      }),
      Highlight.configure({
        multicolor: true,
      }),
      Placeholder.configure({
        placeholder: '输入 / 使用命令...',
      }),
      CharacterCount,
      Typography,
      TextStyle,
      Color,
      CodeBlockLowlight.extend({
        addNodeView() {
          return ReactNodeViewRenderer(CodeBlockView);
        },
        addAttributes() {
          return {
            ...this.parent?.(),
            // The block's code theme (G1093/G1108). Official keeps theme and content on separate
            // actions so their undos stay independent; here it is one attribute, which is a
            // declared local deviation rather than an oversight.
            themeId: {
              default: 'auto',
              parseHTML: (element) => element.getAttribute('data-theme-id') ?? 'auto',
              renderHTML: (attributes) => ({ 'data-theme-id': attributes.themeId }),
            },
          };
        },
      }).configure({
        lowlight,
      }),
      Table.extend({
        addAttributes() {
          return {
            ...this.parent?.(),
            // 隔行颜色 (table.row.color.alternating). G510: the value is a theme colour id, not a
            // flag — `null` means off, and the old `"true"` rows read as the default colour.
            alternating: {
              default: null,
              parseHTML: (element) => readAlternating(element.getAttribute('data-alternating')),
              renderHTML: (attributes) => {
                const color = altColorValue(attributes.alternating);
                if (!color) return {};
                return {
                  'data-alternating': attributes.alternating,
                  style: `--alt-row-bg:${color}`,
                };
              },
            },
          };
        },
      }).configure({
        resizable: true,
      }),
      TableRow.extend({
        addAttributes() {
          return {
            ...this.parent?.(),
            // G439: a stable row id, minted on first parse, so a cell can be deep-linked and a
            // formula's directional reference can address it. The official cell carries
            // `{id, rowId, columnId, blockId}`; locally the row and cell ids are the two we need.
            rowId: {
              default: null,
              parseHTML: (element) => element.getAttribute('data-row-id'),
              renderHTML: (attributes) =>
                attributes.rowId ? { 'data-row-id': String(attributes.rowId) } : {},
            },
          };
        },
      }),
      TableCell.extend({
        addAttributes() {
          return {
            ...this.parent?.(),
            // G439: a stable cell id (official `VLe`'s `cellId`), so a cell is addressable across
            // the persistence layer rather than only positionally.
            cellId: {
              default: null,
              parseHTML: (element) => element.getAttribute('data-cell-id'),
              renderHTML: (attributes) =>
                attributes.cellId ? { 'data-cell-id': String(attributes.cellId) } : {},
            },
            backgroundColor: {
              default: null,
              parseHTML: (element) =>
                element.style.backgroundColor || null,
              renderHTML: (attributes) => {
                if (!attributes.backgroundColor) return {};
                return { style: `background-color: ${attributes.backgroundColor}` };
              },
            },
            color: {
              default: null,
              parseHTML: (element) => element.style.color || null,
              renderHTML: (attributes) => {
                if (!attributes.color) return {};
                return { style: `color: ${attributes.color}` };
              },
            },
          };
        },
      }),
      TableHeader,
      Callout,
      ToggleBlock,
      GradientHighlight,
      FocusStyle,
      ShadedStyle,
      BlockFont,
      ImageBlock,
      Attachment,
      LinkPreview,
      ImageGallery,
      Drawing,
      VideoEmbed,
      AudioEmbed,
      HtmlEmbed,
      Divider,
      BlockIndent,
      MathBlock,
      InlineMath,
      DayAtom,
      TagAtom,
      Mention,
      BlockLink.configure({ hostDocumentId: documentId, followOtherDocuments: followBlockLinks }),
      BlockId,
      BlockReminderAttr,
      TaskItemId,
      BlockEmoji,
      MirrorBlock.configure({ hostDocumentId: documentId }),
      BlockLinkSuggestion,
      MentionUserSuggestion.configure({ documentId }),
      EmojiSuggestion,
      FontSize,
      WritingDirection,
      Columns,
      Column,
      TableOfContents,
      WhiteboardLink,
      WhiteboardEmbed,
      SidebarDrop,
      CardBlock,
      CollectionBlock,
      PageBlock.configure({ hostDocumentId: documentId }),
      MarkdownShortcuts,
      SlashCommand,
      FindReplace,
      CraftKeymap,
      // G618: block selection gets a visible outline plus a per-block badge node.
      BlockSelectionChrome,
      CommentMark.configure({
        HTMLAttributes: {
          class: 'comment-mark',
        },
      }),
      ...(collabDoc
        ? [Collaboration.configure({ document: collabDoc, field: 'default' })]
        : []),
    ],
    content: collaborative ? '' : initialContent || '',
    // G1558: official markdown marks convert on the space *after* the closing marker; StarterKit's
    // bold/italic/code/strike/highlight rules convert at the marker itself, and TipTap 3 gates rules
    // per extension with this allowlist only. Those five are left out here and their space-triggered
    // replacements live in MarkdownShortcuts — every other rule provider is named so its behaviour
    // stays as collected (block rules are already space-triggered).
    enableInputRules: [
      'heading',
      'bulletList',
      'orderedList',
      'blockquote',
      'taskItem',
      'codeBlock',
      'divider',
      'typography',
      'link',
      'markdownShortcuts',
    ],
    editable: !locked,
    editorProps: {
      attributes: {
        class: 'prose prose-sm max-w-none focus:outline-none',
        // G1562: the official editable region is a multiline textbox in the AX tree; without
        // these it reads as a generic node.
        role: 'textbox',
        'aria-multiline': 'true',
        spellcheck: spelling ? 'true' : 'false',
        ...(spelling && spellingLang ? { lang: spellingLang } : {}),
      },
      handleClick: (view, _pos, event) => {
        // G558/G565: a `day://YYYY.MM.DD` link opens that daily note. Other craft schemes
        // (`tex://`, `craftdocs://`, `craft://`) have no local route yet, so they stay inert
        // rather than being swallowed silently.
        const anchor = (event.target as HTMLElement | null)?.closest?.('a');
        const href = anchor?.getAttribute('href') ?? '';
        // G121：`craft://` 内部寻址（文档/文件夹保留字/任务视图/标签/日历）。
        const internal = craftSchemeRoute(href);
        if (internal) {
          event.preventDefault();
          window.location.assign(internal);
          return true;
        }
        const target = craftHrefTarget(href);
        if (!target) return false;
        event.preventDefault();
        window.location.assign(target);
        return true;
      },
      handlePaste: (view, event) => {        const files = Array.from(event.clipboardData?.files ?? []).filter((f) =>
          f.type.startsWith('image/')
        );
        if (files.length === 0) {
          const text = event.clipboardData?.getData('text/plain')?.trim() ?? '';
          // G1602: inside a **non-empty** table cell, a paste replaces the whole cell (the official
          // treats the cell as an overwritable field, not as prose you insert into). Locally the
          // default was "insert at the caret", so `AA` + `BB` ended up as `AABB`.
          const { $from } = view.state.selection;
          let cellDepth = -1;
          for (let depth = $from.depth; depth > 0; depth -= 1) {
            const name = $from.node(depth).type.name;
            if (name === 'tableCell' || name === 'tableHeader') {
              cellDepth = depth;
              break;
            }
          }
          if (cellDepth > 0) {
            const cell = $from.node(cellDepth);
            if (
              shouldReplaceCellOnPaste({
                inCell: true,
                cellNonEmpty: cell.textContent.length > 0 || cell.childCount > 1 || (cell.firstChild?.content.size ?? 0) > 0,
                clipboardText: text,
              })
            ) {
              event.preventDefault();
              const cellPos = $from.before(cellDepth);
              const tr = view.state.tr.delete(cellPos + 1, cellPos + cell.nodeSize - 1);
              if (text) tr.insertText(text, cellPos + 1);
              view.dispatch(tr);
              return true;
            }
          }
          const { empty } = view.state.selection;
          if (
            empty &&
            view.state.schema.nodes.linkPreview &&
            /^https?:\/\/\S+$/.test(text)
          ) {
            event.preventDefault();
            view.dispatch(
              view.state.tr.replaceSelectionWith(
                view.state.schema.nodes.linkPreview.create({ url: text })
              )
            );
            return true;
          }
          return false;
        }
        event.preventDefault();
        void (async () => {
          for (const file of files) {
            try {
              const { url } = await uploadFile(file);
              view.dispatch(
                view.state.tr.replaceSelectionWith(
                  view.state.schema.nodes.imageBlock.create({
                    src: url,
                    alt: file.name,
                  })
                )
              );
            } catch {
              // G303: a paste that cannot land says so — `alert.failed.to.paste`.
              toast.add({ id: 'paste-failed', type: 'error', title: PASTE_FAILED });
            }
          }
        })();
        return true;
      },
    },
    onUpdate: ({ editor }) => {
      if (locked) return;
      editorRef.current = editor;
      revisionRef.current += 1;
      pendingRef.current = { revision: revisionRef.current, documentId: documentIdRef.current };
      setSaveState('dirty');
      scheduleWordCount();
      scheduleSave();
    },
  });

  useEffect(() => {
    if (editor) editorRef.current = editor;
  }, [editor]);

  useEffect(() => {
    editor?.setEditable(!locked);
  }, [editor, locked]);

  // G145：公开页的「访客可以跳转区块链接」可能在编辑器建好之后才读到（镜像刷新），所以
  // 把开关写回 storage，而不是重建编辑器——重建会丢掉撤销栈与协作房间。
  useEffect(() => {
    if (!editor) return;
    writeBlockLinkStore(editor, documentId, followBlockLinks);
  }, [editor, documentId, followBlockLinks]);

  useEffect(() => {
    if (!editor) return;
    let stop: (() => void) | undefined;
    const jump = () => {
      stop?.();
      const anchor = readAnchorHash(window.location.hash);
      if (anchor) stop = jumpToAnchor(editor, anchor);
    };
    jump();
    window.addEventListener('hashchange', jump);
    return () => {
      window.removeEventListener('hashchange', jump);
      stop?.();
    };
  }, [editor, documentId]);

  useEffect(() => {
    if (editor) onEditorReady?.(editor);
    return () => {
      onEditorReady?.(null);
    };
  }, [editor, onEditorReady]);

  useEffect(() => {
    if (!editor || locked) return;
    if (collaborative && collabState === 'synced' && collabDoc && initialContent) {
      const fragment = collabDoc.getXmlFragment('default');
      // y-sync 绑定就把脚手架空段写进房间（可能还多一枚 trailing 空段），
      // 所以「还没播种」不能只看 length===0，也不能依赖 editor.isEmpty。
      if (isEffectivelyEmptyFragment(fragment)) {
        // Migrating a legacy document into its room. Only the client that wins
        // the server-side claim may do it: two seeders mean two independent
        // inserts of the same body, and the CRDT merge keeps both.
        void (async () => {
          let granted = false;
          try {
            const res = await fetch('/api/collab/claim-seed', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ documentId }),
            });
            granted = res.ok && (await res.json())?.granted === true;
          } catch {
            granted = false;
          }
          if (!granted) return;
          // Re-check under the claim: another client may have seeded while the
          // request was in flight.
          if (!isEffectivelyEmptyFragment(collabDoc.getXmlFragment('default'))) return;
          editor.commands.setContent(initialContent as never);
        })();
      }
      return;
    }
    if (collaborative) return;
    let cancelled = false;
    void getDraft(documentId)
      .then(async (draft) => {
        if (cancelled || !draft) return;
        if (JSON.stringify(editor.getJSON()) === draft.contentStr) {
          await deleteDraft(documentId).catch(() => {});
          return;
        }
        editor.commands.setContent(draft.content as never);
        setSaveState('dirty');
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [editor, locked, documentId, setSaveState, collaborative, collabState, collabDoc, initialContent]);

  useEffect(() => {
    // 「重试」那枚按钮：还有没写出去的正文就整趟重跑；正文已经落地、只有派生表欠着，就只补派生表。
    if (editor && !locked) onSaveNowReady?.(() => {
      if (pendingRef.current) void savePending();
      else void retryDerived();
    });
    return () => onSaveNowReady?.(null);
  }, [editor, onSaveNowReady, locked, savePending, retryDerived]);

  useEffect(() => {
    // DOM-level intercept for slash-command drag-and-drop.
    // PM processes the drop first (inserting text/plain as fallback), then our command overwrites it.
    if (!editor) return;
    const dom = editor.view.dom;

    let pendingSlash: { name: string } | null = null;

    const onDragOver = (e: Event) => {
      const dt = (e as DragEvent).dataTransfer;
      if (!dt || !dt.types.includes('application/x-crafty-slash-command')) return;
      e.preventDefault();
      dt.dropEffect = 'copy';
    };

    const onDragStart = (e: Event) => {
      const dt = (e as DragEvent).dataTransfer;
      if (!dt) return;
      const raw = dt.getData('application/x-crafty-slash-command');
      if (!raw) return;
      try { pendingSlash = JSON.parse(raw); } catch { pendingSlash = null; }
    };

    const onDrop = (e: Event) => {
      if (!pendingSlash) return;
      const cmd = slashCommands.find((c) => c.name === pendingSlash!.name);
      pendingSlash = null;
      if (!cmd) return;

      // Let PM finish processing the drop first, then run our command.
      // PM may insert text/plain; our command replaces it with the correct block.
      requestAnimationFrame(() => {
        try {
          const { from, to } = editor.state.selection;
          const range = from === to ? { from, to: from } : { from, to };
          cmd.command(editor, range);
        } catch {}
      });
    };

    window.addEventListener('dragover', onDragOver, true);
    window.addEventListener('dragstart', onDragStart, true);
    dom.addEventListener('drop', onDrop);

    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }
      window.removeEventListener('dragover', onDragOver, true);
      window.removeEventListener('dragstart', onDragStart, true);
      dom.removeEventListener('drop', onDrop);
    };
  }, [editor]);

  // G160：正文里的待办勾选行也吃同一档「完成任务的外观」。和拼写开关同理——偏好会在编辑器建好
  // 之后才从本机镜像读到／被设置页改掉，所以写进 editable 的 data 属性由 CSS 接管，而不是建编辑器时定死。
  const completedAppearance = useCompletedTaskAppearance();

  // `editorProps` is read once, when the editor is created. The spell-check switch lives on the page,
  // so it has to be written onto the editable after the fact or toggling it would do nothing.
  useEffect(() => {
    const dom = editor?.view.dom;
    if (!dom) return;
    dom.setAttribute('spellcheck', spelling ? 'true' : 'false');
    if (spelling && spellingLang) dom.setAttribute('lang', spellingLang);
    else dom.removeAttribute('lang');
    dom.setAttribute('data-completed-appearance', completedAppearance);
  }, [editor, spelling, spellingLang, completedAppearance]);

  // G865/G966: while an IME candidate window is open the official editor takes its key
  // definitions out of the focus stack, so no shortcut can fire on a half-typed word. The entry
  // id is per editor instance (`<textEditor-N>disabled-for-ime`), not one global constant.
  useEffect(() => {
    const dom = editor?.view.dom;
    if (!dom) return;
    const onStart = () => disableKeyDefs(textEditorId);
    const onEnd = () => enableKeyDefs(textEditorId);
    dom.addEventListener('compositionstart', onStart);
    dom.addEventListener('compositionend', onEnd);
    dom.addEventListener('blur', onEnd);
    return () => {
      dom.removeEventListener('compositionstart', onStart);
      dom.removeEventListener('compositionend', onEnd);
      dom.removeEventListener('blur', onEnd);
      enableKeyDefs(textEditorId);
    };
  }, [editor, textEditorId]);

  if (!editor) return null;

  if (locked) {
    return (
      <div className="relative">
        <CursorLayer editor={editor} awareness={collabAwareness} documentId={documentId} />
        <EditorContent editor={editor} />
      </div>
    );
  }

  return (
    <div className="relative">
      <CursorLayer editor={editor} awareness={collabAwareness} documentId={documentId} />
      <DragHandle editor={editor} documentId={documentId} />
      <EditorBubbleMenu editor={editor} />
      <AiBubbleMenu editor={editor} documentId={documentId} />
      <RemindMenuHost editor={editor} />
      <CardConfigHost editor={editor} />
      <TableToolbar editor={editor} />
      {collaborative && (collabState === 'error' || collabState === 'offline') && (
        <p
          role="status"
          className="mb-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          协作连接已断开，此后的修改不会同步到服务器。若你是通过分享链接编辑的，权限可能已被变更。
        </p>
      )}
      <EditorContent editor={editor} />
      {/* G347：灯箱只挂一次，读全局 store 字段 —— 任何图片块把地址丢进去即可开。 */}
      <Lightbox />
      <ImageGenDialogHost editor={editor} />
    </div>
  );
}
