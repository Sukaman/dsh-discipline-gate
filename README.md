# dsh-discipline-gate

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 用的「纪律守门」Host 插件：把写在 `AGENTS.md` 里的规范变成每轮真正在场、动手前必须登记、收尾前必须验证的机械约束，并把工作区的红线与可调用的 skill 一起送到模型眼前。

零第三方依赖、纯本地运行、不发网络请求、不收集遥测；规则只存在你的工作区文件里，插件不复制规则正文。

## 它解决什么

只把规范写进 `AGENTS.md`，模型仍可能忘记、压缩上下文时丢失，或者为了省事跳过“先查现成方案”。本插件把三件事做成硬流程：

1. **有信号才提示**：每轮先看用户输入，只有存在动作意图或命中具体红线时才注入 3–5 行短提示；纯问答零注入。相同的“仅红线”提示 2 轮内不重复。
2. **动手前必须有施工单**：写入、编辑、补丁、终端、CUA、装插件等工具，在本轮没有调用 `discipline_preflight` 前会被拒绝。`existing` 至少 8 个字，必须写清“查过什么、用了哪个现成或为什么现成不够”，不能只写“查过了/无/不适用”。
3. **收尾前必须有验证证据**：本轮发生过改动类调用后，收尾前必须调用 `discipline_postflight` 登记实际跑过的验证命令和结果；没有记录或 `passed=false` 会被退回（默认最多 2 次）。

此外它把「不重复造轮子」做成常驻红线 `R3`：每条动作提示都以 `R3 不重复造轮子（先查现成与复盘）` 开头，`discipline_preflight` 回执必含它。

## Skill 路由

每轮用 DSH 实时的 `ctx.skills.list()` 技能目录与本地的 `skill-routes.json` 触发词匹配：

- 命中时在短提示里列出候选技能（短名 + 一句短因），提示先调用 `skill({name})` 读完整说明；
- 已在本会话加载过的技能不再提示，不预加载技能正文；
- 确认不适用时可调用 `skill_skip(skill, reason)` 记录跳过；
- 候选既未加载也未跳过时，改动类工具会被门禁拒绝（`DISCIPLINE_SKILL_UNREAD`），避免“看到技能目录却跳过说明直接写”。
- 技能注册表、技能发现与正文加载都由 DSH 自带机制负责，本插件不复制任何技能正文，也不读取模型私有思考链。

## 安装

需要 DSH `0.3.0-rc.4`（或兼容版本）、Node.js 18+（CI 覆盖 20/22）。把本仓库克隆到本地后：

```sh
git clone https://github.com/Sukaman/dsh-discipline-gate.git
cd dsh-discipline-gate
```

任选其一：

- 在 DSH 的 **Plugins** 页面选择添加本地插件目录；或
- 在终端执行 `dsh plugin --profile <你的profile> add <本目录绝对路径>`（不同 DSH 版本的 CLI 参数可能略有差异，按所用版本 `dsh plugin --help` 为准）。

插件是 Host-only bundle（`cordis.patch.yml` 插入 `discipline-gate` 行）。安装后在插件列表中确认 `dsh-discipline-gate` 为启用状态。

### 准备规则包

插件默认从会话工作目录向上查找 `.dsh/discipline/rules.json`。把示例目录复制过去并修改成你自己的规范：

```sh
mkdir -p <your-workspace>/.dsh/discipline
cp examples/discipline/rules.json <your-workspace>/.dsh/discipline/
cp examples/discipline/skill-routes.json <your-workspace>/.dsh/discipline/
cp examples/discipline/defects.md <your-workspace>/.dsh/discipline/
```

- `rules.json`：红线表，每条有 `id`、`title`、`keywords`、`must`、`check`、`source`；`proactive` 控制注入阈值、条数与冷却；`gateTools` 控制哪些工具必须登记施工单。
- `skill-routes.json`：技能名 → 触发词 + 一句短因；技能是否存在、名称与说明以 DSH `ctx.skills.list()` 实时目录为准。
- `defects.md`：已知坑记录，`##` 标题作为可匹配条目（`defectFile` 指向它）。

不配置规则包的工作区不受本插件约束。

## 模型看到的三个工具

| 工具 | 参数 | 作用 |
|---|---|---|
| `discipline_preflight` | `task`、`taskType`、`existing`、`verify` | 登记本轮施工单，返回命中的红线、相关复盘与待处理技能候选 |
| `discipline_postflight` | `passed`、`checks` | 收尾前登记验证证据；`checks` 写实际命令与结果 |
| `skill_skip` | `skill`、`reason` | 命中技能但确认不适用时记录跳过原因，本轮即可继续改动 |

`taskType`：`feature / fix / ops / data / doc / research / test / other`。

## 配置

在插件行的 `config` 中可覆盖：

| 键 | 默认 | 说明 |
|---|---|---|
| `rulesDir` | `''` | 规则包目录；空 = 从会话工作目录向上查找 `.dsh/discipline`；也可填绝对路径或相对路径 |
| `maxStopNags` | `2` | 一轮最多因缺少/未通过 postflight 被退回几次；用尽后放行并在审计中记 `turn-closed-unverified` |

完整的注入阈值、冷却轮数、每次注入条数在 `rules.json` 的 `proactive` 中设置；技能路由开关与阈值在 `skill-routes.json` 中设置。

## 审计与调试

规则包目录下的 `audit.jsonl` 记录每次注入、跳过、施工单、放行、拦截、收尾退回、postflight 与技能加载/跳过。示例事件：

`inject`、`inject-skip`、`inject-cooldown`、`preflight`、`allowed`、`blocked`、`stop-nag`、`postflight`、`skill-blocked`、`skill-loaded`、`skill-skip`、`turn-closed-unverified`。

这些日志只写本地，包含任务描述、施工单与验证摘要；如果你把工作区同步到别处，请自行决定是否排除审计日志。

## 已知边界

- 这是工具调用层的守卫：脚本内部直接写文件、不经过工具分发的调用拦不住。
- 没有 `discipline_preflight` 工具的子代理自动放行；没有 `skill` 或 `skill_skip` 时技能门禁自动不拦。
- 回合状态与本会话已加载技能表保存在插件进程内存中；插件重载或 Host 重启后从新状态开始。
- 门禁强制“施工单与验证记录存在且不为空”，不验证检索质量或证据真实性；请结合审计日志与抽查。
- 匹配是关键词 + ASCII 词边界 + 得分阈值的轻量匹配，可能漏掉换了说法的表述；技能触发词需随新技能维护。
- 不是安全沙箱，不替代 DSH 的权限/沙箱控制；也不读取私有思考链。

更详细的设计说明见 [docs/DETAIL.md](docs/DETAIL.md)，版本记录见 [CHANGELOG.md](CHANGELOG.md)。

## 开发与测试

```sh
npm test
# 或
node test/core.test.mjs
node test/plugin-harness.test.mjs
```

测试不依赖任何个人工作区文件，使用 `examples/discipline/` 的 fixtures。仓库附带了 GitHub Actions 示例工作流 `examples/github-actions-test.yml`（Node 20 / 22 两套测试）；如果你的推送令牌有 `workflow` 权限，可把它复制到 `.github/workflows/test.yml` 启用。

## 致谢与灵感

设计方向受社区 guardrail / 流程门禁项目的启发，包括 [stop-that-shit](https://github.com/lennney/stop-that-shit)、[why-was-fable-banned](https://github.com/SihyeonJeon/why-was-fable-banned) 与 [failproofai](https://github.com/FailproofAI/failproofai)。本项目为独立实现，未复制这些项目的代码。

## License

[MIT](LICENSE)
