import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluateProbeRun } from '../../src/services/probe-evaluator.mjs'
import { mergeCoverageContributions } from '../../src/services/coverage-merger.mjs'
import { evaluateTuiSummary } from '../../src/services/tui-audit.mjs'
import { parseTraceStream } from '../../src/adapters/trace-parser.mjs'

/** 构造带完整 parentId/childIds 关系的 trace 节点。 */
function makeNode(id, parentId, opts = {}) {
  const {
    kind = 'View', role, testID, label, text = '', x = 0, y = 0, w = 100, h = 40,
    bg = null, r = 0, radii = null, hasEvents = false, ...styleRest
  } = opts
  return {
    id,
    parentId: parentId ?? null,
    childIds: [],
    kind,
    text: text || (kind === 'Text' ? 'Text' : ''),
    frame: { x, y, width: w, height: h },
    hidden: false,
    hasEvents,
    viewProps: {
      testID: testID || null,
      role: role || null,
      label: label || null,
      hitSlop: { top: 0, right: 0, bottom: 0, left: 0 },
      disabled: false,
      selected: false,
      ...(opts.viewProps || {}),
    },
    style: {
      backgroundColor: bg,
      borderRadius: r,
      cornerRadii: radii || (r > 0 ? [r, r, r, r] : null),
      borderWidths: [0, 0, 0, 0],
      borderColor: null,
      opacity: 1,
      overflowHidden: false,
      glassEffect: null,
      glassInteractive: false,
      continuousCorners: false,
      backdropMaterial: null,
      elevation: 0,
      outlineWidth: 0,
      cursor: 'Auto',
      ...(styleRest.style || {}),
    },
  }
}

function makeSnap({ scenarioId = 's1', tag = 'initial', platform = 'ios', colorScheme = 'light', fontScale = 1, nodes = [], ...rest } = {}) {
  const byParent = new Map()
  for (const n of nodes) {
    if (n.parentId !== null && n.parentId !== undefined) {
      if (!byParent.has(n.parentId)) byParent.set(n.parentId, [])
      byParent.get(n.parentId).push(n.id)
    }
  }
  for (const n of nodes) n.childIds = byParent.get(n.id) || []
  return {
    scenarioId, tag, platform, colorScheme, fontScale,
    viewport: { width: 390, height: 844 },
    nodes,
    spanByText: {},
    ax: { name: '', disabled: false, children: [] },
    texts: [],
    work: { ops: 0, commits: 0, mountItems: 0, layouts: 0, textMeasures: 0 },
    ...rest,
  }
}

function runRule(ruleId, snapshots, policy = {}) {
  const ev = evaluateProbeRun({ snapshots, runtimeWarnings: [] }, { policy, allowRule: (id) => id === ruleId })
  const found = ev.findings.filter((f) => f.ruleId === ruleId)
  return { ev, found, evalCount: ev.evaluatedCounts.get(ruleId) || 0, violCount: ev.violationCounts.get(ruleId) || 0 }
}

test('pointer-cursor-rules：button 设 Text 光标报错；Pointer/Auto 光标不误报', () => {
  const good = makeSnap({ nodes: [makeNode(2, null, { role: 'button', style: { cursor: 'Pointer' } })] })
  const r1 = runRule('design/pointer-cursor-rules', [good])
  assert.equal(r1.evalCount, 1)
  assert.equal(r1.found.length, 0)

  const bad = makeSnap({ nodes: [makeNode(2, null, { role: 'button', style: { cursor: 'Text' } })] })
  const r2 = runRule('design/pointer-cursor-rules', [bad])
  assert.equal(r2.violCount, 1)
  // 文本输入框 textbox 用 Text 光标天经地义，不应命中
  const inputSnap = makeSnap({ nodes: [makeNode(2, null, { role: 'textbox', style: { cursor: 'Text' } })] })
  assert.equal(runRule('design/pointer-cursor-rules', [inputSnap]).found.length, 0)
})

test('liquid-glass-no-nested：玻璃内套玻璃报错；单层玻璃不误报；无玻璃快照不进入适用计数', () => {
  const clean = makeSnap({ nodes: [makeNode(2, null, { style: { glassEffect: 'Regular' } }), makeNode(3, 2, { bg: '#ffffffff' })] })
  const r1 = runRule('design/liquid-glass-no-nested', [clean])
  assert.equal(r1.evalCount, 1)
  assert.equal(r1.found.length, 0)

  const nested = makeSnap({ nodes: [makeNode(2, null, { style: { glassEffect: 'Regular' } }), makeNode(3, 2, { style: { glassEffect: 'Thin' } })] })
  assert.equal(runRule('design/liquid-glass-no-nested', [nested]).violCount, 1)

  const none = makeSnap({ nodes: [makeNode(2, null, { bg: '#ffffffff' })] })
  assert.equal(runRule('design/liquid-glass-no-nested', [none]).evalCount, 0)
})

