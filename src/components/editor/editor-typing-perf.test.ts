import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  countCharactersInContent,
  markMatches,
  needsDerivedSync,
  pendingSnapshotSource,
  plainTextFromContent,
  snapshotFromContent,
  takeEditorSnapshot,
} from '@/lib/editor/editor-snapshot';

/**
 * 打字手感批次（组 A）：每键不再全量序列化、左侧工具面板关着时不遍历全文档、
 * 装饰器在事务未改文档时不全扫、字数打开不是 0 且打字时防抖更新。
 * 纯逻辑（快照/字数口径）直接测；组件接线沿用本仓的 source-reading 手法。
 */

function read(...parts: string[]): string {
  return readFileSync(join(process.cwd(), ...parts), 'utf8');
}

/** 取 `marker` 之后到 `endMarker` 之前的源码片段（接线断言只看这一段）。 */
function sliceBetween(src: string, marker: string, endMarker: string): string {
  const start = src.indexOf(marker);
  expect(start, `找不到 ${marker}＝接线判据失效`).toBeGreaterThanOrEqual(0);
  const end = src.indexOf(endMarker, start + marker.length);
  expect(end, `找不到 ${endMarker}＝接线判据失效`).toBeGreaterThan(start);
  return src.slice(start, end);
}

describe('countCharactersInContent：与 CharacterCount.characters() 同口径', () => {
  it('文本节点按长度计，块与块之间不加分隔符', () => {
    const content = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '标题' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'hello' }, { type: 'text', text: ' world' }] },
        { type: 'paragraph' },
      ],
    };
    // characters() = textBetween(0, size, undefined, ' ').length：无块分隔符。
    expect(countCharactersInContent(content)).toBe(2 + 11);
  });

  it('嵌套结构（列表/任务）里的文本都计入', () => {
    const content = {
      type: 'doc',
      content: [
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { checked: false },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: '写周报' }] }],
            },
          ],
        },
        {
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '引' }] }],
        },
      ],
    };
    expect(countCharactersInContent(content)).toBe(4);
  });

  it('原子/叶子节点按一枚空格计（textBetween 的 leafText）', () => {
    const content = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'a' }, { type: 'mention', attrs: { label: '某人' } }, { type: 'hardBreak' }] },
        { type: 'imageBlock', attrs: { src: 'x.png' } },
        { type: 'divider' },
      ],
    };
    expect(countCharactersInContent(content)).toBe(1 + 1 + 1 + 1 + 1);
  });

  it('空/异常内容是 0，不抛', () => {
    expect(countCharactersInContent(null)).toBe(0);
    expect(countCharactersInContent(undefined)).toBe(0);
    expect(countCharactersInContent('')).toBe(0);
    expect(countCharactersInContent({ type: 'doc' })).toBe(0);
    expect(countCharactersInContent({ type: 'doc', content: [] })).toBe(0);
  });
});

describe('takeEditorSnapshot：保存时才取的一次性快照', () => {
  it('深拷贝内容、带 plainText/wordCount/contentStr，且与编辑器后续改动隔离', () => {
    const live = {
      type: 'doc',
      content: [{ type: 'taskItem', attrs: {}, content: [{ type: 'text', text: '任务' }] }],
    };
    const snapshot = takeEditorSnapshot({
      getJSON: () => live,
      getText: () => '任务',
      characters: () => 2,
    });
    expect(snapshot.plainText).toBe('任务');
    expect(snapshot.wordCount).toBe(2);
    expect(snapshot.contentStr).toBe(JSON.stringify(live));
    // collectTaskItems 会往快照节点上写 taskId；快照必须是副本，不能回写编辑器的对象。
    (snapshot.content as typeof live).content[0].attrs = { taskId: 'x' };
    expect(live.content[0].attrs).toEqual({});
  });
});

