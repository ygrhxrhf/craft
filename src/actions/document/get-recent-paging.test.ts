import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('@/lib/auth/auth', () => ({ auth: async () => ({ user: { id: 'u1' } }) }));
vi.mock('@/prisma/db', () => ({ getDb: vi.fn() }));

import { getDb } from '@/prisma/db';
import { getDocumentsPage, getRecentDocuments } from './get';

type Row = Record<string, any>;

/**
 * 真库语义的时刻解析（测试侧独立实现）：行上 updatedAt 是 PG wire 格式
 * "2026-10-02 18:06:49.485+08"（微秒精度、去尾零），谓词值是 ISO 串，
 * 数据库按真实时刻精确比对；Date 入参经驱动序列化只剩毫秒。
 * 此前 mock 全用 ISO .000Z + 字符串比对，真库才暴露的格式/精度问题全被掩盖。
 */
function instantMicros(value: unknown): number {
  if (value instanceof Date) return value.getTime() * 1_000;
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(
    String(value),
  );
  if (!m) throw new Error(`mock 无法解析时刻: ${String(value)}`);
  const [, y, mo, d, h, mi, s, frac, zone] = m;
  let offsetMicros = 0;
  if (zone !== 'Z') {
    const digits = zone!.slice(1).replace(':', '').padEnd(4, '0');
    const sign = zone!.startsWith('-') ? -1 : 1;
    offsetMicros =
      sign * (Number(digits.slice(0, 2)) * 3_600_000_000 + Number(digits.slice(2, 4)) * 60_000_000);
  }
  // 测试日期的 epoch 微秒远在 Number 安全整数内。
  return (
    Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)) * 1_000 +
    Number((frac ?? '').padEnd(6, '0')) -
    offsetMicros
  );
}

/** 记录每次 Document 查询的形状，断言切页前不拉 plainText、自有侧 offset 已下推。 */
const queryLog: { select: string[]; offset: number; limit: number | null }[] = [];

function fieldProxy() {
  return new Proxy(
    {},
    {
      get: (_t, field: string) => ({
        asc: () => ({ field, dir: 1 }),
        desc: () => ({ field, dir: -1 }),
        in: (values: unknown[]) => ({ field, in: values }),
        eq: (value: unknown) => ({ field, op: 'eq', value }),
        gt: (value: unknown) => ({ field, op: 'gt', value }),
        lt: (value: unknown) => ({ field, op: 'lt', value }),
      }),
    },
  );
}

function table(rows: Row[], logQueries = false) {
  const chain = (state: {
    conds: Row[];
    preds: { field: string; in?: unknown[]; op?: string; value?: unknown }[];
    select: string[] | null;
    order: { field: string; dir: number }[];
    offset: number;
    limit: number | null;
  }): any => ({
    where: (cond: Row | ((m: any) => any)) =>
      typeof cond === 'function'
        ? chain({ ...state, preds: [...state.preds, cond(fieldProxy())] })
        : chain({ ...state, conds: [...state.conds, cond] }),
    select: (...cols: string[]) => chain({ ...state, select: cols }),
    orderBy: (spec: any) =>
      chain({
        ...state,
        order: (Array.isArray(spec) ? spec : [spec]).map((fn: any) => fn(fieldProxy())),
      }),
    offset: (n: number) => chain({ ...state, offset: n }),
    limit: (n: number) => chain({ ...state, limit: n }),
    all: async () => {
      if (logQueries) {
        queryLog.push({ select: state.select ?? [], offset: state.offset, limit: state.limit });
      }
      let out = rows.filter(
        (row) =>
          state.conds.every((cond) =>
            Object.entries(cond).every(([k, v]) => row[k] === v),
          ) &&
          state.preds.every((pred) => {
            if (pred.in) return pred.in.includes(row[pred.field]);
            // updatedAt 谓词按真实时刻精确比对（真库 eq 同刻段靠微秒命中）；
            // 其余字段（id）按字符串。
            if (pred.field === 'updatedAt') {
              const got = instantMicros(row[pred.field]);
              const want = instantMicros(pred.value);
              if (pred.op === 'eq') return got === want;
              if (pred.op === 'gt') return got > want;
              if (pred.op === 'lt') return got < want;
              return true;
            }
            const got = row[pred.field];
            if (pred.op === 'eq') return got === pred.value;
            if (pred.op === 'gt') return got > (pred.value as string);
            if (pred.op === 'lt') return got < (pred.value as string);
            return true;
          }),
      );
      for (const { field, dir } of [...state.order].reverse()) {
        out = [...out].sort((a, b) => {
          if (field === 'updatedAt') {
            const am = instantMicros(a[field]);
            const bm = instantMicros(b[field]);
            return am < bm ? -dir : am > bm ? dir : 0;
          }
          return a[field] < b[field] ? -dir : a[field] > b[field] ? dir : 0;
        });
      }
      if (state.offset) out = out.slice(state.offset);
      if (state.limit !== null) out = out.slice(0, state.limit);
      if (state.select) {
        out = out.map((row) =>
          Object.fromEntries(state.select!.map((col) => [col, row[col] ?? null])),
        );
      }
      return out;
    },
  });
  return chain({ conds: [], preds: [], select: null, order: [], offset: 0, limit: null });
}

