import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { runProjectAudit } from '../../src/services/project-audit-service.mjs'
import { evaluateReportHonesty } from '../../src/services/report-honesty.mjs'
import { getImplementedRuleIds } from '../../src/services/executor-registry.mjs'
import { loadCatalog } from '../../src/rules/registry.mjs'
import { commandExists } from '../../src/infra/proc.mjs'
import { parseTraceStream } from '../../src/adapters/trace-parser.mjs'
import { buildTraceObservations } from '../../src/adapters/trace-state.mjs'
import { evaluateProbeRun } from '../../src/services/probe-evaluator.mjs'

function initApp(name) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `nsh-exec-${name}-`))
  const appDir = path.join(base, 'app')
  execFileSync('nsh', ['init', appDir, '--template', 'ts', '--name', name], { stdio: 'ignore', timeout: 60_000 })
  return { base, appDir, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) }
}

const RICH_APP_TSX = `
import { mount, View, Text, Scroll, List, openUrl, signal } from "nsh";
import { Dialog, Tab } from "nsh/base";

const items = Array.from({ length: 200 }, (_, i) => ({ id: i, label: "Row " + i }));

function App() {
  const mode = signal("home");
  const dGood = signal(false);
  const dBad = signal(false);
  const lText = signal("初始链接文字");
  const count = signal(0);
  const big = signal(false);
  const selGood = signal(0);
  const selBad = signal(0);

  const navBtn = (id: string, m: string, label: string) => (
    <View testID={id} accessibilityLabel={label} onPress={() => mode.set(m)} class="p-2 bg-muted mb-1"><Text>{label}</Text></View>
  );

  return (
    <View class="flex-1 bg-background p-4">
      {mode() === "home" && (
        <View>
          {navBtn("nav-og", "og", "Nav Good Overlay")}
          {navBtn("nav-ob", "ob", "Nav Bad Overlay")}
          {navBtn("nav-lg", "lg", "Nav Link Good")}
          {navBtn("nav-lb", "lb", "Nav Link Bad")}
          {navBtn("nav-listg", "listg", "Nav List Good")}
          {navBtn("nav-listb", "listb", "Nav List Bad")}
          {navBtn("nav-wg", "wg", "Nav Work Good")}
          {navBtn("nav-wb", "wb", "Nav Work Bad")}
          {navBtn("nav-sg", "sg", "Nav Sel Good")}
          {navBtn("nav-sb", "sb", "Nav Sel Bad")}
          {navBtn("nav-scr", "scr", "Nav Scroll Good")}
          {navBtn("nav-scrb", "scrb", "Nav Scroll Bad")}
          {navBtn("nav-al", "al", "Nav Align Groups")}
        </View>
      )}
      {mode() === "og" && (
        <View class="flex-1">
          <View role="button" testID="open-og" accessibilityLabel="OpenGoodDialog" onPress={() => dGood.set(true)} class="p-3 bg-primary mb-2"><Text>Open Good Dialog</Text></View>
          <Dialog open={dGood()} onOpenChange={(o: boolean) => dGood.set(o)} accessibilityLabel="GoodDlg">
            <View class="p-4"><Text>Good Dialog Content</Text></View>
          </Dialog>
        </View>
      )}
      {mode() === "ob" && (
        <View class="flex-1">
          <View role="button" testID="open-ob" accessibilityLabel="OpenBadDialog" onPress={() => dBad.set(true)} class="p-3 bg-primary mb-2"><Text>Open Bad Dialog</Text></View>
          <Dialog open={dBad()} closeOnEscape={false} onOpenChange={(o: boolean) => dBad.set(o)} accessibilityLabel="BadDlg">
            <View class="p-4"><Text>Bad Dialog Content</Text></View>
          </Dialog>
        </View>
      )}
      {mode() === "lg" && (
        <View role="link" accessibilityLabel="ExtLink" onPress={() => { openUrl("https://example.com/docs"); }} class="p-4"><Text>External Docs Link</Text></View>
      )}
      {mode() === "lb" && (
        <View role="link" accessibilityLabel="InternalLink" onPress={() => { lText.set("内部详情页已切换"); }} class="p-4"><Text>{lText()}</Text></View>
      )}
      {mode() === "listg" && (
        <List testID="list-g" class="flex-1 h-96" each={items} estimatedItemSize={40}>{(it: any) => <View class="h-10"><Text>{("Item " + it().id)}</Text></View>}</List>
      )}
      {mode() === "listb" && (
        <Scroll testID="list-b" class="flex-1 h-96">{items.map((it) => <Text key={it.id} class="h-10">{"ScrollRow " + it.id}</Text>)}</Scroll>
      )}
      {mode() === "wg" && (
        <View role="button" testID="wb-good" accessibilityLabel="CounterGood" onPress={() => count.set(count() + 1)} class="p-3"><Text>{"Good count " + count()}</Text></View>
      )}
      {mode() === "wb" && (
        <View class="flex-1">
          <View role="button" testID="wb-bad" accessibilityLabel="RebuildAll" onPress={() => big.set(!big())} class="p-3 bg-primary mb-2"><Text>Toggle Big Tree</Text></View>
          {big() && <View>{items.map((it) => <View key={it.id} class="h-2 w-10 bg-primary m-1" />)}</View>}
        </View>
      )}
      {mode() === "sg" && (
        <View class="flex-row gap-4">
          <Tab testID="tab-a" selected={selGood() === 0} onPress={() => selGood.set(0)}><Text>AlphaTab</Text></Tab>
          <Tab testID="tab-b" selected={selGood() === 1} onPress={() => selGood.set(1)}><Text>BetaTab</Text></Tab>
        </View>
      )}
      {mode() === "sb" && (
        <View class="flex-row gap-4">
          <Tab testID="tab-c" selected={selBad() === 0} onPress={() => selBad.set(0)}><Text>FirstTab</Text></Tab>
          <Tab testID="tab-d" selected={selBad() === 1} onPress={() => {}}><Text>SecondTab</Text></Tab>
        </View>
      )}
      {mode() === "scr" && (
        <Scroll class="h-80 bg-card" contentClass="p-2 gap-2"><View class="h-20 bg-muted" /><Text>Plain scroll content</Text></Scroll>
      )}
      {mode() === "scrb" && (
        <Scroll class="h-80 bg-card"><View class="p-2"><Scroll class="h-40 bg-muted"><Text>Nested inner scroll</Text></Scroll></View></Scroll>
      )}
      {mode() === "al" && (
        <View class="p-4 gap-2">
          <Text testID="ga1" class="ml-4">Good spine A</Text>
          <Text testID="ga2" class="ml-4">Good spine B</Text>
          <Text testID="ba1" class="ml-2">Bad spine A</Text>
          <Text testID="ba2" class="ml-8">Bad spine B</Text>
        </View>
      )}
    </View>
  );
}
mount(App);
`

