import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  canCloseTurn,
  defaultRules,
  docPathMatches,
  formatPreflightReceipt,
  formatTurnBrief,
  freshTurnState,
  hasActionIntent,
  invalidateForMutation,
  keywordMatches,
  matchDocRoutes,
  matchDefects,
  matchRules,
  matchSkillCandidates,
  needsDeepReview,
  normalizeReviewedDocs,
  parseDefects,
  recordPostflight,
  recordPreflight,
  unresolvedSkills,
  validatePreflightInput,
} from '../lib/core.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const fixtureDir = path.join(here, '..', 'examples', 'discipline')
const rulesPath = path.join(fixtureDir, 'rules.json')
const defectsPath = path.join(fixtureDir, 'defects.md')
const docRoutesPath = path.join(fixtureDir, 'doc-routes.json')

let passed = 0
function test(name, fn) {
  try {
    fn()
    passed++
    console.log('PASS', name)
  } catch (error) {
    console.error('FAIL', name)
    throw error
  }
}

const rulesRaw = JSON.parse(fs.readFileSync(rulesPath, 'utf8').replace(/^\uFEFF/, ''))
const rules = rulesRaw.rules
const specificRules = rules.filter((r) => !r.always)
const defects = parseDefects(fs.readFileSync(defectsPath, 'utf8'))
const triggers = {
  'desktop-ui': { summary: '点按钮/操作 Windows 软件/截图回读', keywords: ['点按钮', '操作 windows 软件', '截图回读', '鼠标点击'] },
  'ego-browser': { summary: '打开网页/查网站', keywords: ['打开网页', '打开网站', '查网站', '浏览器'] },
  'sharelink': { summary: '把本地文件变成可读链接', keywords: ['变成链接', '分享文件', '分享链接'] },
  'rea-reverse-security': { summary: '逆向/查偷偷上报', keywords: ['逆向', '反编译', '偷偷上报'] },
}
const catalog = [
  { name: 'desktop-ui', description: 'hard ui' },
  { name: 'ego-browser', description: 'browser' },
  { name: 'sharelink', description: 'share' },
  { name: 'rea-reverse-security', description: 'security' },
]

test('parseDefects reads real review log headings', () => {
  assert.ok(defects.length >= 5, `expected >=5 defects, got ${defects.length}`)
  const titles = defects.map((d) => d.title).join('\n')
  assert.match(titles, /BUG-14/)
  assert.match(titles, /BUG-15/)
  assert.match(titles, /BUG-23/)
})

test('parseDefects tolerates BOM and CRLF', () => {
  const parsed = parseDefects('\uFEFF# 标题\r\n\r\n## 2026-01-01 · BUG-01：甲\r\n现象：乙\r\n\r\n## 2026-01-02 · BUG-02：丙\r\n正文')
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0].title, '2026-01-01 · BUG-01：甲')
  assert.match(parsed[0].body, /现象：乙/)
})

test('ASCII keywords use boundaries so js does not match json', () => {
  assert.equal(keywordMatches('处理 json 数据', 'js'), false)
  assert.equal(keywordMatches('改一下 js 逻辑', 'js'), true)
  assert.equal(keywordMatches('这是 jsbug 吗', 'js'), false)
  assert.equal(keywordMatches('处理 gbk 编码', 'gbk'), true)
})

test('R5 no longer fires on the word 路由 in a skill-router task', () => {
  const picked = matchRules(rules, '现在 skill 路由或者开工令方案有什么区别', { max: 7 })
  assert.equal(picked.some((r) => r.id === 'R5'), false, `R5 should not match: ${picked.map((r) => r.id)}`)
})

test('R3 is an explicit 不重复造轮子 red line and R7 ignores github talk', () => {
  const r3 = rules.find((r) => r.id === 'R3')
  assert.match(r3.title, /不重复造轮子/)
  assert.match(r3.must, /不重复造轮子/)
  const picked = matchRules(specificRules, '你要不要在 github 上面发，或者有没有现成的可以借鉴优化', { max: 3, minScore: 2, includeAlways: false })
  assert.equal(picked.some((r) => r.id === 'R7'), false, `R7 should not match github talk: ${picked.map((r) => r.id)}`)
})

