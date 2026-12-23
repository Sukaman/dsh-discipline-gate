/**
 * discipline-gate — per-turn discipline enforcement for DeepSeek Harness.
 *
 * - agent/pre-step       injects a short turn brief (matched red lines + review hits)
 * - tools/pre-execute    denies write/edit/patch/shell/CUA/plugin-manager until this
 *                        turn has a preflight record
 * - agent/turn-stopping  sends the turn back when it changed things without a
 *                        passing postflight record
 * - discipline_preflight / discipline_postflight are the model-facing tools
 *
 * The rule pack lives in the workspace (default: <workspace>/.dsh/discipline/rules.json).
 * Audit records append to <ruleDir>/audit.jsonl.
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  DEFAULT_GATE_TOOLS,
  canCloseTurn,
  defaultRules,
  docPathMatches,
  extractText,
  formatPostflightReceipt,
  formatPreflightReceipt,
  formatTurnBrief,
  freshTurnState,
  hasActionIntent,
  invalidateForMutation,
  matchDefects,
  matchDocRoutes,
  matchSkillCandidates,
  matchRules,
  normalizeText,
  parseDefects,
  recordPostflight,
  recordPreflight,
  truncate,
  unresolvedSkills,
  validatePreflightInput,
} from './lib/core.js'

export const name = 'discipline-gate'
export const inject = ['tools', 'workingDirectory', 'agents']

// No Config schema/export: config is read defensively below so the bundle needs
// zero package dependencies and can run from any workspace-local directory.
//   rulesDir:    absolute or cwd-relative rule-pack directory; '' = search upward
//   maxStopNags: how many times a turn may be sent back for missing/failed postflight (default 2)

const SOURCE_KIND = 'plugin:discipline-gate'
const PREFLIGHT_TOOL = 'discipline_preflight'
const POSTFLIGHT_TOOL = 'discipline_postflight'
const SKILL_SKIP_TOOL = 'skill_skip'
const TASK_TYPES = ['feature', 'fix', 'ops', 'data', 'doc', 'research', 'test', 'other']

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return value
}

/** Same shape createUserMessage produces in @deepseek-ai/dsh-llm; built locally to avoid cross-package imports. */
function noticeMessage(text, summary) {
  return deepFreeze(structuredClone({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: SOURCE_KIND,
      form: 'notice',
      summary: truncate(summary, 110),
    },
  }))
}