/** 确定性伪随机，避免 flaky 又覆盖 updatedAt 并列与共享交错。 */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

function setup(seed = 42) {
  const rand = seeded(seed);
  // 真库 wire 格式的时刻池：少量不同时刻制造大量并列（同刻段 eq 靠它），
  // 且含同毫秒不同微秒（.1234/.123456/.123999）与整秒，游标精度不够就会漏/重。
  const instants = [
    '2027-01-05 12:00:00.123999+08',
    '2027-01-05 12:00:00.123456+08',
    '2027-01-05 12:00:00.1234+08',
    '2027-01-05 12:00:00+08',
    '2027-01-05 08:00:00.485+08',
    '2027-01-04 20:00:00.000001+08',
    '2027-01-04 20:00:00+08',
    '2027-01-03 09:30:00.5+08',
    '2027-01-03 09:30:00.45+08',
    '2027-01-02 18:06:49.485+08',
    '2027-01-01 00:00:00.999999+08',
    '2027-01-01 00:00:00+08',
  ];
  const stamp = () => instants[Math.floor(rand() * instants.length)]!;
  const base = (id: string, userId: string): Row => ({
    id,
    title: id,
    icon: null,
    userId,
    isDeleted: false,
    isArchived: false,
    plainText: `正文 ${id}`,
    lastViewedAt: null,
    folderId: null,
    parentId: null,
    isDailyNote: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: stamp(),
  });
  const own = Array.from({ length: 120 }, (_, i) => base(`own-${String(i).padStart(3, '0')}`, 'u1'));
  const shared = Array.from({ length: 7 }, (_, i) => base(`shared-${i}`, 'other'));
  shared[5]!.isDeleted = true;
  shared[6]!.isArchived = true;
  const grants = shared.map((doc) => ({ documentId: doc.id, userId: 'u1', role: 'editor' }));
  // 自有文档也带一枚授权行：共享分支应跳过它，但它仍计入 offset 下推的上界。
  grants.push({ documentId: own[0]!.id, userId: 'u1', role: 'owner' });

  const allRows = [...own, ...shared];
  (getDb as any).mockResolvedValue({
    orm: {
      public: {
        Document: table(allRows, true),
        DocumentMember: table(grants),
      },
    },
  });

  const expected = [...own, ...shared.filter((d) => !d.isDeleted && !d.isArchived)]
    .sort((a, b) => {
      const am = instantMicros(a.updatedAt);
      const bm = instantMicros(b.updatedAt);
      if (am !== bm) return am < bm ? 1 : -1;
      return a.id < b.id ? -1 : 1;
    })
    .map((d) => d.id);
  return { expected, own, shared, allRows };
}

describe('readRecentDocuments 分页优化等价性', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryLog.length = 0;
  });

  it.each([42, 7, 2027])('seed %i：逐页拼回自有+共享全量合并序，plainText 本页补齐', async (seed) => {
    const { expected } = setup(seed);
    const pageSize = 7;
    const got: string[] = [];
    for (let offset = 0; offset < expected.length + pageSize; offset += pageSize) {
      const page = await getRecentDocuments(pageSize, offset);
      for (const doc of page) {
        expect(doc.plainText).toBe(`正文 ${doc.id}`);
      }
      got.push(...page.map((d) => d.id));
      if (page.length < pageSize) break;
    }
    expect(got).toEqual(expected);
  });

  it('深分页时自有侧 offset 下推、行数有界，切页前查询不带 plainText', async () => {
    setup();
    await getRecentDocuments(7, 70);
    // 三次 Document 查询：自有段、共享、切页后 plainText 补取。
    expect(queryLog).toHaveLength(3);
    const [ownQuery, sharedQuery, textQuery] = queryLog as [
      (typeof queryLog)[number],
      (typeof queryLog)[number],
      (typeof queryLog)[number],
    ];
    // 授权 8 枚 → ownOffset = 70-8，取 limit+8 行，而不是从头拉 77 行。
    expect(ownQuery.offset).toBe(62);
    expect(ownQuery.limit).toBe(15);
    expect(ownQuery.select).not.toContain('plainText');
    expect(sharedQuery.select).not.toContain('plainText');
    expect(textQuery.select).toEqual(['id', 'plainText']);
  });
});

