import { Extension } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { EditorView } from '@tiptap/pm/view';

import { REMINDER_ACTIONS, reminderPillLabel } from '@/lib/task/reminder-pill';
import { REMIND_PRESETS, type RemindPresetId } from '@/lib/task/remind-presets';
import {
  RESCHEDULE_CONFIRM_LABEL,
  RESCHEDULE_REMINDER_DESC,
  RESCHEDULE_REMINDER_TITLE,
  needsRescheduleConfirm,
} from '@/lib/task/reminder-reschedule';
import { confirmDialog, promptDialog } from '@/lib/dialog/show';
import {
  anchorableBlockTarget,
  clearBlockReminder,
  clearTaskReminder,
  resolveBlockReminder,
  resolveTaskReminder,
  setBlockReminder,
  setBlockReminderAt,
  setTaskDateField,
  setTaskReminder,
  setTaskReminderAt,
  taskItemTarget,
} from '@/components/editor/drag-handle/block-actions';
import { TIME_ICONS, iconSentence, visibleIcons } from '@/lib/task/time-icons';
import { scheduleChipLabel } from '@/lib/task/schedule-chip';
import { ANCHORABLE_TYPES } from '@/lib/search/anchors';

const ANCHORABLE = new Set(ANCHORABLE_TYPES);

/** G357: the row the pointer is on, as a doc position inside its task item. */
interface HoverState {
  hover: number | null;
  /** 光标所在任务行的起始位置（图标点亮判据之一），随事务更新。 */
  selected: number | null;
  decorations: DecorationSet;
}

export const REMINDER_PILL_KEY = new PluginKey<HoverState>('reminderPill');

/** The stored ISO string on a task attr, or `null` when unset. */
function isoField(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

/** G252: the reminder currently on a top-level block, whichever shape carries it. */
function reminderAtOf(view: EditorView, index: number): unknown {
  const task = taskItemTarget(view.state, index);
  if (task) return task.node.attrs.remindAt;
  return anchorableBlockTarget(view.state, index)?.node.attrs.remindAt;
}

/** G252: clear the block's reminder, dispatching to the setter that owns its shape. */
function clearReminderAt(view: EditorView, index: number) {
  if (taskItemTarget(view.state, index)) clearTaskReminder(view.state, view.dispatch, index);
  else clearBlockReminder(view.state, view.dispatch, index);
}

/**
 * G703 —— 「标记为已解决」只打完成戳，提醒本身留着（官方 resolve 写 `isCompleted`＋
 * `completionDate`，与提醒时刻并存）。与「移除提醒」是两回事。
 */
function resolveReminderAt(view: EditorView, index: number) {
  const now = new Date();
  if (taskItemTarget(view.state, index)) resolveTaskReminder(view.state, view.dispatch, index, now);
  else resolveBlockReminder(view.state, view.dispatch, index, now);
}

/**
 * G252／G1466: 在块上写提醒。`iso` 传入时用**显式时刻**（自定义档或清空一档），
 * 否则按预设 id 算（五个即时档）。
 */
function setReminderAt(
  view: EditorView,
  index: number,
  preset: RemindPresetId,
  iso?: string | null,
) {
  const isTask = taskItemTarget(view.state, index) !== null;
  if (iso !== undefined) {
    if (isTask) setTaskReminderAt(view.state, view.dispatch, index, iso);
    else setBlockReminderAt(view.state, view.dispatch, index, iso);
    return;
  }
  if (isTask) setTaskReminder(view.state, view.dispatch, index, preset, new Date());
  else setBlockReminder(view.state, view.dispatch, index, preset, new Date());
}

/** The index of the top-level block a position falls in. */
function blockIndexAt(view: EditorView, pos: number): number {
  let offset = 0;
  const doc = view.state.doc;
  for (let index = 0; index < doc.childCount; index += 1) {
    const size = doc.child(index).nodeSize;
    if (pos < offset + size) return index;
    offset += size;
  }
  return -1;
}

function closeReminderMenu() {
  document.querySelectorAll('[data-reminder-menu]').forEach((node) => node.remove());
}

function placeMenu(anchor: HTMLElement, menu: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  menu.style.top = `${rect.bottom + 4}px`;
  menu.style.left = `${rect.left}px`;
  document.body.appendChild(menu);
}

/** The innermost task item whose range holds a doc position, as its own start position. */
function innermostTaskItem(doc: ProseMirrorNode, from: number): number | null {
  const $pos = doc.resolve(from);
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name === 'taskItem') return $pos.before(depth);
  }
  return null;
}

