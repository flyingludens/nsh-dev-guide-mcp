import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { runProjectAudit } from '../../src/services/project-audit-service.mjs'
import { createMcpServer } from '../../src/mcp-server.mjs'

async function initApp(prefix) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`))
  const appDir = path.join(base, 'app')
  execFileSync('nsh', ['init', appDir, '--template', 'ts', '--name', 'audittest'], { stdio: 'ignore' })
  return { base, appDir }
}

function addSentinel(appDir) {
  const outDir = path.join(appDir, '.nsh', 'out')
  fs.mkdirSync(outDir, { recursive: true })
  const f = path.join(outDir, 'sentinel.txt')
  fs.writeFileSync(f, 'keep-me-intact')
  return f
}

test('audit_project 默认 mode=fast：坏工程命中全部已实现的运行期规则、合并跨场景重复、未覆盖如实标注、项目零残留', async () => {
  const { base, appDir } = await initApp('nsh-fast-bad')
  try {
    const sentinel = addSentinel(appDir)
    const appSource = `import { mount, View, Text } from "nsh";
import { Switch } from "nsh/base";
function App() {
  return (
    <View class="flex-1 bg-background p-4 gap-3">
      <Text style={{ color: "#b0b0b0" }} class="text-sm">Low contrast helper text</Text>
      <View onPress={() => {}} role="button" class="w-6 h-6 bg-primary rounded" />
      <View onPress={() => {}} class="p-3 bg-muted rounded"><Text class="text-foreground">Fake press card</Text></View>
      <Switch testID="raw-switch" />
      <View onPress={() => {}} role="button" accessibilityLabel="Save" class="h-8 w-40 bg-primary rounded flex-row items-center justify-center">
        <Text class="text-sm text-primary-foreground">Save</Text>
      </View>
    </View>
  );
}
mount(App);
`
    fs.writeFileSync(path.join(appDir, 'App.tsx'), appSource)

    const res = await runProjectAudit({ path: appDir, runProjectTests: false, maxFindings: 300 })
    assert.equal(res.mode, 'fast')
    assert.equal(res.ok, false)
    assert.equal(res.finishingChecklist.length, 15)

    const expectedRuntimeHits = [
      'design/mobile-touch-targets',
      'design/a11y-ax-role-name-and-events',
      'design/unstyled-base-parts',
      'design/text-contrast-minimum',
      'design/a11y-focus-visible-state',
    ]
    for (const rid of expectedRuntimeHits) {
      const cov = res.coverage.find((c) => c.ruleId === rid)
      assert.equal(cov?.status, 'violated', `${rid} 应为 violated，实际 ${JSON.stringify(cov)}`)
      assert.ok(res.findings.some((f) => f.ruleId === rid), `findings 中应有 ${rid}`)
    }

    // 桌面 focus-visible 检查覆盖第 1 次 Tab（10 次全按）
    const focusF = res.findings.find((f) => f.ruleId === 'design/a11y-focus-visible-state')
    assert.equal(focusF.evidence.tabPresses, 10)

    // 至少一条跨场景合并的 finding 带 seenInScenarios 证据
    assert.ok(res.findings.some((f) => f.origin === 'probe-runtime' && Array.isArray(f.evidence?.seenInScenarios) && f.evidence.seenInScenarios.length >= 2), '跨场景重复运行期 finding 应合并并记录 seenInScenarios')

    // hover 布局探针真实执行过（存在 role:button），layoutsDelta=0 → 规则标 passed
    const hoverCov = res.coverage.find((c) => c.ruleId === 'design/hover-no-layout-shift-and-real-diff')
    assert.equal(hoverCov?.status, 'passed', `hover 探针应真实执行并通过，实际 ${JSON.stringify(hoverCov)}`)

    // 未跑键盘避让 DSL 步骤时，keyboard-avoidance 绝不能是 passed
    const kbCov = res.coverage.find((c) => c.ruleId === 'design/keyboard-avoidance-viewport')
    assert.equal(kbCov?.status, 'notCovered')

    // 完成检查组中违规组 autoStatus 为 fail，且没有任何 manualReviewStatus 非 pending-human
    const axGroup = res.finishingChecklist.find((g) => g.group === '无障碍与键盘（阻断项）')
    assert.equal(axGroup.autoStatus, 'fail')
    assert.ok(res.finishingChecklist.every((g) => g.manualReviewStatus === 'pending-human'))

    // 非破坏与清理
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep-me-intact')
    assert.equal(fs.readFileSync(path.join(appDir, 'App.tsx'), 'utf8'), appSource)
    const guideAuditDir = path.join(appDir, '.nsh', 'guide-audit')
    assert.equal(fs.existsSync(guideAuditDir) && fs.readdirSync(guideAuditDir).length > 0, false, '.nsh/guide-audit 跑完应清理')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('audit_project 好工程：语义控件+焦点环+样式化 Switch+足够对比度 在运行时 must 规则下通过不误报', async () => {
  const { base, appDir } = await initApp('nsh-fast-good')
  try {
    addSentinel(appDir)
    fs.writeFileSync(path.join(appDir, 'App.tsx'), `import { mount, View, Text } from "nsh";
