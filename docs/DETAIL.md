# 纪律守门（discipline-gate）

把写在工作区文档里的规范变成每轮都在场的流程约束：**有信号才提示，动手前必须登记施工单，关键文档必须先读过，改完后必须登记验证证据**。插件本身不内置任何项目规则或文档；规则、技能触发词、文档分类与已知坑全部来自使用者的 `.dsh/discipline/` 配置，适合不同团队、语言与领域各自维护。

## 它做什么

- **渐进式开工令（命中才提示）**：每轮第一步只在“有动作意图”或“命中具体规则（得分 ≥ 阈值）”时注入一段短提示；纯问答、闲聊不注入（0 token）。提示最多列 3 条规则、2 条复盘、2 个技能候选与一行必读文档，每条只用标题/短名；详细“必须/验收”留到 `discipline_preflight` 回执里。
  - `R3 不重复造轮子（先查现成与复盘）` 在示例包里是显式常驻规则：每条主动动作提示都以它开头，其他专项规则排在其后（最多 `maxRules` 条）；纯问答仍静默。`discipline_preflight` 回执也始终包含它。你可以按自己的规范改 ID、标题与内容，`always: true` 的规则即常驻。
  - 完全相同的“仅规则”提示在 `cooldownTurns` 轮内不重复注入；带技能候选的提示不冷却，直到技能被加载或跳过。
  - 英文关键词按 ASCII 词边界匹配（`js` 不再命中 `json`），整体要求得分下限，降低“一个泛词就误报”。
  - **规则匹配降噪（1.5.0）**：规则可选 `matchFields`、`ignoreNegated`、`requireGroups`、`ignorePhrases`。`discipline_preflight` 按结构化字段匹配：`matchFields` 只扫描列出的意图字段（如 `task/why/value/scope`），不扫 `existing/verify/alternatives` 的否定与技术栈描述；`ignoreNegated` 跳过同一分句内被“不改/无需/没有/只读”等否定的关键词，遇到“但/直接/只”等转折则恢复正向；`requireGroups` 是“每组至少一词、组间全部满足”的领域配对，结构化模式下必须在同一个字段内同时成立，避免 task 的领域词和无关段落的动词跨字段凑对；`ignorePhrases` 在匹配前遮掉配置的复合名词（例如示例中的“索引状态”）。未配置这些字段的规则仍走 1.4.x 的全字段关键词累加；`agent/pre-step` 是纯文本匹配，没有字段结构，只有配对、否定与遮罩生效。
- **文档路由（可自定义子领域）**：`agent/pre-step` 按 `.dsh/discipline/doc-routes.json` 的 `baseDocs` 与 `routes`（`id` / `title` / `keywords` / `docs`）把本轮任务映射到必读文档，在短提示里注入 `先读：... → 读后把路径写进 reviewedDocs`。
  - `baseDocs` 每次动作任务都必读；任一 `routes` 命中关键词即要求其 `docs` 全部必读；路径相对工作区根。按团队已有的文档结构可自由划分子领域（后端、前端、发布、安全、数据、运维等），无需照搬别人的分类。
  - `tools/result` 记录成功 `read` 工具调用的工作区相对路径（会话级保留，大小写/斜杠归一）；`discipline_preflight` 的必填 `reviewedDocs` 同时校验：必读文档既已实际读过、也被列在 `reviewedDocs` 中；缺任一则拒绝登记并列明漏读/漏报的文档。审计记 `doc-read`、`preflight-blocked-docs`。
  - 只认 `read` 工具的成功读取；用 `pwsh Get-Content` 等方式读的不计入。未配置 `docRoutesFile` 或 `baseDocs`/`routes` 为空时没有文档门禁，但 `reviewedDocs` 仍是必填数组（可传 `[]`）。
- **skill 路由**：每轮用 `ctx.skills.list()` 的实时技能目录核对（只认当前工作区/代理实际可用的技能），按 `.dsh/discipline/skill-routes.json` 的触发词匹配；已在本会话加载过的技能不再提示。
  - 命中时在短提示里写“技能名（短因）→ 先 `skill({name})` 读说明；不适用调 `skill_skip(skill, reason)`”。不预加载技能正文。
  - 改动类工具被放行前，如果本轮有命中但未处理的技能，`tools/pre-execute` 会拒绝并提示先加载或跳过（`DISCIPLINE_SKILL_UNREAD`）；`skill` 成功加载经 `tools/result` 记录；`skill_skip` 记录本轮跳过。技能工具本身不可用时自动不拦。
