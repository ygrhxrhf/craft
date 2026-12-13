'use client';

import type { ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { Sidebar } from '@/components/sidebar/Sidebar';
import { AppTopBar } from '@/components/app/AppTopBar';
import { AppShellHeader } from '@/components/app/AppPageHeader';

/**
 * G01/G02：craft 的浏览屏是「全宽顶栏 48 → 其下 侧栏 288 + 主列 1152」的四块结构。
 *
 * 编辑器路由（`/documents/<id>`）不同：官方只有**一条** 48px 全宽顶栏，左列 288px 是文档面板
 * （`capture-report.md` 第 97/103 行：编辑器路由没有 h1、全宽顶栏 1440×48 @(0,0)）。所以这里按
 * pathname 分流——编辑器路由不挂 AppTopBar / 工作区 Sidebar / AppShellHeader，由 DocumentEditor
 * 自己画唯一那条顶栏，并在左列内承载「文档面板 / 工作区侧栏」两态（见 DocumentPanel）。
 *
 * `/documents`（列表）与 `/documents/<id>/...` 之外的一切路由仍走浏览屏壳。
 */
export function isEditorRoute(pathname: string | null): boolean {
  return !!pathname && /^\/documents\/[^/]+\/?$/.test(pathname);
}

export function AppChrome({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  if (isEditorRoute(pathname)) {
    return <main className="app-main-wrapper flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{children}</main>;
  }

  return (
    <>
      <AppTopBar />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar />
        {/* The named container the official layout hangs its column thresholds on (G1079/G1124):
            the content area is the reference, not the viewport, so a wide window with the sidebar
            open still counts as narrow. */}
        <main className="app-main-wrapper flex min-w-0 flex-1 flex-col overflow-hidden">
          <AppShellHeader />
          {children}
        </main>
      </div>
    </>
  );
}