const scenarioFromNav = (id, navId, step) => ({
  id,
  open: { platform: step.platform || 'ios', width: step.platform === 'macos' ? 800 : 390, height: step.platform === 'macos' ? 600 : 844 },
  steps: [{ do: 'press', selector: `id:${navId}` }, step],
})

test('动作与几何运行期执行器在真实 nsh test 下区分好/坏样本，且覆盖计数与自检一致', { timeout: 240_000 }, async () => {
  const p = initApp('richprobes')
  try {
    fs.writeFileSync(path.join(p.appDir, 'App.tsx'), RICH_APP_TSX)
    const scenarios = [
      scenarioFromNav('s-og', 'nav-og', { do: 'probeOverlay', trigger: 'id:open-og', dismissBy: 'escape' }),
      scenarioFromNav('s-ob', 'nav-ob', { do: 'probeOverlay', trigger: 'id:open-ob', dismissBy: 'escape' }),
      scenarioFromNav('s-lg', 'nav-lg', { do: 'probeLink' }),
      scenarioFromNav('s-lb', 'nav-lb', { do: 'probeLink' }),
      scenarioFromNav('s-listg', 'nav-listg', { do: 'probeList', selector: 'id:list-g', expectedItems: 200, scrollBy: 1200 }),
      scenarioFromNav('s-listb', 'nav-listb', { do: 'probeList', selector: 'id:list-b', expectedItems: 200, scrollBy: 1200 }),
      scenarioFromNav('s-wg', 'nav-wg', { do: 'probeWorkBudget', platform: 'macos' }),
      scenarioFromNav('s-wb', 'nav-wb', { do: 'probeWorkBudget', platform: 'macos' }),
      scenarioFromNav('s-sg', 'nav-sg', { do: 'probeSelection' }),
      scenarioFromNav('s-sb', 'nav-sb', { do: 'probeSelection' }),
      scenarioFromNav('s-scr', 'nav-scr', { do: 'wait', ms: 20 }),
      scenarioFromNav('s-scrb', 'nav-scrb', { do: 'wait', ms: 20 }),
      scenarioFromNav('s-al', 'nav-al', { do: 'wait', ms: 20 }),
    ]

    const targetRules = [
      'design/overlay-minimal-and-dismiss-focus',
      'design/button-vs-link-external-only',
      'code/list-virtualization-runtime-probe',
      'code/perf-deterministic-work-counts',
      'design/selection-persists-and-ax',
      'code/scroll-owner-insets-content-padding',
      'design/alignment-sibling-spines',
      'design/finishing-groups-coverage-honesty',
    ]
    const r = await runProjectAudit({
      path: p.appDir,
      runProjectTests: false,
      scenarios,
      policy: { alignSelectors: [{ testIDs: ['ga1', 'ga2'], edge: 'left' }, { testIDs: ['ba1', 'ba2'], edge: 'left' }] },
      rules: { include: targetRules },
      maxFindings: 200,
    })

    assert.deepEqual(r.executionErrors, [], `探针执行不应有错误：${JSON.stringify(r.executionErrors.slice(0, 1))}`)
    assert.equal(r.reportSelfCheck.issuesFound, 0, '报告诚实自检应 0 问题')
    assert.equal(evaluateReportHonesty(r).length, 0, '最终报告再次过报告诚实自检器也应 0 问题')

    // 期望：每条规则都是 violated（因为场景里有坏样本），但命中只允许出现在对应坏场景上，好场景 0 误报
    const expectedBadScenarioByRule = {
      'design/overlay-minimal-and-dismiss-focus': ['s-ob'],
      'design/button-vs-link-external-only': ['s-lb'],
      'code/list-virtualization-runtime-probe': ['s-listb'],
      'code/perf-deterministic-work-counts': ['s-wb'],
      'design/selection-persists-and-ax': ['s-sb'],
      'code/scroll-owner-insets-content-padding': ['s-scrb'],
    }
    for (const [rid, badScens] of Object.entries(expectedBadScenarioByRule)) {
      const cov = r.coverage.find((c) => c.ruleId === rid)
      assert.equal(cov?.status, 'violated', `${rid} 应在坏样本下判 violated，实际 ${cov?.status} (${cov?.reason})`)
      assert.ok(cov.evaluatedSnapshots >= 2, `${rid} 至少评估了 2 组快照，实际 ${cov.evaluatedSnapshots}`)
      const fsForRule = r.findings.filter((f) => f.ruleId === rid)
      const scenSet = [...new Set(fsForRule.map((f) => f.evidence?.scenarioId).filter(Boolean))]
      for (const bs of badScens) assert.ok(scenSet.includes(bs), `${rid} 应命中坏场景 ${bs}，实际命中场景 ${JSON.stringify(scenSet)}`)
      for (const s of scenSet) assert.ok(badScens.includes(s), `${rid} 不应误伤好场景，但命中了 ${s}`)
    }

    // 对齐轴规则：好对齐组 (ga1,ga2) 与坏对齐组 (ba1,ba2) 都在 s-al 场景，只有坏组出现在 evidence.testIDs 中
    const alignCov = r.coverage.find((c) => c.ruleId === 'design/alignment-sibling-spines')
    assert.equal(alignCov?.status, 'violated')
    assert.ok(alignCov.evaluatedSnapshots >= 2, `应对两组 alignSelectors 都计数，实际 ${alignCov?.evaluatedSnapshots}`)
    const alignFs = r.findings.filter((f) => f.ruleId === 'design/alignment-sibling-spines')
    assert.ok(alignFs.some((f) => JSON.stringify(f.evidence?.testIDs) === JSON.stringify(['ba1', 'ba2'])), '必须抓出坏对齐组 ba1/ba2')
    assert.equal(alignFs.some((f) => JSON.stringify(f.evidence?.testIDs) === JSON.stringify(['ga1', 'ga2'])), false, '好对齐组 ga1/ga2 不得误报')

    // 审计结束后临时探针目录已清理
    assert.equal(fs.existsSync(path.join(p.appDir, '.nsh/guide-audit')), false, '.nsh/guide-audit 临时目录应在 finally 中清理')
  } finally {
    p.cleanup()
  }
})

