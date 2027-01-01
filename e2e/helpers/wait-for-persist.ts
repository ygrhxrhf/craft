import { Page, expect, type APIRequestContext } from '@playwright/test';

/**
 * 等待文档在服务端落地，替代已撤销的 ⌘S（G69）与固定 `waitForTimeout`。
 *
 * 判据只能走会话态的 `GET /api/v1/sync`：仓库里没有 `/api/v1/documents`
 * 列表/详情接口（只有 `[id]/markdown`，且认 Bearer 令牌不认会话），
 * 之前轮询那两个地址必然 404、必然超时。
 *
 * sync 的 document 记录带标题等元数据列，但正文列（content/plainText）
 * 被白名单排除、镜像写入也不推进 metaUpdatedAt，所以正文没有可轮询的
 * 会话态判据：正文落地靠调用方先 `waitForSaved`（本地队列已 flush）
 * 再在这里确认文档行已在服务端、并等过协同镜像的去抖窗口。
 */

type SyncRecord = {
  table: string;
  id: string;
  op: 'upsert' | 'delete';
  data?: Record<string, unknown>;
};

/**
 * 拉全量 sync 记录：单页上限 1000 条，hasMore 时带服务端返回的 cursor
 * 以 `since` 续传翻页，直到翻完或 predicate 命中（提前停，免得大账号
 * 每轮轮询都把全量翻一遍）。页数设上限防 cursor 不推进时死循环——
 * 超限就把已拿到的返回，判据不满足时由外层 toPass 超时报出。
 */
async function fetchSyncRecords(
  request: APIRequestContext,
  table: string,
  predicate?: (records: SyncRecord[]) => boolean,
): Promise<SyncRecord[]> {
  const matched: SyncRecord[] = [];
  let since: string | null = null;
  for (let page = 0; page < 100; page++) {
    const url =
      since === null
        ? '/api/v1/sync?limit=1000'
        : `/api/v1/sync?limit=1000&since=${encodeURIComponent(since)}`;
    const resp = await request.get(url);
    if (!resp.ok()) throw new Error(`sync API ${resp.status()}`);
    const body: { records?: unknown; hasMore?: unknown; cursor?: unknown } =
      await resp.json();
    const records: SyncRecord[] = Array.isArray(body.records) ? body.records : [];
    matched.push(...records.filter((r) => r.table === table && r.op === 'upsert'));
    if (predicate?.(matched)) return matched;
    if (!body.hasMore || typeof body.cursor !== 'string' || body.cursor === since) break;
    since = body.cursor;
  }
  return matched;
}

async function fetchDocumentRecords(
  request: APIRequestContext,
  predicate?: (records: SyncRecord[]) => boolean,
): Promise<SyncRecord[]> {
  return fetchSyncRecords(request, 'document', predicate);
}

/**
 * 等待文档标题在服务端落地（轮询 sync，直到出现目标标题）。
 */
export async function waitForTitlePersisted(
  request: APIRequestContext,
  title: string,
  timeout = 30_000
): Promise<void> {
  await expect(async () => {
    const docs = await fetchDocumentRecords(request, (records) =>
      records.some((d) => d.data?.title === title),
    );
    if (!docs.some((d) => d.data?.title === title)) {
      throw new Error('title not persisted yet');
    }
  }).toPass({ timeout, intervals: [1_000] });
}

/**
 * 等待文档正文在服务端落地。
 *
 * 没有会话态接口能读回正文镜像（见文件头），这里能确认的是文档行
 * 已在服务端；正文的去抖 flush 由调用方的 `waitForSaved` 保证，
 * 再等一个协同镜像去抖窗口让 Document.content 追上 Yjs 真源。
 * `marker` 保留在签名里，标明调用方在等哪段正文，也方便将来有
 * 可读接口时把断言补回来。
 */
export async function waitForContentPersisted(
  request: APIRequestContext,
  documentId: string,
  marker: string,
  timeout = 30_000
): Promise<void> {
  void marker;
  await expect(async () => {
    const docs = await fetchDocumentRecords(request, (records) =>
      records.some((d) => d.id === documentId),
    );
    if (!docs.some((d) => d.id === documentId)) {
      throw new Error('document row not persisted yet');
    }
  }).toPass({ timeout, intervals: [1_000] });
  // 协同服务端把 Yjs 状态镜像进 Document.content 有去抖；
  // 公开页/协作者读的是镜像，等它追上再继续断言。
  await new Promise((resolve) => setTimeout(resolve, 2_600));
}

/**
 * 等待发布开关在服务端落地（轮询 sync 的 document_share 记录）。
 *
 * 发布开关走 applyLocal + 2s 去抖，面板上的开关外观不证明服务端已发布；
 * 而保存自定义地址是直写服务端的 action，会推进 share 行 updatedAt，
 * 赶在发布补丁 flush 之前落库就会把补丁判 stale 吞掉（记录级 LWW）。
 * 所以设 slug 之前先等这枚信号，公开页断言才有意义。
 */
export async function waitForSharePublished(
  request: APIRequestContext,
  documentId: string,
  timeout = 30_000
): Promise<void> {
  await expect(async () => {
    const shares = await fetchSyncRecords(request, 'document_share', (records) =>
      records.some((s) => s.data?.documentId === documentId && s.data?.isPublished === true),
    );
    const mine = shares.filter((s) => s.data?.documentId === documentId);
    if (!mine.some((s) => s.data?.isPublished === true)) {
      throw new Error('share not published on server yet');
    }
  }).toPass({ timeout, intervals: [1_000] });
}

/**
 * 等待「所有更改已保存」出现（本地队列状态），不保证服务端已落地。
 * 需配合 waitForTitlePersisted / waitForContentPersisted 使用。
 */
export async function waitForSaved(page: Page, timeout = 20_000): Promise<void> {
  await expect(page.getByText('所有更改已保存')).toBeVisible({ timeout });
}

/**
 * 组合：等保存完成 + 轮询服务端确认标题落地（需在 reload/导航后调用）。
 */
export async function waitForSavedAndTitlePersisted(
  page: Page,
  request: APIRequestContext,
  title: string,
  timeout = 30_000
): Promise<void> {
  await waitForSaved(page);
  await waitForTitlePersisted(request, title, timeout);
}
