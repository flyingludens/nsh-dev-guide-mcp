import fs from 'node:fs'
import path from 'node:path'

/**
 * 在被测应用 `.nsh/guide-audit/<runId>/` 下创建隔离探针目录（.nsh 默认在 .gitignore 中且被 nsh test 扫描忽略）。
 * 调用方必须在 finally 中调用 cleanup()。
 */
export function createProbeWorkspace(appRoot, runId) {
  const baseDir = path.join(path.resolve(appRoot), '.nsh', 'guide-audit')
  const runDir = path.join(baseDir, runId)
  fs.mkdirSync(runDir, { recursive: true })

  const written = []
  return {
    runDir,
    baseDir,
    writeFile(fileName, sourceText) {
      const abs = path.join(runDir, fileName)
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, sourceText, 'utf8')
      written.push(abs)
      return abs
    },
    writtenFiles: written,
    cleanup() {
      try { fs.rmSync(runDir, { recursive: true, force: true }) } catch { /* 尽力清理 */ }
      // 若 guide-audit 父目录已空也顺手清掉，保持目录干净
      try {
        if (fs.existsSync(baseDir) && fs.readdirSync(baseDir).length === 0) fs.rmdirSync(baseDir)
      } catch { /* 忽略 */ }
    },
  }
}
