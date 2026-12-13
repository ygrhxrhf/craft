import { Page, expect, type APIRequestContext } from '@playwright/test';

/**
 * 等待文档标题在服务端落地（轮询文档列表 API，直到出现目标标题）。
 * 替代固定 `waitForTimeout(2_600)`，避免 CI 负载高时 flush 超时导致的 flaky。
 */
export async function waitForTitlePersisted(
  request: APIRequestContext,
  title: string,
  timeout = 30_000
): Promise<void> {
  await expect(async () => {
    const resp = await request.get('/api/v1/documents?limit=100');
    if (!resp.ok()) throw new Error(`documents API ${resp.status()}`);
    const data = await resp.json();
    const found = data.items?.some((d: any) => d.title === title);
    if (!found) throw new Error('title not persisted yet');
  }).toPass({ timeout, intervals: [1_000] });
}

/**
 * 等待文档正文在服务端落地（轮询文档详情 API，直到包含 marker）。
 */
export async function waitForContentPersisted(
  request: APIRequestContext,
  documentId: string,
  marker: string,
  timeout = 30_000
): Promise<void> {
  await expect(async () => {
    const resp = await request.get(`/api/v1/documents/${documentId}`);
    if (!resp.ok()) throw new Error(`document API ${resp.status()}`);
    const data = await resp.json();
    if (!data.content?.includes(marker)) throw new Error('content not persisted yet');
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
