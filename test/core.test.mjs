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
  keywordMatchesPolar,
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
const workspace = path.resolve(here, 'fixtures')
const rulesPath = path.join(workspace, '.dsh', 'discipline', 'rules.json')
const defectsPath = path.join(workspace, 'DEFECTS.md')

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

test('parseDefects reads review log headings', () => {
  assert.ok(defects.length >= 3, `expected >=3 defects, got ${defects.length}`)
  const titles = defects.map((d) => d.title).join('\n')
  assert.match(titles, /BUG-01/)
  assert.match(titles, /BUG-02/)
  assert.match(titles, /BUG-03/)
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

test('polarity matching ignores negated occurrences and respects contrast markers', () => {
  assert.equal(keywordMatchesPolar('只读检查站点，不改页面', '站点', { ignoreNegated: true }), false)
  assert.equal(keywordMatchesPolar('不改页面，但直接修改站点', '修改', { ignoreNegated: true }), true)
  assert.equal(keywordMatchesPolar('无需重建，只需更新文案', '重建', { ignoreNegated: true }), false)
  assert.equal(keywordMatchesPolar('未改文件，mtime 保持为 0', '改', { ignoreNegated: true }), false)
  assert.equal(keywordMatchesPolar('不改代码直接重构', '重构', { ignoreNegated: true }), true)
  assert.equal(keywordMatchesPolar('不得不改', '改', { ignoreNegated: true }), true)
  // Without the option the helper stays a raw keyword check.
  assert.equal(keywordMatchesPolar('不改页面', '改', {}), true)
})

test('structured fields stop example rules from matching alternatives and negated prose', () => {
  const fields = {
    task: '更新发布说明摘要',
    taskType: 'doc',
    why: '只更新文案摘要，不重建索引，不跑全量',
    alternatives: '不改站点页面，无需重新发布',
    existing: '已有索引和重建脚本，现成站点页面可复用',
    value: '发布说明更准确',
    scope: '只改摘要，不动页面',
    successCriteria: '',
    stopCondition: '',
    verify: '核对摘要文案',
  }
  const ids = matchRules(rules, '', { max: 99, fields }).map((r) => r.id)
  assert.equal(ids.includes('R5'), false, `R5 leaked from non-intent fields: ${ids}`)
  assert.equal(ids.includes('R9'), false, `R9 leaked from non-intent fields: ${ids}`)
})

test('R5 requires site domain and change action in the same intent field', () => {
  const r5 = rules.find((r) => r.id === 'R5')
  const readOnly = {
    task: '只读检查站点发布失败原因，不改页面',
    why: '用户反馈站点打不开，不修改页面只读日志',
    value: '',
    scope: '',
  }
  assert.equal(matchRules([r5], '', { fields: readOnly }).some((r) => r.id === 'R5'), false)
  const splitFields = { task: '查看站点截图', why: '用户需要确认界面', value: '只做只读核对', scope: '更新记录并发布说明' }
  assert.equal(matchRules([r5], '', { fields: splitFields }).some((r) => r.id === 'R5'), false)
  const realSite = {
    task: '修改站点首页筛选栏并重新发布',
    why: '用户需要只看最近更新',
    value: '',
    scope: '只改页面与前端，不改检索',
  }
  assert.equal(matchRules([r5], '', { fields: realSite }).some((r) => r.id === 'R5'), true)
  const shortEdit = { task: '改一下页面按钮', why: '用户反馈按钮样式错位需要修复', value: '', scope: '' }
  assert.equal(matchRules([r5], '', { fields: shortEdit }).some((r) => r.id === 'R5'), true)
})

test('R9 catches real incremental/build tasks but not negated prose', () => {
  const r9 = rules.find((r) => r.id === 'R9')
  const negated = {
    task: '更新发布说明摘要',
    why: '只更新文案摘要，不重建索引，不跑全量',
    alternatives: '没有重建索引，也不需要增量构建',
    existing: '已有索引和重建脚本',
    value: '',
    scope: '',
  }
  assert.equal(matchRules([r9], '', { fields: negated }).some((r) => r.id === 'R9'), false)
  const realBuild = {
    task: '新增数据项并重建索引',
    why: '新增条目需要进入查询索引，未变文件不能重写',
    value: '',
    scope: '默认增量更新，保留 --force 全量重建并验证',
  }
  assert.equal(matchRules([r9], '', { fields: realBuild }).some((r) => r.id === 'R9'), true)
  const readOnly = { task: '只读查询索引状态', why: '确认已有索引的实际状态', value: '', scope: '' }
  assert.equal(matchRules([r9], '', { fields: readOnly }).some((r) => r.id === 'R9'), false)
})

test('contract-style rule stays on intent fields, filters negation and pairs domain with action in one field', () => {
  const contract = {
    id: 'C1',
    title: '发布契约',
    ignoreNegated: true,
    matchFields: ['task', 'why', 'value'],
    keywords: ['发布契约', '数据库迁移', '接口变更', '发布流程'],
    requireGroups: [
      ['发布契约', '数据库迁移', '接口变更', '发布流程'],
      ['修改', '修复', '添加', '更新', '同步', '回填', '接入', '替换', '迁移', '部署', '发布', '生成', '升级', '落地'],
    ],
  }
  const unrelated = {
    task: '启用某个插件',
    why: '用户要求修改并启用插件，已有依赖已安装',
    existing: '已读发布契约与接口说明',
    value: '',
    verify: '查看配置',
  }
  assert.equal(matchRules([contract], '', { fields: unrelated }).some((r) => r.id === 'C1'), false)
  const readOnly = {
    task: '只读检查发布流程，不修改配置',
    why: '不更新接口说明，只核对状态',
    value: '',
  }
  assert.equal(matchRules([contract], '', { fields: readOnly }).some((r) => r.id === 'C1'), false)
  const split = { task: '分析接口变更记录', why: '需要建立一份可复用基线', value: '' }
  assert.equal(matchRules([contract], '', { fields: split }).some((r) => r.id === 'C1'), false)
  const realChange = {
    task: '修改发布契约的迁移流程',
    why: '数据库迁移流程漂移，需要回填契约并同步文档',
    value: '',
  }
  assert.equal(matchRules([contract], '', { fields: realChange }).some((r) => r.id === 'C1'), true)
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
  const picked = matchRules(rules, '新增功能：给站点页面做导出', { max: 2 })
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
  const matched = matchDefects(defects, '导入报构建失败，GBK 编码打印 ✓ 崩了', rules, { max: 3 })
  assert.ok(matched.length > 0, 'expected defect hits')
  const titles = matched.map((m) => m.defect.title).join('\n')
  assert.match(titles, /BUG-01|BUG-02|编码/)
})

test('proxy/node task matches proxy defect entries', () => {
  const matched = matchDefects(defects, '发布推送失败，写死代理节点端口', rules, { max: 3 })
  const titles = matched.map((m) => m.defect.title).join('\n')
  assert.match(titles, /代理|节点|BUG-04/)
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

test('needsDeepReview prongs match task types and large-change keywords', () => {
  assert.equal(needsDeepReview({ task: '修一个错字', taskType: 'fix' }), false)
  assert.equal(needsDeepReview({ task: '整理文档', taskType: 'doc' }), false)
  assert.equal(needsDeepReview({ task: '新增导出', taskType: 'feature' }), true)
  assert.equal(needsDeepReview({ task: '改配置', taskType: 'ops' }), true)
  assert.equal(needsDeepReview({ task: '其他任务', taskType: 'other' }), true)
  assert.equal(needsDeepReview({ task: '重构导出模块', taskType: 'fix' }), true)
})

test('doc routes add base docs and matched route docs; reviewed docs normalize and match', () => {
  const docRoutes = JSON.parse(fs.readFileSync(path.join(workspace, '.dsh', 'discipline', 'doc-routes.json'), 'utf8').replace(/^\uFEFF/, ''))
  const base = matchDocRoutes(docRoutes, '你好')
  assert.deepEqual(base.docs, ['README.md'])
  const dev = matchDocRoutes(docRoutes, '帮我修复 discipline-gate 插件脚本的 bug')
  assert.ok(dev.docs.includes('README.md'))
  assert.ok(dev.docs.includes('DELIVERY.md'))
  assert.ok(dev.docs.includes('DEFECTS.md'))
  assert.ok(dev.docs.includes('discipline-gate/docs/DETAIL.md'))
  assert.ok(dev.routes.some((r) => r.id === 'dev'))
  assert.ok(dev.routes.some((r) => r.id === 'plugin-discipline'))
  assert.deepEqual(normalizeReviewedDocs(['README.md', ' DELIVERY.md ']), ['README.md', 'DELIVERY.md'])
  assert.deepEqual(normalizeReviewedDocs('README.md, DEFECTS.md'), ['README.md', 'DEFECTS.md'])
  assert.equal(normalizeReviewedDocs(undefined), null)
  assert.equal(docPathMatches('C:\\ws\\DELIVERY.md', 'DELIVERY.md'), true)
  assert.equal(docPathMatches('docs/DETAIL.md', 'discipline-gate/docs/DETAIL.md'), true)
  assert.equal(docPathMatches('别的.md', 'DELIVERY.md'), false)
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
  const matched = [{ defect: { title: '2026-12-02 · BUG-02：示例编码问题（子进程未设 UTF-8）', body: '' } }]
  const skills = [{ name: 'desktop-ui', why: '点按钮/操作 Windows 软件/截图回读' }]
  const brief = formatTurnBrief({ rules: picked, defects: matched, skills, documents: ['README.md', 'DELIVERY.md', 'DEFECTS.md'], maxDefects: 2, maxSkills: 2 })
  assert.match(brief, /^【纪律守门】先 discipline_preflight 再动手/)
  assert.match(brief, /必填 why\/alternatives/)
  assert.match(brief, /新功能\/大改另填 value\/scope\/successCriteria\/stopCondition/)
  assert.match(brief, /红线：R1 子进程编码；R3 不重复造轮子（先查现成与复盘）/)
  assert.match(brief, /先读：`README\.md`、`DELIVERY\.md`、`DEFECTS\.md`/)
  assert.match(brief, /技能：desktop-ui（点按钮\/操作 Windows 软件\/截图回读）/)
  assert.match(brief, /skill_skip\(skill, reason\)/)
  assert.match(brief, /复盘：BUG-02 /)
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