function writeUiFixtures(appDir) {
  fs.mkdirSync(path.join(appDir, 'ui'), { recursive: true })
  fs.writeFileSync(path.join(appDir, 'ui', 'good-switch.tsx'), [
    'import { Switch } from "nsh/base";',
    'export interface GoodSwitchProps { checked?: boolean; disabled?: boolean; onChange?: (event: { checked: boolean }) => void; }',
    'export function GoodSwitch(props: GoodSwitchProps) {',
    '  return <Switch checked={props.checked} disabled={props.disabled} accessibilityLabel="Notification switch" trackClass="w-11 h-6 rounded-full bg-muted checked:bg-primary" thumbClass="size-5 rounded-full bg-background" onChange={props.onChange} />;',
    '}',
  ].join('\n'))
  fs.writeFileSync(path.join(appDir, 'ui', 'bad-double-switch.tsx'), [
    'import { Switch } from "nsh/base";',
    'export interface BadDoubleSwitchProps { checked?: boolean; disabled?: boolean; onChange?: (event: { checked: boolean }) => void; }',
    'export function BadDoubleSwitch(props: BadDoubleSwitchProps) {',
    '  return <Switch checked={props.checked} disabled={props.disabled} accessibilityLabel="Double switch" trackClass="w-11 h-6 rounded-full bg-muted checked:bg-primary" thumbClass="size-5 rounded-full bg-background" onChange={(e: { checked: boolean }) => { props.onChange?.(e); props.onChange?.(e); }} />;',
    '}',
  ].join('\n'))
  fs.writeFileSync(path.join(appDir, 'ui', 'real-disabled-btn.tsx'), [
    'import { Text } from "nsh";',
    'import { Button as BaseBtn } from "nsh/base";',
    'export interface RealDisabledBtnProps { disabled?: boolean; label?: string; }',
    'export function RealDisabledBtn(props: RealDisabledBtnProps) {',
    '  return <BaseBtn disabled={props.disabled} accessibilityLabel={props.label || "Real button"} class="min-h-11 px-4 bg-primary disabled:opacity-40" onPress={() => {}}><Text class="text-primary-foreground">{props.label || "Real"}</Text></BaseBtn>;',
    '}',
  ].join('\n'))
  fs.writeFileSync(path.join(appDir, 'ui', 'fake-disabled-btn.tsx'), [
    'import { Text } from "nsh";',
    'import { Button as BaseBtn } from "nsh/base";',
    'export interface FakeDisabledBtnProps { disabled?: boolean; label?: string; }',
    'export function FakeDisabledBtn(props: FakeDisabledBtnProps) {',
    '  return <BaseBtn accessibilityLabel={props.label || "Fake button"} class="min-h-11 px-4 bg-primary" onPress={() => {}}><Text class="text-primary-foreground">{props.label || "Fake"}</Text></BaseBtn>;',
    '}',
  ].join('\n'))
  fs.writeFileSync(path.join(appDir, 'ui', 'sized-pill.tsx'), [
    'import { View } from "nsh";',
    'export interface SizedPillProps { size?: "sm" | "md" | "lg"; }',
    'export function SizedPill(props: SizedPillProps) {',
    '  const h = props.size === "sm" ? "h-8" : props.size === "lg" ? "h-12" : "h-10";',
    '  return <View role="button" accessibilityLabel="Sized pill" class={`${h} w-32 bg-primary rounded-md`} />;',
    '}',
  ].join('\n'))
  fs.writeFileSync(path.join(appDir, 'ui', 'flat-pill.tsx'), [
    'import { View } from "nsh";',
    'export interface FlatPillProps { size?: "sm" | "md" | "lg"; }',
    'export function FlatPill(props: FlatPillProps) {',
    '  return <View role="button" accessibilityLabel="Flat pill" class="h-10 w-32 bg-primary rounded-md" />;',
    '}',
  ].join('\n'))
}