describe('snapshotFromContent：编辑器已销毁时的兜底快照', () => {
  it('只凭 JSON 也能凑出可落库的 content/plainText/wordCount', () => {
    // 保存进行中又打了字、随即离开页面：重排的那趟保存跑时编辑器已销毁，
    // getText/characters() 会抛，只剩 getJSON() 可用——不能因此丢掉这版。
    const snapshot = snapshotFromContent({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '第一段' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text', text: 'b' }] },
        { type: 'imageBlock', attrs: { src: 'x.png' } },
      ],
    });
    // plainText 复刻 getText 口径：块前 \n\n 分隔（imageBlock 也是块，
    // 末尾留一枚分隔符）、hardBreak 换行——与正常保存逐字一致，不停在近似值。
    expect(snapshot.plainText).toBe('第一段\n\na\nb\n\n');
    expect(snapshot.wordCount).toBe(3 + 3 + 1);
    expect(snapshot.contentStr).toBe(JSON.stringify(snapshot.content));
  });
});

describe('A1：onUpdate 每键不做全量序列化', () => {
  const editor = read('src', 'components', 'editor', 'Editor.tsx');

  it('onUpdate 只记 revision/脏标记并排防抖，不取快照', () => {
    const onUpdate = sliceBetween(editor, 'onUpdate: ({ editor }) => {', '\n    },\n  });');
    expect(onUpdate).not.toContain('getJSON');
    expect(onUpdate).not.toContain('getText');
    expect(onUpdate).not.toContain('JSON.stringify');
    expect(onUpdate).not.toContain('JSON.parse');
    expect(onUpdate).not.toContain('characters()');
    expect(onUpdate).toContain('pendingRef.current = { revision: revisionRef.current, documentId: documentIdRef.current }');
    expect(onUpdate).toContain('scheduleSave()');
  });

  it('pending 只留 revision+documentId，快照在 savePending 里同步取（卸载 flush 也赶在销毁前）', () => {
    expect(editor).toContain('const pendingRef = useRef<PendingSave | null>(null)');
    const savePending = sliceBetween(editor, 'const savePending = async () => {', 'const scheduleSave');
    expect(savePending).toContain('captureEditorSnapshot(editorRef.current!)');
    // 协作模式仍不写 Document.content 行，只同步派生表。
    expect(savePending).toContain('if (collaborative)');
    expect(savePending).toContain('syncDerivedTables(targetDocumentId, snapshot.content)');
    // 保存失败仍落草稿，且草稿带的是本次快照。
    expect(savePending).toContain('saveDraft({');
    expect(savePending).toContain('contentStr: snapshot.contentStr');
  });
});

describe('A1：LeftToolRail 面板关着时不遍历全文档', () => {
  const rail = read('src', 'components', 'editor', 'LeftToolRail.tsx');

  it('只算当前打开的那一档，关着时三档都不算', () => {
    expect(rail).toContain("active === 'attachments' ? collectAttachments(doc) : []");
    expect(rail).toContain("active === 'tasks' ? collectTasks(doc) : []");
    expect(rail).toContain("active === 'toc' ? extractToc(doc) : []");
    expect(rail).not.toContain('const attachments = collectAttachments(doc);');
  });

  it('面板关着时不订阅 update；开着时防抖刷新而不是每键重渲染', () => {
    const effect = sliceBetween(rail, 'useEffect(() => {', 'const doc = editor?.state.doc;');
    expect(effect).toContain('if (!editor || !active) return;');
    expect(effect).toContain('setTimeout');
    expect(effect).toContain('clearTimeout');
  });
});

describe('A1：装饰器 docChanged 短路', () => {
  it('reminder-pill：未改文档且悬停/选中任务未变时复用旧 DecorationSet', () => {
    const src = read('src', 'components', 'editor', 'extensions', 'reminder-pill.ts');
    expect(src).toContain('!tr.docChanged');
    expect(src).toContain('return prev;');
    // 悬停/选中仍要能点亮图标：短路条件必须同时看这两者，不能只看 docChanged。
    expect(src).toMatch(/!tr\.docChanged && hover === prev\.hover && selected === prev\.selected/);
  });

  it('block-emoji：未改文档时复用旧 DecorationSet', () => {
    const src = read('src', 'components', 'editor', 'extensions', 'block-emoji.ts');
    expect(src).toContain('if (!tr.docChanged) return prev;');
  });
});

