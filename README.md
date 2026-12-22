# dsh-discipline-gate

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 用的可配置「流程守卫」Host 插件：把规则从“写在文档里等模型自觉遵守”变成每轮真正在场、动手前必须登记、收尾前必须验证的流程约束；同时用**可自定义的文档路由**把任务映射到你自己的参考资料，防止模型凭记忆跳过文档。

零第三方依赖、纯本地运行、不发网络请求、不收集遥测。规则、技能触发词、已知问题与文档分类全部放在**你的工作区** `.dsh/discipline/` 里，插件不内置任何个人环境、项目路径或领域分类。

## 它解决什么

只把规范写进 `AGENTS.md` 或团队文档，模型仍可能忘记、上下文压缩后丢失，或者为了省事跳过“先查现成方案/先读文档”。本插件把四件事做成硬流程：

1. **有信号才提示**：每轮先看用户输入，只有存在动作意图或命中具体规则时才注入 3–5 行短提示；纯问答零注入。完全相同的“仅规则”提示在冷却轮数内不重复。
2. **动手前必须有施工单，先过意义/替代两问**：写入、编辑、补丁、终端、CUA、装插件等工具，在本轮没有调用 `discipline_preflight` 前会被拒绝。所有任务都要填 `why`（为什么现在做：具体现象/证据/不做后果，至少 8 字，禁止只写“优化一下/提升体验”）与 `alternatives`（更轻/现成/更小的替代及取舍，如不做/现有工具/配置/最小修补/修根因，至少 8 字）；`existing` 至少 8 个字，必须写清“查过什么、用了哪个现成或为什么现成不够”。`feature / ops / other` 或大改动（重构、迁移、换方案、批量、新模块等）另必填 `value`（解决谁的什么问题/预期收益）、`scope`（最小范围与不做什么）、`successCriteria`（成功标准）、`stopCondition`（停止/回滚条件）。常规小修只需 why + alternatives，不被迫写长篇立项。
3. **按任务先读你的文档（doc-routes）**：在 `doc-routes.json` 里用 `baseDocs` 定义每次必读的入口，用 `routes` 按关键词（`id` / `title` / `keywords` / `docs`）把不同工作映射到不同子文档。命中后短提示会带上 `先读：…`；`discipline_preflight` 的必填 `reviewedDocs` 必须同时满足“已用 `read` 工具实际读过”和“已列在数组里”，否则拒绝登记并列出缺哪份。
4. **收尾前必须有验证证据**：本轮发生过改动类调用后，收尾前必须调用 `discipline_postflight` 登记实际跑过的验证命令和结果；没有记录或 `passed=false` 会被退回（默认最多 2 次）。

此外它把「不重复造轮子」做成常驻规则 `R3`（可在你自己的规则包里改）：每条动作提示都以它开头，`discipline_preflight` 回执必含它。这里的规则、技能与文档分类都是示例起点，**完全由你按自己的项目改写**。

## 三种可组合的配置

全部是可选的本地数据文件，放在 `<workspace>/.dsh/discipline/`（或通过 `config.rulesDir` 指定）；不配置规则包的工作区不受约束，只配置其中一部分也可以。

| 文件 | 作用 | 关键字段 |
|---|---|---|
| `rules.json` | 红线/流程规则表 | `rules[]`（`id`、`title`、`keywords`、`must`、`check`、`source`、`always`）、`gateTools`、`proactive`（`maxRules`、`maxDefects`、`minRuleScore`、`cooldownTurns`） |
| `skill-routes.json` | 把用户任务关键词映射到技能候选 | `enabled`、`enforce`、`maxSkillsPerTurn`、`minScore`、`triggers.<skillName>.{summary,keywords}` |
| `doc-routes.json` | 把任务关键词映射到必读文档 | `baseDocs[]`、`routes[].{id,title,keywords,docs}` |
| `defects.md` | 已知坑/复盘记录 | 每个 `##` 标题是一条可匹配的复盘条目 |

示例目录 `examples/discipline/` 是通用的起点：把它复制到自己的 `.dsh/discipline/`，再把 `rules.json`、`skill-routes.json`、`doc-routes.json` 和 `defects.md` 换成你的领域内容。

### 用文档路由建立自己的子领域

`doc-routes.json` 不预设任何学科或项目分类，你按团队已有的文档结构定义即可。例如一个全栈项目可以这样分：

```json
{
  "version": 1,
  "baseDocs": ["README.md"],
  "routes": [
    { "id": "backend", "title": "后端/API", "keywords": ["后端", "api", "接口", "数据库"], "docs": ["docs/backend.md"] },
    { "id": "frontend", "title": "前端/页面", "keywords": ["前端", "页面", "组件", "css"], "docs": ["docs/frontend.md"] },
    { "id": "release", "title": "发布/运维", "keywords": ["发布", "部署", "上线", "回滚"], "docs": ["docs/release.md"] }
  ]
}
```

