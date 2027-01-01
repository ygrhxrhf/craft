/**
 * The central keymap layer (`keyboard.md` §「本地实现 gap」: the repo has no keymap at all — three
 * hard-coded bindings, everything else Tiptap defaults).
 *
 * Two rules come straight from the collected spec and are the reason a single `Mod-...` string
 * cannot express these bindings:
 *
 * - **Platform switch**: `bae(d) = isMac ? d : (d.winMatcher ?? d)` — Windows falls back to the
 *   Mac descriptor only when the row has no Windows matcher of its own.
 * - **Display string**: modifiers concatenate in the order meta → ctrl → alt → shift → key, Mac
 *   joins them with spaces (`⌘ ⇧ K`) and Windows with dashes (`Ctrl-Shift-K`).
 */

export type Platform = 'mac' | 'win';

export interface Chord {
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  /** `event.key` — letters, digits and punctuation (the `Oo` / `q7` matchers). */
  key?: string;
  /** `event.code` — the physical key, for the `Vr` matchers that ignore the layout. */
  code?: string;
  /**
   * G493: the third addressing tier — a single ASCII letter, matched against the character the
   * key produces. It is the official `letter()` form and carries the same guard: anything that is
   * not one ASCII letter is a mistake, because a non-letter physical key belongs in `code`.
   */
  letter?: string;
}

/**
 * G493: `letter()` refuses anything but a single ASCII letter. The official message is kept
 * verbatim so a wrong descriptor fails the same way on both sides.
 */
export function letterChord(letter: string): string {
  if (!/^[A-Za-z]$/.test(letter)) {
    throw new Error(
      `Expected a single ASCII letter, received "${letter}". For non-letter physical keys, use code() instead.`,
    );
  }
  return letter;
}

export interface KeyBinding {
  /** Official command id, used as the identity in tests and in the panel. */
  id: string;
  /** 官方中文, from the collected tables. */
  label: string;
  group: ShortcutGroup;
  mac: Chord;
  /**
   * The Windows side. Three states, not two (G1477): absent falls back to the Mac chord, a chord
   * binds Windows to that chord, and `null` is the official `QM` "matcher is always false" — the
   * key is deliberately unbound on Windows, which is not the same as falling back.
   */
  win?: Chord | null;
}

/** The six contexts the official panel groups by (`keyboard.md` §官方快捷键面板的分组). */
export type ShortcutGroup =
  | 'general'
  | 'editing'
  | 'tables'
  | 'taskViews'
  | 'collections'
  | 'findReplace';

export const GROUP_LABELS: Record<ShortcutGroup, string> = {
  general: '通用',
  editing: '编辑',
  tables: '在表格中',
  taskViews: '在任务视图中',
  collections: '在合集中',
  findReplace: '在查找和替换中',
};

export function chordFor(binding: KeyBinding, platform: Platform): Chord | null {
  if (platform === 'mac') return binding.mac;
  // `null` is the explicit "unbound here" state; only an absent value falls back to Mac.
  if (binding.win === null) return null;
  return binding.win ?? binding.mac;
}

/**
 * Which side of `bae(d)` the runtime should read. Node and headless Chromium on Windows both
 * fall through to `win`, which is the side the tests exercise.
 */
export function detectPlatform(): Platform {
  const nav = typeof navigator === 'undefined' ? undefined : navigator;
  if (!nav) return 'win';
  const hint = [
    nav.userAgent ?? '',
    String((nav as { userAgentData?: { platform?: string } }).userAgentData?.platform ?? ''),
    String(nav.platform ?? ''),
  ].join(' ');
  return /Mac|iPhone|iPad|iPod/.test(hint) ? 'mac' : 'win';
}

