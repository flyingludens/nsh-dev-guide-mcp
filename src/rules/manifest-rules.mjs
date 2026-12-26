import { ts, walkSyncBody } from '../static/ts-parse.mjs'

/** 纯函数：解析 theme 对象结构，返回未同时定义 light/dark 的自定义颜色角色列表。 */
export function inspectThemeLightDark(themeObj) {
  if (!themeObj || typeof themeObj !== 'object') return []
  const issues = []

  // 形态 A：theme.json 的 cssVars.light / cssVars.dark（Tailwind v4 @theme 风格）
  if (themeObj.cssVars && typeof themeObj.cssVars === 'object') {
    const light = themeObj.cssVars.light || {}
    const dark = themeObj.cssVars.dark || {}
    for (const [key, val] of Object.entries(light)) {
      if (!key.startsWith('--')) continue
      const valStr = typeof val === 'string' ? val.trim() : ''
      const looksColor = /^#|^rgb|^hsl/.test(valStr)
      if (looksColor && !(key in dark)) {
        issues.push({ token: key, missing: 'dark', source: 'cssVars' })
      }
    }
    for (const [key, val] of Object.entries(dark)) {
      if (!key.startsWith('--')) continue
      const valStr = typeof val === 'string' ? val.trim() : ''
      const looksColor = /^#|^rgb|^hsl/.test(valStr)
      if (looksColor && !(key in light)) {
        issues.push({ token: key, missing: 'light', source: 'cssVars' })
      }
    }
  }

  // 形态 B：tailwind 扩展 { colors: { up: "#..." | { light, dark } | { 500: "#..." } } }
  if (themeObj.colors && typeof themeObj.colors === 'object') {
    for (const [role, value] of Object.entries(themeObj.colors)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        if (('light' in value || 'dark' in value) && !('500' in value)) {
          if (!('light' in value)) issues.push({ token: role, missing: 'light', source: 'tailwind.colors' })
          if (!('dark' in value)) issues.push({ token: role, missing: 'dark', source: 'tailwind.colors' })
        }
      }
    }
  }
  return issues
}

/** 纯函数：把 nsh.json 的 theme / tailwind 主题配置解析为 token 检查输入。 */
export function collectThemeConfigs(nshJson, themeFileContent) {
  const inputs = []
  if (themeFileContent) {
    try { inputs.push({ label: 'themeFile', obj: JSON.parse(themeFileContent) }) } catch { /* 非 JSON 的 TS 主题文件走 AST 简单提取或跳过 */ }
  }
  if (nshJson && typeof nshJson.tailwind === 'object' && nshJson.tailwind) {
    inputs.push({ label: 'nsh.json tailwind', obj: { colors: nshJson.tailwind.colors || {} } })
  }
  return inputs
}

/** 纯函数：检查 fetch("https://...") 字面量域名是否声明在 capabilities.network.hosts 中。 */
export function checkCapabilityHostCoverage(nshJson, fetchHosts) {
  const hosts = nshJson?.capabilities?.network?.hosts
  if (!Array.isArray(hosts)) return [] // 未配置 network.hosts 时由运行时或沙箱文档决定，不一刀切报（沙箱默认拒绝可视为行为本身）
  const patterns = hosts.map((h) => String(h).trim().toLowerCase()).filter(Boolean)
  const matchHost = (host) => {
    const h = host.toLowerCase()
    for (const p of patterns) {
      if (p === h || p === `*`) return true
      if (p.startsWith('*.') && (h.endsWith(p.slice(1)) || h === p.slice(2))) return true
      // 带 scheme 的配置容错
      const cleanP = p.replace(/^https?:\/\//, '')
      if (cleanP === h) return true
    }
    return false
  }
  return fetchHosts.filter((item) => !matchHost(item.host))
}

export function extractFetchLiteralHosts(units, localHostAllow = ['localhost', '127.0.0.1', '::1', '10.0.2.2']) {
  const found = []
  for (const u of units) {
    if (u.lang !== 'tsx') continue
    for (const st of collectAll(u.parsed.sf, (n) => ts.isCallExpression(n))) {
      const expr = st.expression
      const isFetch = (ts.isIdentifier(expr) && expr.text === 'fetch') || (ts.isPropertyAccessExpression(expr) && expr.name.text === 'fetch' && expr.expression.getText() === 'globalThis')
      if (!isFetch || !st.arguments.length) continue
      const arg = st.arguments[0]
      if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
        try {
          const url = new URL(arg.text)
          const host = url.hostname.toLowerCase()
          if (url.protocol !== 'http:' && url.protocol !== 'https:') continue
          if (localHostAllow.includes(host)) continue
          found.push({ host, url: arg.text, unit: u, node: arg })
        } catch { /* 非完整 URL 模板忽略 */ }
      }
    }
  }
  return found
}