test('liquid-glass-interactive-unobscured：可交互玻璃被自身实色背景或不透明子块盖住报错', () => {
  const clean = makeSnap({ nodes: [makeNode(2, null, { style: { glassEffect: 'Regular', glassInteractive: true, backgroundColor: '#ffffff1a' } })] })
  assert.equal(runRule('design/liquid-glass-interactive-unobscured', [clean]).found.length, 0)

  const badSelf = makeSnap({ nodes: [makeNode(2, null, { style: { glassEffect: 'Regular', glassInteractive: true, backgroundColor: '#ffffffff' } })] })
  assert.equal(runRule('design/liquid-glass-interactive-unobscured', [badSelf]).violCount, 1)

  const badBorder = makeSnap({
    nodes: [makeNode(2, null, { style: { glassEffect: 'Regular', glassInteractive: true, borderWidths: [1, 1, 1, 1], borderColor: '#000000ff' } })],
  })
  assert.equal(runRule('design/liquid-glass-interactive-unobscured', [badBorder]).violCount, 1)

  const badChild = makeSnap({
    nodes: [
      makeNode(2, null, { w: 200, h: 100, style: { glassEffect: 'Regular', glassInteractive: true, backgroundColor: null } }),
      makeNode(3, 2, { w: 196, h: 96, bg: '#ffffffff' }),
    ],
  })
  assert.equal(runRule('design/liquid-glass-interactive-unobscured', [badChild]).violCount, 1)
})

test('glass-continuous-corners-and-hover-wash（proxy）：大圆角玻璃未开连续曲率给 proxy 提示且 mode 保持 proxy', () => {
  const good = makeSnap({ nodes: [makeNode(2, null, { r: 20, style: { glassEffect: 'Regular', continuousCorners: true } })] })
  assert.equal(runRule('design/glass-continuous-corners-and-hover-wash', [good]).found.length, 0)

  const bad = makeSnap({ nodes: [makeNode(2, null, { r: 20, style: { glassEffect: 'Regular', continuousCorners: false } })] })
  const r = runRule('design/glass-continuous-corners-and-hover-wash', [bad])
  assert.equal(r.violCount, 1)
  assert.equal(r.found[0].mode, 'proxy')
})

test('alignment-hairline-once（proxy）：相邻上下区域底边+顶边各画一条线报错，单边描边干净', () => {
  const good = makeSnap({
    nodes: [
      makeNode(1, null, { y: 0, h: 120 }),
      makeNode(2, 1, { y: 0, h: 50, style: { borderWidths: [0, 0, 1, 0] } }),
      makeNode(3, 1, { y: 50, h: 50, style: { borderWidths: [0, 0, 0, 0] } }),
    ],
  })
  assert.equal(runRule('design/alignment-hairline-once', [good]).found.length, 0)

  const bad = makeSnap({
    nodes: [
      makeNode(1, null, { y: 0, h: 120 }),
      makeNode(2, 1, { y: 0, h: 50, style: { borderWidths: [0, 0, 1, 0] } }),
      makeNode(3, 1, { y: 50.5, h: 50, style: { borderWidths: [1, 0, 0, 0] } }),
    ],
  })
  assert.equal(runRule('design/alignment-hairline-once', [bad]).violCount, 1)
})

test('radius-concentric（proxy）：内圆角≈外圆角−内缩干净；明显偏离且内小于外才提示', () => {
  const good = makeSnap({
    nodes: [
      makeNode(2, null, { x: 0, y: 0, w: 300, h: 200, r: 16, bg: '#ffffffff' }),
      makeNode(3, 2, { x: 8, y: 8, w: 284, h: 184, r: 8, bg: '#f5f5f5ff' }),
    ],
  })
  assert.equal(runRule('design/radius-concentric', [good]).found.length, 0)

  const bad = makeSnap({
    nodes: [
      makeNode(2, null, { x: 0, y: 0, w: 300, h: 200, r: 16, bg: '#ffffffff' }),
      makeNode(3, 2, { x: 8, y: 8, w: 284, h: 184, r: 14, bg: '#f5f5f5ff' }),
    ],
  })
  assert.equal(runRule('design/radius-concentric', [bad]).violCount, 1)
})

test('radius-clips-surface（proxy）：父圆角未裁剪且方角子块贴近切角危险区报错；开 overflow-hidden 干净', () => {
  const base = (overflowHidden) => makeSnap({
    nodes: [
      makeNode(2, null, { x: 0, y: 0, w: 200, h: 120, r: 20, bg: '#ffffffff', style: { overflowHidden } }),
      makeNode(3, 2, { x: 1, y: 1, w: 198, h: 118, r: 0, bg: '#eeeeeeff' }),
    ],
  })
  assert.equal(runRule('design/radius-clips-surface', [base(true)]).found.length, 0)
  assert.equal(runRule('design/radius-clips-surface', [base(false)]).violCount, 1)

  const safeInset = makeSnap({
    nodes: [
      makeNode(2, null, { x: 0, y: 0, w: 200, h: 120, r: 20, bg: '#ffffffff' }),
      makeNode(3, 2, { x: 10, y: 10, w: 180, h: 100, r: 0, bg: '#eeeeeeff' }),
    ],
  })
  assert.equal(runRule('design/radius-clips-surface', [safeInset]).found.length, 0)
})

