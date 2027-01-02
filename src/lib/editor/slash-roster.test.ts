import { describe, expect, it } from 'vitest';

import {
  LOCAL_EXTRA_GROUP,
  OFFICIAL_SLASH_ENTRIES,
  childRows,
  consumedCommandNames,
  filterRows,
  firstSelectableIndex,
  nextSelectableIndex,
  stage1Rows,
} from './slash-roster';

/** 第 430 批选择通路普查（round-430）逐字钉住的第二段子项集。 */
const CHILD_SETS: Record<string, string[]> = {
  列表: ['待办列表', '折叠列表', '无序列表', '编号列表', '取消列表格式'],
  文本样式: ['标题', '副标题', '中标题', '小标题', '正文', '说明', '页面', '卡片'],
  装饰: ['块', '焦点'],
  颜色: ['默认颜色', '灰色', '浅灰色', '海军蓝', '海洋蓝', '绿色', '橄榄绿', '粉色', '紫色', '红色', '棕色', '橙色'],
  缩进: ['缩进', '减少缩进'],
  对齐: ['左对齐', '居中对齐', '右对齐', '两端对齐'],
  字体: ['默认字体', 'Serif', 'Mono', 'Round'],
  文字格式: ['粗体', '斜体', '删除线', '代码'],
  '日期和时间': ['今天', '明天', '昨天', '现在'],
  插入文件: ['插入 Unsplash 图片', '插入文件'],
  插入片段: ['插入代码区块', '插入正文片段', '插入 TeX 公式', 'Mermaid 图表'],
  插入表格: ['2x2', '3x3', '4x4', '5x5', '6x6', '7x7', '8x8', '9x9'],
  插入分隔符: ['分隔线 - 极细', '分隔线 - 细', '分隔线 - 常规', '分隔线 - 粗', '分页符'],
  动作: ['从模板插入'],
  '提醒我…': ['20 分钟后', '1小时后', '3小时后', '明天', '下周', '留着以后用'],
};

const ENTRY_ORDER = [
  '列表', '文本样式', '装饰', '颜色', '缩进', '对齐', '字体', '文字格式', '日期和时间', '插入文件',
  '插入片段', '插入表格', '插入分隔符', '动作', '提醒我…', '取消样式', '插入白板', '插入表格集合',
  '插入画廊集合', '插入看板集合',
];

describe('官方斜杠名册（G1544/G1613，第 430 批普查）', () => {
  it('第一段是扁平 20 入口、官方顺序逐字', () => {
    expect(OFFICIAL_SLASH_ENTRIES.map((entry) => entry.label)).toEqual(ENTRY_ORDER);
    expect(OFFICIAL_SLASH_ENTRIES).toHaveLength(20);
  });

  it('15 个分组入口的第二段子项集逐字逐序', () => {
    for (const [label, children] of Object.entries(CHILD_SETS)) {
      const entry = OFFICIAL_SLASH_ENTRIES.find((candidate) => candidate.label === label);
      expect(entry?.children?.map((child) => child.label), label).toEqual(children);
    }
    expect(OFFICIAL_SLASH_ENTRIES.filter((entry) => entry.children).length).toBe(15);
  });

  it('另外 5 个是叶子入口（直接执行）', () => {
    const leaves = OFFICIAL_SLASH_ENTRIES.filter((entry) => entry.leaf !== undefined);
    expect(leaves.map((entry) => entry.label)).toEqual(['取消样式', '插入白板', '插入表格集合', '插入画廊集合', '插入看板集合']);
  });

  it('stage1Rows 先官方 20 行，再有剩余命令时追加「更多」桶', () => {
    expect(stage1Rows([]).map((row) => row.label)).toEqual(ENTRY_ORDER);
    const withExtras = stage1Rows(['引用', 'Callout']);
    expect(withExtras).toHaveLength(21);
    expect(withExtras[20].label).toBe(LOCAL_EXTRA_GROUP);
    expect(withExtras[20].drill).toBe(true);
    // 分组入口都带 drill，叶子的 command 直接可执行。
    expect(withExtras[0]).toMatchObject({ kind: 'entry', drill: true, command: null });
    expect(withExtras[15]).toMatchObject({ kind: 'leaf', command: '取消样式' });
  });

  it('childRows 按选择通路顺序回子项，「更多」桶回本地剩余命令', () => {
    expect(childRows('列表', []).map((row) => row.label)).toEqual(CHILD_SETS['列表']);
    expect(childRows('插入表格', []).map((row) => row.command)).toEqual([
      '2x2', '3x3', '4x4', '5x5', '6x6', '7x7', '8x8', '9x9',
    ]);
    expect(childRows(LOCAL_EXTRA_GROUP, ['引用', '内容目录']).map((row) => row.label)).toEqual(['引用', '内容目录']);
    expect(childRows('不存在的入口', [])).toEqual([]);
  });

  it('颜色档与字体档全部接线，剩余置灰项只剩无本地能力的五项', () => {
    // 颜色走 FormatTab 同款 setColor、字体走 BlockFont 的 setBlockFont（slash-commands 里落命令）。
    for (const row of childRows('颜色', [])) expect(row.command, row.label).toBe(row.label);
    for (const row of childRows('字体', [])) expect(row.command, row.label).toBe(row.label);
    const greyed = OFFICIAL_SLASH_ENTRIES.flatMap((entry) => entry.children ?? [])
      .filter((child) => child.command === null)
      .map((child) => child.label);
    expect(greyed).toEqual(['说明', '现在', '插入 Unsplash 图片', '插入正文片段', '留着以后用']);
    expect(childRows('文本样式', []).find((row) => row.label === '标题')?.command).toBe('标题 1');
  });

  it('consumedCommandNames 覆盖全部子项与叶子', () => {
    const consumed = consumedCommandNames();
    for (const label of ['待办列表', '标题 1', '2x2', '取消样式', '白板', '插入看板集合']) {
      expect(consumed.has(label), label).toBe(true);
    }
    expect(consumed.has('引用')).toBe(false);
  });
});

