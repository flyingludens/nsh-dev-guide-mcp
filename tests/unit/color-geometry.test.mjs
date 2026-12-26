import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRgba, toHexRgba, compositeOver, contrastRatio } from '../../src/domain/color.mjs'
import { unionWithHitSlop, intersectionArea, containsRect, cornerCutUnsafeDistance } from '../../src/domain/geometry.mjs'

test('解析 #rrggbbaa、缩写 hex、CSS rgb/hsl 与 trace Color(u32)', () => {
  assert.deepEqual(parseRgba('#171717ff'), { r: 23, g: 23, b: 23, a: 1 })
  assert.deepEqual(toHexRgba(parseRgba('#fafafaff')), '#fafafaff')
  assert.deepEqual(parseRgba('#fff'), { r: 255, g: 255, b: 255, a: 1 })
  // 本机实测值：白 4294967295 = 0xFFFFFFFF，深色主题 primary 387389439 = 0x171717FF
  assert.deepEqual(parseRgba('Color(4294967295)'), { r: 255, g: 255, b: 255, a: 1 })
  assert.deepEqual(parseRgba('Color(387389439)'), { r: 23, g: 23, b: 23, a: 1 })
  assert.deepEqual(parseRgba('rgba(255, 0, 0, 0.5)'), { r: 255, g: 0, b: 0, a: 0.5 })
  // CSS hsl 色相应按角度解析：hsl(1,100%,50%) 是近红色而非 360°
  const hsl1 = parseRgba('hsl(1, 100%, 50%)')
  assert.ok(hsl1.r > 250 && hsl1.g < 10 && hsl1.b < 10)
  const hsl120 = parseRgba('hsl(120, 100%, 25%)')
  assert.ok(hsl120.g > 120 && hsl120.r < 5)
  assert.equal(parseRgba('not-a-color'), null)
  assert.equal(parseRgba(undefined), null)
})

test('alpha 合成与 WCAG 对比度已知比值', () => {
  // 50% 黑叠在白底上应得到 50% 灰（127.5）
  const mid = compositeOver({ r: 0, g: 0, b: 0, a: 0.5 }, { r: 255, g: 255, b: 255, a: 1 })
  assert.ok(Math.abs(mid.r - 127.5) < 0.001)
  assert.equal(mid.a, 1)

  // 纯黑纯白对比度精确为 21
  assert.equal(contrastRatio('#000000ff', '#ffffffff'), 21)
  // 同色对比度为 1
  assert.equal(contrastRatio('#fafafaff', '#fafafaff'), 1)
  // #777777 在白底上是经典约 4.478:1（边界外 4.5 差一点点）
  const c = contrastRatio('#777777ff', '#ffffffff')
  assert.ok(Math.abs(c - 4.478) < 0.01)
  // 前景带 alpha 时先叠背景再算：50% 黑字在白底对比度远低于纯黑
  const alphaC = contrastRatio('#00000080', '#ffffffff')
  assert.ok(alphaC < 5 && alphaC > 3)
  assert.equal(contrastRatio('bad', '#fff'), null)
})

test('hit_slop 外扩有效触摸区域与几何重叠/包含判定', () => {
  const frame = { x: 100, y: 100, width: 24, height: 24 }
  const expanded = unionWithHitSlop(frame, { top: 10, right: 10, bottom: 10, left: 10 })
  assert.deepEqual(expanded, { x: 90, y: 90, width: 44, height: 44 })
  assert.deepEqual(unionWithHitSlop(frame, null), frame)

  assert.equal(intersectionArea({ x: 0, y: 0, width: 10, height: 10 }, { x: 8, y: 8, width: 10, height: 10 }), 4)
  assert.equal(intersectionArea({ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 20, width: 10, height: 10 }), 0)
  assert.equal(containsRect({ x: 0, y: 0, width: 40, height: 40 }, { x: 1, y: 1, width: 38, height: 38 }), true)
  assert.equal(containsRect({ x: 0, y: 0, width: 40, height: 40 }, { x: 10, y: 10, width: 40, height: 10 }), false)
  assert.ok(cornerCutUnsafeDistance(16) > 4 && cornerCutUnsafeDistance(16) < 5)
})