test('radius-inner-outer-order（proxy）：内圆角大于外圆角报错，内小于外或胶囊豁免', () => {
  const good = makeSnap({
    nodes: [makeNode(2, null, { w: 200, h: 100, r: 12, bg: '#ffffffff' }), makeNode(3, 2, { x: 4, y: 4, w: 192, h: 92, r: 8, bg: '#eeeeeeff' })],
  })
  assert.equal(runRule('design/radius-inner-outer-order', [good]).found.length, 0)

  const inverted = makeSnap({
    nodes: [makeNode(2, null, { w: 200, h: 100, r: 12, bg: '#ffffffff' }), makeNode(3, 2, { x: 4, y: 4, w: 192, h: 92, r: 16, bg: '#eeeeeeff' })],
  })
  assert.equal(runRule('design/radius-inner-outer-order', [inverted]).violCount, 1)
})

test('alignment-icon-slot-stable（proxy）：可选前导图标槽位固定时文字起点一致；缺槽位推移文字报错', () => {
  const mk = (rowBTextX) => makeSnap({
    nodes: [
      makeNode(2, null, { w: 360, h: 200 }),
      makeNode(3, 2, { x: 16, y: 0, w: 328, h: 48 }),
      makeNode(4, 3, { kind: 'View', x: 24, y: 14, w: 20, h: 20 }),
      makeNode(5, 3, { kind: 'Text', text: 'Label A', x: 52, y: 12, w: 100, h: 24 }),
      makeNode(6, 2, { x: 16, y: 48, w: 328, h: 48 }),
      makeNode(7, 6, { kind: 'Text', text: 'Label B', x: rowBTextX, y: 60, w: 100, h: 24 }),
    ],
  })
  assert.equal(runRule('design/alignment-icon-slot-stable', [mk(52)]).found.length, 0)
  assert.equal(runRule('design/alignment-icon-slot-stable', [mk(24)]).violCount, 1)
})

test('code/scroll-owner-insets-content-padding：同作用域嵌套 Scroll 报 warn，单层 Scroll 不误报', () => {
  const single = makeSnap({ nodes: [makeNode(2, null, { kind: 'Scroll', w: 390, h: 600 }), makeNode(3, 2, { w: 390, h: 300 })] })
  assert.equal(runRule('code/scroll-owner-insets-content-padding', [single]).found.length, 0)

  const nested = makeSnap({
    nodes: [makeNode(2, null, { kind: 'Scroll', w: 390, h: 600 }), makeNode(3, 2, { w: 350, h: 200 }), makeNode(4, 3, { kind: 'Scroll', w: 350, h: 260 })],
  })
  assert.equal(runRule('code/scroll-owner-insets-content-padding', [nested]).violCount, 1)
})

test('design/mobile-body-size-and-navigation（proxy）：移动端 16pt 长正文干净，12pt 中文长段落提示', () => {
  const longCjk = '这是一段用于测试移动端正文阅读体验的中文说明文字内容总共有三十个字以上'
  const good = makeSnap({ nodes: [makeNode(2, null, { kind: 'Text', text: longCjk, w: 340, h: 60 })], spanByText: { [longCjk]: { fontSize: 16, color: '#000' } } })
  assert.equal(runRule('design/mobile-body-size-and-navigation', [good]).found.length, 0)

  const bad = makeSnap({ nodes: [makeNode(2, null, { kind: 'Text', text: longCjk, w: 340, h: 50 })], spanByText: { [longCjk]: { fontSize: 12, color: '#000' } } })
  assert.equal(runRule('design/mobile-body-size-and-navigation', [bad]).violCount, 1)
})

test('design/font-ui-vs-mono-and-tracking（proxy）：中文正文用 monospace 或过大 letterSpacing 提示', () => {
  const text = '这是一段中文产品功能介绍文字内容长度足够多确保超过二十个汉字'
  const good = makeSnap({ nodes: [makeNode(2, null, { kind: 'Text', text })], spanByText: { [text]: { fontFamily: 'system-ui', letterSpacing: 0, fontSize: 16 } } })
  assert.equal(runRule('design/font-ui-vs-mono-and-tracking', [good]).found.length, 0)

  const mono = makeSnap({ nodes: [makeNode(2, null, { kind: 'Text', text })], spanByText: { [text]: { fontFamily: 'monospace', letterSpacing: 0, fontSize: 16 } } })
  assert.equal(runRule('design/font-ui-vs-mono-and-tracking', [mono]).violCount, 1)

  const track = makeSnap({ nodes: [makeNode(2, null, { kind: 'Text', text })], spanByText: { [text]: { fontFamily: 'system-ui', letterSpacing: 2.2, fontSize: 16 } } })
  assert.equal(runRule('design/font-ui-vs-mono-and-tracking', [track]).violCount, 1)
})

