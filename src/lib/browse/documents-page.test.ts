import { describe, expect, it } from 'vitest';

import {
  DOCUMENTS_PAGE_MAX,
  DOCUMENTS_PAGE_SIZE,
  DocumentsPagePager,
  appendDocumentsPage,
  decodeDocumentsCursor,
  encodeDocumentsCursor,
  isAfterDocumentsCursor,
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
  const row = (id: string, day: number) => ({
    id,
    updatedAt: `2027-01-0${day}T00:00:00.000Z`,
  });

  it('取到 limit+1 条说明还有下一页，多取的那条不进本页，游标锚在本页末项', () => {
    const rows = [row('a', 3), row('b', 2), row('c', 1)];
    expect(splitDocumentsPage(rows, 2)).toEqual({
      documents: [row('a', 3), row('b', 2)],
      hasMore: true,
      nextCursor: '2027-01-02T00:00:00.000Z|b',
    });
  });

  it('不足或刚好 limit 条就是最后一页，游标为 null', () => {
    expect(splitDocumentsPage([row('a', 1)], 2).hasMore).toBe(false);
    expect(splitDocumentsPage([row('a', 2), row('b', 1)], 2).nextCursor).toBeNull();
    expect(splitDocumentsPage([], 2)).toEqual({
      documents: [],
      hasMore: false,
      nextCursor: null,
    });
  });
});

describe('游标编解码与序关系', () => {
  it('往返一致；坏形状一律 null（客户端入参不可信）', () => {
    const cursor = { updatedAt: '2027-01-02T03:04:05.000Z', id: 'doc-1' };
    expect(decodeDocumentsCursor(encodeDocumentsCursor(cursor))).toEqual(cursor);
    for (const bad of [null, undefined, 42, '', 'nope', '|x', '2027-01-02|x', 'x|']) {
      expect(decodeDocumentsCursor(bad)).toBeNull();
    }
  });

  it('严格排在游标之后：更早时刻，或同时刻 id 更大', () => {
    const cursor = { updatedAt: '2027-01-02T00:00:00.000Z', id: 'm' };
    expect(isAfterDocumentsCursor({ updatedAt: '2027-01-01T00:00:00.000Z', id: 'a' }, cursor)).toBe(true);
    expect(isAfterDocumentsCursor({ updatedAt: cursor.updatedAt, id: 'n' }, cursor)).toBe(true);
    expect(isAfterDocumentsCursor({ updatedAt: cursor.updatedAt, id: 'm' }, cursor)).toBe(false);
    expect(isAfterDocumentsCursor({ updatedAt: cursor.updatedAt, id: 'a' }, cursor)).toBe(false);
    expect(isAfterDocumentsCursor({ updatedAt: '2027-01-03T00:00:00.000Z', id: 'z' }, cursor)).toBe(false);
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
  const pageOf = (nextCursor: string | null, hasMore = true) => ({
    documents: [{ id: 'doc-x' }],
    hasMore,
    nextCursor,
  });

  it('正常路径：begin 拿当前游标，complete 推进到 nextCursor，finish 释放在飞标记', () => {
    const pager = new DocumentsPagePager('c0', true);
    const ticket = pager.begin();
    expect(ticket?.cursor).toBe('c0');
    // 在飞期间不重复发请求。
    expect(pager.begin()).toBeNull();
    expect(pager.complete(ticket!, pageOf('c1'))).toEqual({ cursor: 'c1', hasMore: true });
    expect(pager.finish(ticket!)).toBe(true);
    expect(pager.loading).toBe(false);
    expect(pager.begin()?.cursor).toBe('c1');
  });

  it('竞态：增量在飞时 reset，旧响应被丢弃——不推进游标、不动 hasMore', () => {
    const pager = new DocumentsPagePager('c0', true);
    const stale = pager.begin()!;
    // 批量删除触发 router.refresh：首屏 prop 换新、集合重置回首屏一批。
    pager.reset('c0-new', true);
    // 旧请求随后返回：判废，调用方据此不 append（已删卡不残留）。
    expect(pager.complete(stale, pageOf('c1'))).toBeNull();
    // 游标停在重置后的首屏位置，没有被旧页推进（否则下一页会跳过一整页文档）。
    expect(pager.cursor).toBe('c0-new');
    expect(pager.hasMore).toBe(true);
    // 新代次立刻能再取，且从重置后的游标取。
    const next = pager.begin();
    expect(next?.cursor).toBe('c0-new');
    expect(pager.complete(next!, pageOf(null, false))).toEqual({ cursor: null, hasMore: false });
  });

  it('竞态：reset 后新请求先发出，旧请求的 finish 不误清新请求的在飞标记', () => {
    const pager = new DocumentsPagePager('c0', true);
    const stale = pager.begin()!;
    pager.reset('c0-new', true);
    const current = pager.begin()!;
    // 旧请求最后收尾：loading 已归新请求，不能被它释放。
    expect(pager.finish(stale)).toBe(false);
    expect(pager.loading).toBe(true);
    expect(pager.begin()).toBeNull();
    expect(pager.finish(current)).toBe(true);
    expect(pager.loading).toBe(false);
  });

  it('过期票据的失败不打扰新代次；当前代次失败不推进游标、可原样重试', () => {
    const pager = new DocumentsPagePager('c0', true);
    const stale = pager.begin()!;
    pager.reset('c0-new', true);
    expect(pager.fail(stale)).toBe(false);
    expect(pager.finish(stale)).toBe(false);

    const ticket = pager.begin()!;
    expect(pager.fail(ticket)).toBe(true);
    expect(pager.finish(ticket)).toBe(true);
    expect(pager.cursor).toBe('c0-new');
    expect(pager.hasMore).toBe(true);
    expect(pager.begin()?.cursor).toBe('c0-new');
  });

  it('没有下一页时 begin 返回 null；末页 complete 后 hasMore 关闭', () => {
    const pager = new DocumentsPagePager(null, false);
    expect(pager.begin()).toBeNull();

    const last = new DocumentsPagePager('c0', true);
    const ticket = last.begin()!;
    last.complete(ticket, pageOf(null, false));
    last.finish(ticket);
    expect(last.hasMore).toBe(false);
    expect(last.cursor).toBeNull();
    expect(last.begin()).toBeNull();
  });
});