test('python subprocess/encoding task hits R1 and R3', () => {
  const picked = matchRules(rules, '用 Python 写一个子进程脚本读取文件，处理 GBK 编码', { max: 5 })
  const ids = picked.map((r) => r.id)
  assert.ok(ids.includes('R1'), `R1 missing: ${ids}`)
  assert.ok(ids.includes('R3'), `R3 missing: ${ids}`)
})

test('feature task hits R3/R4 and always-rule survives max cap', () => {
  const picked = matchRules(rules, '新增功能：给图书馆页面做导出', { max: 2 })
  const ids = picked.map((r) => r.id)
  assert.ok(ids.length <= 2)
  assert.ok(ids.includes('R3'), `R3 must always survive cap: ${ids}`)
})

test('proactive matching drops weak one-word hits and excludes always rule', () => {
  const weak = matchRules(specificRules, '帮我发布', { max: 3, minScore: 2, includeAlways: false })
  assert.deepEqual(weak.map((r) => r.id), [])
  const strong = matchRules(specificRules, '修复 GBK 编码乱码', { max: 3, minScore: 2, includeAlways: false })
  assert.deepEqual(strong.map((r) => r.id), ['R1'])
  const noise = matchRules(specificRules, '处理 json 数据', { max: 3, minScore: 2, includeAlways: false })
  assert.equal(noise.some((r) => r.id === 'R5'), false)
})

test('unrelated chat falls back to always rule only in full matching', () => {
  const picked = matchRules(rules, '今天天气怎么样', { max: 5 })
  assert.deepEqual(picked.map((r) => r.id), ['R3'])
})

test('action intent distinguishes work requests from pure questions', () => {
  for (const text of ['耗token吗', '开工令能优化吗', '好，然后背景噪声怎么处理', '今天的任务是什么']) {
    assert.equal(hasActionIntent(text), false, `expected question-only: ${text}`)
  }
  for (const text of ['开始做', '帮我修改这个脚本', '使用优化一下', '请修复发布失败的问题', '把这份 PPT 导出成 PDF']) {
    assert.equal(hasActionIntent(text), true, `expected action intent: ${text}`)
  }
})

test('defaultRules picks configured ids', () => {
  const picked = defaultRules(rulesRaw, 5).map((r) => r.id)
  assert.deepEqual(picked, ['R3', 'R10'])
})

test('GBK/编码 task matches encoding defect entries', () => {
  const matched = matchDefects(defects, '入库报构建失败，GBK 编码打印 ✓ 崩了', rules, { max: 3 })
  assert.ok(matched.length > 0, 'expected defect hits')
  const titles = matched.map((m) => m.defect.title).join('\n')
  assert.match(titles, /BUG-14|BUG-15|GBK|编码/)
})

test('proxy/node task matches proxy defect entries', () => {
  const matched = matchDefects(defects, '发布推送失败，写死代理节点端口', rules, { max: 3 })
  const titles = matched.map((m) => m.defect.title).join('\n')
  assert.match(titles, /代理|节点|BUG-23/)
})

test('skill candidates match curated triggers, respect minScore and skip loaded', () => {
  const hit = matchSkillCandidates(catalog, triggers, '帮我操作 Windows 软件，点按钮并截图回读', { max: 2, minScore: 2 })
  assert.equal(hit[0].name, 'desktop-ui')
  assert.ok(hit[0].score >= 4)
  assert.match(hit[0].why, /点按钮|操作 Windows/)

  const afterLoaded = matchSkillCandidates(catalog, triggers, '帮我操作 Windows 软件，点按钮并截图回读', { max: 2, minScore: 2, loaded: ['desktop-ui'] })
  assert.equal(afterLoaded.some((s) => s.name === 'desktop-ui'), false)

  const share = matchSkillCandidates(catalog, triggers, '把这个文件变成链接分享出去', { max: 2, minScore: 2 })
  assert.deepEqual(share.map((s) => s.name), ['sharelink'])

  const none = matchSkillCandidates(catalog, triggers, '有个问题想问问', { max: 2, minScore: 2 })
  assert.deepEqual(none, [])

  const named = matchSkillCandidates(catalog, triggers, '用 ego-browser 打开网站', { max: 2, minScore: 2 })
  assert.equal(named[0].name, 'ego-browser')
})

