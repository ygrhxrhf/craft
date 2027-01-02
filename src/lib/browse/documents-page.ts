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

export function normalizeDocumentsPageLimit(limit: number): number {
  return Number.isFinite(limit)
    ? Math.min(DOCUMENTS_PAGE_MAX, Math.max(1, Math.floor(limit)))
    : DOCUMENTS_PAGE_SIZE;
}

export function normalizeDocumentsPageRequest(
  offset: number,
  limit: number,
): { offset: number; limit: number } {
  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
  return { offset: safeOffset, limit: normalizeDocumentsPageLimit(limit) };
}

/**
 * 增量分页游标：上一页末项在合并序（updatedAt 倒序、id 正序）中的位置。
 *
 * 用游标而非数字 offset：滚动加载期间某篇文档被编辑（updatedAt 变新、跳到
 * 队首）或新文档插入时，offset 窗口整体平移，后续页会漏掉被顶出窗口的那篇
 * （或重复）。游标锚定在末项的 (updatedAt, id) 上，之后只取严格排在其后的
 * 文档——期间跳到队首的文档不会挤动窗口，窗口内每篇恰好出现一次；被编辑
 * 跳走的那篇已在已加载集合里（或刷新后回首屏），不会漏。
 */
export interface DocumentsCursor {
  updatedAt: string;
  id: string;
}

/**
 * 真库里 `updatedAt` 是 `pg/timestamptz-string@1` codec，decode 是恒等透传：
 * 行上拿到的不是 ISO 串，而是 Postgres 的文本输出，如
 * "2026-10-02 18:06:49.485+08"（空格分隔、带时区偏移、小数位去尾零，
 * 最高微秒精度）。游标若原样拼这个串、解码再只认 ISO `...Z`，自己发出的
 * 游标会被自己判坏、当首屏重取——第二页整页重复首屏。故游标一律规范化为
 * UTC ISO 串（保留微秒），比较一律按真实时刻，不按字符串字典序：
 * 两种格式混排时字典序与时序无关（空格 < 'T'），`Date` 又只有毫秒精度，
 * 经它中转会把同毫秒不同微秒的行挤到游标错误的一侧（漏篇）。
 */
const TIMESTAMP_TEXT =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?(?::?\d{2})?)$/;

/** 时刻的微秒精度表示：epoch 秒 + 秒内微秒（0–999999）。不用 BigInt：
 *  tsconfig target ES2017 不许 BigInt 字面量，秒/微秒分开也避开 Number 精度上限。 */
interface Instant {
  seconds: number;
  micros: number;
}

/** 时间戳文本（PG wire 格式或 ISO）→ Instant；形状/取值不对返回 null。 */
function parseInstant(value: string): Instant | null {
  const m = TIMESTAMP_TEXT.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, frac, zone] = m as unknown as [
    string, string, string, string, string, string, string, string | undefined, string,
  ];
  const date = new Date(0);
  date.setUTCFullYear(Number(y), Number(mo) - 1, Number(d));
  date.setUTCHours(Number(h), Number(mi), Number(s), 0);
  // Date 会把 13 月、2 月 30 日之类溢出归一化；回读不一致即非法时刻
  //（游标是客户端入参，非法时刻不能原样进查询谓词让数据库报错）。
  if (
    date.getUTCFullYear() !== Number(y) ||
    date.getUTCMonth() !== Number(mo) - 1 ||
    date.getUTCDate() !== Number(d) ||
    date.getUTCHours() !== Number(h) ||
    date.getUTCMinutes() !== Number(mi) ||
    date.getUTCSeconds() !== Number(s)
  ) {
    return null;
  }
  let offsetSeconds = 0;
  if (zone !== 'Z') {
    const digits = zone.slice(1).replace(/:/g, '').padEnd(6, '0');
    const sign = zone.startsWith('-') ? -1 : 1;
    offsetSeconds =
      sign *
      (Number(digits.slice(0, 2)) * 3600 +
        Number(digits.slice(2, 4)) * 60 +
        Number(digits.slice(4, 6)));
    if (Math.abs(offsetSeconds) > 16 * 3600) return null;
  }
  return {
    seconds: date.getTime() / 1000 - offsetSeconds,
    micros: Number((frac ?? '').padEnd(6, '0')),
  };
}

/** Instant → UTC ISO 串：小数位去尾零但至少保留毫秒（与既有游标同形）。 */
function formatInstant(instant: Instant): string {
  const frac = String(instant.micros).padStart(6, '0');
  const iso = new Date(instant.seconds * 1000).toISOString();
  return `${iso.slice(0, 19)}.${frac.replace(/0+$/, '').padEnd(3, '0')}Z`;
}

export function encodeDocumentsCursor(doc: DocumentsCursor): string {
  const instant = parseInstant(doc.updatedAt);
  // 行的 updatedAt 恒为 PG wire 格式、必可解析；解析不了时原样拼，
  // 解码端会判坏当首屏——宁可重取首屏，也不发一个锚错位置的游标。
  const updatedAt = instant === null ? doc.updatedAt : formatInstant(instant);
  return `${updatedAt}|${doc.id}`;
}

