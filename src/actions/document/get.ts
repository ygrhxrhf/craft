'use server';

import { auth } from '@/lib/auth/auth';
import { getDb } from '@/prisma/db';
import { requireUserId } from '@/lib/authz/guard';
import { resolveDocumentAccess } from '@/lib/authz/document-access';
import type { ResourceRole } from '@/lib/authz/resource';
import { buildPreviewSrc } from '@/lib/preview/signature';
import {
  DOCUMENTS_PAGE_SIZE,
  compareDocumentsOrder,
  decodeDocumentsCursor,
  isAfterDocumentsCursor,
  normalizeDocumentsPageLimit,
  normalizeDocumentsPageRequest,
  splitDocumentsPage,
  type DocumentsCursor,
} from '@/lib/browse/documents-page';

export interface AuthorizedDocument {
  [key: string]: unknown;
  id: string;
  title: string;
  icon: string | null;
  coverImage: string | null;
  coverType: string | null;
  width: string | null;
  pageStyle: unknown;
  content: unknown;
  role: ResourceRole;
}

export interface SubpageStats {
  id: string;
  title: string;
  wordCount: number;
  plainText: string;
  /** Not stored per page, so a subpage contributes none and the open page keeps its own count. */
  blockCount: number;
}

/**
 * The figures the "完整文档" reading adds to the open page (G67). Only the two columns it counts —
 * never `content`, which is why the tree read projects them away — and only pages nested under this
 * one that the actor already owns.
 */
export async function getSubpageStats(rootId: string): Promise<SubpageStats[]> {
  const userId = await requireUserId();
  const access = await resolveDocumentAccess(rootId, userId);
  if (!access) return [];

  const db = await getDb();
  type Row = { id: string; title: string; parentId: string | null; wordCount: number; plainText: string };

  // One read per tree level instead of one read of every document the user owns: the old
  // `where({ userId })` pulled 832 rows (with their `plainText`) to walk a three-page subtree.
  const stats: SubpageStats[] = [];
  const seen = new Set<string>([rootId]);
  let frontier = [rootId];
  while (frontier.length > 0) {
    // Callback form, not `.where({ parentId: { in: frontier } })`: the shorthand sends its value
    // as a SQL literal and an operator object there matches nothing without erroring
    // (src/prisma/where-shorthand.test.ts).
    const rows: Row[] = await db.orm.public.Document
      .where((m: any) => m.parentId.in(frontier))
      .where({ userId, isDeleted: false })
      .select('id', 'title', 'parentId', 'wordCount', 'plainText')
      .all();

    frontier = [];
    for (const row of rows) {
      if (seen.has(row.id)) continue; // a cycle or a repeated child: stop rather than loop
      seen.add(row.id);
      stats.push({
        id: row.id,
        title: row.title,
        wordCount: row.wordCount ?? 0,
        plainText: row.plainText ?? '',
        blockCount: 0,
      });
      frontier.push(row.id);
    }
  }
  return stats;
}

/**
 * G138：这篇文档带不带子页（分享面板只在多页文档上给「分享适用于整个文档」那一句）。
 * 只看调用者有权的文档；自己不是所有者时，别人的子页不计入。
 */
export async function countSubpages(rootId: string): Promise<number> {
  const userId = await requireUserId();
  const access = await resolveDocumentAccess(rootId, userId);
  if (!access) return 0;

  const db = await getDb();
  // Same level-by-level walk as `getSubpageStats`: the whole-account read below it counted the
  // descendants of one root by materialising every document the user owns.
  const seen = new Set<string>([rootId]);
  let frontier = [rootId];
  while (frontier.length > 0) {
    const rows: Array<{ id: string; parentId: string | null }> = await db.orm.public.Document
      .where((m: any) => m.parentId.in(frontier))
      .where({ userId, isDeleted: false })
      .select('id', 'parentId')
      .all();

    frontier = [];
    for (const row of rows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      frontier.push(row.id);
    }
  }
  return seen.size - 1;
}

