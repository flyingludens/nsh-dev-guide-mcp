// MCP stdio 下 stdout 只承载协议帧，任何诊断日志都只能写 stderr。
export function logInfo(message) {
  process.stderr.write(`[nsh-dev-guide-mcp] ${String(message)}\n`)
}

export function logError(message) {
  process.stderr.write(`[nsh-dev-guide-mcp] ERROR ${String(message)}\n`)
}
