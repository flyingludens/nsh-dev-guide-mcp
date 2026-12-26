export function rectArea(r) {
  if (!r) return 0
  return Math.max(0, r.width) * Math.max(0, r.height)
}

export function intersectionArea(a, b) {
  if (!a || !b) return 0
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

export function containsRect(outer, inner, tolerance = 0.5) {
  if (!outer || !inner) return false
  return (
    inner.x >= outer.x - tolerance &&
    inner.y >= outer.y - tolerance &&
    inner.x + inner.width <= outer.x + outer.width + tolerance &&
    inner.y + inner.height <= outer.y + outer.height + tolerance
  )
}

export function rectsEqual(a, b, tolerance = 0.5) {
  if (!a || !b) return a === b
  return (
    Math.abs(a.x - b.x) <= tolerance &&
    Math.abs(a.y - b.y) <= tolerance &&
    Math.abs(a.width - b.width) <= tolerance &&
    Math.abs(a.height - b.height) <= tolerance
  )
}

/**
 * 把 trace ViewProps 的 hit_slop（四边外扩点值）应用到 frame 上得到有效触摸区域。
 */
export function unionWithHitSlop(frame, hitSlop) {
  if (!frame) return null
  const hs = hitSlop || {}
  const top = Number(hs.top || 0)
  const bottom = Number(hs.bottom || 0)
  const left = Number(hs.left || 0)
  const right = Number(hs.right || 0)
  return {
    x: frame.x - left,
    y: frame.y - top,
    width: frame.width + left + right,
    height: frame.height + top + bottom,
  }
}

/** 子框相对父框的四边内缩量；子框不在父内时依然返回原始差值供诊断。 */
export function insetsOf(parent, child) {
  if (!parent || !child) return null
  return {
    top: child.y - parent.y,
    left: child.x - parent.x,
    right: parent.x + parent.width - (child.x + child.width),
    bottom: parent.y + parent.height - (child.y + child.height),
  }
}

/** 圆角是否会让子元素直角背景在四角露出：子左上角距离父内缘小于 R(1 - 1/√2) 的安全内缩。 */
export function cornerCutUnsafeDistance(radius) {
  return radius * (1 - 1 / Math.SQRT2)
}

export function meanRadius(cornerRadii) {
  if (!Array.isArray(cornerRadii) || cornerRadii.length !== 4) return 0
  return cornerRadii.reduce((a, b) => a + b, 0) / 4
}
