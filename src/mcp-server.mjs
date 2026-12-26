#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  McpError,
  ErrorCode,
} from '@modelcontextprotocol/sdk/types.js'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { MCP_TOOLS, callTool } from './services/mcp-tools.mjs'
import { logInfo } from './infra/logger.mjs'

const SERVER_INFO = { name: 'nsh-dev-guide-mcp', version: '0.1.0' }

export function createMcpServer() {
  const server = new Server(SERVER_INFO, {
    capabilities: { tools: {} },
  })

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: MCP_TOOLS,
  }))

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params?.name
    const args = request.params?.arguments ?? {}
    try {
      const result = await callTool(name, args)
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        structuredContent: result,
      }
    } catch (err) {
      if (err?.code === 'ERR_UNKNOWN_TOOL') {
        throw new McpError(ErrorCode.InvalidParams, err.message)
      }
      // 参数错误与业务/环境问题统一转成 isError 文本给调用方，不带内部堆栈刷屏
      const msg = err && typeof err.message === 'string' ? err.message : String(err)
      return {
        content: [{ type: 'text', text: msg }],
        isError: true,
      }
    }
  })

  return server
}

export async function main() {
  const server = createMcpServer()
  const transport = new StdioServerTransport()
  await server.connect(transport)
  logInfo(`${SERVER_INFO.name} v${SERVER_INFO.version} 已启动（stdio，${MCP_TOOLS.length} 个工具）`)

  const shutdown = async () => {
    try {
      await server.close()
    } finally {
      process.exit(0)
    }
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

const isMain = (() => {
  try {
    return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
  } catch {
    return false
  }
})()

if (isMain) {
  main().catch((err) => {
    process.stderr.write(`[nsh-dev-guide-mcp] 启动失败：${err?.stack || err}\n`)
    process.exit(1)
  })
}
