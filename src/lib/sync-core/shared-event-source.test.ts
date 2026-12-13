import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acquireEventSource } from './shared-event-source';

interface FakeEventSource {
  url: string;
  onopen: null | (() => void);
  onmessage: null | ((ev: { data: string }) => void);
  onerror: null | (() => void);
  close: ReturnType<typeof vi.fn>;
}

let created: FakeEventSource[];

class StubEventSource {
  url: string;
  onopen: null | (() => void) = null;
  onmessage: null | ((ev: { data: string }) => void) = null;
  onerror: null | (() => void) = null;
  close = vi.fn(() => {
    this.closed = true;
  }) as unknown as FakeEventSource['close'];
  closed = false;

  constructor(url: string) {
    this.url = url;
    created.push(this as unknown as FakeEventSource);
  }
}

beforeEach(() => {
  created = [];
  (globalThis as Record<string, unknown>).EventSource = StubEventSource;
});

afterEach(() => {
  delete (globalThis as Record<string, unknown>).EventSource;
});

describe('acquireEventSource（共享 SSE 连接）', () => {
  it('同 URL 的多个订阅者共用一条真连接', () => {
    const a = acquireEventSource('/api/v1/events');
    const b = acquireEventSource('/api/v1/events');
    expect(created).toHaveLength(1);
    a.close();
    expect(created[0].close).not.toHaveBeenCalled();
    b.close();
    expect(created[0].close).toHaveBeenCalledTimes(1);
  });

  it('真连接关闭后再订阅会重新开一条', () => {
    const a = acquireEventSource('/api/v1/events');
    a.close();
    const b = acquireEventSource('/api/v1/events');
    expect(created).toHaveLength(2);
    b.close();
  });

  it('消息扇出给所有订阅者；最后一个 close 之后不再有事件', () => {
    const a = acquireEventSource('/api/v1/events');
    const b = acquireEventSource('/api/v1/events');
    const seenA: string[] = [];
    const seenB: string[] = [];
    a.onmessage = (ev) => seenA.push(ev.data);
    b.onmessage = (ev) => seenB.push(ev.data);

    created[0].onmessage?.({ data: '{"t":"meta"}' });
    expect(seenA).toEqual(['{"t":"meta"}']);
    expect(seenB).toEqual(['{"t":"meta"}']);

    a.close();
    created[0].onmessage?.({ data: 'second' });
    expect(seenA).toEqual(['{"t":"meta"}']);
    expect(seenB).toEqual(['{"t":"meta"}', 'second']);
    b.close();
  });

  it('晚到的订阅者在连接已 open 时补发一次 onopen', () => {
    const a = acquireEventSource('/api/v1/events');
    created[0].onopen?.();
    const b = acquireEventSource('/api/v1/events');
    const opens: string[] = [];
    b.onopen = () => opens.push('open');
    // set onopen 的补发走 microtask，等一轮事件循环。
    return Promise.resolve().then(() => {
      expect(opens).toEqual(['open']);
      b.close();
      a.close();
    });
  });

  it('onerror 电平翻转照常扇出（broadcast 假死检测依赖）', () => {
    const a = acquireEventSource('/api/v1/events');
    const errors: string[] = [];
    a.onerror = () => errors.push('err');
    created[0].onerror?.();
    expect(errors).toEqual(['err']);
    a.close();
  });
});
