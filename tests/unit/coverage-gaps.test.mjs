import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { rectArea, meanRadius, containsRect, insetsOf, unionWithHitSlop } from '../../src/domain/geometry.mjs'
import { walkSourceFiles, toPosix } from '../../src/infra/fs-walk.mjs'
import { commandExists, runCommand, runCommandMergedOutput } from '../../src/infra/proc.mjs'
import { evaluateReportHonesty, buildImplementationChecklist } from '../../src/services/report-honesty.mjs'
import { runTuiExecutor, buildTuiProbeTestSource } from '../../src/services/tui-audit.mjs'
import { generateAppScenarioTestSource, defaultAppScenarios } from '../../src/probes/app-scenarios.mjs'
import { isRuleApplicableToSnapshot, explainRuntimeNotCovered } from '../../src/services/probe-evaluator.mjs'
import { runStaticProjectAudit } from '../../src/services/static-audit.mjs'
import { FINISHING_GROUP_TITLES } from '../../src/services/checklists.mjs'

test('geometry 纯函数边界：null/负尺寸/单元素/非数组/容差边界给出精确期望值', () => {
  assert.equal(rectArea(null), 0)
  assert.equal(rectArea({ x: 0, y: 0, width: -10, height: 50 }), 0)
  assert.equal(rectArea({ x: 0, y: 0, width: 6, height: 7 }), 42)
  assert.equal(meanRadius(null), 0)
  assert.equal(meanRadius([1, 2]), 0)
  assert.equal(meanRadius([4, 6, 8, 10]), 7)
  assert.equal(containsRect({ x: 0, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: 10, height: 10 }), true)
  assert.equal(containsRect({ x: 0, y: 0, width: 10, height: 10 }, { x: -0.4, y: 0, width: 10, height: 10 }, 0.5), true)
  assert.equal(containsRect({ x: 0, y: 0, width: 10, height: 10 }, { x: -1.5, y: 0, width: 10, height: 10 }, 0.5), false)
  assert.deepEqual(insetsOf({ x: 0, y: 0, width: 100, height: 100 }, { x: 10, y: 20, width: 60, height: 40 }), { top: 20, left: 10, right: 30, bottom: 40 })
  assert.deepEqual(unionWithHitSlop({ x: 10, y: 10, width: 20, height: 20 }, { top: 5, left: 3 }), { x: 7, y: 5, width: 23, height: 25 })
})

