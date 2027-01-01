import { describe, expect, it } from 'vitest';

import {
  DOCUMENTS_PAGE_MAX,
  DOCUMENTS_PAGE_SIZE,
  DocumentsPagePager,
  appendDocumentsPage,
  normalizeDocumentsPageRequest,
  splitDocumentsPage,
} from './documents-page';

describe('「所有文档」分页请求归一化', () => {
  it('首屏一批不是 8 篇，也不是一次全量', () => {
    expect(DOCUMENTS_PAGE_SIZE).toBeGreaterThan(8);
    expect(DOCUMENTS_PAGE_SIZE).toBeLessThan(200);
  });

  it('offset/limit 来自客户端时夹紧：负数、NaN、超大 limit 都不原样进查询', () => {
    expect(normalizeDocumentsPageRequest(-5, 48)).toEqual({ offset: 0, limit: 48 });
    expect(normalizeDocumentsPageRequest(Number.NaN, Number.NaN)).toEqual({
      offset: 0,
      limit: DOCUMENTS_PAGE_SIZE,
    });
    expect(normalizeDocumentsPageRequest(10.9, 100_000)).toEqual({
      offset: 10,
      limit: DOCUMENTS_PAGE_MAX,
    });
    expect(normalizeDocumentsPageRequest(0, 0).limit).toBe(1);
  });
});

describe('多取一条判 hasMore（splitDocumentsPage）', () => {
  it('取到 limit+1 条说明还有下一页，且多取的那条不进本页', () => {
    const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(splitDocumentsPage(rows, 2)).toEqual({
      documents: [{ id: 'a' }, { id: 'b' }],
      hasMore: true,
    });
  });

  it('不足或刚好 limit 条就是最后一页', () => {
    expect(splitDocumentsPage([{ id: 'a' }], 2).hasMore).toBe(false);
    expect(splitDocumentsPage([{ id: 'a' }, { id: 'b' }], 2).hasMore).toBe(false);
    expect(splitDocumentsPage([], 2)).toEqual({ documents: [], hasMore: false });
  });
});

describe('增量追加（appendDocumentsPage）', () => {
  it('按服务端顺序追加新页', () => {
    const merged = appendDocumentsPage([{ id: 'a' }, { id: 'b' }], [{ id: 'c' }]);
    expect(merged.map((doc) => doc.id)).toEqual(['a', 'b', 'c']);
  });

  it('分页窗口被编辑顶动时重复的 id 只留一份（先到的那份）', () => {
    const merged = appendDocumentsPage(
      [{ id: 'a', title: '旧' }, { id: 'b', title: '乙' }],
      [{ id: 'b', title: '乙（新）' }, { id: 'c', title: '丙' }, { id: 'c', title: '丙' }],
    );
    expect(merged).toEqual([
      { id: 'a', title: '旧' },
      { id: 'b', title: '乙' },
      { id: 'c', title: '丙' },
    ]);
  });

  it('没有新条目时返回原数组引用，不触发无谓重渲染', () => {
    const existing = [{ id: 'a' }];
    expect(appendDocumentsPage(existing, [{ id: 'a' }])).toBe(existing);
    expect(appendDocumentsPage(existing, [])).toBe(existing);
  });
});

describe('分页代次（DocumentsPagePager）：loadMore 在飞时 refresh 重置', () => {
  const pageOf = (count: number, hasMore = true) => ({
    documents: Array.from({ length: count }, (_, i) => ({ id: `doc-${i}` })),
    hasMore,
  });

  it('正常路径：begin 拿当前 offset，complete 按返回条数推进，finish 释放在飞标记', () => {
    const pager = new DocumentsPagePager(DOCUMENTS_PAGE_SIZE, true);
    const ticket = pager.begin();
    expect(ticket?.offset).toBe(DOCUMENTS_PAGE_SIZE);
    // 在飞期间不重复发请求。
    expect(pager.begin()).toBeNull();
    expect(pager.complete(ticket!, pageOf(DOCUMENTS_PAGE_SIZE))).toEqual({
      offset: DOCUMENTS_PAGE_SIZE * 2,
      hasMore: true,
    });
    expect(pager.finish(ticket!)).toBe(true);
    expect(pager.loading).toBe(false);
    expect(pager.begin()?.offset).toBe(DOCUMENTS_PAGE_SIZE * 2);
  });

  it('竞态：增量在飞时 reset，旧响应被丢弃——不推进 offset、不动 hasMore', () => {
    const pager = new DocumentsPagePager(DOCUMENTS_PAGE_SIZE, true);
    const stale = pager.begin()!;
    // 批量删除触发 router.refresh：首屏 prop 换新、集合重置回首屏一批。
    pager.reset(DOCUMENTS_PAGE_SIZE, true);
    // 旧请求随后返回：判废，调用方据此不 append（已删卡不残留）。
    expect(pager.complete(stale, pageOf(DOCUMENTS_PAGE_SIZE))).toBeNull();
    // offset 停在重置后的首屏条数，没有被旧页再 += 一页（否则下一页会跳过一整页文档）。
    expect(pager.offset).toBe(DOCUMENTS_PAGE_SIZE);
    expect(pager.hasMore).toBe(true);
    // 新代次立刻能再取，且从重置后的 offset 取。
    const next = pager.begin();
    expect(next?.offset).toBe(DOCUMENTS_PAGE_SIZE);
    expect(pager.complete(next!, pageOf(DOCUMENTS_PAGE_SIZE, false))).toEqual({
      offset: DOCUMENTS_PAGE_SIZE * 2,
      hasMore: false,
    });
  });

  it('竞态：reset 后新请求先发出，旧请求的 finish 不误清新请求的在飞标记', () => {
    const pager = new DocumentsPagePager(DOCUMENTS_PAGE_SIZE, true);
    const stale = pager.begin()!;
    pager.reset(DOCUMENTS_PAGE_SIZE, true);
    const current = pager.begin()!;
    // 旧请求最后收尾：loading 已归新请求，不能被它释放。
    expect(pager.finish(stale)).toBe(false);
    expect(pager.loading).toBe(true);
    expect(pager.begin()).toBeNull();
    expect(pager.finish(current)).toBe(true);
    expect(pager.loading).toBe(false);
  });

  it('过期票据的失败不打扰新代次；当前代次失败不推进 offset、可原样重试', () => {
    const pager = new DocumentsPagePager(DOCUMENTS_PAGE_SIZE, true);
    const stale = pager.begin()!;
    pager.reset(DOCUMENTS_PAGE_SIZE, true);
    expect(pager.fail(stale)).toBe(false);
    expect(pager.finish(stale)).toBe(false);

    const ticket = pager.begin()!;
    expect(pager.fail(ticket)).toBe(true);
    expect(pager.finish(ticket)).toBe(true);
    expect(pager.offset).toBe(DOCUMENTS_PAGE_SIZE);
    expect(pager.hasMore).toBe(true);
    expect(pager.begin()?.offset).toBe(DOCUMENTS_PAGE_SIZE);
  });

  it('没有下一页时 begin 返回 null；末页 complete 后 hasMore 关闭', () => {
    const pager = new DocumentsPagePager(3, false);
    expect(pager.begin()).toBeNull();

    const last = new DocumentsPagePager(DOCUMENTS_PAGE_SIZE, true);
    const ticket = last.begin()!;
    last.complete(ticket, pageOf(5, false));
    last.finish(ticket);
    expect(last.hasMore).toBe(false);
    expect(last.offset).toBe(DOCUMENTS_PAGE_SIZE + 5);
    expect(last.begin()).toBeNull();
  });
});
