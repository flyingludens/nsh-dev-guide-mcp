import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('官方 Client 通过真实 stdio 逐个调用全部 10 个工具（含默认 fast 的 audit_project 与样例/导出工具）', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nsh-all10-'))
  const appDir = path.join(tmp, 'app')
  const outDir = path.join(tmp, 'emitted-tests')
  execFileSync('nsh', ['init', appDir, '--template', 'ts', '--name', 'allten'], { stdio: 'ignore' })

  fs.mkdirSync(path.join(appDir, 'ui'), { recursive: true })
  fs.writeFileSync(path.join(appDir, 'ui', 'mini-btn.tsx'), [
    'import { Button as BaseBtn, Text } from "nsh/base";',
    'export interface MiniBtnProps { label: string }',
    'export function MiniBtn(props: MiniBtnProps) {',
    '  return <BaseBtn accessibilityLabel={props.label} class="min-h-11 px-4 bg-primary active:opacity-80 focus-visible:outline-2"><Text class="text-primary-foreground">{props.label}</Text></BaseBtn>;',
    '}',
  ].join('\n'))

  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'src/mcp-server.mjs')], stderr: 'pipe' })
  const client = new Client({ name: 'all-ten-client', version: '1.0.0' })
  try {
    await client.connect(transport)
    const { tools } = await client.listTools()
    assert.equal(tools.length, 10)

    const invoke = async (name, args) => {
      const r = await client.callTool({ name, arguments: args })
      assert.notEqual(r.isError, true, `工具 ${name} 返回了 isError: ${r.content?.[0]?.text}`)
      return JSON.parse(r.content[0].text)
    }

    const lr = await invoke('list_rules', {})
    assert.equal(lr.catalogTotal, 144)
    const { getImplementedRuleIds } = await import('../../src/services/mcp-tools.mjs')
    const implSet = getImplementedRuleIds()
    assert.equal(lr.rules.filter((x) => x.implemented).length, implSet.size, 'list_rules 报告 implemented:true 的规则应与真实执行器注册集合大小一致')
    assert.equal(lr.rules.every((x) => x.implemented === implSet.has(x.id)), true, '每条规则的 implemented 标志应与执行器注册表一一对应')

    const lk = await invoke('guide_lookup', { ruleIds: ['design/color-semantic-only'] })
    assert.equal(lk.rules.length, 1)

    const gc = await invoke('guide_checklist', { kind: 'finishing' })
    assert.equal(gc.groups.length, 15)

    const std = await invoke('get_standard', {})
    assert.equal(std.ruleCount, 144)

    const adv = await invoke('guide_advise', { goal: '做一个对话框确认删除', kind: 'overlay' })
    assert.ok(adv.mustRules.length >= 3)

    const gcc = await invoke('guide_check_code', { code: 'function R(props: { x: string }) { const { x } = props; return <Text>{x}</Text>; }', filename: 'components/R.tsx' })
    assert.ok(gcc.findings.some((f) => f.ruleId === 'code/no-body-destructure-props'))

    const ng = await invoke('audit_native_gates', { path: appDir })
    assert.equal(ng.scope, 'native-gates')

    // 省略 mode 验证默认 fast 生效（并验证 ui 样例矩阵在默认 fast 中也一并运行）
    const ap = await invoke('audit_project', { path: appDir, runProjectTests: false, targets: ['ios'], maxFindings: 30 })
    assert.equal(ap.mode, 'fast', 'audit_project 默认 mode 应为 fast')
    assert.equal(ap.runtimeSamples.componentsPlanned, 1)
    assert.equal(ap.finishingChecklist.length, 15)

    const cs = await invoke('audit_component_samples', { path: appDir, component: 'MiniBtn' })
    assert.equal(cs.componentsAudited.length, 1)
    assert.ok(Array.isArray(cs.generatedTests) && cs.generatedTests.length === 2)

    const em = await invoke('audit_emit_tests', { path: appDir, outputDir: outDir, component: 'MiniBtn', includeAppScenarios: false })
    assert.equal(em.ok, true)
    assert.equal(em.writtenFiles.length, 2)
  } finally {
    try { await client.close() } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
  }
})