test('design/color-status-and-badge-scarcity（proxy）：少量徽章干净，大量彩色胶囊稀释提示', () => {
  const mkBadges = (count) => makeSnap({
    nodes: Array.from({ length: count }, (_, i) => makeNode(i + 2, null, { x: (i % 4) * 80, y: Math.floor(i / 4) * 30, w: 60, h: 22, r: 11, bg: ['#e11d48ff', '#2563ebff', '#16a34aff', '#d97706ff'][i % 4] })),
  })
  assert.equal(runRule('design/color-status-and-badge-scarcity', [mkBadges(3)]).found.length, 0)
  assert.equal(runRule('design/color-status-and-badge-scarcity', [mkBadges(9)]).violCount, 1)
})

test('design/flex1-min-shrink-and-main-view（proxy）：320 窄屏普通文本不越界干净，溢出屏幕右缘提示', () => {
  const good = makeSnap({ viewport: { width: 320, height: 640 }, nodes: [makeNode(2, null, { kind: 'Text', text: 'ok', x: 16, w: 280 })] })
  assert.equal(runRule('design/flex1-min-shrink-and-main-view', [good]).found.length, 0)

  const bad = makeSnap({ viewport: { width: 320, height: 640 }, nodes: [makeNode(2, null, { kind: 'Text', text: 'wide', x: 16, w: 340 })] })
  assert.equal(runRule('design/flex1-min-shrink-and-main-view', [bad]).violCount, 1)
})

test('design/desktop-compact-density（proxy）：桌面 32pt 按钮组干净，56pt 触屏高度中位数提示', () => {
  const mk = (h) => makeSnap({ platform: 'macos', viewport: { width: 1280, height: 800 }, nodes: Array.from({ length: 5 }, (_, i) => makeNode(i + 2, null, { role: 'button', x: i * 120, w: 80, h })) })
  assert.equal(runRule('design/desktop-compact-density', [mk(32)]).found.length, 0)
  assert.equal(runRule('design/desktop-compact-density', [mk(56)]).violCount, 1)
})

test('design/color-not-only-cue（proxy）：旁边有文字说明的状态点干净，无文字无标签纯彩点提示', () => {
  const withText = makeSnap({
    nodes: [
      makeNode(2, null, { w: 200, h: 24, label: '状态' }),
      makeNode(3, 2, { x: 0, y: 4, w: 12, h: 12, r: 6, bg: '#16a34aff' }),
      makeNode(4, 2, { kind: 'Text', text: '在线', x: 20, y: 0, w: 40, h: 20 }),
    ],
  })
  assert.equal(runRule('design/color-not-only-cue', [withText]).found.length, 0)

  const dotOnly = makeSnap({
    nodes: [makeNode(2, null, { w: 60, h: 20 }), makeNode(3, 2, { x: 0, y: 4, w: 12, h: 12, r: 6, bg: '#dc2626ff' })],
  })
  assert.equal(runRule('design/color-not-only-cue', [dotOnly]).violCount, 1)
})

test('design/surface-elevation-and-radius-family（proxy）：统一圆角家族干净，多套跨度大的圆角提示', () => {
  const mk = (radii) => makeSnap({ nodes: radii.map((r, i) => makeNode(i + 2, null, { x: 16, y: i * 120, w: 220, h: 100, r, bg: '#ffffffff' })) })
  assert.equal(runRule('design/surface-elevation-and-radius-family', [mk([12, 12, 12, 12])]).found.length, 0)
  assert.equal(runRule('design/surface-elevation-and-radius-family', [mk([4, 12, 20, 28])]).violCount, 1)
})

test('design/icon-button-square-and-name：方形纯图标按钮与带文字宽按钮干净，非方图标热区报错', () => {
  const square = makeSnap({ nodes: [makeNode(2, null, { role: 'button', w: 40, h: 40, hasEvents: true }), makeNode(3, 2, { kind: 'View', w: 16, h: 16 })] })
  assert.equal(runRule('design/icon-button-square-and-name', [square]).found.length, 0)

  const textBtn = makeSnap({ nodes: [makeNode(2, null, { role: 'button', w: 120, h: 36 }), makeNode(3, 2, { kind: 'Text', text: 'Submit' })] })
  assert.equal(runRule('design/icon-button-square-and-name', [textBtn]).found.length, 0)

  const flat = makeSnap({ nodes: [makeNode(2, null, { role: 'button', w: 80, h: 24 })] })
  assert.equal(runRule('design/icon-button-square-and-name', [flat]).violCount, 1)
})

test('design/a11y-states-and-disabled-contract：disabledProbe 拒绝输入干净，enabled=true 且按下成功报错', () => {
  const ok = makeSnap({ tag: 'sample', disabledProbe: { attempted: true, role: 'switch', enabled: false, rejected: true, code: 'ERR_NSH_TEST_DISABLED' } })
  const r1 = runRule('design/a11y-states-and-disabled-contract', [ok])
  assert.equal(r1.evalCount, 1)
  assert.equal(r1.found.length, 0)

  const bad = makeSnap({ tag: 'sample', disabledProbe: { attempted: true, role: 'button', enabled: true, rejected: false } })
  assert.equal(runRule('design/a11y-states-and-disabled-contract', [bad]).violCount, 1)
})