/** Names the collected display strings use; anything unmapped falls back to `event.key`. */
const KEY_NAMES: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  // G802：官方字形表 `pEe` 里 Home／End 印的是 **⤒／⤓**（不是 ↖／↘），而 `Tab` 不在表里、
  // 13 条裸键名册逐字印 **`Tab`**（不是 ⇥）。这三枚此前是本地自造字形。
  Home: '⤒',
  End: '⤓',
  Enter: '⏎',
  Escape: 'esc',
  Tab: 'Tab',
  Backspace: '⌫',
  Delete: '⌦',
  ' ': 'space',
  Space: 'space',
};

const MAC_LABELS = ['⌘', '⌃', '⌥', '⇧'];
const WIN_LABELS = ['Ctrl', 'Ctrl', 'Alt', 'Shift'];

function keyName(chord: Chord): string {
  // Display always reads the *character*; `code` exists only to answer the matcher, and printing
  // it would spell `KeyD` where the collected string says `D`.
  const value = chord.key;
  if (value === undefined) return '';
  // The collected strings print letters in capitals on both platforms (`⌘ D`, `Ctrl-Shift-M`)
  // while punctuation keeps its own shape (`⌘ ⌥ ,`), so only a lone letter is uppercased.
  if (value.length === 1 && /[a-z]/i.test(value)) return value.toUpperCase();
  return KEY_NAMES[value] ?? value;
}

/**
 * 键帽逐枚：官方面板把修饰键与字母各自装进一枚 `<kbd>`（`_key_` span），所以显示层要的是
 * 一串键帽而不是一根串好的字符串。Mac 用空格分隔、Windows 用连字符，是 `displayFor` 的事。
 */
export function capParts(binding: KeyBinding, platform: Platform): string[] {
  const chord = chordFor(binding, platform);
  // A key that is deliberately unbound on this platform has nothing to print.
  if (!chord) return [];
  const flags = [chord.metaKey, chord.ctrlKey, chord.altKey, chord.shiftKey];
  const labels = platform === 'mac' ? MAC_LABELS : WIN_LABELS;
  const parts: string[] = [];
  flags.forEach((held, index) => {
    if (held) parts.push(labels[index]);
  });
  const key = keyName(chord);
  if (key) parts.push(key);
  return parts;
}

export function displayFor(binding: KeyBinding, platform: Platform): string {
  return capParts(binding, platform).join(platform === 'mac' ? ' ' : '-');
}

export interface KeyCombo {
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  key: string;
  code?: string;
}

export function matches(combo: KeyCombo, binding: KeyBinding, platform: Platform): boolean {
  const chord = chordFor(binding, platform);
  // Unbound on this platform: no combination can match it.
  if (!chord) return false;
  if (chord.metaKey !== combo.metaKey) return false;
  if (chord.ctrlKey !== combo.ctrlKey) return false;
  if (chord.altKey !== combo.altKey) return false;
  if (chord.shiftKey !== combo.shiftKey) return false;
  // A `code` matcher asks about the physical key; otherwise the character decides, and a
  // layout-shifted letter must not be accepted on the strength of its old label.
  if (chord.code) return chord.code === combo.code;
  if (chord.letter !== undefined) return chord.letter.toLowerCase() === combo.key.toLowerCase();
  if (chord.key === undefined) return false;
  return chord.key.toLowerCase() === combo.key.toLowerCase();
}

/**
 * G481/G494: the official `Vn(t)` form declares no modifiers at all, so **any** combination hits
 * it (`Ctrl+Esc` closes just like `Esc`). `mo(t)` is the explicit no-modifier form. Locally every
 * `Chord` names its four modifier booleans, so these two helpers build the "declared only" pair
 * without loosening the default exact match.
 */
export function anyModifiers(key: string, code?: string): Chord {
  return { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, key, ...(code ? { code } : {}) };
}

/** Whether a chord is the "declared only" form: it matches regardless of modifiers. */
export function matchesIgnoringModifiers(chord: Chord, combo: KeyCombo): boolean {
  if (chord.code) return chord.code === combo.code;
  if (chord.letter !== undefined) return chord.letter.toLowerCase() === combo.key.toLowerCase();
  return chord.key !== undefined && chord.key.toLowerCase() === combo.key.toLowerCase();
}

