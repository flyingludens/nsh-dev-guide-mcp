import { ts } from '../static/ts-parse.mjs'
import { collectTypeDecls, resolvePropsFields, stringUnionValues } from '../static/ts-types-lite.mjs'

/**
 * 从 TS AST 提取导出的组件声明与其 Props 字段列表。
 * 返回 [{ name, fields, propsTypeName, nodeLoc }]。
 */
export function extractExportedComponents(parsedUnit, isInUiDir) {
  const sf = parsedUnit.parsed.sf
  const decls = collectTypeDecls(sf)
  const found = []

  const isExported = (st) => st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)

  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && isExported(st)) {
      const name = st.name.text
      if (!/^[A-Z]/.test(name)) continue
      const pType = st.parameters?.[0]?.type
      const fields = pType ? resolvePropsFields(pType, decls, sf) : []
      found.push({ name, fields, propsTypeName: pType?.typeName?.text || (pType ? 'inline' : null), declaration: st })
    } else if (ts.isVariableStatement(st) && isExported(st)) {
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !/^[A-Z]/.test(d.name.text)) continue
        if (!d.initializer || (!ts.isArrowFunction(d.initializer) && !ts.isFunctionExpression(d.initializer))) continue
        // 只收返回 JSX 的组件（跳过普通工厂函数）
        const initText = d.initializer.getText(sf)
        if (!initText.includes('<')) continue
        const pType = d.initializer.parameters?.[0]?.type
        const fields = pType ? resolvePropsFields(pType, decls, sf) : []
        found.push({ name: d.name.text, fields, propsTypeName: pType?.typeName?.text || (pType ? 'inline' : null), declaration: d })
      }
    }
  }
  // re-export `export { Button } from './button'` 同名别名由调用方 import 处理，这里仅收集本文件声明
  return found
}

export function resolveStringUnion(typeNode, declMap) {
  const direct = stringUnionValues(typeNode)
  if (direct) return direct
  if (typeNode && ts.isTypeReferenceNode(typeNode) && ts.isIdentifier(typeNode.typeName)) {
    const d = declMap.get(typeNode.typeName.text)
    if (d && d.kind === 'alias') return stringUnionValues(d.typeNode)
  }
  return null
}

/**
 * 为一个组件生成安全样本计划（纯数据：propsEntries 为 [{name, exprCode}]，childrenCode 单独给出）。
 * 不支持安全合成的必填 prop 类型会拒绝整个组件并写明原因，绝不传 as any 蒙混。
 */