test('walkSourceFiles 遍历：不存在的根目录、符号链接跳过、嵌套 nsh.json 应用跳过、includeTests/extraSkipDirs 生效', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fswalk-'))
  try {
    fs.mkdirSync(path.join(tmp, 'sub/nested-app'), { recursive: true })
    fs.mkdirSync(path.join(tmp, 'skip-me'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'A.tsx'), '1')
    fs.writeFileSync(path.join(tmp, 'A.test.tsx'), '1')
    fs.writeFileSync(path.join(tmp, 'note.txt'), 'ignore me')
    fs.writeFileSync(path.join(tmp, 'sub/b.ts'), '1')
    fs.writeFileSync(path.join(tmp, 'sub/nested-app/nsh.json'), '{}')
    fs.writeFileSync(path.join(tmp, 'sub/nested-app/index.ts'), '1')
    fs.writeFileSync(path.join(tmp, 'skip-me/c.ts'), '1')
    try { fs.symlinkSync(path.join(tmp, 'A.tsx'), path.join(tmp, 'link.tsx')) } catch { /* 文件系统不支持时忽略 */ }

    assert.deepEqual(walkSourceFiles(path.join(tmp, 'does-not-exist')), [])
    const normal = walkSourceFiles(tmp, { includeTests: false, extraSkipDirs: ['skip-me'] })
    assert.deepEqual(normal, ['A.tsx', 'sub/b.ts'], '嵌套应用、skipDirs、非扩展名与测试文件都应排除且排序稳定')
    const allowNested = walkSourceFiles(tmp, { allowNestedApps: true, includeTests: false, extraSkipDirs: ['skip-me'] })
    assert.ok(allowNested.includes('sub/nested-app/index.ts'))
    assert.equal(toPosix(['a', 'b', 'c.tsx'].join(path.sep)), 'a/b/c.tsx')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('commandExists 绝对路径分支与 runCommand 非零退出/输入/maxBuffer 截断/超时/取消/spawnError 分支', async () => {
  assert.equal(commandExists('/bin/sh'), true)
  assert.equal(commandExists('/definitely/not/existing/bin'), false)
  assert.equal(commandExists('sh'), true)

  // stdin 输入 + 非零退出码
  const echo = await runCommand(process.execPath, ['-e', 'process.stdin.on("data", d => process.stdout.write(d)); process.stdin.on("end", () => process.exit(7));'], { input: 'hello-stdin' })
  assert.equal(echo.code, 7)
  assert.equal(echo.stdout, 'hello-stdin')
  assert.equal(echo.spawnError, null)

  // stdout 与 stderr 双向 maxBuffer 截断
  const big = await runCommand(process.execPath, ['-e', 'process.stdout.write("x".repeat(500)); process.stderr.write("y".repeat(500));'], { maxBufferBytes: 40 })
  assert.equal(big.stdoutTruncated, true)
  assert.equal(big.stderrTruncated, true)
  assert.equal(big.stdout.length, 40)
  assert.equal(big.stderr.length, 40)

  // 超时杀进程
  const to = await runCommand(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { timeoutMs: 120 })
  assert.equal(to.timedOut, true)

  // 预先已取消的 AbortSignal 立即 kill（走 signal.aborted 分支）
  const preAbort = await runCommand(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { signal: AbortSignal.abort() })
  assert.notEqual(preAbort.code, 0)
  assert.equal(preAbort.timedOut, false)

  // 不存在的命令走 error 事件（spawnError 非空、code 规范化为 127）
  const missing = await runCommand('nonexistent-binary-xyz-12345', [], { timeoutMs: 3000 })
  assert.equal(missing.code, 127)
  assert.notEqual(missing.spawnError, null)
})

test('runCommandMergedOutput 共享 fd 保序、非零退出码、超时与 signal 分支', async () => {
  const interleaved = await runCommandMergedOutput(process.execPath, ['-e', 'process.stdout.write("out1\\n"); console.error("err1"); process.stdout.write("out2\\n"); process.exit(5);'])
  assert.equal(interleaved.code, 5)
  assert.ok(interleaved.output.indexOf('out1') < interleaved.output.indexOf('err1') && interleaved.output.indexOf('err1') < interleaved.output.indexOf('out2'), `stdout/stderr 顺序未保持：${interleaved.output}`)

  const to = await runCommandMergedOutput(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { timeoutMs: 120 })
  assert.equal(to.timedOut, true)

  const preAbort = await runCommandMergedOutput(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { signal: AbortSignal.abort() })
  assert.notEqual(preAbort.code, 0)
})

function honestReportTemplate() {
  return {
    finishingChecklist: FINISHING_GROUP_TITLES.map((group) => ({ group, autoStatus: 'partial', manualReviewStatus: 'pending-human', autoRuleCounts: { total: 2, passed: 1, violated: 0, notCovered: 1 } })),
    coverage: [],
    findings: [],
    totalFindingsBeforeCap: 0,
  }
}

test('report-honesty 剩余 5 类自检分支全部逐条验证', () => {
  const r1 = honestReportTemplate()
  r1.finishingChecklist = r1.finishingChecklist.slice(0, 14)
  assert.match(evaluateReportHonesty(r1)[0].message, /15 组/)

  const r0 = honestReportTemplate()
  r0.finishingChecklist = null
  assert.match(evaluateReportHonesty(r0)[0].message, /15 组/)

  const r2 = honestReportTemplate()
  r2.finishingChecklist[0].group = '错误组名'
  assert.ok(evaluateReportHonesty(r2).some((i) => i.message.includes('名称或顺序')))

  const r3 = honestReportTemplate()
  r3.finishingChecklist[1].autoStatus = 'green'
  assert.ok(evaluateReportHonesty(r3).some((i) => i.message.includes('不是合法枚举值')))

  const r4 = honestReportTemplate()
  r4.finishingChecklist[2].manualReviewStatus = 'done'
  assert.ok(evaluateReportHonesty(r4).some((i) => i.message.includes('manualReviewStatus')))

  const r5 = honestReportTemplate()
  r5.findings = [{ message: 'a' }]
  r5.totalFindingsBeforeCap = 0
  assert.ok(evaluateReportHonesty(r5).some((i) => i.message.includes('计数自相矛盾')))

  // implementationChecklist 各分支状态精确
  const implAllPass = buildImplementationChecklist([])
  assert.equal(implAllPass.length, 11)
  assert.ok(implAllPass.every((x) => x.autoStatus === 'partial'))
  const withPass = buildImplementationChecklist([{ ruleId: implAllPass[0].ruleStates[0].ruleId, status: 'passed' }])
  assert.equal(withPass[0].autoStatus, implAllPass[0].ruleStates.length > 1 ? 'partial' : 'pass')
})

test('tui-audit 注入 mock runner：覆盖入口缺失、无输出、坏 JSON、violated 摘要四条分支且临时目录清理干净', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tui-mock-'))
  const entryAbs = path.join(tmp, 'App.tsx')
  fs.writeFileSync(entryAbs, 'import { mount, View } from "nsh"; mount(() => <View />);')
  try {
    const missing = await runTuiExecutor({ appRoot: tmp, entryAbs: path.join(tmp, 'None.tsx') })
    assert.equal(missing.status, 'not-applicable')

    const noLine = await runTuiExecutor({ appRoot: tmp, entryAbs, runner: async () => ({ code: 1, output: 'failed to compile' }) })
    assert.equal(noLine.status, 'notCovered')
    assert.match(noLine.reason, /未产出 TUI/)

    const badJson = await runTuiExecutor({ appRoot: tmp, entryAbs, runner: async () => ({ code: 0, output: '__TUI_AUDIT__{not-json\n' }) })
    assert.equal(badJson.status, 'notCovered')
    assert.match(badJson.reason, /JSON 解析失败/)

    const badCells = await runTuiExecutor({ appRoot: tmp, entryAbs, runner: async () => ({ code: 0, output: '__TUI_AUDIT__' + JSON.stringify({ format: 'png', width: 10, height: 10, rowCount: 10, nonBlankCells: 0, keyboardTabError: null }) + '\n' }) })
    assert.equal(badCells.status, 'violated')
    assert.ok(badCells.findings.length >= 2)

    assert.equal(fs.existsSync(path.join(tmp, '.nsh/guide-audit')), false, 'mock TUI 执行后临时目录必须清理')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('场景 DSL 编译器覆盖全部步骤分支、错误步骤抛异常与 listProbes/workBudgetProbe 配置分支', () => {
  const steps = [
    { do: 'type', selector: 'id:in', text: 'abc' },
    { do: 'clear', selector: 'id:in' },
    { do: 'submit', selector: 'id:in' },
    { do: 'keyboard.press', keys: 'escape' },
    { do: 'hover', selector: 'role:button' },
    { do: 'scroll', selector: 'id:sc', distance: 321 },
    { do: 'back' },
    { do: 'waitFor', selector: 'id:x', timeout: 1234 },
    { do: 'waitFor', selector: 'id:y', state: 'gone' },
    { do: 'setViewport', width: 700, height: 600 },
    { do: 'setColorScheme', scheme: 'dark' },
    { do: 'setKeyboardHeight', height: 260 },
    { do: 'assertText', text: '存在', label: 'check-present' },
    { do: 'assertText', text: '不存在', not: true, label: 'check-absent' },
    { do: 'assertShows', selector: 'id:vis' },
    { do: 'assertShows', selector: 'id:inv', not: true },
    { do: 'probeLink', selector: 'id:ext-link' },
    { do: 'probeWorkBudget', selector: 'id:counter-btn' },
    { do: 'probeSelection' },
  ]
  const src = generateAppScenarioTestSource({
    entryAbs: '/proj/App.tsx',
    testDirAbs: '/proj/.nsh/guide-audit/run',
    scenarios: [
      { id: 'all-steps', open: { platform: 'macos', width: 800, height: 600 }, steps, listProbes: [{ selector: 'id:list', expectedItems: 300, scrollBy: 900 }], workBudgetProbe: { selector: 'id:wb-btn' } },
      { id: 'no-default-probes', open: { platform: 'macos' }, defaultActionProbes: false, steps: [{ do: 'probeOverlay', trigger: 'id:dlg-btn', dismissBy: 'back' }] },
    ],
    networkDefaults: true,
  })
  for (const needle of [
    'app.type("id:in", "abc")', 'app.clear("id:in")', 'app.submit("id:in")', 'app.keyboard.press("escape")',
    'app.hover("role:button")', 'app.scroll("id:sc", 321)', 'await app.back()', 'timeout: 1234', 'state: "gone"',
    'app.setViewport(700, 600)', 'app.setColorScheme("dark")', 'app.setKeyboardHeight(260)',
    '期望包含文本', '期望不包含文本', 'app.shows("id:vis")', 'app.shows("id:inv")',
    '__runLinkProbe(app,', '"selector": "id:ext-link"', '__runWorkBudgetProbe(app,', '"selector":"id:wb-btn"', '__runListProbe(app,', '__runSelectionProbe(',
  ]) {
    assert.ok(src.includes(needle), `生成的场景源码应包含片段 ${needle}`)
  }
  // probeOverlay back 分支应调 app.back()，且 no-default-probes 场景不自动跑 selection/link
  const noDefStart = src.indexOf('test("no-default-probes"')
  const noDefBlock = src.slice(noDefStart)
  assert.ok(noDefBlock.includes('await app.back()'))
  assert.equal(noDefBlock.includes('await __runSelectionProbe('), false)
  assert.equal(noDefBlock.includes('await __runLinkProbe('), false)

  assert.throws(() => generateAppScenarioTestSource({ entryAbs: '/p/App.tsx', testDirAbs: '/p/t', scenarios: [{ id: 'bad', steps: [{ do: 'hackAll' }] }] }), /不支持的 do 类型 "hackAll"/)
  assert.ok(defaultAppScenarios(['ios', 'android', 'macos']).length === 7)
  assert.deepEqual(defaultAppScenarios(['tui']), [])
})

test('probe-evaluator 适用性与 notCovered 原因补充边界', () => {
  assert.equal(isRuleApplicableToSnapshot('design/mobile-touch-targets', { tag: 'initial', platform: 'macos' }), false)
  assert.equal(isRuleApplicableToSnapshot('design/a11y-ax-role-name-and-events', { tag: 'tab', nodes: [] }), false)
  assert.equal(isRuleApplicableToSnapshot('design/keyboard-avoidance-viewport', { tag: 'keyboard-check', inputAfter: { __err: 'ERR' } }), false)
  assert.match(explainRuntimeNotCovered('code/control-feedback-loop-sample-test', { mode: 'fast', hasTsxEntry: false }), /没有可直接挂载的 TSX 入口/)
  assert.match(explainRuntimeNotCovered('code/control-feedback-loop-sample-test', { mode: 'fast', hasTsxEntry: true, runtimeStats: { samplesTested: 2 } }), /checked/)
  assert.match(explainRuntimeNotCovered('code/scroll-owner-insets-content-padding', { mode: 'fast' }), /Scroll/)
  assert.match(explainRuntimeNotCovered('design/a11y-keyboard-reach-and-activation', { mode: 'fast' }), /少于 2 个/)
})

test('磁盘上的 theme.json 用不带 -- 的官方键名时，静态项目审计 tokens-light-dark 能抓出缺 dark 值', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-disk-'))
  try {
    fs.writeFileSync(path.join(tmp, 'nsh.json'), JSON.stringify({ name: 'th', theme: 'theme.json' }))
    fs.writeFileSync(path.join(tmp, 'App.tsx'), 'export const x = 1;\n')
    fs.writeFileSync(path.join(tmp, 'theme.json'), JSON.stringify({ cssVars: { light: { brandColor: '#123456' }, dark: {} } }))
    const r = runStaticProjectAudit(tmp, { ruleIds: ['design/tokens-light-dark'] })
    assert.equal(r.coverage.find((c) => c.ruleId === 'design/tokens-light-dark')?.status, 'violated')
    assert.ok(r.findings.some((f) => f.ruleId === 'design/tokens-light-dark' && f.evidence?.token === 'brandColor' && f.evidence?.missing === 'dark'))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('buildTuiProbeTestSource 生成源码指向给定入口且不传截图文件名落盘', () => {
  const src = buildTuiProbeTestSource('./App.tsx')
  assert.ok(src.includes('app.screenshot()') && !src.includes('cells.json'))
})

test('补充小分支：logger 输出格式、findManifestDir 不存在路径错误码、motion 清单四类问题、gallery bundle 参数分支', async () => {
  const { spawnSync } = await import('node:child_process')
  const logRes = spawnSync(process.execPath, ['--input-type=module', '-e', `import { logInfo, logError } from '${path.join(process.cwd(), 'src/infra/logger.mjs')}'; logInfo('hi'); logError('boom');`], { encoding: 'utf8' })
  assert.equal(logRes.status, 0)
  assert.equal(logRes.stderr, '[nsh-dev-guide-mcp] hi\n[nsh-dev-guide-mcp] ERROR boom\n')

  const { findManifestDir } = await import('../../src/services/native-audit-service.mjs')
  assert.throws(() => findManifestDir('/definitely-not-existing-dir-999'), (e) => e.code === 'ERR_INVALID_PARAMS' && /路径不存在/.test(e.message))

  const { inspectMotionInventory } = await import('../../src/rules/manifest-rules.mjs')
  assert.equal(inspectMotionInventory('').exists, false)
  assert.equal(inspectMotionInventory(null).issues[0].kind, 'missing-file')

  const partialMd = '## 动效清单\n| 变化 | 工具与 token | 减少动态效果 |\n|---|---|---|\n| 按下 | 淡入 | 不变 |\n'
  const rPartial = inspectMotionInventory(partialMd)
  assert.equal(rPartial.ok, false)
  assert.ok(rPartial.issues.some((i) => i.kind === 'incomplete-categories'))

  // 文本里覆盖全部 9 类关键词但没有表格 → no-table；带全 9 类关键词与 reducedMotion 说明但全淡入行 → all-fade
  const allKeysText = '按下 图标 选中 到达 菜单 布局 拖动 加载 实时 减少动态\n'
  const noTable = inspectMotionInventory('## 动效清单\n' + allKeysText)
  assert.equal(noTable.issues.some((i) => i.kind === 'no-table'), true)

  const fadeTable = allKeysText + '| 变化 | 动效 | 说明 |\n|---|---|---|\n| a | 淡入 | reducedMotion 直接 |\n| b | 淡入 | reducedMotion 直接 |\n'
  const allFade = inspectMotionInventory(fadeTable)
  assert.equal(allFade.issues.some((i) => i.kind === 'all-fade'), true)

  // gallery bundle 纯函数分支：组件名不存在报错、macOS+dark 场景覆盖、propsVariants 合并
  const { buildSampleGalleryBundle } = await import('../../src/services/sample-audit-service.mjs')
  const { getDefaultPolicy } = await import('../../src/rules/registry.mjs')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'galb-'))
  try {
    fs.mkdirSync(path.join(tmp, 'ui'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'ui', 'tag.tsx'), [
      'import { View } from "nsh";',
      'export interface TagProps { size?: "sm" | "lg"; label?: string }',
      'export function Tag(props: TagProps) { return <View />; }',
    ].join('\n'))
    const p = getDefaultPolicy()
    assert.throws(() => buildSampleGalleryBundle(tmp, path.join(tmp, 'out'), p, { component: 'NoSuchCompXYZ' }), (e) => e.code === 'ERR_INVALID_PARAMS' && /NoSuchCompXYZ/.test(e.message))

    const bundle = buildSampleGalleryBundle(tmp, path.join(tmp, 'out'), p, { component: 'Tag', platforms: ['macos'], appearances: ['dark'], propsVariants: [{ label: 'custom' }] })
    assert.ok(bundle.testSource.includes('samples-macos-dark'), 'macos + dark 组合场景应生成在测试源码中')
    assert.ok(bundle.testSource.includes('samples-desktop-tab'), '含 macOS 平台时应保留桌面 Tab 场景')
    assert.ok(bundle.componentPlans.length === 1 && bundle.skippedComponents.length === 0)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('parseNshTestJson：空输出、坏 JSON、缺 files 数组抛具体错误，正常 JSON 缺省 version 补 1 与 ok 严格布尔', async () => {
  const { parseNshTestJson } = await import('../../src/adapters/nsh-json.mjs')
  assert.throws(() => parseNshTestJson('   '), /stdout 为空/)
  assert.throws(() => parseNshTestJson('not json'), /不是合法 JSON/)
  assert.throws(() => parseNshTestJson('{"ok":true}'), /缺少 files 数组/)
  const okDoc = parseNshTestJson('{"ok":true,"summary":{"total":2},"files":[]}')
  assert.equal(okDoc.version, 1)
  assert.equal(okDoc.ok, true)
  assert.deepEqual(okDoc.files, [])
  const failDoc = parseNshTestJson('{"version":3,"ok":false,"files":[{"name":"a"}]}')
  assert.equal(failDoc.version, 3)
  assert.equal(failDoc.ok, false)
})
