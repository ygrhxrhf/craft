// src/lib/sync-core/shared-event-source.ts
import type { EventSourceLike } from './broadcast';

/**
 * 一页签原本挂两条长驻 SSE（`/api/v1/events` + `/api/v1/notifications/stream`），
 * 每条 EventSource 占一条 HTTP 连接。HTTP/1.1 下浏览器对同一主机只有 6 条并发
 * 连接，开 3 个页签就把这一格填满，之后整个站点的页面导航都排不上队——本文实
 * 测：3 个页签后导航 /settings 超过 90 秒不落盘，curl 同一 URL 却毫秒返回。
 *
 * 这两条流的源头是同一个 poller：events 原样转发该用户的全部批次，
 * notifications/stream 只是服务端过滤了「只含 notification 表」的那些批次。
 * 所以客户端可以共用一条真连接、各自过滤，连接数从每页签 2 条降到 1 条。
 *
 * `acquireEventSource` 返回一个引用计数的 EventSourceLike 代理：第一个调用者
 * 触发真正的 EventSource，最后一个 `close()` 关闭真连接。晚到的订阅者如果在
 * 连接已经 open 之后才挂上 `onopen`，会立刻补发一次 open——`createBroadcaster`
 * 的「假死检测」依赖 open/error 的电平翻转，语义保持不变。
 */

type OpenHandler = (() => void) | null | undefined;
type MessageHandler = ((ev: { data: string }) => void) | null | undefined;

interface Subscriber {
  onopen: OpenHandler;
  onmessage: MessageHandler;
  onerror: OpenHandler;
}

interface Pool {
  users: Set<Subscriber>;
  real: EventSource | null;
  opened: boolean;
}

const REGISTRY_KEY = Symbol.for('crafty.sharedEventSources');

// 注册表必须挂 globalThis：Turbopack 会把这一模块复制进多个 chunk（sync-core 的
// broadcast 一份、NotificationBell 一份），模块级的 Map 在两条 chunk 里就是两个
// 世界——与 G1516 读侧另开一份 store 单例是同一类坑。挂到全局后，任何 chunk 里的
// acquireEventSource 指到同一个池。
const pools = ((globalThis as Record<PropertyKey, unknown>)[REGISTRY_KEY] ??= new Map<
  string,
  Pool
>()) as Map<string, Pool>;

export function acquireEventSource(url: string): EventSourceLike {
  const user: Subscriber = { onopen: null, onmessage: null, onerror: null };
  const pool: Pool = pools.get(url) ?? { users: new Set(), real: null, opened: false };
  pools.set(url, pool);

  const fanout = (kind: 'onopen' | 'onerror') => {
    for (const u of [...pool.users]) u[kind]?.();
  };
  const ensureReal = () => {
    if (pool.real) return;
    pool.real = new EventSource(url);
    pool.real.onopen = () => {
      pool.opened = true;
      fanout('onopen');
    };
    pool.real.onmessage = (ev) => {
      for (const u of [...pool.users]) u.onmessage?.({ data: ev.data });
    };
    pool.real.onerror = () => {
      pool.opened = false;
      fanout('onerror');
    };
  };

  pool.users.add(user);
  ensureReal();

  return {
    get onopen() {
      return user.onopen ?? null;
    },
    set onopen(handler) {
      user.onopen = handler;
      // 连接早已 open（比如 bell 比 sync 管理器晚挂载）也要补发一次，别让
      // 迟到的订阅者永远停在「未连接」状态。
      if (handler && pool.opened) queueMicrotask(handler);
    },
    get onmessage() {
      return user.onmessage ?? null;
    },
    set onmessage(handler) {
      user.onmessage = handler;
    },
    get onerror() {
      return user.onerror ?? null;
    },
    set onerror(handler) {
      user.onerror = handler;
    },
    close() {
      pool.users.delete(user);
      if (pool.users.size === 0) {
        pool.real?.close();
        pool.real = null;
        pool.opened = false;
        pools.delete(url);
      }
    },
  };
}