export async function getDocument(id: string): Promise<AuthorizedDocument | null> {
  const userId = await requireUserId();
  const access = await resolveDocumentAccess(id, userId);
  if (!access) return null;

  // G202：信息页的「作者」此前写死成「你」。作者是文档所有者（`Document.userId`），
  // 与公开页同一口径取 name（缺则退邮箱）；取不到就回 null，由 UI 退成占位符而不是谎报"你"。
  const db = await getDb();
  const ownerId = (access.document as { userId?: string }).userId;
  let authorName: string | null = null;
  if (ownerId) {
    const owner = await db.orm.public.User.first({ id: ownerId });
    authorName = (owner as { name?: string | null; email?: string | null } | null)?.name?.trim()
      || (owner as { email?: string | null } | null)?.email
      || null;
  }

  const merged: Record<string, unknown> = { ...access.document, role: access.role, authorName };
  return merged as unknown as AuthorizedDocument;
}

export async function getDocuments() {
  const session = await auth();
  if (!session?.user?.id) throw new Error('未授权');

  const db = await getDb();
  const docs: Array<{
    id: string;
    title: string;
    icon: string | null;
    parentId: string | null;
    folderId: string | null;
    isDeleted: boolean;
    isDailyNote: boolean;
    updatedAt: string;
    order: number;
  }> = [];

  // Projected on purpose. Without the column list the ORM selects every column of every row,
  // which for this tree means each document's `content` and `plainText`: asked of the database
  // directly, those two come to 119,517 + 11,230 bytes across the 605 rows this read returns,
  // against 42,340 bytes for every column the tree actually renders. Latency was measured and
  // discarded -- the same statement swung 130–1,302ms run to run, so only the byte count argues.
  const result = await db.orm.public.Document
    .where({ userId: session.user.id, isDeleted: false, isArchived: false, isDailyNote: false, isTemplate: false })
    .select('id', 'title', 'icon', 'parentId', 'folderId', 'isDeleted', 'isDailyNote', 'updatedAt', 'order')
    .orderBy((m: any) => m.updatedAt.desc())
    .all();

  for (const doc of result) {
    docs.push(doc as typeof docs[number]);
  }

  return docs;
}

export async function getDeletedDocuments() {
  const session = await auth();
  if (!session?.user?.id) throw new Error('未授权');

  const db = await getDb();
  const docs: Array<{
    id: string;
    title: string;
    icon: string | null;
    deletedAt: string | null;
    updatedAt: string;
    plainText: string;
  }> = [];

  // G997: the trash row's content summary is the **stored snapshot**, never re-rendered from the
  // deleted document's `content` — that is what the official card preview shows (the last state
  // the server persisted). Only the trash read carries `plainText`; the live lists still do not.
  // G20: `updatedAt` feeds the card's 已更新 line, which the official trash card prints beside
  // the 最近删除 location.
  const result = await db.orm.public.Document
    .where({ userId: session.user.id, isDeleted: true })
    .select('id', 'title', 'icon', 'deletedAt', 'updatedAt', 'plainText')
    .orderBy((m: any) => m.deletedAt.desc())
    .all();

  for (const doc of result) {
    docs.push(doc as typeof docs[number]);
  }

  return docs;
}

