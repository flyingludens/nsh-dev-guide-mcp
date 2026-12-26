import {
  parseRustFile, findRustNodes, itemHasAttribute, itemAttributeNodes, isPubVisible,
} from '../static/rust-parse.mjs'

function isPropsDeriveStruct(s, code) {
  const attrs = itemAttributeNodes(s).map((a) => a.text).join(' ')
  if (/derive\([^)]*\bProps\b/.test(attrs)) return true
  const fields = getFieldDecls(s)
  // 全部字段都是 Prop<...> 类型也视作 builder props 结构体
  const typedFields = fields.filter((f) => getFieldTypeText(f).length > 0)
  return typedFields.length > 0 && typedFields.every((f) => getFieldTypeText(f).replace(/\s+/g, '').startsWith('Prop<'))
}

function getFieldDecls(s) {
  const list = s.children.find((c) => c.name === 'FieldDeclarationList')
  return list ? list.children.filter((c) => c.name === 'FieldDeclaration') : []
}

function getFieldTypeText(field) {
  // 类型节点在 ':' 之后（跳过 Vis/FieldIdentifier/: 与属性节点）
  const colonIdx = field.children.findIndex((c) => c.name === ':')
  if (colonIdx === -1 || colonIdx + 1 >= field.children.length) return ''
  return field.text.slice(field.children[colonIdx + 1].from - field.from, field.to - field.from).replace(/,$/, '').trim()
}

function fieldName(field) {
  const id = field.children.find((c) => c.name === 'FieldIdentifier')
  return id ? id.text : ''
}

function structName(s) {
  const t = s.children.find((c) => c.name === 'TypeIdentifier')
  return t ? t.text : ''
}

