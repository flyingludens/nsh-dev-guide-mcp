import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SINGLE_SNAPSHOT_PROBE_RULES, evaluateSequenceProbeRules } from '../../src/rules/probe-rules/index.mjs'
import { parseTraceStream } from '../../src/adapters/trace-parser.mjs'
import { createTraceWorld } from '../../src/adapters/trace-state.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const POLICY = { touchTargetPt: { ios: 44, android: 48 }, minBodyPt: 12, maxFontSizesPerScreen: 4, maxFontWeightsPerScreen: 2, contrast: { normalText: 4.5, largeText: 3.0 } }

function n(id, parentId, frame, opts = {}) {
  return {
    id, parentId, kind: opts.kind || 'View', childIds: [], depth: 1,
    frameRel: frame, frame,
    hasEvents: opts.hasEvents || false,
    style: { opacity: 1, ...opts.style },
    viewProps: { hitSlop: { top: 0, right: 0, bottom: 0, left: 0 }, role: opts.role ?? null, label: opts.label ?? null, testID: opts.testID || null, ...opts.viewProps },
    text: opts.text || null,
    hidden: opts.hidden || false,
  }
}

function snapOf(nodes, extra = {}) {
  // 根据 parentId 自动填充 childIds
  const map = new Map(nodes.map((x) => [x.id, { ...x, childIds: [] }]))
  for (const x of map.values()) {
    if (x.parentId !== null && map.has(x.parentId)) map.get(x.parentId).childIds.push(x.id)
  }
  return {
    scenarioId: 's1', tag: 'initial', platform: 'ios', colorScheme: 'light', fontScale: 1,
    viewport: { width: 390, height: 844 },
    ax: { name: '', children: [] },
    nodes: [...map.values()],
    spanByText: {},
    tokens: { colors: { background: { light: '#ffffffff', dark: '#0a0a0aff' } }, numbers: {} },
    ...extra,
  }
}

test('触摸目标：24×24 无 hitSlop 违规；hitSlop 扩到 44 后通过；外层 48pt 交互父包裹内层小图不误报', () => {
  const fn = SINGLE_SNAPSHOT_PROBE_RULES['design/mobile-touch-targets']
  const s1 = snapOf([n(2, 1, { x: 0, y: 0, width: 390, height: 844 }), n(3, 2, { x: 10, y: 10, width: 24, height: 24 }, { role: 'button', hasEvents: true })])
  assert.equal(fn(s1, POLICY).length, 1)

  const s2 = snapOf([n(2, 1, { x: 0, y: 0, width: 390, height: 844 }), n(3, 2, { x: 10, y: 10, width: 24, height: 24 }, { role: 'button', hasEvents: true, viewProps: { hitSlop: { top: 10, bottom: 10, left: 10, right: 10 } } })])
  assert.equal(fn(s2, POLICY).length, 0)

  const s3 = snapOf([
    n(2, 1, { x: 0, y: 0, width: 390, height: 844 }),
    n(3, 2, { x: 10, y: 10, width: 48, height: 48 }, { role: 'button', hasEvents: true }),
    n(4, 3, { x: 24, y: 24, width: 20, height: 20 }, { hasEvents: true }),
  ])
  assert.equal(fn(s3, POLICY).length, 0)
  const androidBad = fn(s3, { ...POLICY, touchTargetPt: { ...POLICY.touchTargetPt, android: 48 } })
  assert.equal(androidBad.length, 0)
})

test('无障碍名称与假交互：无名 button 报错；有名称通过；外层无 role 的按压根报读屏不可见', () => {
  const fn = SINGLE_SNAPSHOT_PROBE_RULES['design/a11y-ax-role-name-and-events']
  const axBad = { name: '', children: [{ role: 'button', name: '', disabled: false, children: [] }] }
  assert.equal(fn(snapOf([], { ax: axBad })).length, 1)
  const axGood = { name: '', children: [{ role: 'button', name: 'Save', disabled: false, children: [] }] }
  assert.equal(fn(snapOf([], { ax: axGood })).length, 0)

  // 裸按压根无 role 无 label 无祖先 role → 1 条
  const fake = snapOf([n(2, 1, { x: 0, y: 0, width: 390, height: 844 }), n(5, 2, { x: 10, y: 10, width: 80, height: 30 }, { hasEvents: true, text: null })])
  assert.equal(fn(fake).length, 1)
  // 外层有 role=button，内层冒泡 Events 子 View 不应重复报读屏不可见
  const wrapped = snapOf([
    n(2, 1, { x: 0, y: 0, width: 390, height: 844 }),
    n(5, 2, { x: 10, y: 10, width: 80, height: 44 }, { role: 'button', label: 'OK' }),
    n(6, 5, { x: 10, y: 10, width: 80, height: 44 }, { hasEvents: true }),
  ], { ax: { name: '', children: [{ role: 'button', name: 'OK', children: [] }] } })
  assert.equal(fn(wrapped).length, 0)
})

