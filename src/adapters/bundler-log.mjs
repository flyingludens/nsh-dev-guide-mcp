const ANSI_RE = /\x1b\[[0-9;]*m/g

/**
 * 解析 `nsh build` 的文本输出（stdout/stderr 合并或分别传入）：
 * 1. miette 错误块：`x <message>` + `,-[line:col]`，文件名为向上最近的非空非 error 行；
 * 2. 警告行：`warn <file>:<line>:<col>: <message>`（贪婪匹配文件段以兼容 Windows 盘符）。
 * 基于 nsh 0.11.0 真实输出编写（fixture：tests/fixtures/outputs/nsh-build-*.stderr.txt）。
 */
export function parseBundlerOutput(outputText) {
  const text = String(outputText || '').replace(ANSI_RE, '')
  const lines = text.split(/\r?\n/)
  const warnings = []
  const errors = []

  for (let i = 0; i < lines.length; i++) {
    const w = lines[i].match(/^warn\s+(.+):(\d+):(\d+):\s+(.*)$/)
    if (w) {
      warnings.push({
        file: w[1].trim(),
        line: Number(w[2]),
        column: Number(w[3]),
        message: w[4].trim(),
        kind: w[4].includes('takes its props apart') ? 'props-destructure' : 'other',
      })
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*x\s+(.+)$/)
    if (!m) continue
    let line = null
    let column = null
    for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
      const loc = lines[j].match(/,-\[(\d+):(\d+)\]/)
      if (loc) {
        line = Number(loc[1])
        column = Number(loc[2])
        break
      }
    }
    let file = null
    for (let j = i - 1; j >= 0 && j >= i - 6; j--) {
      const t = lines[j].trim()
      if (!t || t.startsWith('error ') || t.startsWith('Error ')) continue
      if (t.startsWith('┌') || t.startsWith(' ')) continue
      file = t
      break
    }
    const contextLines = []
    for (let j = i + 2; j < Math.min(lines.length, i + 7); j++) {
      if (lines[j].includes('`----') || lines[j].includes('`---')) break
      contextLines.push(lines[j])
    }
    errors.push({
      message: m[1].trim(),
      file,
      line,
      column,
      context: contextLines.join('\n'),
    })
  }

  return { warnings, errors }
}
