import { contrastRatio, parseRgba, toHexRgba } from '../../domain/color.mjs'
import { rectsEqual } from '../../domain/geometry.mjs'
import {
  nodeMap, outerInteractiveRoots, effectiveTouchRect, viewportOf, isVisibleInViewport,
  effectiveBackgroundFor, effectiveTextColorAlpha, ownDescendantTexts, walkAx, INTERACTIVE_ROLES, inScope, scopedNodeSet,
} from './snapshot-utils.mjs'

function nodeSummary(n) {
  return {
    viewId: n.id,
    testID: n.viewProps?.testID || null,
    role: n.viewProps?.role || null,
    text: n.text ? String(n.text).slice(0, 40) : null,
    frame: n.frame,
  }
}

/** 单快照规则：在 initial / sample 等非 Tab 步骤检查，避免重复计数。 */
export const SINGLE_SNAPSHOT_PROBE_RULES = {
  'design/mobile-touch-targets': (snap, policy) => {
    const platform = snap.platform || 'ios'
    if (platform !== 'ios' && platform !== 'android') return []
    const min = policy.touchTargetPt?.[platform] || (platform === 'ios' ? 44 : 48)
    const byId = nodeMap(snap)
    const vp = viewportOf(snap)
    const findings = []
    for (const root of outerInteractiveRoots(snap, byId)) {
      if (!isVisibleInViewport(root, vp)) continue
      const eff = effectiveTouchRect(root)
      if (eff.width >= min && eff.height >= min) continue
      findings.push({
        dedupeKey: `${snap.scenarioId || snap.scenarioKey || ''}|touch|${root.id}`,
        node: nodeSummary(root),
        message: `${platform === 'ios' ? 'iOS' : 'Android'} 触摸目标不足 ${min}×${min}pt：有效触摸区域为 ${round1(eff.width)}×${round1(eff.height)}pt（绘制框 ${round1(root.frame.width)}×${round1(root.frame.height)}${root.viewProps.hitSlop && hasHs(root.viewProps.hitSlop) ? '，含 hitSlop 外扩仍不足' : '，未设置 hitSlop 扩展'}）。`,
        evidence: { platform, minPt: min, drawFrame: root.frame, hitSlop: root.viewProps.hitSlop, effectiveFrame: eff },
        fix: { suggestion: `增大控件最小高度/宽度到 ≥${min}pt，或用 hitSlop={{ top: ..., bottom: ..., left: ..., right: ... }} 扩展触摸热区到 ≥${min}pt（热区不可被邻居遮挡）。` },
      })
    }
    return findings
  },

  'design/a11y-ax-role-name-and-events': (snap) => {
    const byId = nodeMap(snap)
    const findings = []
    const seenKeys = new Set()

    // 1) 权威 AX 树检查：交互 role 必须有非空名称
    const axNodes = walkAx(snap.ax)
    for (const a of axNodes) {
      const role = String(a.role || '').toLowerCase()
      if (!INTERACTIVE_ROLES.has(role)) continue
      if (String(a.name || '').trim() !== '') continue
      const k = `ax|${role}|${JSON.stringify(a.value || '')}`
      if (seenKeys.has(k)) continue
      seenKeys.add(k)
      findings.push({
        dedupeKey: `${snap.scenarioId || ''}|axname|${k}|${findings.length}`,
        node: { role, testID: null, frame: null },
        message: `无障碍树中存在 role="${role}" 的控件但无障碍名称为空（屏幕阅读器只会读出「${role}」而不知道它是什么操作）。若是纯图标控件请补 accessibilityLabel。`,
        evidence: { axRole: role, name: a.name, checkedState: a.checked },
        fix: { suggestion: '给控件传 accessibilityLabel="具体动作名称"，或确认内部可读文字未被裁剪/隐藏。' },
      })
    }

    // 2) trace 交互根检查：带按压事件的交互根及祖先链均无 role/label → 读屏不可见
    const vpSize = viewportOf(snap)
    for (const root of outerInteractiveRoots(snap, byId)) {
      if (!root.hasEvents) continue
      if (root.viewProps?.role) continue
      // 节点自身已有 accessibilityLabel（如 nsh/base Input 原生框 label 在 viewProps.label，role 由引擎内部管理）则并非匿名不可见
      if (root.viewProps?.label && String(root.viewProps.label).trim()) continue
      // 原生输入框 kind=Input 是真实文本输入控件，不是手搭假按钮
      if (root.kind === 'Input') continue
      // 全屏导航容器（如 NavStack 滑动手势返回）带触摸手势事件但不承担按钮语义
      if (root.frame.width >= vpSize.width * 0.95 && root.frame.height >= vpSize.height * 0.9) continue // 有语义 role 的交给 AX 名称检查
      // 若祖先带 role 或 accessibilityLabel（如 Button 内部包装 View），由外层承担语义，跳过
      let p = root.parentId
      let coveredByAccessibleAncestor = false
      while (p !== null && byId.has(p)) {
        const pn = byId.get(p)
        if (pn.viewProps?.role || (pn.viewProps?.label && pn.viewProps.label.trim())) { coveredByAccessibleAncestor = true; break }
        p = pn.parentId
      }
      if (coveredByAccessibleAncestor) continue
      findings.push({
        dedupeKey: `${snap.scenarioId || ''}|invisible-press|${root.id}`,
        node: nodeSummary(root),
        message: '检测到响应按压事件的原生视图（EventMask 非零），但它及外层祖先都没有无障碍 role 或标签：无障碍树不会收录它，读屏用户完全不知道这里能点。',
        evidence: { eventsMask: 'non-zero', role: root.viewProps?.role, label: root.viewProps?.label, frame: root.frame },
        fix: { suggestion: '改用 nsh/base Button / ui Button 承载点击；不要只用 <View onPress>。' },
      })
    }
    return findings
  },

  'design/unstyled-base-parts': (snap) => {
    const byId = nodeMap(snap)
    const scopeSet = scopedNodeSet(snap, byId)
    const findings = []
    const partRoles = new Set(['switch', 'checkbox', 'radio', 'slider'])
    for (const n of snap.nodes) {
      if (!inScope(n, scopeSet) || n.hidden) continue
      const role = n.viewProps?.role
      if (!partRoles.has(role)) continue
      if (n.frame.width < 4 || n.frame.height < 4) {
        findings.push({
          dedupeKey: `${snap.scenarioId || ''}|unstyled|${n.id}`,
          node: nodeSummary(n),
          message: `${role} 组件在原生树中的布局尺寸只有 ${round1(n.frame.width)}×${round1(n.frame.height)}pt（接近零高/零宽，肉眼几乎不可见，但普通文本断言仍可能通过）。请为它的部件设置尺寸与外观样式（如 trackClass/thumbClass/indicatorClass）。`,
          evidence: { role, rootFrame: n.frame, reason: 'zero-size' },
          fix: { suggestion: role === 'switch' ? '传 trackClass 与 thumbClass（如 trackClass="w-11 rounded-full bg-muted checked:bg-primary" thumbClass="size-5 rounded-full bg-background"）。' : `为该 ${role} 部件/指示器传入 indicatorClass（如 "size-5 rounded border border-border checked:bg-primary"）并核对包装高度。` },
        })
        continue
      }
      // 根尺寸非零（可能由文字 label 撑开）时，检查是否有真正绘制的非文本部件框
      let nonTextDescCount = 0
      let paintedPartCount = 0
      for (const cid of collectDescIds(n.id, byId)) {
        const d = byId.get(cid)
        if (!d || d.hidden || d.kind === 'Text') continue
        // 非文本结构节点都计入分母（含 0×0 未画出来的 track）；只有可见非零且画了填充/边框的计入分子
        nonTextDescCount++
        if (d.frame.width <= 1 || d.frame.height <= 1) continue
        const bg = d.style?.backgroundColor ? parseRgba(d.style.backgroundColor) : null
        const hasFill = bg && bg.a > 0.05
        const hasBorder = Array.isArray(d.style?.borderWidths) && d.style.borderWidths.some((w) => w > 0)
        if (hasFill || hasBorder) paintedPartCount++
      }
      // 仅当存在非文本结构节点或明确非文本控件时判 paintedPartCount==0；slider 用原生自绘或自定义 thumb 特殊豁免交由手动
      if (role !== 'slider' && nonTextDescCount > 0 && paintedPartCount === 0) {
        findings.push({
          dedupeKey: `${snap.scenarioId || ''}|unstyled-paint|${n.id}`,
          node: nodeSummary(n),
          message: `${role} 有内部结构节点（${nonTextDescCount} 个非文本框）但没有任何部件绘制背景色或边框——外观部件可能未设置样式（完全透明）。`,
          evidence: { role, nonTextDescCount, rootFrame: n.frame },
          fix: { suggestion: '检查部件 class（trackClass/thumbClass/indicatorClass）是否写了可见背景色 token 与尺寸。' },
        })
      }
    }
    return findings
  },

  'design/font-per-screen-scale-and-min12': (snap, policy) => {
    if (snap.tag === 'tab') return []
    const byId = nodeMap(snap)
    const scopeSet = scopedNodeSet(snap, byId)
    const fontScale = snap.fontScale || 1
    const minPt = policy.minBodyPt || 12
    const findings = []
    const sizes = new Set()
    const weights = new Set()
    let tinyReported = 0

    for (const n of snap.nodes) {
      if (!inScope(n, scopeSet) || n.hidden || n.kind !== 'Text') continue
      if (!n.text || !n.text.trim() || n.frame.width <= 0 || n.frame.height <= 0) continue
      const span = snap.spanByText ? snap.spanByText[n.text] : null
      if (!span || typeof span.fontSize !== 'number') continue
      const basePt = span.fontSize / fontScale
      sizes.add(Math.round(basePt))
      weights.add(Math.round(span.fontWeight || 400))
      if (basePt < minPt && tinyReported < 10) {
        tinyReported++
        findings.push({
          dedupeKey: `${snap.scenarioId || ''}|minfont|${n.id}`,
          node: nodeSummary(n),
          message: `文字「${String(n.text).slice(0, 24)}」基准字号约 ${round1(basePt)}pt，小于完成检查清单规定的阅读文字不小于 ${minPt}pt（实测 fontSize ${span.fontSize}pt，fontScale=${fontScale}）。`,
          evidence: { basePt, measuredFontSize: span.fontSize, fontScale },
        })
      }
    }
    const maxSizes = policy.maxFontSizesPerScreen || 4
    const maxWeights = policy.maxFontWeightsPerScreen || 2
    if (snap.tag !== 'sample' && (sizes.size > maxSizes || weights.size > maxWeights)) {
      findings.push({
        dedupeKey: `${snap.scenarioId || ''}|typescale-count`,
        message: `屏幕字号/字重档数偏多：字号 ${sizes.size} 档（${[...sizes].sort((a, b) => a - b).join('/')}pt，建议 ≤${maxSizes}），字重 ${weights.size} 档（${[...weights].sort((a, b) => a - b).join('/')}，建议 ≤${maxWeights}）。`,
        evidence: { fontSizes: [...sizes].sort((a, b) => a - b), fontWeights: [...weights].sort((a, b) => a - b), maxSizes, maxWeights },
      })
    }
    return findings
  },

  'design/text-contrast-minimum': (snap, policy) => {
    if (snap.tag === 'tab') return []
    const byId = nodeMap(snap)
    const scopeSet = scopedNodeSet(snap, byId)
    const vp = viewportOf(snap)
    const fontScale = snap.fontScale || 1
    const th = policy.contrast || { normalText: 4.5, largeText: 3.0 }
    const fallbackBg = pickFallbackBg(snap)
    const findings = []
    let skipped = 0

    for (const n of snap.nodes) {
      if (!inScope(n, scopeSet) || n.hidden || n.kind !== 'Text') continue
      if (!n.text || !n.text.trim() || n.frame.width <= 0 || n.frame.height <= 0) continue
      if (!isVisibleInViewport(n, vp)) continue
      const span = snap.spanByText ? snap.spanByText[n.text] : null
      if (!span || !span.color) continue
      const { bg, skipReason, bgHex } = effectiveBackgroundFor(n, byId, fallbackBg)
      if (skipReason) { skipped++; continue }
      const alphaFactor = effectiveTextColorAlpha(n, byId)
      const fgC = parseRgba(span.color)
      if (!fgC) continue
      const fgEffective = { ...fgC, a: fgC.a * alphaFactor }
      const ratio = contrastRatio(fgEffective, bg)
      if (ratio === null) continue
      const basePt = span.fontSize / fontScale
      const isLarge = basePt >= 24 || (basePt >= 18.66 && (span.fontWeight || 400) >= 700)
      const threshold = isLarge ? th.largeText : th.normalText
      if (ratio + 0.005 < threshold) {
        findings.push({
          dedupeKey: `${snap.scenarioId || ''}|contrast|${n.id}`,
          node: nodeSummary(n),
          message: `文字「${String(n.text).slice(0, 24)}」在 ${snap.colorScheme || '当前'} 主题下对比度为 ${round2(ratio)}:1，低于 ${threshold}:1（${isLarge ? '大字' : '常规文字'}）。前景 ${toHexRgba(fgEffective)}，合成背景 ${bgHex}。`,
          evidence: { ratio: round2(ratio), threshold, colorScheme: snap.colorScheme, foreground: toHexRgba(fgEffective), background: bgHex, baseFontPt: round1(basePt) },
          fix: { suggestion: '改用对比度达标的语义 token 组合（如 muted 文字用 text-muted-foreground 确认在其背景上 ≥4.5），不要靠降低文字透明度制造弱化感。' },
        })
      }
    }
    snap.__contrastSkipped = skipped // 写入内存对象由编排器读取统计，不参与 JSON
    return findings
  },

  'design/i18n-adapt-fontscale-rtl-contrast-matrix': (snap) => {
    if (snap.tag === 'tab') return []
    const byId = nodeMap(snap)
    const vp = viewportOf(snap)
    const findings = []
    for (const root of outerInteractiveRoots(snap, byId)) {
      if (root.hidden || root.frame.width <= 0 || root.frame.height <= 0) continue
      // 只对常见控件尺寸做溢出判定（超大卡片容器不套按钮规则）
      if (root.frame.height > 240 || root.frame.width > 900) continue
      const texts = ownDescendantTexts(root, snap, byId)
      for (const t of texts) {
        const overLeft = (root.frame.x - t.frame.x)
        const overTop = (root.frame.y - t.frame.y)
        const overRight = (t.frame.x + t.frame.width) - (root.frame.x + root.frame.width)
        const overBottom = (t.frame.y + t.frame.height) - (root.frame.y + root.frame.height)
        const maxOver = Math.max(overLeft, overTop, overRight, overBottom)
        if (maxOver > 2) {
          findings.push({
            dedupeKey: `${snap.scenarioId || ''}|overflow|${root.id}|${t.id}`,
            node: nodeSummary(root),
            message: `交互控件内的文字「${String(t.text).slice(0, 20)}」超出了控件边界（超出 ${round1(maxOver)}pt）：控件框 ${round1(root.frame.width)}×${round1(root.frame.height)}pt，文字框 ${round1(t.frame.width)}×${round1(t.frame.height)}pt${snap.fontScale && snap.fontScale !== 1 ? `（fontScale=${snap.fontScale} 放大后溢出）` : ''}。文字框位置 ${JSON.stringify(t.frame)} 超出控件 ${JSON.stringify(root.frame)}（如改了固定高度 h-* 导致放大换行溢出，应改用 min-h-* 与内边距让控件随文字增高）。`,
            evidence: { fontScale: snap.fontScale || 1, controlFrame: root.frame, textFrame: t.frame, maxOverflowPt: round1(maxOver), overflowPx: { left: round1(overLeft), top: round1(overTop), right: round1(overRight), bottom: round1(overBottom) }, clippedFlag: false },
          })
          break // 同一控件只报一次最严重的溢出（maxOver 记录的是这条文本，取首条命中即可）
        }
      }
    }
    return findings
  },

  'design/hover-no-layout-shift-and-real-diff': (snap) => {
    const h = snap.hoverInfo
    if (!h || !h.tested) return []
    const changed = !rectsEqual(h.before, h.after, 0.5)
    if (h.layoutsDelta === 0 && !changed) return []
    return [{
      dedupeKey: `${snap.scenarioId || ''}|hover-layout`,
      message: `桌面 hover 触发了布局变化：重布局增量 ${h.layoutsDelta}，按钮框从 ${JSON.stringify(h.before)} 变为 ${JSON.stringify(h.after)}。指南要求 Hover 不改变尺寸/padding/布局、不挤动邻居（应改背景底色而非尺寸类）。`,
      evidence: h,
    }]
  },
}