export async function getFavoriteDocuments() {
  const session = await auth();
  if (!session?.user?.id) throw new Error('未授权');

  const db = await getDb();
  const docs: Array<{
    id: string;
    title: string;
    icon: string | null;
    updatedAt: string;
    /** G94：收藏行自己的 id —— 重排要写 `favorite.order`，卡片的文档 id 不是这一行的主键。 */
    favoriteId: string;
  }> = [];

  const favorites = await db.orm.public.Favorite
    .where({ userId: session.user.id, deletedAt: null })
    .orderBy((m: any) => m.order.asc())
    .all();
  if (favorites.length === 0) return docs;

  // One read for every favorite instead of a `.first()` per row; the order still comes from the
  // favorite rows, so the merged list is rebuilt in that order below.
  const ids = favorites.map((fav: any) => String((fav as { documentId: string }).documentId));
  const rows = await db.orm.public.Document
    .where((m: any) => m.id.in(ids))
    .select('id', 'title', 'icon', 'updatedAt', 'isDeleted', 'isArchived')
    .all();
  const byId = new Map(
    (rows as unknown as Array<{ id: string; title: string; icon: string | null; updatedAt: string; isDeleted: boolean; isArchived: boolean }>)
      .map((doc) => [doc.id, doc]),
  );

  for (const fav of favorites) {
    const doc = byId.get(String((fav as { documentId: string }).documentId));
    if (doc && !doc.isDeleted && !doc.isArchived) {
      docs.push({
        id: doc.id,
        title: doc.title,
        icon: doc.icon,
        updatedAt: doc.updatedAt,
        favoriteId: String((fav as { id: string }).id),
      });
    }
  }

  return docs;
}

export async function getTemplates() {
  const session = await auth();
  if (!session?.user?.id) throw new Error('未授权');

  const db = await getDb();
  const docs: Array<{
    id: string;
    title: string;
    icon: string | null;
    updatedAt: string;
  }> = [];

  const result = await db.orm.public.Document
    .where({ userId: session.user.id, isTemplate: true, isDeleted: false })
    .select('id', 'title', 'icon', 'updatedAt')
    .orderBy((m: any) => m.updatedAt.desc())
    .all();

  for (const doc of result) {
    docs.push(doc as typeof docs[number]);
  }

  return docs;
}

export interface TemplateContent {
  title: string;
  content: unknown;
}

/** Body for 「从模板插入」. Scoped to the caller's own live templates so a
 *  missing, foreign, or deleted id all answer the same way. */
export async function getTemplateContent(documentId: string): Promise<TemplateContent> {
  const session = await auth();
  if (!session?.user?.id) throw new Error('未授权');

  const db = await getDb();
  const row = await db.orm.public.Document.first({
    id: documentId,
    userId: session.user.id,
    isTemplate: true,
    isDeleted: false,
  });
  if (!row) throw new Error('模板不存在');

  const template = row as { title: string; content: unknown };
  return { title: template.title, content: template.content };
}

export interface RecentDocument {
  id: string;
  title: string;
  icon: string | null;
  updatedAt: string;
  createdAt: string;
  role: string;
  plainText: string;
  lastViewedAt: string | null;
  folderId: string | null;
  parentId: string | null;
  isDailyNote: boolean;
}

/**
 * 最近文档（自有 + 别人共享给我的），`updatedAt` 倒序，支持 offset 切页——
 * 「所有文档」增量加载靠它一批批往后取，不再只给最近 8 篇。
 *
 * 本文件是 'use server'，导出函数可被客户端直调，limit/offset 不可信：
 * 与 getDocumentsPage 同口径夹紧（limit 夹到 [1, DOCUMENTS_PAGE_MAX]、NaN 退默认页大小，
 * offset 夹到 ≥0 的整数）。现有调用方 recent 50 / InfoTab 6 / TaskMoveMenu 8 都在夹紧
 * 范围内，不受影响。内部实现拆到未导出的 readRecentDocuments——getDocumentsPage 要
 * 多取一条判 hasMore（limit+1 可达 DOCUMENTS_PAGE_MAX+1），走导出层会被夹掉那条探针。
 */
export async function getRecentDocuments(limit = 20, offset = 0): Promise<RecentDocument[]> {
  const request = normalizeDocumentsPageRequest(offset, limit);
  return readRecentDocuments(request.limit, { offset: request.offset });
}

/**
 * 一页的窗口：offset（getRecentDocuments 的旧口径，调用方只取首屏几篇）或
 * 游标（「所有文档」滚动加载，锚在上一页末项，期间的编辑/插入不挤动窗口）。
 */
type RecentWindow = { offset: number } | { cursor: DocumentsCursor | null };

