# discipline-gate

DSH host bundle：可配置的流程守卫——只在命中时注入工作区规则、已知问题与技能提示；改动前强制施工单，所有任务先答 `why`（为什么现在做/证据）与 `alternatives`（更轻/现成替代），`feature/ops/other` 或大改动另填 `value/scope/successCriteria/stopCondition`；收尾前强制验证登记；支持按你自己的文档分类建立 `doc-routes.json` 子领域路由，并在登记前校验必读文档是否用 `read` 实际读过。

- 功能、配置、文档路由与已知边界：[docs/DETAIL.md](docs/DETAIL.md)
- 发布仓库与通用示例（`examples/discipline/`）：<https://github.com/Sukaman/dsh-discipline-gate>
- 规则包（工作区配置，唯一事实来源）：`.dsh/discipline/rules.json`
- 技能触发词：`.dsh/discipline/skill-routes.json`
- 文档路由：`.dsh/discipline/doc-routes.json`（可选）
- 让别人一键装：发布仓库 README 有「让你的 Agent 安装（一句话）」的可复制指令（git clone → `plugin_manager install_bundle` 本地目录 → 确认 `application: applied` → 复制 examples 规则包）；市场收录后可用 Plugins → Discover 或 `/find-plugin`
- 测试：`test/core.test.mjs`（纯函数）、`test/plugin-harness.test.mjs`（钩子与门禁）

规则、技能触发词、文档分类与复盘内容全部由使用者的工作区提供，插件不内置任何个人环境或项目路径。改动本插件后请升 `package.json` 版本并追加 CHANGELOG。
