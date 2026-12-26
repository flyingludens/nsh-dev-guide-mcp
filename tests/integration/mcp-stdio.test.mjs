import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SERVER_PATH = path.join(ROOT, 'src', 'mcp-server.mjs')

test('真实 stdio 子进程与官方 Client 完整握手、并发调用与 CLI 输出可解析', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH],
    stderr: 'pipe',
  })
  const client = new Client({ name: 'stdio-e2e-client', version: '1.0.0' })
  await client.connect(transport)
  try {
    assert.equal(client.getServerVersion()?.name, 'nsh-dev-guide-mcp')
    const { tools } = await client.listTools()
    assert.equal(tools.length, 10)

    const calls = await Promise.all([
      client.callTool({ name: 'list_rules', arguments: { guide: 'design', mode: 'auto' } }),
      client.callTool({ name: 'guide_checklist', arguments: { kind: 'finishing' } }),
      client.callTool({ name: 'guide_lookup', arguments: { query: 'SharedString Rust' } }),
      client.callTool({ name: 'guide_lookup', arguments: {} }),
    ])
    const listRes = JSON.parse(calls[0].content[0].text)
    assert.ok(listRes.total > 40 && listRes.rules.every((r) => r.guide === 'design' && r.mode === 'auto'))

    const checklistRes = JSON.parse(calls[1].content[0].text)
    assert.equal(checklistRes.groups.length, 15)

    const lookupRes = JSON.parse(calls[2].content[0].text)
    assert.ok(lookupRes.rules.some((r) => r.id === 'code/rust-shared-string-for-ui-text'))

    assert.equal(calls[3].isError, true)
  } finally {
    await client.close()
  }

  // CLI 子命令作为独立脚本调用输出纯 JSON
  const { execFileSync } = await import('node:child_process')
  const out = execFileSync(process.execPath, [path.join(ROOT, 'src/cli.mjs'), 'list-rules', '--guide', 'coding', '--mode', 'manual'], { encoding: 'utf8' })
  const parsed = JSON.parse(out)
  assert.equal(parsed.rules.length, 0, '编码指南当前没有独立 manual 规则，全部 manual 在检查表项里跟踪')
  assert.equal(parsed.catalogTotal, 144)
})