const COMP_RULES = [
  'code/control-feedback-loop-sample-test',
  'design/component-size-prop-drives-geometry',
  'design/a11y-states-and-disabled-contract',
]

test('组件样例执行器（反馈环回调次数、size 驱动几何、disabled 契约）：坏组件被抓且好组件零误报', { timeout: 240_000 }, async () => {
  const p = initApp('compmix')
  try {
    writeUiFixtures(p.appDir)
    const r = await runProjectAudit({ path: p.appDir, runProjectTests: false, rules: { include: COMP_RULES }, maxFindings: 200 })
    assert.deepEqual(r.executionErrors, [], `组件探针无执行错误：${JSON.stringify(r.executionErrors.slice(0, 1))}`)

    for (const rid of COMP_RULES) {
      const c = r.coverage.find((c) => c.ruleId === rid)
      assert.equal(c?.status, 'violated', `${rid} 混合好坏样本应 violated，实际 ${c?.status}`)
      assert.ok(c.evaluatedSnapshots > 0)
    }
    const compOf = (f) => f.evidence?.sample?.componentName || f.evidence?.componentName
    const fbComps = [...new Set(r.findings.filter((f) => f.ruleId === 'code/control-feedback-loop-sample-test').map(compOf))]
    assert.deepEqual(fbComps, ['BadDoubleSwitch'], `只有 BadDoubleSwitch 该触发反馈环 finding，实际 ${JSON.stringify(fbComps)}`)

    const szComps = [...new Set(r.findings.filter((f) => f.ruleId === 'design/component-size-prop-drives-geometry').map(compOf))]
    assert.deepEqual(szComps, ['FlatPill'], `只有 FlatPill 该触发 size 几何 finding，实际 ${JSON.stringify(szComps)}`)

    const disComps = [...new Set(r.findings.filter((f) => f.ruleId === 'design/a11y-states-and-disabled-contract').map(compOf))]
    assert.deepEqual(disComps, ['FakeDisabledBtn'], `只有 FakeDisabledBtn 该触发 disabled 契约 finding，实际 ${JSON.stringify(disComps)}`)
  } finally {
    p.cleanup()
  }
})

