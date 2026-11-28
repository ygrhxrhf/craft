<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## 评审与合并（2026-11-29 定）

- **谁在评**：Greptile（`greptile-apps` GitHub App）自动评审本仓库，推一次 commit 就触发；Capy 侧的自动评审对本仓库关闭。`chatgpt-codex-connector[bot]` 的留言不作为门。
- **门是什么**：`main` 受分支保护，必需检查 = `quality` + `e2e` + `Greptile Review` + `hold-labels`；没有设置必需批准，即不要求人工批准。
- **置信度口径**：Greptile 的 `Required confidence to pass` 设为 4（4/5 即可过检查），但它的自动批准只认干净的 5/5 —— 4/5 的 PR 能合、却没有批准记录，这是有意保留的差距。
- **想让人过目**：给 PR 打 `manual-review` 或 `do-not-merge` 标签，**同时取消已挂的自动合并**（`gh pr merge --disable-auto`）。两步缺一不可：Greptile 只会因为标签放弃自动批准，而标签本身既不阻止合并、也不会撤销已经挂上的 auto-merge（当前没有设置必需批准，检查全绿就能合）。这个硬门由 `.github/workflows/hold-labels.yml` 实现：检查名 `hold-labels` 是分支保护的必需项，带标签时它直接失败，合并被真正挡住；去掉标签后它会自动重跑并通过。注意它的已知边界：`pull_request` 触发意味着跑的是 PR 分支里的那份工作流，所以**修改 `.github/workflows/hold-labels.yml` 本身必须由人工批准**，agent 也不得在带 hold 标签的 PR 里动它。这条只靠约定，别再走 CODEOWNERS 那条路：2026-11-29 实测，`.github/CODEOWNERS` 把 `.github/workflows/` 归给仓库所有者 + 分支保护勾 `Require review from Code Owners` 并不生效——本仓库唯一的 code owner 就是每个 PR 的作者，GitHub 不会让作者自己满足自己的 owner 批准（把必需批准数抬到 1，`Greptile` 的批准确实算数、PR 照样自动合，可 4/5 的 PR 就会卡着等人，等于放弃全自动）。目前真正拦住「偷改这道门」的是 Greptile：它读工作流 diff，把判定拆掉会直接在 `Greptile Review` 上失败；改用 `pull_request_target` 虽然能堵住这一条，但那样检查不挂在 head 提交上，必需检查会永远显示「预期中」，反而让门失效。
- **合并方式**：`--squash`。仓库设置只负责「允许」自动合并，不会替任何 PR 打开它——开 PR 时要显式带 `gh pr merge --auto --squash`（本仓库的 agent 一律这么做），之后该 PR 才会在「必需检查全绿 + 所有对话已解决」时自动落地；合并后自动删 head 分支。
- **长期授权（免问合并）**：本仓库允许 agent 直接合并自己开的 PR，前提是必需检查全部通过且 Greptile 没有未解决的 finding；出现失败检查、未解决对话，或 PR 带 `manual-review` / `do-not-merge` 标签时不得合并，也不得绕过分支保护（不改保护规则、不直推 main）。
- **不记的东西**：组织 credits 是否可用属于临时状态，不作为评审或合并的判断依据，也不写进本文件。
