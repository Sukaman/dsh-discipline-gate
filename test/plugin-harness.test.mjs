import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const workspace = path.resolve(here, 'fixtures')
const realRules = fs.readFileSync(path.join(workspace, '.dsh', 'discipline', 'rules.json'), 'utf8')
const realRoutes = fs.readFileSync(path.join(workspace, '.dsh', 'discipline', 'skill-routes.json'), 'utf8')
const realDocRoutes = fs.readFileSync(path.join(workspace, '.dsh', 'discipline', 'doc-routes.json'), 'utf8')
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'discipline-gate-e2e-'))
const ruleDir = path.join(tempRoot, 'discipline')
fs.mkdirSync(ruleDir, { recursive: true })
const rules = JSON.parse(realRules.replace(/^\uFEFF/, ''))
rules.defectFile = path.join(workspace, 'DEFECTS.md')
rules.skillRoutesFile = 'skill-routes.json'
rules.docRoutesFile = 'doc-routes.json'
fs.writeFileSync(path.join(ruleDir, 'rules.json'), JSON.stringify(rules, null, 2), 'utf8')
fs.writeFileSync(path.join(ruleDir, 'skill-routes.json'), realRoutes, 'utf8')
fs.writeFileSync(path.join(ruleDir, 'doc-routes.json'), realDocRoutes, 'utf8')

let passed = 0
async function test(name, fn) {
  try {
    await fn()
    passed++
    console.log('PASS', name)
  } catch (error) {
    console.error('FAIL', name)
    throw error
  }
}

const listeners = new Map()
const tools = new Map()
tools.set('skill', { name: 'skill' })
const skillsCatalog = [
  { name: 'desktop-ui', description: '操作 Windows 桌面 UI' },
  { name: 'ego-browser', description: '浏览器操作' },
  { name: 'sharelink', description: '分享链接' },
]
const skillsService = { async list() { return skillsCatalog } }
let currentTurn = 7
const ctx = {
  tools: {
    register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) },
    get(toolName) { return tools.get(toolName) },
  },
  workingDirectory: { get() { return workspace } },
  agents: { turnBoundaryOf() { return { lastTurn: currentTurn } } },
  get(name) { return name === 'skills' ? skillsService : undefined },
  on(event, fn) {
    if (!listeners.has(event)) listeners.set(event, [])
    listeners.get(event).push(fn)
    return () => {}
  },
}
apply(ctx, { rulesDir: ruleDir, maxStopNags: 2 })

const preStep = listeners.get('agent/pre-step')[0]
const preExec = listeners.get('tools/pre-execute')[0]
const turnStopping = listeners.get('agent/turn-stopping')[0]
const onToolResult = listeners.get('tools/result')[0]
assert.ok(preStep && preExec && turnStopping && onToolResult, 'expected all hook listeners to register')
assert.ok(tools.has('discipline_preflight') && tools.has('discipline_postflight') && tools.has('skill_skip'), 'expected all three tools registered')

const steered = []
const agent = {
  id: 'harness-e2e-agent',
  session: {},
  steer(message) { steered.push(message) },
}
const signal = new AbortController().signal
const allDocs = [
  'README.md',
  'ACADEMIC.md',
  'WRITING.md',
  'LIBRARY.md',
  'INVENTORY.md',
  'TRANSLATION.md',
  'TERMBANK.md',
  'DELIVERY.md',
  'DEFECTS.md',
  'discipline-gate/docs/DETAIL.md',
  'academic-gate/docs/DETAIL.md',
]

function simulateRead(filePath) {
  onToolResult({ name: 'read', agent, arguments: { file_path: filePath } }, { isError: false })
}

async function askTurn(turn, text) {
  currentTurn = turn
  const messages = [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }]
  return preStep({ agent, messages, turn, step: 1, signal }, async () => ({ kind: 'enter', messages }))
}

async function preflight(payload, turn) {
  currentTurn = turn
  return tools.get('discipline_preflight').execute(payload, { agent, signal })
}

async function denyOrAllow(toolName, turn) {
  currentTurn = turn
  let calls = 0
  const decision = await preExec({ agent, name: toolName, arguments: {} }, async () => { calls++; return { kind: 'allow' } })
  return { decision, calls }
}

