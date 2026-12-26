import { ts } from './ts-parse.mjs'

/**
 * 收集文件中声明的 interface / type alias 定义（不做跨文件类型检查，只做本地 AST 结构展开，
 * 遇到跨文件 type ref 时保留其原始引用名供调用方降级处理）。
 */
export function collectTypeDecls(sf) {
  const map = new Map()
  for (const st of sf.statements) {
    if (ts.isInterfaceDeclaration(st)) {
      map.set(st.name.text, {
        kind: 'interface',
        name: st.name.text,
        members: st.members,
        heritage: st.heritageClauses || [],
        node: st,
      })
    } else if (ts.isTypeAliasDeclaration(st)) {
      map.set(st.name.text, { kind: 'alias', name: st.name.text, typeNode: st.type, node: st })
    }
  }
  return map
}

/** 展开 Props 类型（支持 interface extends、type 交叉 &、本地 type ref），返回扁平字段数组 { name, typeNode, member, hasDoc }。 */
export function resolvePropsFields(typeNode, declMap, sf, seen = new Set()) {
  if (!typeNode) return []
  const out = []
  const pushMember = (m) => {
    if (!ts.isPropertySignature(m) || !m.name) return
    const name = ts.isIdentifier(m.name) || ts.isStringLiteral(m.name) ? m.name.text : m.name.getText(sf)
    const hasDoc = Boolean(ts.getJSDocCommentsAndTags(m).length) || /^\s*\/\*\*/.test(fullLeadingText(m, sf))
    out.push({
      name,
      optional: Boolean(m.questionToken),
      typeNode: m.type || null,
      member: m,
      hasDoc,
    })
  }

  const visitType = (tn) => {
    if (ts.isParenthesizedTypeNode(tn)) return visitType(tn.type)
    if (ts.isTypeLiteralNode(tn)) {
      tn.members.forEach(pushMember)
      return
    }
    if (ts.isIntersectionTypeNode(tn)) {
      tn.types.forEach(visitType)
      return
    }
    if (ts.isTypeReferenceNode(tn) && ts.isIdentifier(tn.typeName)) {
      const refName = tn.typeName.text
      if (seen.has(refName)) return
      seen.add(refName)
      const decl = declMap.get(refName)
      if (decl) {
        if (decl.kind === 'interface') {
          for (const hc of decl.heritage) {
            for (const t of hc.types) visitType(t)
          }
          decl.members.forEach(pushMember)
        } else {
          visitType(decl.typeNode)
        }
      }
    }
  }

  if (typeNode.kind === 'interface' && typeNode.members) {
    for (const hc of typeNode.heritage) for (const t of hc.types) visitType(t)
    typeNode.members.forEach(pushMember)
  } else {
    visitType(typeNode)
  }

  // 同名属性后者覆盖前者（交叉类型语义）
  const dedup = new Map()
  for (const f of out) dedup.set(f.name, f)
  return [...dedup.values()]
}

function fullLeadingText(node, sf) {
  const fullStart = node.getFullStart()
  const start = node.getStart(sf)
  return sf.text.slice(fullStart, start)
}

/** 提取字符串字面量联合取值（如 "primary" | "ghost"）；非纯字面量联合返回 null。 */
export function stringUnionValues(typeNode) {
  if (!typeNode) return null
  if (ts.isParenthesizedTypeNode(typeNode)) return stringUnionValues(typeNode.type)
  if (ts.isLiteralTypeNode(typeNode) && ts.isStringLiteral(typeNode.literal)) return [typeNode.literal.text]
  if (ts.isUnionTypeNode(typeNode)) {
    const vals = typeNode.types.map(stringUnionValues)
    if (vals.every((v) => Array.isArray(v))) return [...new Set(vals.flat())]
  }
  return null
}

/** 返回类型注解是否是原始标量（string/number/boolean 关键字）。 */
export function isPrimitiveTypeNode(tn) {
  if (!tn) return false
  if (ts.isParenthesizedTypeNode(tn)) return isPrimitiveTypeNode(tn.type)
  return tn.kind === ts.SyntaxKind.StringKeyword || tn.kind === ts.SyntaxKind.NumberKeyword || tn.kind === ts.SyntaxKind.BooleanKeyword
}