import { Button, Switch } from "nsh/base";
function App() {
  return (
    <View class="flex-1 bg-background p-4 gap-4">
      <Button accessibilityLabel="Save document" onPress={() => {}} class="min-h-11 px-4 rounded bg-primary active:bg-primary/80 focus-visible:outline-2">
        <Text class="text-base text-primary-foreground">Save</Text>
      </Button>
      <Switch accessibilityLabel="Enable notifications" onChange={() => {}} class="min-h-11 items-center focus-visible:outline-2" trackClass="w-11 h-6 rounded-full bg-muted checked:bg-primary" thumbClass="size-5 rounded-full bg-background" />
    </View>
  );
}
mount(App);
`)
    const res = await runProjectAudit({ path: appDir, runProjectTests: false, targets: ['ios', 'macos'], maxFindings: 200 })
    for (const rid of [
      'design/a11y-ax-role-name-and-events',
      'design/mobile-touch-targets',
      'design/unstyled-base-parts',
      'design/text-contrast-minimum',
      'design/hover-no-layout-shift-and-real-diff',
      'design/a11y-focus-visible-state',
    ]) {
      const cov = res.coverage.find((c) => c.ruleId === rid)
      assert.equal(cov?.status, 'passed', `好工程规则 ${rid} 应通过不误报，实际：${JSON.stringify(cov)}；相关 findings：${JSON.stringify(res.findings.filter((f) => f.ruleId === rid).map((f) => f.message).slice(0, 4))}`)
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('场景 DSL 真实执行断言与非法步骤经 MCP 转 isError 并清理临时目录', async () => {
  const { base, appDir } = await initApp('nsh-dsl-test')
  const server = createMcpServer()
  const client = new Client({ name: 'audit-mcp-test', version: '1.0.0' })
  try {
    // 用 nsh init 默认计数器：按 "Tap" 后显示 1
    const okRes = await runProjectAudit({
      path: appDir,
      mode: 'fast',
      runProjectTests: false,
      includeSamples: false,
      targets: ['ios'],
      scenarios: [
        {
          id: 'custom-tap-scenario',
          open: { platform: 'ios', width: 390, height: 844 },
          steps: [
            { do: 'press', selector: 'text:Tap' },
            { do: 'assertText', text: '1' },
          ],
        },
      ],
      maxFindings: 100,
    })
    assert.equal(okRes.executionErrors.length, 0, `正常场景不应有执行错误：${JSON.stringify(okRes.executionErrors)}`)
    assert.equal(okRes.stages.runtime.ok, true)

    // 故意断言失败：场景断言步骤抛错应出现在 executionErrors.auditErrors 中
    const failRes = await runProjectAudit({
      path: appDir,
      mode: 'fast',
      runProjectTests: false,
      includeSamples: false,
      targets: ['ios'],
      scenarios: [{ id: 'custom-fail-scenario', steps: [{ do: 'assertText', text: '999-nonexistent-text-xyz' }] }],
      maxFindings: 50,
    })
    assert.ok(failRes.executionErrors.some((e) => e.stage === 'generated-probe-tests'), '失败的场景断言必须如实进入 executionErrors，不能静默通过')
    assert.equal(failRes.ok, false)

    // 通过官方 MCP 协议调用 audit_project：非法 DSL do 返回 isError 人话，MCP 服务不崩
    const [cT, sT] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(sT), client.connect(cT)])
    const r = await client.callTool({
      name: 'audit_project',
      arguments: { path: appDir, mode: 'fast', scenarios: [{ id: 'bad-step', steps: [{ do: 'not-a-real-step' }] }] },
    })
    assert.equal(r.isError, true)
    assert.match(r.content[0].text, /不支持的 do 类型/)

    // 清理检查（多次失败/异常路径后也不留临时探针目录）
    const guideAuditDir = path.join(appDir, '.nsh', 'guide-audit')
    assert.equal(fs.existsSync(guideAuditDir) && fs.readdirSync(guideAuditDir).length > 0, false)
  } finally {
    try { await client.close() } catch { /* 忽略 */ }
    fs.rmSync(base, { recursive: true, force: true })
  }
})