test('未样式化部件：0 高 Switch 违规；有文字 label 但 track 为 0×0 违规；写了 track/thumb 样式通过', () => {
  const fn = SINGLE_SNAPSHOT_PROBE_RULES['design/unstyled-base-parts']
  const zero = snapOf([n(18, 2, { x: 16, y: 120, width: 358, height: 0 }, { role: 'switch' }), n(19, 18, { x: 16, y: 120, width: 358, height: 0 })])
  assert.equal(fn(zero).length, 1)

  const labelOnly = snapOf([
    n(18, 2, { x: 16, y: 120, width: 358, height: 44 }, { role: 'switch' }),
    n(19, 18, { x: 16, y: 120, width: 44, height: 0 }, { kind: 'View' }),
    n(20, 18, { x: 80, y: 125, width: 200, height: 30 }, { kind: 'Text', text: 'Enable' }),
  ])
  assert.equal(fn(labelOnly).length, 1)

  const styled = snapOf([
    n(18, 2, { x: 16, y: 120, width: 358, height: 44 }, { role: 'switch' }),
    n(19, 18, { x: 16, y: 126, width: 44, height: 28 }, { kind: 'View', style: { backgroundColor: '#e5e5e5ff', opacity: 1 } }),
    n(20, 18, { x: 80, y: 126, width: 200, height: 28 }, { kind: 'Text', text: 'Enable' }),
  ])
  assert.equal(fn(styled).length, 0)
})

test('字号下限与档数：basePt=fontSize/fontScale <12 报警；默认尺度与档数上限不误报', () => {
  const fn = SINGLE_SNAPSHOT_PROBE_RULES['design/font-per-screen-scale-and-min12']
  const tiny = snapOf([n(4, 2, { x: 10, y: 10, width: 200, height: 14 }, { kind: 'Text', text: 'tiny' })], { spanByText: { tiny: { fontSize: 10, fontWeight: 400 } } })
  assert.equal(fn(tiny, POLICY).length, 1)
  // fontScale 1.5 下 text-sm 实测 fontSize 21 → basePt 14 合规
  const scaledOk = snapOf([n(4, 2, { x: 10, y: 10, width: 200, height: 30 }, { kind: 'Text', text: 'ok' })], { fontScale: 1.5, spanByText: { ok: { fontSize: 21, fontWeight: 400 } } })
  assert.equal(fn(scaledOk, POLICY).length, 0)
})

test('对比度：低对比文字在 light 被抓；高对比深浅配对通过；玻璃背景不误算纯色', () => {
  const fn = SINGLE_SNAPSHOT_PROBE_RULES['design/text-contrast-minimum']
  const sBad = snapOf([
    n(2, 1, { x: 0, y: 0, width: 390, height: 844 }, { style: { backgroundColor: '#ffffffff', opacity: 1 } }),
    n(4, 2, { x: 16, y: 16, width: 200, height: 20 }, { kind: 'Text', text: 'gray' }),
  ], { spanByText: { gray: { color: '#b0b0b0ff', fontSize: 14, fontWeight: 400 } } })
  const bad = fn(sBad, POLICY)
  assert.equal(bad.length, 1)
  assert.ok(bad[0].evidence.ratio < 4.5)

  const sOk = snapOf([
    n(2, 1, { x: 0, y: 0, width: 390, height: 844 }, { style: { backgroundColor: '#ffffffff', opacity: 1 } }),
    n(4, 2, { x: 16, y: 16, width: 200, height: 20 }, { kind: 'Text', text: 'dark' }),
  ], { spanByText: { dark: { color: '#171717ff', fontSize: 14, fontWeight: 400 } } })
  assert.equal(fn(sOk, POLICY).length, 0)

  // 中间隔半透明黑色 wash 层（alpha 0.5）时文字背景应变深：白字在半透明黑 wash 叠白底（灰）上对比度下降
  const glassAncestor = snapOf([
    n(2, 1, { x: 0, y: 0, width: 390, height: 844 }, { style: { backgroundColor: '#ffffffff', opacity: 1, glassEffect: 'Regular' } }),
    n(4, 2, { x: 16, y: 16, width: 200, height: 20 }, { kind: 'Text', text: 'g' }),
  ], { spanByText: { g: { color: '#bbbbbbff', fontSize: 14, fontWeight: 400 } } })
  assert.equal(fn(glassAncestor, POLICY).length, 0, '玻璃材质背景跳过纯色假计算')
})