async function readRecentDocuments(limit: number, window: RecentWindow): Promise<RecentDocument[]> {
  const session = await auth();
  if (!session?.user?.id) throw new Error('未授权');

  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 20;
  const safeOffset =
    'offset' in window && Number.isFinite(window.offset)
      ? Math.max(0, Math.floor(window.offset))
      : 0;
  const cursor = 'cursor' in window ? window.cursor : null;

  const db = await getDb();
  type RecentDoc = RecentDocument;

  const docs: RecentDoc[] = [];

  // Documents shared with me by a collaborator grant. 先取授权数：自有侧的
  // offset 下推量取决于它（见下）。
  const grants = await db.orm.public.DocumentMember
    .where({ userId: session.user.id })
    .all();
  const sharedIds = grants.map((grant: any) => (grant as { documentId: string }).documentId);

  // 自有+共享整体排序切页，但自有侧不必每页都从头拉：
  // 共享至多 S 篇（授权数，过滤后只会更少）。
  // offset 窗口：合并序里自有第 r 篇的位置在 [r, r+S]，故窗口
  // [offset, offset+limit) 内的自有文档必在自有侧
  // [max(0, offset-S), offset+limit) 段内，只拉这一段。
  // 游标窗口：窗口内自有文档必在游标之后自有侧的前 limit+S 篇内；
  // ORM 没有 OR 谓词，拆两路取——同刻段（updatedAt = 游标时刻、id 更大）
  // 与更早段（updatedAt 更小），各取 limit+S 行，合并后 JS 再按游标过滤。
  // 两路成本都 O(limit+S)。plainText 不进切页前查询，切完页再按 id
  // 只补本页的（见函数尾）。
  const ownOffset = Math.max(0, safeOffset - sharedIds.length);
  const ownBase = () =>
    db.orm.public.Document
      .where({ userId: session.user.id, isDeleted: false, isArchived: false })
      .select('id', 'title', 'icon', 'updatedAt', 'createdAt', 'lastViewedAt', 'folderId', 'parentId', 'isDailyNote')
      // 与下方 JS 比较器同序（updatedAt 倒序、id 正序）：窗口下推后
      // 同刻文档的段界必须由同一全序决定，否则两次请求间窗口会漂移。
      .orderBy([(m: any) => m.updatedAt.desc(), (m: any) => m.id.asc()]);
  let own: unknown[];
  if ('cursor' in window && cursor) {
    // 游标时刻以规范化 ISO 串原样进谓词（codec 是 timestamptz-string、
    // encode 恒等透传，Postgres 解析串与行内值精确比对）：经 Date 中转
    // 只剩毫秒精度，同刻段 eq 命中不了带微秒的行、更早段 lt 又会把
    // 游标同毫秒内的行整段漏掉。
    const [sameStamp, earlier] = await Promise.all([
      ownBase()
        .where((m: any) => m.updatedAt.eq(cursor.updatedAt))
        .where((m: any) => m.id.gt(cursor.id))
        .limit(safeLimit + sharedIds.length)
        .all(),
      ownBase()
        .where((m: any) => m.updatedAt.lt(cursor.updatedAt))
        .limit(safeLimit + sharedIds.length)
        .all(),
    ]);
    own = [...sameStamp, ...earlier];
  } else if ('cursor' in window) {
    own = await ownBase().limit(safeLimit + sharedIds.length).all();
  } else {
    own = await ownBase()
      .offset(ownOffset)
      .limit(safeOffset + safeLimit - ownOffset)
      .all();
  }

  for (const doc of own) {
    docs.push({ ...(doc as unknown as RecentDoc), plainText: '', role: 'owner' });
  }

  if (sharedIds.length > 0) {
    // One read for every grant instead of a `.first()` per grant. The tree this sits on is small
    // (a handful of grants per account), so the `limit` stays applied to the merged list below.
    const shared = await db.orm.public.Document
      .where((m: any) => m.id.in(sharedIds))
      .select('id', 'title', 'icon', 'updatedAt', 'createdAt', 'userId', 'isDeleted', 'isArchived', 'lastViewedAt', 'folderId', 'parentId', 'isDailyNote')
      .all();

    const roleByDoc = new Map<string, string>(
      grants.map((grant: any) => [String((grant as { documentId: string }).documentId), String((grant as { role: string }).role)]),
    );
    for (const doc of shared as unknown as Array<{
      id: string; title: string; icon: string | null; updatedAt: string; createdAt: string;
      userId: string; isDeleted: boolean; isArchived: boolean; lastViewedAt: string | null;
      folderId: string | null; parentId: string | null; isDailyNote: boolean;
    }>) {
      if (doc.isDeleted || doc.isArchived) continue;
      if (doc.userId === session.user.id) continue;
      docs.push({
        id: doc.id,
        title: doc.title,
        icon: doc.icon,
        updatedAt: doc.updatedAt,
        createdAt: doc.createdAt,
        plainText: '',
        lastViewedAt: doc.lastViewedAt ?? null,
        folderId: doc.folderId ?? null,
        parentId: doc.parentId ?? null,
        role: roleByDoc.get(doc.id) ?? 'viewer',
        isDailyNote: doc.isDailyNote === true,
      });
    }
  }

  // updatedAt 相同（批量导入/同步落库）时以 id 定序，分页窗口在两次请求间才稳定；
  // 此前比较器永不返回 0，同刻文档的相对顺序全凭输入顺序。比较按真实时刻
  //（微秒）而非字典序：行上是 PG wire 格式（"2026-10-02 18:06:49.485+08"），
  // 字典序在时区偏移变化（夏令时）或小数位长短不一时与时序对不上，
  // 且必须与游标过滤共用同一序（compareDocumentsOrder）。
  docs.sort(compareDocumentsOrder);
  // offset 窗口：docs 缺自有侧 ownOffset 之前的行，窗口内元素在 docs 中的
  // 下标恰为全局序减 ownOffset（推导见上方注释）。
  // 游标窗口：只留严格排在游标之后的（共享侧全量拉回，靠这里过滤；
  // 自有侧两路查询已保证候选齐全），从头取 limit 篇。
  const page =
    'cursor' in window
      ? docs.filter((doc) => !cursor || isAfterDocumentsCursor(doc, cursor)).slice(0, safeLimit)
      : docs.slice(safeOffset - ownOffset, safeOffset - ownOffset + safeLimit);

  // plainText 只为本页补取：切页前两路查询都不带它，长文档正文不再整表进内存。
  // id 全部来自已鉴权的自有/共享行，按 id 直取不扩大可见面。
  if (page.length > 0) {
    const texts = await db.orm.public.Document
      .where((m: any) => m.id.in(page.map((doc) => doc.id)))
      .select('id', 'plainText')
      .all();
    const textById = new Map<string, string>(
      (texts as Array<{ id: string; plainText: string | null }>).map((row) => [
        row.id,
        row.plainText ?? '',
      ]),
    );
    for (const doc of page) doc.plainText = textById.get(doc.id) ?? '';
  }
  return page;
}

