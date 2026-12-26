import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runProjectAudit } from '../../src/services/project-audit-service.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const CLI = path.join(ROOT, 'src', 'cli.mjs')

function runCli(args, opts = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: ROOT, timeout: opts.timeoutMs || 120_000 })
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}

test('CLI 协议与参数解析：help/无参/未知命令退出码 0/2/2，--key=value 与布尔旗标解析', () => {
  const h = runCli(['help'])
  assert.equal(h.code, 0)
  assert.ok(h.stdout.startsWith('nsh-dev-guide-mcp CLI'))
  assert.equal(runCli([]).code, 2)

  const unknown = runCli(['definitely-unknown-cmd'])
  assert.equal(unknown.code, 2)
  assert.match(unknown.stderr, /未知子命令 "definitely-unknown-cmd"/)

  const lr = runCli(['list-rules', '--guide=coding', '--level', 'must', '--mode=auto'])
  assert.equal(lr.code, 0)
  const lrJson = JSON.parse(lr.stdout)
  assert.equal(lrJson.catalogTotal, 144)
  assert.ok(lrJson.total > 20 && lrJson.rules.every((r) => r.guide === 'coding' && r.level === 'must' && r.mode === 'auto' && r.implemented === true))

  const lk = runCli(['lookup', '--rule-ids=design/color-semantic-only'])
  assert.equal(lk.code, 0)
  const lkJson = JSON.parse(lk.stdout)
  assert.equal(lkJson.count, 1)
  assert.equal(lkJson.rules[0].id, 'design/color-semantic-only')

  const cl = runCli(['checklist', '--kind=new-project'])
  assert.equal(cl.code, 0)
  assert.ok(JSON.parse(cl.stdout).items.length >= 10)

  const st = runCli(['standard'])
  assert.equal(st.code, 0)
  const stJson = JSON.parse(st.stdout)
  assert.equal(stJson.ruleCount, 144)
  assert.equal(stJson.server, 'nsh-dev-guide-mcp')
})