/**
 * 纯函数：检查 DESIGN.md 的动效清单表格（9 类变化、工具/token、减少动态效果、非全淡入）。
 * 返回 { exists, ok, issues: [{ message, kind }], parsedRows }。
 */
export function inspectMotionInventory(markdownText) {
  if (!markdownText || typeof markdownText !== 'string') {
    return { exists: false, ok: false, issues: [{ kind: 'missing-file', message: '缺少 DESIGN.md（或配置的动效清单文档），动效清单（必做）未提供。' }], parsedRows: 0 }
  }
  // 按标题切分小节，找包含「动效清单」或「Motion」相关的小节（或全局含表格的小节）
  const lines = markdownText.split(/\r?\n/)
  const tableRows = []
  let currentHeader = ''
  for (const line of lines) {
    if (line.startsWith('#')) { currentHeader = line.replace(/^#+\s*/, '').trim(); continue }
    if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
      const cells = line.trim().slice(1, -1).split('|').map((c) => c.trim())
      if (cells.every((c) => /^[-:\s]+$/.test(c))) continue // 分隔行
      tableRows.push({ header: currentHeader, cells })
    }
  }

  const issues = []
  // 9 类变化关键词组（允许「无」声明，只要表格或条目覆盖或声明对应维度）
  const categories = [
    { name: '按下/hover', re: /按下|hover|按压/i },
    { name: '图标或标签变化', re: /图标|标签|glyph|label/i },
    { name: '选中移动', re: /选中|selected|tab/i },
    { name: '到达/离开内容', re: /到达|离开|入场|退场|消息|行|enter|exit/i },
    { name: '浮层开关', re: /菜单|弹层|浮层|对话框|menu|dialog|popover|sheet/i },
    { name: '布局改变', re: /布局|侧栏|layout/i },
    { name: '拖动松手', re: /拖动|松手|手势|drag|swipe|spring/i },
    { name: '加载进度', re: /加载|进度|骨架|loading|skeleton/i },
    { name: '实时内容', re: /实时|流式|连续|播放|录音|live|stream/i },
  ]
  const fullText = lines.join('\n')
  const coveredCats = categories.filter((c) => c.re.test(fullText)).map((c) => c.name)
  if (coveredCats.length < categories.length) {
    const missing = categories.filter((c) => !coveredCats.includes(c.name)).map((c) => c.name)
    issues.push({ kind: 'incomplete-categories', message: `动效清单未覆盖以下变化类别的说明（可标「无」但须写明）：${missing.join('、')}` })
  }

  // 全淡入检测：存在非表头数据行，且所有数据行的动效描述列都只提「淡入/fade/hover 变色」
  const dataRows = tableRows.filter((r) => r.cells.length >= 2 && !/^(变化|change)$/i.test(r.cells[0]))
  if (dataRows.length > 0) {
    const allFade = dataRows.every((r) => r.cells.slice(1).join(' ').match(/^(无.*|[^，。;]*?(淡入|fade|hover 变色|hover变色)[^，。;]*?)$/i))
    if (allFade) {
      issues.push({ kind: 'all-fade', message: '动效清单每一行都只是「淡入 / hover 变色」，设计指南明确这不构成完成。' })
    }
  } else if (tableRows.length === 0) {
    issues.push({ kind: 'no-table', message: '动效清单小节没有找到可解析的 Markdown 表格（每行：变化 | 工具与 token | 减少动态效果）。' })
  }

  // 减少动态效果说明检查
  if (!/减少动态|reducedMotion|reduced motion|motion-reduce|reduceMotion/i.test(fullText)) {
    issues.push({ kind: 'missing-reduce-note', message: '动效清单未说明各动效在「减少动态效果」（reducedMotion）下的行为。' })
  }

  return { exists: true, ok: issues.length === 0, issues, parsedRows: dataRows.length || tableRows.length, coveredCategories: coveredCats.length }
}

function collectAll(node, pred) {
  const out = []
  const visit = (n) => {
    if (pred(n)) out.push(n)
    ts.forEachChild(n, visit)
  }
  visit(node)
  return out
}

export const manifestRules = {
  'code/capabilities-hosts-and-denial-handling': (units, project) => {
    if (!project.nshJson) return []
    const fetchItems = extractFetchLiteralHosts(units, project.policy.localHostAllow || [])
    const bad = checkCapabilityHostCoverage(project.nshJson, fetchItems)
    return bad.map((b) => ({
      ruleId: 'code/capabilities-hosts-and-denial-handling',
      message: `代码里 fetch 请求了外部域名 \`${b.host}\`，但 nsh.json 的 capabilities.network.hosts 未声明它，真机/宿主下会被权限拒绝。`,
      location: b.unit.loc(b.node),
      evidence: { host: b.host, url: b.url, declaredHosts: project.nshJson.capabilities?.network?.hosts },
      fix: { suggestion: `在 nsh.json 的 capabilities.network.hosts 中加入 "${b.host}"，并在网络失败时按错误 code 处理。` },
    }))
  },
}
