import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, execSync } from 'node:child_process'
import { runComponentSampleAudit } from '../../src/services/sample-audit-service.mjs'
import { emitAuditTests } from '../../src/services/test-emit-service.mjs'

function makeUiProject() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nsh-samples-m4-'))
  const appDir = path.join(base, 'app')
  execFileSync('nsh', ['init', appDir, '--template', 'ts', '--name', 'sampleapp'], { stdio: 'ignore' })

  fs.mkdirSync(path.join(appDir, 'ui'), { recursive: true })
  // 良好封装的 Switch：track/thumb 样式齐全、有触摸行高、有名称
  fs.writeFileSync(path.join(appDir, 'ui', 'good-switch.tsx'), `import { Switch } from "nsh/base";
export interface GoodSwitchProps {
  /** 无障碍标签 */
  label: string;
  /** 开关值 */
  checked?: boolean;
  /** 值变化请求 */
  onChange?: (e: { checked: boolean }) => void;
}
export function GoodSwitch(props: GoodSwitchProps) {
  return <Switch checked={props.checked} onChange={props.onChange} accessibilityLabel={props.label} class="min-h-11 items-center focus-visible:outline-2" trackClass="w-11 h-6 rounded-full bg-muted checked:bg-primary" thumbClass="size-5 rounded-full bg-background" />;
}
`)
  // 坏封装 Switch：没写 trackClass/thumbClass，部件不可见
  fs.writeFileSync(path.join(appDir, 'ui', 'bare-switch.tsx'), `import { Switch } from "nsh/base";
export interface BareSwitchProps {
  /** 标签 */
  label: string;
  /** 值 */
  checked?: boolean;
}
export function BareSwitch(props: BareSwitchProps) {
  return <Switch checked={props.checked} accessibilityLabel={props.label} class="min-h-11 items-center" />;
}
`)
  return { base, appDir }
}

test('audit_component_samples：坏封装 Switch 样例测试抓出未样式化部件并附测试源码；好封装不误报', async () => {
  const { base, appDir } = makeUiProject()
  try {
    const bad = await runComponentSampleAudit({ path: appDir, component: 'BareSwitch' })
    assert.equal(bad.componentsAudited.length, 1)
    assert.ok(bad.samplesFlatCount >= 2, '应自动合成 default + 状态样本')
    const partRule = bad.coverage.find((c) => c.ruleId === 'design/unstyled-base-parts')
    assert.equal(partRule?.status, 'violated', `BareSwitch 部件违规应被样例测试抓到：${JSON.stringify(bad.findings.slice(0, 3))}`)
    assert.ok(bad.findings.some((f) => f.ruleId === 'design/unstyled-base-parts' && f.message.includes('BareSwitch')))
    assert.ok(Array.isArray(bad.generatedTests) && bad.generatedTests.length === 2)
    assert.ok(bad.generatedTests.some((g) => g.source.includes('nsh/test') && g.source.includes('open(')))

    const good = await runComponentSampleAudit({ path: appDir, component: 'GoodSwitch' })
    const goodPartRule = good.coverage.find((c) => c.ruleId === 'design/unstyled-base-parts')
    assert.equal(goodPartRule?.status, 'passed', `GoodSwitch 部件样式齐全不应误报，实际：${JSON.stringify(good.findings.filter((f) => f.ruleId === 'design/unstyled-base-parts'))}`)

    // propsVariants 注入自定义样本值
    const custom = await runComponentSampleAudit({ path: appDir, component: 'GoodSwitch', propsVariants: [{ label: 'MyCustomLabelXYZ', checked: true }] })
    assert.ok(custom.generatedTests[0].source.includes('MyCustomLabelXYZ'), 'propsVariants 应写入生成的样例入口源码')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('audit_emit_tests：导出测试可直接用纯 nsh test 运行通过；默认拒绝覆盖已存在文件', () => {
  const { base, appDir } = makeUiProject()
  try {
    const outDir = path.join(appDir, 'tests', 'nsh-guide-exported')
    const res = emitAuditTests({
      path: appDir,
      outputDir: outDir,
      component: 'GoodSwitch',
      includeAppScenarios: true,
      includeDefaultScenarios: false,
      scenarios: [{ id: 'smoke-tap', open: { platform: 'ios' }, steps: [{ do: 'press', selector: 'text:Tap' }] }],
    })
    assert.equal(res.ok, true)
    assert.ok(fs.existsSync(outDir))
    const testFiles = fs.readdirSync(outDir).filter((f) => f.endsWith('.test.tsx')).sort()
    assert.equal(testFiles.length, 2, '应导出组件样本测试和应用场景测试两个 .test.tsx 文件')

    // 直接执行工具返回给用户的 runCommand（纯 nsh CLI，不经过 MCP 或我们的 runner）
    const out = execSync(res.runCommand, { cwd: res.appRoot, encoding: 'utf8', timeout: 120_000 })
    const parsed = JSON.parse(out)
    assert.equal(parsed.ok, true, `导出的测试独立 nsh test 应通过：${JSON.stringify(parsed)}`)
    assert.ok(parsed.summary.total >= 3 && parsed.summary.failed === 0)

    // 重复导出默认拒绝覆盖，原文件字节保持不变
    const firstContent = fs.readFileSync(path.join(outDir, testFiles[0]), 'utf8')
    assert.throws(
      () => emitAuditTests({ path: appDir, outputDir: outDir, component: 'GoodSwitch', scenarios: [{ id: 'smoke-tap', steps: [] }] }),
      (e) => { assert.equal(e.code, 'ERR_FILE_EXISTS'); assert.match(e.message, /未写入任何文件/); return true },
    )
    assert.equal(fs.readFileSync(path.join(outDir, testFiles[0]), 'utf8'), firstContent, '拒绝覆盖时已有文件字节不能改变')

    // 显式 overwrite: true 允许重写
    const again = emitAuditTests({ path: appDir, outputDir: outDir, component: 'GoodSwitch', includeDefaultScenarios: false, overwrite: true })
    assert.equal(again.ok, true)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})