test('unresolvedSkills filters loaded and skipped candidates', () => {
  const state = { skillCandidates: ['a', 'b', 'c'], skippedSkills: ['b'] }
  assert.deepEqual(unresolvedSkills(state, new Set(['c'])), ['a'])
  assert.deepEqual(unresolvedSkills(state, new Set(['a', 'b', 'c'])), [])
})

test('validatePreflightInput rejects empty shell answers', () => {
  const why = '导出页用户反馈无法留档，缺导出会重复手工整理'
  const alternatives = '先评估现有导出器和配置方案；现成导出器缺字段映射，才做最小补丁'
  const deep = {
    value: '教师需要把评定导出存档，减少重复整理',
    scope: '只做导出页与字段映射，不改账号和其他后台',
    successCriteria: '点击导出生成 docx 且内容与页面一致',
    stopCondition: '两天内不能稳定导出就停止并回退',
  }
  const base = { task: '做一个导出', taskType: 'feature', why, alternatives, existing: '查过现成导出器，缺口只在字段映射', verify: '跑测试', reviewedDocs: ['README.md'], ...deep }
  assert.equal(validatePreflightInput(base).ok, true)
  assert.equal(validatePreflightInput({ ...base, why: '' }).ok, false)
  assert.equal(validatePreflightInput({ ...base, why: '优化一下' }).ok, false)
  assert.equal(validatePreflightInput({ ...base, alternatives: '无' }).ok, false)
  assert.equal(validatePreflightInput({ ...base, task: '做', existing: '查过了' }).ok, false)
  assert.equal(validatePreflightInput({ ...base, existing: '不适用' }).ok, false)
  assert.equal(validatePreflightInput({ ...base, existing: '查了一下' }).ok, false)
  assert.equal(validatePreflightInput({ ...base, existing: '无' }).ok, false)
  assert.equal(validatePreflightInput({ ...base, taskType: 'weird' }).ok, false)
  assert.equal(validatePreflightInput({ ...base, taskType: 'feature', value: '', scope: '', successCriteria: '', stopCondition: '' }).ok, false)
  const smallFix = { task: '修正文案错字', taskType: 'fix', why: '页面按钮把确定误写成確定了，用户反馈看不懂', alternatives: '只改这一个错字即可，无需新增脚本或重构', existing: '查过文案文件只需替换一处，不引入新工具', verify: '打开页面确认文案正确', reviewedDocs: [] }
  assert.equal(validatePreflightInput(smallFix).ok, true)
  assert.equal(validatePreflightInput({ ...smallFix, task: '重构导出模块并修正文案' }).ok, false)
})

test('needsDeepReview matches task types and large-change keywords', () => {
  assert.equal(needsDeepReview({ task: '修一个错字', taskType: 'fix' }), false)
  assert.equal(needsDeepReview({ task: '整理文档', taskType: 'doc' }), false)
  assert.equal(needsDeepReview({ task: '新增导出', taskType: 'feature' }), true)
  assert.equal(needsDeepReview({ task: '改配置', taskType: 'ops' }), true)
  assert.equal(needsDeepReview({ task: '其他任务', taskType: 'other' }), true)
  assert.equal(needsDeepReview({ task: '重构导出模块', taskType: 'fix' }), true)
})

test('doc routes add base docs and matched subdomain docs; reviewed docs normalize and match', () => {
  const docRoutes = JSON.parse(fs.readFileSync(docRoutesPath, 'utf8').replace(/^\uFEFF/, ''))
  const base = matchDocRoutes(docRoutes, '你好')
  assert.deepEqual(base.docs, ['README.md'])
  const hit = matchDocRoutes(docRoutes, '部署后端接口并更新页面组件')
  assert.ok(hit.docs.includes('README.md'))
  assert.ok(hit.docs.includes('docs/backend.md'))
  assert.ok(hit.docs.includes('docs/frontend.md'))
  assert.ok(hit.docs.includes('docs/release.md'))
  assert.ok(hit.routes.some((r) => r.id === 'backend'))
  assert.ok(hit.routes.some((r) => r.id === 'frontend'))
  assert.ok(hit.routes.some((r) => r.id === 'release'))
  assert.deepEqual(normalizeReviewedDocs(['README.md', ' docs/backend.md ']), ['README.md', 'docs/backend.md'])
  assert.deepEqual(normalizeReviewedDocs('README.md, docs/release.md'), ['README.md', 'docs/release.md'])
  assert.equal(normalizeReviewedDocs(undefined), null)
  assert.equal(docPathMatches('C:\\ws\\docs\\backend.md', 'docs/backend.md'), true)
  assert.equal(docPathMatches('backend.md', 'docs/backend.md'), true)
  assert.equal(docPathMatches('docs/frontend.md', 'docs/backend.md'), false)
})