test('组件样例执行器在全好组件项目上给出机器 passed（不是 notCovered 也不是误报）', { timeout: 240_000 }, async () => {
  const p = initApp('goodcomps')
  try {
    writeUiFixtures(p.appDir)
    // 只保留三个好组件文件
    for (const badFile of ['bad-double-switch.tsx', 'fake-disabled-btn.tsx', 'flat-pill.tsx']) {
      fs.rmSync(path.join(p.appDir, 'ui', badFile))
    }
    const r = await runProjectAudit({ path: p.appDir, runProjectTests: false, rules: { include: COMP_RULES }, maxFindings: 200 })
    assert.deepEqual(r.executionErrors, [])
    for (const rid of COMP_RULES) {
      const c = r.coverage.find((c) => c.ruleId === rid)
      assert.equal(c?.status, 'passed', `${rid} 在全好样本上应机器 passed，实际 ${c?.status}（${c?.reason}）`)
      assert.ok(c.evaluatedSnapshots > 0)
    }
    assert.equal(r.findings.length, 0)
  } finally {
    p.cleanup()
  }
})

test('nsh compat check 执行器：无 Cargo.toml 标 not-applicable；有 Cargo.toml 但本机无 cargo 标 notCovered 且附原因，绝不伪造通过', { timeout: 180_000 }, async () => {
  const p = initApp('compatcheck')
  try {
    const r1 = await runProjectAudit({ path: p.appDir, runProjectTests: false, rules: { include: ['code/nshm-api-compat-check'] } })
    assert.equal(r1.coverage.find((c) => c.ruleId === 'code/nshm-api-compat-check')?.status, 'not-applicable')

    fs.writeFileSync(path.join(p.appDir, 'Cargo.toml'), '[package]\nname = "demo_compat"\nversion = "0.1.0"\nedition = "2021"\n')
    const r2 = await runProjectAudit({ path: p.appDir, runProjectTests: false, rules: { include: ['code/nshm-api-compat-check'] } })
    const c2 = r2.coverage.find((c) => c.ruleId === 'code/nshm-api-compat-check')
    if (!commandExists('cargo')) {
      assert.equal(c2?.status, 'notCovered')
      assert.match(c2?.reason || '', /cargo/i)
      assert.notEqual(c2?.status, 'passed')
    } else {
      assert.ok(['passed', 'violated', 'notCovered'].includes(c2?.status))
      if (c2.status === 'notCovered') assert.ok((c2.reason || '').length > 0)
    }
    assert.equal(evaluateReportHonesty(r2).length, 0)
  } finally {
    p.cleanup()
  }
})