describe('过滤机制（G1613 全部实测逐条对上）', () => {
  it('按第二段子项名字做子串匹配', () => {
    expect(filterRows('列表', []).map((row) => row.label)).toEqual(CHILD_SETS['列表']);
    expect(filterRows('缩进', []).map((row) => row.label)).toEqual(['缩进', '减少缩进']);
    expect(filterRows('对齐', []).map((row) => row.label)).toEqual(['左对齐', '居中对齐', '右对齐', '两端对齐']);
    expect(filterRows('颜色', []).map((row) => row.label)).toEqual(['默认颜色']);
    expect(filterRows('字体', []).map((row) => row.label)).toEqual(['默认字体']);
    expect(filterRows('插入文件', []).map((row) => row.label)).toEqual(['插入文件']);
  });

  it('纯分组头的名字回 0（入口本身不参赛）', () => {
    for (const head of ['文本样式', '装饰', '文字格式', '日期和时间', '插入片段', '插入分隔符', '动作', '提醒我…']) {
      expect(filterRows(head, []), head).toEqual([]);
    }
  });

  it('「插入表格」只回叶子「插入表格集合」，不含八个尺寸', () => {
    expect(filterRows('插入表格', []).map((row) => row.label)).toEqual(['插入表格集合']);
  });

  it('叶子按自己的名字命中', () => {
    expect(filterRows('取消样式', []).map((row) => row.label)).toEqual(['取消样式']);
    expect(filterRows('插入白板', []).map((row) => row.label)).toEqual(['插入白板']);
  });

  it('同名的「明天」两处都在（日期原子与提醒各一条）', () => {
    const hits = filterRows('明天', []);
    expect(hits.map((row) => row.label)).toEqual(['明天', '明天']);
    expect(hits.map((row) => row.command)).toEqual(['明天', '提醒·明天']);
  });

  it('本地「更多」桶的命令按名字/关键词继续可筛（本增项）', () => {
    expect(filterRows('引用', [{ name: '引用', description: '引用块', keywords: ['quote'] }]).map((row) => row.label)).toEqual(['引用']);
    expect(filterRows('quote', [{ name: '引用', description: '引用块', keywords: ['quote'] }])).toHaveLength(1);
    expect(filterRows('   ', [])).toEqual([]);
  });

  // 自用搜索：名册主项也要吃命令 keywords，否则 /todo、/h1、/code 全是「无匹配命令」。
  const COMMAND_META = [
    { name: '待办列表', description: '可勾选的任务列表', keywords: ['todo', 'task', 'checkbox', '待办'] },
    { name: '标题 1', description: '大标题', keywords: ['h1', 'title', 'heading 1', '标题'] },
    { name: '代码块', description: '代码片段', keywords: ['code', 'snippet', '代码'] },
    { name: '代码', description: '行内代码', keywords: ['inline code', '代码'] },
    { name: '引用', description: '引用块', keywords: ['quote'] },
    { name: '红色', description: '把文字颜色设为红色', keywords: ['red', 'color', '颜色'] },
    { name: '编号列表', description: '编号列表', keywords: ['numbered', 'ordered', 'list', '列表'] },
    { name: '无序列表', description: '项目符号列表', keywords: ['bullet', 'unordered', 'list', '列表'] },
    { name: '插入表格集合', description: '新建一个表格视图的集合', keywords: ['collection', 'table', '集合'] },
    { name: '2x2', description: '插入表格', keywords: ['表格', 'table', '2x2'] },
    { name: '表格', description: '插入表格', keywords: ['table', '表格'] },
  ];

  it('名册主项按命令 keywords 命中（/todo、/h1）', () => {
    expect(filterRows('todo', COMMAND_META).map((row) => row.label)).toEqual(['待办列表']);
    expect(filterRows('tod', COMMAND_META).map((row) => row.label)).toEqual(['待办列表']);
    expect(filterRows('h1', COMMAND_META).map((row) => row.label)).toEqual(['标题']);
    expect(filterRows('H1', COMMAND_META).map((row) => row.command)).toEqual(['标题 1']);
  });

  it('/code 的首项是代码区块（关键词精确命中排在子串命中前），行内代码也在', () => {
    expect(filterRows('code', COMMAND_META).map((row) => row.label)).toEqual(['插入代码区块', '代码']);
  });

  it('/red 只回红色：关键词子串要求词首，unordered/ordered 里的 red 不算命中', () => {
    expect(filterRows('red', COMMAND_META).map((row) => row.label)).toEqual(['红色']);
  });

  it('/table 首项是叶子主项「插入表格集合」，尺寸子项排在其后', () => {
    const hits = filterRows('table', COMMAND_META).map((row) => row.label);
    expect(hits[0]).toBe('插入表格集合');
    expect(hits).toContain('2x2');
  });

  it('/表格 首项是标签精确的「表格」，不是关键词精确的尺寸子项', () => {
    expect(filterRows('表格', COMMAND_META)[0].label).toBe('表格');
  });

  it('传入全部命令元数据时名册项不与「更多」桶重复', () => {
    const hits = filterRows('todo', COMMAND_META);
    expect(hits).toHaveLength(1);
    expect(hits[0].kind).toBe('child');
    expect(filterRows('quote', COMMAND_META).map((row) => row.label)).toEqual(['引用']);
  });
});

