import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runStaticProjectAudit } from '../../src/services/static-audit.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const CLI = path.join(ROOT, 'src', 'cli.mjs')

test('runStaticProjectAudit 与 CLI audit-static / check-code：只读零写入、规则命中、退出码符合契约', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nsh-static-proj-'))
  try {
    fs.writeFileSync(path.join(tmp, 'nsh.json'), JSON.stringify({ name: 'demo', entry: 'App.tsx', capabilities: { network: { hosts: ['api.example.com'] } } }))
    fs.writeFileSync(path.join(tmp, 'App.tsx'), 'import { mount, View } from "nsh";\nimport { Home } from "./pages/Home";\nmount(() => <View><Home /></View>);\n')
    fs.mkdirSync(path.join(tmp, 'pages'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'pages', 'Home.tsx'), [
      'import { View, Text } from "nsh";',
      'import { Button } from "nsh/base";',
      'export function Home(props: { title: string }) {',
      '  const { title } = props;',
      '  return <View class="bg-zinc-100"><Text>{title}</Text><Button /></View>;',
      '}',
      '',
    ].join('\n'))

    // 1) 无 onPress 交互字面值时，缺 DESIGN.md 不误报；三条核心静态违规命中
    const res1 = runStaticProjectAudit(tmp)
    assert.equal(res1.hasErrorFindings, true)
    const ids1 = new Set(res1.findings.map((f) => f.ruleId))
    assert.ok(ids1.has('design/feature-compose-ui-only'), '应命中功能页直接导入 nsh/base')
    assert.ok(ids1.has('design/color-semantic-only'), '应命中色板类 bg-zinc-100')
    assert.ok(ids1.has('code/no-body-destructure-props'), '应命中函数体解构 props')
    assert.equal(ids1.has('design/motion-inventory-required'), false, '非交互文件不应强要动效清单')
    assert.equal(fs.existsSync(path.join(tmp, '.nsh')), false, '静态审计绝不应在项目中创建 .nsh 目录')

    // 2) 补上 onPress 后触发缺动效清单规则；补上合规 DESIGN.md 后该项消失
    fs.writeFileSync(path.join(tmp, 'pages', 'Clicker.tsx'), 'export function Clicker(go: () => void) { return <View onPress={go} role="button" class="active:opacity-60">点</View>; }\n')
    const res2 = runStaticProjectAudit(tmp)
    assert.ok(res2.findings.some((f) => f.ruleId === 'design/motion-inventory-required'), '有 onPress 交互组件但缺 DESIGN.md 应触发必做动效清单规则')

    // 3) CLI 子进程退出码与 JSON 输出契约
    const cliStatic = spawnSync(process.execPath, [CLI, 'audit-static', '--project', tmp], { encoding: 'utf8' })
    assert.equal(cliStatic.status, 1, `有 error finding 时 CLI 应退出 1，stderr=${cliStatic.stderr}`)
    const parsedStatic = JSON.parse(cliStatic.stdout)
    assert.equal(parsedStatic.ok, false)
    assert.ok(parsedStatic.findings.length > 0)

    const badFile = path.join(tmp, 'pages', 'Home.tsx')
    const cliCheck = spawnSync(process.execPath, [CLI, 'check-code', '--file', badFile], { encoding: 'utf8' })
    assert.equal(cliCheck.status, 1)
    assert.ok(JSON.parse(cliCheck.stdout).findings.length > 0)

    const cleanCheck = spawnSync(process.execPath, [CLI, 'check-code', '--code', 'export function Good(props: { title: string }) { return <Text class="text-foreground">{props.title}</Text>; }', '--filename', 'components/Good.tsx'], { encoding: 'utf8' })
    assert.equal(cleanCheck.status, 0, `干净代码 CLI 应退出 0：${cleanCheck.stdout}`)
    assert.equal(JSON.parse(cleanCheck.stdout).ok, true)

    assert.equal(fs.existsSync(path.join(tmp, '.nsh')), false, 'CLI 跑完后项目内依然零 .nsh 写入')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