test('TUI 执行器接入项目审计：开启 checkTui 后真实跑 nsh test --target tui 并返回 proxy-checked-clean', { timeout: 240_000 }, async () => {
  const p = initApp('tuiaudit')
  try {
    const r = await runProjectAudit({
      path: p.appDir,
      runProjectTests: false,
      checkTui: true,
      rules: { include: ['design/tui-cell-and-keyboard', 'design/finishing-groups-coverage-honesty'] },
    })
    const c = r.coverage.find((x) => x.ruleId === 'design/tui-cell-and-keyboard')
    assert.equal(c?.status, 'proxy-checked-clean', `TUI 应真实运行且干净（proxy-checked-clean），实际 ${c?.status}: ${c?.reason}`)
    assert.equal(r.findings.filter((f) => f.ruleId === 'design/tui-cell-and-keyboard').length, 0)
    assert.equal(fs.existsSync(path.join(p.appDir, 'cells.json')), false, '不应往项目目录遗留 cells.json 文件')
  } finally {
    p.cleanup()
  }
})

test('默认全量 fast 审计覆盖全部 144 条规则：每条都有执行器，状态口径诚实，报告自检与二次自检均通过', { timeout: 180_000 }, async () => {
  const p = initApp('all144')
  try {
    const r = await runProjectAudit({ path: p.appDir, runProjectTests: true, maxFindings: 300 })
    assert.equal(r.coverage.length, 144)
    assert.equal(r.summary.rulesTotalInScope, 144)
    assert.equal(r.summary.implementedRulesInScope, 144)
    assert.equal(getImplementedRuleIds().size, 144)
    assert.deepEqual(new Set(getImplementedRuleIds()), new Set(loadCatalog().map((x) => x.id)))

    // 没有任何规则停留在旧的 proxy-or-manual 合并占位状态
    assert.equal(r.coverage.filter((c) => c.status === 'proxy-or-manual').length, 0)
    // proxy 规则干净时标 proxy-checked-clean，绝不标机器硬 passed
    for (const c of r.coverage) {
      if (c.mode === 'proxy') assert.notEqual(c.status, 'passed', `proxy 规则 ${c.ruleId} 不得标机器 passed`)
      if (c.mode === 'manual') assert.equal(c.status, 'manual-review')
      if (c.status === 'notCovered') assert.ok((c.reason || '').trim().length > 0, `${c.ruleId} notCovered 必须有原因`)
    }
    assert.equal(r.manualReviewCards.length, 3)
    assert.ok(r.manualReviewCards.some((m) => (m.measuredEvidence?.perScenario || []).length > 0), '人工复核卡应包含真实运行快照的实测统计')
    assert.equal(r.finishingChecklist.length, 15)
    assert.ok(r.finishingChecklist.every((g) => g.manualReviewStatus === 'pending-human'))
    assert.equal(r.implementationChecklist.length, 11)
    assert.equal(r.reportSelfCheck.issuesFound, 0)
    assert.equal(evaluateReportHonesty(r).length, 0)
    assert.equal(fs.existsSync(path.join(p.appDir, '.nsh/guide-audit')), false)

    // 默认未改动的 nsh init 模板上，我们新写的运行期规则全部 0 auto 误报（原有模板自带的焦点环/DESIGN.md 检查不在断言范围）
    const newRuntimeIds = new Set([
      'design/pointer-cursor-rules', 'design/liquid-glass-no-nested', 'design/liquid-glass-interactive-unobscured',
      'design/radius-clips-surface', 'design/icon-button-square-and-name', 'code/scroll-owner-insets-content-padding',
      'design/alignment-sibling-spines', 'design/a11y-keyboard-reach-and-activation', 'design/a11y-states-and-disabled-contract',
      'design/button-vs-link-external-only', 'design/component-size-prop-drives-geometry', 'design/selection-persists-and-ax',
      'design/overlay-minimal-and-dismiss-focus', 'design/sound-restraint-runtime-audio', 'code/perf-deterministic-work-counts',
      'code/list-virtualization-runtime-probe', 'code/control-feedback-loop-sample-test', 'design/finishing-groups-coverage-honesty',
    ])
    const falsePositives = r.findings.filter((f) => newRuntimeIds.has(f.ruleId))
    assert.deepEqual(falsePositives, [], `新执行器在默认模板上出现误报：${JSON.stringify(falsePositives.map((f) => [f.ruleId, f.message]))}`)
  } finally {
    p.cleanup()
  }
})

