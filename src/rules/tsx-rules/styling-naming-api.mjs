import {
  ts, jsxTagName, findJsxAttr, classStringsOfElement, stringFragmentsIn, attrStringFragments,
} from '../../static/ts-parse.mjs'
import { isThemeDefinitionFile, isUiLayerFile, isTestFile } from '../../static/project-graph.mjs'
import { collectTypeDecls, resolvePropsFields, isPrimitiveTypeNode } from '../../static/ts-types-lite.mjs'
import { isFeaturePageUnit } from './imports-structure.mjs'

const PALETTE_REGEX = new RegExp(`\\b(?:bg|text|border|from|via|to|ring|fill|stroke)-(${[
  'slate','zinc','neutral','stone','gray','red','orange','amber','yellow','lime','green','emerald','teal','cyan','sky','blue','indigo','violet','purple','fuchsia','pink','rose',
].join('|')})-\\d+`)

/** 去掉 hover:/active:/dark:/ios: 等变体前缀，拿到最后一段工具类名。 */
function bareUtility(cls) {
  // Tailwind 任意值里可能含 [] 内的冒号（少见），按最后一个 ':' 切变体
  const idx = cls.lastIndexOf(':')
  return idx === -1 ? cls : cls.slice(idx + 1)
}

function findRawColorsInClasses(classStr, policy) {
  const hits = []
  for (const rawToken of classStr.split(/\s+/).filter(Boolean)) {
    const b = bareUtility(rawToken)
    if (b.startsWith('bg-black/')) continue // 官方示例允许的黑色半透明遮罩
    if (PALETTE_REGEX.test(b)) hits.push({ token: rawToken, kind: 'palette-class' })
    else if (/^(bg|text|border|from|via|to|ring|fill|stroke|shadow)-\[.*(#[0-9a-fA-F]{3,8}|rgba?\(|hsla?\().*\]$/.test(b)) hits.push({ token: rawToken, kind: 'arbitrary-color' })
  }
  return hits
}

function isThemeFile(unit, project) {
  if (unit.roleHint === 'theme') return true
  if (unit.roleHint === 'feature' || unit.roleHint === 'ui') return false
  return isThemeDefinitionFile(unit.relPath, project.themeFileRel)
}

export const stylingNamingApiRules = {
  'design/color-semantic-only': (units, project) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx' || isThemeFile(u, project) || isTestFile(u.relPath)) continue
      if (project.exemptFile(u.relPath)) continue
      const sf = u.parsed.sf
      // 1) JSX class/classList 字符串（含解析局部常量）
      for (const el of collectJsxElements(sf)) {
        for (const attrName of ['class', 'classList']) {
          const attr = findJsxAttr(el, attrName)
          if (!attr) continue
          for (const { text, node } of classOrListFragments(attr, u.constMap)) {
            for (const h of findRawColorsInClasses(text, project.policy)) {
              findings.push({
                ruleId: 'design/color-semantic-only',
                sharedGroup: 'raw-color',
                relatedRuleIds: ['code/theme-token-source'],
                message: `颜色样式使用了 ${h.kind === 'palette-class' ? '调色板类' : '任意原始色值类'} \`${h.token}\`，应改用主题语义 token 类（如 bg-primary、text-muted-foreground），需要的角色先在 theme 文件里定义。`,
                location: u.loc(node),
                evidence: { token: h.token, kind: h.kind, quote: '应用界面不应出现 raw hex…或 bg-zinc-100 这样的调色板类名' },
                fix: { suggestion: '用 bg-background / bg-card / bg-primary / bg-muted / bg-destructive 等语义 token 替代；确缺角色时在 theme.json 的 light 与 dark 中定义。' },
              })
            }
          }
        }
        // 2) style={{ ... }} 内颜色值与 fontSize/borderRadius 字面量
        const styleAttr = findJsxAttr(el, 'style')
        if (styleAttr && styleAttr.initializer && ts.isJsxExpression(styleAttr.initializer) && styleAttr.initializer.expression && ts.isObjectLiteralExpression(styleAttr.initializer.expression)) {
          for (const prop of styleAttr.initializer.expression.properties) {
            if (!ts.isPropertyAssignment(prop)) continue
            const key = prop.name.getText(sf)
            if (!['backgroundColor', 'color', 'borderColor', 'borderTopColor', 'borderBottomColor', 'borderLeftColor', 'borderRightColor', 'tintColor'].includes(key)) continue
            const val = prop.initializer
            if (ts.isStringLiteral(val)) {
              const v = val.text.trim()
              if (/^#[0-9a-fA-F]{3,8}$/.test(v) || /^rgba?\(|^hsla?\(/.test(v)) {
                findings.push({
                  ruleId: 'design/color-semantic-only',
                  sharedGroup: 'raw-color',
                  relatedRuleIds: ['code/theme-token-source'],
                  message: `style.${key} 写了原始颜色 \`${v}\`，不会随主题/深色模式更新；请用 token 类名或 \`token("${key === 'backgroundColor' ? 'background' : 'foreground'}")\` / \`theme()\`。`,
                  location: u.loc(prop),
                  evidence: { styleKey: key, literal: v },
                })
              }
            }
          }
        }
      }
      // 3) 普通字符串模板里的裸 hex 任意色（如 icon color="#ff0000" 或 activeStyle 字符串）
      // 只针对以 hex/rgb/hsl 整体出现的 JSX 属性字符串（排除 URL 锚点与长度 #id 选择器文本）
      for (const attr of collectAllJsxAttrs(sf)) {
        const attrName = attr.name.getText()
        if (!['color', 'iconColor', 'tintColor', 'backgroundColor'].includes(attrName)) continue
        for (const { text, node } of attrStringFragments(attr)) {
          if (/^#[0-9a-fA-F]{6,8}$/.test(text.trim())) {
            findings.push({
              ruleId: 'design/color-semantic-only',
              sharedGroup: 'raw-color',
              relatedRuleIds: ['code/theme-token-source'],
              message: `${attrName} 直接传了原始色值 "${text}"；颜色应按语义角色从主题解析。`,
              location: u.loc(node),
              evidence: { attr: attrName, literal: text },
            })
          }
        }
      }
    }
    return findings
  },

  'design/spacing-scale-membership': (units, project) => {
    const findings = []
    const spacingRe = /^(p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|gap|gap-x|gap-y|space-x|space-y)-\[(-?\d+(?:\.\d+)?)(px|pt|rem)?\]$/
    for (const u of units) {
      if (u.lang !== 'tsx' || isThemeFile(u, project)) continue
      if (project.exemptFile(u.relPath)) continue
      for (const el of collectJsxElements(u.parsed.sf)) {
        for (const clsStr of classStringsOfElement(el, u.constMap).map((x) => x.text)) {
          for (const token of clsStr.split(/\s+/).filter(Boolean)) {
            const b = bareUtility(token)
            const m = b.match(spacingRe)
            if (!m) continue
            const num = parseFloat(m[2])
            const unitScale = m[3] === 'rem' ? 16 : 1
            const ptVal = Math.abs(num * unitScale)
            if (ptVal <= 1) continue // hairline 豁免
            findings.push({
              ruleId: 'design/spacing-scale-membership',
              message: `间距类 \`${token}\` 写了字面点值而非刻度档；请用 p-*/gap-* 刻度类或主题间距 token（如 p-(--gap-card)）。确属物理/平台边界例外请加说明豁免注释。`,
              location: u.loc(el.openingElement || el),
              evidence: { token: b, ptValue: ptVal },
            })
          }
        }
      }
    }
    return findings
  },

  'design/radius-scale-membership': (units, project) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx' || isThemeFile(u, project)) continue
      if (project.exemptFile(u.relPath)) continue
      for (const el of collectJsxElements(u.parsed.sf)) {
        for (const clsStr of classStringsOfElement(el, u.constMap).map((x) => x.text)) {
          for (const token of clsStr.split(/\s+/).filter(Boolean)) {
            const b = bareUtility(token)
            if (/^rounded-\[-?[\d.]+(px|pt|rem)?\]$/.test(b) && !b.includes('env(') && !b.includes('var(') && !b.includes('--')) {
              findings.push({
                ruleId: 'design/radius-scale-membership',
                message: `圆角类 \`${token}\` 写了一次性数值，不在主题圆角尺度内；请用 rounded-(--radius) 或 rounded-sm…rounded-2xl 尺度类。`,
                location: u.loc(el.openingElement || el),
                evidence: { token: b },
              })
            }
          }
        }
      }
    }
    return findings
  },

  'design/font-token-scale-only': (units, project) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx' || isThemeFile(u, project)) continue
      if (project.exemptFile(u.relPath)) continue
      for (const el of collectJsxElements(u.parsed.sf)) {
        for (const clsStr of classStringsOfElement(el, u.constMap).map((x) => x.text)) {
          for (const token of clsStr.split(/\s+/).filter(Boolean)) {
            const b = bareUtility(token)
            if (/^text-\[\d+(\.\d+)?(px|pt)\]$/.test(b)) {
              findings.push({
                ruleId: 'design/font-token-scale-only',
                message: `字号类 \`${token}\` 使用了任意像素字面量，应使用字号刻度（text-xs/sm/base/lg/xl…）或主题文字 token。`,
                location: u.loc(el.openingElement || el),
                evidence: { token: b },
              })
            }
          }
        }
      }
    }
    return findings
  },

  'design/space-start-end-rtl': (units, project) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx' || isThemeFile(u, project)) continue
      for (const el of collectJsxElements(u.parsed.sf)) {
        for (const clsStr of classStringsOfElement(el, u.constMap).map((x) => x.text)) {
          for (const token of clsStr.split(/\s+/).filter(Boolean)) {
            const b = bareUtility(token)
            if (/^(pl|pr|ml|mr)-(?!0\b|1\b)\d/.test(b) || /^(pl|pr|ml|mr)-\d/.test(b)) {
              if (b.includes('env(')) continue
              findings.push({
                ruleId: 'design/space-start-end-rtl',
                severity: 'warn',
                message: `方向间距类 \`${token}\` 固定了物理左右方向，从右到左语言下不会镜像；建议改用 start/end（ps-* / pe-* / ms-* / me-*）。`,
                location: u.loc(el.openingElement || el),
                evidence: { token: b, suggestion: b.replace(/^pl/, 'ps').replace(/^pr/, 'pe').replace(/^ml/, 'ms').replace(/^mr/, 'me') },
              })
            }
          }
        }
      }
    }
    return findings
  },

  'design/ui-limited-api': (units, project) => {
    const findings = []
    const banned = new Set(project.policy.forbiddenUiVisualProps || [])
    const allowedExtra = new Set(project.policy.uiAllowProps || [])
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const inUi = u.roleHint === 'ui' || (!u.roleHint && isUiLayerFile(u.relPath, project.uiDirs))
      if (!inUi || isTestFile(u.relPath)) continue
      const decls = collectTypeDecls(u.parsed.sf)
      for (const [name, decl] of decls) {
        if (!name.endsWith('Props')) continue
        const fields = resolvePropsFields(decl, decls, u.parsed.sf)
        for (const f of fields) {
          if (banned.has(f.name) && !allowedExtra.has(f.name)) {
            findings.push({
              ruleId: 'design/ui-limited-api',
              message: `ui 组件 ${name} 暴露了视觉外观 prop \`${f.name}\`。ui 控件只暴露 variant、size、状态与 slot；调用方新外观应在 ui 内新增 variant/size，而不是接受颜色/圆角/padding/字号覆盖。`,
              location: u.loc(f.member),
              evidence: { interfaceName: name, propName: f.name, bannedProp: f.name },
              fix: { suggestion: `从 Props 移除 \`${f.name}\`，在组件内部用 variant/size 映射到 token 样式。` },
            })
          }
        }
      }
      // 内联 Props 类型：`function Button(props: { color: string })`
      for (const fn of u.parsed.sf.statements.filter(ts.isFunctionDeclaration)) {
        const p = fn.parameters[0]
        if (p && p.type && ts.isTypeLiteralNode(p.type) && fn.name && /^[A-Z]/.test(fn.name.text)) {
          for (const m of p.type.members) {
            if (ts.isPropertySignature(m) && m.name) {
              const pname = m.name.getText(u.parsed.sf)
              if (banned.has(pname) && !allowedExtra.has(pname)) {
                findings.push({
                  ruleId: 'design/ui-limited-api',
                  message: `ui 组件 ${fn.name.text} 的 props 接受了视觉外观属性 \`${pname}\`。应改为暴露 variant/size 由组件内部映射 token。`,
                  location: u.loc(m),
                  evidence: { component: fn.name.text, propName: pname },
                })
              }
            }
          }
        }
      }
    }
    return findings
  },

  'code/naming-no-is-prefix-on-props': (units, project) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const decls = collectTypeDecls(u.parsed.sf)
      for (const [name, decl] of decls) {
        if (!name.endsWith('Props')) continue
        for (const f of resolvePropsFields(decl, decls, u.parsed.sf)) {
          if (/^is[A-Z]/.test(f.name)) {
            findings.push({
              ruleId: 'code/naming-no-is-prefix-on-props',
              message: `props 字段 \`${f.name}\` 使用了 is 前缀。指南规定 props 用正向形容词（如 open/disabled/readonly），is 前缀只用于 isAvailable 这类只读布尔值。`,
              location: u.loc(f.member),
              evidence: { interface: name, propName: f.name, suggestion: f.name.slice(2).charAt(0).toLowerCase() + f.name.slice(3) },
            })
          }
          if (/(Shown|Hidden)$/.test(f.name) || /^shows[A-Z]/.test(f.name)) {
            findings.push({
              ruleId: 'code/naming-no-is-prefix-on-props',
              message: `部件显隐 prop \`${f.name}\` 用了 Shown/Hidden/shows 形式；指南要求直接用部件名（如 scrollbar）或 <slot>Visible（如 headerVisible）。`,
              location: u.loc(f.member),
              evidence: { interface: name, propName: f.name },
            })
          }
        }
      }
    }
    return findings
  },

  'code/naming-callback-payload-object-and-tense': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const decls = collectTypeDecls(u.parsed.sf)
      for (const [name, decl] of decls) {
        if (!name.endsWith('Props')) continue
        for (const f of resolvePropsFields(decl, decls, u.parsed.sf)) {
          const tn = f.typeNode
          if (tn && ts.isFunctionTypeNode(tn)) {
            // (a) 单原始值参数非对象载荷
            if (tn.parameters.length === 1 && isPrimitiveTypeNode(tn.parameters[0].type) && f.name.startsWith('on')) {
              findings.push({
                ruleId: 'code/naming-callback-payload-object-and-tense',
                severity: 'warn',
                message: `事件 prop \`${f.name}\` 的参数是原始值 \`${tn.parameters[0].type.getText()}\`，指南要求每个事件都传一个对象（如 \`${f.name}({ value })\`）以便以后增加字段是兼容的。`,
                location: u.loc(tn.parameters[0]),
                evidence: { prop: f.name, currentParam: tn.parameters[0].type.getText() },
                fix: { suggestion: `改为 (${f.name.startsWith('onChange') ? 'value' : 'payload'} 字段名): { ${propToValueField(f.name)}: ${tn.parameters[0].type.getText()} } => void` },
              })
            }
            // (b) 过去时事件名
            if (/^on[A-Z]/.test(f.name) && /(Pressed|Clicked|Opened|Closed|Selected|Checked|Hovered|Focused)$/.test(f.name)) {
              findings.push({
                ruleId: 'code/naming-callback-payload-object-and-tense',
                severity: 'warn',
                message: `事件名 \`${f.name}\` 用了过去时；指南要求以现在时动作命名（如 onPress、onOpen、onSelect）。`,
                location: u.loc(f.member),
                evidence: { prop: f.name },
              })
            }
          }
          if (/^on.*Begin[A-Z]/.test(f.name)) {
            findings.push({
              ruleId: 'code/naming-callback-payload-object-and-tense',
              severity: 'warn',
              message: `阶段事件名 \`${f.name}\` 使用了 Begin；指南要求成对用 Start / End。`,
              location: u.loc(f.member),
            })
          }
          if (f.name === 'onMouseOver' || f.name === 'onMouseOut') {
            findings.push({
              ruleId: 'code/naming-callback-payload-object-and-tense',
              severity: 'warn',
              message: `鼠标事件名 \`${f.name}\` 不符合约定，应使用与 DOM 一致的 onMouseEnter / onMouseLeave。`,
              location: u.loc(f.member),
            })
          }
        }
      }
    }
    return findings
  },

  'code/naming-capability-adjective-and-domain-vocab': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const decls = collectTypeDecls(u.parsed.sf)
      for (const [name, decl] of decls) {
        if (!name.endsWith('Props')) continue
        for (const f of resolvePropsFields(decl, decls, u.parsed.sf)) {
          if (/^can[A-Z]/.test(f.name) && f.typeNode && f.typeNode.kind === ts.SyntaxKind.BooleanKeyword) {
            findings.push({
              ruleId: 'code/naming-capability-adjective-and-domain-vocab',
              message: `布尔 prop \`${f.name}\` 以 can 开头；指南不再新增 can 读取，有形容词用 isClosable/isZoomable 等（props 里本身也是形容词如 closable），无形容词用 has<Noun> 或 <feature>Enabled。`,
              location: u.loc(f.member),
              evidence: { prop: f.name },
            })
          }
        }
      }
    }
    return findings
  },

  'code/naming-component-prop-camel-pascal': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const decls = collectTypeDecls(u.parsed.sf)
      for (const [name, decl] of decls) {
        if (!name.endsWith('Props')) continue
        for (const f of resolvePropsFields(decl, decls, u.parsed.sf)) {
          if (f.name.includes('_')) {
            findings.push({
              ruleId: 'code/naming-component-prop-camel-pascal',
              message: `TSX props 字段 \`${f.name}\` 含下划线，TSX props 应使用 camelCase（Rust 的 snake_case 导到 TSX 时也已转 camelCase）。`,
              location: u.loc(f.member),
              evidence: { prop: f.name },
            })
          }
        }
      }
    }
    return findings
  },

  'code/press-activation-not-touchend': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of collectJsxElements(u.parsed.sf)) {
        for (const attrName of ['onTouchEnd', 'onTouchStart']) {
          const attr = findJsxAttr(el, attrName)
          if (!attr || !attr.initializer || !ts.isJsxExpression(attr.initializer)) continue
          const fn = attr.initializer.expression
          if (!fn || (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn))) continue
          const bodyText = fn.body.getText(u.parsed.sf)
          if (!/\.(set|update)\(/.test(bodyText)) continue
          if (/touches|clientX|clientY|pageX|pageY|\bx\b|\by\b|delta|position|dx\b|dy\b/.test(bodyText)) continue
          findings.push({
            ruleId: 'code/press-activation-not-touchend',
            severity: 'warn',
            message: `用 ${attrName} 执行了一次性激活状态修改。触摸回调对键盘与读屏激活不响应；激活应使用 onPress。`,
            location: u.loc(attr),
            evidence: { attr: attrName, body: bodyText.slice(0, 80) },
          })
        }
      }
    }
    return findings
  },

  'design/ui-wraps-counterpart': (units, project) => {
    const findings = []
    const map = project.policy.uiBaseCounterparts || {}
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const inUi = u.roleHint === 'ui' || (!u.roleHint && isUiLayerFile(u.relPath, project.uiDirs))
      if (!inUi || isTestFile(u.relPath) || /index\.(tsx|ts)$/.test(u.relPath)) continue
      // 找出本文件声明的大写组件函数名
      for (const st of u.parsed.sf.statements) {
        let compName = null
        let nodeForLoc = null
        if (ts.isFunctionDeclaration(st) && st.name) { compName = st.name.text; nodeForLoc = st.name }
        if (ts.isVariableStatement(st)) {
          for (const d of st.declarationList.declarations) {
            if (ts.isIdentifier(d.name) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) {
              compName = d.name.text; nodeForLoc = d.name
            }
          }
        }
        if (!compName || !(compName in map)) continue
        // 如果文件没有顶层 import 语句（说明是被抽成片段的测试输入），只在确有 JSX 根时判断
        const expectedBase = map[compName]
        const importsBase = u.imports.some((im) => im.specifier === 'nsh/base' && im.names.includes(expectedBase))
        // 检查是否重搭为 View onPress（非 base 组件封装）
        const usesViewOnPress = collectJsxElements(u.parsed.sf).some((el) => jsxTagName(el) === 'View' && findJsxAttr(el, 'onPress'))
        if (!importsBase && usesViewOnPress) {
          findings.push({
            ruleId: 'design/ui-wraps-counterpart',
            message: `ui 组件 ${compName} 对应 nsh/base 的 ${expectedBase}，但当前文件未从 nsh/base 导入 ${expectedBase} 而用 View+onPress 重搭了交互。这会丢失原生键盘、焦点、关闭与无障碍契约。`,
            location: u.loc(nodeForLoc),
            evidence: { component: compName, expectedBase, actual: 'View onPress' },
          })
        }
      }
    }
    return findings
  },

  'design/ui-select-not-popover': (units, project) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const inUi = u.roleHint === 'ui' || (!u.roleHint && isUiLayerFile(u.relPath, project.uiDirs))
      if (!inUi || isTestFile(u.relPath)) continue
      // 导出名为 Select 的组件若渲染根交互是 Popover 而非 nsh/base Select
      const hasSelectExport = u.parsed.sf.statements.some((s) =>
        (ts.isFunctionDeclaration(s) && s.name?.text === 'Select') ||
        (ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => d.name.getText() === 'Select')),
      )
      if (hasSelectExport) {
        const hasBaseSelectImport = u.imports.some((im) => im.specifier === 'nsh/base' && im.names.includes('Select'))
        const hasPopoverJsx = collectJsxElements(u.parsed.sf).some((el) => jsxTagName(el) === 'Popover')
        if (!hasBaseSelectImport && hasPopoverJsx) {
          findings.push({
            ruleId: 'design/ui-select-not-popover',
            message: 'ui 的 Select 实现使用了 Popover 弹层而未封装 nsh/base 的 Select。指南要求 Select 必须封装 nsh/base Select（它自带至少与触发器同宽、键盘跳转与读屏角色）。',
            location: u.loc(u.parsed.sf),
            evidence: { rule: 'Select 不要封装成带列表的 Popover' },
          })
        }
      }
    }
    return findings
  },
}