export interface DocumentsPage {
  documents: Array<RecentDocument & { previewSrc: string }>;
  hasMore: boolean;
  /** 下一页游标（锚在本页末项）；没有下一页时 null。 */
  nextCursor: string | null;
}

/**
 * 「所有文档」一页：首屏由页面组件在服务端取（cursor=null），之后客户端
 * 滚动/点按钮带上一页的 nextCursor 增量取。游标而非 offset：加载期间
 * 文档被编辑跳到队首或新文档插入，都不会挤动窗口漏篇。
 * 预览 URL 必须在服务端签（buildPreviewSrc 用 node:crypto），所以分页结果在这里
 * 就带上 previewSrc，客户端拿到即可直接渲染卡片。
 * cursor/limit 是客户端入参：limit 夹紧，游标形状不对当首屏处理。
 */
export async function getDocumentsPage(
  cursor: string | null = null,
  limit = DOCUMENTS_PAGE_SIZE,
): Promise<DocumentsPage> {
  const safeLimit = normalizeDocumentsPageLimit(limit);
  // 多取一条判 hasMore，免一次 count 查询。走未导出的内部实现：
  // limit 已夹到上限时 +1 探针不能再被导出层的夹紧吃掉。
  const rows = await readRecentDocuments(safeLimit + 1, {
    cursor: decodeDocumentsCursor(cursor),
  });
  const page = splitDocumentsPage(rows, safeLimit);
  return {
    documents: page.documents.map((doc) => ({ ...doc, previewSrc: buildPreviewSrc(doc) })),
    hasMore: page.hasMore,
    nextCursor: page.nextCursor,
  };
}

