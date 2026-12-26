import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runStaticOnFiles } from '../../src/services/static-audit.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('黄金测试：两份指南全部 52 段官方 TSX/Rust 代码块在 auto 档静态规则下零误报', () => {
  let totalBlocks = 0
  let autoFindingsTotal = 0
  const details = []

  for (const file of ['design-guides.zh-CN.md', 'coding-guides.zh-CN.md']) {
    const md = fs.readFileSync(path.join(ROOT, 'standards/guides', file), 'utf8')
    const blocks = [...md.matchAll(/```(tsx|rust)\n([\s\S]*?)```/g)]
    blocks.forEach((m, idx) => {
      totalBlocks++
      const [, lang, code] = m
      const relPath = lang === 'tsx' ? `guide-example-${file.slice(0, 6)}-${idx}.tsx` : `guide-example-${file.slice(0, 6)}-${idx}.rs`
      const res = runStaticOnFiles([{ path: relPath, text: code }], { isSingleSnippet: true })
      for (const f of res.findings) {
        if (f.mode === 'auto') {
          autoFindingsTotal++
          details.push(`${file} block#${idx} L${f.location.line} ${f.ruleId}: ${f.message}`)
        }
      }
    })
  }

  assert.equal(totalBlocks, 52, '应抽取到设计 23 + 编码 29 = 52 段官方代码块')
  assert.deepEqual(details, [], `官方代码块出现 auto 误报：\n${details.join('\n')}`)
  assert.equal(autoFindingsTotal, 0)
})
