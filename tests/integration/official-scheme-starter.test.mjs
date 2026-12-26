import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { getOfficialStyleScheme } from '../../src/services/official-scheme.mjs'
import { runProjectAudit } from '../../src/services/project-audit-service.mjs'
import { evaluateReportHonesty } from '../../src/services/report-honesty.mjs'

function extractExports(dtsText) {
  const names = new Set()
  for (const m of dtsText.matchAll(/export\s+declare\s+(?:function|const|class)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1])
  for (const m of dtsText.matchAll(/export\s+(?:type|interface)\s+([A-Z][\w$]*)/g)) names.add(m[1])
  return names
}

test('官方组件来源表真实性核对：列出的每个 nsh / nsh/base 组件在真实生成的 .d.ts 中确实存在；声称需自建的确实未内置', { timeout: 90_000 }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scheme-dts-'))
  try {
    execFileSync('nsh', ['init', path.join(tmp, 'app'), '--template', 'ts', '--name', 'schemeapp'], { stdio: 'ignore', timeout: 60_000 })
    const typesDir = path.join(tmp, 'app', '.nsh', 'types', 'nsh')
    assert.ok(fs.existsSync(typesDir), 'nsh init 后应生成 .nsh/types/nsh 类型声明目录')
    const nshExports = extractExports(fs.readFileSync(path.join(typesDir, 'index.d.ts'), 'utf8'))
    const baseExports = extractExports(fs.readFileSync(path.join(typesDir, 'base.d.ts'), 'utf8'))

    const s = getOfficialStyleScheme()
    for (const comp of s.componentSources.fromNshPrimitives.components) {
      assert.ok(nshExports.has(comp), `官方方案称 ${comp} 来自 "nsh"，但真实 index.d.ts 未导出它`)
    }
    const groups = s.componentSources.fromNshBaseBehavior.groups
    const baseNamesChecked = new Set()
    for (const [group, list] of Object.entries(groups)) {
      for (const comp of list) {
        assert.ok(baseExports.has(comp), `官方方案「${group}」称 ${comp} 来自 "nsh/base"，但真实 base.d.ts 未导出它`)
        baseNamesChecked.add(comp)
      }
    }
    assert.ok(baseNamesChecked.size >= 60, `应覆盖至少 60 个常用 nsh/base 组件供 AI 选型，实际 ${baseNamesChecked.size}`)

    // appMustBuildInUi 中列出的纯自建组件名（不含 Surface / Card 这类说明组合词的首段 Surface 或 Card）确认在 nsh/base 中无同名直接导出
    for (const item of s.componentSources.appMustBuildInUi) {
      if (item.name.startsWith('Surface') || item.name.startsWith('Skeleton')) continue // 解释性描述项另行核实
      assert.equal(baseExports.has(item.name), false, `官方方案说 ${item.name} 需自建，但 nsh/base 实际有同名导出，需更新知识表`)
    }
    for (const mustBuild of ['Icon', 'IconButton', 'Field', 'Textarea', 'Badge']) {
      assert.equal(baseExports.has(mustBuild), false)
    }

    // componentImportCheatSheet 中每条 import 的具名符号都在对应模块真实导出
    for (const line of s.componentSources.componentImportCheatSheet) {
      const m = line.match(/^import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+"([^"]+)"/)
      assert.ok(m, `cheatSheet 行应为标准 import 语句：${line}`)
      const names = m[1].split(',').map((x) => x.trim().split(/\s+as\s+/)[0]).filter(Boolean)
      const expSet = m[2] === 'nsh' ? nshExports : baseExports
      for (const n of names) {
        if (n === 'JSX') {
          // JSX 是 namespace/type，来自 types.d.ts 经 nsh/jsx-runtime 导出；starter 文件已用 nsh check 实测通过
          continue
        }
        assert.ok(expSet.has(n), `cheatSheet 导入语句「${line}」中的 ${n} 在 ${m[2]} 的导出中不存在`)
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('官方新项目起步包端到端落地验证：写入 nsh init 工程后 nsh check 零诊断，默认全量 audit_project 零 findings', { timeout: 180_000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'starter-e2e-'))
  const appDir = path.join(tmp, 'app')
  try {
    execFileSync('nsh', ['init', appDir, '--template', 'ts', '--name', 'startere2e'], { stdio: 'ignore', timeout: 60_000 })
    const kit = getOfficialStyleScheme().starterKit
    for (const [rel, entry] of Object.entries(kit.files)) {
      const abs = path.join(appDir, rel)
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, entry.content)
    }
    const nshJsonPath = path.join(appDir, 'nsh.json')
    const nshJson = JSON.parse(fs.readFileSync(nshJsonPath, 'utf8'))
    Object.assign(nshJson, kit.nshJsonPatch)
    fs.writeFileSync(nshJsonPath, JSON.stringify(nshJson, null, 2) + '\n')

    const checkOut = execFileSync('nsh', ['check', '--format', 'json'], { cwd: appDir, encoding: 'utf8', timeout: 90_000 })
    const check = JSON.parse(checkOut)
    assert.deepEqual(check.diagnostics || [], [], `官方起步模板 nsh check 不应有任何类型或 unknown class 诊断：${JSON.stringify(check.diagnostics)}`)

    const audit = await runProjectAudit({ path: appDir, maxFindings: 50 })
    assert.deepEqual(audit.executionErrors, [], `官方起步模板执行不应报错：${JSON.stringify(audit.executionErrors.slice(0, 1))}`)
    assert.equal(audit.findingsTotal ?? audit.totalFindingsBeforeCap, 0, `官方起步模板全量审计应 0 findings，实际：${JSON.stringify(audit.findings.map((f) => [f.ruleId, f.message]))}`)
    assert.equal(audit.summary.errors, 0)
    assert.equal(audit.summary.warnings, 0)
    assert.equal(audit.ok, true)
    assert.equal(evaluateReportHonesty(audit).length, 0)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('真实 MCP stdio 协议端到端：AI 客户端调用 guide_advise(projectStage:"new") 能拿到完整官方样式/编码方案与起步文件', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
  const root = process.cwd()
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'src/mcp-server.mjs')], stderr: 'pipe' })
  const client = new Client({ name: 'new-project-guidance-check', version: '1.0.0' })
  try {
    await client.connect(transport)
    const list = await client.listTools()
    const adviseTool = list.tools.find((t) => t.name === 'guide_advise')
    assert.ok(adviseTool.inputSchema.properties.projectStage, 'MCP listTools 对外 schema 必须暴露 projectStage 参数')

    const res = await client.callTool({ name: 'guide_advise', arguments: { goal: '从零做一个团队任务管理新项目', projectStage: 'new' } })
    assert.notEqual(res.isError, true, `guide_advise 返回 isError: ${res.content?.[0]?.text}`)
    const brief = JSON.parse(res.content[0].text)
    assert.equal(brief.projectStage, 'new')
    assert.equal(brief.officialCodingScheme.languageDecision.defaultForNewApps, 'ts')
    assert.ok(brief.officialStyleScheme.componentSources.uiComponentContract.wrapPairingTable.length === 9)
    assert.ok(brief.officialStyleScheme.starterKit.files['ui/button.tsx'].content.includes('nsh/base'))
    assert.ok(brief.officialStyleScheme.starterKit.files['theme.json'].content.includes('cssVars'))

    const cl = await client.callTool({ name: 'guide_checklist', arguments: { kind: 'new-project' } })
    assert.notEqual(cl.isError, true)
    const checklist = JSON.parse(cl.content[0].text)
    assert.ok(checklist.items.length >= 10)
  } finally {
    await client.close()
  }
})
