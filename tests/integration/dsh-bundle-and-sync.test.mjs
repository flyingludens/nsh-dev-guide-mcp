import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('dsh-bundle/bin/start-mcp.sh 作为独立启动器可直接拉起 10 个工具的 stdio MCP（DSH 实际执行路径）', async () => {
  const script = path.join(ROOT, 'dsh-bundle', 'bin', 'start-mcp.sh')
  assert.ok(fs.existsSync(script))
  // 测试脚本可执行权限（owner 有 x）
  assert.ok(fs.statSync(script).mode & 0o100)

  const transport = new StdioClientTransport({ command: script, args: [], cwd: '/tmp', stderr: 'pipe' })
  const client = new Client({ name: 'bundle-test-client', version: '1.0.0' })
  try {
    await client.connect(transport)
    const { tools } = await client.listTools()
    assert.equal(tools.length, 10)
    const r = await client.callTool({ name: 'guide_checklist', arguments: { kind: 'accessibility' } })
    assert.notEqual(r.isError, true)
  } finally {
    await client.close()
  }
})

test('sync-guides 脚本离线 --from-dir 同步：未变化不改 fetchedAt，变化后更新 SHA 并保留 rulesCatalog 哈希', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-guides-test-'))
  try {
    // 拷贝最小 standards 结构到临时目录（不碰真仓库文件）
    fs.cpSync(path.join(ROOT, 'standards'), path.join(tmp, 'standards'), { recursive: true })
    const dlDir = path.join(tmp, 'dl')
    fs.mkdirSync(dlDir)
    fs.writeFileSync(path.join(dlDir, 'zh-CN__docs__design-guides.md'), fs.readFileSync(path.join(ROOT, 'standards/guides/design-guides.zh-CN.md')))
    fs.writeFileSync(path.join(dlDir, 'zh-CN__docs__coding-guides.md'), fs.readFileSync(path.join(ROOT, 'standards/guides/coding-guides.zh-CN.md')))

    const script = path.join(ROOT, 'scripts', 'sync-guides.mjs')
    const provBefore = JSON.parse(fs.readFileSync(path.join(tmp, 'standards/provenance.json'), 'utf8'))

    const r1 = JSON.parse(execFileSync(process.execPath, [script, '--project', tmp, '--from-dir', dlDir], { encoding: 'utf8' }))
    assert.deepEqual(r1.changedGuides, [])
    const prov1 = JSON.parse(fs.readFileSync(path.join(tmp, 'standards/provenance.json'), 'utf8'))
    assert.equal(prov1.fetchedAt, provBefore.fetchedAt)

    // 篡改本地下载文件（加一行注释，长度仍合法）→ 应报告 design 变化并更新 design sha
    fs.appendFileSync(path.join(dlDir, 'zh-CN__docs__design-guides.md'), '\n<!-- 测试追加的一行 -->\n')
    const r2 = JSON.parse(execFileSync(process.execPath, [script, '--project', tmp, '--from-dir', dlDir], { encoding: 'utf8' }))
    assert.deepEqual(r2.changedGuides, ['design'])
    assert.match(r2.note, /中文行号（lines）/)
    const prov2 = JSON.parse(fs.readFileSync(path.join(tmp, 'standards/provenance.json'), 'utf8'))
    const expectedSha = crypto.createHash('sha256').update(fs.readFileSync(path.join(dlDir, 'zh-CN__docs__design-guides.md'))).digest('hex')
    assert.equal(prov2.guides.design.sha256, expectedSha)
    assert.equal(prov2.guides.coding.sha256, prov1.guides.coding.sha256, '未变化的编码指南哈希保持不变')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