try {
  await test('action task injects one compact notice with R1/R8 and no old boilerplate', async () => {
    const decision = await askTurn(7, '修复 GBK 编码乱码，并同步副本')
    assert.equal(decision.kind, 'enter')
    assert.equal(decision.messages.length, 2)
    const notice = decision.messages[1]
    assert.equal(notice.role, 'user')
    assert.equal(notice.source.kind, 'plugin:discipline-gate')
    assert.ok(Object.isFrozen(notice) && Object.isFrozen(notice.content[0]))
    const text = notice.content[0].text
    assert.match(text, /^【纪律守门】先 discipline_preflight 再动手/)
    assert.match(text, /红线：R3 不重复造轮子（先查现成与复盘）；R1 子进程编码/)
    assert.match(text, /R8 多副本字节一致/)
    assert.match(text, /必填 why\/alternatives/)
    assert.match(text, /先读：`README\.md`、`DELIVERY\.md`、`DEFECTS\.md`/)
    assert.match(text, /reviewedDocs/)
    assert.match(text, /完成后 discipline_postflight 登记验证$/)
    assert.equal(text.includes('插件自动注入'), false)
    assert.ok(text.length < 650, `notice too long: ${text.length}`)
    assert.doesNotMatch(text, /技能：/)
  })

  await test('pre-step injects only once per turn', async () => {
    const messages = [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] }]
    const decision = await preStep({ agent, messages, turn: 7, step: 2, signal }, async () => ({ kind: 'enter', messages }))
    assert.equal(decision.messages.length, 1)
  })

  await test('pure question stays silent (no injection)', async () => {
    const decision = await askTurn(8, '耗token吗')
    assert.equal(decision.messages.length, 1)
  })

  await test('action task matching a skill injects a compact skill hint', async () => {
    const decision = await askTurn(9, '帮我操作 Windows 软件，点按钮并截图回读')
    assert.equal(decision.messages.length, 2)
    const text = decision.messages[1].content[0].text
    assert.match(text, /R3 不重复造轮子（先查现成与复盘）/)
    assert.match(text, /技能：desktop-ui（点按钮\/操作 Windows 软件\/截图回读）/)
    assert.match(text, /先 skill\(\{name\}\) 读说明/)
    assert.match(text, /skill_skip\(skill, reason\)/)
    assert.ok(text.length < 650, `notice too long: ${text.length}`)
  })

  await test('write is denied before preflight, read is allowed', async () => {
    const denied = await denyOrAllow('write', 10)
    assert.equal(denied.decision.kind, 'deny')
    assert.equal(denied.calls, 0)
    assert.match(denied.decision.reason, /还没有登记施工单/)
    assert.match(denied.decision.reason, /discipline_preflight/)
    assert.equal(denied.decision.info.code, 'DISCIPLINE_PREFLIGHT_REQUIRED')

    const read = await denyOrAllow('read', 10)
    assert.equal(read.decision.kind, 'allow')
    assert.equal(read.calls, 1)
  })

  await test('preflight rejects an empty shell answer and records a real one', async () => {
    const pf = tools.get('discipline_preflight')
    await assert.rejects(
      () => pf.execute({ task: '做功能', taskType: 'feature', why: '用户反馈导出结果缺失，手工补录很费时间', alternatives: '先查现成导出器和配置，缺口在字段映射', existing: '无', verify: '跑测试' }, { agent, signal }),
      /existing/,
    )
    await assert.rejects(
      () => pf.execute({ task: '做功能', taskType: 'feature', alternatives: '先查现成导出器和配置', existing: '查过现成导出器，缺口在字段映射', verify: '跑测试' }, { agent, signal }),
      /why/,
    )
    await assert.rejects(
      () => pf.execute({ task: '做功能', taskType: 'feature', why: '用户反馈导出结果缺失，手工补录很费时间', existing: '查过现成导出器，缺口在字段映射', verify: '跑测试' }, { agent, signal }),
      /alternatives/,
    )
  })

  await test('preflight blocks until required docs are actually read and listed in reviewedDocs', async () => {
    const basePayload = {
      task: '修复编码乱码并同步两个站点副本',
      taskType: 'fix',
      why: 'GBK 控制台打印导致同步后副本乱码，用户打开看到乱码',
      alternatives: '用官方编码环境变量修根因，不做额外脚本或重构',
      existing: '已 grep 缺陷复盘 BUG-01/02/03，并查过官方消息构造实现，缺口只在守门逻辑本身',
      verify: '跑 test/core.test.mjs 并读回写入文件',
    }
    await assert.rejects(
      () => preflight({ ...basePayload, reviewedDocs: [] }, 10),
      /必读文档尚未用 read 工具实际读过.*README\.md/,
    )
    simulateRead('README.md')
    await assert.rejects(
      () => preflight({ ...basePayload, reviewedDocs: ['README.md'] }, 10),
      /尚未用 read 工具实际读过/,
    )
    for (const d of allDocs) simulateRead(d)
    await assert.rejects(
      () => preflight({ ...basePayload, reviewedDocs: ['README.md'] }, 10),
      /reviewedDocs 未列出/,
    )
  })

  await test('preflight succeeds once required docs are read and declared', async () => {
    const receipt = await preflight({
      task: '修复编码乱码并同步两个副本',
      taskType: 'fix',
      why: 'GBK 控制台打印导致同步后副本乱码，用户打开看到乱码',
      alternatives: '用官方编码环境变量修根因，不做额外脚本或重构',
      existing: '已 grep 缺陷复盘 BUG-01/02/03，并查过官方消息构造实现，缺口只在守门逻辑本身',
      verify: '跑 test/core.test.mjs 并读回写入文件',
      reviewedDocs: allDocs,
      turn: 10,
    }, 10)
    assert.match(receipt, /施工单已登记/)
    assert.match(receipt, /R1 子进程编码/)
    assert.match(receipt, /相关复盘/)
    assert.match(receipt, /必读文档已读/)
  })

  await test('write is allowed after preflight when no skill candidates', async () => {
    const allowed = await denyOrAllow('write', 10)
    assert.equal(allowed.decision.kind, 'allow')
    assert.equal(allowed.calls, 1)
  })

  await test('turn-stopping steers when dirty without postflight, records failed postflight, caps at two', async () => {
    turnStopping({ agent, turn: 10 })
    assert.equal(steered.length, 1)
    assert.equal(steered[0].role, 'user')
    assert.equal(steered[0].source.kind, 'plugin:discipline-gate')
    assert.match(steered[0].content[0].text, /收尾退回/)
    assert.match(steered[0].content[0].text, /discipline_postflight/)

    const post = tools.get('discipline_postflight')
    const failed = await post.execute({ passed: false, checks: 'pytest: 2 failed，未通过' }, { agent, signal })
    assert.match(failed, /验证未通过/)
    turnStopping({ agent, turn: 10 })
    assert.equal(steered.length, 2)
    turnStopping({ agent, turn: 10 })
    assert.equal(steered.length, 2, 'third stop must yield to avoid an endless loop')
  })

  await test('passing postflight clears the block; a later mutation voids it again', async () => {
    const post = tools.get('discipline_postflight')
    const ok = await post.execute({ passed: true, checks: 'node test/core.test.mjs：全部通过，读回文件一致' }, { agent, signal })
    assert.match(ok, /验证通过/)
    turnStopping({ agent, turn: 10 })
    assert.equal(steered.length, 2)

    await denyOrAllow('pwsh', 10)
    turnStopping({ agent, turn: 10 })
    assert.equal(steered.length, 3, 'mutation after a passing postflight must require a fresh verification')
  })

  await test('skill hit stays gated after preflight until skill is loaded; loading unblocks', async () => {
    const decision = await askTurn(11, '帮我操作 Windows 软件，点按钮并截图回读')
    assert.match(decision.messages[1].content[0].text, /技能：desktop-ui/)
    const receipt = await preflight({
      task: '操作 Windows 软件点按钮',
      taskType: 'other',
      why: '用户需要点按钮并截图回读，确认软件界面设置已经生效',
      alternatives: '优先用软件自带配置或快捷键；无可用接口才用桌面 UI',
      existing: '已查实时技能目录命中 desktop-ui，先读 skill 说明再操作，不重复造技能',
      value: '确认 Windows 软件界面设置生效并提供截图证据',
      scope: '只操作当前窗口并截图，不改系统注册表或其他软件',
      successCriteria: '按钮点击后目标界面变化，截图能读到预期结果',
      stopCondition: '两次尝试仍找不到目标按钮就停止并回报',
      verify: '读 skill 说明后按说明操作并截图回读',
      reviewedDocs: allDocs,
      turn: 11,
    }, 11)
    assert.match(receipt, /候选技能：desktop-ui/)

    const blocked = await denyOrAllow('write', 11)
    assert.equal(blocked.decision.kind, 'deny')
    assert.equal(blocked.decision.info.code, 'DISCIPLINE_SKILL_UNREAD')
    assert.match(blocked.decision.reason, /技能未读.*desktop-ui/)
    assert.match(blocked.decision.reason, /skill_skip/)

    onToolResult({ name: 'skill', agent, arguments: { name: 'desktop-ui' } }, { isError: false })
    const allowed = await denyOrAllow('write', 11)
    assert.equal(allowed.decision.kind, 'allow')
    assert.equal(allowed.calls, 1)
  })

  await test('skill_skip lets the turn continue and is audited', async () => {
    const decision = await askTurn(12, '帮我打开网站抓数据')
    assert.match(decision.messages[1].content[0].text, /技能：ego-browser/)
    await preflight({
      task: '写脚本抓取网站数据',
      taskType: 'data',
      why: '需要把网站返回的数据落盘核对，手工复制容易遗漏字段',
      alternatives: '先看是否有现成导出或 API；没有才写最小抓取脚本',
      existing: '已查技能目录命中 ego-browser；本次只写脚本不操作浏览器，准备记录跳过原因',
      verify: '跑脚本并核对输出文件',
      reviewedDocs: allDocs,
      turn: 12,
    }, 12)
    const blocked = await denyOrAllow('write', 12)
    assert.equal(blocked.decision.info.code, 'DISCIPLINE_SKILL_UNREAD')

    const skipReceipt = await tools.get('skill_skip').execute({ skill: 'ego-browser', reason: '本次只写本地脚本，不操作浏览器' }, { agent, signal })
    assert.match(skipReceipt, /已记录本轮跳过技能 ego-browser/)
    const allowed = await denyOrAllow('write', 12)
    assert.equal(allowed.decision.kind, 'allow')
    assert.equal(allowed.calls, 1)
  })

  await test('loaded skills are omitted from later turns (session memory)', async () => {
    const decision = await askTurn(13, '帮我操作 Windows 软件，点按钮并截图回读')
    assert.equal(decision.messages.length, 2)
    const text = decision.messages[1].content[0].text
    assert.doesNotMatch(text, /desktop-ui/)
    assert.match(text, /R3 不重复造轮子（先查现成与复盘）/)
  })

  await test('identical rules-only briefs cool down, then return after the window', async () => {
    const text = '修复 GBK 编码乱码并同步副本'
    const first = await askTurn(14, text)
    assert.equal(first.messages.length, 2)
    const second = await askTurn(15, text)
    assert.equal(second.messages.length, 1, 'turn +1 should be cooled down')
    const third = await askTurn(16, text)
    assert.equal(third.messages.length, 1, 'turn +2 should still be cooled down')
    const fourth = await askTurn(17, text)
    assert.equal(fourth.messages.length, 2, 'turn +3 exceeds cooldownTurns=2')
  })

  await test('preflight receipt applies field-scoped polarity and pair gates', async () => {
    const paperReceipt = await preflight({
      task: '更新发布说明摘要',
      taskType: 'doc',
      why: '只更新文案摘要，不重建索引，不跑全量',
      alternatives: '不改站点页面，无需重新发布',
      existing: '已有索引和重建脚本，现成站点页面可复用',
      scope: '只改摘要，不动页面',
      verify: '核对摘要文案',
      reviewedDocs: ['README.md', 'DELIVERY.md'],
    }, 18)
    assert.doesNotMatch(paperReceipt, /R5 静态站先发布再验/)
    assert.doesNotMatch(paperReceipt, /R9 增量与全套/)

    const siteReceipt = await preflight({
      task: '修改站点首页筛选栏并重建索引',
      taskType: 'feature',
      why: '用户需要只看最近条目，首页需要前端筛选并回填',
      alternatives: '不做独立页面，直接在现有站点页面加筛选，保留增量与 --force 全量重建',
      existing: '现成站点页面与索引生成脚本可复用，已查缺陷排查记录',
      value: '用户打开首页就能筛选最近条目',
      scope: '只改站点首页与索引构建入口，保留增量并验证 --force',
      successCriteria: '首页筛选可用，增量构建未变文件改动为 0',
      stopCondition: '若重建导致未变文件改动则停止回退',
      verify: '跑 core/harness 测试并核对增量统计',
      reviewedDocs: allDocs,
    }, 19)
    assert.match(siteReceipt, /R5 静态站先发布再验/)
    assert.match(siteReceipt, /R9 增量与全套/)
  })

  await test('audit.jsonl persisted all traditional and skill-routing events', async () => {
    const auditPath = path.join(ruleDir, 'audit.jsonl')
    assert.ok(fs.existsSync(auditPath))
    const events = fs.readFileSync(auditPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    const kinds = new Set(events.map((e) => e.event))
    for (const kind of ['inject', 'inject-skip', 'inject-cooldown', 'blocked', 'preflight', 'preflight-blocked-docs', 'doc-read', 'allowed', 'stop-nag', 'postflight', 'skill-blocked', 'skill-loaded', 'skill-skip']) {
      assert.ok(kinds.has(kind), `missing audit event ${kind}; got ${[...kinds]}`)
    }
    const blockedBySkill = events.find((e) => e.event === 'skill-blocked')
    assert.ok(blockedBySkill && blockedBySkill.skills.includes('desktop-ui'))
  })
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true })
}

console.log(`\n${passed} harness tests passed`)
