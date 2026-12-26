import {
  findRustNodes, itemHasAttribute, itemHasDocComment, isPubVisible,
} from '../static/rust-parse.mjs'

function fieldName(field) {
  const id = field.children.find((c) => c.name === 'FieldIdentifier')
  return id ? id.text : ''
}

/** 找最外层链式调用表达式（沿父链向上爬 CallExpression/FieldExpression），用于判断整条 builder 是否带 .active(...) 等。 */
function outerChainNode(n) {
  let cur = n
  while (cur.parent && (cur.parent.name === 'CallExpression' || cur.parent.name === 'FieldExpression')) {
    cur = cur.parent
  }
  return cur
}

export const rustExtraRules = {
  // code/theme-token-source 的 Rust 部分（与 TSX 色板/裸色检查合并同一 sharedGroup）
  'code/theme-token-source-rust-part': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'rust') continue
      if (/(^|\/)theme\.rs$|tokens\.rs$/.test(u.relPath)) continue
      // 裸 rgb(0x...) / Rgba 构造 / hex 字符串颜色传给颜色方法
      for (const call of findRustNodes(u.rust.root, 'CallExpression')) {
        const fe = call.children.find((c) => c.name === 'FieldExpression')
        const argList = call.children.find((c) => c.name === 'ArgList')
        if (!fe || !argList) continue
        const m = fe.children.filter((c) => c.name === 'FieldIdentifier').pop()
        const method = m ? m.text : ''
        if (!['bg', 'text_color', 'border_color'].includes(method)) continue
        const txt = argList.text
        if (/rgb\(0x[0-9a-fA-F]+|Rgba\s*\{|["'`]#[0-9a-fA-F]{6}/.test(txt) && !txt.includes('theme()')) {
          findings.push({
            ruleId: 'code/theme-token-source',
            sharedGroup: 'raw-color',
            relatedRuleIds: ['design/color-semantic-only'],
            message: `Rust 样式方法 .${method}() 直接写入了原始颜色值 ${txt.slice(0, 40)}，未走 theme() 语义 token 或闭包绑定。`,
            location: u.locPos(call.from),
            evidence: { snippet: txt.slice(0, 80) },
          })
        }
      }
    }
    return findings
  },

  // press-feedback-required 的 Rust 部分（ui 目录的按钮构建器要有 .active(...)）
  'code/press-feedback-rust-part': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'rust') continue
      const inUi = u.relPath.startsWith('ui/') || u.relPath.includes('/ui/') || u.relPath.startsWith('src/ui/')
      if (!inUi) continue
      for (const call of findRustNodes(u.rust.root, 'CallExpression')) {
        if (!call.text.includes('.on_press(')) continue
        const chain = outerChainNode(call)
        // 只检查按钮型 builder 链（含 button( 或角色 button），不碰 view() 布局容器
        if (!chain.text.includes('button()') && !chain.text.includes('.role_button')) continue
        if (chain.text.includes('.active(')) continue
        findings.push({
          ruleId: 'design/press-feedback-required',
          message: 'ui 层 Rust 按钮构建器有 .on_press() 但没有 .active(...) 按下状态样式（NSH 自己不画按下反馈）。',
          location: u.locPos(chain.from),
          evidence: { snippet: chain.text.slice(0, 90) },
          fix: { suggestion: '链上加 .active(|s| s.bg(theme().muted)) 或 .transition_transform() + .active(|s| s.scale(0.97))（并用 !reduce_motion() 分支）。' },
        })
      }
    }
    return findings
  },

  // variant-state-tokens-complete 的 Rust 部分（ui 按钮 builder 缺状态样式）
  'code/variant-states-rust-part': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'rust') continue
      const inUi = u.relPath.startsWith('ui/') || u.relPath.includes('/ui/') || u.relPath.startsWith('src/ui/')
      if (!inUi) continue
      for (const f of findRustNodes(u.rust.root, 'FunctionItem')) {
        const nameNode = f.children.find((c) => c.name === 'BoundIdentifier') || f.children.find((c) => c.name === 'Identifier')
        const name = nameNode ? nameNode.text : ''
        if (!/button/.test(name)) continue
        const txt = f.text
        const missing = []
        if (!txt.includes('.active(')) missing.push('.active(...)')
        if (!txt.includes('focus_visible')) missing.push('.focus_visible(...)/focus 样式')
        if (missing.length) {
          findings.push({
            ruleId: 'design/variant-state-tokens-complete',
            message: `ui Rust 控件函数 ${name} 缺少状态样式：${missing.join('、')}。`,
            location: u.locPos(f.from),
            evidence: { functionName: name, missing },
          })
        }
      }
    }
    return findings
  },

  // public-api-docs-complete 的 Rust 部分（公开 Props 结构体字段缺 /// 文档）
  'code/public-api-docs-rust-part': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'rust') continue
      for (const s of findRustNodes(u.rust.root, 'StructItem')) {
        const typeNode = s.children.find((c) => c.name === 'TypeIdentifier')
        const name = typeNode ? typeNode.text : ''
        if (!isPubVisible(s) || !name.endsWith('Props')) continue
        const list = s.children.find((c) => c.name === 'FieldDeclarationList')
        if (!list) continue
        const missing = []
        for (const f of list.children.filter((x) => x.name === 'FieldDeclaration')) {
          if (!isPubVisible(f)) continue
          if (!itemHasDocComment(f, u.text)) missing.push(fieldName(f))
        }
        if (missing.length) {
          findings.push({
            ruleId: 'code/public-api-docs-complete',
            message: `Rust 公开 Props 结构体 ${name} 有 ${missing.length} 个字段缺少 /// 文档注释（${missing.join(', ')}），导出的 TSX 声明也会失去说明。`,
            location: u.locPos(typeNode.from),
            evidence: { structName: name, missingFields: missing },
          })
        }
      }
    }
    return findings
  },

  // tsx-unit-choice-plain-vs-persistent（仅查 ui/ 下 #[component] 无状态无 Scope 事件契约的简单片段，proxy info）
  'code/tsx-unit-choice-rust-part': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'rust') continue
      const inUi = u.relPath.startsWith('ui/') || u.relPath.includes('/ui/') || u.relPath.startsWith('src/ui/')
      if (!inUi) continue
      for (const f of findRustNodes(u.rust.root, 'FunctionItem')) {
        if (!itemHasAttribute(f, 'component')) continue
        const txt = f.text
        if (/Scope\s*</.test(txt)) continue // 有 Scope 事件契约的组件属持久行为
        if (/signal\s*\(|effect\s*\(|spawn\s*\(|resource\s*\(|set_timeout|set_interval|on_key/.test(txt)) continue
        const nameNode = f.children.find((c) => c.name === 'BoundIdentifier')
        findings.push({
          ruleId: 'code/tsx-unit-choice-plain-vs-persistent',
          message: `ui 中的 #[component] 函数 ${nameNode ? nameNode.text : ''} 不创建 signal/effect/定时器等持久状态也没有 Scope 事件契约，只是静态组合界面；指南建议此类轻量片段用普通函数。`,
          location: u.locPos(f.from),
          evidence: { kind: 'stateless-component' },
        })
      }
    }
    return findings
  },

  'code/motion-duration-rust-part': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'rust') continue
      for (const m of u.text.matchAll(/\.duration\(\s*([\d.]+)\s*\)/g)) {
        const ms = Number(m[1])
        if (ms > 300) {
          findings.push({
            ruleId: 'design/motion-duration-token-and-budget',
            message: `Rust 过渡 .duration(${m[1]}) 超过建议的短时长 300ms；建议改用应用的动效 token 常量并确认桌面反馈 <200ms。`,
            location: u.locPos(m.index + 1),
            evidence: { ms },
          })
        }
      }
    }
    return findings
  },

  'code/motion-gesture-rust-part': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'rust') continue
      // 在手势结束闭包里调 .spring(...) 但未传 velocity
      for (const m of u.text.matchAll(/on_(?:pan_end|drag_end)\s*\(\s*([\s\S]{0,300}?)\)/g)) {
        if (m[1].includes('.spring(') && !m[1].includes('velocity')) {
          findings.push({
            ruleId: 'design/motion-gesture-spring-velocity-and-tools',
            message: 'Rust 手势结束回调中的 spring 调用未把 velocity 交给弹簧，松手惯性会中断。',
            location: u.locPos(m.index),
          })
        }
      }
    }
    return findings
  },

  'code/sync-decisions-rust-part': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'rust') continue
      // 已知拦截型 builder 方法返回 bool 闭包（如 on_close_request / should_pop 等按名称白名单）传 |..| true/false 或返回 bool
      for (const call of findRustNodes(u.rust.root, 'CallExpression')) {
        const fe = call.children.find((c) => c.name === 'FieldExpression')
        if (!fe) continue
        const m = fe.children.filter((c) => c.name === 'FieldIdentifier').pop()
        if (!m || !/^(on_before_close|should_close|on_before_pop)$/.test(m.text)) continue
        const arg = call.children.find((c) => c.name === 'ArgList')
        if (arg && arg.text.includes('|')) {
          findings.push({
            ruleId: 'code/sync-decisions-as-props',
            message: `Rust 拦截回调 .${m.text}(...) 要求同步返回 bool 决定；指南要求用 popOnBack / closeOnEscape 这类事先设置的 prop。`,
            location: u.locPos(call.from),
          })
        }
      }
    }
    return findings
  },
}
