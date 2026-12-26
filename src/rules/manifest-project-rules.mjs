// NSH 0.11.0 默认主题精确色值（从真机 --trace 的 Tokens 命令提取，见 tests/fixtures/traces/poc-trace.txt）
export const NSH_DEFAULT_THEME_COLORS = {
  background: { light: '#ffffffff', dark: '#0a0a0aff' },
  foreground: { light: '#0a0a0aff', dark: '#fafafaff' },
  card: { light: '#ffffffff', dark: '#171717ff' },
  'card-foreground': { light: '#0a0a0aff', dark: '#fafafaff' },
  popover: { light: '#ffffffff', dark: '#171717ff' },
  'popover-foreground': { light: '#0a0a0aff', dark: '#fafafaff' },
  muted: { light: '#f5f5f5ff', dark: '#262626ff' },
  'muted-foreground': { light: '#737373ff', dark: '#a1a1a1ff' },
  primary: { light: '#171717ff', dark: '#e5e5e5ff' },
  'primary-foreground': { light: '#fafafaff', dark: '#171717ff' },
  secondary: { light: '#f5f5f5ff', dark: '#262626ff' },
  'secondary-foreground': { light: '#171717ff', dark: '#fafafaff' },
  accent: { light: '#f5f5f5ff', dark: '#262626ff' },
  'accent-foreground': { light: '#171717ff', dark: '#fafafaff' },
  destructive: { light: '#e7000bff', dark: '#ff6467ff' },
  border: { light: '#e5e5e5ff', dark: '#ffffff1a' },
}

/** 合并默认色板与项目自定义主题色（themeJsonObjects 与 nsh.json tailwind.colors 覆盖默认值），返回 { name: { light, dark } }。 */
export function resolveProjectColorTable(project) {
  const table = JSON.parse(JSON.stringify(NSH_DEFAULT_THEME_COLORS))
  const applyColors = (colorsObj) => {
    if (!colorsObj || typeof colorsObj !== 'object') return
    for (const [name, val] of Object.entries(colorsObj)) {
      if (typeof val === 'string') {
        table[name] = { light: val, dark: val }
      } else if (val && typeof val === 'object') {
        if (val.light || val.dark) {
          table[name] = { ...(table[name] || {}), ...(val.light ? { light: val.light } : {}), ...(val.dark ? { dark: val.dark } : {}) }
        } else if (val[500]) {
          table[name] = { light: val[500], dark: val[500] }
        }
      }
    }
  }
  if (project.nshJson?.tailwind?.colors) applyColors(project.nshJson.tailwind.colors)
  for (const entry of project.themeJsonObjects || []) {
    const obj = entry.obj
    if (!obj) continue
    if (obj.cssVars?.light) {
      const l = {}
      for (const [k, v] of Object.entries(obj.cssVars.light)) if (k.startsWith('--') && typeof v === 'string') l[k.slice(2)] = v
      applyColors(Object.fromEntries(Object.entries(l).map(([k, v]) => [k, { ...(table[k] || {}), light: v }])))
    }
    if (obj.cssVars?.dark) {
      const d = {}
      for (const [k, v] of Object.entries(obj.cssVars.dark)) if (k.startsWith('--') && typeof v === 'string') d[k.slice(2)] = v
      applyColors(Object.fromEntries(Object.entries(d).map(([k, v]) => [k, { ...(table[k] || {}), dark: v }])))
    }
    if (obj.colors) applyColors(obj.colors)
  }
  return table
}

