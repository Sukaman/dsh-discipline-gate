/**
 * Pure helpers for discipline-gate: rule matching, defect matching, receipt and
 * turn-state formatting. No DSH imports here so the logic can be unit-tested
 * with a plain Node runtime.
 */

export const DEFAULT_GATE_TOOLS = ['write', 'edit', 'apply_patch', 'pwsh', 'bash', 'cua_run_code', 'plugin_manager']

export function normalizeText(value) {
  return String(value ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
}

/** Extract plain text from DSH message content blocks. */
export function extractText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => (block && typeof block.text === 'string' ? block.text : ''))
    .filter(Boolean)
    .join('\n')
}

export function truncate(value, max = 72) {
  const text = String(value ?? '')
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

export function isAsciiKeyword(keyword) {
  return /^[a-z0-9_+#.-]+$/i.test(keyword)
}

/**
 * Match one keyword in already-lowercased text. ASCII keywords use ASCII word
 * boundaries so `js` cannot match inside `json` or `git` inside `digital`.
 * Chinese keywords stay substring matches.
 */
export function keywordMatches(hay, raw) {
  return keywordPositions(hay, raw).length > 0
}

/** All start positions where a keyword occurs (ASCII keywords keep word boundaries). */
function keywordPositions(hay, raw) {
  const k = String(raw ?? '').toLowerCase()
  if (!k) return []
  const positions = []
  if (!isAsciiKeyword(k)) {
    let from = 0
    while (from <= hay.length) {
      const at = hay.indexOf(k, from)
      if (at < 0) break
      positions.push(at)
      from = at + Math.max(1, k.length)
    }
    return positions
  }
  const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(?<![a-z0-9_])${escaped}(?![a-z0-9_])`, 'g')
  let match
  while ((match = re.exec(hay)) !== null) {
    positions.push(match.index)
    if (match.index === re.lastIndex) re.lastIndex++
  }
  return positions
}

const NEGATION_CUES = /(?:只读|无需|无须|不用|不必|不要|不涉及|没有|未|没|不|勿|(?<![分特区别告级类性个差派辨识])别)/g
const NEGATION_EXEMPT_AFTER = /^(?:断|仅|止|过|如|容|得|妨|管|论|然|由|禁|免|来)/
const CONTRAST_AFTER_CUE = /(?:但|而是|只|直接|改为|改成|仍然|仍|转而|才)/

/**
 * Whether the keyword occurrence at `index` sits inside a negated clause
 * ("不改配置", "无需重建", "只读检查发布"), stopping at punctuation. A
 * contrast marker between the negation cue and the keyword ends that scope
 * ("不改代码直接重构" keeps 重构 positive).
 */
export function isNegatedAt(hay, index) {
  let start = index
  while (start > 0 && !/[，。；;！!？?\n]/.test(hay[start - 1])) start--
  const prefix = hay.slice(start, index)
  if (!prefix || /不得不$/.test(prefix)) return false
  let cue = null
  NEGATION_CUES.lastIndex = 0
  let match
  while ((match = NEGATION_CUES.exec(prefix)) !== null) {
    const end = match.index + match[0].length
    if (match[0] === '不' && NEGATION_EXEMPT_AFTER.test(prefix.slice(end))) continue
    cue = { start: match.index, end }
  }
  if (!cue) return false
  return !CONTRAST_AFTER_CUE.test(prefix.slice(cue.end))
}

/**
 * Polarity-aware keyword match. Without `ignoreNegated` this is identical to
 * keywordMatches; with it, at least one non-negated occurrence must exist.
 */
export function keywordMatchesPolar(hay, raw, { ignoreNegated = false } = {}) {
  const positions = keywordPositions(hay, raw)
  if (!ignoreNegated) return positions.length > 0
  return positions.some((at) => !isNegatedAt(hay, at))
}

/** Split DEFECTS.md into entries keyed by its level-2 headings. */
export function parseDefects(markdown) {
  const text = normalizeText(markdown)
  const chunks = text.split(/^## +/m)
  const defects = []
  for (let i = 1; i < chunks.length; i++) {
    const chunk = chunks[i]
    const nl = chunk.indexOf('\n')
    const title = (nl < 0 ? chunk : chunk.slice(0, nl)).trim()
    const body = (nl < 0 ? '' : chunk.slice(nl + 1)).trim()
    if (title) defects.push({ title, body })
  }
  return defects
}

/**
 * Score rules against the turn text. Rules marked `always` are kept even when
 * no keyword hit, replacing the lowest ranked keyword match if the list is full.
 */
export function matchRules(rules, text, { max = 5, minScore = 0, includeAlways = true, fields = null } = {}) {
  const hay = String(text ?? '').toLowerCase()
  const limit = Math.max(1, Number(max) || 5)
  const floor = Number.isFinite(Number(minScore)) ? Number(minScore) : 0
  const scored = []
  rules.forEach((rule, index) => {
    const scopeNames = Array.isArray(rule.matchFields) ? rule.matchFields : []
    const ignored = Array.isArray(rule.ignorePhrases)
      ? rule.ignorePhrases.map((phrase) => String(phrase ?? '').toLowerCase()).filter(Boolean)
      : []
    const mask = (value) => ignored.reduce((text, phrase) => text.replaceAll(phrase, ' '), String(value ?? ''))
    const fieldHay = (field) => mask(String(fields[field] ?? '').toLowerCase())
    const scopedHay = fields && scopeNames.length > 0
      ? scopeNames.map(fieldHay).join('\n')
      : mask(hay)
    const ignoreNegated = rule.ignoreNegated === true
    const keywords = Array.isArray(rule.keywords) ? rule.keywords : []
    const groups = Array.isArray(rule.requireGroups)
      ? rule.requireGroups.filter((group) => Array.isArray(group) && group.length > 0)
      : []
    let score = 0
    const hits = []
    for (const raw of keywords) {
      const k = String(raw).toLowerCase()
      if (k && keywordMatchesPolar(scopedHay, raw, { ignoreNegated })) {
        score += k.length >= 3 ? 2 : 1
        hits.push(raw)
      }
    }
    // requireGroups is AND across groups, OR within each group. With structured
    // preflight fields, all groups must be satisfied inside one field so a
    // domain word in task cannot pair with an action word in unrelated prose.
    if (groups.length > 0) {
      const satisfiesGroups = (candidate) => groups.every((group) => group.some((raw) => keywordMatchesPolar(candidate, raw, { ignoreNegated })))
      const ok = fields && scopeNames.length > 0
        ? scopeNames.some((field) => satisfiesGroups(fieldHay(field)))
        : satisfiesGroups(scopedHay)
      if (!ok) score = 0
    }
    if (score === 0) hits.length = 0
    if (rule.always) score += 0.5
    const keywordQualified = score > 0 && score >= floor
    if (keywordQualified || (includeAlways && rule.always)) scored.push({ rule, score, hits, index })
  })
  scored.sort((a, b) => b.score - a.score || a.index - b.index)
  const picked = scored.slice(0, limit).map((item) => item.rule)
  if (includeAlways) {
    for (const item of scored) {
      if (!item.rule.always || picked.includes(item.rule)) continue
      if (picked.length >= limit) picked[picked.length - 1] = item.rule
      else picked.push(item.rule)
    }
  }
  return picked
}

/** Pick default rules by id when the text matched nothing. */
export function defaultRules(pack, max = 5) {
  const ids = Array.isArray(pack?.defaultRuleIds) ? pack.defaultRuleIds : []
  const rules = Array.isArray(pack?.rules) ? pack.rules : []
  return rules.filter((rule) => ids.includes(rule.id)).slice(0, max)
}

/**
 * Find 缺陷复盘 entries related to the turn text. Matching uses both the rules'
 * curated vocabulary and literal title phrases, so new review entries need no
 * index edit as long as their heading carries the words the task uses.
 */
export function matchDefects(defects, text, rules = [], { max = 3 } = {}) {
  const hay = String(text ?? '').toLowerCase()
  const tokens = new Set()
  for (const rule of rules) {
    for (const raw of Array.isArray(rule.keywords) ? rule.keywords : []) {
      const k = String(raw).toLowerCase()
      if (k.length >= 2 && keywordMatches(hay, raw)) tokens.add(k)
    }
  }
  for (const m of hay.matchAll(/[a-z][a-z0-9_+#.-]{2,}/g)) tokens.add(m[0])
  const active = [...tokens]
  const scored = []
  defects.forEach((defect, index) => {
    const title = defect.title.toLowerCase()
    const body = defect.body.toLowerCase()
    let score = 0
    const hits = []
    for (const k of active) {
      if (title.includes(k)) {
        score += k.length >= 3 ? 3 : 2
        hits.push(k)
      } else if (body.includes(k)) {
        score += 1
        hits.push(k)
      }
    }
    const phrases = title
      .split(/[：:·、，,（）()\s—\-“”"《》/]+/)
      .filter((p) => p.length >= 2)
    for (const p of phrases) {
      if (hay.includes(p) && !hits.includes(p)) {
        score += 4
        hits.push(p)
      }
    }
    if (score > 0) scored.push({ defect, score, hits, index })
  })
  scored.sort((a, b) => b.score - a.score || a.index - b.index)
  return scored.slice(0, Math.max(1, Number(max) || 3))
}

const ACTION_RE = /(修改|修复|新增|添加|加个|加上|删除|删掉|移除|重构|实现|开发|写一个|写个|写份|写一篇|撰写|做一个|做个|创建|生成|运行|执行|跑一下|构建|编译|测试|部署|发布|安装|装一下|配置|升级|迁移|排查|调试|优化|整理|转换|导出|导入|下载|上传|抓取|爬取|截图|点击|操作|开始做|帮我|麻烦|fix|implement|refactor|build|deploy|install|upgrade|migrate|debug|create|generate|write|edit|modify|update|run|test|click|screenshot)/i

/**
 * Whether the turn looks like it asks for work rather than an explanation.
 * Pure questions ("X 有用吗", "Y 怎么处理") return false so pre-step stays silent.
 */
export function hasActionIntent(text) {
  const t = String(text ?? '').trim()
  if (!t) return false
  const strong = /(开始做|动手做|直接做|帮我\s*(改|修|做|写|建|装|删|跑|生成|创建|处理|优化)|请\s*(改|修复|实现|创建|生成|运行|安装|写|做)|写一个|写个|做一个|做个|优化一下|改一下|修一下|做一下|搞一下)/i.test(t)
  if (strong) return true
  const interrogative = /(怎么|如何|为什么|是什么|什么意思|有什么用|区别|是否|能否|能不能|可不可以|吗|呢|么)/.test(t) || /[?？]\s*$/.test(t)
  if (interrogative) return false
  return ACTION_RE.test(t)
}

/** Short review label for proactive notices: "BUG-01 示例缺陷…" */
export function shortDefectLabel(title, max = 22) {
  const text = String(title ?? '')
  const m = text.match(/BUG-\d+/)
  if (!m) return truncate(text, max)
  const rest = text.split(/[:：]/).slice(1).join('：').replace(/[（(][^）)]*[）)]/g, '').trim()
  return `${m[0]} ${truncate(rest, max)}`
}

/** Compact per-turn notice injected by agent/pre-step only when it has signal. */
export function formatTurnBrief({ rules = [], defects = [], skills = [], documents = [], maxDefects = 2, maxSkills = 2, maxDocs = 5 } = {}) {
  const lines = ['【纪律守门】先 discipline_preflight 再动手（必填 why/alternatives；新功能/大改另填 value/scope/successCriteria/stopCondition）']
  if (rules.length > 0) lines.push(`红线：${rules.slice(0, 3).map((r) => `${r.id} ${r.title}`).join('；')}`)
  if (documents.length > 0) {
    lines.push(`先读：${documents.slice(0, maxDocs).map((d) => `\`${d}\``).join('、')} → 读后把路径写进 reviewedDocs`)
  }
  if (skills.length > 0) {
    const list = skills.slice(0, maxSkills).map((s) => `${s.name}（${truncate(s.why ?? '', 24)}）`).join('；')
    lines.push(`技能：${list} → 先 skill({name}) 读说明；不适用调 skill_skip(skill, reason)`)
  }
  if (defects.length > 0) lines.push(`复盘：${defects.slice(0, maxDefects).map((d) => shortDefectLabel(d.defect.title)).join('；')}`)
  lines.push('完成后 discipline_postflight 登记验证')
  return lines.join('\n')
}

/**
 * Match live skill summaries against curated triggers. Already-loaded skills
 * are skipped. Each candidate carries a short `why` for the injected notice.
 */
export function matchSkillCandidates(catalog, triggers, text, { max = 2, minScore = 2, loaded = [] } = {}) {
  const hay = String(text ?? '').toLowerCase()
  const done = new Set(loaded ?? [])
  const limit = Math.max(1, Number(max) || 2)
  const floor = Number.isFinite(Number(minScore)) ? Number(minScore) : 2
  const scored = []
  const list = Array.isArray(catalog) ? catalog : []
  list.forEach((skill, index) => {
    const name = String(skill?.name ?? '')
    if (!name || done.has(name)) return
    const trigger = triggers?.[name]
    const keywords = Array.isArray(trigger?.keywords) ? trigger.keywords : []
    let score = 0
    const hits = []
    if (hay.includes(name.toLowerCase())) {
      score += 4
      hits.push(name)
    }
    for (const raw of keywords) {
      const k = String(raw).toLowerCase()
      if (k && keywordMatches(hay, raw)) {
        score += k.length >= 3 ? 2 : 1
        hits.push(raw)
      }
    }
    if (score >= floor) {
      scored.push({
        name,
        description: String(skill?.description ?? ''),
        score,
        hits,
        why: String(trigger?.summary || hits.slice(0, 2).join('、') || skill?.description || ''),
        index,
      })
    }
  })
  scored.sort((a, b) => b.score - a.score || a.index - b.index)
  return scored.slice(0, limit).map(({ index, ...rest }) => rest)
}

/** Skill candidates of this turn that were neither loaded in this session nor skipped. */
export function unresolvedSkills(state, loaded) {
  const candidates = Array.isArray(state?.skillCandidates) ? state.skillCandidates : []
  const skipped = new Set(Array.isArray(state?.skippedSkills) ? state.skippedSkills : [])
  const done = loaded && typeof loaded.has === 'function' ? loaded : new Set()
  return candidates.filter((name) => !done.has(name) && !skipped.has(name))
}

/**
 * Match task text against the document route table. Returns the union of
 * baseDocs and docs of every matched route, plus which routes matched.
 */
export function matchDocRoutes(docRoutes, text) {
  const hay = String(text ?? '').toLowerCase()
  const base = Array.isArray(docRoutes?.baseDocs) ? docRoutes.baseDocs.map((d) => String(d).trim()).filter(Boolean) : []
  const docs = new Set(base)
  const routes = []
  for (const route of Array.isArray(docRoutes?.routes) ? docRoutes.routes : []) {
    const keywords = Array.isArray(route?.keywords) ? route.keywords : []
    const hits = keywords.filter((k) => keywordMatches(hay, k))
    if (hits.length === 0) continue
    const routeDocs = Array.isArray(route?.docs) ? route.docs.map((d) => String(d).trim()).filter(Boolean) : []
    routeDocs.forEach((d) => docs.add(d))
    routes.push({
      id: String(route?.id ?? '').trim(),
      title: String(route?.title ?? '').trim(),
      docs: routeDocs,
      hits,
    })
  }
  return { docs: [...docs], routes }
}

/** Normalize reviewedDocs (array or comma/newline string) to a non-empty string array, or null when invalid. */
export function normalizeReviewedDocs(input) {
  if (Array.isArray(input)) return input.map((v) => String(v ?? '').trim()).filter(Boolean)
  if (typeof input === 'string') return input.split(/[,\n;]/).map((v) => v.trim()).filter(Boolean)
  return null
}

/** Compare a reviewed/read path with a required relative doc path (case-insensitive, slash-normalized). */
export function docPathMatches(entry, required) {
  const norm = (v) => String(v ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()
  const e = norm(entry)
  const r = norm(required)
  if (!e || !r) return false
  return e === r || e.endsWith(`/${r}`) || r.endsWith(`/${e}`)
}

const GENERIC_WHY = /^(优化|优化一下|提升|提升体验|提升效率|改善|改善体验|更好用|更完善|改进|改进一下|美化|升级|升级一下|重构|感觉不错|我觉得|我觉得不错|顺手|需要优化|有价值|有价值感|有意义|提效|增强体验|体验优化)[。.!！]*$/i
const VAGUE_ALTERNATIVES = /^(无|没有|不需要|没想过|不适用|直接做|照做|按原样|todo|na|none|n\/a|待定|待补|\.{2,})[。.!！]*$/i
const VAGUE_SCOPE = /^(全部|所有|都做|看情况|尽量|不限|随心|全做)[。.!！]*$/i

/**
 * New features, ops/tooling work, other uncategorised tasks, or any mention
 * of a large/structural change must carry the four initiative-review fields.
 */
export function needsDeepReview(args) {
  const taskType = String(args?.taskType ?? '').trim()
  if (['feature', 'ops', 'other'].includes(taskType)) return true
  const text = String(args?.task ?? '')
  return /(重构|架构|换方案|换技术|技术路线|重写|重做|迁移|批量|全量|大规模|大范围|跨模块|新模块|新插件|新功能|新工具|新系统|改版|整个项目|从头|从零|替换现有|引入新)/i.test(text)
}

export function validatePreflightInput(args) {
  const task = String(args?.task ?? '').trim()
  const taskType = String(args?.taskType ?? '').trim()
  const existing = String(args?.existing ?? '').trim()
  const verify = String(args?.verify ?? '').trim()
  const reviewedDocs = normalizeReviewedDocs(args?.reviewedDocs)
  const why = String(args?.why ?? '').trim()
  const alternatives = String(args?.alternatives ?? '').trim()
  const benefit = String(args?.value ?? '').trim()
  const scope = String(args?.scope ?? '').trim()
  const successCriteria = String(args?.successCriteria ?? '').trim()
  const stopCondition = String(args?.stopCondition ?? '').trim()
  const allowedTypes = ['feature', 'fix', 'ops', 'data', 'doc', 'research', 'test', 'other']
  if (task.length < 2) return { ok: false, error: 'discipline_preflight: task 太短，用一句话写清本轮要达成什么。' }
  if (!allowedTypes.includes(taskType)) return { ok: false, error: `discipline_preflight: taskType 必须是 ${allowedTypes.join(' / ')} 之一。` }
  if (why.length < 8 || GENERIC_WHY.test(why)) {
    return { ok: false, error: 'discipline_preflight: why 必填且至少 8 个字：写清为什么现在做——具体现象/证据/不做后果；禁止只写“优化一下/提升体验/改进一下/重构”这类空话。' }
  }
  if (alternatives.length < 8 || VAGUE_ALTERNATIVES.test(alternatives)) {
    return { ok: false, error: 'discipline_preflight: alternatives 必填且至少 8 个字：写出更轻/现成/更小的替代及取舍（如不做/现有工具/配置/最小修补/修根因），并说明为何选当前做法；不能只写“无/没想过/直接做”。' }
  }
  const genericExisting =
    /^(查|搜|看|研究|了解|检查)(了|过|了一下|一遍|下)?[。.!！]*$/i.test(existing)
    || /^(无|没有|不适用|未查|没查|不需要|自己写|自研|n\/a|na|none|todo|待定|待补|\.{2,})[。.!！]*$/i.test(existing)
  if (existing.length < 8 || genericExisting) {
    return { ok: false, error: 'discipline_preflight: existing 至少 8 个字，且必须写明现成方案/复盘检索结论（查了什么、用了哪个现成或为什么现成不够），不能只写“查过了/无/不适用”。' }
  }
  if (verify.length < 3) return { ok: false, error: 'discipline_preflight: verify 必须写明完成后的验证方式（跑什么命令、看什么结果）。' }
  if (!reviewedDocs) return { ok: false, error: 'discipline_preflight: reviewedDocs 必须是字符串数组（本轮用 read 工具实际读过的必读文档相对路径；未命中文档路由时可传 []）。' }
  if (needsDeepReview({ task, taskType, existing, verify, alternatives, why })) {
    const missing = []
    if (benefit.length < 8 || GENERIC_WHY.test(benefit)) missing.push('value（解决谁的什么问题/预期收益，至少 8 字）')
    if (scope.length < 4 || VAGUE_SCOPE.test(scope)) missing.push('scope（最小交付范围与明确不做什么）')
    if (successCriteria.length < 4) missing.push('successCriteria（可验证的成功标准）')
    if (stopCondition.length < 4) missing.push('stopCondition（什么情况停止/回滚）')
    if (missing.length > 0) {
      return { ok: false, error: `discipline_preflight: feature/ops/other 或大改动还需填写 ${missing.join('、')}。` }
    }
  }
  return { ok: true, value: { task, taskType, existing, why, alternatives, value: benefit, scope, successCriteria, stopCondition, verify, reviewedDocs } }
}

export function formatPreflightReceipt({ turn, taskType, task, existing, why, alternatives, value, scope, successCriteria, stopCondition, verify, reviewedDocs = [], requiredDocs = [], rules, defects, maxDefects = 3, auditError }) {
  const lines = [
    `✅ 施工单已登记（第 ${turn} 轮，类型 ${taskType}）`,
    `任务：${task}`,
    ...(why ? [`为什么做：${why}`] : []),
    ...(alternatives ? [`更轻/替代：${alternatives}`] : []),
    ...(value ? [`价值/问题：${value}`] : []),
    ...(scope ? [`最小范围：${scope}`] : []),
    ...(successCriteria ? [`成功标准：${successCriteria}`] : []),
    ...(stopCondition ? [`停止/回滚：${stopCondition}`] : []),
    `现成/复盘结论：${existing}`,
    `验证方式：${verify}`,
  ]
  if (requiredDocs.length > 0) lines.push(`必读文档已读：${requiredDocs.map((d) => `\`${d}\``).join('、')}`)
  lines.push('', `本轮命中红线（${rules.length} 条）：`)
  if (rules.length === 0) lines.push('- 未命中专项条款')
  for (const r of rules) {
    lines.push(`- ${r.id} ${r.title}${r.source ? `（${r.source}）` : ''}`)
    lines.push(`  必须：${r.must}`)
    lines.push(`  验收：${r.check}`)
  }
  lines.push('')
  lines.push(`相关复盘（${defects.length} 条）：`)
  if (defects.length === 0) lines.push('- 未命中；仍请 grep 缺陷复盘里的同类关键词')
  for (const d of defects.slice(0, maxDefects)) lines.push(`- ${d.defect.title}`)
  lines.push('')
  lines.push('请把以上施工单压缩成 3–5 行展示给用户，然后开始本轮工作；写入/终端调用现已放行。')
  if (auditError) lines.push(`（审计日志写入失败：${auditError}）`)
  return lines.join('\n')
}

export function formatPostflightReceipt({ turn, passed, checks }) {
  return passed
    ? `✅ 已登记验证通过（第 ${turn} 轮）：${checks}\n本轮可以正常收尾。`
    : `⚠️ 已登记验证未通过（第 ${turn} 轮）：${checks}\n请修复并重新验证；收尾前需要一次 passed=true 的 discipline_postflight。`
}

export function freshTurnState(turn) {
  return {
    turn,
    preflight: null,
    dirty: false,
    postflight: null,
    stopNags: 0,
    injected: false,
    skillCandidates: [],
    skippedSkills: [],
  }
}

/** Any allowed mutating call makes the turn dirty and voids an earlier postflight. */
export function invalidateForMutation(state) {
  state.dirty = true
  state.postflight = null
}

export function recordPreflight(state, value) {
  state.preflight = { ...value, at: new Date().toISOString() }
  state.postflight = null
  state.stopNags = 0
  return state
}

export function recordPostflight(state, passed, checks) {
  state.postflight = { passed: passed === true, checks, at: new Date().toISOString() }
  return state
}

export function canCloseTurn(state) {
  if (!state || !state.dirty) return true
  return !!(state.postflight && state.postflight.passed === true)
}