test('CLI 检查/指导/导出类子命令退出码契约：0 干净、1 error 违规、2 参数或文件异常', () => {
  const clean = runCli(['check-code', '--code', '<Text class="text-foreground">你好</Text>', '--filename', 'pages/Clean.tsx', '--role', 'feature'])
  assert.equal(clean.code, 0)
  assert.equal(JSON.parse(clean.stdout).ok, true)

  // props 函数体解构属于 must error 静态规则
  const bad = runCli(['check-code', '--code', 'function Page(props: { title: string }) {\n  const { title } = props;\n  return <Text>{title}</Text>;\n}', '--filename=pages/Bad.tsx', '--role=feature', '--scope=coding'])
  assert.equal(bad.code, 1, `must error 违规应退出码 1，实际 ${bad.code}：${bad.stdout.slice(0, 400)}`)
  assert.equal(JSON.parse(bad.stdout).ok, false)

  const adv = runCli(['advise', '--goal', '从零做一个纯 Rust 任务应用', '--stage', 'new', '--mode=rust', '--max-chars', '12000'])
  assert.equal(adv.code, 0)
  const advJson = JSON.parse(adv.stdout)
  assert.equal(advJson.projectStage, 'new')
  assert.equal(advJson.officialCodingScheme.languageDecision.recommendedTemplate, 'rust')

  const missingFile = runCli(['check-code', '--file', '/nonexistent/file-does-not-exist.tsx'])
  assert.equal(missingFile.code, 2)
  assert.ok(missingFile.stderr.trim().length > 0)

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-emit-'))
  try {
    const outDir = path.join(tmp, 'out')
    // 用一个干净模板 App.tsx 导出应用场景测试（不依赖组件样本也能导出）
    const appDir = path.join(tmp, 'app')
    execFileSync('nsh', ['init', appDir, '--template', 'ts', '--name', 'cliemit'], { stdio: 'ignore', timeout: 60_000 })
    const emOk = runCli(['emit-tests', '--project', appDir, '--out-dir', outDir])
    assert.equal(emOk.code, 0, `emit-tests 首次导出应成功：${emOk.stderr}`)
    const emJson = JSON.parse(emOk.stdout)
    assert.ok(emJson.runCommand.startsWith('nsh test '))

    const emDup = runCli(['emit-tests', '--project', appDir, '--out-dir', outDir])
    assert.equal(emDup.code, 2, '默认拒绝覆盖已存在文件应走错误退出码 2')
    assert.match(emDup.stderr, /错误：/)
    assert.match(emDup.stderr, /overwrite/)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('CLI 原生门禁与组件样例子命令在临时工程真机执行（含 --with-tests 布尔旗标与 --component 参数）', { timeout: 180_000 }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-native-'))
  const appDir = path.join(tmp, 'app')
  try {
    execFileSync('nsh', ['init', appDir, '--template', 'ts', '--name', 'clinative'], { stdio: 'ignore', timeout: 60_000 })
    const an = runCli(['audit-native', '--project', appDir, '--max-findings', '20'])
    assert.equal(an.code, 0, `干净模板 audit-native 应退出码 0：${an.stdout.slice(0, 400)}`)
    assert.equal(JSON.parse(an.stdout).ok, true)

    const anTests = runCli(['audit-native', '--project', appDir, '--with-tests', '--max-findings=10'])
    assert.equal(anTests.code, 0, `带 --with-tests 的干净模板应通过：${anTests.stdout.slice(0, 300)}`)

    fs.mkdirSync(path.join(appDir, 'ui'), { recursive: true })
    fs.writeFileSync(path.join(appDir, 'ui', 'cli-btn.tsx'), [
      'import { Text } from "nsh";',
      'import { Button as BaseBtn } from "nsh/base";',
      'export interface CliBtnProps { label?: string }',
      'export function CliBtn(props: CliBtnProps) { return <BaseBtn accessibilityLabel={props.label || "按钮"} class="min-h-11 px-4 bg-primary" onPress={() => {}}><Text class="text-primary-foreground">{props.label || "好"}</Text></BaseBtn>; }',
    ].join('\n'))
    const cs = runCli(['audit-samples', '--project', appDir, '--component', 'CliBtn'])
    assert.equal(cs.code, 0, `audit-samples 应退出码 0：${cs.stderr.slice(0, 300)}`)
    const csJson = JSON.parse(cs.stdout)
    assert.equal(csJson.componentsAudited.length, 1)
    assert.equal(csJson.componentsAudited[0].componentName, 'CliBtn')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

const DSL_APP_TSX = `import { mount, View, Text, Scroll } from "nsh";
import { Input, NavStack, NavPage, createNavStack } from "nsh/base";
import { signal } from "nsh";

type Route = { name: "home" } | { name: "detail" };
const nav = createNavStack<Route>([{ name: "home" }]);

function HomeBody() {
  const status = signal("初始状态");
  return (
    <View class="flex-1 bg-background p-4 gap-3">
      <Text>首页标记文本</Text>
      <Text class="text-lg text-foreground">{status()}</Text>
      <Input testID="inp" accessibilityLabel="NameInput" placeholder="姓名" onSubmit={() => status.set("已提交")} onChange={() => {}} class="min-h-12 border border-border px-3 text-foreground" />
      <View role="button" testID="btn-press" accessibilityLabel="PressMe" onPress={() => status.set("已点击")} class="min-h-11 px-4 bg-primary justify-center"><Text class="text-primary-foreground">点我</Text></View>
      <View role="button" testID="push-detail" accessibilityLabel="PushDetail" onPress={() => nav.push({ name: "detail" })} class="min-h-11 px-4 bg-secondary justify-center"><Text>进入详情页</Text></View>
      <Scroll testID="sc" class="h-40 border border-border" contentClass="p-2 gap-2">
        {Array.from({ length: 30 }, (_, i) => <Text key={i} class="text-foreground">{"滚动行 " + i}</Text>)}
      </Scroll>
    </View>
  );
}

function App() {
  return (
    <NavStack state={nav} class="flex-1 bg-background">
      {(route: Route) => route.name === "detail"
        ? <NavPage title="详情"><View class="p-4"><Text>详情页正文</Text></View></NavPage>
        : <NavPage title="首页" class="flex-1 bg-background"><HomeBody /></NavPage>}
    </NavStack>
  );
}
mount(App);
`

test('场景 DSL 标准步骤在真实无头引擎里编译并执行零错误；失败的 assertText 断言如实进入 executionErrors 且 ok=false', { timeout: 180_000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsl-live-'))
  const appDir = path.join(tmp, 'app')
  try {
    execFileSync('nsh', ['init', appDir, '--template', 'ts', '--name', 'dsllive'], { stdio: 'ignore', timeout: 60_000 })
    fs.writeFileSync(path.join(appDir, 'App.tsx'), DSL_APP_TSX)

    const steps = [
      { do: 'type', selector: 'id:inp', text: 'Alice' },
      { do: 'clear', selector: 'id:inp' },
      { do: 'type', selector: 'id:inp', text: 'Bob' },
      { do: 'submit', selector: 'id:inp' },
      { do: 'assertText', text: '已提交' },
      { do: 'press', selector: 'id:btn-press' },
      { do: 'assertText', text: '已点击' },
      { do: 'assertText', text: '绝对不可能出现的字样ZYXW', not: true },
      { do: 'assertShows', selector: 'id:btn-press' },
      { do: 'assertShows', selector: 'id:nonexistent', not: true },
      { do: 'hover', selector: 'id:btn-press' },
      { do: 'scroll', selector: 'id:sc', distance: 150 },
      { do: 'keyboard.press', keys: 'tab' },
      { do: 'setViewport', width: 860, height: 640 },
      { do: 'setColorScheme', scheme: 'dark' },
      { do: 'waitFor', selector: 'id:btn-press', timeout: 3000 },
      { do: 'wait', ms: 30 },
      { do: 'press', selector: 'id:push-detail' },
      { do: 'assertText', text: '详情页正文' },
      { do: 'back' },
      { do: 'assertText', text: '首页标记文本' },
    ]

    const rGood = await runProjectAudit({
      path: appDir,
      runProjectTests: false,
      scenarios: [
        { id: 'dsl-macos-full', open: { platform: 'macos', width: 900, height: 700 }, steps },
        { id: 'dsl-ios-kb', open: { platform: 'ios', width: 390, height: 844 }, steps: [{ do: 'setKeyboardHeight', height: 200 }, { do: 'waitFor', selector: 'id:btn-press', timeout: 2000 }] },
      ],
      rules: { include: ['design/finishing-groups-coverage-honesty'] },
      maxFindings: 50,
    })

    assert.deepEqual(rGood.stages.runtime.testFailures, [], `DSL 步骤不应产生测试失败：${JSON.stringify(rGood.stages.runtime.testFailures.slice(0, 2))}`)
    assert.deepEqual(rGood.stages.runtime.auditErrors, [], `DSL 步骤不应产生 audit 错误：${JSON.stringify(rGood.stages.runtime.auditErrors.slice(0, 2))}`)
    assert.deepEqual(rGood.executionErrors, [], `DSL 步骤不应进入 executionErrors：${JSON.stringify(rGood.executionErrors).slice(0, 600)}`)
    assert.ok(rGood.stages.runtime.snapshotsProduced >= steps.length, '每个普通 DSL 步骤后都应输出自定义观测快照')

    // 故意失败的 assertText：验证不是吞掉失败，而是如实上报 executionErrors 且报告 ok=false
    const rBad = await runProjectAudit({
      path: appDir,
      runProjectTests: false,
      scenarios: [{ id: 'dsl-fail', open: { platform: 'ios', width: 390, height: 844 }, steps: [{ do: 'assertText', text: '绝不会存在的断言文本QWER' }] }],
      rules: { include: ['design/finishing-groups-coverage-honesty'] },
    })
    assert.equal(rBad.ok, false, '场景断言失败时报告 ok 必须为 false')
    assert.ok(rBad.executionErrors.some((e) => e.stage === 'generated-probe-tests'), `executionErrors 应包含 generated-probe-tests 失败详情：${JSON.stringify(rBad.executionErrors).slice(0, 600)}`)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('CLI audit 子命令：默认 fast 输出有效报告 JSON 且退出码与报告 ok 严格一致', { timeout: 120_000 }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-audit-cmd-'))
  const appDir = path.join(tmp, 'app')
  try {
    execFileSync('nsh', ['init', appDir, '--template', 'ts', '--name', 'cliauditcmd'], { stdio: 'ignore', timeout: 60_000 })
    const r = runCli(['audit', '--project', appDir, '--no-project-tests', '--max-findings', '10', '--timeout-ms', '60000'], { timeoutMs: 120_000 })
    assert.ok(r.code === 0 || r.code === 1, `audit 退出码只应为 0 或 1，实际 ${r.code} stderr=${r.stderr.slice(0, 200)}`)
    const j = JSON.parse(r.stdout)
    assert.equal(j.mode, 'fast')
    assert.equal(j.summary.rulesTotalInScope, 144)
    assert.equal(r.code, j.ok ? 0 : 1, 'CLI audit 退出码应与报告 ok 字段严格一致')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('CLI 可选参数分支矩阵：全默认分支、位置参数 goal、--mode static、字符串布尔与 scope/rule-ids/group/max-items 透传', { timeout: 120_000 }, () => {
  const allRules = runCli(['list-rules'])
  assert.equal(allRules.code, 0)
  assert.equal(JSON.parse(allRules.stdout).total, 144)

  const kw = runCli(['lookup', '--query', '颜色 token', '--limit', '3'])
  assert.equal(kw.code, 0)
  assert.ok(JSON.parse(kw.stdout).count <= 3)

  const grp = runCli(['checklist', '--kind', 'finishing', '--group', '圆角', '--max-items', '2'])
  assert.equal(grp.code, 0)
  assert.ok(JSON.parse(grp.stdout).items.length <= 2)

  const scoped = runCli(['check-code', '--code', '<View class="bg-zinc-100">x</View>', '--scope', 'design', '--rule-ids', 'design/color-semantic-only'])
  assert.equal(scoped.code, 1)
  const scopedJson = JSON.parse(scoped.stdout)
  assert.equal(scopedJson.ok, false)
  assert.ok(scopedJson.findings.length >= 1)

  const posGoal = runCli(['advise', '列表复用任务'])
  assert.equal(posGoal.code, 0)
  assert.equal(JSON.parse(posGoal.stdout).goal, '列表复用任务')

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-branches-'))
  const appDir = path.join(tmp, 'app')
  try {
    execFileSync('nsh', ['init', appDir, '--template', 'ts', '--name', 'clibranches'], { stdio: 'ignore', timeout: 60_000 })
    const auStatic = runCli(['audit', '--project', appDir, '--mode', 'static', '--max-findings', '5'])
    assert.ok(auStatic.code === 0 || auStatic.code === 1)
    assert.equal(JSON.parse(auStatic.stdout).mode, 'static')
    assert.ok(JSON.parse(auStatic.stdout).coverage.every((c) => c.status !== 'proxy-or-manual'))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
