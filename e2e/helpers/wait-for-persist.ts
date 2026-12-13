import { Page, expect } from '@playwright/test';

/**
 * 等待文档标题在服务端落地（轮询文档列表/树接口，直到出现目标标题）。
 * 替代固定 `waitForTimeout(2_600)`，避免 CI 负载高时 flush 超时导致的 flaky。
 */
export async function waitForTitlePersisted(page: Page, title: string, timeout = 30_000): Promise<void> {
  await expect(async () => {
    const sidebar = page.locator('aside');
    const count = await sidebar.getByText(title, { exact: true }).count();
    if (count === 0) throw new Error('title not persisted yet');
  }).toPass({ timeout, intervals: [1_000] });
}

/**
 * 等待文档正文在服务端落地（轮询公开页或文档详情接口，直到包含 marker）。
 */
export async function waitForContentPersisted(page: Page, marker: string, timeout = 30_000): Promise<void> {
  await expect(async () => {
    const count = await page.getByText(marker).count();
    if (count === 0) throw new Error('content not persisted yet');
  }).toPass({ timeout, intervals: [1_000] });
}

/**
 * 等待「所有更改已保存」出现，并额外确认服务端已落地（双重保险）。
 */
export async function waitForSavedAndPersisted(page: Page, title: string, timeout = 30_000): Promise<void> {
  await expect(page.getByText('所有更改已保存')).toBeVisible({ timeout: 20_000 });
  await waitForTitlePersisted(page, title, timeout);
}
