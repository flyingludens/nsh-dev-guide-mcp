#!/usr/bin/env node
/**
 * 显式手动同步两份指南快照（绝不由 MCP 运行时自动调用）：
 * 默认从 nsh.dev 拉取最新 .md，或 --from-dir <本地目录> 从本地文件更新（便于测试与离线同步）。
 * 更新快照与 provenance 哈希后打印提醒：需核对规则 lines 并重跑 `npm test`（含 52 段官方代码块黄金测试）。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
function flagVal(name) {
  const i = args.indexOf(name)
  return i !== -1 ? args[i + 1] : null
}

const root = path.resolve(flagVal('--project') || REPO_ROOT)
const fromDir = flagVal('--from-dir')

const SOURCES = [
  { key: 'design', url: 'https://nsh.dev/zh-CN/docs/design-guides.md', file: 'standards/guides/design-guides.zh-CN.md', localName: 'zh-CN__docs__design-guides.md' },
  { key: 'coding', url: 'https://nsh.dev/zh-CN/docs/coding-guides.md', file: 'standards/guides/coding-guides.zh-CN.md', localName: 'zh-CN__docs__coding-guides.md' },
]

async function getText(src) {
  if (fromDir) {
    const p = path.join(fromDir, src.localName)
    if (!fs.existsSync(p)) throw new Error(`--from-dir 下找不到 ${src.localName}`)
    return fs.readFileSync(p, 'utf8')
  }
  const res = await fetch(src.url, { signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new Error(`下载 ${src.url} 失败：HTTP ${res.status}`)
  return await res.text()
}

const provPath = path.join(root, 'standards/provenance.json')
const prov = JSON.parse(fs.readFileSync(provPath, 'utf8'))
const changed = []

for (const src of SOURCES) {
  const text = await getText(src)
  if (text.length < 20_000) throw new Error(`拉取内容异常短（${text.length} 字节），中止更新以免污染规则快照`)
  const abs = path.join(root, src.file)
  const oldSha = fs.existsSync(abs) ? crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex') : null
  const newSha = crypto.createHash('sha256').update(text).digest('hex')
  fs.writeFileSync(abs, text, 'utf8')
  prov.guides[src.key].sha256 = newSha
  if (oldSha !== newSha) changed.push(src.key)
}

if (changed.length) prov.fetchedAt = new Date().toISOString()
prov.rulesCatalogSha256 = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'standards/rules-catalog.json'))).digest('hex')
fs.writeFileSync(provPath, JSON.stringify(prov, null, 2) + '\n', 'utf8')


console.log(JSON.stringify({
  changedGuides: changed,
  note: changed.length
    ? '指南原文已变化。注意：rules-catalog.json 中的中文行号（lines）与规则语义尚未自动重写——请先人工/代理核对变化章节的规则行号，再运行 `npm test` 确认 52 段官方代码块黄金测试仍零误报，最后提交更新。'
    : '两份指南快照哈希未变化（无需调整规则行号）。',
}, null, 2))
