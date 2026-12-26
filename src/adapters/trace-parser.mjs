import { toHexRgba, parseRgba } from '../domain/color.mjs'

/**
 * 将 nsh test --trace 输出解析成有序事件流：
 * { type: 'batch', label, items } —— 一个 `── step: N items` 挂载批次；
 * { type: 'audit', record } —— 测试脚本 console.log("__AUDIT__" + JSON.stringify(...)) 打出的观测记录；
 * { type: 'stderr-warn', line } —— 引擎运行时 warn；
 * { type: 'test-fail', line } / { type: 'log', line }。
 * 解析基于 nsh 0.11.0 真实 trace 样本（tests/fixtures/traces/*.txt）单测。
 */
export function parseTraceStream(rawText) {
  const lines = String(rawText || '').replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)
  const out = []
  let curBatch = null

  const closeBatch = () => {
    if (curBatch) {
      if (curBatch.items.length > 0) out.push(curBatch)
      curBatch = null
    }
  }

  for (const line of lines) {
    // 挂载项在真实 trace 中以 3 个空格缩进（如 "   Create { ... }"）
    if (curBatch && line.startsWith('   ')) {
      const item = parseMountItem(line.trim())
      if (item) curBatch.items.push(item)
      continue
    }

    closeBatch()

    if (line.startsWith('── ')) {
      const m = line.match(/^── (.*): (\d+) items\s*$/)
      if (m) {
        curBatch = { type: 'batch', label: m[1], expectedItems: Number(m[2]), items: [] }
      }
      continue
    }
    if (line.startsWith('__AUDIT__')) {
      try {
        out.push({ type: 'audit', record: JSON.parse(line.slice('__AUDIT__'.length)) })
      } catch (e) {
        out.push({ type: 'parse-error', message: `__AUDIT__ 行 JSON 解析失败：${e.message}` })
      }
      continue
    }
    if (line.startsWith('__AUDIT_ERR__')) {
      try {
        out.push({ type: 'audit-error', record: JSON.parse(line.slice('__AUDIT_ERR__'.length)) })
      } catch { /* 忽略损坏错误行 */ }
      continue
    }
    if (line.startsWith('warn ')) {
      out.push({ type: 'runtime-warn', line })
      continue
    }
    if (line.startsWith('✗ ')) {
      out.push({ type: 'test-fail', line: line.slice(2).trim() })
    }
  }
  closeBatch()
  return out
}

function parseMountItem(s) {
  if (s.startsWith('Create ')) {
    const m = s.match(/^Create \{ id: (\d+), kind: (\w+) \}$/)
    return m ? { type: 'create', id: Number(m[1]), kind: m[2] } : { type: 'unknown', raw: s }
  }
  if (s.startsWith('Insert ')) {
    const m = s.match(/^Insert \{ parent: (\d+), child: (\d+), before: (None|Some\(\d+\)) \}$/)
    if (!m) return { type: 'unknown', raw: s }
    const before = m[3] === 'None' ? null : Number(m[3].slice(5, -1))
    return { type: 'insert', parent: Number(m[1]), child: Number(m[2]), before }
  }
  if (s.startsWith('Remove ')) {
    const m = s.match(/^Remove \{ id: (\d+) \}$/)
    return m ? { type: 'remove', id: Number(m[1]) } : { type: 'unknown', raw: s }
  }
  if (s.startsWith('Delete ')) {
    const m = s.match(/^Delete \{ id: (\d+) \}$/)
    return m ? { type: 'delete', id: Number(m[1]) } : { type: 'unknown', raw: s }
  }
  if (s.startsWith('Frame ')) {
    const m = s.match(/^Frame \{ id: (\d+), x: (-?[\d.]+), y: (-?[\d.]+), w: (-?[\d.]+), h: (-?[\d.]+) \}$/)
    return m ? { type: 'frame', id: Number(m[1]), x: Number(m[2]), y: Number(m[3]), w: Number(m[4]), h: Number(m[5]) } : { type: 'unknown', raw: s }
  }
  if (s.startsWith('Events ')) {
    const m = s.match(/^Events \{ id: (\d+), events: EventMask\(\[([^\]]*)\]\) \}$/)
    if (!m) return { type: 'unknown', raw: s }
    const words = m[2].split(',').map((x) => x.trim()).filter(Boolean).map(Number)
    return { type: 'events', id: Number(m[1]), mask: words, hasEvents: words.some((w) => w !== 0) }
  }
  if (s.startsWith('ViewStyle ')) {
    return parseViewStyleLine(s)
  }
  if (s.startsWith('ViewProps ')) {
    return parseViewPropsLine(s)
  }
  if (s.startsWith('Text ')) {
    const m = s.match(/^Text \{ id: (\d+), text: (.*), content: (-?[\d.]+)x(-?[\d.]+) @ (-?[\d.]+),(-?[\d.]+) \}$/)
    if (!m) return { type: 'unknown', raw: s }
    return { type: 'text', id: Number(m[1]), text: unescapeRustQuoted(m[2]), contentW: Number(m[3]), contentH: Number(m[4]) }
  }
  if (s.startsWith('Command ') && s.includes('Tokens(')) {
    return { type: 'tokens', tokens: parseTokensLine(s) }
  }
  // TrackStates、LayoutDirection 等无需改树的 item 返回 null 跳过（不当 unknown 噪声）
  if (/^(TrackStates|LayoutDirection|Measure|Command)\b/.test(s)) return null
  return { type: 'unknown', raw: s }
}

