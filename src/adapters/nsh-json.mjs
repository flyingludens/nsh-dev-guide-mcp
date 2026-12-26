/**
 * 解析 `nsh check --format json` 的 stdout。
 * nsh 在有 warning 时退出码仍为 0，调用方必须根据本函数返回的 diagnostics 判断违规，不能只看退出码。
 */
export function parseNshCheckJson(stdoutText) {
  const text = String(stdoutText || '').trim()
  if (!text) throw new Error('nsh check 的 stdout 为空，没有输出 JSON 诊断')
  let obj
  try {
    obj = JSON.parse(text)
  } catch (err) {
    throw new Error(`nsh check 的 stdout 不是合法 JSON（开头 200 字符：${text.slice(0, 200)}）`)
  }
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.diagnostics)) {
    throw new Error('nsh check JSON 缺少 diagnostics 数组，格式与预期不符')
  }
  return {
    version: obj.version ?? 1,
    ok: obj.ok === true && obj.errors === 0,
    root: obj.root || null,
    errors: Number(obj.errors || 0),
    warnings: Number(obj.warnings || 0),
    diagnostics: obj.diagnostics.map((d) => ({
      code: String(d.code || ''),
      severity: d.severity === 'error' ? 'error' : 'warning',
      source: d.source || 'unknown',
      file: d.file ?? null,
      line: typeof d.line === 'number' ? d.line : null,
      column: typeof d.column === 'number' ? d.column : null,
      message: String(d.message || ''),
    })),
  }
}

/** 解析 `nsh test --reporter json` 的 stdout（stderr 的 warn 与 console.log 由调用方单独处理）。 */
export function parseNshTestJson(stdoutText) {
  const text = String(stdoutText || '').trim()
  if (!text) throw new Error('nsh test 的 stdout 为空（--reporter json 应输出单个 JSON 文档）')
  let obj
  try {
    obj = JSON.parse(text)
  } catch {
    throw new Error(`nsh test stdout 不是合法 JSON（开头 200 字符：${text.slice(0, 200)}）`)
  }
  if (!obj || !Array.isArray(obj.files)) {
    throw new Error('nsh test JSON 缺少 files 数组')
  }
  return {
    version: obj.version ?? 1,
    ok: obj.ok === true,
    summary: obj.summary || {},
    files: obj.files,
  }
}

/** 从 stderr 提取 NSH 运行时警告（warn ...）、unknown classes 与引擎错误行，保留原文。 */
export function extractRuntimeWarnings(stderrText) {
  const lines = String(stderrText || '').split(/\r?\n/)
  const out = []
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('warn ')) {
      out.push({ kind: 'warn', message: line })
      continue
    }
    if (line.includes('unknown classes:')) {
      out.push({ kind: 'unknown-classes', message: line })
      continue
    }
    if (line.includes('potential infinite loop')) {
      out.push({ kind: 'infinite-loop', message: line })
    }
  }
  return out
}
