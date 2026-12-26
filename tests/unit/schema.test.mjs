import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateValue, assertValid } from '../../src/domain/schema.mjs'

const schema = {
  type: 'object',
  required: ['path', 'mode'],
  additionalProperties: false,
  properties: {
    path: { type: 'string', minLength: 1 },
    mode: { type: 'string', enum: ['fast', 'static'] },
    limit: { type: 'integer', minimum: 1, maximum: 50 },
    flag: { type: 'boolean' },
    tags: { type: 'array', minItems: 1, items: { type: 'string' } },
  },
}

test('合法参数零错误（可选字段缺省允许）', () => {
  assert.deepEqual(validateValue(schema, { path: '/a', mode: 'fast' }), [])
  assert.deepEqual(validateValue(schema, { path: '/a', mode: 'static', limit: 5, flag: false, tags: ['x'] }), [])
})

test('坏形状清单逐个拦截并给出字段路径', () => {
  const cases = [
    [null, '参数'],
    [{}, '必填项'],
    [{ path: '', mode: 'fast' }, '不能为空字符串'],
    [{ path: 123, mode: 'fast' }, '字符串'],
    [{ path: '/a', mode: 'turbo' }, '只能是'],
    [{ path: '/a', mode: 'fast', limit: 0 }, '不能小于'],
    [{ path: '/a', mode: 'fast', limit: NaN }, '有限数字'],
    [{ path: '/a', mode: 'fast', limit: 2.5 }, '整数'],
    [{ path: '/a', mode: 'fast', flag: 'true' }, '布尔值'],
    [{ path: '/a', mode: 'fast', tags: [] }, '至少需要'],
    [{ path: '/a', mode: 'fast', tags: [1] }, 'tags[0]'],
    [{ path: '/a', mode: 'fast', extra: 1 }, '不支持的字段'],
  ]
  for (const [input, expectSubstr] of cases) {
    const errs = validateValue(schema, input)
    assert.ok(errs.length > 0, `应该拦截 ${JSON.stringify(input)}`)
    assert.ok(errs.some((e) => e.includes(expectSubstr)), `期望错误包含 "${expectSubstr}"，实际：${errs.join(' | ')}`)
  }
})

test('可选字段显式传 null 被视为未填，必填字段传 null 报错', () => {
  assert.deepEqual(validateValue(schema, { path: '/a', mode: 'fast', limit: null }), [])
  assert.ok(validateValue(schema, { path: null, mode: 'fast' }).some((e) => e.includes('path')))
})

test('顶层单独校验可选值时可显式传 required:false', () => {
  assert.deepEqual(validateValue({ type: 'string' }, undefined, 'x', { required: false }), [])
  assert.equal(validateValue({ type: 'string' }, undefined, 'x').length, 1)
})

test('anyOf 接受任一匹配分支', () => {
  const s = { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] }
  assert.deepEqual(validateValue(s, 'abc'), [])
  assert.deepEqual(validateValue(s, ['a']), [])
  assert.equal(validateValue(s, 42).length, 1)
})

test('assertValid 抛带 ERR_INVALID_PARAMS 与人话 message 的错误', () => {
  assert.throws(() => assertValid(schema, { mode: 'fast' }), (err) => {
    assert.equal(err.code, 'ERR_INVALID_PARAMS')
    assert.match(err.message, /path/)
    return true
  })
})