function numPt(s) {
  return s === undefined ? 0 : Number(s)
}

function parseCornerToken(tok) {
  // None 或 Some(8pt) 或 Some(8.5pt)
  if (!tok || tok === 'None') return 0
  const m = tok.match(/^Some\((-?[\d.]+)pt\)$/)
  return m ? Number(m[1]) : 0
}

function parseViewStyleLine(s) {
  const idM = s.match(/^ViewStyle \{ id: (\d+), style: /)
  if (!idM) return { type: 'unknown', raw: s }
  const id = Number(idM[1])
  const bgM = s.match(/background_color: (Color\(\d+\)|None)/)
  const bgColor = bgM && bgM[1].startsWith('Color') ? toHexRgba(parseRgba(bgM[1])) : null

  const brM = s.match(/border_radius: (-?[\d.]+)pt/)
  const cornersM = s.match(/corner_radius: Corners \{ top_left: ([^,]+), top_right: ([^,]+), bottom_right: ([^,]+), bottom_left: ([^}]+) \}/)
  const cornerRadii = cornersM
    ? [parseCornerToken(cornersM[1]), parseCornerToken(cornersM[2]), parseCornerToken(cornersM[3]), parseCornerToken(cornersM[4])]
    : (brM ? [Number(brM[1]), Number(brM[1]), Number(brM[1]), Number(brM[1])] : null)

  const bwM = s.match(/borders: Borders \{ widths: Edges \{ top: (-?[\d.]+)pt, right: (-?[\d.]+)pt, bottom: (-?[\d.]+)pt, left: (-?[\d.]+)pt \}/)
  const borderWidths = bwM ? [numPt(bwM[1]), numPt(bwM[2]), numPt(bwM[3]), numPt(bwM[4])] : null
  const bcM = s.match(/colors: \[(?:Color\((\d+)\)|\w+)/)
  const borderColor = bcM && bcM[1] !== undefined ? toHexRgba(parseRgba(`Color(${bcM[1]})`)) : null

  const opM = s.match(/, opacity: ([\d.]+),/)
  const ohM = s.match(/, overflow_hidden: (true|false),/)
  const glassM = s.match(/, glass_effect: (\w+|None),/)
  const glassIntM = s.match(/, glass_interactive: (true|false),/)
  const effM = s.match(/, effects: (None|Some\(.*?\)), (?:blend_mode|mix)/)
  const outlM = s.match(/outline: Outline \{ width: (-?[\d.]+)pt, color: Color\((\d+)\), style: \w+, offset: (-?[\d.]+)pt \}/)
  const curM = s.match(/, cursor: (\w+),/)
  const transM = s.match(/transition: (None|Some\(Transition \{[^}]*?duration: ([\d.]+))/)
  const hidM = s.match(/, hidden: (true|false), cursor:/)
  const ccM = s.match(/, continuous_corners: (true|false),/)
  const bmM = s.match(/, backdrop_material: (\w+|None),/)
  const elevM = s.match(/, elevation: (-?[\d.]+)pt,/)

  return {
    type: 'style',
    id,
    style: {
      backgroundColor: bgColor,
      continuousCorners: ccM ? ccM[1] === 'true' : false,
      backdropMaterial: bmM && bmM[1] !== 'None' ? bmM[1] : null,
      elevation: elevM ? Number(elevM[1]) : 0,
      borderRadius: brM ? Number(brM[1]) : 0,
      cornerRadii: cornerRadii && cornerRadii.some((r) => r !== 0) ? cornerRadii : (brM && Number(brM[1]) > 0 ? cornerRadii : null),
      borderWidths,
      borderColor,
      opacity: opM ? Number(opM[1]) : 1,
      overflowHidden: ohM ? ohM[1] === 'true' : false,
      glassEffect: glassM && glassM[1] !== 'None' ? glassM[1] : null,
      glassInteractive: glassIntM ? glassIntM[1] === 'true' : false,
      hasBackdropEffects: effM ? effM[1] !== 'None' : false,
      outlineWidth: outlM ? Number(outlM[1]) : 0,
      outlineColor: outlM ? toHexRgba(parseRgba(`Color(${outlM[2]})`)) : null,
      outlineOffset: outlM ? Number(outlM[3]) : 0,
      cursor: curM ? curM[1] : 'Auto',
      transitionDurationMs: transM && transM[1] !== 'None' ? Number(transM[2]) : null,
      styleHidden: hidM ? hidM[1] === 'true' : false,
    },
  }
}

function parseViewPropsLine(s) {
  const idM = s.match(/^ViewProps \{ id: (\d+), props: /)
  if (!idM) return { type: 'unknown', raw: s }
  const id = Number(idM[1])
  const hsM = s.match(/hit_slop: Edges \{ top: (-?[\d.]+)pt, right: (-?[\d.]+)pt, bottom: (-?[\d.]+)pt, left: (-?[\d.]+)pt \}/)
  const hitSlop = hsM ? { top: Number(hsM[1]), right: Number(hsM[2]), bottom: Number(hsM[3]), left: Number(hsM[4]) } : { top: 0, right: 0, bottom: 0, left: 0 }
  const peM = s.match(/pointer_events: (\w+)/)

  // 定位 accessibility 与 test_id（用稳定尾部字段定界，避免字符串内容含逗号干扰）
  const accStart = s.indexOf('accessibility: Accessibility {')
  const accEnd = s.indexOf('}, value:', accStart)
  const accStr = accStart !== -1 ? s.slice(accStart, accEnd !== -1 ? accEnd + 1 : undefined) : ''
  const labelM = accStr.match(/label: (Some\("(?:\\.|[^"\\])*"\)|None)/)
  const roleM = accStr.match(/, role: (\w+|None),/)
  const stM = accStr.match(/state: AccessibilityState \{([^}]*)\}/)
  const stStr = stM ? stM[1] : ''
  const disabled = /disabled: true/.test(stStr)
  const selected = /selected: true/.test(stStr)
  const busy = /busy: true/.test(stStr)
  const checkedM = stStr.match(/checked: (None|Some\(True\)|Some\(False\)|Some\(Mixed\))/)
  const checked = !checkedM || checkedM[1] === 'None' ? undefined : checkedM[1].includes('True') ? true : checkedM[1].includes('False') ? false : 'mixed'
  const expandedM = stStr.match(/expanded: (None|Some\(True\)|Some\(False\))/)
  const expanded = !expandedM || expandedM[1] === 'None' ? undefined : expandedM[1].includes('True')

  let testID = null
  const tidM = s.match(/test_id: (Some\("(?:\\.|[^"\\])*"\)|None), native_id:/)
  if (tidM && tidM[1].startsWith('Some(')) {
    testID = unescapeRustQuoted(tidM[1].slice(5, -1))
  }

  return {
    type: 'props',
    id,
    viewProps: {
      hitSlop,
      pointerEvents: peM ? peM[1] : 'Auto',
      role: roleM && roleM[1] !== 'None' ? roleM[1].toLowerCase() : null,
      label: labelM && labelM[1].startsWith('Some(') ? unescapeRustQuoted(labelM[1].slice(5, -1)) : null,
      disabled,
      selected,
      busy,
      checked,
      expanded,
      testID,
    },
  }
}

function unescapeRustQuoted(quoted) {
  const raw = String(quoted)
  const inner = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw
  // Rust Debug 字符串转义大体兼容 JSON，把 \u{...} 转成 \uXXXX 以便 JSON.parse
  try {
    const normalized = raw.replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => '\\u' + hex.padStart(4, '0'))
    return JSON.parse(normalized)
  } catch {
    return inner.replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\')
  }
}

function parseTokensLine(s) {
  const out = { numbers: {}, colors: {} }
  const numIdx = s.indexOf('numbers: {')
  if (numIdx !== -1) {
    const end = s.indexOf('}', numIdx)
    const sub = s.slice(numIdx, end + 1)
    for (const m of sub.matchAll(/"([^"]+)"\s*:\s*(-?[\d.]+)/g)) out.numbers[m[1]] = Number(m[2])
  }
  // 提取 "name": AdaptiveColor { light: Hsla {...}, dark: Hsla {...} }
  const colRe = /"([^"]+)"\s*:\s*AdaptiveColor\s*\{\s*light:\s*(Hsla \{[^}]*\}|Color\(\d+\)|[^,]+),\s*dark:\s*(Hsla \{[^}]*\}|Color\(\d+\)|[^}]+)\s*\}/g
  for (const m of s.matchAll(colRe)) {
    const l = parseRgba(m[2])
    const d = parseRgba(m[3])
    out.colors[m[1]] = {
      ...(l ? { light: toHexRgba(l) } : {}),
      ...(d ? { dark: toHexRgba(d) } : {}),
    }
  }
  return out
}