export const rustRules = {
  'code/rust-pub-struct-non-exhaustive-default': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'rust') continue
      const root = u.rust.root
      const structs = findRustNodes(root, 'StructItem')
      for (const s of structs) {
        if (!isPubVisible(s)) continue
        const pubFields = getFieldDecls(s).filter(isPubVisible)
        if (!pubFields.length) continue
        // 调和依据（编码行 866 vs 官方 SearchProps/QuantityStepperProps 示例）：
        // Props derive 结构体是 builder/JSX 参数对象，不是调用方手写的结构体字面量，豁免该条并在 guard 说明
        if (isPropsDeriveStruct(s, u.text)) continue

        const name = structName(s)
        const hasNonExhaustive = itemHasAttribute(s, 'non_exhaustive')
        const derivesDefault = itemAttributeNodes(s).some((a) => /derive\([^)]*\bDefault\b/.test(a.text))
        const hasDefaultImpl = findRustNodes(root, 'ImplItem').some((im) => new RegExp(`\\bDefault\\s+for\\s+${escapeReg(name)}\\b`).test(im.text))
        const missing = []
        if (!hasNonExhaustive) missing.push('#[non_exhaustive]')
        if (!derivesDefault && !hasDefaultImpl) missing.push('Default 实现（derive 或 impl Default）')
        if (missing.length) {
          findings.push({
            ruleId: 'code/rust-pub-struct-non-exhaustive-default',
            message: `公开结构体 \`${name}\` 含有 public 字段但缺少 ${missing.join(' 与 ')}。调用方一旦依赖结构体字面量穷举构造，后续加字段就是破坏性变更（指南编码行 866）。`,
            location: u.locPos(s.from),
            evidence: { structName: name, pubFieldCount: pubFields.length, missing },
            fix: { suggestion: `在 ${name} 上添加 #[non_exhaustive] 与 #[derive(Default)]（或手写 impl Default），构造改用 Default + 字段修改。` },
          })
        }
      }
    }
    return findings
  },

  'code/rust-shared-string-for-ui-text': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'rust') continue
      for (const s of findRustNodes(u.rust.root, 'StructItem')) {
        if (!isPropsDeriveStruct(s, u.text)) continue
        for (const f of getFieldDecls(s)) {
          const fn = fieldName(f)
          const typeNorm = getFieldTypeText(f).replace(/\s+/g, '')
          if (typeNorm === 'Prop<String>' && /(label|title|placeholder|text|message|caption)/i.test(fn)) {
            findings.push({
              ruleId: 'code/rust-shared-string-for-ui-text',
              message: `Props 字段 \`${fn}\` 的类型是 \`Prop<String>\`。跨更新/闭包持久保存的界面文本应优先用 \`SharedString\`（改为 \`Prop<SharedString>\`），clone 进闭包时不复制字符串字节。`,
              location: u.locPos(f.from),
              evidence: { field: fn, currentType: 'Prop<String>', suggestionType: 'Prop<SharedString>' },
            })
          }
        }
      }
    }
    return findings
  },

  'code/rust-closure-bindings-and-theme': (units) => {
    const findings = []
    const colorMethods = new Set(['bg', 'text_color', 'border_color'])
    for (const u of units) {
      if (u.lang !== 'rust') continue
      for (const call of findRustNodes(u.rust.root, 'CallExpression')) {
        const argList = call.children.find((c) => c.name === 'ArgList')
        if (!argList) continue
        const fe = call.children.find((c) => c.name === 'FieldExpression')
        let method = null
        if (fe) {
          const methodId = fe.children.filter((c) => c.name === 'FieldIdentifier').pop()
          method = methodId ? methodId.text : null
        } else {
          // 普通函数调用如 text(...)：第一个子节点是 Identifier
          const fnId = call.children[0]
          if (fnId && fnId.name === 'Identifier' && fnId.text === 'text') method = 'text'
        }
        if (!method) continue

        const argText = argList.text.trim()
        const argInner = argText.slice(1, -1).trim() // 去掉外括号 ()
        const hasReactiveRead = /\btheme\s*\(\s*\)/.test(argInner) || /\.get\s*\(\s*\)/.test(argInner)
        if (!hasReactiveRead) continue

        // 若参数顶层是闭包（move || ... 或 || ... 或 |x| ...）则属于响应式绑定，合法
        const argNodes = argList.children.filter((c) => c.name !== '(' && c.name !== ')' && c.name !== ',' && c.name !== 'Comment' && c.name !== 'LineComment')
        const topIsClosure = argNodes.length === 1 && argNodes[0].name === 'ClosureExpression'
        if (topIsClosure) continue

        if (colorMethods.has(method)) {
          findings.push({
            ruleId: 'code/rust-closure-bindings-and-theme',
            message: `样式方法 \`.${method}(...)\` 的参数里直接调用了 \`theme()\` 或 \`.get()\` 却没用闭包包起来（写成了 \`${argInner.slice(0, 60)}\`）。这只在创建时求值一次，主题/signal 改变后不跟随；请写成 \`.${method}(move || ...)\`。`,
            location: u.locPos(argList.from),
            evidence: { method, snippet: argText.slice(0, 90) },
          })
        } else if (method === 'text' || method === 'child') {
          // text(move || ...) 才跟随；text(format!(... .get())) 直接求值会卡住
          // 对 .child(text(expr)) 内层调用由它自己的 CallExpression 节点检查（method=='text'）
          if (method === 'text') {
            findings.push({
              ruleId: 'code/rust-closure-bindings-and-theme',
              message: `\`text(${argInner.slice(0, 50)})\` 直接把 \`.get()\` 当前值传给了 text，而非闭包 \`move || ...\`。signal 变化后这段文字不会更新；请写 \`text(move || ...)\`。`,
              location: u.locPos(argList.from),
              evidence: { method, snippet: argText.slice(0, 90) },
            })
          }
        }
      }
    }
    return findings
  },

  'code/rust-naming-and-builder-self': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'rust') continue
      for (const st of findRustNodes(u.rust.root, 'StructItem')) {
        const name = structName(st)
        if (name && name.includes('_')) {
          findings.push({
            ruleId: 'code/rust-naming-and-builder-self',
            message: `Rust 类型名 \`${name}\` 含下划线，应使用 UpperCamelCase。`,
            location: u.locPos(st.from),
          })
        }
      }
      for (const f of findRustNodes(u.rust.root, 'FunctionItem')) {
        const nameNode = f.children.find((c) => c.name === 'BoundIdentifier') || f.children.find((c) => c.name === 'Identifier')
        const name = nameNode ? nameNode.text : ''
        if (name.startsWith('set_') && /->\s*Self\b/.test(f.text)) {
          findings.push({
            ruleId: 'code/rust-naming-and-builder-self',
            message: `链式 builder 方法 \`${name}\` 消费并返回 Self 却带 set_ 前缀；指南规定 builder 以 prop 命名不加 set_，只有原地修改用 set_<field>。`,
            location: u.locPos(f.from),
          })
        }
      }
      for (const c of findRustNodes(u.rust.root, 'ConstItem')) {
        const id = c.children.find((x) => x.name === 'Identifier' || x.name === 'BoundIdentifier')
        if (id && !/^[A-Z0-9_]+$/.test(id.text)) {
          findings.push({
            ruleId: 'code/rust-naming-and-builder-self',
            message: `常量 \`${id.text}\` 未使用 SCREAMING_SNAKE_CASE。`,
            location: u.locPos(c.from),
          })
        }
      }
    }
    return findings
  },

}

// 宽泛 #[allow] 检查，与 TS @ts-ignore 在编排器中合并到 code/no-broad-allow-or-ts-ignore
export const rustAllowCheck = (units) => {
  const findings = []
  for (const u of units) {
    if (u.lang !== 'rust') continue
    for (const attr of findRustNodes(u.rust.root, 'Attribute')) {
      if (/allow\s*\(/.test(attr.text) && /(dead_code|\bunused\b|clippy::all)/.test(attr.text)) {
        findings.push({
          ruleId: 'code/no-broad-allow-or-ts-ignore',
          sharedGroup: 'broad-suppress',
          message: `使用了宽泛的警告压制属性 \`${attr.text.slice(0, 80)}\`，会隐藏无关代码问题；请缩小到具体 lint 或修复原因。`,
          location: u.locPos(attr.from),
          evidence: { attr: attr.text.slice(0, 80) },
        })
      }
    }
  }
  return findings
}

function escapeReg(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
