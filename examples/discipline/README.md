# 示例规则包（请按自己的项目改写）

把本目录复制到 `<your-workspace>/.dsh/discipline/`，然后按你的规范与文档结构修改：

- `rules.json`：红线/流程规则表。`docRoutesFile` 指向文档路由文件（`doc-routes.json`）。
- `skill-routes.json`：技能名 → 触发词 + 一句短因；技能是否可用以 DSH 实时技能目录为准。
- `doc-routes.json`：`baseDocs`（每次动作任务必读的入口文档）+ `routes`（按 `keywords` 把任务映射到 `docs`，用于你的子领域分类）。示例里的 `docs/backend.md`、`docs/frontend.md`、`docs/release.md` 是占位路径，请改成你工作区里真实存在的文档；不想要文档门禁时留空或不配置该文件。
- `defects.md`：已知坑记录，每个 `##` 标题是一条可匹配的复盘条目。

示例中的规则 ID、关键词、技能触发词、复盘与文档分类都是通用起点，不是任何个人环境的固定依赖。
