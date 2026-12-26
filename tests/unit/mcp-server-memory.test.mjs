import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpError } from '@modelcontextprotocol/sdk/types.js'
import { createMcpServer } from '../../src/mcp-server.mjs'

async function connectedClient() {
  const server = createMcpServer()
  const client = new Client({ name: 'test-client', version: '1.0.0' })
  const [clientT, serverT] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverT), client.connect(clientT)])
  return { client, close: async () => { await client.close(); await server.close() } }
}

test('MCP Server 在内存传输上列出 已完整实现的 10 个工具（不暴露未完成的占位工具）', async () => {
  const { client, close } = await connectedClient()
  try {
    const { tools } = await client.listTools()
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      'audit_component_samples', 'audit_emit_tests', 'audit_native_gates', 'audit_project', 'get_standard', 'guide_advise', 'guide_check_code', 'guide_checklist', 'guide_lookup', 'list_rules',
    ].sort())
    for (const t of tools) {
      assert.equal(t.inputSchema.type, 'object')
      assert.ok(t.description.length > 20)
    }
  } finally {
    await close()
  }
})

test('tools/call 成功返回结构化结果与 text JSON；并发 12 个调用全部返回匹配结果', async () => {
  const { client, close } = await connectedClient()
  try {
    const r = await client.callTool({ name: 'guide_lookup', arguments: { ruleIds: ['design/color-semantic-only'] } })
    assert.notEqual(r.isError, true)
    const data = JSON.parse(r.content[0].text)
    assert.equal(data.rules[0].id, 'design/color-semantic-only')
    assert.deepEqual(r.structuredContent, data)

    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => client.callTool({ name: 'list_rules', arguments: { guide: i % 2 === 0 ? 'design' : 'coding' } })),
    )
    results.forEach((res, i) => {
      const parsed = JSON.parse(res.content[0].text)
      assert.equal(parsed.rules.every((rule) => rule.guide === (i % 2 === 0 ? 'design' : 'coding')), true)
    })
  } finally {
    await close()
  }
})

test('参数错误返回 isError=true 人话提示；未知工具抛 InvalidParams McpError；服务保持可用', async () => {
  const { client, close } = await connectedClient()
  try {
    const bad1 = await client.callTool({ name: 'guide_lookup', arguments: {} })
    assert.equal(bad1.isError, true)
    assert.match(bad1.content[0].text, /query|ruleIds/)

    const bad2 = await client.callTool({ name: 'guide_checklist', arguments: { kind: 'nope' } })
    assert.equal(bad2.isError, true)
    assert.match(bad2.content[0].text, /kind/)

    const bad3 = await client.callTool({ name: 'guide_checklist', arguments: { kind: 'finishing', group: '不存在组' } })
    assert.equal(bad3.isError, true)
    assert.match(bad3.content[0].text, /没有分组/)

    await assert.rejects(
      client.callTool({ name: 'tool_does_not_exist', arguments: {} }),
      (err) => {
        assert.equal(err instanceof McpError, true)
        assert.equal(err.code, -32602)
        return true
      },
    )

    const ok = await client.callTool({ name: 'get_standard', arguments: {} })
    assert.notEqual(ok.isError, true)
    assert.equal(JSON.parse(ok.content[0].text).ruleCount, 144)
  } finally {
    await close()
  }
})
