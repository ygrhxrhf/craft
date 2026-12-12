'use client';

import { useEffect, useReducer, useState, useSyncExternalStore } from 'react';
import type { Editor } from '@tiptap/react';
import { CheckSquare, FileText, Folder, ListTree, Paperclip, Search } from 'lucide-react';
import { cn } from 'cn';

import { SidebarBody } from '@/components/sidebar/Sidebar';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { collectAttachments, collectTasks, LEFT_TOOL_TABS, type LeftToolTabId } from '@/lib/editor/left-tools';
import { extractToc, TOC_EMPTY_COPY } from '@/lib/editor/toc';
import { relativeTime } from '@/lib/document/relative-time';
import { untitledFor } from '@/lib/document/untitled-copy';
import { useFindReplaceStore } from '@/lib/store/use-find-replace-store';
import { useSidebarStore } from '@/lib/store/use-sidebar-store';
import { useFocusStore } from '@/lib/store/use-focus-store';
import { useIsMobile } from '@/lib/use-is-mobile';
import {
  readSidebarViewNow,
  serverSidebarView,
  subscribeSidebarView,
  writeSidebarView,
} from '@/lib/browse/sidebar-view';

const ICONS: Record<LeftToolTabId, React.ComponentType<{ className?: string }>> = {
  attachments: Paperclip,
  findReplace: Search,
  toc: ListTree,
  tasks: CheckSquare,
};

/** 官方胶囊行里四枚图标的顺序：目录 / 任务 / 附件 / 查找（`document-detail-desktop.png`）。 */
const PILL_ORDER: readonly LeftToolTabId[] = ['toc', 'tasks', 'attachments', 'findReplace'];

type PanelView = 'document' | 'browse';

const subscribeClock = () => () => {};
const clientClockSnapshot = () => true;
const serverClockSnapshot = () => false;

interface DocumentPanelProps {
  editor: Editor | null;
  title: string;
  icon: string | null;
  updatedAt?: string | null;
  /** 窄屏（官方 1024）左列收窄到约 200，右面板隐藏。 */
  narrow?: boolean;
}

/**
 * 文档面板：官方编辑器路由左列 288px 的真实内容。
 *
 * 取证（`editor-doc.html` + `document-detail-desktop.png`）：
 *  - 头部：文档缩略图/图标 + 标题 + 「N 周前」；
 *  - 四个图标做成的胶囊行（目录 / 任务 / 附件 / 查找），其下「目录」标签行 flex 0 0 32px、左右 padding 18px，
 *    再往下是 scroll 容器里的目录树；
 *  - 左列底部有一枚「文件夹 / 文档」两态胶囊——官方侧栏（文件夹/标签树）与文档面板是**同一列的两种内容**，
 *    靠它切换。本地照此：「文件夹」态直接挂工作区侧栏内容，入口不消失。
 *
 * G100：原 `LeftToolRail` 的浮层（附件 / 目录 / 任务列表、查找走已有查找栏）收进这里；
 * `data-testid` 沿用 `left-tool-rail` / `left-tool-<id>` / `left-tool-panel-<id>`。
 */