describe('游标分页（getDocumentsPage）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryLog.length = 0;
  });

  it.each([42, 7, 2027])('seed %i：游标逐页拼回全量合并序，无漏无重', async (seed) => {
    const { expected } = setup(seed);
    const got: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 100; guard++) {
      const page = await getDocumentsPage(cursor, 7);
      got.push(...page.documents.map((d) => d.id));
      if (!page.hasMore) {
        expect(page.nextCursor).toBeNull();
        break;
      }
      cursor = page.nextCursor;
      expect(cursor).toBeTruthy();
    }
    expect(got).toEqual(expected);
  });

  it('真库同形回归：3 篇每页 2 篇，游标第二页只剩第 3 篇（不重复首屏）', async () => {
    // PR #17 quality 真库失败原形：updatedAt 是 PG wire 格式时，旧游标
    // 编码原样拼串、解码只认 ISO，第二页被当首屏重取，返回首屏 2 篇。
    const base = (id: string, updatedAt: string): Row => ({
      id,
      title: id,
      icon: null,
      userId: 'u1',
      isDeleted: false,
      isArchived: false,
      plainText: `正文 ${id}`,
      lastViewedAt: null,
      folderId: null,
      parentId: null,
      isDailyNote: false,
      createdAt: '2026-12-01 00:00:00+08',
      updatedAt,
    });
    const rows = [
      base('doc-a', '2027-01-02 14:00:00.123999+08'),
      base('doc-b', '2027-01-02 14:00:00.123456+08'),
      base('doc-c', '2027-01-02 14:00:00.1234+08'),
    ];
    vi.mocked(getDb).mockResolvedValue({
      orm: { public: { Document: table(rows), DocumentMember: table([]) } },
    });

    const first = await getDocumentsPage(null, 2);
    expect(first.documents.map((d) => d.id)).toEqual(['doc-a', 'doc-b']);
    expect(first.hasMore).toBe(true);
    const second = await getDocumentsPage(first.nextCursor, 2);
    expect(second.documents.map((d) => d.id)).toEqual(['doc-c']);
    expect(second.hasMore).toBe(false);
    expect(second.nextCursor).toBeNull();
  });

  it('分页期间有文档被编辑跳到队首、新文档插入：后续页不漏不重', async () => {
    const { expected, own, allRows } = setup(42);
    const first = await getDocumentsPage(null, 7);
    const firstIds = first.documents.map((d) => d.id);
    expect(firstIds).toEqual(expected.slice(0, 7));

    // 还没加载到的一篇被编辑（updatedAt 变最新、跳到队首），另插入一篇新文档。
    // offset 窗口会被顶动漏掉一篇；游标锚在首屏末项，后续页应恰好补齐其余旧文档。
    const notYetLoaded = expected.find((id) => !firstIds.includes(id) && id.startsWith('own-'))!;
    const edited = own.find((d) => d.id === notYetLoaded)!;
    edited.updatedAt = '2027-02-01 00:00:00.123456+08';
    allRows.push({
      ...edited,
      id: 'own-new',
      title: 'own-new',
      plainText: '正文 own-new',
      updatedAt: '2027-02-02 00:00:00+08',
    });

    const got = [...firstIds];
    let cursor = first.nextCursor;
    for (let guard = 0; guard < 100 && cursor; guard++) {
      const page = await getDocumentsPage(cursor, 7);
      got.push(...page.documents.map((d) => d.id));
      cursor = page.nextCursor;
    }
    // 被编辑跳走的那篇与新文档都在游标之前，不进后续页（刷新回首屏可见）；
    // 其余旧文档一篇不漏、一篇不重。
    expect(got).toEqual(expected.filter((id) => id !== notYetLoaded));
    expect(new Set(got).size).toBe(got.length);
  });
});