test('真实 bare-trace.txt 改造玻璃材质参数后经解析→建树→运行期规则命中玻璃违规，原始干净 trace 不误报', () => {
  const raw = fs.readFileSync(path.resolve('tests/fixtures/traces/bare-trace.txt'), 'utf8')
  const auditLine = '__AUDIT__' + JSON.stringify({ scenarioId: 'bare-trace-check', kind: 'app', tag: 'initial', platform: 'ios', colorScheme: 'light', viewport: { width: 390, height: 844 }, ax: null, texts: [] }) + '\n'

  const cleanObs = buildTraceObservations(parseTraceStream(raw + '\n' + auditLine))
  const cleanEv = evaluateProbeRun({ snapshots: cleanObs.snapshots, runtimeWarnings: cleanObs.runtimeWarnings }, { allowRule: (id) => id.startsWith('design/liquid-glass-') })
  assert.equal(cleanEv.findings.length, 0, '原始无玻璃 bare-trace 不得报玻璃违规')

  let mod = raw.replace(/(ViewStyle \{ id: 2, style: ViewStyle \{[^\n]*?)glass_effect: None/, '$1glass_effect: Regular')
  mod = mod.replace(/(ViewStyle \{ id: 20, style: ViewStyle \{[^\n]*?)glass_effect: None/, '$1glass_effect: Regular')
  mod = mod.replace(/(ViewStyle \{ id: 20, style: ViewStyle \{[^\n]*?)glass_interactive: false/, '$1glass_interactive: true')
  const modObs = buildTraceObservations(parseTraceStream(mod + '\n' + auditLine))
  const modEv = evaluateProbeRun({ snapshots: modObs.snapshots, runtimeWarnings: modObs.runtimeWarnings }, { allowRule: (id) => id.startsWith('design/liquid-glass-') })
  assert.ok(modEv.findings.some((f) => f.ruleId === 'design/liquid-glass-no-nested'), 'id 2 套 id 20 双层玻璃应在解析树上判 nested')
  assert.ok(modEv.findings.some((f) => f.ruleId === 'design/liquid-glass-interactive-unobscured'), 'interactive 玻璃材质违规应在解析树上被抓')
})

test('防误报回归与参数选择器：默认桌面场景不乱点打开大抽屉的按钮测工作量；probeWorkBudget/probeLink 支持显式 selector 指定按钮/链接', { timeout: 180_000 }, async () => {
  const p = initApp('probe-targets')
  try {
    fs.writeFileSync(path.join(p.appDir, 'App.tsx'), `
import { mount, View, Text, signal } from "nsh";
function App() {
  const drawerOpen = signal(false);
  const lightCount = signal(0);
  const linkMsg = signal("外部说明链接");
  return (
    <View class="flex-1 bg-background p-4 gap-3">
      <View role="button" testID="open-drawer" accessibilityLabel="OpenDrawer" onPress={() => drawerOpen.set(true)} class="min-h-11 px-4 bg-primary mb-2">
        <Text class="text-primary-foreground">打开大抽屉</Text>
      </View>
      <View role="button" testID="light-counter" accessibilityLabel="LightCounter" onPress={() => lightCount.update((n) => n + 1)} class="min-h-11 px-4 bg-secondary">
        <Text>轻量计数 {" " + lightCount()}</Text>
      </View>
      {drawerOpen() && (
        <View>{Array.from({ length: 80 }, (_, i) => <Text key={i} class="py-1 text-foreground">{"抽屉行 " + (i + 1)}</Text>)}</View>
      )}
      <View role="link" testID="link-nav" accessibilityLabel="InternalNavLink" onPress={() => linkMsg.set("内部页面已跳转")}><Text>{"第一个内部假链接 " + linkMsg()}</Text></View>
      <View role="link" testID="link-ext" accessibilityLabel="ExternalDocsLink" onPress={() => {}}><Text>外部文档链接</Text></View>
    </View>
  );
}
mount(App);
`)
    // 1) 默认场景（无自定义 probeWorkBudget）：不应乱点 open-drawer 导致误报；规则未评估时标 notCovered 且给原因
    const rDefault = await runProjectAudit({
      path: p.appDir, runProjectTests: false,
      rules: { include: ['code/perf-deterministic-work-counts'] },
    })
    const cDef = rDefault.coverage.find((c) => c.ruleId === 'code/perf-deterministic-work-counts')
    assert.equal(cDef?.status, 'notCovered', `默认不自动点未知按钮时应如实标 notCovered，实际 ${cDef?.status}（若 violated 即误报了打开抽屉按钮）`)
    assert.match(cDef.reason || '', /probeWorkBudget/)
    assert.equal(rDefault.findings.filter((f) => f.ruleId === 'code/perf-deterministic-work-counts').length, 0)

    // 2) 显式指定 selector 跑轻量按钮 → 规则评估且干净 passed（证明 selector 参数穿透到了探针）
    const rExplicit = await runProjectAudit({
      path: p.appDir, runProjectTests: false,
      scenarios: [{ id: 'custom-work', open: { platform: 'macos', width: 900, height: 700 }, steps: [{ do: 'probeWorkBudget', selector: 'id:light-counter' }] }],
      rules: { include: ['code/perf-deterministic-work-counts'] },
    })
    const cExp = rExplicit.coverage.find((c) => c.ruleId === 'code/perf-deterministic-work-counts')
    assert.equal(cExp?.status, 'passed', `显式指定轻量按钮应机器 passed，实际 ${cExp?.status}（${JSON.stringify(rExplicit.findings)}）`)
    assert.ok(cExp.evaluatedSnapshots >= 1)

    // 3) probeLink 支持 selector 指定点击第一个链接（内部假链接被抓，即使页面上有别的链接也不串对象）
    const rLink = await runProjectAudit({
      path: p.appDir, runProjectTests: false,
      scenarios: [{ id: 'custom-link', open: { platform: 'ios', width: 390, height: 844 }, steps: [{ do: 'probeLink', selector: 'id:link-nav' }] }],
      rules: { include: ['design/button-vs-link-external-only'] },
    })
    const customLinkFs = rLink.findings.filter((f) => f.ruleId === 'design/button-vs-link-external-only' && f.evidence?.scenarioId === 'custom-link')
    assert.ok(customLinkFs.length >= 1, '自定义场景指定内部假链接 id:link-nav 应被抓出')
    assert.ok(customLinkFs.every((f) => f.evidence?.selector === 'id:link-nav'), `custom-link 证据中的 selector 应为指定的 id:link-nav，实际 ${JSON.stringify(customLinkFs.map((f) => f.evidence?.selector))}`)
  } finally {
    p.cleanup()
  }
})
