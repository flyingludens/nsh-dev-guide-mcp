import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseNshCheckJson, parseNshTestJson, extractRuntimeWarnings } from '../../src/adapters/nsh-json.mjs'
import { parseBundlerOutput } from '../../src/adapters/bundler-log.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('parseNshCheckJson 解析真实 nsh check 输出并识别 nsh-* warning', () => {
  const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/outputs/nsh-check-out.json'), 'utf8'))
  const withWarn = {
    ...fixture,
    ok: true,
    errors: 0,
    warnings: 2,
    diagnostics: [
      { code: 'nsh-unknown-class', severity: 'warning', source: 'nsh', file: 'App.tsx', line: 3, column: 20, message: 'unknown class `foo-bar`' },
      { code: 'TS2322', severity: 'error', source: 'tsc', file: 'App.tsx', line: 4, column: 5, message: 'Type error' },
    ],
  }
  const parsed = parseNshCheckJson(JSON.stringify(withWarn))
  assert.equal(parsed.root, fixture.root)
  assert.equal(parsed.diagnostics.length, 2)
  assert.equal(parsed.diagnostics[0].code, 'nsh-unknown-class')
  assert.throws(() => parseNshCheckJson('not json'), /不是合法 JSON/)
  assert.throws(() => parseNshCheckJson('{}'), /缺少 diagnostics/)
})

test('parseBundlerOutput 在真实 stderr 样本上抓 props 解构警告', () => {
  const stderr = fs.readFileSync(path.join(ROOT, 'tests/fixtures/outputs/nsh-build-warn.stderr.txt'), 'utf8')
  const parsed = parseBundlerOutput(stderr)
  assert.equal(parsed.errors.length, 0)
  assert.equal(parsed.warnings.length, 1)
  assert.deepEqual({ ...parsed.warnings[0] }, {
    file: 'Bad.tsx',
    line: 2,
    column: 30,
    message: 'Destructured takes its props apart (`{ title }`): each is read once, when Destructured runs, and does not follow changes; take `props` and read `props.title` where it is used (`split(props, [...])` to pass the rest on)',
    kind: 'props-destructure',
  })
})

test('parseBundlerOutput 在真实 stderr 样本上抓 <View>裸文字编译错误的行列号', () => {
  const stderr = fs.readFileSync(path.join(ROOT, 'tests/fixtures/outputs/nsh-build-error.stderr.txt'), 'utf8')
  const parsed = parseBundlerOutput(stderr)
  assert.equal(parsed.errors.length, 1)
  const e = parsed.errors[0]
  assert.equal(e.file, 'EntryFatal.tsx')
  assert.equal(e.line, 3)
  assert.equal(e.column, 46)
  assert.match(e.message, /text in <View> is not shown/)
})

test('Windows 盘符路径与 ANSI 颜色码不干扰警告行解析', () => {
  const ansi = '\x1b[33mwarn\x1b[0m C:\\work\\my-app\\src\\Bad.tsx:12:8: something takes its props apart\n'
  const p = parseBundlerOutput(ansi)
  assert.equal(p.warnings.length, 1)
  assert.equal(p.warnings[0].file, 'C:\\work\\my-app\\src\\Bad.tsx')
  assert.equal(p.warnings[0].line, 12)
  assert.equal(p.warnings[0].column, 8)
})

test('parseNshTestJson 与 extractRuntimeWarnings 解析运行期 stderr 警告', () => {
  const out = fs.readFileSync(path.join(ROOT, 'tests/fixtures/outputs/nsh-test-out.json'), 'utf8')
  const parsed = parseNshTestJson(out)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.summary.total, 1)

  const warns = extractRuntimeWarnings('warn a string in a <View> is not shown: text shows in a <Text>\nTEXTS ["a"]\nwarn unsupported style property `bogusProp`\nunknown classes: bg-nope\npotential infinite loop: an effect keeps changing what it reads\n')
  assert.equal(warns.filter((w) => w.kind === 'warn').length, 2)
  assert.equal(warns.filter((w) => w.kind === 'unknown-classes').length, 1)
  assert.equal(warns.filter((w) => w.kind === 'infinite-loop').length, 1)
})