describe('A2：字数打开不是 0，打字时防抖更新', () => {
  const docEditor = read('src', 'components', 'editor', 'DocumentEditor.tsx');
  const editor = read('src', 'components', 'editor', 'Editor.tsx');

  it('初始值从已有内容按同一口径算，不再 useState(0)', () => {
    expect(docEditor).not.toContain('const [wordCount, setWordCount] = useState(0);');
    expect(docEditor).toContain('useState(() => countCharactersInContent(doc.content))');
  });

  it('编辑器防抖回灌字数（不依赖保存成功），DocumentEditor 接住', () => {
    expect(editor).toContain('onWordCountChange');
    const onUpdate = sliceBetween(editor, 'onUpdate: ({ editor }) => {', '\n    },\n  });');
    expect(onUpdate).toContain('scheduleWordCount()');
    expect(docEditor).toContain('onWordCountChange={setWordCount}');
  });
});

describe('对抗审查 1：保存中打字又删回，派生表不能静默丢账', () => {
  const editor = read('src', 'components', 'editor', 'Editor.tsx');
  const savePending = sliceBetween(editor, 'const savePending = async () => {', 'const scheduleSave');

  it('needsDerivedSync：正文相等但派生标记停在旧版/别的文档时必须补跑', () => {
    // 触发链：保存 A 的 await 期间打字再删回 A，派生同步被跳过，
    // derivedSynced 还停在上一版——相等早退前必须发现欠账。
    expect(needsDerivedSync({ documentId: 'a', contentStr: '旧版' }, 'a', 'A')).toBe(true);
    expect(needsDerivedSync(null, 'a', 'A')).toBe(true);
    // 上一文档同步过同一串内容不能替新文档结账。
    expect(needsDerivedSync({ documentId: 'b', contentStr: 'A' }, 'a', 'A')).toBe(true);
    expect(needsDerivedSync({ documentId: 'a', contentStr: 'A' }, 'a', 'A')).toBe(false);
    expect(markMatches({ documentId: 'a', contentStr: 'A' }, 'a', 'A')).toBe(true);
    expect(markMatches(null, 'a', 'A')).toBe(false);
  });

  it('相等早退先查派生欠账，欠着就补跑 syncDerivedTables 并记账后才报 saved', () => {
    const equalBranch = sliceBetween(
      savePending,
      'markMatches(lastSavedRef.current, targetDocumentId, snapshot.contentStr)',
      'if (collaborative) {',
    );
    expect(equalBranch).toContain(
      'needsDerivedSync(derivedSyncedRef.current, targetDocumentId, snapshot.contentStr)',
    );
    expect(equalBranch).toContain('await syncDerivedTables(targetDocumentId, snapshot.content)');
    expect(equalBranch).toContain('recordDerivedOutcome(targetDocumentId, snapshot, synced)');
    // 补跑失败报 error（脏标由 recordDerivedOutcome 写），不能报 saved。
    expect(equalBranch).toContain("setSaveState(synced ? 'saved' : 'error')");
  });

  it('协作分支被新编辑顶替时也不丢弃 synced 结果', () => {
    const collab = sliceBetween(savePending, 'if (collaborative) {', 'await updateDocument(');
    const recordAt = collab.indexOf('recordDerivedOutcome(targetDocumentId, snapshot, synced)');
    const supersededAt = collab.indexOf('if (superseded()) return;');
    expect(recordAt).toBeGreaterThanOrEqual(0);
    expect(supersededAt).toBeGreaterThan(recordAt);
  });

  it('非协作分支切到别的文档时把旧文档派生表跑完；同文档新编辑才留给下一趟', () => {
    expect(savePending).toContain(
      'if (superseded() && pendingRef.current?.documentId === targetDocumentId) return;',
    );
  });

  it('syncDerivedTables 同步抛错也归为失败（脏标/补跑），不冒泡', () => {
    const sync = sliceBetween(editor, 'const syncDerivedTables = async', 'const recordDerivedOutcome');
    expect(sync).toContain('try {');
    expect(sync).toContain('catch (error)');
    expect(sync).toContain('return false;');
  });
});

