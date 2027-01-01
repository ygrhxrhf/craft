/**
 * 「所有文档」增量分页的纯逻辑：首屏一批、滚动/按钮再取下一批。
 *
 * 此前该屏写死 `getRecentDocuments(8)`——1030 篇量级的账号也只看得到最近 8 张卡；
 * 一次全量渲染同样不行（千张卡 + 千个预览图请求）。服务端按 `updatedAt` 倒序切页，
 * 客户端把已加载的全部持在状态里，排序/多选/批量工具栏作用于已加载集合。
 */

/** 首屏与每批的篇数：够铺满大屏几行，又不至于一次塞几百张卡。 */
export const DOCUMENTS_PAGE_SIZE = 48;

/** 单批上限：offset/limit 来自客户端（Server Action 入参不可信），超大 limit 夹到这里。 */
export const DOCUMENTS_PAGE_MAX = 96;

export function normalizeDocumentsPageRequest(
  offset: number,
  limit: number,
): { offset: number; limit: number } {
  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
  const safeLimit = Number.isFinite(limit)
    ? Math.min(DOCUMENTS_PAGE_MAX, Math.max(1, Math.floor(limit)))
    : DOCUMENTS_PAGE_SIZE;
  return { offset: safeOffset, limit: safeLimit };
}

/**
 * 服务端多取一条（limit+1）判 hasMore，免一次 count 查询；多取的那条不进本页，
 * 下一页按 offset 重新取到它。
 */
export function splitDocumentsPage<T>(
  rows: readonly T[],
  limit: number,
): { documents: T[]; hasMore: boolean } {
  return { documents: rows.slice(0, limit), hasMore: rows.length > limit };
}

/**
 * 把新一页追加到已加载集合。分页窗口会被期间的编辑顶动（某篇 updatedAt 变新、
 * 挤进已取过的窗口），重复 id 只留先到的那份；没有新条目时返回原引用，
 * 免得状态写入触发整网格无谓重渲染。
 */
export function appendDocumentsPage<T extends { id: string }>(
  existing: readonly T[],
  incoming: readonly T[],
): T[] {
  const seen = new Set(existing.map((doc) => doc.id));
  const fresh = incoming.filter((doc) => {
    if (seen.has(doc.id)) return false;
    seen.add(doc.id);
    return true;
  });
  if (fresh.length === 0) return existing as T[];
  return [...existing, ...fresh];
}

/** 一次增量请求的票据：代次 + 序号 + 发出时的 offset。响应回来先验票再落地。 */
export interface DocumentsPageTicket {
  generation: number;
  sequence: number;
  offset: number;
}

/**
 * 分页状态机：代次（generation）+ nextOffset + hasMore + 在飞标记，全部收在这里，
 * 组件只镜像 hasMore/loadingMore 进 React 状态渲染。
 *
 * 竞态背景：增量请求在飞时批量操作触发 router.refresh()，首屏 prop 换新、
 * 已加载集合重置为首屏一批；旧请求随后返回若仍 append 旧页并推进 offset，
 * 已删的卡会残留、offset 错位跳过一整页文档。故 reset() 递增代次作废在飞请求：
 * 过期响应 complete()/fail() 直接判废（不 append、不推进 offset、不动 hasMore），
 * offset 只由当前代次的响应推进。序号另管 loading 标记归属——reset 后立刻发出的
 * 新请求不能被旧请求的 finish() 误清 loading。
 */
export class DocumentsPagePager {
  private generation = 0;
  private sequence = 0;
  private loadingSequence: number | null = null;
  private nextOffset: number;
  private more: boolean;

  constructor(initialCount: number, initialHasMore: boolean) {
    this.nextOffset = initialCount;
    this.more = initialHasMore;
  }

  /** 下一页的 offset（当前代次已推进到的位置）。 */
  get offset(): number {
    return this.nextOffset;
  }

  get hasMore(): boolean {
    return this.more;
  }

  get loading(): boolean {
    return this.loadingSequence !== null;
  }

  /**
   * 首屏 prop 换新（refresh/导航）时重置：代次递增作废在飞请求，
   * offset 回到新首屏条数，loading 释放（新代次可立即再取，不必等旧请求回来）。
   */
  reset(initialCount: number, initialHasMore: boolean): void {
    this.generation += 1;
    this.nextOffset = initialCount;
    this.more = initialHasMore;
    this.loadingSequence = null;
  }

  /** 发起下一页请求；已在飞或没有下一页时返回 null（调用方直接返回）。 */
  begin(): DocumentsPageTicket | null {
    if (this.loadingSequence !== null || !this.more) return null;
    this.sequence += 1;
    this.loadingSequence = this.sequence;
    return { generation: this.generation, sequence: this.sequence, offset: this.nextOffset };
  }

  /**
   * 响应落地。票据代次过期（期间 reset 过）返回 null，调用方丢弃响应：
   * 不 append、offset/hasMore 原样。当前代次才按服务端实际返回条数推进 offset
   * （不按去重后条数，理由见组件处注释）并更新 hasMore。
   */
  complete(
    ticket: DocumentsPageTicket,
    page: { documents: readonly unknown[]; hasMore: boolean },
  ): { offset: number; hasMore: boolean } | null {
    if (ticket.generation !== this.generation) return null;
    this.nextOffset += page.documents.length;
    this.more = page.hasMore;
    return { offset: this.nextOffset, hasMore: this.more };
  }

  /**
   * 请求失败。过期票据返回 false（不该把新代次的界面打成错误态）；
   * 当前代次返回 true，offset/hasMore 不动，调用方可原样重试。
   */
  fail(ticket: DocumentsPageTicket): boolean {
    return ticket.generation === this.generation;
  }

  /**
   * 请求收尾（finally）。只有仍持有 loading 标记的那张票据能释放它并返回 true；
   * 已被 reset 作废、或 loading 已归新请求的旧票据返回 false，
   * 调用方据此决定要不要清自己的 loading 状态。
   */
  finish(ticket: DocumentsPageTicket): boolean {
    if (this.loadingSequence !== ticket.sequence) return false;
    this.loadingSequence = null;
    return true;
  }
}
