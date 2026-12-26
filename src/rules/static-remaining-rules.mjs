import { ts, jsxTagName, findJsxAttr, classStringsOfElement } from '../static/ts-parse.mjs'
import { isThemeDefinitionFile, isTestFile } from '../static/project-graph.mjs'
import { rustExtraRules } from './rust-extra-rules.mjs'

function allJsx(sf) {
  const out = []
  const walk = (n) => { if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) out.push(n); ts.forEachChild(n, walk) }
  walk(sf)
  return out
}

export const staticRemainingRules = {
  // 把已写好的无状态 Rust #[component] 检测挂进正式规则 id
  'code/tsx-unit-choice-plain-vs-persistent': (units, project) =>
    rustExtraRules['code/tsx-unit-choice-rust-part'](units, project),

  'design/submit-inflight-and-error-near': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx' || isTestFile(u.relPath)) continue
      for (const el of allJsx(u.parsed.sf)) {
        const onPress = findJsxAttr(el, 'onPress') || findJsxAttr(el, 'onSubmit')
        if (!onPress || !onPress.initializer || !ts.isJsxExpression(onPress.initializer)) continue
        const body = onPress.initializer.expression?.getText(u.parsed.sf) || ''
        if (!body.includes('fetch(')) continue
        if (!findJsxAttr(el, 'disabled')) {
          findings.push({
            ruleId: 'design/submit-inflight-and-error-near',
            message: `提交按钮 \`${jsxTagName(el)}\` 的回调里直接发起 fetch 请求，但按钮没有传 disabled prop 阻止提交进行中重复点击（指南行 525/613 要求操作进行中禁用重复提交）。`,
            location: u.loc(el.openingElement || el),
            evidence: { snippet: body.slice(0, 100) },
            fix: { suggestion: '维护 pending signal（请求开始 set(true)、finally 中 set(false)），给按钮传 disabled={pending()}。' },
          })
        }
      }
    }
    return findings
  },

  'design/tabular-nums-numbers': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of allJsx(u.parsed.sf)) {
        if (jsxTagName(el) !== 'Text') continue
        const cls = classStringsOfElement(el, u.constMap).map((x) => x.text).join(' ')
        if (!/(?:^|\s)(?:text-right|text-end|tabular-nums)(?:\s|$)/.test(cls)) continue
        if (cls.includes('tabular-nums')) continue
        const inner = el.getText(u.parsed.sf)
        if (/toFixed\(|toLocaleString\(|Intl\.NumberFormat/.test(inner)) {
          findings.push({
            ruleId: 'design/tabular-nums-numbers',
            message: '右对齐的数字文本使用了数值格式化（toFixed/toLocaleString 等）却未加 `tabular-nums`，数字刷新时字宽跳动列对不齐。',
            location: u.loc(el.openingElement || el),
            evidence: { class: cls.trim() },
          })
        }
      }
    }
    return findings
  },

  // design/ai-api-verified-and-typed 的静态 AST 部分（JSX 属性值 as any / as never 蒙混类型）；native 部分另在原生门禁中执行
  'design/ai-api-verified-and-typed': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx' || isTestFile(u.relPath)) continue
      for (const n of collectAll(u.parsed.sf, (x) => ts.isJsxAttribute(x))) {
        if (!n.initializer || !ts.isJsxExpression(n.initializer) || !n.initializer.expression) continue
        for (const asNode of collectAll(n.initializer.expression, (x) => ts.isAsExpression(x))) {
          const t = asNode.type.kind
          if (t === ts.SyntaxKind.AnyKeyword || t === ts.SyntaxKind.NeverKeyword) {
            findings.push({
              ruleId: 'design/ai-api-verified-and-typed',
              sharedGroup: 'prop-type-assertion',
              message: `JSX 属性 \`${n.name.getText()}\` 里用 \`as ${t === ts.SyntaxKind.AnyKeyword ? 'any' : 'never'}\` 绕过类型检查，可能把 NSH 不存在的 prop 或错误类型硬塞进去。请按 .nsh/types 声明传合法类型。`,
              location: u.loc(asNode),
              evidence: { attr: n.name.getText(), snippet: asNode.getText(u.parsed.sf) },
            })
          }
        }
      }
    }
    return findings
  },

  // design/motion-reduce-compliance 的静态辅助部分（有动画 transition 但无 motion-reduce / reduceMotion 处理 → proxy 提示）
  'design/motion-reduce-compliance-static': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx' || isTestFile(u.relPath) || u.roleHint === 'theme') continue
      if (isThemeDefinitionFile(u.relPath)) continue
      const hasMotionClass = /\btransition(-[a-z]+)?\b/.test(u.text) && /\bduration-/.test(u.text)
      const hasMotionApi = /\bcreateMotion\(|\bmotion\(|\bspring\(/.test(u.text)
      if ((hasMotionClass || hasMotionApi) && !u.text.includes('motion-reduce:') && !u.text.includes('reduceMotion')) {
        findings.push({
          ruleId: 'design/motion-reduce-compliance',
          message: '文件定义了 transition/motion 动效，但未看到 `motion-reduce:` 类或 `reduceMotion()` 分支（若底层 nsh/base 或原生引擎已内建响应系统 reduceMotion 可忽略此提示）。',
          location: u.loc(u.parsed.sf),
          evidence: { hasMotionClass, hasMotionApi },
        })
      }
    }
    return findings
  },

  // liquid-glass-window-material-base 静态部分（启用窗口材质时 NavPage 未设 contentBackground={false} → proxy）
  'design/liquid-glass-window-material-static': (units, project) => {
    const win = project.nshJson?.window
    const materialOn = Boolean(win && (win.backdrop || win.transparent))
    if (!materialOn) return { findings: [], applicable: false, reason: 'nsh.json window 未配置 backdrop 或 transparent，非透明材质窗口' }
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of allJsx(u.parsed.sf)) {
        if (jsxTagName(el) !== 'NavPage') continue
        const cb = findJsxAttr(el, 'contentBackground')
        if (!cb || !cb.getText(u.parsed.sf).includes('false')) {
          findings.push({
            ruleId: 'design/liquid-glass-window-material-base',
            message: '窗口启用了 backdrop/transparent 材质，但页面 <NavPage> 未显式设置 contentBackground={false}，默认内容底色可能挡住材质（指南行 1379）。',
            location: u.loc(el.openingElement || el),
            evidence: { contentBackgroundProp: cb ? cb.getText(u.parsed.sf) : null },
          })
        }
      }
    }
    return { findings, applicable: true }
  },
}

function collectAll(node, pred) {
  const out = []
  const walk = (n) => { if (pred(n)) out.push(n); ts.forEachChild(n, walk) }
  walk(node)
  return out
}
