import { parser as rustParser } from '@lezer/rust'

/**
 * 把 Lezer Rust 语法树转成带 parent 引用的普通 JS 节点树（规则代码遍历直观、可离线单测）。
 * 注意 Lezer 结构：连续 #[attr] 合并成一个 AttributeItem，被标注的 item（StructItem/FunctionItem 等）是它的最后一个子节点；
 * 紧邻上方的 /// 文档注释是外层容器（AttributeItem 或 SourceFile/FieldDeclarationList）的前一个 LineComment 兄弟。
 */
export function parseRustFile(fileName, code) {
  const tree = rustParser.parse(code)
  function build(n, parent = null) {
    const obj = {
      name: n.name,
      from: n.from,
      to: n.to,
      parent,
      children: [],
    }
    obj.text = code.slice(obj.from, obj.to)
    for (let ch = n.firstChild; ch; ch = ch.nextSibling) obj.children.push(build(ch, obj))
    return obj
  }
  const root = build(tree.topNode)
  const lineStarts = [0]
  for (let i = 0; i < code.length; i++) if (code.charCodeAt(i) === 10) lineStarts.push(i + 1)

  return {
    fileName,
    text: code,
    root,
    lineCol(pos) {
      let lo = 0
      let hi = lineStarts.length - 1
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2)
        if (lineStarts[mid] <= pos) lo = mid
        else hi = mid - 1
      }
      return { line: lo + 1, column: pos - lineStarts[lo] + 1 }
    },
    nodeLoc(node) {
      const a = this.lineCol(node.from)
      const b = this.lineCol(node.to)
      return { line: a.line, column: a.column, endLine: b.line }
    },
  }
}

export function findRustNodes(root, predicate) {
  const out = []
  const walk = (n) => {
    const hit = typeof predicate === 'string' ? n.name === predicate : predicate(n)
    if (hit) out.push(n)
    for (const c of n.children) walk(c)
  }
  walk(root)
  return out
}

/** 被 AttributeItem 包裹的 item 对应的所有 Attribute 节点（#[derive(...)]、#[non_exhaustive] 等）。 */
export function itemAttributeNodes(item) {
  const outer = item.parent && item.parent.name === 'AttributeItem' && item.parent.children.includes(item) ? item.parent : item
  const attrs = []
  for (const c of outer.children) {
    if (c.name === 'Attribute') attrs.push(c)
    if (c.name === 'AttributeItem') {
      for (const sub of c.children) if (sub.name === 'Attribute') attrs.push(sub)
    }
  }
  return attrs
}

export function itemHasAttribute(item, nameSubstring) {
  return itemAttributeNodes(item).some((a) => a.text.includes(nameSubstring))
}

/** 判断 item 前面紧邻（仅空白相隔）的注释里是否有 /// 或 //! 或 /** 文档注释。 */
export function itemHasDocComment(item, code) {
  const outer = item.parent && item.parent.name === 'AttributeItem' && item.parent.children.includes(item) ? item.parent : item
  const siblings = outer.parent ? outer.parent.children : []
  const idx = siblings.indexOf(outer)
  let cursorPos = outer.from
  for (let i = idx - 1; i >= 0; i--) {
    const sib = siblings[i]
    const between = code.slice(sib.to, cursorPos)
    if (between.trim() !== '') break
    // 字段列表里 #[prop(default)] 等是裸 Attribute 兄弟节点，跳过继续向前找 /// 注释
    if (sib.name === 'Attribute') { cursorPos = sib.from; continue }
    if (sib.name !== 'LineComment' && sib.name !== 'BlockComment') break
    if (sib.text.startsWith('///') || sib.text.startsWith('//!') || sib.text.startsWith('/**')) return true
    cursorPos = sib.from
  }
  return false
}

/** 判断是否为 pub（或 pub(crate) 之外的对外可见性）项/字段。 */
export function isPubVisible(node) {
  const vis = node.children.find((c) => c.name === 'Vis')
  if (!vis) return false
  return /^pub\b/.test(vis.text.trim()) && !vis.text.includes('crate')
}

/** 找节点内的直接标识符名称（跳过嵌套类型参数）。 */
export function firstChildText(node, childName) {
  const c = node.children.find((x) => x.name === childName)
  return c ? c.text : null
}
