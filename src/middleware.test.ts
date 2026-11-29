import { describe, expect, it, vi } from 'vitest';

// middleware 默认导出包在 next-auth 的 auth() 里，vitest 里加载 next-auth 会去
// import 'next/server'（next-auth/lib/env.js 的写法在 vitest 解析不了）。这里只测
// 放行名单，把 auth() 换成透传即可。
vi.mock('@/lib/auth/auth', () => ({ auth: (handler: unknown) => handler }));

import { isPublicRoute } from './middleware';

/**
 * publicRoutes 的回归测试。xsxz 联动端点（/api/v1/*）走 Bearer 令牌、没有会话
 * cookie，靠 middleware 放行后路由内 verifyMcpToken 鉴权。这里漏一行，对应的
 * 端点就会被静默重定向到 /login——路由级单测直接调 handler，测不出这种回归
 * （xsxz 拉稿子那次就是这么漏的），所以放行名单必须被测试钉住。
 */
describe('isPublicRoute', () => {
  it('xsxz 联动的三个 Bearer 端点都放行', () => {
    expect(isPublicRoute('/api/mcp')).toBe(true);
    expect(isPublicRoute('/api/v1/import/markdown')).toBe(true);
    expect(isPublicRoute('/api/v1/documents/doc_1/markdown')).toBe(true);
  });

  it('放行是前缀匹配：/api/v1/documents/ 覆盖任意文档 id', () => {
    expect(isPublicRoute('/api/v1/documents/')).toBe(true);
    expect(isPublicRoute('/api/v1/documents/480b400f-c2d5-4ed3-9f12-50cd853a6712/markdown')).toBe(true);
  });

  it('登录页和分享链接放行', () => {
    expect(isPublicRoute('/login')).toBe(true);
    expect(isPublicRoute('/register')).toBe(true);
    expect(isPublicRoute('/s/abc123')).toBe(true);
    expect(isPublicRoute('/w/token')).toBe(true);
  });

  it('其余页面和 API 仍要求会话（含长得像的前缀）', () => {
    expect(isPublicRoute('/api/v1/documents')).toBe(false);
    expect(isPublicRoute('/api/v1/other')).toBe(false);
    expect(isPublicRoute('/api/v2/import/markdown')).toBe(false);
    expect(isPublicRoute('/documents/doc_1')).toBe(false);
    expect(isPublicRoute('/settings')).toBe(false);
  });
});
