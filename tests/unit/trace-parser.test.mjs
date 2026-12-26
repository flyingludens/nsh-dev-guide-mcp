import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseTraceStream } from '../../src/adapters/trace-parser.mjs'
import { buildTraceObservations, createTraceWorld } from '../../src/adapters/trace-state.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const readFixture = (name) => fs.readFileSync(path.join(ROOT, 'tests/fixtures/traces', name), 'utf8')

test('poc trace：正确解析原生树、父相对 Frame 转根坐标、背景色与无 role 按压事件', () => {
  const events = parseTraceStream(readFixture('poc-trace.txt'))
  // 在首个 open 批次后注入观测点快照
  const firstBatchIdx = events.findIndex((e) => e.type === 'batch' && e.label.startsWith('open('))
  assert.ok(firstBatchIdx !== -1)
  events.splice(firstBatchIdx + 1, 0, { type: 'audit', record: { tag: 'first-open' } })
  const { snapshots } = buildTraceObservations(events)
  assert.equal(snapshots.length, 1)
  const snap = snapshots[0]

  const byId = new Map(snap.nodes.map((n) => [n.id, n]))
  const root2 = byId.get(2)
  assert.equal(root2.frame.width, 390)
  assert.equal(root2.frame.height, 844)

  // id 12 是假按钮，id 14 是它的文字子节点；父相对 x:12,y:4 对应根坐标 x:28,y:84（实测 app.layout 一致）
  const fakeBtn = byId.get(12)
  assert.equal(fakeBtn.viewProps.testID, 'fake-btn')
  assert.equal(fakeBtn.hasEvents, true)
  assert.equal(fakeBtn.viewProps.role, null)
  assert.deepEqual(fakeBtn.frame, { x: 16, y: 80, width: 358, height: 24 })
  assert.equal(fakeBtn.style.backgroundColor, '#171717ff')

  const childText = byId.get(14)
  assert.equal(childText.text, 'Go')
  assert.deepEqual({ x: childText.frame.x, y: childText.frame.y }, { x: 28, y: 84 })

  // 未写样式的 Switch 根与内部子轨道 h 为 0
  const rawSwitch = byId.get(18)
  assert.equal(rawSwitch.viewProps.role, 'switch')
  assert.equal(rawSwitch.viewProps.testID, 'raw-switch')
  assert.equal(rawSwitch.frame.height, 0)
  assert.deepEqual(rawSwitch.childIds, [3])
  assert.deepEqual(byId.get(3).childIds, [5])

  // 主题 token numbers.radius 解析为 10
  assert.equal(snap.tokens.numbers.radius, 10)
  assert.ok(snap.tokens.colors['primary'])
})

test('tracefmt trace：Remove/Delete 移除节点、重新插入、透明背景 Color(0) alpha=0、glass 与 cursor/checked 字段解析', () => {
  const events = parseTraceStream(readFixture('tracefmt-trace.txt'))
  // 在第一次 press 之后插入观测点
  const firstPress = events.findIndex((e) => e.type === 'batch' && e.label.startsWith('press('))
  assert.ok(firstPress !== -1)
  events.splice(firstPress + 1, 0, { type: 'audit', record: { tag: 'after-press-1' } })
  const { snapshots } = buildTraceObservations(events)
  assert.equal(snapshots.length, 1)
  const snap = snapshots[0]

  const byId = new Map(snap.nodes.map((n) => [n.id, n]))
  // Remove/Delete 后 id 28（temp 旧 View）应已从树中删除
  assert.equal(byId.has(28), false)

  const glass = [...byId.values()].find((n) => n.viewProps.testID === 'glass')
  assert.equal(glass.style.glassEffect, 'Regular')
  assert.equal(glass.style.glassInteractive, true)
  assert.equal(glass.style.backgroundColor, '#00000000', 'Color(0) 应为全透明 #00000000')

  const hand = [...byId.values()].find((n) => n.viewProps.testID === 'hand')
  assert.equal(hand.style.cursor, 'Pointer')
  const itext = [...byId.values()].find((n) => n.viewProps.testID === 'itext')
  assert.equal(itext.style.cursor, 'Text')

  const cb = [...byId.values()].find((n) => n.viewProps.testID === 'cb')
  assert.equal(cb.viewProps.role, 'checkbox')
  assert.equal(cb.viewProps.label, 'Agree')
  assert.equal(cb.viewProps.checked, true)
})

test('inter trace：Tab 批次记录到获得焦点的 outline 宽度变化 id（outline.width 2pt）', () => {
  const events = parseTraceStream(readFixture('inter-trace.txt'))
  const world = createTraceWorld()
  let firstTabSnap = null
  for (const ev of events) {
    if (ev.type === 'batch') world.applyBatch(ev)
    if (ev.type === 'batch' && ev.label.startsWith('keyboard.press(')) {
      firstTabSnap = world.snapshot({ tag: 'tab1' })
      break
    }
  }
  assert.ok(firstTabSnap)
  assert.equal(firstTabSnap.batchLabel, 'keyboard.press(tab)')
  assert.deepEqual(firstTabSnap.updatedStyleIds, [12])
  const focusedNode = firstTabSnap.nodes.find((n) => n.id === 12)
  assert.equal(focusedNode.style.outlineWidth, 2)
})

test('测试输出中的 __AUDIT__ 单行 JSON 与 __AUDIT_ERR__ 能从混合 trace 流中提取', () => {
  const text = [
    '── open(A.tsx): 1 items',
    '   Create { id: 2, kind: View }',
    '__AUDIT__{"tag":"ok","v":1}',
    '__AUDIT_ERR__{"scenarioId":"s1","error":"boom"}',
    'warn a string in a <View> is not shown',
  ].join('\n')
  const { snapshots, auditErrors, runtimeWarnings } = buildTraceObservations(parseTraceStream(text))
  assert.equal(snapshots.length, 1)
  assert.equal(snapshots[0].tag, 'ok')
  assert.equal(snapshots[0].v, 1)
  assert.deepEqual(auditErrors[0], { scenarioId: 's1', error: 'boom' })
  assert.equal(runtimeWarnings.length, 1)
})