describe('对抗审查 2：切文档不重挂载时快照不能串写', () => {
  const editor = read('src', 'components', 'editor', 'Editor.tsx');
  const docEditor = read('src', 'components', 'editor', 'DocumentEditor.tsx');
  const savePending = sliceBetween(editor, 'const savePending = async () => {', 'const scheduleSave');

  it('查证：页面与 DocumentEditor 原本都没有 key，现给 Editor 加 key={doc.id} 重挂载', () => {
    const page = read('src', 'app', '(app)', 'documents', '[id]', 'page.tsx');
    expect(page).not.toContain('key=');
    expect(docEditor).toContain('key={doc.id}');
  });

  it('pendingSnapshotSource：同文档现取、切文档用捕获快照、无捕获绝不现取', () => {
    const snapshot = snapshotFromContent({ type: 'doc', content: [] });
    expect(pendingSnapshotSource({ documentId: 'a' }, 'a')).toBe('editor');
    expect(pendingSnapshotSource({ documentId: 'a', snapshot }, 'b')).toBe('captured');
    // A 打字后防抖未到切 B：编辑器里已是 B 内容，现取会把 B 写进 A。
    expect(pendingSnapshotSource({ documentId: 'a' }, 'b')).toBe('drop');
  });

  it('写入目标认排程时 documentId，保存闭包的旧 prop 不再作目标', () => {
    expect(savePending).toContain('const targetDocumentId = pending.documentId;');
    expect(savePending).toContain('await updateDocument(targetDocumentId, {');
    expect(savePending).toContain('documentId: targetDocumentId,');
    expect(savePending).not.toContain('updateDocument(documentId');
    expect(savePending).not.toContain('deleteDraft(documentId)');
    expect(savePending).toContain("pendingSnapshotSource(pending, documentIdRef.current)");
  });

  it('documentId 变化时先捕获旧文档快照并 flush，防抖定时器走最新 savePending', () => {
    const switchEffect = sliceBetween(editor, 'const prevDocumentIdRef', 'const scheduleWordCount');
    expect(switchEffect).toContain('pending.snapshot = captureEditorSnapshot(editorRef.current)');
    expect(switchEffect).toContain('void savePendingRef.current();');
    const schedule = sliceBetween(editor, 'const scheduleSave', '// The room keeps');
    expect(schedule).toContain('void savePendingRef.current();');
  });
});

describe('对抗审查 3：销毁兜底 plainText 与 getText 同口径，不永久落近似值', () => {
  it('嵌套块（列表）每层块前都有分隔，与 getTextBetween 一致', () => {
    const content = {
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '一' }] }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '二' }] }] },
          ],
        },
      ],
    };
    // bulletList 是首节点不加分隔；listItem/paragraph 各加一枚 \n\n。
    expect(plainTextFromContent(content)).toBe('\n\n\n\n一\n\n\n\n二');
  });

  it('表格单元格带分隔、mention 不产字（与正常保存的 getText 相同）', () => {
    const table = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'b' }] }] },
              ],
            },
          ],
        },
      ],
    };
    expect(plainTextFromContent(table)).toBe('\n\n\n\n\n\na\n\n\n\nb');
    const mention = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'hi ' },
            { type: 'mention', attrs: { userId: 'u', title: '某人' } },
            { type: 'text', text: '!' },
          ],
        },
      ],
    };
    // 正常保存 getText 同样不带 mention 标签，兜底不能自创口径。
    expect(plainTextFromContent(mention)).toBe('hi !');
  });
});
