/**
 * 颜色解析与 WCAG 对比度计算（纯函数）。
 * NSH 的 spanStyle/viewStyle 返回 "#rrggbbaa"；trace ViewStyle 的 Color(u32) 是 0xRRGGBBAA 大端打包整数。
 */

export function parseRgba(input) {
  if (input === null || input === undefined) return null
  if (typeof input === 'object') {
    if (typeof input.r === 'number' && typeof input.g === 'number' && typeof input.b === 'number') {
      // 通道 r/g/b 统一约定 0..255，a 为 0..1（若误传 0..255 的 alpha 则折算）
      const a = input.a === undefined ? 1 : input.a
      return clampRgba(input.r, input.g, input.b, a > 1 ? a / 255 : a)
    }
    if (typeof input.h === 'number' && typeof input.l === 'number') {
      return hslaToRgba(input.h, input.s || 0, input.l, input.a === undefined ? 1 : input.a)
    }
    return null
  }
  if (typeof input !== 'string') return null
  const s = input.trim()

  const colorU32 = s.match(/^Color\((\d+)\)$/)
  if (colorU32) {
    const n = Number(colorU32[1]) >>> 0
    return { r: (n >>> 24) & 255, g: (n >>> 16) & 255, b: (n >>> 8) & 255, a: (n & 255) / 255 }
  }

  if (s.startsWith('#')) {
    const h = s.slice(1)
    if (/^[0-9a-fA-F]{3}$/.test(h)) {
      return { r: parseInt(h[0] + h[0], 16), g: parseInt(h[1] + h[1], 16), b: parseInt(h[2] + h[2], 16), a: 1 }
    }
    if (/^[0-9a-fA-F]{4}$/.test(h)) {
      return { r: parseInt(h[0] + h[0], 16), g: parseInt(h[1] + h[1], 16), b: parseInt(h[2] + h[2], 16), a: parseInt(h[3] + h[3], 16) / 255 }
    }
    if (/^[0-9a-fA-F]{6}$/.test(h)) {
      return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 }
    }
    if (/^[0-9a-fA-F]{8}$/.test(h)) {
      return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: parseInt(h.slice(6, 8), 16) / 255 }
    }
    return null
  }

  const fn = s.match(/^(rgba?|hsla?)\((.*)\)$/i)
  if (fn) {
    const kind = fn[1].toLowerCase()
    const inner = fn[2].trim()
    const parts = inner.includes(',') ? inner.split(',').map((p) => p.trim()) : inner.replace(/\s*\/\s*/, ' ').split(/\s+/)
    if (kind.startsWith('rgb') && parts.length >= 3) {
      const ch = parts.slice(0, 3).map((p) => (p.endsWith('%') ? (parseFloat(p) / 100) * 255 : parseFloat(p)))
      if (ch.some(Number.isNaN)) return null
      let a = 1
      if (parts[3] !== undefined) a = parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])
      return clampRgba(ch[0], ch[1], ch[2], a)
    }
    if (kind.startsWith('hsl') && parts.length >= 3) {
      // CSS hsl() 色相恒为角度（如 hsl(120, ...)，即使写 1 也是 1deg）；trace Hsla 的小数角度在下面单独分支处理
      const hDeg = parseFloat(parts[0].replace(/deg$/i, ''))
      const sat = parseFloat(parts[1].replace(/%$/, '')) / 100
      const l = parseFloat(parts[2].replace(/%$/, '')) / 100
      const a = parts[3] !== undefined ? (parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])) : 1
      if ([hDeg, sat, l, a].some(Number.isNaN)) return null
      return hslaToRgba(hDeg / 360, sat, l, a)
    }
  }

  // 解析 trace 里的 Hsla { h: 0.0, s: 0.0, l: 0.5, a: 1.0 }
  const hslaTrace = s.match(/Hsla\s*\{\s*h:\s*([\d.eE+-]+),\s*s:\s*([\d.eE+-]+),\s*l:\s*([\d.eE+-]+),\s*a:\s*([\d.eE+-]+)\s*\}/)
  if (hslaTrace) {
    return hslaToRgba(Number(hslaTrace[1]), Number(hslaTrace[2]), Number(hslaTrace[3]), Number(hslaTrace[4]))
  }

  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
  return null
}

export function toHexRgba(c) {
  const to2 = (n) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0')
  return `#${to2(c.r)}${to2(c.g)}${to2(c.b)}${to2(Math.max(0, Math.min(1, c.a)) * 255)}`
}

/** 源颜色 source 叠在目标颜色 backdrop 上（标准 alpha 合成），返回不透明或半透明合成结果。 */
export function compositeOver(source, backdrop) {
  const a = source.a + backdrop.a * (1 - source.a)
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 }
  return {
    r: (source.r * source.a + backdrop.r * backdrop.a * (1 - source.a)) / a,
    g: (source.g * source.a + backdrop.g * backdrop.a * (1 - source.a)) / a,
    b: (source.b * source.a + backdrop.b * backdrop.a * (1 - source.a)) / a,
    a,
  }
}

export function relativeLuminance(color) {
  const f = (v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * f(color.r) + 0.7152 * f(color.g) + 0.0722 * f(color.b)
}

/** 计算两个颜色对比度：foreground 若半透明会先叠到 background 上；background 若非不透明默认补白底。 */
export function contrastRatio(foregroundInput, backgroundInput) {
  const fg0 = parseRgba(foregroundInput)
  const bg0 = parseRgba(backgroundInput)
  if (!fg0 || !bg0) return null
  const bg = bg0.a >= 1 ? bg0 : compositeOver(bg0, { r: 255, g: 255, b: 255, a: 1 })
  const fg = fg0.a >= 1 ? fg0 : compositeOver(fg0, bg)
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function clampRgba(r, g, b, a) {
  const c = (v) => Math.max(0, Math.min(255, v))
  return { r: c(r), g: c(g), b: c(b), a: Math.max(0, Math.min(1, a)) }
}

function hslaToRgba(h, s, l, a) {
  h = ((h % 1) + 1) % 1
  s = Math.max(0, Math.min(1, s))
  l = Math.max(0, Math.min(1, l))
  if (s === 0) {
    const v = l * 255
    return { r: v, g: v, b: v, a }
  }
  const hue2rgb = (p, q, t) => {
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return { r: hue2rgb(p, q, h + 1 / 3) * 255, g: hue2rgb(p, q, h) * 255, b: hue2rgb(p, q, h - 1 / 3) * 255, a }
}