规则很简单：

- `baseDocs`：每次动作任务都必读的入口文档（可多份）；不需要文档门禁时留空或不配置该文件。
- `routes`：命中该条 `keywords` 任一关键词时，其 `docs` 全部成为本轮必读文档；各 `docs` 路径相对工作区根。
- 同类任务可拆任意子领域（如后端/前端/发布/安全/数据/翻译/法务/教研……），不同团队用同一插件、各自维护自己的 `doc-routes.json`，互不影响。
- 模型必须用 `read` 工具成功读取这些文档，并在 `discipline_preflight` 的 `reviewedDocs` 中列出；用 `pwsh Get-Content` 等方式读的不计入。已读记录按会话保存在插件进程内存里。

示例里的 `docs/backend.md` 等是占位路径，请改成你工作区里真实存在的文档；`examples/discipline/doc-routes.json` 可直接作为模板修改。

## Skill 路由

每轮用 DSH 实时的 `ctx.skills.list()` 技能目录与本地的 `skill-routes.json` 触发词匹配：

- 命中时在短提示里列出候选技能（短名 + 一句短因），提示先调用 `skill({name})` 读完整说明；
- 已在本会话加载过的技能不再提示，不预加载技能正文；
- 确认不适用时可调用 `skill_skip(skill, reason)` 记录跳过；
- 候选既未加载也未跳过时，改动类工具会被门禁拒绝（`DISCIPLINE_SKILL_UNREAD`），避免“看到技能目录却跳过说明直接写”；
- 技能注册表、发现与正文加载由 DSH 自带机制负责，本插件不复制技能正文，也不读取模型私有思考链。

## 让你的 Agent 安装（一句话）

把下面这句发给你的 DSH Agent 即可，它会自己克隆仓库、安装并启用：

> 请帮我安装 `dsh-discipline-gate` 插件：从 `https://github.com/Sukaman/dsh-discipline-gate.git` 克隆到本地，用 `plugin_manager` 的 `install_bundle` 安装这个目录（target 用克隆后的绝对路径），读返回结果确认 `application` 为 `applied` 且 Plugins 列表里 `include:discipline-gate` 为 enabled；然后把仓库 `examples/discipline/` 下的 `rules.json`、`skill-routes.json`、`doc-routes.json`、`defects.md` 复制到我工作区的 `.dsh/discipline/`。如果 `application` 不是 `applied`，按返回的 `nextStep` 处理并告诉我，不要声称已装好。

Agent 侧的安装工具就是 `plugin_manager`（`install_bundle` / `set_plugin` / `list_plugins`），target 是**本地目录绝对路径**——它不是从 URL 直接装，所以 Agent 先 `git clone` 再安装。在 DSH 的 Plugins 页面点「添加本地插件目录」是同一件事的手工版。

另一种更省事的方式：等插件被 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 收录后（PR #25402 已提交，仓库满 1 天过门禁后合并），在 DSH 的 **Plugins → Discover（插件市场）** 搜索 `dsh-discipline-gate` 一键安装，或在聊天里用 `/find-plugin dsh-discipline-gate` 让模型从目录里挑出并给出安装命令。收录前用上面那句话。

## 安装（手工）

需要 DSH `0.3.0-rc.4`（或兼容版本）、Node.js 18+（CI 覆盖 20/22）。把本仓库克隆到本地后：

```sh
git clone https://github.com/Sukaman/dsh-discipline-gate.git
cd dsh-discipline-gate
```

任选其一：

- 在 DSH 的 **Plugins** 页面选择添加本地插件目录；或
- 在终端执行 `dsh plugin --profile <你的profile> add <本目录绝对路径>`（不同 DSH 版本的 CLI 参数可能略有差异，按所用版本 `dsh plugin --help` 为准）。

插件是 Host-only bundle（`cordis.patch.yml` 插入 `discipline-gate` 行）。安装后在插件列表中确认 `dsh-discipline-gate` 已启用。

### 准备规则包

插件默认从会话工作目录向上查找 `.dsh/discipline/rules.json`。把示例目录复制过去，再按你的项目和文档改写：

```sh
mkdir -p <your-workspace>/.dsh/discipline
cp examples/discipline/rules.json        <your-workspace>/.dsh/discipline/
cp examples/discipline/skill-routes.json <your-workspace>/.dsh/discipline/
cp examples/discipline/doc-routes.json   <your-workspace>/.dsh/discipline/
cp examples/discipline/defects.md        <your-workspace>/.dsh/discipline/
```

