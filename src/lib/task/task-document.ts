/**
 * 任务行 → 文档正文 `taskItem` 节点的回写（勾选/取消/提醒）。
 *
 * 正文 attrs 是这些字段的唯一真源（见 `syncDocumentTasks`）：只改任务列的话，
 * 下一次正文保存会按正文旧值把列改回去。原先这段住在 `src/actions/task/task.ts`
 * 里，但那个文件是 `'use server'`——导出即变 Server Action，同步路由没法复用；
 * 任务页主写入路径走 `/api/v1/sync` 通用 upsert（不经 `setTaskSchedule`），
 * 路由侧也要在同一事务里回填，故抽到 lib 两边共用同一份。
 */
export type TaskNodeAttrs = {
  checked?: boolean;
  cancelled?: boolean;
  cancelledAt?: string | null;
  remindAt?: string | null;
  reminderCompletedAt?: string | null;
};

export function updateTaskNode(content: unknown, blockId: string, attrs: TaskNodeAttrs): unknown {
  const next = JSON.parse(JSON.stringify(content));
  let updated = false;
  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'taskItem' && node.attrs?.taskId === blockId) {
      // 值没变就不算更新：回填提醒那一路每次改排期都会走到这里，
      // 无条件重写正文会让文档 updatedAt 无谓抖动。
      const changed = Object.entries(attrs).some(
        ([key, value]) => (node.attrs?.[key] ?? null) !== (value ?? null),
      );
      if (changed) {
        node.attrs = { ...node.attrs, ...attrs };
        updated = true;
      }
      return;
    }
    if (Array.isArray(node.content)) node.content.forEach(walk);
  };
  walk(next);
  return updated ? next : content;
}

/**
 * `db` 可以是事务作用域（同步路由传 tx scope，与批量写同生共死）。
 * `preloaded` 是调用方已经读到的文档行（路由侧鉴权时读过一次），
 * 传了就不再回读整行 content。
 */
export async function syncTaskToDocument(
  db: any,
  task: { documentId?: string | null; blockId?: string | null },
  attrs: TaskNodeAttrs,
  preloaded?: any,
) {
  if (!task.documentId || !task.blockId) return;
  const document = preloaded ?? (await db.orm.public.Document.first({ id: task.documentId }));
  if (!document || !(document as any).content) return;
  const content = updateTaskNode((document as any).content, task.blockId, attrs);
  if (content !== (document as any).content) {
    await db.orm.public.Document.where({ id: task.documentId }).update({ content });
  }
}
