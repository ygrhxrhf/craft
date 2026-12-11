// src/lib/sync-core/broadcast.ts
import { acquireEventSource } from './shared-event-source';

export interface EventSourceLike {
  close(): void;
  onopen: null | (() => void);
  onmessage: null | ((ev: { data: string }) => void);
  onerror: null | (() => void);
}

export interface Broadcaster {
  start(): void;
  stop(): void;
  isLive(): boolean;
}

export function createBroadcaster(opts: {
  onMeta: () => void;
  onLiveChange?: (live: boolean) => void;  // R-13：SSE 连接状态转换（每次转换只通知一次）
  pollMs?: number;      // 30_000（spec）
  debounceMs?: number;  // 500（spec）
  eventSourceFactory?: () => EventSourceLike;
}): Broadcaster {
  const pollMs = opts.pollMs ?? 30_000;
  const debounceMs = opts.debounceMs ?? 500;
  // 缺省走共享连接池：一页签一条真连接，NotificationBell 的那份订阅同路合并，
  // HTTP/1.1 的 6 连接上限才撑得起多个页签（见 shared-event-source.ts 顶注）。
  const factory =
    opts.eventSourceFactory ??
    (() => acquireEventSource('/api/v1/events') as unknown as EventSourceLike);

  let es: EventSourceLike | null = null;
  let live = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  const trigger = () => {
    if (debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      opts.onMeta();
    }, debounceMs);
  };
  const startPolling = () => {
    if (pollTimer) return;
    pollTimer = setInterval(() => opts.onMeta(), pollMs);
  };
  const stopPolling = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };
  const connect = () => {
    es = factory();
    es.onopen = () => {
      // 仅在 false → true 转换时通知（重复 open 不重复通知）
      if (!live) {
        live = true;
        opts.onLiveChange?.(true);
      }
      stopPolling();
    };
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg?.t === 'meta') trigger();
      } catch {
        /* 心跳/坏帧忽略 */
      }
    };
    es.onerror = () => {
      // 仅在 true → false 转换时通知（EventSource 会连续报错，不重复通知）
      if (live) {
        live = false;
        opts.onLiveChange?.(false);
      }
      startPolling();
    };
  };

  return {
    start: connect,
    stop() {
      es?.close();
      es = null;
      stopPolling();
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
    },
    isLive: () => live,
  };
}