export function DocumentPanel({ editor, title, icon, updatedAt, narrow = false }: DocumentPanelProps) {
  const [version, bump] = useReducer((count: number) => count + 1, 0);
  // G1452 的视图档（文档 / 文件夹）是**同一份 localStorage**（`craft.sidebar.view`）：顶栏那枚
  // 「侧栏＋下拉」按钮（DocumentEditor.toggleLeftView）写它，面板读它。外部 store，两边永远一致。
  const view = useSyncExternalStore(subscribeSidebarView, readSidebarViewNow, serverSidebarView);
  const setView = (next: PanelView) => writeSidebarView(window.localStorage, next);
  const isMobile = useIsMobile();
  const mobileNavOpen = useSidebarStore((store) => store.mobileNavOpen);
  const setMobileNavOpen = useSidebarStore((store) => store.setMobileNavOpen);
  const focusActive = useFocusStore((store) => store.active);
  // 默认落在「目录」：官方打开文档时目录树就是展开的。
  const [active, setActive] = useState<Exclude<LeftToolTabId, 'findReplace'>>('toc');
  /** 相对时间是「现在 vs updatedAt」，SSR 与首次客户端渲染必然算出不同文本 ⇒ 只在挂载后渲染（避免 hydration mismatch）。 */
  const clockReady = useSyncExternalStore(subscribeClock, clientClockSnapshot, serverClockSnapshot);

  useEffect(() => {
    if (!editor) return;
    const onUpdate = () => bump();
    editor.on('update', onUpdate);
    return () => {
      editor.off('update', onUpdate);
    };
  }, [editor]);

  if (focusActive) return null;

  const doc = editor?.state.doc;
  const attachments = collectAttachments(doc);
  const tasks = collectTasks(doc);
  const toc = extractToc(doc);

  const jump = (pos: number) => {
    editor?.chain().focus().setTextSelection(pos + 1).scrollIntoView().run();
  };

  const label = (id: LeftToolTabId) => LEFT_TOOL_TABS.find((tab) => tab.id === id)?.label ?? id;

  return (
    <>
    <aside
      data-testid="document-panel"
      data-view={view}
      aria-label="导航侧栏"
      className={cn(
        'relative hidden shrink-0 flex-col bg-sidebar text-sidebar-foreground md:flex',
        narrow ? 'w-[200px]' : 'w-[var(--layout-sidebar-w)]',
      )}
    >
      {view === 'browse' ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <SidebarBody />
        </div>
      ) : (
        <div data-testid="left-tool-rail" data-version={version} className="flex min-h-0 flex-1 flex-col">
          {/* 头部：图标 + 标题 + 相对时间（官方 x=18，行高约 48）。 */}
          <div className="flex shrink-0 items-center gap-2.5 px-[18px] pb-3 pt-2">
            <span
              aria-hidden
              className="flex h-10 w-[30px] shrink-0 items-center justify-center rounded-sm border border-foreground/10 bg-card text-base"
            >
              {icon || <FileText className="size-4 text-foreground/40" />}
            </span>
            <div className="min-w-0">
              <div data-testid="document-panel-title" className="truncate text-ui font-semibold leading-4">
                {title || untitledFor('topBar')}
              </div>
              <div className="mt-0.5 text-[var(--ui-xs-500-size)] leading-[13px] text-foreground/45">
                {updatedAt && clockReady ? relativeTime(updatedAt) : ''}
              </div>
            </div>
          </div>

          {/* 四个图标做成的胶囊行。 */}
          <div className="shrink-0 px-4 pb-3">
            <div className="flex h-10 items-center justify-between rounded-full bg-foreground/[0.05] px-1">
              {PILL_ORDER.map((id) => {
                const Icon = ICONS[id];
                const pressed = active === id;
                return (
                  <button
                    key={id}
                    type="button"
                    title={label(id)}
                    aria-label={label(id)}
                    aria-pressed={id === 'findReplace' ? undefined : pressed}
                    data-testid={`left-tool-${id}`}
                    onClick={() => {
                      if (id === 'findReplace') {
                        useFindReplaceStore.getState().openWith(false);
                        return;
                      }
                      setActive(id);
                    }}
                    className={cn(
                      'flex h-8 flex-1 items-center justify-center rounded-full text-foreground/55 transition-colors hover:text-foreground',
                      pressed && 'bg-background text-foreground shadow-sm',
                    )}
                  >
                    <Icon className="size-[18px]" />
                  </button>
                );
              })}
            </div>
          </div>

          {/* 「目录」标签行：官方 flex 0 0 32px、左右 padding 18px，其后直接接 scroll 容器。 */}
          <div
            className="flex shrink-0 items-center px-[18px] text-meta text-foreground/45"
            style={{ flex: '0 0 32px' }}
          >
            {label(active)}
          </div>

          <div
            data-testid={`left-tool-panel-${active}`}
            className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3"
          >
            {active === 'toc' &&
              (toc.length === 0 ? (
                <p className="px-2 py-2 text-xs text-foreground/45">{TOC_EMPTY_COPY}</p>
              ) : (
                <ul>
                  {toc.map((entry) => (
                    <li key={`${entry.pos}-${entry.text}`}>
                      <button
                        type="button"
                        onClick={() => jump(entry.pos)}
                        style={{ paddingLeft: 8 + (entry.level - 1) * 16 }}
                        className={cn(
                          'block h-8 w-full truncate rounded-md pr-2 text-left text-ui leading-8 hover:bg-foreground/[0.05]',
                          entry.level === 1 ? 'font-semibold text-foreground' : 'text-foreground/80',
                        )}
                      >
                        {entry.text}
                      </button>
                    </li>
                  ))}
                </ul>
              ))}

            {active === 'attachments' &&
              (attachments.length === 0 ? (
                <p className="px-2 py-2 text-xs text-foreground/45">没有附件。</p>
              ) : (
                <ul>
                  {attachments.map((entry) => (
                    <li key={`${entry.pos}-${entry.name}`}>
                      <button
                        type="button"
                        onClick={() => jump(entry.pos)}
                        className="block h-8 w-full truncate rounded-md px-2 text-left text-ui leading-8 text-foreground/80 hover:bg-foreground/[0.05]"
                      >
                        {entry.name}
                      </button>
                    </li>
                  ))}
                </ul>
              ))}

            {active === 'tasks' &&
              (tasks.length === 0 ? (
                <p className="px-2 py-2 text-xs text-foreground/45">此文档没有任务。</p>
              ) : (
                <ul>
                  {tasks.map((entry) => (
                    <li key={`task-${entry.pos}`}>
                      <button
                        type="button"
                        onClick={() => jump(entry.pos)}
                        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-ui text-foreground/80 hover:bg-foreground/[0.05]"
                      >
                        <span
                          aria-hidden
                          className={cn(
                            'flex size-3.5 shrink-0 items-center justify-center rounded-sm border',
                            entry.checked ? 'border-craft-accent bg-craft-accent text-white' : 'border-foreground/25',
                          )}
                        >
                          {entry.checked ? '✓' : ''}
                        </span>
                        <span className={cn('truncate', entry.checked && 'text-foreground/45 line-through')}>
                          {entry.text}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ))}
          </div>
        </div>
      )}

      {/* 左下「文件夹 / 文档」两态胶囊（官方 x≈100..188、y≈840）。 */}
      <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center">
        <div
          role="group"
          aria-label="左栏视图"
          className="pointer-events-auto flex items-center gap-1 rounded-full bg-background p-1 shadow-[0_2px_10px_rgb(0_0_0/0.12)]"
        >
          <button
            type="button"
            aria-label="文件夹"
            title="文件夹"
            aria-pressed={view === 'browse'}
            data-testid="left-view-folders"
            onClick={() => setView('browse')}
            className={cn(
              'flex size-9 items-center justify-center rounded-full text-foreground/60',
              view === 'browse' && 'bg-craft-accent/15 text-craft-accent',
            )}
          >
            <Folder className="size-[18px]" />
          </button>
          <button
            type="button"
            aria-label="文档"
            title="文档"
            aria-pressed={view === 'document'}
            data-testid="left-view-document"
            onClick={() => setView('document')}
            className={cn(
              'flex size-9 items-center justify-center rounded-full text-foreground/60',
              view === 'document' && 'bg-craft-accent/15 text-craft-accent',
            )}
          >
            <FileText className="size-[18px]" />
          </button>
        </div>
      </div>
    </aside>
    <Sheet open={isMobile && mobileNavOpen} onOpenChange={(open) => setMobileNavOpen(open)}>
      <SheetContent
        side="left"
        className="w-[var(--layout-sidebar-w)] max-w-none gap-0 p-0"
        onClick={(event) => {
          if ((event.target as HTMLElement).closest('a')) setMobileNavOpen(false);
        }}
      >
        <SheetTitle className="sr-only">导航</SheetTitle>
        <div className="flex h-full flex-col bg-sidebar text-sidebar-foreground" aria-label="导航侧栏">
          <SidebarBody />
        </div>
      </SheetContent>
    </Sheet>
    </>
  );
}