test('design/sound-restraint-runtime-audio：轻音量单击干净；hover 发声、超音量或单步密集连播报错', () => {
  const clean = makeSnap({ audioSummary: { playCount: 1, deltaPlayCount: 1, maxVolume: 0.6 } })
  assert.equal(runRule('design/sound-restraint-runtime-audio', [clean]).found.length, 0)

  const hoverBad = makeSnap({ hoverInfo: { tested: true, audioPlayDuringHover: 2 } })
  assert.equal(runRule('design/sound-restraint-runtime-audio', [hoverBad]).violCount, 1)

  const volBad = makeSnap({ audioSummary: { playCount: 1, deltaPlayCount: 1, maxVolume: 1.0 } })
  assert.equal(runRule('design/sound-restraint-runtime-audio', [volBad]).violCount, 1)

  const burst = makeSnap({ audioSummary: { playCount: 9, deltaPlayCount: 8, maxVolume: 0.5 } })
  assert.equal(runRule('design/sound-restraint-runtime-audio', [burst]).violCount, 1)
})

test('code/perf-deterministic-work-counts：小幅挂载增量干净，大批重建超阈值报 warn', () => {
  const nodes = Array.from({ length: 40 }, (_, i) => makeNode(i + 2, null, {}))
  const ok = makeSnap({ tag: 'work-budget-check', nodes, workBudgetInfo: { tested: true, selector: 'role:button >> nth=0', delta: { mountItems: 3 } } })
  assert.equal(runRule('code/perf-deterministic-work-counts', [ok]).found.length, 0)

  const bad = makeSnap({ tag: 'work-budget-check', nodes, workBudgetInfo: { tested: true, selector: 'role:button >> nth=0', delta: { mountItems: 400 } } })
  assert.equal(runRule('code/perf-deterministic-work-counts', [bad]).violCount, 1)
})

test('code/list-virtualization-runtime-probe：滚动后节点恒定干净，全量挂载或持续累积报错', () => {
  const ok = makeSnap({ tag: 'list-probe', listProbeInfo: { tested: true, selector: 'id:l', expectedItems: 200, textNodesBefore: 40, textNodesAfter: 41 } })
  assert.equal(runRule('code/list-virtualization-runtime-probe', [ok]).found.length, 0)

  const allMounted = makeSnap({ tag: 'list-probe', listProbeInfo: { tested: true, selector: 'id:l', expectedItems: 200, textNodesBefore: 200, textNodesAfter: 200 } })
  assert.equal(runRule('code/list-virtualization-runtime-probe', [allMounted]).violCount, 1)

  const growing = makeSnap({ tag: 'list-probe', listProbeInfo: { tested: true, selector: 'id:l', expectedItems: 200, textNodesBefore: 30, textNodesAfter: 95 } })
  assert.equal(runRule('code/list-virtualization-runtime-probe', [growing]).violCount, 1)
})

test('code/control-feedback-loop-sample-test：一次输入回传 1 次且静置稳定干净；回传 2 次或异步续发自增报错', () => {
  const mk = (d1, d2) => makeSnap({ tag: 'feedback-loop-probe', feedbackLoopInfo: { attempted: true, componentName: 'S', sampleIndex: 0, deltaCalls: d1, settledDeltaCalls: d2 } })
  assert.equal(runRule('code/control-feedback-loop-sample-test', [mk(1, 1)]).found.length, 0)
  assert.equal(runRule('code/control-feedback-loop-sample-test', [mk(2, 2)]).violCount, 1)
  assert.equal(runRule('code/control-feedback-loop-sample-test', [mk(1, 4)]).violCount, 1)
})

test('design/alignment-sibling-spines：policy.alignSelectors 指定的左缘对齐组精确判偏差；未配置时不评估', () => {
  const mk = (bx) => makeSnap({ nodes: [makeNode(2, null, { testID: 'left-a', x: 16, w: 100 }), makeNode(3, null, { testID: 'left-b', x: bx, w: 100 })] })
  const policy = { alignSelectors: [{ testIDs: ['left-a', 'left-b'], edge: 'left' }] }
  assert.equal(runRule('design/alignment-sibling-spines', [mk(16)], policy).found.length, 0)
  assert.equal(runRule('design/alignment-sibling-spines', [mk(16)], policy).evalCount, 1)

  const bad = runRule('design/alignment-sibling-spines', [mk(28.5)], policy)
  assert.equal(bad.violCount, 1)
  assert.equal(bad.found[0].evidence.deviationPt, 12.5)

  assert.equal(runRule('design/alignment-sibling-spines', [mk(28.5)], {}).evalCount, 0)
})

function tabSnap(step, outlineW, updatedStyleIds = []) {
  const axChildren = [
    { role: 'button', name: 'One', children: [] },
    { role: 'button', name: 'Two', children: [] },
  ]
  return makeSnap({
    tag: step === 0 ? 'initial' : 'tab',
    platform: 'macos',
    tabStep: step || undefined,
    nodes: [makeNode(2, null, { role: 'button', w: 100, h: 36, style: { outlineWidth: outlineW } })],
    updatedStyleIds,
    ax: { name: '', children: axChildren },
  })
}