describe('置灰行键盘导航（跳过，不静默吞 Enter）', () => {
  const rows = [
    { id: 'a', label: '说明', kind: 'child' as const, command: null },
    { id: 'b', label: '标题', kind: 'child' as const, command: '标题 1' },
    { id: 'c', label: '现在', kind: 'child' as const, command: null },
    { id: 'd', label: '正文', kind: 'child' as const, command: '文本' },
  ];

  it('首个可选行跳过置灰行', () => {
    expect(firstSelectableIndex(rows)).toBe(1);
    expect(firstSelectableIndex([rows[0], rows[2]])).toBe(-1);
    expect(firstSelectableIndex([])).toBe(-1);
  });

  it('上下移动跳过置灰行并循环', () => {
    expect(nextSelectableIndex(rows, 1, 1)).toBe(3);
    expect(nextSelectableIndex(rows, 3, 1)).toBe(1);
    expect(nextSelectableIndex(rows, 1, -1)).toBe(3);
    expect(nextSelectableIndex(rows, 3, -1)).toBe(1);
  });

  it('全置灰时停在原地（行上已有「未接入」可见标记）', () => {
    expect(nextSelectableIndex([rows[0], rows[2]], 0, 1)).toBe(0);
  });

  it('分组入口（drill）与返回行可选', () => {
    const stage = stage1Rows([]);
    expect(firstSelectableIndex(stage)).toBe(0);
    expect(nextSelectableIndex(stage, 0, 1)).toBe(1);
  });
});