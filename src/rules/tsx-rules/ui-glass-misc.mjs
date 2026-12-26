import { ts, jsxTagName, findJsxAttr, jsxAttrs, classStringsOfElement } from '../../static/ts-parse.mjs'
import { isUiLayerFile, isTestFile } from '../../static/project-graph.mjs'

function allJsx(sf) {
  const out = []
  const walk = (n) => { if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) out.push(n); ts.forEachChild(n, walk) }
  walk(sf)
  return out
}

function allNodes(node, pred) {
  const out = []
  const walk = (n) => { if (pred(n)) out.push(n); ts.forEachChild(n, walk) }
  walk(node)
  return out
}

function hasAncestorTag(node, tags, stopAt = 6) {
  let cur = node.parent
  let steps = 0
  while (cur && steps < stopAt) {
    if (ts.isJsxElement(cur)) {
      const t = jsxTagName(cur)
      if (tags.includes(t)) return t
    }
    cur = cur.parent
    steps++
  }
  return null
}

const DECORATIVE_SYMBOLS = /[▾▼›❯✕✖☰→←↑↓▸▹▸▾▽△▲]/u

export const uiGlassMiscRules = {
  'design/a11y-image-alt-or-decorative': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of allJsx(u.parsed.sf)) {
        if (jsxTagName(el) !== 'Image') continue
        const labelAttr = findJsxAttr(el, 'accessibilityLabel')
        const hiddenAttr = findJsxAttr(el, 'accessibilityElementsHidden') || findJsxAttr(el, 'accessible')
        if (labelAttr) continue
        if (hiddenAttr) {
          // accessible={false} 或 accessibilityElementsHidden={true} 算装饰隐藏；accessible={true} 不算
          const txt = hiddenAttr.getText(u.parsed.sf)
          if (!txt.includes('false') || txt.includes('accessible={false}') || hiddenAttr.name.getText() === 'accessibilityElementsHidden') continue
        }
        // 父按钮已有 accessibilityLabel 时内部装饰图标豁免
        let coveredByParentLabel = false
        let p = el.parent
        let hops = 0
        while (p && hops < 4) {
          if ((ts.isJsxElement(p) || ts.isJsxSelfClosingElement(p))) {
            if (findJsxAttr(p, 'accessibilityLabel')) { coveredByParentLabel = true; break }
          }
          p = p.parent
          hops++
        }
        if (coveredByParentLabel) continue
        findings.push({
          ruleId: 'design/a11y-image-alt-or-decorative',
          message: '<Image> 既没有 `accessibilityLabel`（有意义的图片应有描述），也未显式标记为装饰隐藏（accessibilityElementsHidden / accessible={false}）。',
          location: u.loc(el.openingElement || el),
          evidence: { tag: 'Image' },
          fix: { suggestion: '内容图片加 accessibilityLabel="图片描述"；纯装饰/按钮内图标加 accessibilityElementsHidden={true}（父按钮已有名称时可豁免）。' },
        })
      }
    }
    return findings
  },

  'design/alignment-scrollbar-edge': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of allJsx(u.parsed.sf)) {
        const tag = jsxTagName(el)
        if (tag !== 'Scroll') continue
        // Scroll 自身 class 带横向 p-*/px-*（内边距应放内容 contentClass/contentStyle）
        for (const { text } of classStringsOfElement(el, u.constMap)) {
          const m = text.match(/(?:^|\s)(p|px)-(\d+(?:\.\d+)?)(?:\s|$)/)
          if (m && !/(^|\s)py-/.test(text)) {
            findings.push({
              ruleId: 'design/alignment-scrollbar-edge',
              message: `<Scroll> 自身 class 写了 \`${m[1]}-${m[2]}\` 横向内边距，会把滚动条/指示器推向界面中间；内边距应放在内容（contentClass / contentStyle）上让滚动条贴尾端。`,
              location: u.loc(el.openingElement || el),
              evidence: { classToken: m[0].trim(), suggestion: '改到 contentClass' },
            })
          }
        }
      }
      // <View class="px-4"><Scroll ... /></View> 外层 padding 包 Scroll
      for (const el of allJsx(u.parsed.sf)) {
        const tag = jsxTagName(el)
        if (tag !== 'View') continue
        const cls = classStringsOfElement(el, u.constMap).map((x) => x.text).join(' ')
        if (!/(?:^|\s)px-\d|(?:^|\s)p-\d/.test(cls)) continue
        const hasDirectScrollChild = (el.children || []).some((ch) => (ts.isJsxElement(ch) || ts.isJsxSelfClosingElement(ch)) && jsxTagName(ch) === 'Scroll')
        if (hasDirectScrollChild) {
          findings.push({
            ruleId: 'design/alignment-scrollbar-edge',
            message: `外层 <View class="${cls.trim()}"> 带横向 padding 包裹直接子 <Scroll>，滚动区域被缩进导致滚动条悬在内容与边界中间；建议把横向内边距移入 Scroll 的 contentClass。`,
            location: u.loc(el.openingElement),
            evidence: { wrapperClass: cls.trim() },
          })
        }
      }
    }
    return findings
  },

  'design/form-field-and-indeterminate': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of allJsx(u.parsed.sf)) {
        const tag = jsxTagName(el)
        if (tag !== 'Checkbox') continue
        const innerText = textOfElement(u, el)
        if (/全选|Select all|Select All/.test(innerText) && !findJsxAttr(el, 'indeterminate')) {
          findings.push({
            ruleId: 'design/form-field-and-indeterminate',
            message: '文本含「全选 / Select all」的 Checkbox 未传 `indeterminate` prop，部分选中时无法向用户与读屏表达中间态（指南行 469）。',
            location: u.loc(el.openingElement || el),
            evidence: { labelText: innerText.slice(0, 60) },
            fix: { suggestion: 'indeterminate={selectedCount > 0 && selectedCount < total} checked={selectedCount === total}。' },
          })
        }
      }
    }
    return findings
  },

  'design/i18n-navpage-dual-title-header': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of allJsx(u.parsed.sf)) {
        if (jsxTagName(el) !== 'NavPage') continue
        const hasTitle = Boolean(findJsxAttr(el, 'title'))
        const hasHeader = Boolean(findJsxAttr(el, 'header'))
        if (!hasTitle || !hasHeader) {
          findings.push({
            ruleId: 'design/i18n-navpage-dual-title-header',
            message: `<NavPage> 只提供了 ${hasTitle ? 'title（手机系统标题）' : 'header（桌面 header 插槽）'}，缺少 ${hasTitle ? 'header' : 'title'}。指南行 1102 要求每个页面同时提供两者（iOS/Android 用系统标题，桌面/Web 显示 header 插槽）。`,
            location: u.loc(el.openingElement || el),
            evidence: { hasTitle, hasHeader },
          })
        }
      }
    }
    return findings
  },

  'design/i18n-truncate-label-tooltip': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of allJsx(u.parsed.sf)) {
        if (jsxTagName(el) !== 'Text') continue
        const cls = classStringsOfElement(el, u.constMap).map((x) => x.text).join(' ')
        const hasTruncate = /(?:^|\s)truncate(?:\s|$)/.test(cls) || /(?:^|\s)line-clamp-1(?:\s|$)/.test(cls) || (findJsxAttr(el, 'numberOfLines')?.getText(u.parsed.sf).includes('1') && findJsxAttr(el, 'numberOfLines')?.getText(u.parsed.sf).includes('{1}'))
        if (!hasTruncate) continue
        // 仅对按钮/菜单/标签/导航行 label 上下文判（文章卡片摘要多行不判）
        const containerTag = hasAncestorTag(el, ['Button', 'IconButton', 'MenuItem', 'Tab', 'SelectTrigger', 'SidebarItem'], 5)
        if (!containerTag) continue
        // 自身或最近 4 层祖先是否有 tooltip 属性或 Tooltip 包裹
        let cur = el
        let hasRecovery = Boolean(findJsxAttr(el, 'tooltip'))
        for (let i = 0; i < 4 && cur && !hasRecovery; i++) {
          if (hasAncestorTag(cur, ['Tooltip'], 1)) { hasRecovery = true; break }
          cur = cur.parent
          if (cur && (ts.isJsxElement(cur) || ts.isJsxSelfClosingElement(cur))) {
            if (findJsxAttr(cur, 'tooltip')) { hasRecovery = true; break }
            if (jsxTagName(cur) === 'Tooltip') { hasRecovery = true; break }
          }
        }
        if (!hasRecovery) {
          findings.push({
            ruleId: 'design/i18n-truncate-label-tooltip',
            message: `${containerTag} 内的 label 使用了 \`truncate\`/单行截断，但自身与外层都没有 tooltip 等恢复路径。长翻译被截断后用户无法看到完整含义（指南行 1096：只有存在 tooltip 等恢复路径时才截断 label）。`,
            location: u.loc(el.openingElement),
            evidence: { containerTag, class: cls.trim() },
            fix: { suggestion: '给该 Text 或容器传 tooltip={<Text>完整标签</Text>} / 包裹 <Tooltip>，或改用换行不截断布局。' },
          })
        }
      }
    }
    return findings
  },

  'design/submenus-not-accordion': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      // 1) Menu 直接嵌套 Menu（非 Submenu 内部封装文件）
      const importsSubmenu = u.imports.some((im) => im.names.includes('Submenu'))
      for (const el of allJsx(u.parsed.sf)) {
        if (jsxTagName(el) !== 'Menu') continue
        for (const m of allNodes(el, (n) => (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) && n !== el && jsxTagName(n) === 'Menu')) {
          findings.push({
            ruleId: 'design/submenus-not-accordion',
            message: '<Menu> 内部直接嵌套了另一个 <Menu> 而不是 <Submenu>，缺少级联定位/方向键与菜单角色契约；菜单下级项应使用 nsh/base 的 Submenu。',
            location: u.loc(m.openingElement || m),
          })
        }
      }
      // 2) MenuItem 内含向下箭头字符且同组件有展开 state（原地展开下级项模式）
      for (const el of allJsx(u.parsed.sf)) {
        if (jsxTagName(el) !== 'MenuItem') continue
        const txt = textOfElement(u, el)
        if (/[▾▼▽]/.test(txt) && /expanded|submenuOpen|isOpen/i.test(u.text) && !importsSubmenu) {
          findings.push({
            ruleId: 'design/submenus-not-accordion',
            message: '<MenuItem> 中出现向下展开箭头与本地展开状态（疑似在菜单行原地 accordion 展开下级项），指南要求使用 Submenu 在旁边/替换页级联。',
            location: u.loc(el.openingElement || el),
            evidence: { labelPreview: txt.slice(0, 30) },
          })
        }
      }
    }
    return findings
  },

  'design/no-essential-hover-only-action': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const hasContextOrMenu = u.imports.some((im) => im.names.some((n) => n === 'ContextMenu' || n === 'Menu')) || u.text.includes('<ContextMenu') || u.text.includes('<Menu ')
      for (const el of allJsx(u.parsed.sf)) {
        const cls = classStringsOfElement(el, u.constMap).map((x) => x.text).join(' ')
        if (!(/opacity-0/.test(cls) && /group-hover:opacity-100/.test(cls)) && !(/hidden/.test(cls) && /group-hover:(flex|block)/.test(cls))) continue
        const innerButtons = allNodes(el, (n) => (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) && jsxTagName(n) === 'Button')
        const hasDestructiveText = /删除|Delete|Remove|移除/.test(textOfElement(u, el))
        if ((innerButtons.length > 0 || hasDestructiveText) && !hasContextOrMenu) {
          findings.push({
            ruleId: 'design/no-essential-hover-only-action',
            message: '操作容器只在 group-hover 时出现且内部含按钮/删除操作，同组件未提供 Menu 或 ContextMenu 入口。键盘-only 与触摸用户无法发现或执行该命令。',
            location: u.loc(el.openingElement || el),
            evidence: { class: cls.trim(), innerButtons: innerButtons.length, hasDestructiveText },
          })
        }
      }
    }
    return findings
  },

  'design/icons-via-icon-component': (units) => {
    const findings = []
    const symbolRe = /^[▾▼▸▹❯›✕✖☰☷⚌→←↑↓↗↘]$/
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      if (u.text.includes('platform.idiom') && u.text.includes('terminal')) continue // TUI 分支豁免
      for (const n of allNodes(u.parsed.sf, (x) => ts.isJsxText(x))) {
        const txt = n.getText(u.parsed.sf).trim()
        if (!txt || !symbolRe.test(txt)) continue
        // 排除 Checkbox indicator 勾选（✓/✔ 不在表内）与 stepper 加减号；箭头/叉/菜单符号属图标
        findings.push({
          ruleId: 'design/icons-via-icon-component',
          message: `用文字字符「${txt}」充当图标。字符随字体变化且对不齐基线，指南要求经 ui 的 Icon 组件导入 SVG（Lucide 等一套图标）。`,
          location: u.loc(n),
          evidence: { symbol: txt },
        })
      }
      // emoji 作唯一 Text 内容（明确非勾选符号）
      for (const n of allNodes(u.parsed.sf, (x) => ts.isJsxText(x))) {
        const txt = n.getText(u.parsed.sf).trim()
        if (txt.length <= 4 && /\p{Extended_Pictographic}/u.test(txt) && !/[♥♡]/.test(txt)) {
          findings.push({
            ruleId: 'design/icons-via-icon-component',
            message: `把 emoji「${txt}」当界面图标使用（颜色与字形随平台 emoji 字体漂移），GUI 目标应改用 ui Icon（SVG + token 颜色）。`,
            location: u.loc(n),
            evidence: { emoji: txt },
          })
        }
      }
    }
    return findings
  },

  'design/icons-single-family-and-size': (units, project) => {
    const findings = []
    const iconSources = new Set()
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const im of u.imports) {
        if (/\.svg($|\?)|lucide|icon/i.test(im.specifier) && !im.isTypeOnly) {
          // 记录图标目录（import 路径去掉文件名）
          iconSources.add(im.specifier.split('/').slice(0, -1).join('/') || im.specifier)
        }
      }
    }
    if (iconSources.size > 2) {
      findings.push({
        ruleId: 'design/icons-single-family-and-size',
        message: `图标 import 来源目录分散在 ${iconSources.size} 个不同位置（${[...iconSources].slice(0, 5).join(', ')}），建议统一收敛到一个 Icon 组件与一套图标目录，保证家族与线宽一致。`,
        location: {},
        locationKind: 'project',
        evidence: { iconSources: [...iconSources] },
      })
    }
    return findings
  },

  'design/platform-idiom-over-os': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx' || !isUiLayerFile(u.relPath, ['ui', 'src/ui'])) continue
      // ui 组件里按 platform.os === 'ios' 决定布局弹层形态却未考虑 platform.idiom / desktop
      if (/platform\.os\s*===\s*['"]ios['"]/.test(u.text) && !u.text.includes('platform.idiom') && !u.text.includes('platform.desktop') && /<Sheet|<Popover/.test(u.text)) {
        findings.push({
          ruleId: 'design/platform-idiom-over-os',
          message: 'ui 组件根据 platform.os === \'ios\' 选择 Sheet/Popover 而未参考 platform.idiom/platform.desktop；Mac Catalyst 与 iPad/Web 形态的 idiom 与 os 不同（指南行 108 建议用 idiom/desktop 判形态）。',
          location: u.loc(u.parsed.sf),
          evidence: { file: u.relPath },
        })
      }
    }
    return findings
  },

  'design/variant-state-tokens-complete': (units, project) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const inUi = u.roleHint === 'ui' || (!u.roleHint && isUiLayerFile(u.relPath, project.uiDirs))
      if (!inUi || isTestFile(u.relPath)) continue
      const interactiveNames = new Set(['Button', 'IconButton', 'Input', 'Select', 'Switch', 'Checkbox', 'Tab', 'MenuItem', 'ListItem', 'Toggle'])
      for (const st of u.parsed.sf.statements) {
        let name = null
        let node = null
        if (ts.isFunctionDeclaration(st) && st.name) { name = st.name.text; node = st }
        if (ts.isVariableStatement(st)) {
          for (const d of st.declarationList.declarations) {
            if (ts.isIdentifier(d.name)) { name = d.name.text; node = st }
          }
        }
        if (!name || !interactiveNames.has(name)) continue
        const text = node.getText(u.parsed.sf)
        // 同文件提取的样式常量也纳入
        const fullText = u.text
        const missing = []
        if (!fullText.includes('active:')) missing.push('active（按下）')
        if (!/focus-visible:|focus:/.test(fullText)) missing.push('focus-visible/focus（焦点）')
        if (name !== 'Switch' && name !== 'Checkbox' && !fullText.includes('disabled:') && !fullText.includes('disabled={') && !fullText.includes('props.disabled')) missing.push('disabled（禁用）')
        if (missing.length) {
          findings.push({
            ruleId: 'design/variant-state-tokens-complete',
            message: `ui 交互控件 \`${name}\` 缺少状态样式覆盖：${missing.join('、')}。完成清单要求交互控件的状态样式成体系（常态/hover/active/focus-visible/disabled 等）。`,
            location: u.loc(st.name || st),
            evidence: { component: name, missing },
          })
        }
      }
    }
    return findings
  },

  'design/press-feedback-required': (units, project) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const inUi = u.roleHint === 'ui' || (!u.roleHint && isUiLayerFile(u.relPath, project.uiDirs))
      if (!inUi || isTestFile(u.relPath)) continue
      // 在 ui 按钮封装组件实现里检查交互元素是否有 active 反馈
      const exportsButton = /export\s+(function|const)\s+(Button|IconButton)\b/.test(u.text) || /\b(Button|IconButton)\s*\(/.test(u.text)
      if (!exportsButton) continue
      const interactiveEls = allJsx(u.parsed.sf).filter((el) => {
        const tag = jsxTagName(el) || ''
        return (tag === 'Button' || tag === 'IconButton' || tag === 'BaseButton' || tag === 'BaseBtn') || findJsxAttr(el, 'onPress') || findJsxAttr(el, 'onPress')
      })
      for (const el of interactiveEls) {
        const hasActiveClass = classStringsOfElement(el, u.constMap).some(({ text }) => text.includes('active:'))
        const hasActiveProp = Boolean(findJsxAttr(el, 'activeStyle') || findJsxAttr(el, 'active'))
        const anyActiveInFn = u.text.includes('active:') || u.text.includes('activeStyle')
        if (!hasActiveClass && !hasActiveProp && !anyActiveInFn) {
          findings.push({
            ruleId: 'design/press-feedback-required',
            message: `ui 按钮组件 \`${jsxTagName(el) || 'Button'}\` 的实现没有 \`active:\` 类或 \`activeStyle\` prop，应用未自定义按下反馈（NSH 自己不画按下态）。`,
            location: u.loc(el.openingElement || el),
            evidence: { tag: jsxTagName(el) },
            fix: { suggestion: '给按钮加上按下反馈，如 active:bg-muted 或 active:scale-[0.97]（配 motion-reduce:active:scale-100 或 transform transition）或 activeStyle。' },
          })
        }
      }
    }
    return findings
  },

  'design/press-scale-target-values': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const m of u.text.matchAll(/active:scale-\[(0\.\d+)\]/g)) {
        const val = Number(m[1])
        if (val < 0.94 || val > 0.99) {
          findings.push({
            ruleId: 'design/press-scale-target-values',
            message: `按下缩放值 ${val} 偏离指南建议区间（按钮约 0.97、图标钮约 0.95，建议范围 0.95–0.98）`,
            location: u.locPos(m.index),
            evidence: { scale: val },
          })
        }
      }
    }
    return findings
  },

  'design/liquid-glass-platform-fallbacks': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      // 1) 显式 macos.backdrop 使用未在 < 26 版本判断保护内
      for (const prop of allNodes(u.parsed.sf, (n) => ts.isPropertyAssignment(n) && n.name.getText() === 'backdrop')) {
        if (!u.text.includes('macos={{') && !u.text.includes('macos:')) continue
        const inMacOsProp = u.text.slice(Math.max(0, prop.getFullStart() - 200), prop.getEnd()).includes('macos')
        if (!inMacOsProp) continue
        if (!u.text.includes('parseInt(platform.version') && !u.text.includes('< 26') && !u.text.includes('preLiquidMac')) {
          findings.push({
            ruleId: 'design/liquid-glass-platform-fallbacks',
            message: '设置了 macOS `backdrop`（窗后/窗内材质）但未用平台版本 `< 26` 保护；在 macOS 26+ 上显式 `macos.backdrop` 会覆盖 `glassEffect`（指南行 1148）。若属普通非玻璃窗口有意背景可豁免。',
            location: u.loc(prop),
          })
        }
      }
      // 2) Linux / Android 12 以下分支写了半透明字面量背景（alpha < 0.9 的 rgba 或 hex8）
      if (/linux|noBlur|Android\s*<\s*12|platform\.version/.test(u.text)) {
        for (const m of u.text.matchAll(/backgroundColor:\s*['"`](rgba\([^)'"]+\)|#[0-9a-fA-F]{8})['"`]/g)) {
          const lit = m[1]
          let alpha = 1
          if (lit.startsWith('#')) alpha = parseInt(lit.slice(7, 9), 16) / 255
          else { const parts = lit.slice(5, -1).split(','); if (parts[3] !== undefined) alpha = parseFloat(parts[3]) }
          if (alpha < 0.9) {
            findings.push({
              ruleId: 'design/liquid-glass-platform-fallbacks',
              message: `在无背景模糊平台的分支上下文里使用了半透明背景 \`${lit}\`（alpha=${alpha.toFixed(2)}）；Linux 与 Android 12 以下保持不透明才能保住可读性（行 1151）。`,
              location: u.locPos(m.index),
              evidence: { literal: lit, alpha },
            })
          }
        }
      }
    }
    return findings
  },

  'design/desktop-application-menu': (units, project) => {
    const isDesktopApp = (project.targets || []).includes('macos') || (project.targets || []).includes('desktop') || Boolean(project.nshJson?.window?.titleBar) || Boolean(project.hasDesktopModuleImport)
    if (!isDesktopApp) return { findings: [], applicable: false, reason: '项目未声明 macOS/桌面窗口目标，应用菜单完整性不适用' }
    if (project.isSingleSnippet) return { findings: [], applicable: false, reason: '菜单完整性需全项目扫描，单片段预检跳过（项目审计会执行）' }
    const hasMenuCall = units.some((u) => u.lang === 'tsx' && u.text.includes('setApplicationMenu'))
    if (hasMenuCall) return { findings: [], applicable: true }
    return {
      applicable: true,
      findings: [{
        ruleId: 'design/desktop-application-menu',
        message: '项目包含桌面/macOS 目标，但未找到 Menu.setApplicationMenu(...) 调用。macOS 桌面应用必须设置自己的应用菜单暴露命令与快捷键（设计行 775）。',
        location: {},
        locationKind: 'project',
        evidence: { missing: 'Menu.setApplicationMenu' },
      }],
    }
  },
}

function textOfElement(u, el) {
  return el.getText(u.parsed.sf)
}