- `rules.json`：规则表；`docRoutesFile`（示例里为 `"doc-routes.json"`）指向文档路由文件。
- `skill-routes.json`：技能名 → 触发词 + 一句短因；技能是否存在、名称与说明以 DSH `ctx.skills.list()` 实时目录为准。
- `doc-routes.json`：把 `keywords` 与 `docs` 改成你自己的领域/文档分类；路径相对工作区根，必须指向真实文档。
- `defects.md`：已知坑记录，`##` 标题作为可匹配条目（`defectFile` 指向它）。

> 提示：`examples/discipline/` 里的规则 ID、关键词、技能触发词、`defects.md` 与 `doc-routes.json` 都是**通用示例**，不针对某个学科或项目；请删掉不适用的规则并换成你的规范。插件不会强行加载任何个人环境的文档或规则。

## 模型看到的工具

| 工具 | 参数 | 作用 |
|---|---|---|
| `discipline_preflight` | `task`、`taskType`、`why`、`alternatives`、`existing`、`verify`、`reviewedDocs`；`feature/ops/other` 或大改动另填 `value`、`scope`、`successCriteria`、`stopCondition` | 登记本轮施工单；`why`/`alternatives` 所有任务必填；`reviewedDocs` 必须列本轮用 `read` 实际读过的必读文档相对路径（数组，未命中文档路由时传 `[]`）。登记成功返回命中的规则、相关复盘与待处理技能候选 |
| `discipline_postflight` | `passed`、`checks` | 收尾前登记验证证据；`checks` 写实际命令与结果 |
| `skill_skip` | `skill`、`reason` | 命中技能但确认不适用时记录跳过原因，本轮即可继续改动 |

`taskType`：`feature / fix / ops / data / doc / research / test / other`。

## 配置

在插件行的 `config` 中可覆盖：

| 键 | 默认 | 说明 |
|---|---|---|
| `rulesDir` | `''` | 规则包目录；空 = 从会话工作目录向上查找 `.dsh/discipline`；也可填绝对路径或相对路径 |
| `maxStopNags` | `2` | 一轮最多因缺少/未通过 postflight 被退回几次；用尽后放行并在审计中记 `turn-closed-unverified` |

完整的注入阈值、冷却轮数、每次注入条数在 `rules.json` 的 `proactive` 中设置；技能路由开关与阈值在 `skill-routes.json` 中设置；文档分类在 `doc-routes.json` 中设置。

## 审计与调试

规则包目录下的 `audit.jsonl` 记录每次注入、跳过、施工单、放行、拦截、收尾退回、postflight、技能加载/跳过以及文档读取/文档门禁。示例事件：

`inject`、`inject-skip`、`inject-cooldown`、`preflight`、`preflight-blocked-docs`、`doc-read`、`allowed`、`blocked`、`stop-nag`、`postflight`、`skill-blocked`、`skill-loaded`、`skill-skip`、`turn-closed-unverified`。

这些日志只写本地，包含任务描述、施工单与验证摘要；如果你把工作区同步到别处，请自行决定是否排除审计日志。

## 已知边界

- 这是工具调用层的守卫：脚本内部直接写文件、不经过工具分发的调用拦不住。
- 没有 `discipline_preflight` 工具的子代理自动放行；没有 `skill` 或 `skill_skip` 时技能门禁自动不拦。
- 回合状态、本会话已加载技能表与已读文档集合保存在插件进程内存中；插件重载或 Host 重启后从新状态开始。
- 文档门禁只认 `read` 工具的成功读取（按工作区相对路径、会话级记录）；不验证内容是否读懂。施工单与 `checks` 都落审计日志供抽查。
- 匹配是关键词 + ASCII 词边界 + 得分阈值的轻量匹配，可能漏掉换了说法的表述；规则与触发词需按你的语言、领域和新增技能维护。
- 不是安全沙箱，不替代 DSH 的权限/沙箱控制；也不读取私有思考链。

更详细的设计说明见 [docs/DETAIL.md](docs/DETAIL.md)，版本记录见 [CHANGELOG.md](CHANGELOG.md)。

## 开发与测试

```sh
npm test
# 或
node test/core.test.mjs
node test/plugin-harness.test.mjs
```

测试不依赖任何个人工作区文件，使用 `examples/discipline/` 的通用 fixtures。仓库附带了 GitHub Actions 示例工作流 `examples/github-actions-test.yml`（Node 20 / 22 两套测试）；如果你的推送令牌有 `workflow` 权限，可把它复制到 `.github/workflows/test.yml` 启用。

## 致谢与灵感

设计方向受社区 guardrail / 流程门禁项目的启发，包括 [stop-that-shit](https://github.com/lennney/stop-that-shit)、[why-was-fable-banned](https://github.com/SihyeonJeon/why-was-fable-banned) 与 [failproofai](https://github.com/FailproofAI/failproofai)。本项目为独立实现，未复制这些项目的代码。

## License

[MIT](LICENSE)
