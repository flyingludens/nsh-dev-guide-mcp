/**
 * 轻量参数校验器：零第三方依赖，返回中文人话错误列表。
 * 顶层 validateValue 默认把值视为必填（required=true）；对象内未列在 required 中的字段允许为 undefined/null。
 */
export function validateValue(schema, value, label = '参数', options = {}) {
  const isRequired = options.required !== undefined ? options.required : true
  return checkNode(schema || {}, value, label, isRequired)
}

function checkNode(schema, value, label, isRequired) {
  if (value === undefined || value === null) {
    return isRequired ? [`${label} 为必填项，不能为 ${value === null ? 'null' : 'undefined'}`] : []
  }

  if (schema.anyOf) {
    for (const sub of schema.anyOf) {
      if (checkNode(sub, value, label, true).length === 0) return []
    }
    return [`${label} 不符合任何允许的类型（应为 ${schema.anyOf.map((s) => s.type || '指定结构').join(' 或 ')}）`]
  }

  switch (schema.type) {
    case 'string': {
      if (typeof value !== 'string') return [`${label} 必须是字符串，收到 ${typeName(value)}`]
      if (isRequired && schema.nonEmpty !== false && value.trim() === '') return [`${label} 不能为空字符串`]
      const errs = []
      if (schema.minLength !== undefined && value.length < schema.minLength) errs.push(`${label} 长度不能小于 ${schema.minLength}（当前 ${value.length}）`)
      if (schema.maxLength !== undefined && value.length > schema.maxLength) errs.push(`${label} 长度不能超过 ${schema.maxLength}（当前 ${value.length}）`)
      if (schema.pattern && !(new RegExp(schema.pattern)).test(value)) errs.push(`${label} 格式不符合要求（需匹配 ${schema.pattern}）`)
      if (schema.enum && !schema.enum.includes(value)) errs.push(`${label} 只能是 ${schema.enum.join(' / ')} 之一，收到 "${value}"`)
      return errs
    }
    case 'number':
    case 'integer': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return [`${label} 必须是有限数字，收到 ${typeName(value)}`]
      if (schema.type === 'integer' && !Number.isInteger(value)) return [`${label} 必须是整数，收到 ${value}`]
      const errs = []
      if (schema.minimum !== undefined && value < schema.minimum) errs.push(`${label} 不能小于 ${schema.minimum}（当前 ${value}）`)
      if (schema.maximum !== undefined && value > schema.maximum) errs.push(`${label} 不能大于 ${schema.maximum}（当前 ${value}）`)
      if (schema.enum && !schema.enum.includes(value)) errs.push(`${label} 只能是 ${schema.enum.join(' / ')} 之一`)
      return errs
    }
    case 'boolean':
      return typeof value === 'boolean' ? [] : [`${label} 必须是布尔值（true/false），收到 ${typeName(value)}`]

    case 'array': {
      if (!Array.isArray(value)) return [`${label} 必须是数组，收到 ${typeName(value)}`]
      const errs = []
      if (schema.minItems !== undefined && value.length < schema.minItems) errs.push(`${label} 至少需要 ${schema.minItems} 个元素（当前 ${value.length} 个）`)
      if (schema.maxItems !== undefined && value.length > schema.maxItems) errs.push(`${label} 最多允许 ${schema.maxItems} 个元素（当前 ${value.length} 个）`)
      if (schema.items) {
        value.forEach((item, i) => {
          errs.push(...checkNode(schema.items, item, `${label}[${i}]`, true))
        })
      }
      return errs
    }
    case 'object': {
      if (typeof value !== 'object' || Array.isArray(value)) return [`${label} 必须是对象，收到 ${typeName(value)}`]
      const errs = []
      const props = schema.properties || {}
      const requiredKeys = schema.required || []
      for (const key of requiredKeys) {
        if (value[key] === undefined || value[key] === null) errs.push(`${label}.${key} 为必填项，不能为空`)
      }
      for (const [key, subSchema] of Object.entries(props)) {
        if (value[key] !== undefined && value[key] !== null) {
          errs.push(...checkNode(subSchema, value[key], `${label}.${key}`, requiredKeys.includes(key)))
        } else if (requiredKeys.includes(key) && subSchema.type === 'string' && value[key] === '') {
          errs.push(`${label}.${key} 不能为空字符串`)
        }
      }
      if (schema.additionalProperties === false) {
        for (const key of Object.keys(value)) {
          if (!(key in props)) errs.push(`${label} 包含不支持的字段 "${key}"`)
        }
      }
      return errs
    }
    default:
      return []
  }
}

function typeName(v) {
  if (v === null) return 'null'
  if (Array.isArray(v)) return '数组'
  return typeof v
}

export function assertValid(schema, value, label = '参数') {
  const errors = validateValue(schema, value, label)
  if (errors.length) {
    const err = new Error(errors.slice(0, 8).join('；') + (errors.length > 8 ? ` 等共 ${errors.length} 个问题` : ''))
    err.code = 'ERR_INVALID_PARAMS'
    err.details = errors
    throw err
  }
}
