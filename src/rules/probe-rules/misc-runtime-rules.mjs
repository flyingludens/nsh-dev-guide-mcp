import { parseRgba } from '../../domain/color.mjs'
import { intersectionArea } from '../../domain/geometry.mjs'
import {
  nodeMap, ancestorsOf, scopedNodeSet, inScope, isVisibleInViewport,
  outerInteractiveRoots, ownDescendantTexts, walkAx, INTERACTIVE_ROLES,
} from './snapshot-utils.mjs'
import { viewportOf } from './snapshot-utils.mjs'

const BASE_TAGS = ['initial', 'custom', 'sample']

function nodeSummary(n) {
  return { viewId: n.id, testID: n.viewProps?.testID || null, role: n.viewProps?.role || null, text: n.text ? String(n.text).slice(0, 30) : null, frame: n.frame }
}

function cjkCount(str) {
  const m = String(str || '').match(/[\u3400-\u9fff]/g)
  return m ? m.length : 0
}

function isChromatic(c, minSpread = 45) {
  if (!c || c.a < 0.2) return false
  return Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) >= minSpread
}

function hasScrollAncestor(n, byId) {
  for (const a of ancestorsOf(n, byId)) {
    if (a.kind === 'Scroll') return true
  }
  return false
}

function median(nums) {
  if (!nums.length) return 0
  const s = nums.slice().sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** 9 条基于布局/文本/样式测量的补充运行期规则。 */
export const MISC_RUNTIME_DESCRIPTORS = {
  'code/scroll-owner-insets-content-padding': {
    applicable: (snap) => BASE_TAGS.includes(snap.tag) && Array.isArray(snap.nodes) && snap.nodes.some((n) => n.kind === 'Scroll'),
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const scope = scopedNodeSet(snap, byId)
      const out = []
      for (const n of snap.nodes) {
        if (!inScope(n, scope) || n.hidden || n.kind !== 'Scroll') continue
        let outer = null
        for (const a of ancestorsOf(n, byId)) {
          if (scope && !scope.has(a.id)) break
          if (a.kind === 'Modal') break
          if (a.kind === 'Scroll') { outer = a; break }
        }
        if (!outer) continue
        // 内层明显与外层同宽（纵向套纵向同宽区域），排除小块横向轮播横滚条（高度远小于外层宽度的横排条可另行处理，此处仅报内层高度也 ≥80 的可滚动区）
        const sameWidth = n.frame.width >= outer.frame.width * 0.5
        if (!sameWidth || n.frame.height < 40) continue
        out.push({
          dedupeKey: `${snap.scenarioId || ''}|nested-scroll|${outer.id}|${n.id}`,
          node: nodeSummary(n),
          message: `滚动归属重叠：外层 Scroll（${round1(outer.frame.width)}×${round1(outer.frame.height)}）内部又嵌套了内层 Scroll（${round1(n.frame.width)}×${round1(n.frame.height)}），同作用域多滚动归属者会导致手势抢事件、滚动位置与惯性互相干扰。`,
          evidence: { outerScrollId: outer.id, innerScrollId: n.id, outerFrame: outer.frame, innerFrame: n.frame },
          fix: { suggestion: '每个可滚动区域只设一个 Scroll/List 归属者：把内层拆成普通 View 交给外层滚动，或使用原生 Tab/分栏隔离滚动作用域。' },
        })
      }
      return out
    },
  },

  'design/mobile-body-size-and-navigation': {
    applicable: (snap) => (snap.platform === 'ios' || snap.platform === 'android') && BASE_TAGS.includes(snap.tag),
    evaluate: (snap, policy) => {
      const byId = nodeMap(snap)
      const scope = scopedNodeSet(snap, byId)
      const fontScale = snap.fontScale || 1
      const minBody = policy.mobileBodyMinPt || 16
      const out = []
      for (const n of snap.nodes) {
        if (!inScope(n, scope) || n.hidden || n.kind !== 'Text' || !n.text || n.frame.height <= 0) continue
        if (cjkCount(n.text) < 20 && String(n.text).length < 45) continue
        if (ancestorsOf(n, byId).some((a) => a.viewProps?.role === 'button')) continue
        const span = snap.spanByText?.[n.text]
        if (!span || typeof span.fontSize !== 'number') continue
        const basePt = span.fontSize / fontScale
        if (basePt < minBody - 0.5) {
          out.push({
            dedupeKey: `${snap.scenarioId || ''}|mobile-body-size|${n.id}`,
            node: nodeSummary(n),
            message: `移动端长正文「${String(n.text).slice(0, 24)}…」实测基准字号 ${round1(basePt)}pt（fontSize ${round1(span.fontSize)} / fontScale ${fontScale}），低于建议的正文阅读字号 ${minBody}pt，长段落读起来费力。`,
            evidence: { measuredFontSize: span.fontSize, basePt: round1(basePt), fontScale, minBody },
            fix: { suggestion: '移动端正文使用 text-base（16pt）语义字号；辅助说明文字才用 text-sm，避免整段正文小于 16pt。' },
          })
        }
      }
      return out
    },
  },

  'design/font-ui-vs-mono-and-tracking': {
    applicable: (snap) => BASE_TAGS.includes(snap.tag) && Boolean(snap.spanByText),
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const scope = scopedNodeSet(snap, byId)
      const out = []
      for (const n of snap.nodes) {
        if (!inScope(n, scope) || n.hidden || n.kind !== 'Text' || !n.text || n.frame.width <= 0) continue
        const span = snap.spanByText?.[n.text]
        if (!span || span.__err) continue
        const cjk = cjkCount(n.text)
        const family = String(span.fontFamily || '')
        if (cjk >= 20 && /mono/i.test(family)) {
          out.push({
            dedupeKey: `${snap.scenarioId || ''}|mono-cjk-body|${n.id}`,
            node: nodeSummary(n),
            message: `中文长正文「${String(n.text).slice(0, 20)}…」使用了等宽字体（fontFamily=${family}），中文阅读界面正文应使用 UI 正文字体，等宽字体留给代码/数字场景。`,
            evidence: { fontFamily: family, cjkChars: cjk },
            fix: { suggestion: '移除正文上的 font-mono，改用默认 UI 字体；等宽仅用于代码片段、哈希、时间戳或数字对齐。' },
          })
        } else if (cjk >= 8 && typeof span.letterSpacing === 'number' && span.letterSpacing >= 1.2) {
          out.push({
            dedupeKey: `${snap.scenarioId || ''}|cjk-tracking|${n.id}`,
            node: nodeSummary(n),
            message: `含 ${cjk} 个汉字的文字「${String(n.text).slice(0, 18)}」实测字距 letterSpacing=${round2(span.letterSpacing)}pt（偏大），中文方块字加宽字距（如 tracking-widest）会破坏连读与词组边界。`,
            evidence: { letterSpacing: round2(span.letterSpacing), cjkChars: cjk, fontSize: span.fontSize },
            fix: { suggestion: '中文文本不要套 tracking-widest/wider，字距保持默认（tracking-normal）或极小正值。' },
          })
        }
      }
      return out
    },
  },

  'design/color-status-and-badge-scarcity': {
    applicable: (snap) => BASE_TAGS.includes(snap.tag) && Array.isArray(snap.nodes),
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const scope = scopedNodeSet(snap, byId)
      const badges = []
      for (const n of snap.nodes) {
        if (!inScope(n, scope) || n.hidden) continue
        const { width: w, height: h } = n.frame
        if (w < 28 || w > 140 || h < 16 || h > 32) continue
        const r = n.style?.borderRadius || 0
        if (r < h * 0.35) continue
        const c = parseRgba(n.style?.backgroundColor)
        if (!isChromatic(c, 50) || c.a < 0.4) continue
        badges.push({ id: n.id, bg: n.style.backgroundColor, frame: n.frame })
      }
      if (badges.length < 8) return []
      return [{
        dedupeKey: `${snap.scenarioId || ''}|badge-scarcity|${badges.length >= 12 ? 'many' : 'mid'}`,
        message: `同屏出现 ${badges.length} 个高饱和彩色胶囊形标签/徽章（背景色互有饱和度但数量过多），颜色强调被稀释成噪点，用户反而看不出哪个状态重要。`,
        evidence: { colorfulBadgeCount: badges.length, threshold: 8, samples: badges.slice(0, 6) },
        fix: { suggestion: '普通标签改用中性 muted/secondary 色或描边，仅把饱和彩色留给真正需要警示/强调的关键状态。' },
      }]
    },
  },

  'design/flex1-min-shrink-and-main-view': {
    applicable: (snap) => BASE_TAGS.includes(snap.tag) && Array.isArray(snap.nodes) && viewportOf(snap).width <= 360,
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const scope = scopedNodeSet(snap, byId)
      const vp = viewportOf(snap)
      const out = []
      for (const n of snap.nodes) {
        if (!inScope(n, scope) || n.hidden || n.frame.width <= 8) continue
        if (n.kind !== 'Text' && !isVisibleInteractive(n)) continue
        if (n.frame.x < -1) continue // 横向偏移滚动的左侧忽略
        const rightOver = n.frame.x + n.frame.width - (vp.width)
        if (rightOver <= 2) continue
        if (hasScrollAncestor(n, byId)) continue
        out.push({
          dedupeKey: `${snap.scenarioId || ''}|flex-min-shrink|${n.id}`,
          node: nodeSummary(n),
          message: `在 ${round1(vp.width)}pt 窄视口下内容右缘超出屏幕右边界 ${round1(rightOver)}pt（${n.kind === 'Text' ? '文本' : '控件'}框宽 ${round1(n.frame.width)}pt，左缘 x=${round1(n.frame.x)}，且不在可横向滚动容器内），疑似 flex 子项缺少 min-w-0/flex-1 收缩。`,
          evidence: { viewportWidth: vp.width, frame: n.frame, rightOverflowPt: round1(rightOver) },
          fix: { suggestion: '给 flex 行内需要收缩的子容器加 min-w-0 flex-1，文本配合 truncate，不要用固定 w-* 硬撑宽度。' },
        })
        if (out.length >= 5) break
      }
      return out
    },
  },

  'design/desktop-compact-density': {
    applicable: (snap) => (snap.platform === 'macos' || snap.platform === 'web') && snap.tag === 'initial' && Array.isArray(snap.nodes) && viewportOf(snap).width >= 900,
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const roots = outerInteractiveRoots(snap, byId).filter((n) => n.frame.width >= 24 && n.frame.height >= 10 && n.frame.height <= 120)
      if (roots.length < 4) return []
      const heights = roots.map((r) => r.frame.height)
      const med = median(heights)
      if (med <= 44) return []
      return [{
        dedupeKey: `${snap.scenarioId || ''}|desktop-density|${Math.round(med)}`,
        message: `桌面宽屏（${round1(viewportOf(snap).width)}pt）下 ${roots.length} 个交互控件的高度中位数为 ${round1(med)}pt（>44pt 触屏密度），桌面鼠标指针场景通常采用更紧凑的 24–40pt 控件高度以在一屏内放下更多内容。`,
        evidence: { controlCount: roots.length, medianHeightPt: round1(med), heights: heights.slice(0, 20).map(round1) },
        fix: { suggestion: '桌面尺寸档（size="sm" 或紧凑变体）使用 h-8/h-9 等紧凑高度，保留触屏端的大触控热区。' },
      }]
    },
  },

  'design/color-not-only-cue': {
    applicable: (snap) => BASE_TAGS.includes(snap.tag) && Array.isArray(snap.nodes),
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const scope = scopedNodeSet(snap, byId)
      const out = []
      for (const n of snap.nodes) {
        if (!inScope(n, scope) || n.hidden || n.parentId === null) continue
        const { width: w, height: h } = n.frame
        if (w < 4 || w > 16 || h < 4 || h > 16 || Math.abs(w - h) > 1.5) continue
        if ((n.style?.borderRadius || 0) < w * 0.4) continue
        const c = parseRgba(n.style?.backgroundColor)
        if (!isChromatic(c, 60) || c.a < 0.7) continue
        const by = byId.get(n.parentId)
        if (!by) continue
        // 父容器子树内既没有文字说明，也没有图标类节点/可访问标签解释 → 纯靠颜色圆点
        const parentTexts = ownDescendantTexts(by, snap, byId)
        if (parentTexts.length > 0) continue
        if (by.viewProps?.label || by.viewProps?.role === 'img' || by.viewProps?.role === 'image') continue
        const hasImageKind = (by.childIds || []).some((cid) => byId.get(cid)?.kind === 'Image')
        if (hasImageKind) continue
        out.push({
          dedupeKey: `${snap.scenarioId || ''}|color-only-dot|${by.id}|${n.id}`,
          message: `一颗 ${round1(w)}×${round1(h)}pt 的彩色圆点独立承担状态表达，所在分组内没有任何文字、图标标签或无障碍名称辅助解释它的含义（仅靠颜色区分状态对色觉障碍用户不可读）。`,
          evidence: { dotColor: n.style.backgroundColor, dotSize: [round1(w), round1(h)], parentId: by.id },
          fix: { suggestion: '在状态点旁补充状态文字（如“在线/离线”“失败/成功”）或明确的图标形状与 accessibilityLabel。' },
        })
        if (out.length >= 4) break
      }
      return out
    },
  },

  'design/surface-elevation-and-radius-family': {
    applicable: (snap) => snap.tag === 'initial' && Array.isArray(snap.nodes) && Boolean(snap.viewport),
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const scope = scopedNodeSet(snap, byId)
      const vp = viewportOf(snap)
      const radii = []
      let elevatedPlain = 0
      for (const n of snap.nodes) {
        if (!inScope(n, scope) || n.hidden) continue
        const { width: w, height: h } = n.frame
        if (w < 140 || h < 60 || w > vp.width * 0.95 || h > vp.height * 0.6) continue
        if (n.style?.glassEffect) continue
        const c = parseRgba(n.style?.backgroundColor)
        if (!c || c.a < 0.3) continue
        const r = n.style?.borderRadius || 0
        if (r < 4) continue
        if (n.viewProps?.role && INTERACTIVE_ROLES.has(n.viewProps.role)) continue
        radii.push(Math.round(r * 10) / 10)
        if ((n.style?.elevation || 0) > 0) elevatedPlain++
      }
      const uniq = [...new Set(radii)].sort((a, b) => a - b)
      const out = []
      if (uniq.length >= 4 && uniq[uniq.length - 1] - uniq[0] >= 10) {
        out.push({
          dedupeKey: `${snap.scenarioId || ''}|surface-radius-family|${uniq.join('-')}`,
          message: `同屏非交互内容容器出现 ${uniq.length} 档不同圆角（${uniq.join('/')}pt），圆角家族不统一会让界面缺少系统感（通常同类卡片共用 1–2 档圆角）。`,
          evidence: { radii: uniq, cardSampleCount: radii.length },
          fix: { suggestion: '统一同层级卡片圆角到主题 radius token 家族（如卡片统一 rounded-xl / rounded-2xl）。' },
        })
      }
      if (elevatedPlain >= 6) {
        out.push({
          dedupeKey: `${snap.scenarioId || ''}|surface-elevation|${elevatedPlain}`,
          message: `同屏有 ${elevatedPlain} 个非交互内容容器都带了投影 elevation，基础表面过度依赖阴影堆叠层级。`,
          evidence: { elevatedPlainCount: elevatedPlain },
          fix: { suggestion: '基础分组卡片优先用背景色层级（bg-card / bg-muted）和 1pt 描边区分，阴影留给浮层/弹窗。' },
        })
      }
      return out
    },
  },

  'design/icon-button-square-and-name': {
    applicable: (snap) => BASE_TAGS.includes(snap.tag) && Array.isArray(snap.nodes) && snap.nodes.some((n) => !n.hidden && n.viewProps?.role === 'button'),
    evaluate: (snap) => {
      const byId = nodeMap(snap)
      const out = []
      for (const n of outerInteractiveRoots(snap, byId)) {
        if (String(n.viewProps?.role || '').toLowerCase() !== 'button') continue
        const texts = ownDescendantTexts(n, snap, byId)
        if (texts.length > 0) continue // 有可见文字的按钮不套纯图标按钮正方形规则
        const { width: w, height: h } = n.frame
        if (w <= 0 || h <= 0) continue
        const ratio = Math.min(w, h) / Math.max(w, h)
        if (ratio < 0.6 && Math.abs(w - h) >= 8) {
          out.push({
            dedupeKey: `${snap.scenarioId || ''}|icon-btn-square|${n.id}`,
            node: nodeSummary(n),
            message: `无文字纯图标按钮外框为 ${round1(w)}×${round1(h)}pt（长宽比 ${round2(ratio)}，明显非正方形），图标按钮的热区应接近正方形，否则视觉重心或点击命中区域失衡。`,
            evidence: { frame: n.frame, aspectRatio: round2(ratio) },
            fix: { suggestion: '给图标按钮设置一致的方形尺寸类（如 size-9 / size-10 或 min-w-* 与 min-h-* 相等），图标居中。' },
          })
        }
      }
      return out
    },
  },
}

function isVisibleInteractive(n) {
  return Boolean(n.hasEvents || (n.viewProps?.role && INTERACTIVE_ROLES.has(n.viewProps.role)))
}

function round1(v) { return Math.round(v * 10) / 10 }
function round2(v) { return Math.round(v * 100) / 100 }
