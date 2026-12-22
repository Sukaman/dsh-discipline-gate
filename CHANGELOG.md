# CHANGELOG

## 1.4.1 — 2026-12-22

- README 新增「让你的 Agent 安装（一句话）」：给出一段可直接复制给 DSH Agent 的安装指令（git clone → `plugin_manager install_bundle` 本地目录 → 确认 `application: applied` → 复制 examples 规则包）；明确 Agent 侧工具是 `plugin_manager`、target 为本地绝对路径；市场收录后可用 Plugins → Discover 或 `/find-plugin`。仅文档改动，代码与工具语义不变。

## 1.4.0 — 2026-12-22

- `discipline_preflight` 新增**意义/替代硬评估**：所有任务必填 `why`（为什么现在做：现象/证据/不做后果，至少 8 字，拒绝“优化一下/提升体验”等空话）与 `alternatives`（更轻/现成/更小替代及取舍，拒绝“无/没想过/直接做”等）。
- `feature / ops / other` 或大改动（task 命中重构、迁移、换方案、批量、跨模块、新模块/新插件/新工具、改版等）另必填 `value`（解决谁的什么问题/预期收益）、`scope`（最小范围与不做什么）、`successCriteria`（可验证成功标准）、`stopCondition`（停止/回滚条件）；常规小修只需 why + alternatives。
- 回执与审计新增上述字段的展示；pre-step 开工令头部与工具说明/拦截提示同步提醒；`reviewedDocs`、文档路由、技能门禁全部保留。
- 同步更新 README、docs/DETAIL、locale（中/英）与通用 examples 说明；测试更新：core 21 项、harness 16 项全部通过（workspace 与发布副本一致）。

## 1.3.0 — 2026-12-22

- 新增 **文档路由**（`doc-routes.json`，`rules.json` 的 `docRoutesFile` 引用）：`baseDocs` 定义每次动作任务必读的入口文档，`routes` 按关键词把任务映射到各子领域文档（`id / title / keywords / docs`，路径相对工作区根）；短提示新增 `先读：… → 请把路径写进 reviewedDocs`。
- `discipline_preflight` 新增必填 `reviewedDocs` 数组：同时校验申报列表与 `tools/result` 记录的真实 `read` 成功读取（会话级、按工作区相对路径匹配）；未读或未申报即拒绝并列明漏读/漏报；审计新增 `doc-read`、`preflight-blocked-docs`。
- 全面通用化：README/locale/package/DETAIL 去掉个人工作区与特定项目假设；`examples/discipline/` 新增通用 `doc-routes.json`（后端/前端/发布占位示例）与 `README.md`。用户可以按自己的文档分类建立不同子领域，规则、技能触发词、文档路由与复盘全部由用户工作区配置。
- 测试更新：core 20 项、harness 16 项全部通过（使用 `examples/discipline/` 通用 fixtures，不依赖个人工作区）。

## 1.2.0 — 2026-12-22

- 把「不重复造轮子」显性化为 R3 红线：标题改为「不重复造轮子（先查现成与复盘）」，`must` 明写红线；每条主动动作提示都以 R3 开头，不再只在无具体命中时补；`discipline_preflight` 回执仍始终包含 R3。
- 收紧 `existing` 校验：至少 8 个字，拒绝“查过了 / 查了一下 / 不适用 / 自己写 / 自研”等空话，必须写清查了什么、用了哪个现成或为什么现成不够。
- 修正 R7 误报：移除泛词 `github / 网络 / 下载 / 抓取 / curl`，只保留 `代理 / 端口 / 节点 / 外网 / vpn / mihomo / 系统代理 / 网络代理 / 节点失效 / 端口写死`。
- 测试更新：core 19 项、harness 14 项全部通过。

## 1.1.0 — 2026-12-22

- 开工令改为“命中才提示”：只有动作意图或具体红线得分 ≥ `minRuleScore` 才注入；纯问答/闲聊不注入（0 token）。
- 提示压缩为 3–5 行：最多 3 条红线（只写 `R# 标题`）、2 条复盘（短标签）、2 个技能候选 + 固定的 preflight/postflight 一行；详细必须/验收只在 `discipline_preflight` 回执里返回。
- 新增短提示冷却：完全相同的“仅红线”提示在 `cooldownTurns`（2）轮内不重复；带技能候选的提示不冷却。
- 关键词匹配改进：ASCII 词边界（`js` 不再匹配 `json`），`minScore` 阈值；`rules.json` 的 R5 去掉“路由”并新增 `proactive` 配置。
- 集成 skill 路由：每轮用 `ctx.skills.list()` 实时目录 + `.dsh/discipline/skill-routes.json` 触发词匹配；已加载技能本会话不再提示；命中时提示先 `skill({name})` 读说明，不适用调新增工具 `skill_skip(skill, reason)`。
- 双门禁：有未处理技能候选时，`tools/pre-execute` 在施工单登记后仍可拒绝改动类工具（`DISCIPLINE_SKILL_UNREAD`），直到 `skill` 加载成功（`tools/result` 记录）或 `skill_skip` 跳过。
- 审计新增事件：`inject-skip`、`inject-cooldown`、`skill-blocked`、`skill-loaded`、`skill-skip`。
- 测试更新：core 18 项、harness 14 项全部通过。

## 1.0.0 — 2026-12-22

- 新建 host bundle `dsh-discipline-gate`（纪律守门）。
- `agent/pre-step`：每轮注入当轮命中的红线（每轮最多 7 条，`always` 规则必留）与最多 3 条相关复盘（只读工作区 `.dsh/discipline/rules.json` 与 `defectFile` 指向的复盘记录）。
- 零第三方依赖：不 import `@deepseek-ai/*`（工作区本地链接 bundle 无法解析它们），本地构造与官方 `createUserMessage` 同形的冻结 user 消息；`rulesDir` / `maxStopNags` 从行配置防御式读取。
- `tools/pre-execute`：本轮未登记施工单时拒绝 `write / edit / apply_patch / pwsh / bash / cua_run_code / plugin_manager`。
- `agent/turn-stopping`：改动后无通过与验证记录时 steer 退回，默认最多 2 次。
- 新工具 `discipline_preflight`、`discipline_postflight`；审计写入规则包目录 `audit.jsonl`。
- 规则包 `.dsh/discipline/rules.json`：R1–R12 红线表，关键词匹配。
- 单元测试 `test/core.test.mjs`：11 项通过。
