import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 「所有文档」增量加载的接线：首屏只取一批（此前写死最近 8 篇，1030 篇的账号也只看得到 8 张卡），
 * 滚动到哨兵或点按钮再取下一批；排序/多选/批量工具栏作用于已加载的全部。
 */
const grid = readFileSync(fileURLToPath(new URL('./SortableDocGrid.tsx', import.meta.url)), 'utf8');
const page = readFileSync(
  fileURLToPath(new URL('../../app/(app)/documents/page.tsx', import.meta.url)),
  'utf8',
);

describe('所有文档首屏取一批、之后增量加载', () => {
  it('页面首屏走分页 action，不再写死 getRecentDocuments(8)', () => {
    expect(page).toContain('getDocumentsPage(0, DOCUMENTS_PAGE_SIZE)');
    expect(page).not.toContain('getRecentDocuments(8)');
    expect(page).toContain('initialHasMore');
  });

  it('网格把已加载文档持在状态里，加载更多走同一分页 action 并去重追加', () => {
    expect(grid).toContain('getDocumentsPage(ticket.offset, DOCUMENTS_PAGE_SIZE)');
    expect(grid).toContain('appendDocumentsPage');
    expect(grid).toContain('initialHasMore');
  });

  it('loadMore 与 refresh 竞态：重置递增代次作废在飞请求，过期响应丢弃不 append', () => {
    // 分页状态机持有代次/offset/hasMore/在飞标记，组件不再散持三个 ref。
    expect(grid).toContain('new DocumentsPagePager(documents.length, initialHasMore)');
    expect(grid).not.toContain('nextOffsetRef');
    // 首屏 prop 换新（refresh）时同步 reset：代次递增，在飞请求就此作废。
    expect(grid).toContain('pager.reset(documents.length, initialHasMore)');
    // 响应先验票再 append：过期整页丢弃，offset 只由当前代次推进。
    expect(grid).toContain('if (!pager.complete(ticket, page)) return;');
    expect(grid.indexOf('pager.complete(ticket, page)')).toBeLessThan(
      grid.indexOf('appendDocumentsPage(current, page.documents)'),
    );
    // 旧请求的收尾/失败不误清、不打扰新代次的加载态与错误态。
    expect(grid).toContain('if (pager.finish(ticket)) setLoadingMore(false);');
    expect(grid).toContain('if (pager.fail(ticket)) setLoadError(true);');
  });

  it('滚动哨兵与按钮两条路都能加载下一批', () => {
    expect(grid).toContain('IntersectionObserver');
    expect(grid).toContain('加载更多');
  });

  it('排序与多选读的是已加载集合，不是首屏 prop', () => {
    expect(grid).toContain('sortDocs(visibleDocs');
    expect(grid).toMatch(/const visibleDocs = showDailyNotes \? loadedDocs/);
  });

  it('批量操作后的 router.refresh 能把首屏新数据同步回状态（删掉的卡不残留）', () => {
    expect(grid).toContain('setLoadedDocs(documents)');
  });
});