function collectJsxElements(sf) {
  const out = []
  const visit = (n) => {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) out.push(n)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

function collectAllJsxAttrs(sf) {
  const out = []
  for (const el of collectJsxElements(sf)) out.push(...jsxAttrsOf(el))
  return out
}

function jsxAttrsOf(el) {
  const attrs = ts.isJsxElement(el) ? el.openingElement.attributes.properties : el.attributes.properties
  return attrs.filter(ts.isJsxAttribute)
}

function classOrListFragments(attr, constMap) {
  if (!attr || !attr.initializer) return []
  const init = attr.initializer
  if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) return [{ text: init.text, node: init }]
  if (ts.isJsxExpression(init) && init.expression) {
    // classList 对象键 `{ 'bg-red-500': cond }` 键名是字符串
    if (ts.isObjectLiteralExpression(init.expression)) {
      const out = []
      for (const p of init.expression.properties) {
        if (ts.isPropertyAssignment(p) && ts.isStringLiteral(p.name)) out.push({ text: p.name.text, node: p.name })
      }
      return out
    }
    const direct = constMap.get(init.expression.getText())
    if (direct !== undefined) return [{ text: direct, node: init.expression }]
    return stringFragmentsIn(init.expression)
  }
  return []
}

function propToValueField(propName) {
  const m = propName.match(/^on(.+?)Change$/)
  if (m) return m[1].charAt(0).toLowerCase() + m[1].slice(1)
  if (propName === 'onChange') return 'value'
  return 'value'
}