- **开工前拦截**：`write`、`edit`、`apply_patch`、`pwsh`、`bash`、`cua_run_code`、`plugin_manager` 在本轮没有登记过施工单时直接被拒绝，返回提示让模型先调用 `discipline_preflight`。只读工具不受影响。
- **动工前意义 / 替代评估**：所有任务登记前都必须回答两问——`why`（为什么现在做：具体现象/证据/不做后果，至少 8 字，拒绝“优化一下/提升体验”等空话）与 `alternatives`（更轻/现成/更小的替代及取舍，如不做/现有工具/配置/最小修补/修根因，至少 8 字）。`feature / ops / other`，或 `task` 命中大改动关键词（重构、架构、换方案、迁移、重写、批量、跨模块、新模块/新插件/新功能/新工具、改版等）时，再必填 `value`（解决谁的什么问题/预期收益）、`scope`（最小交付范围与不做什么）、`successCriteria`（可验证成功标准）、`stopCondition`（停止/回滚条件）。常规小修（如只改一个错字、单行文案）只需 why + alternatives，不被迫写长篇立项。插件能强制字段存在、长度与非空话，但判断不了内容是否真实或有价值。
- **施工单**：`discipline_preflight(task, taskType, why, alternatives, existing, verify, reviewedDocs)`；新功能/大改动另填 `value`、`scope`、`successCriteria`、`stopCondition`。
  - `existing` 至少 8 个字，必须写清现成方案与已知坑的检索结论（查了什么、用了哪个现成或为什么现成不够）；只写“查过了 / 查了一下 / 无 / 不适用 / 自己写 / 自研”会被拒绝。
  - `why` 与 `alternatives` 必填，校验见上；空话、单字“无/没有”会被拒绝。回执会展示为什么做、更轻替代，以及（如适用）价值、范围、成功标准与停止条件。
  - `reviewedDocs` 必填字符串数组：本轮用 `read` 工具实际读过的必读文档相对路径；文档路由按任务文本（task/taskType/existing/verify）匹配，必读文档必须既实际读过又列在这里。
  - 登记成功后返回命中规则（含“必须/验收”）、相关复盘、待处理技能候选，并要求模型先把施工单压缩成 3–5 行展示给用户。
- **收尾验证**：本轮只要发生过一次被放行的改动类调用，`discipline_postflight(passed, checks)` 必须在收尾前登记一次；`checks` 写实际跑过的命令和结果。
  - 未登记或 `passed=false` 时，`agent/turn-stopping` 会通过 steer 把回合退回，默认最多退回 2 次（`maxStopNags`），避免无限循环。
  - `postflight` 通过后如果又发生新的改动类调用，之前的验证记录自动作废，需要重新验证。
- **留痕**：施工单、放行、拦截、收尾退回、postflight、技能候选注入/跳过/加载/拦截、文档读取/门禁拒绝都追加写入规则包目录下的 `audit.jsonl`。

## 三个工具

| 工具 | 参数 | 说明 |
|---|---|---|
| `discipline_preflight` | `task`、`taskType`、`why`、`alternatives`、`existing`、`verify`、`reviewedDocs`；`feature/ops/other` 或大改动另填 `value`、`scope`、`successCriteria`、`stopCondition` | 登记本轮施工单；`reviewedDocs` 必须与实际 `read` 记录一致；`why`/`alternatives` 所有任务必填。`taskType` 取 `feature / fix / ops / data / doc / research / test / other` |
| `discipline_postflight` | `passed`、`checks` | 登记本轮验证结果。`checks` 不少于 6 个字，写实际命令/输出/状态 |
| `skill_skip` | `skill`、`reason` | 命中技能但确认不适用时记录跳过，`reason` 不少于 4 个字；本轮改动类工具随即可继续 |

## 规则包在哪里

默认从会话工作目录向上查找 `.dsh/discipline/rules.json`；找不到规则包的会话不受约束。规则、触发词与文档路由只存工作区文件，插件不复制、不缓存规则正文，每次用时现读；技能正文不存本地副本，始终来自 DSH 实时技能目录与 `skill` 工具。