function findRuleDir(cwd, configured) {
  if (configured) {
    const dir = path.resolve(cwd || process.cwd(), configured)
    return fs.existsSync(path.join(dir, 'rules.json')) ? dir : null
  }
  let dir = cwd || process.cwd()
  for (let i = 0; i < 10; i++) {
    const candidate = path.join(dir, '.dsh', 'discipline')
    if (fs.existsSync(path.join(candidate, 'rules.json'))) return candidate
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

function loadPack(ruleDir) {
  const rulesPath = path.join(ruleDir, 'rules.json')
  const raw = JSON.parse(normalizeText(fs.readFileSync(rulesPath, 'utf8')))
  let skillRoutes = { enabled: false, enforce: false, maxSkillsPerTurn: 2, minScore: 2, triggers: {} }
  if (raw.skillRoutesFile) {
    try {
      const routesPath = path.resolve(ruleDir, raw.skillRoutesFile)
      if (fs.existsSync(routesPath)) {
        const routes = JSON.parse(normalizeText(fs.readFileSync(routesPath, 'utf8')))
        skillRoutes = {
          enabled: routes.enabled !== false,
          enforce: routes.enforce !== false,
          maxSkillsPerTurn: Number.isInteger(routes.maxSkillsPerTurn) ? routes.maxSkillsPerTurn : 2,
          minScore: Number.isFinite(Number(routes.minScore)) ? Number(routes.minScore) : 2,
          triggers: routes.triggers && typeof routes.triggers === 'object' ? routes.triggers : {},
        }
      }
    } catch {
      // A broken optional skill-routes file must not disable red-line gating.
    }
  }
  let defects = []
  if (raw.defectFile) {
    try {
      const defectFile = path.resolve(ruleDir, raw.defectFile)
      if (fs.existsSync(defectFile)) defects = parseDefects(fs.readFileSync(defectFile, 'utf8'))
    } catch {
      defects = []
    }
  }
  let docRoutes = { baseDocs: [], routes: [] }
  if (raw.docRoutesFile) {
    try {
      const docRoutesPath = path.resolve(ruleDir, raw.docRoutesFile)
      if (fs.existsSync(docRoutesPath)) {
        const loaded = JSON.parse(normalizeText(fs.readFileSync(docRoutesPath, 'utf8')))
        docRoutes = {
          baseDocs: Array.isArray(loaded.baseDocs) ? loaded.baseDocs : [],
          routes: Array.isArray(loaded.routes) ? loaded.routes : [],
        }
      }
    } catch {
      // Optional doc-routes; broken file must not disable red-line gating.
    }
  }
  return {
    ruleDir,
    rulesPath,
    raw,
    rules: Array.isArray(raw.rules) ? raw.rules : [],
    defects,
    skillRoutes,
    docRoutes,
    gateTools: new Set(Array.isArray(raw.gateTools) && raw.gateTools.length > 0 ? raw.gateTools : DEFAULT_GATE_TOOLS),
  }
}

function matchPack(pack, text, options = {}) {
  const maxRules = Number.isInteger(pack.raw.maxRulesPerTurn) ? pack.raw.maxRulesPerTurn : 5
  const maxDefects = Number.isInteger(pack.raw.maxDefectsPerTurn) ? pack.raw.maxDefectsPerTurn : 3
  let rules = matchRules(pack.rules, text, { max: maxRules, fields: options.fields })
  if (rules.length === 0) rules = defaultRules(pack, maxRules)
  const defects = matchDefects(pack.defects, text, pack.rules, { max: maxDefects })
  return { rules, defects, maxRules, maxDefects }
}

function appendAudit(ruleDir, record) {
  if (!ruleDir) return null
  try {
    fs.mkdirSync(ruleDir, { recursive: true })
    fs.appendFileSync(path.join(ruleDir, 'audit.jsonl'), `${JSON.stringify({ ts: new Date().toISOString(), ...record })}\n`, 'utf8')
    return null
  } catch (error) {
    return String(error?.message ?? error)
  }
}

export function apply(ctx, config) {
  const cfg = config ?? {}
  const states = new Map()
  const loadedSkills = new Map()
  const readDocs = new Map()
  const briefMemory = new Map()

  function loadedSet(agentId) {
    let set = loadedSkills.get(agentId)
    if (!set) {
      set = new Set()
      loadedSkills.set(agentId, set)
    }
    return set
  }

  function readSet(agentId) {
    let set = readDocs.get(agentId)
    if (!set) {
      set = new Set()
      readDocs.set(agentId, set)
    }
    return set
  }

  /** Record a successful `read` tool call as a workspace-relative doc path. */
  function recordReadDoc(agent, filePath) {
    const rawPath = String(filePath ?? '').trim()
    if (!rawPath) return null
    const cwd = cwdOf(agent)
    const ruleDir = findRuleDir(cwd, cfg.rulesDir)
    let root = cwd
    if (ruleDir && path.basename(ruleDir) === 'discipline' && path.basename(path.dirname(ruleDir)) === '.dsh') {
      root = path.resolve(ruleDir, '..', '..')
    } else {
      const discovered = findRuleDir(cwd, '')
      if (discovered) root = path.resolve(discovered, '..', '..')
    }
    const abs = path.isAbsolute(rawPath) ? rawPath : path.resolve(cwd, rawPath)
    let rel = path.relative(root, abs).replace(/\\/g, '/')
    if (rel.startsWith('..')) rel = abs.replace(/\\/g, '/')
    readSet(agent.id).add(rel.toLowerCase())
    return rel
  }

  function skillsService() {
    try {
      return typeof ctx.get === 'function' ? ctx.get('skills') : ctx.skills
    } catch {
      return undefined
    }
  }

  async function listSkillCatalog(agent, signal) {
    const svc = skillsService()
    if (!svc || typeof svc.list !== 'function') return []
    try {
      const wd = ctx.workingDirectory
      const host = wd && typeof wd.host === 'function' ? wd.host(agent.session) : undefined
      let lookup
      if (host !== undefined) {
        lookup = { cwd: host.cwd, host: host.id, signal, scope: agent }
      } else {
        let cwd = cwdOf(agent)
        try {
          if (wd && typeof wd.ensure === 'function') cwd = await wd.ensure(agent, signal)
        } catch {}
        lookup = { cwd, signal, scope: agent }
      }
      const list = await svc.list(lookup)
      return Array.isArray(list) ? list : []
    } catch {
      return []
    }
  }

  function cwdOf(agent) {
    try {
      const cwd = ctx.workingDirectory.get(agent.session)
      if (cwd) return cwd
    } catch {
      // fall through to process cwd
    }
    return process.cwd()
  }

  function turnOf(agent) {
    try {
      const boundary = ctx.agents.turnBoundaryOf(agent.session)
      if (Number.isFinite(boundary?.lastTurn)) return boundary.lastTurn
    } catch {
      // fall through
    }
    return 0
  }

  function stateFor(agent, turn) {
    let state = states.get(agent.id)
    if (!state || state.turn !== turn) {
      state = freshTurnState(turn)
      states.set(agent.id, state)
    }
    return state
  }

  function gateToolAvailable(agent) {
    try {
      return !!ctx.tools.get(PREFLIGHT_TOOL, agent)
    } catch {
      return false
    }
  }

  // ---------------------------------------------------------------- tools
  ctx.tools.register({
    name: PREFLIGHT_TOOL,
    description:
      '纪律守门 · 开工施工单。每轮第一次写文件、改文件、打补丁、跑终端命令、用 CUA 或装插件之前必须先调用本工具登记施工单；未登记时这些工具会被拒绝。'
      + '任务类型 taskType: feature=新增功能, fix=修 bug, ops=配置/运维/安装, data=数据整理, doc=写作/文档, research=调研/问答, test=测试验证, other=其他。'
      + '所有任务必填 why（为什么现在做：具体现象/证据/不做后果，至少 8 字，禁止只写“优化一下/提升体验”）与 alternatives（更轻/现成/更小的替代及取舍：不做/现有工具/配置/最小修补/修根因，至少 8 字）。'
      + 'feature / ops / other 或大改动（重构、迁移、换方案、批量、新模块等）另必填 value（解决谁的什么问题/预期收益，至少 8 字）、scope（最小交付范围与不做什么）、successCriteria（可验证的成功标准）、stopCondition（停止/回滚条件）。'
      + 'existing 必须写清现成方案与缺陷复盘的检索结论：搜了什么、用了哪个成熟库/原生能力/已有实现，或为什么现成不够必须自写。'
      + 'reviewedDocs 必填数组：本轮已经用 read 工具实际读过的必读文档相对路径（例如 ["README.md","DELIVERY.md","DEFECTS.md"]）；文档路由由 .dsh/discipline/doc-routes.json 按任务关键词决定，未实际读过的必读文档会导致登记被拒绝并列明缺哪份。'
      + 'verify 写清完成后的验证方式：跑什么命令、看什么结果。登记后工具会返回本轮命中的红线与相关复盘；请先把施工单压缩成 3–5 行给用户看，再开始改动。',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: '一句话写清本轮要达成什么（不是“开始做”）' },
        taskType: { type: 'string', enum: TASK_TYPES, description: '本轮任务类型' },
        why: { type: 'string', description: '必填：为什么现在做（具体现象/证据/不做后果，至少 8 字；禁止只写优化一下/提升体验）' },
        alternatives: { type: 'string', description: '必填：更轻/现成/更小的替代及取舍（如不做/现有工具/配置/最小修补/修根因，至少 8 字）' },
        existing: { type: 'string', description: '现成方案/复盘检索结论：查了什么、采用了什么或为什么现成不够；不能只写“无/不适用”' },
        value: { type: 'string', description: 'feature/ops/other 或大改动必填：解决谁的什么问题/预期收益（至少 8 字）' },
        scope: { type: 'string', description: 'feature/ops/other 或大改动必填：最小交付范围与明确不做什么' },
        successCriteria: { type: 'string', description: 'feature/ops/other 或大改动必填：可验证的成功标准' },
        stopCondition: { type: 'string', description: 'feature/ops/other 或大改动必填：什么情况停止/回滚' },
        verify: { type: 'string', description: '完成后的验证方式：跑什么命令、看什么结果、覆盖哪些入口' },
        reviewedDocs: { type: 'array', items: { type: 'string' }, description: '必填：本轮用 read 工具实际读过的文档相对路径（如 README.md、DELIVERY.md、DEFECTS.md）；未命中文档路由时传 []' },
      },
      required: ['task', 'taskType', 'why', 'alternatives', 'existing', 'verify', 'reviewedDocs'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) throw new Error('discipline_preflight: 需要在一个 Agent 会话中调用。')
      const checked = validatePreflightInput(args)
      if (!checked.ok) throw new Error(checked.error)
      const value = checked.value
      const cwd = cwdOf(agent)
      const ruleDir = findRuleDir(cwd, cfg.rulesDir)
      if (!ruleDir) return '未找到 .dsh/discipline/rules.json，本轮不受纪律守门约束（请确认当前工作目录是否是配置了规则包的工作区）。'
      let pack
      try {
        pack = loadPack(ruleDir)
      } catch (error) {
        throw new Error(`discipline_preflight: 读取规则包失败：${error?.message ?? error}`)
      }
      const turn = turnOf(agent)
      const routeText = [value.task, value.taskType, value.why, value.alternatives, value.existing, value.value, value.scope, value.successCriteria, value.stopCondition, value.verify].filter(Boolean).join('\n')
      const ruleFields = {
        task: value.task,
        taskType: value.taskType,
        why: value.why,
        alternatives: value.alternatives,
        existing: value.existing,
        value: value.value,
        scope: value.scope,
        successCriteria: value.successCriteria,
        stopCondition: value.stopCondition,
        verify: value.verify,
      }
      const docMatch = matchDocRoutes(pack.docRoutes, routeText)
      const requiredDocs = docMatch.docs
      const actualRead = readSet(agent.id)
      const missingActual = requiredDocs.filter((d) => ![...actualRead].some((entry) => docPathMatches(entry, d)))
      const missingDeclared = requiredDocs.filter((d) => !value.reviewedDocs.some((entry) => docPathMatches(entry, d)))
      if (missingActual.length > 0 || missingDeclared.length > 0) {
        const parts = []
        if (missingActual.length > 0) parts.push(`以下必读文档尚未用 read 工具实际读过：${missingActual.join('、')}`)
        if (missingDeclared.length > 0) parts.push(`reviewedDocs 未列出：${missingDeclared.join('、')}`)
        appendAudit(ruleDir, {
          event: 'preflight-blocked-docs',
          sessionId: String(agent.id),
          turn,
          routes: docMatch.routes.map((r) => r.id),
          missingActual,
          missingDeclared,
          reviewedDocs: value.reviewedDocs,
        })
        throw new Error(`discipline_preflight: ${parts.join('；')}。请先用 read 工具读这些文件，把相对路径写进 reviewedDocs 后再调用（命中路由：${docMatch.routes.map((r) => r.id).join(', ') || 'base'}）。`)
      }
      const matched = matchPack(pack, routeText, { fields: ruleFields })
      const state = stateFor(agent, turn)
      recordPreflight(state, { ...value, requiredDocs, rules: matched.rules.map((r) => r.id), defects: matched.defects.map((d) => d.defect.title) })
      const auditError = appendAudit(ruleDir, {
        event: 'preflight',
        sessionId: String(agent.id),
        turn,
        ...value,
        requiredDocs,
        docRoutes: docMatch.routes.map((r) => r.id),
        rules: matched.rules.map((r) => r.id),
        defects: matched.defects.map((d) => d.defect.title),
      })
      const receipt = formatPreflightReceipt({
        turn,
        ...value,
        requiredDocs,
        rules: matched.rules,
        defects: matched.defects,
        maxDefects: matched.maxDefects,
        auditError,
      })
      const pendingSkills = unresolvedSkills(state, loadedSet(agent.id))
      if (pendingSkills.length > 0) {
        return `${receipt}\n候选技能：${pendingSkills.join('、')} —— 先 skill({name}) 读说明；不适用则 skill_skip(skill, reason)。`
      }
      return receipt
    },
  })

  ctx.tools.register({
    name: POSTFLIGHT_TOOL,
    description:
      '纪律守门 · 收尾验证登记。本轮有任何写入、补丁、终端命令、CUA 或插件安装之后，收尾前必须调用一次并给出实际验证证据。'
      + 'checks 写明真的跑过的命令/测试和看到的结果（不能写“已验证”这种空话）；passed=false 时说明验证未通过，守门会在回合收尾时退回要求修复后重试。',
    parameters: {
      type: 'object',
      properties: {
        passed: { type: 'boolean', description: '验证是否通过' },
        checks: { type: 'string', description: '实际验证证据：跑了什么命令、看了什么输出/状态/哈希/URL' },
      },
      required: ['passed', 'checks'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) throw new Error('discipline_postflight: 需要在一个 Agent 会话中调用。')
      const checks = String(args?.checks ?? '').trim()
      const passed = args?.passed === true
      if (checks.length < 6) throw new Error('discipline_postflight: checks 至少写清跑了什么命令/看了什么结果（不少于 6 个字），不能只写“已验证”。')
      const cwd = cwdOf(agent)
      const ruleDir = findRuleDir(cwd, cfg.rulesDir)
      if (!ruleDir) return '未找到 .dsh/discipline/rules.json，无需登记 postflight。'
      const turn = turnOf(agent)
      const state = states.get(agent.id)
      if (!state || state.turn !== turn || !state.preflight) {
        throw new Error('discipline_postflight: 本轮还没有施工单，请先调用 discipline_preflight。')
      }
      recordPostflight(state, passed, checks)
      if (passed) state.stopNags = 0
      const auditError = appendAudit(ruleDir, { event: 'postflight', sessionId: String(agent.id), turn, passed, checks })
      const receipt = formatPostflightReceipt({ turn, passed, checks })
      return auditError ? `${receipt}\n（审计日志写入失败：${auditError}）` : receipt
    },
  })

  // ------------------------------------------------------ skill skip tool
  ctx.tools.register({
    name: SKILL_SKIP_TOOL,
    description:
      '纪律守门 · 技能不适用声明。当本轮提示或门禁指出命中某个技能、但你确认它不适用于当前任务时调用：记录技能名和一句原因，本轮即可继续。'
      + '优先先调用 skill({name}) 读说明再决定。',
    parameters: {
      type: 'object',
      properties: {
        skill: { type: 'string', description: '命中的技能名' },
        reason: { type: 'string', description: '一句话说明为什么不适用（不少于 4 个字）' },
      },
      required: ['skill', 'reason'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) throw new Error('skill_skip: 需要在一个 Agent 会话中调用。')
      const skill = String(args?.skill ?? '').trim()
      const reason = String(args?.reason ?? '').trim()
      if (!skill) throw new Error('skill_skip: skill 不能为空。')
      if (reason.length < 4) throw new Error('skill_skip: reason 至少写清为什么不适用（不少于 4 个字）。')
      const turn = turnOf(agent)
      const state = stateFor(agent, turn)
      if (!Array.isArray(state.skippedSkills)) state.skippedSkills = []
      if (!state.skippedSkills.includes(skill)) state.skippedSkills.push(skill)
      const ruleDir = findRuleDir(cwdOf(agent), cfg.rulesDir)
      if (ruleDir) appendAudit(ruleDir, { event: 'skill-skip', sessionId: String(agent.id), turn, skill, reason })
      return `已记录本轮跳过技能 ${skill}：${reason}`
    },
  })

  // ------------------------------------------------- per-turn pre-step brief
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    try {
      const { agent, messages, turn, step, signal } = payload
      const ruleDir = findRuleDir(cwdOf(agent), cfg.rulesDir)
      if (!ruleDir) return decision
      const pack = loadPack(ruleDir)
      const state = stateFor(agent, turn)
      if (state.injected) return decision
      const taskText = messages
        .filter((m) => m?.source?.kind !== SOURCE_KIND)
        .map((m) => extractText(m?.content))
        .join('\n')
        .trim()
      if (!taskText) return decision
      state.injected = true

      // Match the live skill catalog every turn before deciding to inject, so
      // the mutation gate knows candidates even when the notice stays silent.
      let skills = []
      if (pack.skillRoutes.enabled) {
        const catalog = await listSkillCatalog(agent, signal)
        skills = matchSkillCandidates(catalog, pack.skillRoutes.triggers, taskText, {
          max: pack.skillRoutes.maxSkillsPerTurn,
          minScore: pack.skillRoutes.minScore,
          loaded: [...loadedSet(agent.id)],
        })
      }
      state.skillCandidates = skills.map((s) => s.name)

      const proactive = pack.raw.proactive && typeof pack.raw.proactive === 'object' ? pack.raw.proactive : {}
      const maxRules = Number.isInteger(proactive.maxRules) ? proactive.maxRules : 3
      const maxDefects = Number.isInteger(proactive.maxDefects) ? proactive.maxDefects : 2
      const minRuleScore = Number.isFinite(Number(proactive.minRuleScore)) ? Number(proactive.minRuleScore) : 2
      const cooldown = Number.isInteger(proactive.cooldownTurns) ? proactive.cooldownTurns : 2
      const action = hasActionIntent(taskText)
      const specific = matchRules(pack.rules.filter((r) => !r.always), taskText, { max: maxRules, minScore: minRuleScore, includeAlways: false })

      // Pure questions and chat stay silent when there is no action intent and
      // no concrete red-line hit. The gate still fires if tools are used later.
      if (!action && specific.length === 0) {
        appendAudit(ruleDir, { event: 'inject-skip', sessionId: String(agent.id), turn, step, reason: 'no-action-or-rule', skills: state.skillCandidates })
        return decision
      }

      // R3（不重复造轮子 + 先查复盘）是每条动作提示里的常驻红线，
      // 其他专项红线排在它后面；不再只在“没命中具体规则”时才补。
      const r3 = pack.rules.find((r) => r.id === 'R3')
      let briefRules = specific.filter((r) => r.id !== 'R3').slice(0, maxRules)
      if (r3) briefRules = [r3, ...briefRules].slice(0, maxRules)
      const defects = matchDefects(pack.defects, taskText, pack.rules, { max: maxDefects })
      const docMatch = matchDocRoutes(pack.docRoutes, taskText)
      const brief = formatTurnBrief({
        rules: briefRules,
        defects,
        skills,
        documents: docMatch.docs,
        maxDefects,
        maxSkills: pack.skillRoutes.maxSkillsPerTurn,
      })
      const mem = briefMemory.get(agent.id)
      if (skills.length === 0 && mem && mem.sig === brief && turn > mem.turn && turn - mem.turn <= cooldown) {
        appendAudit(ruleDir, { event: 'inject-cooldown', sessionId: String(agent.id), turn, step })
        return decision
      }
      briefMemory.set(agent.id, { sig: brief, turn })
      appendAudit(ruleDir, {
        event: 'inject',
        sessionId: String(agent.id),
        turn,
        step,
        rules: briefRules.map((r) => r.id),
        defects: defects.map((d) => d.defect.title),
        skills: skills.map((s) => s.name),
        documents: docMatch.docs,
        docRoutes: docMatch.routes.map((r) => r.id),
      })
      return { ...decision, messages: [...decision.messages, noticeMessage(brief, '纪律守门：本轮提示')] }
    } catch (error) {
      // Never break a step because the rule pack could not be read; surface once in host log.
      try { console.warn('[discipline-gate] pre-step injection skipped:', error?.message ?? error) } catch {}
      return decision
    }
  })

  // -------------------------------------------------------- mutation gate
  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      const agent = exec.agent
      if (!agent) return next()
      const cwd = cwdOf(agent)
      const ruleDir = findRuleDir(cwd, cfg.rulesDir)
      if (!ruleDir) return next()
      const pack = loadPack(ruleDir)
      if (!pack.gateTools.has(exec.name)) return next()
      if (!gateToolAvailable(agent)) return next()
      const turn = turnOf(agent)
      const state = stateFor(agent, turn)
      if (state.preflight) {
        if (pack.skillRoutes.enforce && state.skillCandidates.length > 0) {
          const unresolved = unresolvedSkills(state, loadedSet(agent.id))
          let skillToolsAvailable = false
          try {
            skillToolsAvailable = !!ctx.tools.get('skill', agent) && !!ctx.tools.get(SKILL_SKIP_TOOL, agent)
          } catch {}
          if (unresolved.length > 0 && skillToolsAvailable) {
            appendAudit(ruleDir, { event: 'skill-blocked', sessionId: String(agent.id), turn, tool: exec.name, skills: unresolved })
            const first = unresolved[0]
            return {
              kind: 'deny',
              reason:
                `【纪律守门 · 技能未读】本轮命中技能：${unresolved.join('、')}。`
                + `先调用 skill({name:"${first}"}) 读完整说明；若确认不适用，调用 ${SKILL_SKIP_TOOL}({skill:"${first}", reason:"..."}) 后再继续。`,
              info: { name: 'discipline-gate', code: 'DISCIPLINE_SKILL_UNREAD' },
            }
          }
        }
        invalidateForMutation(state)
        appendAudit(ruleDir, { event: 'allowed', sessionId: String(agent.id), turn, tool: exec.name })
        return next()
      }
      appendAudit(ruleDir, { event: 'blocked', sessionId: String(agent.id), turn, tool: exec.name })
      return {
        kind: 'deny',
        reason:
          `【纪律守门】本轮（第 ${turn} 轮）还没有登记施工单，已拒绝 ${exec.name}。`
          + `请先调用 ${PREFLIGHT_TOOL}，填写 task、taskType、why（为什么现在做/具体证据）、alternatives（更轻/现成替代及取舍）、existing（现成方案与复盘检索结论）、verify（验证方式）、reviewedDocs（read 实际读过的必读文档）；新功能/大改另填 value/scope/successCriteria/stopCondition；先读 pre-step 提示的必读文档，登记并看完返回的红线/复盘后再执行。`,
        info: { name: 'discipline-gate', code: 'DISCIPLINE_PREFLIGHT_REQUIRED' },
      }
    } catch (error) {
      try { console.warn('[discipline-gate] pre-execute check skipped:', error?.message ?? error) } catch {}
      return next()
    }
  })

  // ------------------------------------------------- observe skill loading
  ctx.on('tools/result', (exec, result) => {
    try {
      if (result?.isError || !exec?.agent) return
      if (exec.name === 'skill') {
        const name = String(exec.arguments?.name ?? '').trim()
        if (!name) return
        loadedSet(exec.agent.id).add(name)
        const ruleDir = findRuleDir(cwdOf(exec.agent), cfg.rulesDir)
        if (ruleDir) appendAudit(ruleDir, { event: 'skill-loaded', sessionId: String(exec.agent.id), skill: name })
      } else if (exec.name === 'read') {
        const filePath = String(exec.arguments?.file_path ?? '').trim()
        const recorded = recordReadDoc(exec.agent, filePath)
        const ruleDir = findRuleDir(cwdOf(exec.agent), cfg.rulesDir)
        if (ruleDir && recorded) appendAudit(ruleDir, { event: 'doc-read', sessionId: String(exec.agent.id), doc: recorded })
      }
    } catch {}
  })

  // ------------------------------------------------------- turn-stop guard
  ctx.on('agent/turn-stopping', (payload) => {
    try {
      const { agent, turn } = payload
      const state = states.get(agent.id)
      if (!state || state.turn !== turn) return
      if (canCloseTurn(state)) return
      const ruleDir = findRuleDir(cwdOf(agent), cfg.rulesDir)
      if (!ruleDir) return
      const maxNags = Number.isFinite(cfg.maxStopNags) ? Math.max(0, Math.floor(cfg.maxStopNags)) : 2
      if (state.stopNags >= maxNags) {
        appendAudit(ruleDir, { event: 'turn-closed-unverified', sessionId: String(agent.id), turn, nags: state.stopNags })
        return
      }
      state.stopNags += 1
      const why = state.postflight && state.postflight.passed === false
        ? '上次 discipline_postflight 登记为未通过'
        : '本轮已有写入/补丁/终端/CUA/插件安装操作，但没有验证通过的 postflight 记录'
      const text =
        `【纪律守门 · 收尾退回】${why}。`
        + `请完成验证后调用 ${POSTFLIGHT_TOOL}（passed: true/false，checks: 实际跑过的命令与看到的结果）；`
        + '验证未通过就先修复，不要直接声称完成。'
      agent.steer(noticeMessage(text, '纪律守门：收尾前需要 postflight 验证'))
      appendAudit(ruleDir, { event: 'stop-nag', sessionId: String(agent.id), turn, attempt: state.stopNags })
    } catch (error) {
      try { console.warn('[discipline-gate] turn-stop check skipped:', error?.message ?? error) } catch {}
    }
  })

  ctx.on('agent/disposed', ({ agent }) => {
    states.delete(agent.id)
    loadedSkills.delete(agent.id)
    readDocs.delete(agent.id)
    briefMemory.delete(agent.id)
  })
}
