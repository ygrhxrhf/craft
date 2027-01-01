import { describe, expect, it, vi } from 'vitest';

// 名册本身是纯数据，但它 import 了 server action（`createWhiteboard`）与几个客户端模块；
// 后者会经 next-auth 拉进 `next/server`（vitest 里解析不到）⇒ 只桩掉这几处，名册照读。
vi.mock('@/actions/whiteboard/whiteboard', () => ({ createWhiteboard: vi.fn() }));
vi.mock('@/actions/collection/collection', () => ({ createCollection: vi.fn() }));
vi.mock('@/components/editor/ai/ImageGenDialog', () => ({ requestImageGen: vi.fn() }));
vi.mock('@/lib/dialog/show', () => ({ promptDialog: vi.fn() }));
vi.mock('@/lib/upload-client', () => ({ uploadFile: vi.fn() }));

import { consumedCommandNames, filterRows } from '@/lib/editor/slash-roster';
import { extraSlashCommands, paletteCommandRange, sizeShortcutCommand, slashCommands } from './slash-commands';

/**
 * G1544 / G1613：斜杠菜单改成官方两段形制后，本地命令名册是**映射层**——
 * 名册里指到本地命令的子项必须真的存在（否则菜单一点就空转）；名册没覆盖的本地命令
 * 进「更多」桶，保证本地能力一条不丢。
 */
describe('斜杠名册接线（G1544 / G1613）', () => {
  it('every mapped roster command exists in the local inventory', () => {
    const names = new Set(slashCommands.map((command) => command.name));
    for (const name of consumedCommandNames()) {
      expect(names.has(name), `名册指向了不存在的命令：${name}`).toBe(true);
    }
  });

  it('keeps the local-only commands reachable through the 「更多」 bucket', () => {
    const extras = extraSlashCommands().map((command) => command.name);
    expect(extras.length).toBeGreaterThan(0);
    // 本地独有能力（官方 20 入口里没有）仍在桶里。
    expect(extras).toContain('引用');
    expect(extras).toContain('全部展开');
    expect(extras).toContain('标签');
  });

  it('the four alignment tiers keep their official labels (G1616)', () => {
    const labels = slashCommands.map((command) => command.name);
    for (const label of ['左对齐', '居中对齐', '右对齐', '两端对齐']) {
      expect(labels).toContain(label);
    }
    expect(labels).toContain('默认颜色');
  });
});

describe('颜色档与字体档接线', () => {
  function recordingEditor() {
    const calls: string[] = [];
    const chain: Record<string, (...args: unknown[]) => unknown> = {};
    for (const method of ['focus', 'deleteRange', 'setColor', 'unsetColor', 'setBlockFont', 'run']) {
      chain[method] = (...args: unknown[]) => {
        calls.push(`${method}(${args.map((arg) => JSON.stringify(arg)).join(',')})`);
        return chain;
      };
    }
    return { editor: { chain: () => chain } as never, calls };
  }

  it('十一档颜色各有一条 setColor 命令（色值取 FormatTab 色板）', () => {
    const expected: Record<string, string> = {
      灰色: '#687485', 浅灰色: '#9fa4a9', 海军蓝: '#0300f5', 海洋蓝: '#53b7e0',
      绿色: '#5bc78b', 粉色: '#e56ba1', 紫色: '#b425f6', 红色: '#db3035',
      棕色: '#7e5019', 橙色: '#f09737',
    };
    for (const [name, hex] of Object.entries(expected)) {
      const command = slashCommands.find((candidate) => candidate.name === name);
      expect(command, name).toBeDefined();
      const { editor, calls } = recordingEditor();
      command!.command(editor, { from: 1, to: 4 });
      expect(calls, name).toContain(`setColor("${hex}")`);
      expect(calls[1], name).toContain('deleteRange');
    }
    // 橄榄绿不在 FormatTab 十色里，单独一档橄榄色。
    const olive = slashCommands.find((candidate) => candidate.name === '橄榄绿');
    expect(olive).toBeDefined();
    const { editor, calls } = recordingEditor();
    olive!.command(editor, { from: 1, to: 4 });
    expect(calls.some((call) => call.startsWith('setColor("#'))).toBe(true);
  });

  it('四档字体走 BlockFont 的 setBlockFont，默认字体清属性', () => {
    const expected: Record<string, string> = {
      默认字体: 'setBlockFont(null)',
      Serif: 'setBlockFont("system-serif")',
      Mono: 'setBlockFont("system-mono")',
      Round: 'setBlockFont("system-rounded")',
    };
    for (const [name, call] of Object.entries(expected)) {
      const command = slashCommands.find((candidate) => candidate.name === name);
      expect(command, name).toBeDefined();
      const { editor, calls } = recordingEditor();
      command!.command(editor, { from: 1, to: 4 });
      expect(calls, name).toContain(call);
    }
  });

  it('颜色/字体命令带英文关键词，/red、/serif 能筛到', () => {
    const byName = (name: string) => slashCommands.find((candidate) => candidate.name === name)!;
    expect(byName('红色').keywords).toContain('red');
    expect(byName('海军蓝').keywords).toContain('navy');
    expect(byName('Serif').keywords).toContain('serif');
    expect(byName('Mono').keywords).toContain('mono');
  });
});