test('文字溢出固定高按钮被抓；正常居中文字不误报', () => {
  const fn = SINGLE_SNAPSHOT_PROBE_RULES['design/i18n-adapt-fontscale-rtl-contrast-matrix']
  const over = snapOf([
    n(12, 2, { x: 16, y: 62, width: 160, height: 32 }, { role: 'button' }),
    n(14, 12, { x: 16, y: 33, width: 160, height: 90 }, { kind: 'Text', text: 'Save changes and synchronize' }),
  ], { fontScale: 1.5 })
  const r = fn(over, POLICY)
  assert.equal(r.length, 1)
  assert.equal(r[0].evidence.fontScale, 1.5)

  const ok = snapOf([
    n(12, 2, { x: 16, y: 62, width: 160, height: 48 }, { role: 'button' }),
    n(14, 12, { x: 40, y: 76, width: 112, height: 20 }, { kind: 'Text', text: 'Save' }),
  ])
  assert.equal(fn(ok, POLICY).length, 0)
})

test('hover 零布局变化通过，布局变化报错', () => {
  const fn = SINGLE_SNAPSHOT_PROBE_RULES['design/hover-no-layout-shift-and-real-diff']
  const f = { x: 10, y: 10, width: 100, height: 32 }
  assert.equal(fn(snapOf([], { hoverInfo: { tested: true, before: f, after: f, layoutsDelta: 0 } })).length, 0)
  assert.equal(fn(snapOf([], { hoverInfo: { tested: true, before: f, after: { ...f, width: 110 }, layoutsDelta: 3 } })).length, 1)
})

test('Tab 焦点序列：真实 inter-trace（第二次 Tab 无焦点环）被报 1 个缺失步；补齐焦点环的合成序列通过', () => {
  const text = fs.readFileSync(path.join(ROOT, 'tests/fixtures/traces/inter-trace.txt'), 'utf8')
  const events = parseTraceStream(text)
  const world = createTraceWorld()
  const snaps = []
  for (const ev of events) {
    if (ev.type === 'batch') world.applyBatch(ev)
    if (ev.type === 'batch' && ev.label.startsWith('open(')) snaps.push(world.snapshot({ scenarioId: 'inter', tag: 'initial', ax: { children: [{ role: 'button', name: 'First' }, { role: 'button', name: 'Second' }] } }))
    if (ev.type === 'batch' && ev.label === 'keyboard.press(tab)' && snaps.filter((s) => s.tag === 'tab').length < 2) {
      snaps.push(world.snapshot({ scenarioId: 'inter', tag: 'tab', tabStep: snaps.filter((s) => s.tag === 'tab').length + 1, ax: { children: [{ role: 'button', name: 'First' }, { role: 'button', name: 'Second' }] } }))
    }
  }
  const badRes = evaluateSequenceProbeRules(new Map([['inter', snaps]]), POLICY)
  assert.equal(badRes.length, 1)
  assert.equal(badRes[0].finding.evidence.tabPresses, 2)
  assert.equal(badRes[0].finding.evidence.unfocusedSteps, 1, '只有第二次 Tab 缺焦点环，第一次 Tab（outline 0→2）应判为可见')

  // 构造第二次 Tab 也给节点 14 加 outline 2pt 的良好序列：通过
  const goodSnaps = JSON.parse(JSON.stringify(snaps))
  const last = goodSnaps[goodSnaps.length - 1]
  const b2 = last.nodes.find((x) => x.id === 14) || last.nodes[3]
  b2.style.outlineWidth = 2
  last.updatedStyleIds = [b2.id]
  const goodRes = evaluateSequenceProbeRules(new Map([['inter', goodSnaps]]), POLICY)
  assert.equal(goodRes.length, 0)
})