test('turn state machine requires preflight, invalidates on mutation, requires passing postflight', () => {
  const state = freshTurnState(3)
  assert.equal(canCloseTurn(state), true)
  assert.equal(state.preflight, null)
  assert.deepEqual(state.skillCandidates, [])

  recordPreflight(state, { task: 'x', taskType: 'feature', existing: 'y', verify: 'z' })
  assert.ok(state.preflight)
  assert.equal(canCloseTurn(state), true)

  invalidateForMutation(state)
  assert.equal(state.dirty, true)
  assert.equal(canCloseTurn(state), false)

  recordPostflight(state, false, 'pytest: 2 failed')
  assert.equal(canCloseTurn(state), false)

  recordPostflight(state, true, 'pytest: 12 passed')
  assert.equal(canCloseTurn(state), true)

  invalidateForMutation(state)
  assert.equal(canCloseTurn(state), false, 'a later mutation must void the old postflight')
})

test('turn brief is compact, hit-only formatted and names the workflow', () => {
  const picked = [rules.find((r) => r.id === 'R1'), rules.find((r) => r.id === 'R3')]
  const matched = [{ defect: { title: '2026-12-07 · BUG-14：外文入库"说入库了但发布没变化"（GBK 编码崩在 ✓）', body: '' } }]
  const skills = [{ name: 'desktop-ui', why: '点按钮/操作 Windows 软件/截图回读' }]
  const brief = formatTurnBrief({ rules: picked, defects: matched, skills, documents: ['README.md', 'docs/backend.md'], maxDefects: 2, maxSkills: 2 })
  assert.match(brief, /^【纪律守门】先 discipline_preflight 再动手/)
  assert.match(brief, /必填 why\/alternatives/)
  assert.match(brief, /新功能\/大改另填 value\/scope\/successCriteria\/stopCondition/)
  assert.match(brief, /红线：R1 子进程编码；R3 不重复造轮子（先查现成与复盘）/)
  assert.match(brief, /先读：`README\.md`、`docs\/backend\.md`/)
  assert.match(brief, /技能：desktop-ui（点按钮\/操作 Windows 软件\/截图回读）/)
  assert.match(brief, /skill_skip\(skill, reason\)/)
  assert.match(brief, /复盘：BUG-14 /)
  assert.match(brief, /完成后 discipline_postflight 登记验证$/)
  assert.ok(brief.length < 650, `brief too long: ${brief.length}`)
  assert.equal(brief.includes('插件自动注入'), false)
})

test('preflight receipt stays detailed and names the workflow', () => {
  const picked = matchRules(rules, '新增功能：导出页面', { max: 3 })
  const matched = matchDefects(defects, '新增功能：导出页面', rules, { max: 2 })
  const receipt = formatPreflightReceipt({
    turn: 3,
    taskType: 'feature',
    task: '导出页面',
    why: '教师无法把评定导出留档，手工整理重复',
    alternatives: '先看现有导出器和配置方案；缺字段映射才写最小补丁',
    value: '教师需要导出留档，减少重复整理',
    scope: '只做导出页与字段映射，不改其他后台',
    successCriteria: '导出 docx 内容与页面一致',
    stopCondition: '两天内不能稳定导出就停止回退',
    existing: '查过现成导出器，缺口在字段映射',
    verify: '跑 vitest + 打开页面看下载',
    reviewedDocs: ['README.md'],
    requiredDocs: ['README.md'],
    rules: picked,
    defects: matched,
    maxDefects: 2,
  })
  assert.match(receipt, /施工单已登记/)
  assert.match(receipt, /为什么做：教师无法把评定导出留档/)
  assert.match(receipt, /更轻\/替代：先看现有导出器/)
  assert.match(receipt, /成功标准：导出 docx/)
  assert.match(receipt, /本轮命中红线/)
})

console.log(`\n${passed} tests passed`)