test('design/a11y-keyboard-reach-and-activation：Tab 有可见焦点移动干净；连续多次 Tab 零焦点移动报错', () => {
  const okSnaps = [tabSnap(0, 2), tabSnap(1, 2), tabSnap(2, 2), tabSnap(3, 2), tabSnap(4, 2)]
  const r1 = runRule('design/a11y-keyboard-reach-and-activation', okSnaps)
  assert.equal(r1.evalCount, 1)
  assert.equal(r1.found.length, 0)

  const badSnaps = [tabSnap(0, 0), tabSnap(1, 0), tabSnap(2, 0), tabSnap(3, 0), tabSnap(4, 0)]
  const r2 = runRule('design/a11y-keyboard-reach-and-activation', badSnaps)
  assert.equal(r2.violCount, 1)
})

function selSnap(tag, selectedTabName) {
  return makeSnap({
    tag,
    ax: {
      name: '',
      children: [
        { role: 'tab', name: 'Alpha', selected: selectedTabName === 'Alpha', children: [] },
        { role: 'tab', name: 'Beta', selected: selectedTabName === 'Beta', children: [] },
      ],
    },
  })
}

test('design/selection-persists-and-ax：点击后切到第二 tab 且后续保持干净；不切换或后续丢失报错', () => {
  const good = [selSnap('selection-before', 'Alpha'), selSnap('selection-after', 'Beta'), selSnap('selection-persist', 'Beta')]
  assert.equal(runRule('design/selection-persists-and-ax', good).found.length, 0)

  const noSwitch = [selSnap('selection-before', 'Alpha'), selSnap('selection-after', 'Alpha'), selSnap('selection-persist', 'Alpha')]
  assert.equal(runRule('design/selection-persists-and-ax', noSwitch).violCount, 1)

  const lost = [selSnap('selection-before', 'Alpha'), selSnap('selection-after', 'Beta'), selSnap('selection-persist', '')]
  assert.equal(runRule('design/selection-persists-and-ax', lost).violCount, 1)
})

test('design/button-vs-link-external-only：openUrl 外部打开干净；内部文字跳转、弹窗或无反馈报错', () => {
  const goodB = makeSnap({ tag: 'link-before', texts: ['Docs'] })
  const goodA = makeSnap({ tag: 'link-after', texts: ['Docs'], linkProbeInfo: { attempted: true, openedBefore: 0, openedAfter: 1, openedUrls: ['https://a.test'] } })
  assert.equal(runRule('design/button-vs-link-external-only', [goodB, goodA]).found.length, 0)

  const navB = makeSnap({ tag: 'link-before', texts: ['Docs'] })
  const navA = makeSnap({ tag: 'link-after', texts: ['内部详情'], linkProbeInfo: { attempted: true, openedBefore: 0, openedAfter: 0 } })
  assert.equal(runRule('design/button-vs-link-external-only', [navB, navA]).violCount, 1)

  const deadA = makeSnap({ tag: 'link-after', texts: ['Docs'], linkProbeInfo: { attempted: true, openedBefore: 0, openedAfter: 0 } })
  assert.equal(runRule('design/button-vs-link-external-only', [makeSnap({ tag: 'link-before', texts: ['Docs'] }), deadA]).violCount, 1)
})

function ovSnap(tag, dialogs, extraNodes = 0) {
  const children = []
  for (let i = 0; i < dialogs; i++) children.push({ role: 'dialog', name: 'Dlg', children: [] })
  for (let i = 0; i < extraNodes; i++) children.push({ role: 'text', name: 't' + i, children: [] })
  return makeSnap({ tag, ax: { name: '', children }, overlayProbeMeta: { dismissBy: 'escape' } })
}

test('design/overlay-minimal-and-dismiss-focus：Escape 关闭干净；Escape 关不掉或一次叠多层 dialog 报错', () => {
  const good = [ovSnap('overlay-baseline', 0), ovSnap('overlay-opened', 1, 1), ovSnap('overlay-closed', 0)]
  assert.equal(runRule('design/overlay-minimal-and-dismiss-focus', good).found.length, 0)

  const stuck = [ovSnap('overlay-baseline', 0), ovSnap('overlay-opened', 1, 1), ovSnap('overlay-closed', 1, 1)]
  assert.equal(runRule('design/overlay-minimal-and-dismiss-focus', stuck).violCount, 1)

  const stacked = [ovSnap('overlay-baseline', 0), ovSnap('overlay-opened', 2, 2), ovSnap('overlay-closed', 0)]
  assert.equal(runRule('design/overlay-minimal-and-dismiss-focus', stacked).violCount, 1)
})

function sampleSizeSnap(comp, size, height, scenarioId = 'samples-ios-light') {
  return makeSnap({
    scenarioId,
    tag: 'sample',
    scopeTestID: 'wrap',
    sampleMeta: { componentName: comp, label: `size=${size}`, size, variant: null },
    nodes: [
      makeNode(2, null, { testID: 'wrap', w: 200, h: 100 }),
      makeNode(3, 2, { role: 'button', w: 100, h: height }),
    ],
  })
}