/** G357: the row under the pointer, as the start position of its innermost task item. */
function taskPosAtDOM(view: EditorView, target: EventTarget | null): number | null {
  const row = target instanceof Element ? target.closest('.task-list-item') : null;
  if (!(row instanceof HTMLElement) || !view.dom.contains(row)) return null;
  try {
    return innermostTaskItem(view.state.doc, view.posAtDOM(row, 0));
  } catch {
    return null;
  }
}

/** G357: V34 — an open popover keeps the row selected, so park the caret there before opening. */
function selectRow(view: EditorView, pos: number) {
  if (innermostTaskItem(view.state.doc, view.state.selection.from) === pos) return;
  const selection = TextSelection.near(view.state.doc.resolve(pos + 1));
  view.dispatch(view.state.tr.setSelection(selection));
}

/**
 * G357: the calendar (schedule) and flag (deadline) entries on a task row. A set value shows as a
 * chip「📅 10月9日」 (V38：日历那枚升级成芯片，旗子仍是纯图标)；empty shows the bare icon.
 */
function timeIcon(
  kind: 'schedule' | 'deadline',
  iso: string | null,
  view: EditorView,
  pos: number,
): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `task-time-icon task-time-icon-${kind}`;
  button.dataset.timeIcon = kind;
  const at = iso ? new Date(iso) : null;
  const dateText = at && !Number.isNaN(at.getTime()) ? `${at.getMonth() + 1}/${at.getDate()}` : '';
  const sentence = dateText ? iconSentence(kind, dateText) : null;
  const chip = kind === 'schedule' ? scheduleChipLabel(iso) : null;
  if (chip) {
    button.dataset.timeIconValue = 'true';
    button.textContent = `📅 ${chip}`;
  } else {
    button.textContent = kind === 'schedule' ? '📅' : '🚩';
  }
  button.title = sentence ?? TIME_ICONS.find((icon) => icon.kind === kind)?.label ?? '';
  button.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
    // 先摆菜单再选行：选行的事务会重绘 widget，旧按钮随即脱离文档，先量它就量到 0×0。
    openDayMenu(button, view, pos, kind === 'schedule' ? 'scheduleDate' : 'dueDate');
    selectRow(view, pos);
  });
  return button;
}

/** G357: the reminder slot while empty — the ⏰ entry that opens the seven presets. */
function reminderEntryIcon(view: EditorView, pos: number): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'task-time-icon task-time-icon-reminder';
  button.dataset.timeIcon = 'reminder';
  button.textContent = '⏰';
  button.title = TIME_ICONS.find((icon) => icon.kind === 'reminder')?.label ?? '';
  button.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
    closeReminderMenu();
    openPresetMenu(button, view, pos);
    selectRow(view, pos);
  });
  return button;
}

/** A tiny day menu: 今天 / 明天 / 清除. Enough to set and clear the two date fields. */
function openDayMenu(
  anchor: HTMLElement,
  view: EditorView,
  pos: number,
  field: 'scheduleDate' | 'dueDate',
) {
  closeReminderMenu();
  const menu = document.createElement('div');
  menu.className = 'reminder-menu';
  menu.dataset.reminderMenu = '';

  const pick = (iso: string | null) => {
    const index = blockIndexAt(view, pos);
    if (index >= 0) setTaskDateField(view.state, view.dispatch, index, field, iso);
    closeReminderMenu();
  };
  const startOfDay = (offset: number) => {
    const at = new Date();
    at.setDate(at.getDate() + offset);
    at.setHours(0, 0, 0, 0);
    return at.toISOString();
  };

  menu.appendChild(menuItem('今天', () => pick(startOfDay(0))));
  menu.appendChild(menuItem('明天', () => pick(startOfDay(1))));
  menu.appendChild(menuItem('清除', () => pick(null)));
  placeMenu(anchor, menu);
}

function menuItem(label: string, onPick: () => void): HTMLButtonElement {
  const item = document.createElement('button');
  item.type = 'button';
  item.className = 'reminder-menu-item';
  item.textContent = label;
  item.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
    onPick();
  });
  return item;
}

/**
 * The pill's own menu (G1468): 标记为已解决, 改期, 移除提醒. 改期 reopens the seven presets, since that
 * is the only reschedule surface. ☆ G703：已解决是**打完成戳**，提醒留在块上；只有移除提醒才清掉它。
 * ☆ G87：块上已有**即将到期**的提醒时，改期要先确认（官方那对逐字句），过了就照旧直接开七档。
 */
