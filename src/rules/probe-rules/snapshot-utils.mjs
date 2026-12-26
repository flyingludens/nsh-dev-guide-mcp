import { parseRgba, compositeOver, toHexRgba } from '../../domain/color.mjs'
import { unionWithHitSlop, intersectionArea } from '../../domain/geometry.mjs'

export const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'switch', 'checkbox', 'radio', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
  'option', 'slider', 'combobox', 'textbox', 'input', 'searchbox', 'spinbutton', 'scrollbar', 'treeitem', 'togglebutton',
])

export function nodeMap(snap) {
  return new Map(snap.nodes.map((n) => [n.id, n]))
}

export function ancestorsOf(node, byId) {
  const out = []
  let p = node.parentId
  while (p !== null && byId.has(p)) {
    out.push(byId.get(p))
    p = byId.get(p).parentId
  }
  return out
}

export function subtreeIds(rootId, byId) {
  const set = new Set()
  const walk = (id) => {
    if (set.has(id) || !byId.has(id)) return
    set.add(id)
    for (const c of byId.get(id).childIds) walk(c)
  }
  walk(rootId)
  return set
}

/** 确定当前快照的作用域：若带 scopeTestID（组件样本包装器），只返回该包装子树的节点 id 集合。 */
export function scopedNodeSet(snap, byId) {
  if (!snap.scopeTestID) return null
  const root = snap.nodes.find((n) => n.viewProps.testID === snap.scopeTestID)
  if (!root) return new Set()
  return subtreeIds(root.id, byId)
}

export function inScope(node, scopeSet) {
  return !scopeSet || scopeSet.has(node.id)
}

export function isInteractiveNode(n) {
  return Boolean(n.hasEvents || INTERACTIVE_ROLES.has(n.viewProps?.role))
}

/**
 * 最外层交互根节点（父链上没有更近的交互祖先），避免按钮外壳与内部包装同时报触摸/标签问题。
 */
export function outerInteractiveRoots(snap, byId) {
  const scopeSet = scopedNodeSet(snap, byId)
  const out = []
  for (const n of snap.nodes) {
    if (!inScope(n, scopeSet) || n.hidden) continue
    if (!isInteractiveNode(n)) continue
    let p = n.parentId
    let hasInteractiveAncestor = false
    while (p !== null && byId.has(p)) {
      const pn = byId.get(p)
      if (scopeSet && !scopeSet.has(pn.id)) break
      if (isInteractiveNode(pn)) { hasInteractiveAncestor = true; break }
      p = pn.parentId
    }
    if (!hasInteractiveAncestor) out.push(n)
  }
  return out
}

export function effectiveTouchRect(n) {
  return unionWithHitSlop(n.frame, n.viewProps?.hitSlop)
}

export function viewportOf(snap) {
  if (snap.viewport && snap.viewport.width && snap.viewport.height) return snap.viewport
  // 从根容器 frame 推导
  const root = snap.nodes.find((n) => n.parentId === 1 || (n.parentId === null && n.frame.width > 0))
  return root ? { width: root.frame.width, height: root.frame.height } : { width: 390, height: 844 }
}

export function isVisibleInViewport(n, vp) {
  if (n.hidden || n.frame.width <= 0 || n.frame.height <= 0) return false
  return intersectionArea(n.frame, { x: 0, y: 0, width: vp.width, height: vp.height }) > 0
}

/**
 * 沿祖先链自外向内做 source-over 合成背景，返回 { bg: {r,g,b,a}, skipReason: string|null }。
 * 遇到毛玻璃/glassEffect 背景或没有任何不透明底且外层透明时，纯色合成无法保证准确，返回 skipReason。
 */
export function effectiveBackgroundFor(node, byId, fallbackHex) {
  const chain = [...ancestorsOf(node, byId)].reverse() // 最远祖先 → 最近父
  let skipReason = null
  for (const a of chain) {
    if (a.style?.glassEffect || a.style?.hasBackdropEffects) { skipReason = '祖先含毛玻璃/玻璃材质，纯色链不代表真实像素'; break }
  }
  let bg = parseRgba(fallbackHex) || { r: 255, g: 255, b: 255, a: 1 }
  for (const a of chain) {
    const bgHex = a.style?.backgroundColor
    if (!bgHex) continue
    const c = parseRgba(bgHex)
    if (!c) continue
    const op = typeof a.style.opacity === 'number' ? a.style.opacity : 1
    bg = compositeOver({ r: c.r, g: c.g, b: c.b, a: c.a * op }, bg)
  }
  return { bg, skipReason, bgHex: toHexRgba(bg) }
}

/** 收集节点子树里的文字颜色透明度系数（祖先 opacity 相乘）。 */
export function effectiveTextColorAlpha(node, byId) {
  let alphaFactor = 1
  for (const a of ancestorsOf(node, byId)) alphaFactor *= (typeof a.style?.opacity === 'number' ? a.style.opacity : 1)
  if (typeof node.style?.opacity === 'number') alphaFactor *= node.style.opacity
  return alphaFactor
}

/** 找到节点内属于它的文字后代（不跨内层其他交互控件归属，避免外层按钮重复算内层按钮的文字）。 */
export function ownDescendantTexts(node, snap, byId) {
  const scope = subtreeIds(node.id, byId)
  const out = []
  for (const id of scope) {
    if (id === node.id) continue
    const d = byId.get(id)
    if (!d || d.hidden || d.kind !== 'Text' || !d.text || !d.text.trim()) continue
    // 若文字外层在 node 之下还隔了一个交互控件祖先，则归属那个内层控件
    let p = d.parentId
    let belongsToInner = false
    while (p !== null && p !== node.id && byId.has(p)) {
      const pn = byId.get(p)
      if (isInteractiveNode(pn)) { belongsToInner = true; break }
      p = pn.parentId
    }
    if (!belongsToInner) out.push(d)
  }
  return out
}

/** 在 ax 树中递归列出带 role 的节点（含其父节点 role 信息）。 */
export function walkAx(axNode, parentRole = null, out = []) {
  if (!axNode || typeof axNode !== 'object') return out
  if (axNode.role) out.push({ ...axNode, parentRole })
  for (const c of axNode.children || []) walkAx(c, axNode.role || parentRole, out)
  return out
}