/** 序列规则：按场景聚合 Tab 序列快照判焦点环可见性。 */
export function evaluateSequenceProbeRules(snapshotsByScenario, policy) {
  const out = []
  for (const [scenarioKey, snaps] of snapshotsByScenario) {
    const tabSteps = snaps.filter((s) => s.tag === 'tab').sort((a, b) => (a.tabStep || 0) - (b.tabStep || 0))
    if (tabSteps.length === 0) continue
    const baseline = snaps.find((s) => s.tag === 'initial') || null
    // 按时间顺序排列 [baseline, tab1, tab2, ...]，从第 1 次 Tab 起逐步与上一步比较
    const seq = baseline ? [baseline, ...tabSteps] : tabSteps
    let prevById = new Map(seq[0].nodes.map((n) => [n.id, n]))
    let unfocusedSteps = 0
    const missedSteps = []
    let focusableOutlineSeen = false

    for (let i = baseline ? 1 : 0; i < seq.length; i++) {
      const s = seq[i]
      const curById = new Map(s.nodes.map((n) => [n.id, n]))
      // 1) 当前是否有节点带外描边（outline.width > 0）
      const outlineNodes = s.nodes.filter((n) => !n.hidden && (n.style?.outlineWidth || 0) > 0)
      if (outlineNodes.length) focusableOutlineSeen = true
      // 2) 这一步 ViewStyle 更新批里是否有节点产生可见样式变化（如 focus: 背景/边框改变）
      const updatedChanged = (s.updatedStyleIds || []).some((id) => {
        const prev = prevById.get(id)
        const cur = curById.get(id)
        if (!cur || cur.hidden) return false
        if (!prev) return Boolean(cur.style?.backgroundColor)
        return prev.style?.backgroundColor !== cur.style?.backgroundColor || (cur.style?.borderColor !== prev.style?.borderColor && (cur.style?.borderWidths || []).some((w) => w > 0)) || JSON.stringify(prev.style?.borderWidths) !== JSON.stringify(cur.style?.borderWidths)
      })
      if (outlineNodes.length === 0 && !updatedChanged) {
        unfocusedSteps++
        if (missedSteps.length < 12) missedSteps.push(s.tabStep || i)
      }
      prevById = curById
    }

    // 只有屏幕确实在 Tab 移动焦点（序列非全静止）或存在可交互控件时判定
    const axInteractive = countAxInteractive(tabSteps[0].ax)
    if (unfocusedSteps > 0 && (focusableOutlineSeen || axInteractive > 0)) {
      out.push({
        scenarioKey,
        finding: {
          dedupeKey: `focus-visible|${scenarioKey}`,
          message: `桌面键盘 Tab 探针执行了 ${tabSteps.length} 次 Tab，其中 ${unfocusedSteps} 次没有任何可见焦点环/焦点样式变化（step: ${missedSteps.join(', ')}${unfocusedSteps > missedSteps.length ? '…' : ''}）。硬性无障碍要求键盘焦点始终可见（focus-visible: 焦点环）。`,
          evidence: { scenarioKey, tabPresses: tabSteps.length, unfocusedSteps, missedSteps, axInteractiveCount: axInteractive },
          fix: { suggestion: '给可聚焦 ui 控件统一加上 focus-visible: 焦点环样式（如 focus-visible:outline-2 focus-visible:outline-ring 或 ring 类），并用组件样例测试复测。' },
        },
      })
    }
  }
  return out
}

function countAxInteractive(ax) {
  return walkAx(ax).filter((a) => INTERACTIVE_ROLES.has(String(a.role || '').toLowerCase())).length
}

function pickFallbackBg(snap) {
  const scheme = snap.colorScheme === 'dark' ? 'dark' : 'light'
  const tokBg = snap.tokens?.colors?.background?.[scheme]
  if (tokBg) return tokBg
  return scheme === 'dark' ? '#181818ff' : '#ffffffff'
}

function collectDescIds(rootId, byId) {
  const out = []
  const walk = (id) => {
    const n = byId.get(id)
    if (!n) return
    for (const c of n.childIds) { out.push(c); walk(c) }
  }
  walk(rootId)
  return out
}

function hasHs(hs) {
  return (hs.top || 0) + (hs.bottom || 0) + (hs.left || 0) + (hs.right || 0) > 0
}

function round1(v) { return Math.round(v * 10) / 10 }
function round2(v) { return Math.round(v * 100) / 100 }