export function buildSamplePlanForComponent(comp, parsedUnit) {
  const sf = parsedUnit.parsed.sf
  const decls = collectTypeDecls(sf)
  const propsEntries = []
  const missing = []
  const unionProps = [] // { name, values }
  const stateBooleans = []

  for (const f of comp.fields) {
    if (!f.typeNode) {
      if (!f.optional) missing.push(`${f.name}(无类型注解)`)
      continue
    }
    const union = resolveStringUnion(f.typeNode, decls)
    if (union && union.length) {
      unionProps.push({ name: f.name, values: union })
      propsEntries.push({ name: f.name, exprCode: JSON.stringify(union[0]) })
      continue
    }
    if (ts.isFunctionTypeNode(f.typeNode)) {
      propsEntries.push({ name: f.name, exprCode: `() => {}` })
      continue
    }
    if (f.typeNode.kind === ts.SyntaxKind.StringKeyword) {
      propsEntries.push({ name: f.name, exprCode: JSON.stringify(sampleStringFor(f.name)) })
      continue
    }
    if (f.typeNode.kind === ts.SyntaxKind.NumberKeyword) {
      propsEntries.push({ name: f.name, exprCode: '1' })
      continue
    }
    if (f.typeNode.kind === ts.SyntaxKind.BooleanKeyword) {
      propsEntries.push({ name: f.name, exprCode: 'false' })
      if (['disabled', 'checked', 'readonly', 'selected'].includes(f.name)) stateBooleans.push(f.name) // 'open' 是浮层可见性开关而非静态外观状态：平铺 open=true 会弹出模态框劫持 Tab 焦点并遮挡同屏样本
      continue
    }
    // JSX.Element / children 插槽：默认给一个简单文字子节点（由 children 渲染而非 JSX prop，调用方也可覆盖）
    const typeText = f.typeNode.getText(sf)
    if (f.name === 'children' || /JSX\.Element|ReactNode/.test(typeText)) {
      if (f.name === 'children') continue // 放到 childrenCode 槽
      if (!f.optional) missing.push(`${f.name}(${typeText})`)
      continue
    }
    if (!f.optional) missing.push(`${f.name}(${typeText})`)
  }

  const hasChildrenField = comp.fields.some((f) => f.name === 'children')
  const childrenCode = hasChildrenField ? '<Text class="text-foreground">Sample</Text>' : null

  if (missing.length) {
    return { ok: false, componentName: comp.name, reason: `无法自动安全合成必填 prop：${missing.join(', ')}（可用 samplePropsOverrides 提供这些字段后重试）` }
  }

  const sampleSpecs = []
  const baseMap = new Map(propsEntries.map((e) => [e.name, e.exprCode]))
  const toPairs = (map) => [...map.entries()].map(([name, exprCode]) => ({ name, exprCode }))

  sampleSpecs.push({ label: 'default', pairs: toPairs(baseMap), sizeValue: baseMap.get('size') ? JSON.parse(baseMap.get('size')) : null, variantValue: baseMap.get('variant') ? JSON.parse(baseMap.get('variant')) : null, isDisabledExpected: baseMap.get('disabled') === 'true' })

  // variant / size / 其他字符串联合逐个值采样（最多前 2 个联合维度避免爆炸，合计上限 16 个）
  const dims = unionProps.filter((u) => u.name !== 'color').slice(0, 2)
  for (const dim of dims) {
    for (const val of dim.values) {
      const m = new Map(baseMap)
      m.set(dim.name, JSON.stringify(val))
      sampleSpecs.push({
        label: `${dim.name}=${val}`,
        pairs: toPairs(m),
        sizeValue: dim.name === 'size' ? val : (baseMap.has('size') ? JSON.parse(baseMap.get('size')) : null),
        variantValue: dim.name === 'variant' ? val : (baseMap.has('variant') ? JSON.parse(baseMap.get('variant')) : null),
        isDisabledExpected: baseMap.get('disabled') === 'true',
      })
    }
  }

  for (const sb of stateBooleans) {
    const m = new Map(baseMap)
    m.set(sb, 'true')
    sampleSpecs.push({
      label: `${sb}=true`,
      pairs: toPairs(m),
      sizeValue: baseMap.has('size') ? JSON.parse(baseMap.get('size')) : null,
      variantValue: baseMap.has('variant') ? JSON.parse(baseMap.get('variant')) : null,
      isDisabledExpected: sb === 'disabled',
    })
  }

  // 用户覆盖 samplePropsOverrides：追加样本
  const capped = sampleSpecs.slice(0, 16)
  return { ok: true, componentName: comp.name, childrenCode, samples: capped }
}

export function mergeOverridesIntoPlan(plan, componentName, overridesObj) {
  if (!overridesObj || !Array.isArray(overridesObj[componentName])) return plan
  const extra = overridesObj[componentName].map((obj, i) => ({
    label: `override#${i + 1}`,
    pairs: Object.entries(obj).map(([k, v]) => ({ name: k, exprCode: JSON.stringify(v) })),
    sizeValue: typeof obj.size === 'string' ? obj.size : null,
    variantValue: typeof obj.variant === 'string' ? obj.variant : null,
    isDisabledExpected: obj.disabled === true,
    rawPropsObject: obj,
  }))
  return { ...plan, samples: [...plan.samples, ...extra].slice(0, 24) }
}

function sampleStringFor(name) {
  if (/placeholder/i.test(name)) return 'Placeholder'
  if (/label|title/i.test(name)) return 'Sample label'
  return 'Sample'
}