function chord(
  mods: Partial<Pick<Chord, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>>,
  key: string,
  code?: string,
): Chord {
  return {
    metaKey: mods.metaKey ?? false,
    ctrlKey: mods.ctrlKey ?? false,
    altKey: mods.altKey ?? false,
    shiftKey: mods.shiftKey ?? false,
    key,
    ...(code ? { code } : {}),
  };
}

/**
 * G14 的点名项：块移动、样式槽、⇧⏎ 重命名、⌘D 副本，以及表 C 四枚外壳键。Rows whose Windows
 * matcher is dead on the dispatch side (`MOVE_BLOCK_TOP_MAC` / `MOVE_BLOCK_BOTTOM_MAC`, G1479)
 * carry an explicit `win: null` so they print nothing and match nothing there.
 */
export const KEY_BINDINGS: KeyBinding[] = [
  // 表 A · 样式槽 1–9/0（连续一档；Windows 因 Shift 取代 Alt 整体位移，NO_LIST 落到反引号）
  // Digits and the backtick are `Vr(...)` matchers — `event.code`, "不跟随布局": on Windows the
  // Shift makes the *character* `1` arrive as `!` and `` ` `` as `~`, so only the physical key
  // identifies the slot. `key` stays the character because that is what gets printed.
  { id: 'TITLE', label: '标题', group: 'editing', mac: chord({ metaKey: true, altKey: true }, '1', 'Digit1'), win: chord({ ctrlKey: true, shiftKey: true }, '1', 'Digit1') },
  { id: 'SUBTITLE', label: '副标题', group: 'editing', mac: chord({ metaKey: true, altKey: true }, '2', 'Digit2'), win: chord({ ctrlKey: true, shiftKey: true }, '2', 'Digit2') },
  { id: 'HEADING', label: '标题', group: 'editing', mac: chord({ metaKey: true, altKey: true }, '3', 'Digit3'), win: chord({ ctrlKey: true, shiftKey: true }, '3', 'Digit3') },
  { id: 'STRONG', label: '强调', group: 'editing', mac: chord({ metaKey: true, altKey: true }, '4', 'Digit4'), win: chord({ ctrlKey: true, shiftKey: true }, '4', 'Digit4') },
  { id: 'BODY', label: '正文', group: 'editing', mac: chord({ metaKey: true, altKey: true }, '5', 'Digit5'), win: chord({ ctrlKey: true, shiftKey: true }, '5', 'Digit5') },
  // G1584：页面与卡片插在样式槽中间（官方面板行序），不是数字槽的延续。
  { id: 'PAGE', label: '页面', group: 'editing', mac: chord({ metaKey: true, shiftKey: true }, 'p', 'KeyP'), win: chord({ ctrlKey: true, shiftKey: true }, 'p', 'KeyP') },
  { id: 'CARD', label: '卡片', group: 'editing', mac: chord({ metaKey: true, shiftKey: true }, 'l', 'KeyL'), win: chord({ ctrlKey: true, shiftKey: true }, 'l', 'KeyL') },
  { id: 'TODO_LIST', label: '待办', group: 'editing', mac: chord({ metaKey: true, altKey: true }, '6', 'Digit6'), win: chord({ ctrlKey: true, shiftKey: true }, '6', 'Digit6') },
  { id: 'TOGGLE_LIST', label: '列表', group: 'editing', mac: chord({ metaKey: true, altKey: true }, '7', 'Digit7'), win: chord({ ctrlKey: true, shiftKey: true }, '7', 'Digit7') },
  // 切换所有折叠块改到 Ctrl/⌘-Alt-F（fold）：Ctrl-Alt-T 是面板标注的「将任务标记为已完成」，
  // 此前被折叠切换抢走，文档里按它只折叠不勾选。
  { id: 'TOGGLE_TOGGLES', label: '切换所有折叠块', group: 'editing', mac: chord({ metaKey: true, altKey: true }, 'f', 'KeyF'), win: chord({ ctrlKey: true, altKey: true }, 'f', 'KeyF') },
  // G1622：面板「在表格中」组首四条（逐字取采集面）。
  { id: 'TABLE_CLEAR_CELL', label: '清除单元格内容', group: 'tables', mac: chord({ metaKey: true }, 'Backspace', 'Backspace'), win: chord({ ctrlKey: true }, 'Backspace', 'Backspace') },
  { id: 'TABLE_ROW_BEFORE', label: '在前面添加行', group: 'tables', mac: chord({ metaKey: true, shiftKey: true }, 'Enter', 'Enter'), win: chord({ ctrlKey: true, shiftKey: true }, 'Enter', 'Enter') },
  { id: 'TABLE_ROW_AFTER', label: '添加行', group: 'tables', mac: chord({ metaKey: true }, 'Enter', 'Enter'), win: chord({ ctrlKey: true }, 'Enter', 'Enter') },
  { id: 'TABLE_COLUMN_BEFORE', label: '在前面添加列', group: 'tables', mac: chord({ metaKey: true, altKey: true }, 'Enter', 'Enter'), win: chord({ ctrlKey: true, altKey: true }, 'Enter', 'Enter') },
  { id: 'BULLET_LIST', label: '项目符号', group: 'editing', mac: chord({ metaKey: true, altKey: true }, '8', 'Digit8'), win: chord({ ctrlKey: true, shiftKey: true }, '8', 'Digit8') },
  { id: 'NUMBERED_LIST', label: '编号', group: 'editing', mac: chord({ metaKey: true, altKey: true }, '9', 'Digit9'), win: chord({ ctrlKey: true, shiftKey: true }, '9', 'Digit9') },
  { id: 'NO_LIST', label: '无列表', group: 'editing', mac: chord({ metaKey: true, altKey: true }, '0', 'Digit0'), win: chord({ ctrlKey: true, shiftKey: true }, '`', 'Backquote') },
  // G1584：两枚装饰键，官方名「聚焦装饰」「区块装饰」。
  { id: 'FOCUS_DECOR', label: '聚焦装饰', group: 'editing', mac: chord({ metaKey: true, shiftKey: true }, '\\', 'Backslash'), win: chord({ ctrlKey: true, shiftKey: true }, '\\', 'Backslash') },
  { id: 'BLOCK_DECOR', label: '区块装饰', group: 'editing', mac: chord({ metaKey: true, shiftKey: true }, "'", 'Quote'), win: chord({ ctrlKey: true, shiftKey: true }, "'", 'Quote') },

  // 表 A 的两枚「标记取消」（keyboard.md:116-117）。它们收在编辑组：官方表 D 把它们列在
  // 「任务」大类，但那是*全局*命令面板的分类，本地这套分组名来自面板的**上下文**六档，
  // `taskViews` 指的是"只在任务视图里生效"的键位——这两枚在文档正文里就该生效，不是视图专属。
  // 文档内待办勾选（面板「将任务标记为已完成」）：主键 Ctrl/⌘-Alt-T，别名 Ctrl/⌘-/。
  // 与标记取消同族、只差 Shift；作用在光标所在任务行，非任务行不吃键。
  { id: 'SET_COMPLETED', label: '将任务标记为已完成', group: 'editing', mac: chord({ metaKey: true, altKey: true }, 't', 'KeyT'), win: chord({ ctrlKey: true, altKey: true }, 't', 'KeyT') },
  { id: 'SET_COMPLETED_SLASH', label: '将任务标记为已完成', group: 'editing', mac: chord({ metaKey: true }, '/', 'Slash'), win: chord({ ctrlKey: true }, '/', 'Slash') },
  { id: 'SET_CANCELLED', label: '标记取消', group: 'editing', mac: chord({ metaKey: true, altKey: true, shiftKey: true }, 't', 'KeyT'), win: chord({ ctrlKey: true, altKey: true, shiftKey: true }, 't', 'KeyT') },
  // Mac 专用第二条通路（keyboard.md:117＝QM 屏蔽 Windows），Windows 侧是显式不绑。
  { id: 'SET_CANCELLED_SLASH', label: '标记取消', group: 'editing', mac: chord({ metaKey: true, altKey: true }, '/', 'Slash'), win: null },

  // 表 B · 块移动与块操作
  { id: 'MOVE_BLOCK_UP', label: '区块上移', group: 'editing', mac: chord({ altKey: true }, 'ArrowUp', 'ArrowUp') },
  { id: 'MOVE_BLOCK_DOWN', label: '区块下移', group: 'editing', mac: chord({ altKey: true }, 'ArrowDown', 'ArrowDown') },
  { id: 'MOVE_BLOCK_TOP', label: '区块移至顶部', group: 'editing', mac: chord({ altKey: true }, 'Home', 'Home') },
  { id: 'MOVE_BLOCK_BOTTOM', label: '区块移至底部', group: 'editing', mac: chord({ altKey: true }, 'End', 'End') },
  // G1479: on Windows these two print a chord but never dispatch — the official reference to
  // `Ctrl-Shift-↑/↓` lives only in the panel assembler, and the `⌘⌥↑/↓` pair is Mac-only. So the
  // Windows side is an explicit "unbound" rather than a fallback.
  { id: 'MOVE_BLOCK_TOP_MAC', label: '区块移至顶部', group: 'editing', mac: chord({ metaKey: true, altKey: true }, 'ArrowUp', 'ArrowUp'), win: null },
  { id: 'MOVE_BLOCK_BOTTOM_MAC', label: '区块移至底部', group: 'editing', mac: chord({ metaKey: true, altKey: true }, 'ArrowDown', 'ArrowDown'), win: null },
  { id: 'DUPLICATE', label: '创建副本', group: 'editing', mac: chord({ metaKey: true }, 'd', 'KeyD'), win: chord({ ctrlKey: true }, 'd', 'KeyD') },
  // G1582：行内格式三条官方键位（TipTap 默认键位与之不一致，故由本表接管）。
  { id: 'STRIKE_INLINE', label: '删除线', group: 'editing', mac: chord({ metaKey: true, shiftKey: true }, '-', 'Minus'), win: chord({ ctrlKey: true, shiftKey: true }, '-', 'Minus') },
  { id: 'HIGHLIGHT_INLINE', label: '高亮', group: 'editing', mac: chord({ metaKey: true, shiftKey: true }, 'b', 'KeyB'), win: chord({ ctrlKey: true, shiftKey: true }, 'b', 'KeyB') },
  { id: 'CODE_INLINE', label: '代码', group: 'editing', mac: chord({ metaKey: true, shiftKey: true }, 'c', 'KeyC'), win: chord({ ctrlKey: true, shiftKey: true }, 'c', 'KeyC') },
  // G1588 / G1594: 组合与取消组合（官方在块选择态里成组 / 拆组）。
  { id: 'GROUP_BLOCKS', label: '组合区块', group: 'editing', mac: chord({ metaKey: true }, 'g', 'KeyG'), win: chord({ ctrlKey: true }, 'g', 'KeyG') },
  { id: 'UNGROUP_BLOCKS', label: '取消组合', group: 'editing', mac: chord({ metaKey: true, shiftKey: true }, 'g', 'KeyG'), win: chord({ ctrlKey: true, shiftKey: true }, 'g', 'KeyG') },
  { id: 'RENAME', label: '编辑页面区块', group: 'editing', mac: chord({ shiftKey: true }, 'Enter') },
  // G198: the two navigation commands. `keyboard.md:76-77` names them NAVIGATE_INTO/OUT, and the
  // panel prints them as 「导航到」「返回上层」(`keyboard.md:358-359`). They sit in the
  // panel's `general-navigation` section, which is this table's `general` group. The same chords
  // are the word jumps locally (G1553) — the id is what lets the panel print the pair at all.
  { id: 'NAVIGATE_INTO', label: '导航到', group: 'general', mac: chord({ metaKey: true }, 'ArrowRight', 'ArrowRight'), win: chord({ ctrlKey: true }, 'ArrowRight', 'ArrowRight') },
  { id: 'NAVIGATE_OUT', label: '返回上层', group: 'general', mac: chord({ metaKey: true }, 'ArrowLeft', 'ArrowLeft'), win: chord({ ctrlKey: true }, 'ArrowLeft', 'ArrowLeft') },

  // 表 C · 外壳 / 全局
  { id: 'TOGGLE_LEFT_SIDEBAR', label: '切换侧栏', group: 'general', mac: chord({ metaKey: true }, '\\', 'Backslash'), win: chord({ ctrlKey: true }, '\\', 'Backslash') },
  { id: 'TOGGLE_FOCUS_MODE', label: '专注模式', group: 'general', mac: chord({ metaKey: true }, '.', 'Period'), win: chord({ ctrlKey: true }, '.', 'Period') },
  { id: 'TOGGLE_KEY_SHORTCUTS', label: '显示快捷键', group: 'general', mac: chord({ metaKey: true, altKey: true }, ',', 'Comma'), win: chord({ ctrlKey: true, shiftKey: true }, ',', 'Comma') },
  { id: 'OPEN_DAILY_NOTE', label: '打开每日笔记', group: 'general', mac: chord({ metaKey: true, altKey: true }, 'n', 'KeyN'), win: chord({ ctrlKey: true, altKey: true }, 'n', 'KeyN') },
  { id: 'COMMENT', label: '添加评论', group: 'general', mac: chord({ metaKey: true, shiftKey: true }, 'm', 'KeyM'), win: chord({ ctrlKey: true, shiftKey: true }, 'm', 'KeyM') },
  // G1589：快速开启是同一个面板的四条弦（⌘K 已在面板里直连；这里补另外三条）。
  { id: 'TOGGLE_QUICK_OPEN', label: '快速开启', group: 'general', mac: chord({ metaKey: true }, 'o', 'KeyO'), win: chord({ ctrlKey: true }, 'o', 'KeyO') },
  { id: 'TOGGLE_QUICK_OPEN_ALT', label: '快速开启', group: 'general', mac: chord({ metaKey: true }, 'p', 'KeyP'), win: chord({ ctrlKey: true }, 'p', 'KeyP') },
  { id: 'TOGGLE_QUICK_OPEN_SAFARI', label: '快速开启', group: 'general', mac: chord({ metaKey: true, shiftKey: true }, 'o', 'KeyO'), win: chord({ ctrlKey: true, shiftKey: true }, 'o', 'KeyO') },

  // 表 B 的查找四键。它们分在 `findReplace` 组：`⌘G` 与编辑组的 `⌘G`（组合）同键不同上下文，
  // 正是「同组内不可撞」这道闸刻意按组分家的原因。Find 与 Replace 面板已实现，所以这四行是
  // 真绑着的，不是为了让分组好看才收进来的。
  { id: 'FIND_IN_PAGE', label: '页内查找', group: 'findReplace', mac: chord({ metaKey: true }, 'f', 'KeyF'), win: chord({ ctrlKey: true }, 'f', 'KeyF') },
  { id: 'FIND_NEXT', label: '查找下一个', group: 'findReplace', mac: chord({ metaKey: true }, 'g', 'KeyG'), win: chord({ ctrlKey: true }, 'g', 'KeyG') },
  { id: 'REPLACE_IN_PAGE', label: '查找与替换', group: 'findReplace', mac: chord({ metaKey: true, shiftKey: true }, 'f', 'KeyF'), win: chord({ ctrlKey: true, shiftKey: true }, 'f', 'KeyF') },
  { id: 'FIND_PREVIOUS', label: '查找上一个', group: 'findReplace', mac: chord({ metaKey: true, shiftKey: true }, 'g', 'KeyG'), win: chord({ ctrlKey: true, shiftKey: true }, 'g', 'KeyG') },
];
