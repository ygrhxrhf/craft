import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('@/lib/auth/auth', () => ({ auth: async () => ({ user: { id: 'u1' } }) }));
vi.mock('@/prisma/db', () => ({ getDb: vi.fn() }));

import { getDb } from '@/prisma/db';
import { getRecentDocuments } from './get';

type Row = Record<string, any>;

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
      }),
    },
  );
}

function table(rows: Row[], logQueries = false) {
  const chain = (state: {
    conds: Row[];
    preds: { field: string; in: unknown[] }[];
    select: string[] | null;
    order: { field: string; dir: number }[];
    offset: number;
    limit: number | null;
  }): any => ({
    where: (cond: Row | ((m: any) => { field: string; in: unknown[] })) =>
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
          ) && state.preds.every((pred) => pred.in.includes(row[pred.field])),
      );
      for (const { field, dir } of [...state.order].reverse()) {
        out = [...out].sort((a, b) => (a[field] < b[field] ? -dir : a[field] > b[field] ? dir : 0));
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
  const stamp = () =>
    `2027-01-${String(1 + Math.floor(rand() * 5)).padStart(2, '0')}T${String(
      Math.floor(rand() * 4),
    ).padStart(2, '0')}:00:00.000Z`;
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

  (getDb as any).mockResolvedValue({
    orm: {
      public: {
        Document: table([...own, ...shared], true),
        DocumentMember: table(grants),
      },
    },
  });

  const expected = [...own, ...shared.filter((d) => !d.isDeleted && !d.isArchived)]
    .sort((a, b) =>
      a.updatedAt !== b.updatedAt
        ? a.updatedAt < b.updatedAt
          ? 1
          : -1
        : a.id < b.id
          ? -1
          : 1,
    )
    .map((d) => d.id);
  return expected;
}

describe('readRecentDocuments 分页优化等价性', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryLog.length = 0;
  });

  it.each([42, 7, 2027])('seed %i：逐页拼回自有+共享全量合并序，plainText 本页补齐', async (seed) => {
    const expected = setup(seed);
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
