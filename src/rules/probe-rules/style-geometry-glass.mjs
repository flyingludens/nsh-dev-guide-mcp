import { parseRgba } from '../../domain/color.mjs'
import { insetsOf, cornerCutUnsafeDistance } from '../../domain/geometry.mjs'
import { nodeMap, ancestorsOf, scopedNodeSet, inScope, ownDescendantTexts, INTERACTIVE_ROLES } from './snapshot-utils.mjs'

const NO_POINTER_TEXT_ROLES = new Set(['button', 'tab', 'switch', 'checkbox', 'radio', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'option', 'togglebutton'])

function isGlass(n) {
  return Boolean(n?.style?.glassEffect)
}

function radiiOf(n) {
  if (Array.isArray(n?.style?.cornerRadii) && n.style.cornerRadii.length === 4) return n.style.cornerRadii
  const r = n?.style?.borderRadius || 0
  return [r, r, r, r]
}

function maxRadius(n) {
  return Math.max(...radiiOf(n))
}

function meanRadius(n) {
  const rs = radiiOf(n)
  return rs.reduce((a, b) => a + b, 0) / 4
}

function bgAlpha(n) {
  const c = parseRgba(n?.style?.backgroundColor)
  return c ? c.a * (typeof n?.style?.opacity === 'number' ? n.style.opacity : 1) : 0
}

function nodeSummary(n) {
  return { viewId: n.id, testID: n.viewProps?.testID || null, role: n.viewProps?.role || null, frame: n.frame }
}

function crossModalBoundary(inner, outer, byId) {
  let p = inner.parentId
  while (p !== null && byId.has(p) && p !== outer.id) {
    if (byId.get(p).kind === 'Modal') return true
    p = byId.get(p).parentId
  }
  return false
}