/** 游标来自客户端入参、不可信：形状不对返回 null（调用方当首屏处理）。 */
export function decodeDocumentsCursor(raw: unknown): DocumentsCursor | null {
  if (typeof raw !== 'string' || raw.length > 512) return null;
  const i = raw.indexOf('|');
  if (i <= 0 || i === raw.length - 1) return null;
  const instant = parseInstant(raw.slice(0, i));
  if (instant === null) return null;
  // 规范化后再交给查询谓词：谓词值恒为带微秒的 UTC ISO 串，
  // Postgres 解析它与行内 timestamptz 精确比对（eq 同刻段靠这个命中）。
  return { updatedAt: formatInstant(instant), id: raw.slice(i + 1) };
}

/**
 * 合并序比较（updatedAt 倒序、id 正序）：负数 = a 在 b 之前。
 * updatedAt 按真实时刻比（微秒精度、跨格式/时区偏移）；解析不了时
 * 退回字典序，保持旧行为。排序与游标过滤必须共用这一序，
 * 否则切页顺序与「游标之后」的判定会对不上。
 */
export function compareDocumentsOrder(a: DocumentsCursor, b: DocumentsCursor): number {
  const ai = parseInstant(a.updatedAt);
  const bi = parseInstant(b.updatedAt);
  if (ai !== null && bi !== null) {
    if (ai.seconds !== bi.seconds) return ai.seconds > bi.seconds ? -1 : 1;
    if (ai.micros !== bi.micros) return ai.micros > bi.micros ? -1 : 1;
  } else if (a.updatedAt !== b.updatedAt) {
    return a.updatedAt < b.updatedAt ? 1 : -1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** doc 是否严格排在游标之后（合并序 updatedAt 倒序、id 正序）。 */
export function isAfterDocumentsCursor(doc: DocumentsCursor, cursor: DocumentsCursor): boolean {
  return compareDocumentsOrder(doc, cursor) > 0;
}

/**
 * 服务端多取一条（limit+1）判 hasMore，免一次 count 查询；多取的那条不进本页，
 * 下一页按游标重新取到它。nextCursor 锚在本页末项；没有下一页时为 null。
 */
export function splitDocumentsPage<T extends DocumentsCursor>(
  rows: readonly T[],
  limit: number,
): { documents: T[]; hasMore: boolean; nextCursor: string | null } {
  const documents = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  const last = documents[documents.length - 1];
  return {
    documents,
    hasMore,
    nextCursor: hasMore && last ? encodeDocumentsCursor(last) : null,
  };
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

/** 一次增量请求的票据：代次 + 序号 + 发出时的游标。响应回来先验票再落地。 */
export interface DocumentsPageTicket {
  generation: number;
  sequence: number;
  cursor: string | null;
}

/**
 * 分页状态机：代次（generation）+ 游标 + hasMore + 在飞标记，全部收在这里，
 * 组件只镜像 hasMore/loadingMore 进 React 状态渲染。
 *
 * 竞态背景：增量请求在飞时批量操作触发 router.refresh()，首屏 prop 换新、
 * 已加载集合重置为首屏一批；旧请求随后返回若仍 append 旧页并推进 offset，
 * 已删的卡会残留、游标错位跳过一整页文档。故 reset() 递增代次作废在飞请求：
 * 过期响应 complete()/fail() 直接判废（不 append、不推进游标、不动 hasMore），
 * 游标只由当前代次的响应推进。序号另管 loading 标记归属——reset 后立刻发出的
 * 新请求不能被旧请求的 finish() 误清 loading。
 */
export class DocumentsPagePager {
  private generation = 0;
  private sequence = 0;
  private loadingSequence: number | null = null;
  private nextCursor: string | null;
  private more: boolean;

  constructor(initialCursor: string | null, initialHasMore: boolean) {
    this.nextCursor = initialCursor;
    this.more = initialHasMore;
  }

  /** 下一页的游标（当前代次已推进到的位置；null 表示从头取）。 */
  get cursor(): string | null {
    return this.nextCursor;
  }

  get hasMore(): boolean {
    return this.more;
  }

  get loading(): boolean {
    return this.loadingSequence !== null;
  }

  /**
   * 首屏 prop 换新（refresh/导航）时重置：代次递增作废在飞请求，
   * 游标回到新首屏的 nextCursor，loading 释放（新代次可立即再取，不必等旧请求回来）。
   */
  reset(initialCursor: string | null, initialHasMore: boolean): void {
    this.generation += 1;
    this.nextCursor = initialCursor;
    this.more = initialHasMore;
    this.loadingSequence = null;
  }

  /** 发起下一页请求；已在飞或没有下一页时返回 null（调用方直接返回）。 */
  begin(): DocumentsPageTicket | null {
    if (this.loadingSequence !== null || !this.more) return null;
    this.sequence += 1;
    this.loadingSequence = this.sequence;
    return { generation: this.generation, sequence: this.sequence, cursor: this.nextCursor };
  }

  /**
   * 响应落地。票据代次过期（期间 reset 过）返回 null，调用方丢弃响应：
   * 不 append、游标/hasMore 原样。当前代次才把游标推进到服务端给的
   * nextCursor 并更新 hasMore。
   */
  complete(
    ticket: DocumentsPageTicket,
    page: { documents: readonly unknown[]; hasMore: boolean; nextCursor: string | null },
  ): { cursor: string | null; hasMore: boolean } | null {
    if (ticket.generation !== this.generation) return null;
    this.nextCursor = page.nextCursor;
    this.more = page.hasMore;
    return { cursor: this.nextCursor, hasMore: this.more };
  }

  /**
   * 请求失败。过期票据返回 false（不该把新代次的界面打成错误态）；
   * 当前代次返回 true，游标/hasMore 不动，调用方可原样重试。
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