/** 规范化颜色值比较（支持 #hex3/#hex6 展开成小写 #rrggbb 六位；带透明度的不直接比防误判）。 */
function normalizeHex(v) {
  if (typeof v !== 'string') return null
  const s = v.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(s)) return s
  if (/^#[0-9a-f]{8}$/.test(s)) return s.slice(0, 7) // 前 6 位 RGB 比较（同色不同 alpha 不判死相同，除默认色 ff）
  if (/^#[0-9a-f]{3}$/.test(s)) return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]
  return null
}

export const manifestProjectRules = {
  'design/theme-before-screens': (units, project) => {
    if (project.isSingleSnippet) return { findings: [], applicable: false, reason: '单片段/草稿静态预检没有完整项目目录上下文，不判设计系统前置；在项目级 audit_project / audit-static 中会执行' }
    const relFiles = project.relFiles || units.map((u) => u.relPath)
    const hasPages = relFiles.some((p) => /(^|\/)(pages|screens)\//.test(p) && /\.(tsx|jsx)$/.test(p))
    if (!hasPages) return { findings: [], applicable: false, reason: '项目尚未出现 pages/ 或 screens/ 功能页文件（未超过脚手架单屏阶段）' }

    const uiDirs = project.uiDirs || ['ui', 'src/ui']
    const hasUiComponentFiles = relFiles.some((p) => uiDirs.some((d) => p.startsWith(d + '/')) && /\.(tsx|jsx)$/.test(p) && !p.endsWith('index.tsx'))
    const hasThemeColors = (project.themeJsonObjects || []).length > 0 || Boolean(project.nshJson?.tailwind?.colors) || project.nshJson?.theme

    const missing = []
    if (!hasUiComponentFiles) missing.push('ui 层组件模块')
    if (!hasThemeColors) missing.push('显式主题 token 文件（nsh.json theme / tailwind colors）')

    if (!missing.length) return { findings: [], applicable: true }
    return {
      findings: [{
        ruleId: 'design/theme-before-screens',
        message: `项目已经出现功能页面目录（pages/ 或 screens/），但缺少 ${missing.join(' 与 ')}。指南要求先建立语义 token 与 ui 组件层，再组合功能页，避免各页裸搭样式。`,
        location: {},
        locationKind: 'project',
        evidence: { missing },
        fix: { suggestion: '在 theme 文件定义 light/dark 语义色，在 ui/（或 src/ui/）封装 Button/Input/Switch 等核心控件后再写 pages/。' },
      }],
      applicable: true,
    }
  },

  'design/ui-layer-location': (units, project) => {
    if (project.isSingleSnippet) return { findings: [], applicable: false, reason: '需要项目目录结构上下文' }
    const relFiles = project.relFiles || units.map((u) => u.relPath)
    const findings = []
    // 1) 目录名叫 ui-components / design-system 却不在标准 uiDirs
    const nonStd = relFiles.filter((p) => /(^|\/)(ui-components|styled-ui)\//.test(p) && /\.(tsx|jsx)$/.test(p))
    for (const p of nonStd.slice(0, 5)) {
      findings.push({
        ruleId: 'design/ui-layer-location',
        message: `风格化组件放在非约定目录 ${p.split('/')[0]}/（指南约定 TSX 为 ui/ 或 src/ui/）。`,
        location: { file: p, line: 1, column: 1 },
        evidence: { path: p },
      })
    }
    // 2) ui/ 目录里放 utils.ts / helpers.tsx 等非组件文件
    for (const p of relFiles) {
      if ((p.startsWith('ui/') || p.startsWith('src/ui/')) && /\/(utils|helpers|misc)\.(ts|tsx)$/.test(p)) {
        findings.push({
          ruleId: 'design/ui-layer-location',
          message: `ui 目录包含通用工具杂项文件 ${p}；指南建议 ui 目录按组件/组件家族组织，纯工具函数放所属模块。`,
          location: { file: p, line: 1, column: 1 },
          severity: 'info',
        })
      }
    }
    return { findings, applicable: true }
  },

  'design/ui-showcase-page': (units, project) => {
    if (project.isSingleSnippet) return { findings: [], applicable: false, reason: '需要项目页面文件列表' }
    const relFiles = project.relFiles || units.map((u) => u.relPath)
    const explicitGallery = relFiles.filter((p) => /(gallery|showcase|ui-demo|component-gallery)/i.test(p) && /\.(tsx|jsx)$/.test(p))
    if (explicitGallery.length || project.policy.galleryEntry) {
      return { findings: [], applicable: true, foundGallery: explicitGallery[0] || project.policy.galleryEntry }
    }
    // 检查是否有同时渲染 ≥4 个来自 ui/ 组件的 tsx 页（如开发调试页）
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const uiImports = u.imports.filter((im) => /(^|\/)ui(\/|$)/.test(im.specifier)).reduce((acc, im) => acc + im.names.length, 0)
      if (uiImports >= 4) return { findings: [], applicable: true, foundGallery: u.relPath }
    }
    return {
      applicable: true,
      findings: [{
        ruleId: 'design/ui-showcase-page',
        message: '项目中未找到展示 ui 组件全部 variant/size/状态的 gallery 或调试页（命名含 gallery/showcase 或集中渲染多个 ui 组件的页面）。指南行 56 建议保留此页面在浅/深主题下评审组件家族一致性。',
        location: {},
        locationKind: 'project',
        evidence: { searchedFiles: relFiles.length },
        fix: { suggestion: '建一个 dev 用 Gallery.tsx 展示核心 ui 控件的变体与尺寸矩阵，或用 audit_component_samples 自动生成并跑样例矩阵。' },
      }],
    }
  },

  'design/hover-token-contrast-not-colliding': (units, project) => {
    const findings = []
    const colorTable = resolveProjectColorTable(project)
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      if (u.roleHint === 'theme') continue
      const byIdEls = []
      for (const m of u.text.matchAll(/<([A-Z][A-Za-z0-9]*)\b[^>]*?class=(?:"([^"]*)"|\{`([^`]*)`\}|\{["']([^"']+)["']\})/g)) {
        byIdEls.push({ tag: m[1], cls: m[2] || m[3] || m[4] || '', index: m.index })
      }
      for (const el of byIdEls) {
        const tokens = el.cls.split(/\s+/).filter(Boolean)
        const baseBgs = []
        const hoverBgs = []
        for (const t of tokens) {
          if (t.startsWith('dark:') || t.includes(':')) {
            // 剥掉 hover: 前缀（兼容 group-hover 等不取）
            if (/^hover:bg-[a-z0-9-]+$/.test(t)) hoverBgs.push(t.slice('hover:bg-'.length))
            continue
          }
          if (/^bg-[a-z0-9-]+$/.test(t) && !t.startsWith('bg-[')) baseBgs.push(t.slice(3))
        }
        for (const b of baseBgs) {
          for (const h of hoverBgs) {
            const bl = colorTable[b]?.light
            const hl = colorTable[h]?.light
            const nb = normalizeHex(bl)
            const nh = normalizeHex(hl)
            if (nb && nh && nb === nh) {
              findings.push({
                ruleId: 'design/hover-token-contrast-not-colliding',
                message: `元素 class 同时写了 bg-${b} 与 hover:bg-${h}，但两个 token 在浅色主题下解析后是同一个颜色（${nb}）——hover 底色在视觉上完全看不见（NSH 默认主题中 muted、secondary、accent 就同色）。`,
                location: u.locPos(el.index),
                evidence: { baseToken: b, hoverToken: h, resolvedLightHex: bl },
                fix: { suggestion: '改用与基态底色有足够亮度差的 hover 背景 token（如 bg-background 配 hover:bg-muted），或直接用 token 透明度叠加。' },
              })
            }
          }
        }
      }
    }
    return findings
  },

  'design/desktop-titlebar-theme-fit': (units, project) => {
    // 项目级或片段级 Window 检查：仅对有桌面窗口证据的工程/片段启用
    const hasWindowInSource = !project.isSingleSnippet && units.some((u) => u.lang === 'tsx' && /<Window\b/.test(u.text))
    const winOpt = project.nshJson?.window
    const declaredDesktop = Array.isArray(project.targets) && project.targets.some((t) => ['macos', 'windows', 'linux', 'desktop'].includes(t))
    if (!winOpt && !hasWindowInSource && !declaredDesktop) {
      return { findings: [], applicable: false, reason: '未声明桌面 window 配置/Window 组件/desktop targets（纯移动应用不检查桌面标题栏）' }
    }

    const findings = []
    const styleHidden = winOpt?.titleBar?.style === 'hidden' || units.some((u) => u.lang === 'tsx' && /titleBar=\{\{[^}]*style:\s*['"]hidden/.test(u.text))
    if (!styleHidden) {
      findings.push({
        ruleId: 'design/desktop-titlebar-theme-fit',
        message: '桌面窗口未把 titleBar.style 设为 "hidden" 自绘标题栏（系统标题栏颜色不随应用主题，且浪费一行高度）。原型工具窗若有意保留系统标题栏可用 policy.strictDesktopTitleBar=false 降级提示。',
        location: {},
        locationKind: 'project',
        severity: project.policy.strictDesktopTitleBar ? 'error' : 'warn',
        evidence: { windowTitleBar: winOpt?.titleBar || null },
      })
    }
    if (winOpt?.titleBar?.style === 'hidden' && !units.some((u) => u.lang === 'tsx' && /titleBar\(\)|title_bar\(|\.titleBar\b/.test(u.text))) {
      findings.push({
        ruleId: 'design/desktop-titlebar-theme-fit',
        message: '窗口 titleBar 设为 hidden，但未找到调用 titleBar()（nsh/desktop）让位原生窗口按钮的代码，自绘按钮可能压住红绿灯/最小化按钮。',
        location: {},
        locationKind: 'project',
        evidence: { missing: 'titleBar() area usage' },
      })
    }
    return { findings, applicable: true }
  },

  'design/macos-settings-and-dock-details': (units, project) => {
    const allText = units.filter((u) => u.lang === 'tsx').map((u) => u.text).join('\n')
    const isMacApp = allText.includes('setApplicationMenu') || allText.includes("from \"nsh/desktop\"") || allText.includes("from 'nsh/desktop'") || project.nshJson?.window?.titleBar
    if (!isMacApp) return { findings: [], applicable: false, reason: '项目未使用桌面/macOS 窗口或应用菜单 API' }
    const findings = []
    if (!/Application\.on\(\s*['"]reopen['"]/.test(allText) && !allText.includes('on_reopen')) {
      findings.push({
        ruleId: 'design/macos-settings-and-dock-details',
        message: '桌面/macOS 应用未看到 Application.on("reopen", ...) 处理：点击 Dock 图标时若主窗口已关闭应重新打开或聚焦主窗口（指南行 1251）。',
        location: {},
        locationKind: 'project',
        evidence: { missing: 'Application.on("reopen")' },
      })
    }
    const tb = project.nshJson?.window?.titleBar
    if (tb && tb.style === 'hidden' && Number(tb.height || 0) > 32 && !tb.controlsOffset) {
      findings.push({
        ruleId: 'design/macos-settings-and-dock-details',
        message: `隐藏标题栏高度设为 ${tb.height}pt（>32），但未配 controlsOffset，红绿灯中心与工具栏中线可能错位（指南行 1250 建议按实测标定 x/y）。`,
        location: { file: 'nsh.json', line: 1, column: 1 },
        severity: 'info',
      })
    }
    return { findings, applicable: true }
  },

  'code/implementation-checklist-and-when-nsh-wrong': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const lineArr of u.text.split(/\r?\n/).entries()) {
        const [idx, line] = lineArr
        if (!/^\s*\/\/|\/\*/.test(line)) continue
        if (/(workaround|HACK|绕过|临时绕过|hack:)/i.test(line) && !line.includes('longbridge/nsh') && !/issues\/\d+|pull\/\d+/.test(line)) {
          findings.push({
            ruleId: 'code/implementation-checklist-and-when-nsh-wrong',
            message: `绕过/hack 注释未附对应的 NSH 缺陷 issue 或 PR 链接：「${line.trim().slice(0, 90)}」。指南建议最小绕过须写明缺陷链接便于以后删除；若错误来自 NSH 本身应优先最小复现并向上游修复。`,
            location: { file: u.relPath, line: idx + 1, column: 1 },
            evidence: { comment: line.trim() },
          })
        }
      }
    }
    return findings
  },
}