function openReminderMenu(anchor: HTMLElement, view: EditorView, pos: number) {
  closeReminderMenu();
  const menu = document.createElement('div');
  menu.className = 'reminder-menu';
  menu.dataset.reminderMenu = '';

  const run = (action: () => void) => {
    const index = blockIndexAt(view, pos);
    if (index >= 0) action();
    closeReminderMenu();
  };

  for (const action of REMINDER_ACTIONS) {
    menu.appendChild(
      menuItem(action.label, () => {
        if (action.id === 'reschedule') {
          closeReminderMenu();
          const current = reminderAtOf(view, blockIndexAt(view, pos));
          if (needsRescheduleConfirm(current)) {
            void confirmDialog({
              title: RESCHEDULE_REMINDER_TITLE,
              message: RESCHEDULE_REMINDER_DESC,
              confirmLabel: RESCHEDULE_CONFIRM_LABEL,
            }).then((confirmed) => {
              if (confirmed) openPresetMenu(anchor, view, pos);
            });
            return;
          }
          openPresetMenu(anchor, view, pos);
          return;
        }
        if (action.id === 'markResolved') {
          run(() => resolveReminderAt(view, blockIndexAt(view, pos)));
          return;
        }
        run(() => clearReminderAt(view, blockIndexAt(view, pos)));
      }),
    );
  }
  placeMenu(anchor, menu);
}

function openPresetMenu(anchor: HTMLElement, view: EditorView, pos: number) {
  const menu = document.createElement('div');
  menu.className = 'reminder-menu';
  menu.dataset.reminderMenu = '';
  for (const preset of REMIND_PRESETS) {
    const item = menuItem(preset.label, () => {
      const index = blockIndexAt(view, pos);
      if (index < 0) return;
      if (preset.id === 'custom') {
        // G1466：自定义档开一个日期时间对话框，写显式时刻。
        const now = new Date();
        const local = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        void promptDialog({ title: '自定义提醒时间', defaultValue: local, confirmLabel: '确定' }).then((value) => {
          if (!value) return;
          const at = new Date(String(value));
          if (Number.isNaN(at.getTime())) return;
          setReminderAt(view, index, 'custom', at.toISOString());
        });
        return;
      }
      if (preset.id === 'saveForLater') {
        // 「留着以后用」＝把这枚提醒收起来（清 remindAt），本仓没有独立的"以后桶"。
        setReminderAt(view, index, 'saveForLater', null);
        return;
      }
      setReminderAt(view, index, preset.id);
    });
    // 第 120 批后七档全部有承载面，不再灰任何一档。
    menu.appendChild(item);
  }
  placeMenu(anchor, menu);
}

/**
 * 全量重建装饰集：扫全文档找任务行图标与提醒 pill。只在文档变了、或悬停/选中
 * 任务行变了时调用（见插件 state 的短路）；选区在同一行内移动、悬停未变的
 * 事务直接复用旧集，不再每事务全扫。
 */