/** G955: the 与我共享 screen — documents a collaborator granted to me, with who granted them. */
export interface SharedWithMeDoc {
  id: string;
  title: string;
  icon: string | null;
  updatedAt: string;
  createdAt: string;
  plainText: string;
  lastViewedAt: string | null;
  shared: true;
  sharedBy: string | null;
  role: string;
}

export async function getSharedWithMeDocuments(limit = 50): Promise<SharedWithMeDoc[]> {
  const session = await auth();
  if (!session?.user?.id) throw new Error('未授权');

  const db = await getDb();
  const grants = await db.orm.public.DocumentMember
    .where({ userId: session.user.id })
    .all();

  const roleByDoc = new Map<string, string>();
  for (const grant of grants) {
    const g = grant as { documentId: string; role: string };
    roleByDoc.set(g.documentId, g.role);
  }
  const docIds = [...roleByDoc.keys()];
  if (docIds.length === 0) return [];

  const rows = (await db.orm.public.Document
    .where((m: any) => m.id.in(docIds))
    .select('id', 'title', 'icon', 'updatedAt', 'createdAt', 'userId', 'isDeleted', 'isArchived', 'plainText', 'lastViewedAt')
    .all()) as Array<{
    id: string; title: string; icon: string | null; updatedAt: string; createdAt: string;
    userId: string; isDeleted: boolean; isArchived: boolean; plainText: string | null; lastViewedAt: string | null;
  }>;

  const ownerIds = [...new Set(rows.map((row) => row.userId))];
  const owners = ownerIds.length === 0
    ? []
    : (await db.orm.public.User
      .where((m: any) => m.id.in(ownerIds))
      .select('id', 'name', 'email')
      .all()) as Array<{ id: string; name: string | null; email: string | null }>;
  const ownerById = new Map(owners.map((owner) => [owner.id, owner]));

  const docs: SharedWithMeDoc[] = [];
  for (const doc of rows) {
    if (doc.isDeleted || doc.isArchived) continue;
    if (doc.userId === session.user.id) continue;

    const owner = ownerById.get(doc.userId);
    docs.push({
      id: doc.id,
      title: doc.title,
      icon: doc.icon,
      updatedAt: doc.updatedAt,
      createdAt: doc.createdAt,
      plainText: doc.plainText ?? '',
      lastViewedAt: doc.lastViewedAt ?? null,
      shared: true,
      sharedBy: owner?.name?.trim() || owner?.email || null,
      role: roleByDoc.get(doc.id) ?? 'viewer',
    });
  }

  docs.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return docs.slice(0, limit);
}

/** G93: the archive view — archived documents, newest archive-relevant update first. */
export async function getArchivedDocuments() {
  const session = await auth();
  if (!session?.user?.id) throw new Error('未授权');

  const db = await getDb();
  const docs = await db.orm.public.Document
    .where({ userId: session.user.id, isDeleted: false, isArchived: true })
    .select('id', 'title', 'icon', 'updatedAt')
    .orderBy((m: any) => m.updatedAt.desc())
    .all();

  return docs as Array<{ id: string; title: string; icon: string | null; updatedAt: string }>;
}