/**
 * 命令面板以「插入」组列出全部斜杠命令并传当前选区为 range：格式类命令若照删
 * range，选中的文字就没了（颜色/字体本该作用于选区）。`appliesToSelection` 标记
 * 让面板传折叠 range；斜杠菜单里 range 是 `/query` 文本，行为不变。
 */
describe('命令面板调用格式命令不删选中文字', () => {
  const byName = (name: string) => slashCommands.find((candidate) => candidate.name === name)!;

  it('颜色/字体/对齐/文字格式/装饰/缩进与取消样式都带 appliesToSelection，插入类不带', () => {
    for (const command of slashCommands) {
      if (['颜色', '字体', '对齐', '文字格式', '装饰', '缩进'].includes(command.category)) {
        expect(command.appliesToSelection, command.name).toBe(true);
      }
    }
    expect(byName('取消样式').appliesToSelection).toBe(true);
    for (const name of ['表格', '标题 1', '待办列表', '图片', '插入表格集合']) {
      expect(byName(name).appliesToSelection, name).toBeFalsy();
    }
  });

  it('paletteCommandRange 对格式命令折叠 range、插入类保留选区为替换范围', () => {
    const selection = { from: 2, to: 9 };
    expect(paletteCommandRange(byName('红色'), selection)).toEqual({ from: 2, to: 2 });
    expect(paletteCommandRange(byName('Serif'), selection)).toEqual({ from: 2, to: 2 });
    expect(paletteCommandRange(byName('默认颜色'), selection)).toEqual({ from: 2, to: 2 });
    expect(paletteCommandRange(byName('表格'), selection)).toEqual({ from: 2, to: 9 });
  });

  it('面板路径选颜色只删折叠 range 并 setColor；斜杠路径仍删 /query 文本', () => {
    const calls: string[] = [];
    const chain: Record<string, (...args: unknown[]) => unknown> = {};
    for (const method of ['focus', 'deleteRange', 'setColor', 'setBlockFont', 'run']) {
      chain[method] = (...args: unknown[]) => {
        calls.push(`${method}(${args.map((arg) => JSON.stringify(arg)).join(',')})`);
        return chain;
      };
    }
    const editor = { chain: () => chain } as never;
    const red = byName('红色');
    red.command(editor, paletteCommandRange(red, { from: 2, to: 9 }));
    expect(calls).toContain('deleteRange({"from":2,"to":2})');
    expect(calls).toContain('setColor("#db3035")');
    expect(calls.some((call) => call.includes('"to":9'))).toBe(false);

    calls.length = 0;
    red.command(editor, { from: 1, to: 5 }); // 斜杠菜单：range 是 `/red`
    expect(calls).toContain('deleteRange({"from":1,"to":5})');
    expect(calls).toContain('setColor("#db3035")');
  });
});

/** 真实命令表下几个常用查询的首项（Enter 落点）钉住，防子串噪声与子项抢主项。 */
describe('斜杠过滤首项（真实命令表）', () => {
  const firstLabel = (query: string) => filterRows(query, slashCommands)[0]?.label;

  it('/todo、/h1、/code、/red、/table 首项合理', () => {
    expect(firstLabel('todo')).toBe('待办列表');
    expect(firstLabel('h1')).toBe('标题');
    expect(firstLabel('code')).toBe('插入代码区块');
    expect(firstLabel('red')).toBe('红色');
    expect(firstLabel('table')).toBe('插入表格集合');
    expect(firstLabel('表格')).toBe('表格');
  });

  it('/red 不带出 unordered/ordered 列表', () => {
    const labels = filterRows('red', slashCommands).map((row) => row.label);
    expect(labels).not.toContain('无序列表');
    expect(labels).not.toContain('编号列表');
  });
});

describe('slash menu · 名册卫生', () => {
  it('every command has a unique name', () => {
    const names = slashCommands.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('every command has at least one keyword', () => {
    for (const cmd of slashCommands) {
      expect(cmd.keywords.length, `${cmd.name} 没有关键词 ⇒ 只能按名字筛`).toBeGreaterThan(0);
    }
  });
});

/**
 * G336：`12x3` 这类输入本身就是一条候选。官方抑制的那些（≤9 的正方形、任一边为 0）
 * 在解析层就回 `null`（正方形由名册的 2x2–9x9 八条承担），这里对齐同一口径。
 */
describe('表格尺寸快捷（G336）', () => {
  it('derives a candidate for non-square sizes only', () => {
    const wide = sizeShortcutCommand('12x3');
    expect(wide?.name).toBe('12x3');
    expect(sizeShortcutCommand('3x3')).toBeNull();
    expect(sizeShortcutCommand('随便')).toBeNull();
  });
});