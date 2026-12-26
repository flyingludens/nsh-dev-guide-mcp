import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runCommand } from '../../src/infra/proc.mjs'
import { runNativeAudit } from '../../src/services/native-audit-service.mjs'
import { callTool } from '../../src/services/mcp-tools.mjs'

async function makeTempApp() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nsh-guide-m1-test-'))
  const appDir = path.join(base, 'app')
  const init = await runCommand('nsh', ['init', appDir, '--template', 'ts', '--name', 'm1test'], { timeoutMs: 60_000 })
  if (init.code !== 0) {
    fs.rmSync(base, { recursive: true, force: true })
    throw new Error(`nsh init 失败：${init.stderr || init.stdout}`)
  }
  return { base, appDir }
}

test('原生门禁脚本审计：干净应用通过；不覆盖 .nsh/out；注入违规后按 ruleId 抓到 check 警告与 build 错误/警告；临时目录清理', async () => {
  const { base, appDir } = await makeTempApp()
  try {
    // 放一个哨兵文件验证审计绝不覆盖用户默认 .nsh/out
    const outDir = path.join(appDir, '.nsh', 'out')
    fs.mkdirSync(outDir, { recursive: true })
    const sentinel = path.join(outDir, 'sentinel.txt')
    fs.writeFileSync(sentinel, 'do-not-touch')

    // 1) 干净基线：ok=true，无 error
    const clean = await runNativeAudit({ path: appDir, runTests: true })
    assert.equal(clean.ok, true, `干净工程不应失败：${JSON.stringify(clean.findings)}`)
    assert.equal(clean.summary.errors, 0)
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'do-not-touch')
    const testGate = clean.coverage.find((c) => c.ruleId === 'code/test-and-lint-native-gates')
    assert.equal(testGate.status, 'passed')

    // 2) 非致命违规：未知 Tailwind 类（check warning，退出码 0）+ 参数解构（bundler warn）
    fs.writeFileSync(path.join(appDir, 'Bad.tsx'), [
      'import { View, Text } from "nsh";',
      'export function Destructured({ title }: { title: string }) {',
      '  return <View class="not-a-real-class"><Text>{title}</Text></View>;',
      '}',
      '',
    ].join('\n'))
    fs.writeFileSync(path.join(appDir, 'App.tsx'), [
      'import { mount, View } from "nsh";',
      'import { Destructured } from "./Bad";',
      'mount(() => <View><Destructured title="hi" /></View>);',
      '',
    ].join('\n'))
    // 原测试断言 Tap 计数，改成只断言存在避免业务测试失败干扰本轮目的
    fs.writeFileSync(path.join(appDir, 'App.test.tsx'), [
      'import { expect, open, test } from "nsh/test";',
      'test("smoke", async () => { const app = await open("./App.tsx"); expect(app.texts()).toContain("hi"); });',
      '',
    ].join('\n'))

    const withWarn = await runNativeAudit({ path: appDir, runTests: false })
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'do-not-touch', 'build 审计后 .nsh/out 哨兵不能被改动')
    const checkCov = withWarn.coverage.find((c) => c.ruleId === 'code/native-check-types-and-classes')
    assert.equal(checkCov.status, 'violated', 'nsh-unknown-class 是 warning 且退出码 0，也必须计入违规')
    const unk = withWarn.findings.find((f) => f.evidence?.nativeCode === 'nsh-unknown-class')
    assert.equal(unk.location.file, 'Bad.tsx')
    assert.equal(unk.severity, 'warn')

    const bundlerCov = withWarn.coverage.find((c) => c.ruleId === 'code/native-build-bundle-errors-and-warnings')
    assert.equal(bundlerCov.status, 'violated')
    const propsWarn = withWarn.findings.find((f) => f.message.includes('takes its props apart'))
    assert.equal(propsWarn.location.file, 'Bad.tsx')
    assert.equal(propsWarn.location.line, 2)
    assert.ok(propsWarn.relatedRuleIds.includes('code/no-body-destructure-props'))

    // 3) 致命 bundler 错误：<View> 里裸写文字（nsh check 抓不到，build 能抓到精确行列）
    fs.writeFileSync(path.join(appDir, 'App.tsx'), [
      'import { mount, View } from "nsh";',
      'import { Destructured } from "./Bad";',
      'mount(() => <View><Destructured title="hi" />裸文字</View>);',
      '',
    ].join('\n'))
    const fatal = await runNativeAudit({ path: appDir })
    assert.equal(fatal.ok, false)
    const looseFinding = fatal.findings.find((f) => f.message.includes('text in <View> is not shown'))
    assert.equal(looseFinding?.location.file, 'App.tsx')
    assert.equal(looseFinding?.location.line, 3)
    assert.ok(typeof looseFinding?.location.column === 'number' && looseFinding.location.column > 0)

    // 4) 临时构建目录已清理：.nsh 下无 audit 临时残留（脚本用的是系统临时目录）
    const nshChildren = fs.readdirSync(path.join(appDir, '.nsh'))
    assert.equal(nshChildren.includes('guide-audit'), false)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('非 NSH 目录调用 audit_native_gates：callTool 抛参数错误，MCP 工具层转 isError', async () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'not-nsh-dir-'))
  try {
    await assert.rejects(callTool('audit_native_gates', { path: emptyDir }), /找不到 nsh\.json/)
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true })
  }
})
