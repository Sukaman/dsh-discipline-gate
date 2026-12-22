# 纪律守门（discipline-gate）

把工作区规范从“写在文件里等模型自觉遵守”变成每轮都在场的机械约束：**有信号才提示，动手前必须登记施工单，改完后必须登记验证证据**。

## 它做什么

- **渐进式开工令（命中才提示）**：每轮第一步只在“有动作意图”或“命中具体红线（得分 ≥ 阈值）”时注入一段短提示；纯问答、闲聊不注入（0 token）。提示最多列 3 条红线、2 条复盘、2 个技能候选，每条只用标题/短名，不再写长解释；详细“必须/验收”留到 `discipline_preflight` 回执里。
  - `R3 不重复造轮子（先查现成与复盘）` 是显式常驻红线：每条主动动作提示都以它开头，其他专项红线排在其后（最多 `maxRules` 条）；纯问答仍静默。`discipline_preflight` 回执也始终包含 R3。
  - 完全相同的“仅红线”提示在 `cooldownTurns` 轮内不重复注入；带技能候选的提示不冷却，直到技能被加载或跳过。
  - 英文关键词按 ASCII 词边界匹配（`js` 不再命中 `json`），整体要求得分下限，降低“一个泛词就误报”。
- **skill 路由**：每轮用 `ctx.skills.list()` 的实时技能目录核对（只认当前工作区/代理实际可用的技能），按 `.dsh/discipline/skill-routes.json` 的触发词匹配；已在本会话加载过的技能不再提示。
  - 命中时在短提示里写“技能名（短因）→ 先 `skill({name})` 读说明；不适用调 `skill_skip(skill, reason)`”。不预加载技能正文。
  - 改动类工具被放行前，如果本轮有命中但未处理的技能，`tools/pre-execute` 会拒绝并提示先加载或跳过（`DISCIPLINE_SKILL_UNREAD`）；`skill` 成功加载经 `tools/result` 记录；`skill_skip` 记录本轮跳过。技能工具本身不可用时自动不拦。
- **开工前拦截**：`write`、`edit`、`apply_patch`、`pwsh`、`bash`、`cua_run_code`、`plugin_manager` 在本轮没有登记过施工单时直接被拒绝，返回提示让模型先调用 `discipline_preflight`。只读工具不受影响。
- **施工单**：`discipline_preflight(task, taskType, existing, verify)`。
  - `existing` 至少 8 个字，必须写清现成方案与缺陷复盘的检索结论（查了什么、用了哪个现成或为什么现成不够）；只写“查过了 / 查了一下 / 无 / 不适用 / 自己写 / 自研”会被拒绝。
  - 登记成功后返回命中红线（含“必须/验收”）、相关复盘、待处理技能候选，并要求模型先把施工单压缩成 3–5 行展示给用户。
- **收尾验证**：本轮只要发生过一次被放行的改动类调用，`discipline_postflight(passed, checks)` 必须在收尾前登记一次；`checks` 写实际跑过的命令和结果。
  - 未登记或 `passed=false` 时，`agent/turn-stopping` 会通过 steer 把回合退回，默认最多退回 2 次（`maxStopNags`），避免无限循环。
  - `postflight` 通过后如果又发生新的改动类调用，之前的验证记录自动作废，需要重新验证。
- **留痕**：施工单、放行、拦截、收尾退回、postflight、技能候选注入/跳过/加载/拦截都追加写入规则包目录下的 `audit.jsonl`。

## 三个工具

| 工具 | 参数 | 说明 |
|---|---|---|
| `discipline_preflight` | `task`、`taskType`、`existing`、`verify` | 登记本轮施工单。`taskType` 取 `feature / fix / ops / data / doc / research / test / other` |
| `discipline_postflight` | `passed`、`checks` | 登记本轮验证结果。`checks` 不少于 6 个字，写实际命令/输出/状态 |
| `skill_skip` | `skill`、`reason` | 命中技能但确认不适用时记录跳过，`reason` 不少于 4 个字；本轮改动类工具随即可继续 |

## 规则包在哪里

默认从会话工作目录向上查找 `.dsh/discipline/rules.json`；找不到规则包的会话不受约束。规则与触发词只存工作区文件，插件不复制、不缓存规则正文，每次用时现读；技能正文不存本地副本，始终来自 DSH 实时技能目录与 `skill` 工具。

示例规则包在 `examples/discipline/`（复制到工作区 `.dsh/discipline/` 后按需修改）：

- `rules.json`：红线表（示例含 R1/R2/R3/R4/R5/R7/R8/R10，每条带关键词、必须动作、验收方式、来源说明）、`defectFile`（指向复盘 Markdown，示例 `defects.md`）、`gateTools`、`defaultRuleIds`、`proactive`（`maxRules` 3、`maxDefects` 2、`minRuleScore` 2、`cooldownTurns` 2）、`skillRoutesFile`（指向 `skill-routes.json`）。
- `skill-routes.json`：`enabled`、`enforce`、`maxSkillsPerTurn`（2）、`minScore`（2）、`triggers`（技能名 → 触发词 + 一句短因）。只写触发词与短说明，不复制技能正文；技能是否存在、叫什么以 `ctx.skills.list()` 为准。
- 新增或修改红线只改 `rules.json`；新增或修改技能触发只改 `skill-routes.json`；新写进复盘 Markdown 的 `##` 条目标题会按关键词自动参与匹配，不需要另建索引。
- `R7 易变资源不写死` 只用 `代理 / 端口 / 节点 / 外网 / vpn / mihomo / 系统代理 / 网络代理 / 节点失效 / 端口写死` 等强语境词触发，避免“提到 github / 网络 / 下载”就误报。
- `audit.jsonl` 是插件运行时生成的审计日志，不是规则来源。

改规则时保持 JSON 合法、UTF-8、无 BOM。

## 配置（`cordis.patch.yml` 的 `config`）

| 键 | 默认 | 说明 |
|---|---|---|
| `rulesDir` | `''` | 规则包目录。空 = 从会话工作目录向上找 `.dsh/discipline`；也可填绝对路径或相对工作目录的路径 |
| `maxStopNags` | `2` | 一轮最多因为缺少/未通过 postflight 被退回几次；用尽后允许收尾并在审计里记 `turn-closed-unverified` |

## 已知边界

- 它是工具调用层的守卫：直接在脚本内部写文件、不经工具分发的调用拦不住；只有经过本插件看到的工具调用才受约束。
- 如果某个子代理的工具集里没有 `discipline_preflight`，守门对该代理自动放行；没有 `skill` 或 `skill_skip` 时技能门禁自动不拦。
- 回合状态与会话内已加载技能表保存在插件进程内存里；插件重载或 Host 重启后，进行中的回合会当作新状态处理，已加载技能表清空（技能正文本身仍在会话历史里）。
- 插件只能强制“施工单与验证记录存在且不为空”，判断不了检索是否真的读过源码、验证结果是否属实；施工单与 `checks` 都落审计日志并展示给用户，供抽查。
- 规则匹配是关键词 + 得分阈值 + 标题短语的轻量匹配，可能漏掉换了说法的同类问题；技能触发词是人工维护的别名表，新技能需要补触发词才会被主动提示（技能名被原文提到时仍可直接命中）。
- 不读取、不依赖模型的私有思考链：技能路由与红线提示只基于用户本轮输入、实时技能目录与工具调用事件。

## 卸载与回滚

在 **插件** 页停用或移除「纪律守门」，或从 profile 移除 `dsh-discipline-gate` bundle。规则包、`skill-routes.json` 与 `audit.jsonl` 留在工作区，不随插件删除。