/** 玻璃、圆角同心度/裁剪/顺序、hairline 叠边、光标、图标槽位共 10 条纯快照规则（描述符形式，applicable 独立可测）。 */
export const STYLE_GEOMETRY_GLASS_DESCRIPTORS = {
  'design/pointer-cursor-rules': {
    applicable: (snap) => ['initial', 'custom', 'sample'].includes(snap.tag) && Array.isArray(snap.nodes),
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const scope = scopedNodeSet(snap, byId)
      const out = []
      for (const n of snap.nodes) {
        if (!inScope(n, scope) || n.hidden) continue
        const role = String(n.viewProps?.role || '').toLowerCase()
        if (!NO_POINTER_TEXT_ROLES.has(role)) continue
        if (n.style?.cursor !== 'Text') continue
        out.push({
          dedupeKey: `${snap.scenarioId || ''}|cursor-text|${n.id}`,
          node: nodeSummary(n),
          message: `${role} 控件的原生 cursor 被设成了 Text（文本插入光标）：鼠标移到按钮/开关上会出现文字输入光标，误导用户以为这里可以输入文字。`,
          evidence: { cursor: n.style.cursor, role, testID: n.viewProps?.testID },
          fix: { suggestion: `移除 cursor="text" 或改为 cursor="pointer"（可点击控件建议 Pointer）。` },
        })
      }
      return out
    },
  },

  'design/liquid-glass-no-nested': {
    applicable: (snap) => ['initial', 'custom', 'sample'].includes(snap.tag) && Array.isArray(snap.nodes) && snap.nodes.some(isGlass),
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const scope = scopedNodeSet(snap, byId)
      const out = []
      for (const n of snap.nodes) {
        if (!inScope(n, scope) || n.hidden || !isGlass(n)) continue
        for (const a of ancestorsOf(n, byId)) {
          if (scope && !scope.has(a.id)) break
          if (a.kind === 'Modal') break
          if (isGlass(a)) {
            out.push({
              dedupeKey: `${snap.scenarioId || ''}|nested-glass|${a.id}|${n.id}`,
              node: nodeSummary(n),
              message: `液态玻璃材质嵌套：内部 glassEffect（${n.style.glassEffect}）位于另一层 glassEffect（${a.style.glassEffect}）内部，玻璃套玻璃会产生双重折射与过亮/浑浊边缘。`,
              evidence: { innerGlass: n.style.glassEffect, outerGlass: a.style.glassEffect, outerId: a.id },
              fix: { suggestion: '外层大容器承担玻璃材质，内层子卡片改用 bg-card 实色或透明底，只保留一层玻璃。' },
            })
            break
          }
        }
      }
      return out
    },
  },

  'design/liquid-glass-interactive-unobscured': {
    applicable: (snap) => ['initial', 'custom', 'sample'].includes(snap.tag) && Array.isArray(snap.nodes) && snap.nodes.some((n) => n.style?.glassInteractive),
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const scope = scopedNodeSet(snap, byId)
      const out = []
      for (const n of snap.nodes) {
        if (!inScope(n, scope) || n.hidden || n.style?.glassInteractive !== true) continue
        const ownAlpha = bgAlpha(n)
        if (ownAlpha >= 0.97) {
          out.push({
            dedupeKey: `${snap.scenarioId || ''}|glass-unobscured-bg|${n.id}`,
            node: nodeSummary(n),
            message: `glassInteractive 可交互玻璃节点自身背景色几乎完全不透明（alpha=${round2(ownAlpha)}），把玻璃模糊/高光材质彻底盖住了，用户看不到玻璃效果。`,
            evidence: { backgroundColor: n.style.backgroundColor, alpha: round2(ownAlpha) },
            fix: { suggestion: '玻璃表面不要盖 bg-card/bg-background 等不透明实色；交互玻璃用半透明 tint 或依赖材质自带底色。' },
          })
          continue
        }
        // 指南 1240：实线 border 或重投影也会盖住交互玻璃折射与高光边
        const bw = n.style?.borderWidths || []
        const bAlpha = n.style?.borderColor ? (parseRgba(n.style.borderColor)?.a ?? 0) : 0
        if (bw.some((w) => w >= 1) && bAlpha > 0.7) {
          out.push({
            dedupeKey: `${snap.scenarioId || ''}|glass-unobscured-border|${n.id}`,
            node: nodeSummary(n),
            message: `glassInteractive 可交互玻璃上叠了实线边框（borderWidths=${JSON.stringify(bw)}），指南明确实线描边会盖住 Liquid Glass 的高光折射边。`,
            evidence: { borderWidths: bw, borderColor: n.style.borderColor },
            fix: { suggestion: '去掉实线 border（或选中态把 1pt 描边转移到水平 padding），让玻璃自带高光边承担边界。' },
          })
          continue
        }
        if ((n.style?.elevation || 0) >= 8) {
          out.push({
            dedupeKey: `${snap.scenarioId || ''}|glass-unobscured-elev|${n.id}`,
            node: nodeSummary(n),
            message: `glassInteractive 可交互玻璃上设了较厚投影 elevation=${n.style.elevation}pt，会压暗玻璃材质本身。`,
            evidence: { elevation: n.style.elevation },
            fix: { suggestion: '交互玻璃不要加厚重 boxShadow/elevation，依靠材质自带的光影层次。' },
          })
          continue
        }
        // 子视图实色大面积遮盖（非 Text、无玻璃材质、面积占比 ≥85%）
        for (const cid of n.childIds || []) {
          const c = byId.get(cid)
          if (!c || c.hidden || c.kind === 'Text' || isGlass(c)) continue
          const ca = bgAlpha(c)
          if (ca < 0.97) continue
          const areaRatio = (c.frame.width * c.frame.height) / Math.max(1, n.frame.width * n.frame.height)
          if (areaRatio >= 0.85 && !crossModalBoundary(c, n, byId)) {
            out.push({
              dedupeKey: `${snap.scenarioId || ''}|glass-unobscured-child|${n.id}|${c.id}`,
              node: nodeSummary(n),
              message: `glassInteractive 玻璃层上方直接盖了一层不透明实色子视图（覆盖约 ${Math.round(areaRatio * 100)}% 面积），玻璃材质被遮住看不到。`,
              evidence: { childId: c.id, childBg: c.style.backgroundColor, areaRatio: round2(areaRatio) },
              fix: { suggestion: '把实色背景从玻璃内侧包装层移除，改用玻璃材质本身承载外观。' },
            })
          }
        }
      }
      return out
    },
  },

  'design/glass-continuous-corners-and-hover-wash': {
    applicable: (snap) => ['initial', 'custom', 'sample'].includes(snap.tag) && Array.isArray(snap.nodes) && snap.nodes.some((n) => isGlass(n) && maxRadius(n) >= 16),
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const scope = scopedNodeSet(snap, byId)
      const out = []
      for (const n of snap.nodes) {
        if (!inScope(n, scope) || n.hidden || !isGlass(n)) continue
        const r = maxRadius(n)
        if (r < 16) continue
        if (n.style.continuousCorners !== true) {
          out.push({
            dedupeKey: `${snap.scenarioId || ''}|glass-cc|${n.id}`,
            node: nodeSummary(n),
            message: `大面积玻璃面板（圆角 ${round1(r)}pt）未开启连续曲率圆角（continuous_corners 当前为 false），大圆角衔接处曲率突变在玻璃高光下容易显生硬，建议人工确认观感。`,
            evidence: { glassEffect: n.style.glassEffect, radius: r, continuousCorners: n.style.continuousCorners },
            fix: { suggestion: '大圆角玻璃容器开启 continuousCorners / continuous-corners（指南玻璃连续圆角建议），小胶囊按钮无需开启。' },
          })
        }
      }
      return out
    },
  },

  'design/alignment-hairline-once': {
    applicable: (snap) => ['initial', 'custom', 'sample'].includes(snap.tag) && Array.isArray(snap.nodes),
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const scope = scopedNodeSet(snap, byId)
      const byParent = new Map()
      for (const n of snap.nodes) {
        if (!inScope(n, scope) || n.hidden || n.parentId === null || n.frame.width <= 0) continue
        if (!byParent.has(n.parentId)) byParent.set(n.parentId, [])
        byParent.get(n.parentId).push(n)
      }
      const out = []
      for (const sibs of byParent.values()) {
        const sorted = sibs.slice().sort((a, b) => a.frame.y - b.frame.y)
        for (let i = 1; i < sorted.length; i++) {
          const up = sorted[i - 1]
          const dn = sorted[i]
          const gap = dn.frame.y - (up.frame.y + up.frame.height)
          if (gap < -0.5 || gap > 1.5) continue
          const overlapX = Math.min(up.frame.x + up.frame.width, dn.frame.x + dn.frame.width) - Math.max(up.frame.x, dn.frame.x)
          if (overlapX < Math.min(up.frame.width, dn.frame.width) * 0.5) continue
          const upBottom = up.style?.borderWidths?.[2] || 0
          const dnTop = dn.style?.borderWidths?.[0] || 0
          if (upBottom > 0 && dnTop > 0) {
            out.push({
              dedupeKey: `${snap.scenarioId || ''}|hairline-once|${up.id}|${dn.id}`,
              message: `上下相邻兄弟区域各自画了相邻边边框：上一个底边框 ${upBottom}pt + 下一个顶边框 ${dnTop}pt，间距仅 ${round1(gap)}pt，分隔线叠成双边（应只由边界所有者画一次）。`,
              evidence: { upperId: up.id, lowerId: dn.id, upBottomBorder: upBottom, downTopBorder: dnTop, gapPt: round1(gap) },
              fix: { suggestion: '去掉其中一侧的 border-b 或 border-t，统一由分组列表外层或分隔线组件绘制一次 0.5/1pt 分隔线。' },
            })
          }
        }
      }
      return out
    },
  },

  'design/radius-concentric': {
    applicable: (snap) => ['initial', 'custom', 'sample'].includes(snap.tag) && Array.isArray(snap.nodes),
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const scope = scopedNodeSet(snap, byId)
      const out = []
      for (const n of snap.nodes) {
        if (!inScope(n, scope) || n.hidden || bgAlpha(n) < 0.3 || n.parentId === null) continue
        const p = byId.get(n.parentId)
        if (!p || p.hidden || bgAlpha(p) < 0.3) continue
        const rOut = maxRadius(p)
        const rIn = meanRadius(n)
        if (rOut < 6 || rIn < 3) continue
        // 胶囊形（内圆角接近半高）不套同心圆角公式
        if (rIn >= Math.min(n.frame.width, n.frame.height) / 2 - 1) continue
        const ins = insetsOf(p.frame, n.frame)
        const vals = [ins.top, ins.left, ins.right, ins.bottom]
        const meanInset = vals.reduce((a, b) => a + b, 0) / 4
        if (meanInset < 1 || meanInset > 30 || Math.max(...vals) - Math.min(...vals) > 2) continue
        const expected = Math.max(0, rOut - meanInset)
        // 仅报内圆角小于外圆角但偏离同心值较大的情形（内 > 外的强颠倒交给 radius-inner-outer-order）
        if (rIn <= rOut + 1 && rIn > expected + Math.max(3, expected * 0.4)) {
          out.push({
            dedupeKey: `${snap.scenarioId || ''}|radius-concentric|${p.id}|${n.id}`,
            message: `父子圆角不同心：外表面圆角 ${round1(rOut)}pt、四周内缩 ${round1(meanInset)}pt，按同心关系内圆角应约 ${round1(expected)}pt，实测内圆角 ${round1(rIn)}pt。`,
            evidence: { outerRadius: rOut, innerRadius: rIn, inset: meanInset, expectedInner: round1(expected) },
            fix: { suggestion: `内层卡片圆角设为 ${round1(Math.max(2, expected))}pt 左右（内圆角 ≈ 外圆角 − 内边距）。` },
          })
        }
      }
      return out
    },
  },

  'design/radius-clips-surface': {
    applicable: (snap) => ['initial', 'custom', 'sample'].includes(snap.tag) && Array.isArray(snap.nodes),
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const scope = scopedNodeSet(snap, byId)
      const out = []
      for (const p of snap.nodes) {
        if (!inScope(p, scope) || p.hidden || p.style?.overflowHidden === true) continue
        const rOut = maxRadius(p)
        if (rOut < 10 || p.frame.width < 20 || p.frame.height < 20) continue
        const danger = cornerCutUnsafeDistance(rOut)
        for (const cid of p.childIds || []) {
          const c = byId.get(cid)
          if (!c || c.hidden || bgAlpha(c) < 0.4 || c.kind === 'Text') continue
          if (maxRadius(c) > 0.5 || c.frame.width < 12 || c.frame.height < 12) continue
          const ins = insetsOf(p.frame, c.frame)
          const touchesCorner = (
            (ins.top >= -2 && ins.top < danger - 0.5 && ins.left >= -2 && ins.left < danger - 0.5) ||
            (ins.top >= -2 && ins.top < danger - 0.5 && ins.right >= -2 && ins.right < danger - 0.5) ||
            (ins.bottom >= -2 && ins.bottom < danger - 0.5 && ins.left >= -2 && ins.left < danger - 0.5) ||
            (ins.bottom >= -2 && ins.bottom < danger - 0.5 && ins.right >= -2 && ins.right < danger - 0.5)
          )
          if (touchesCorner) {
            out.push({
              dedupeKey: `${snap.scenarioId || ''}|radius-clip|${p.id}|${c.id}`,
              message: `父容器圆角 ${round1(rOut)}pt 但未开 overflow-hidden，内部一个圆角为 0 的实色子表面贴进了圆角切角危险区（需距角 ≥${round1(danger)}pt 才不露出弧外），直角会戳出圆角外。`,
              evidence: { parentRadius: rOut, overflowHidden: p.style.overflowHidden, childInsets: ins, safeInsetPt: round1(danger) },
              fix: { suggestion: '给父圆角容器加 overflow-hidden（class="overflow-hidden"），或给贴角子表面设置匹配的圆角与内缩。' },
            })
          }
        }
      }
      return out
    },
  },

  'design/radius-inner-outer-order': {
    applicable: (snap) => ['initial', 'custom', 'sample'].includes(snap.tag) && Array.isArray(snap.nodes),
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const scope = scopedNodeSet(snap, byId)
      const out = []
      for (const n of snap.nodes) {
        if (!inScope(n, scope) || n.hidden || bgAlpha(n) < 0.2 || n.parentId === null) continue
        const p = byId.get(n.parentId)
        if (!p || p.hidden || bgAlpha(p) < 0.2) continue
        const rOut = meanRadius(p)
        const rIn = meanRadius(n)
        if (rOut < 4 || rIn <= rOut + 1.5) continue
        if (rIn >= Math.min(n.frame.width, n.frame.height) / 2 - 1) continue // 胶囊形豁免
        const ins = insetsOf(p.frame, n.frame)
        const vals = [ins.top, ins.left, ins.right, ins.bottom]
        if (Math.max(...vals) - Math.min(...vals) > 2) continue
        out.push({
          dedupeKey: `${snap.scenarioId || ''}|radius-order|${p.id}|${n.id}`,
          message: `内外圆角顺序颠倒：内层表面圆角 ${round1(rIn)}pt 大于外层容器圆角 ${round1(rOut)}pt（内缩 ${round1(vals[0])}pt），几何上同心嵌套应外圆角 > 内圆角。`,
          evidence: { outerRadius: rOut, innerRadius: rIn, inset: vals[0] },
          fix: { suggestion: '调整外容器圆角或内层圆角，使内圆角 ≤ 外圆角 − 内边距（例如外 rounded-2xl、内 rounded-xl 配 p-2）。' },
        })
      }
      return out
    },
  },

  'design/alignment-icon-slot-stable': {
    applicable: (snap) => ['initial', 'custom', 'sample'].includes(snap.tag) && Array.isArray(snap.nodes),
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const scope = scopedNodeSet(snap, byId)
      const byParent = new Map()
      for (const n of snap.nodes) {
        if (!inScope(n, scope) || n.hidden || n.parentId === null) continue
        if (n.frame.width < 180 || n.frame.height < 28 || n.frame.height > 90) continue
        if (!byParent.has(n.parentId)) byParent.set(n.parentId, [])
        byParent.get(n.parentId).push(n)
      }
      const out = []
      for (const sibs of byParent.values()) {
        if (sibs.length < 2) continue
        const rows = sibs.map((row) => {
          const texts = ownDescendantTexts(row, snap, byId)
          if (!texts.length) return null
          const t = texts[0]
          const hasLeadingIcon = (row.childIds || []).some((cid) => {
            const c = byId.get(cid)
            return c && !c.hidden && c.kind !== 'Text' && c.frame.width > 0 && c.frame.x + c.frame.width <= t.frame.x + 1
          })
          return { row, textX: t.frame.x - row.frame.x, hasLeadingIcon }
        }).filter(Boolean)

        for (let i = 0; i < rows.length; i++) {
          for (let j = i + 1; j < rows.length; j++) {
            const a = rows[i]
            const b = rows[j]
            if (Math.abs(a.row.frame.x - b.row.frame.x) > 1) continue
            if (Math.abs(a.row.frame.width - b.row.frame.width) > Math.max(a.row.frame.width, b.row.frame.width) * 0.1) continue
            const diff = b.textX - a.textX
            // 一行有前导槽位、另一行没有，导致文字起点横移超过 2pt（且小于 80pt 排除完全不同布局）
            if (a.hasLeadingIcon !== b.hasLeadingIcon && Math.abs(diff) > 2 && Math.abs(diff) < 80) {
              out.push({
                dedupeKey: `${snap.scenarioId || ''}|icon-slot|${a.row.id}|${b.row.id}`,
                message: `同组对齐的两行中一行有前导图标/装饰、另一行没有，导致文字左起点横移了 ${round1(Math.abs(diff))}pt（可选 icon/badge 槽位未保留固定宽度，label 被推动）。`,
                evidence: { rowAOffset: round1(a.textX), rowBOffset: round1(b.textX), diffPt: round1(diff) },
                fix: { suggestion: '给可选前导图标保留固定尺寸占位槽（如无图标时渲染等宽透明占位或固定 w-* 槽位容器），保证所有行 label 起点一致。' },
              })
            }
          }
        }
      }
      return out
    },
  },
}

function round1(v) { return Math.round(v * 10) / 10 }
function round2(v) { return Math.round(v * 100) / 100 }