示例规则包在 `examples/discipline/`（复制到工作区 `.dsh/discipline/` 后按需修改）：

- `rules.json`：示例规则（R1/R2/R3/R4/R5/R7/R8/R10，每条带关键词、必须动作、验收方式、来源说明）、`defectFile`（指向复盘 Markdown，示例 `defects.md`）、`gateTools`、`defaultRuleIds`、`proactive`（`maxRules` 3、`maxDefects` 2、`minRuleScore` 2、`cooldownTurns` 2）、`skillRoutesFile`（指向 `skill-routes.json`）、`docRoutesFile`（指向 `doc-routes.json`）。
- `skill-routes.json`：`enabled`、`enforce`、`maxSkillsPerTurn`（2）、`minScore`（2）、`triggers`（技能名 → 触发词 + 一句短因）。只写触发词与短说明，不复制技能正文；技能是否存在、叫什么以 `ctx.skills.list()` 为准。
- `doc-routes.json`：`baseDocs`（每次必读）与 `routes[]`（每条含 `id`、`title`、`keywords`、`docs`，路径相对工作区根）。示例中的 `docs/backend.md` 等是占位路径，按你的文档分类改写。
- `defects.md`：每个 `##` 标题是一条可匹配的已知坑/复盘条目。
- 新增或修改规则只改 `rules.json`；新增或修改技能触发只改 `skill-routes.json`；新增子领域只改 `doc-routes.json`；新写进复盘 Markdown 的 `##` 条目标题会按关键词自动参与匹配，不需要另建索引。
- `audit.jsonl` 是插件运行时生成的审计日志，不是规则来源。

改规则时保持 JSON 合法、UTF-8、无 BOM。

## 配置（`cordis.patch.yml` 的 `config`）

| 键 | 默认 | 说明 |
|---|---|---|
| `rulesDir` | `''` | 规则包目录。空 = 从会话工作目录向上找 `.dsh/discipline`；也可填绝对路径或相对工作目录的路径 |
| `maxStopNags` | `2` | 一轮最多因为缺少/未通过 postflight 被退回几次；用尽后允许收尾并在审计里记 `turn-closed-unverified` |

## 已知边界

- 它是工具调用层的守卫：直接在脚本内部写文件、不经工具分发的调用拦不住；只有经过本插件看到的工具调用才受约束。文档必须经 `read` 工具成功读取才计入已读；用 `pwsh Get-Content` 等方式读的不计入。
- 如果某个子代理的工具集里没有 `discipline_preflight`，守门对该代理自动放行；没有 `skill` 或 `skill_skip` 时技能门禁自动不拦。
- 回合状态、会话内已加载技能表与已读文档集合保存在插件进程内存里；插件重载或 Host 重启后，进行中的回合会当作新状态处理，技能表与已读记录清空（技能正文/文档内容本身仍在会话历史里）。
- 插件只能强制“施工单、文档实际读取与验证记录存在且非空”，判断不了检索是否真的读懂源码或验证结果是否属实；施工单与 `checks` 都落审计日志并展示给用户，供抽查。
- 规则匹配是关键词 + 得分阈值 + 标题短语的轻量匹配，可能漏掉换了说法的同类问题；1.5.0 的字段作用域、否定过滤与领域配对只能降低已观察到的误报，不能替代语义理解，新增绕过说法仍需补规则或用例；技能触发词与文档关键词是人工维护的别名表，新技能/新子领域需要补关键词才会被主动提示。
- “大改动”判定是任务文本关键词（重构/迁移/批量/新模块等）+ taskType 的启发式；可能误判或漏判，可在设计自己的 taskType 用法时留意。意义/替代字段是结构化提问，不替代用户的最终取舍。
- 不读取、不依赖模型的私有思考链：技能路由、文档路由与规则提示只基于用户本轮输入、实时技能目录、工作区文档配置与工具调用事件。

## 卸载与回滚

在 **插件** 页停用或移除「纪律守门」，或从 profile 移除 `dsh-discipline-gate` bundle。规则包、`skill-routes.json`、`doc-routes.json` 与 `audit.jsonl` 留在工作区，不随插件删除。