test('design/component-size-prop-drives-geometry：sm<md<lg 高度递增干净；size 被忽略或倒挂报错且折叠跨场景重复', () => {
  const good = [
    sampleSizeSnap('Pill', 'sm', 32), sampleSizeSnap('Pill', 'md', 40), sampleSizeSnap('Pill', 'lg', 48),
    sampleSizeSnap('Pill', 'sm', 32, 'samples-ios-dark'), sampleSizeSnap('Pill', 'md', 40, 'samples-ios-dark'), sampleSizeSnap('Pill', 'lg', 48, 'samples-ios-dark'),
  ]
  assert.equal(runRule('design/component-size-prop-drives-geometry', good).found.length, 0)

  const flat = [sampleSizeSnap('Flat', 'sm', 40), sampleSizeSnap('Flat', 'md', 40), sampleSizeSnap('Flat', 'lg', 40)]
  const rFlat = runRule('design/component-size-prop-drives-geometry', flat)
  assert.equal(rFlat.violCount, 1)
  assert.equal(rFlat.found.length, 1, '跨场景相同 flat 结论应折叠成 1 条并带 seenInScenarios')

  const inv = [sampleSizeSnap('Inv', 'sm', 48), sampleSizeSnap('Inv', 'lg', 32)]
  const rInv = runRule('design/component-size-prop-drives-geometry', inv)
  assert.equal(rInv.violCount, 1)
  assert.match(rInv.found[0].message, /顺序颠倒/)
})

test('覆盖合并真值表：violated 优先、proxy 永不标机器 passed、manual 永不标 passed、notCovered 必有 reason', () => {
  const rules = [
    { id: 'a/both', mode: 'auto' },
    { id: 'p/one', mode: 'proxy' },
    { id: 'm/one', mode: 'manual' },
    { id: 'a/missing', mode: 'auto' },
    { id: 'p/na', mode: 'proxy' },
  ]
  const map = new Map([
    ['a/both', [{ source: 'static', status: 'passed' }, { source: 'runtime', status: 'violated', findingsCount: 1 }]],
    ['p/one', [{ source: 'static', status: 'passed' }]],
    ['m/one', [{ source: 'manual', status: 'manual-review' }]],
    ['a/missing', [{ source: 'runtime', status: 'notCovered', reason: '' }]],
    ['p/na', [{ source: 'static', status: 'not-applicable', reason: '无窗口材质' }]],
  ])
  const out = mergeCoverageContributions({ catalogRules: rules, contributionsByRule: map, defaultReasonFor: (r) => `兜底原因：${r.id}` })
  const by = new Map(out.map((c) => [c.ruleId, c]))
  assert.equal(by.get('a/both').status, 'violated')
  assert.equal(by.get('p/one').status, 'proxy-checked-clean')
  assert.equal(by.get('m/one').status, 'manual-review')
  assert.equal(by.get('a/missing').status, 'notCovered')
  assert.ok(by.get('a/missing').reason.length > 0)
  assert.equal(by.get('p/na').status, 'not-applicable')
})

test('TUI 摘要判定器：合规整格与键盘摘要通过，格式错/行数不符/白屏/键盘报错分别抓到', () => {
  const good = { format: 'nsh-tui-cells', width: 50, height: 19, rowCount: 19, nonBlankCells: 40, distinctFgColors: ['reset'], keyboardTabError: null }
  assert.equal(evaluateTuiSummary(good).ok, true)
  assert.equal(evaluateTuiSummary({ ...good, format: 'png' }).ok, false)
  assert.equal(evaluateTuiSummary({ ...good, rowCount: 12 }).ok, false)
  assert.equal(evaluateTuiSummary({ ...good, nonBlankCells: 0 }).ok, false)
  assert.equal(evaluateTuiSummary({ ...good, keyboardTabError: 'ERR_KEY' }).ok, false)
})

test('trace ViewStyle 解析新增 continuous_corners / backdrop_material / elevation 字段', () => {
  const line = '   ViewStyle { id: 9, style: ViewStyle { background_color: Color(4294967295), border_radius: 12pt, corner_radius: Corners { top_left: None, top_right: None, bottom_right: None, bottom_left: None }, continuous_corners: true, borders: Borders { widths: Edges { top: 0pt, right: 0pt, bottom: 0pt, left: 0pt }, colors: [Color(255), Color(255), Color(255), Color(255)], style: Solid }, opacity: 1.0, overflow_hidden: false, transform: [], tint_color: None, accent_color: None, elevation: 6pt, transform_origin: TransformOrigin { x: 50%, y: 50%, z: 0pt }, object_position: ObjectPosition { x: PositionAxis { from_end: false, offset: 50% }, y: PositionAxis { from_end: false, offset: 50% } }, image_rendering: Auto, backface_hidden: false, effects: None, blend_mode: Normal, backdrop_material: UltraThin, glass_effect: Regular, glass_tint_color: None, glass_interactive: true, macos_backdrop: None, windows_backdrop: None, outline: Outline { width: 0pt, color: Color(255), style: Solid, offset: 0pt }, hidden: false, cursor: Pointer, transition: None, animation: None, shows_label: false, label_arrow_only: false } }'
  const events = parseTraceStream(`── open: 1 items\n${line}\n`)
  assert.equal(events.length, 1)
  const item = events[0].items[0]
  assert.equal(item.style.continuousCorners, true)
  assert.equal(item.style.backdropMaterial, 'UltraThin')
  assert.equal(item.style.elevation, 6)
  assert.equal(item.style.glassEffect, 'Regular')
  assert.equal(item.style.cursor, 'Pointer')
})