function buildReminderDecorations(
  state: EditorState,
  hover: number | null,
  selected: number | null,
): DecorationSet {
  const widgets: Decoration[] = [];
  const now = new Date();
  state.doc.descendants((node, pos) => {
    if (node.type.name !== 'taskItem') return;
    const schedule = isoField(node.attrs.scheduleDate);
    const deadline = isoField(node.attrs.dueDate);
    const reminder = isoField(node.attrs.remindAt);
    const active = hover === pos || selected === pos;
    const end = pos + node.nodeSize - 1;
    for (const kind of visibleIcons({ schedule, deadline, reminder, active })) {
      // 有提醒时那一位由 pill 自己占着（带时刻文字），不再叠一枚空图标。
      if (kind === 'reminder' && reminder) continue;
      widgets.push(
        Decoration.widget(
          end,
          (widgetView) =>
            kind === 'reminder'
              ? reminderEntryIcon(widgetView, pos)
              : timeIcon(kind, kind === 'schedule' ? schedule : deadline, widgetView, pos),
          { side: -1 },
        ),
      );
    }
  });
  // G252：提醒 pill 现在挂在**任何带 remindAt 的块**上，不只 taskItem。管理动作按顶层块寻址
  // （`blockIndexAt`），所以 pill 只画在两类节点上：任意深度的 `taskItem`（`taskItemTarget`
  // 会找光标所在那一行），以及**顶层**的可寻址块（段落／标题）。嵌套段落里的提醒在正文里
  // 存着，但本仓没有按嵌套块寻址的管理入口，不画 pill 免得点下去没反应。
  const paintPill = (node: any, pos: number) => {
    const remindAt = node.attrs.remindAt;
    if (typeof remindAt !== 'string' || !remindAt) return;
    const at = new Date(remindAt);
    if (Number.isNaN(at.getTime())) return;
    const label = reminderPillLabel(at, now);
    if (!label) return;
    // G703：完成戳在 ⇒ 这枚提醒已解决，pill 仍显示原时刻但换成弱化样式（提醒没被删）。
    const completedAt = node.attrs.reminderCompletedAt;
    const resolved = typeof completedAt === 'string' && completedAt !== '';
    widgets.push(
      Decoration.widget(
        pos + node.nodeSize - 1,
        (view) => {
          const pill = document.createElement('button');
          pill.type = 'button';
          pill.className = resolved ? 'reminder-pill reminder-pill-resolved' : 'reminder-pill';
          pill.dataset.reminderResolved = resolved ? 'true' : '';
          pill.textContent = label;
          pill.addEventListener('mousedown', (event) => {
            event.preventDefault();
            event.stopPropagation();
            openReminderMenu(pill, view, pos);
          });
          return pill;
        },
        { side: 1 },
      ),
    );
  };
  const walk = (node: any, pos: number, topLevel: boolean) => {
    const isTask = node.type?.name === 'taskItem';
    const isTopAnchorable = topLevel && ANCHORABLE.has(node.type?.name);
    if (isTask || isTopAnchorable) paintPill(node, pos);
    if (!Array.isArray(node.content)) return;
    let offset = pos + 1;
    for (const child of node.content) {
      walk(child, offset, false);
      offset += child.nodeSize;
    }
  };
  walk(state.doc, -1, false);
  return DecorationSet.create(state.doc, widgets);
}

/**
 * The reminder pill on a task item (G1468). It is a widget at the end of any task item that carries
 * a remindAt, so it repaints itself whenever the attribute changes. Clicking it opens the
 * management menu, which is the only place those three actions live.
 */
export const ReminderPill = Extension.create({
  name: 'reminderPill',

  addProseMirrorPlugins() {
    const setHover = (view: EditorView, next: number | null) => {
      if (view.isDestroyed) return;
      if ((REMINDER_PILL_KEY.getState(view.state)?.hover ?? null) === next) return;
      view.dispatch(view.state.tr.setMeta(REMINDER_PILL_KEY, { hover: next }));
    };

    return [
      new Plugin<HoverState>({
        key: REMINDER_PILL_KEY,
        state: {
          init: (_config, state) => {
            const selected = innermostTaskItem(state.doc, state.selection.from);
            return {
              hover: null,
              selected,
              decorations: buildReminderDecorations(state, null, selected),
            };
          },
          apply: (tr, prev, _oldState, newState) => {
            const meta = tr.getMeta(REMINDER_PILL_KEY) as { hover: number | null } | undefined;
            const hover = meta ? meta.hover : prev.hover;
            const selected = innermostTaskItem(newState.doc, newState.selection.from);
            // docChanged 短路：未改文档且悬停/选中任务行都没变 ⇒ 装饰集原样复用，
            // 不全扫。悬停走 meta、选中走选区事务，两者变化时仍要重建点亮图标。
            if (!tr.docChanged && hover === prev.hover && selected === prev.selected) return prev;
            return {
              hover,
              selected,
              decorations: buildReminderDecorations(newState, hover, selected),
            };
          },
        },
        view() {
          const onPointer = (event: PointerEvent) => {
            const target = event.target as HTMLElement | null;
            if (!target?.closest('[data-reminder-menu], .reminder-pill')) closeReminderMenu();
          };
          document.addEventListener('pointerdown', onPointer);
          return { destroy: () => document.removeEventListener('pointerdown', onPointer) };
        },
        props: {
          // G357：三枚图标是**选中/悬停才出现**的临时 affordance（V37），已点亮的那些常驻（V42）。
          // 悬停态只走 meta 事务，`docChanged` 为假 ⇒ 不会标脏、不会触发保存。
          handleDOMEvents: {
            mouseover(view, event) {
              setHover(view, taskPosAtDOM(view, event.target));
              return false;
            },
            mouseout(view, event) {
              const related = event.relatedTarget;
              if (!(related instanceof Node) || !view.dom.contains(related)) setHover(view, null);
              return false;
            },
            mouseleave(view) {
              setHover(view, null);
              return false;
            },
          },
          decorations(state) {
            return REMINDER_PILL_KEY.getState(state)?.decorations ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});
