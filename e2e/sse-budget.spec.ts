import { expect, test, type Page } from '@playwright/test';

/**
 * 一页签长驻 SSE 的连接预算：稳态只允许一条 `/api/v1/events` 真连接，
 * 且不再向 `/api/v1/notifications/stream` 另开一条。
 *
 * 背景：每个页签曾经挂 2 条长驻 EventSource（events + notifications/stream），
 * HTTP/1.1 下浏览器对同一主机只有 6 条并发连接——3 个页签就填满这一格，之后
 * 整站的页面导航都排不上队（本机复现：3 页签后 /settings 90s 不落盘）。
 * 现在两路客户端各自过滤、共用一条真连接（`shared-event-source.ts`）。
 *
 * dev 下 StrictMode 会把 effect 先挂后卸再挂，所以断言「结束时仍活跃的数量」，
 * 不断言构造函数被调了几次；代理包装是为了让断言看见引用计数池做的间接 close
 * （真连接由池关闭，绕过对 EventSource 实例本身的引用）。
 */
const email = 'craft-test@example.com';
const password = 'test1234';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', password);
  await page.click('button[type="submit"]');
  await expect(page).toHaveURL(/\/documents/, { timeout: 30_000 });
}

test('one shared SSE connection per tab', async ({ page }) => {
  await page.addInitScript(() => {
    const real = window.EventSource;
    const created: { url: string; closed: boolean }[] = [];
    const Patched = function (url: string, opts?: EventSourceInit) {
      const es: EventSource = new real(url, opts);
      const entry = { url: String(url), closed: false };
      created.push(entry);
      const proxy = {
        get url() { return es.url; },
        get readyState() { return es.readyState; },
        get onopen() { return es.onopen; },
        set onopen(h) { es.onopen = h; },
        get onmessage() { return es.onmessage; },
        set onmessage(h) { es.onmessage = h; },
        get onerror() { return es.onerror; },
        set onerror(h) { es.onerror = h; },
        close: () => {
          entry.closed = true;
          es.close();
        },
      } as unknown as EventSource;
      return proxy;
    } as unknown as typeof EventSource;
    Patched.prototype = real.prototype;
    window.EventSource = Patched;
    (window as unknown as { __esReport: () => { activeByKind: Record<string, number> } }).__esReport =
      () => {
        const active = created.filter((e) => !e.closed);
        return {
          activeByKind: {
            events: active.filter((e) => e.url.includes('/api/v1/events')).length,
            notifications: active.filter((e) => e.url.includes('/api/v1/notifications/stream')).length,
          },
        };
      };
  });

  await login(page);
  // 等 boot 完成并越过 StrictMode 的挂载/卸载/再挂载与重连窗口。
  await page.waitForTimeout(12_000);
  const report = await page.evaluate(() => {
    const w = window as unknown as { __esReport: () => { activeByKind: Record<string, number> } };
    return w.__esReport();
  });
  expect(report.activeByKind.notifications).toBe(0);
  expect(report.activeByKind.events).toBe(1);
});