test('design/a11y-focus-visible-state（老规则补直接单测）：Tab 有焦点环干净，多步无焦点变化报错', () => {
  const s0 = makeSnap({ tag: 'initial', platform: 'macos', nodes: [makeNode(2, null, { role: 'button' })], ax: { children: [{ role: 'button', name: 'B' }] } })
  const okTabs = [1, 2, 3].map((step) => makeSnap({ tag: 'tab', tabStep: step, platform: 'macos', nodes: [makeNode(2, null, { role: 'button', style: { outlineWidth: 2 } })], ax: { children: [{ role: 'button', name: 'B' }] } }))
  assert.equal(runRule('design/a11y-focus-visible-state', [s0, ...okTabs]).found.length, 0)

  const badTabs = [1, 2, 3].map((step) => makeSnap({ tag: 'tab', tabStep: step, platform: 'macos', nodes: [makeNode(2, null, { role: 'button' })], ax: { children: [{ role: 'button', name: 'B' }] } }))
  const rBad = runRule('design/a11y-focus-visible-state', [s0, ...badTabs])
  assert.equal(rBad.violCount, 1)
  assert.match(rBad.found[0].message, /焦点环/)
})

test('design/keyboard-avoidance-viewport（老规则补直接单测）：键盘弹起后输入框在键盘上方干净，被遮挡报错', () => {
  const ok = makeSnap({ tag: 'keyboard-check', keyboardHeight: 320, selector: 'id:input', inputAfter: { x: 16, y: 300, width: 300, height: 44 }, viewportSize: { width: 390, height: 844 } })
  assert.equal(runRule('design/keyboard-avoidance-viewport', [ok]).found.length, 0)

  const bad = makeSnap({ tag: 'keyboard-check', keyboardHeight: 320, selector: 'id:input', inputAfter: { x: 16, y: 760, width: 300, height: 44 }, viewportSize: { width: 390, height: 844 } })
  const rBad = runRule('design/keyboard-avoidance-viewport', [bad])
  assert.equal(rBad.violCount, 1)
  assert.match(rBad.found[0].message, /遮挡/)
})

test('code/runtime-warn-view-text-and-style-keys：运行期 NSH 引擎 warn 输出记 warn 违规，无警告运行时干净', () => {
  const bad = evaluateProbeRun({ snapshots: [makeSnap({})], runtimeWarnings: ['warn unsupported style property `bogusProp`'] }, { allowRule: (id) => id === 'code/runtime-warn-view-text-and-style-keys' })
  assert.equal(bad.findings.length, 1)
  assert.equal(bad.findings[0].ruleId, 'code/runtime-warn-view-text-and-style-keys')
  assert.equal(bad.findings[0].severity, 'warn')
  assert.match(bad.findings[0].message, /bogusProp/)

  const clean = evaluateProbeRun({ snapshots: [makeSnap({})], runtimeWarnings: [] }, { allowRule: (id) => id === 'code/runtime-warn-view-text-and-style-keys' })
  assert.equal(clean.findings.length, 0)
})

test('回归：带自身 accessibilityLabel 的原生 Input 或全屏滑动手势容器不被误报为匿名假按钮；focus:border-ring 颜色变化算可见焦点', () => {
  const inputSnap = makeSnap({
    nodes: [
      makeNode(2, null, { kind: 'Input', label: '项目名称', w: 342, h: 44, hasEvents: true }),
    ],
  })
  assert.equal(runRule('design/a11y-ax-role-name-and-events', [inputSnap]).found.length, 0)

  const navContainer = makeSnap({
    viewport: { width: 390, height: 844 },
    nodes: [makeNode(2, null, { w: 390, h: 844, hasEvents: true })],
  })
  assert.equal(runRule('design/a11y-ax-role-name-and-events', [navContainer]).found.length, 0)

  // focus:border-ring 只改 borderColor（borderWidths 不变）应判为有可见焦点变化
  const t0 = makeSnap({ tag: 'initial', platform: 'macos', nodes: [makeNode(2, null, { role: 'textbox', borderColor: '#e4e4e7ff', style: { borderWidths: [1, 1, 1, 1], borderColor: '#e4e4e7ff' } })], ax: { children: [{ role: 'textbox', name: 'in' }] } })
  const t1 = makeSnap({ tag: 'tab', tabStep: 1, platform: 'macos', nodes: [makeNode(2, null, { role: 'textbox', style: { borderWidths: [1, 1, 1, 1], borderColor: '#71717aff' } })], updatedStyleIds: [2], ax: { children: [{ role: 'textbox', name: 'in' }] } })
  const r = runRule('design/a11y-focus-visible-state', [t0, t1])
  assert.equal(r.found.length, 0)
})
