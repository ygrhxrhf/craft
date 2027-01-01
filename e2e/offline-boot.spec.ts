import { expect, test, type Page } from '@playwright/test';

/**
 * 离线冷启动：断网重开应当拿到缓存的应用壳，而不是 `offline.html`。
 *
 * 这条回路有四段，缺一段就只剩静态离线页：
 *   1. 登录后的入口 HTML 进缓存（导航分支 / 预热消息）
 *   2. 首屏引用的 `/_next/static/*` 也在缓存里（否则 HTML 在、JS 不在）
 *   3. 服务端会话随 HTML 下发（否则 hydrate 后 SyncBoot 把状态当未登录）
 *   4. 离线回退顺序是精确 URL → 应用壳 → offline.html
 *
 * ☆ 只在**生产构建**上跑：`next dev` 的文档加载在断网时脚本都到齐、内联 flight 也执行了，
 *   但 Turbopack 的客户端运行时不会挂载 React（dev overlay/HMR 那条线依赖 dev server）。
 *   生产构建实测 `reactAttached: true`，命令面板可打开。桌面壳跑的正是生产构建。
 *
 * 跑法：
 *   NEXT_PUBLIC_APP_URL=http://localhost:3000 \
 *   NEXT_PUBLIC_COLLAB_URL=ws://localhost:3001 \
 *   NEXT_PUBLIC_TLDRAW_SYNC_URL=ws://localhost:3002 npm run build
 *   npm run start            # 另一个终端
 *   OFFLINE_E2E_PROD=1 npx playwright test e2e/offline-boot.spec.ts --project=desktop
 *
 * 注意 `.env.production` 里是占位域名；不覆盖会把协作地址烘进产物，整页加载的保存回路会失效。
 */
const email = 'craft-test@example.com';
const password = 'test1234';

async function signIn(page: Page) {
  await page.goto('/login');
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', password);
  await page.click('button[type="submit"]');
  await expect(page).toHaveURL(/\/documents/, { timeout: 30_000 });
}

/** 命令面板只由 hydration 后挂上的处理器打开，是客户端是否真的跑起来的判据。 */
async function expectClientAlive(page: Page) {
  await page.getByTestId('app-topbar-search').click();
  await expect(page.getByPlaceholder('打开')).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('Escape');
  await expect(page.getByPlaceholder('打开')).toHaveCount(0);
}

async function snapshot(page: Page) {
  return page.evaluate(async () => {
    const cacheNames = await caches.keys();
    const cachedUrls = new Set<string>();
    const entries: Record<string, string[]> = {};
    for (const name of cacheNames) {
      const cache = await caches.open(name);
      const keys = await cache.keys();
      entries[name] = keys.map((request) => new URL(request.url).pathname);
      for (const request of keys) cachedUrls.add(request.url);
    }
    const scripts = Array.from(document.scripts)
      .map((script) => script.src)
      .filter(Boolean);
    return {
      online: navigator.onLine,
      controller: Boolean(navigator.serviceWorker.controller),
      warmer: document.documentElement.dataset.shellWarmer ?? null,
      warmed: document.documentElement.dataset.shellWarmed ?? null,
      // React 在 hydrate 后会给 DOM 节点挂 __reactProps$ / __reactFiber$。
      reactAttached: (() => {
        const node = document.querySelector('[data-testid="app-topbar-search"]');
        return node ? Object.keys(node).some((key) => key.startsWith('__react')) : false;
      })(),
      scripts: scripts.map((src) => ({ src, cached: cachedUrls.has(src) })),
      entries,
    };
  });
}

test.skip(process.env.OFFLINE_E2E_PROD !== '1', '离线冷启动只在生产构建上验证；见文件头的跑法');

test('断网重开由缓存的应用壳启动，并完成 hydration', async ({ page, context }) => {
  page.on('pageerror', (err) => console.log('[page error]', err.message));
  page.on('response', (response) => {
    if (response.status() >= 400) console.log('[bad-response]', response.status(), response.url());
  });

  await signIn(page);
  await page.goto('/documents');
  await expect(page.getByRole('heading', { name: '所有文档' })).toBeVisible();

  // 先做一次在线整页加载：确认"文档加载路径"本身能 hydrate，同时让 SW 把这次加载
  // 动态请求的 chunk 一并收进缓存（登录后的第一次进入是客户端路由，不经过导航分支）。
  await page.reload();
  await expect(page.getByRole('heading', { name: '所有文档' })).toBeVisible();
  await expectClientAlive(page);

  // 预热回执 + SW 接管本文档（未接管时 reload 不会经过 fetch 处理器）。
  try {
    await page.waitForSelector('html[data-shell-warmed="1"]', { timeout: 30_000 });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 30_000 });
  } catch (err) {
    console.log('OFFLINE-WARM-DIAG', JSON.stringify(await snapshot(page), null, 2));
    throw err;
  }

  await context.setOffline(true);
  await page.reload();

  await expect(page.getByRole('heading', { name: '所有文档' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('当前处于离线状态')).toHaveCount(0);
  try {
    await expectClientAlive(page);
  } catch (err) {
    console.log('OFFLINE-BOOT-DIAG', JSON.stringify(await snapshot(page), null, 2));
    throw err;
  }

  await context.setOffline(false);
});