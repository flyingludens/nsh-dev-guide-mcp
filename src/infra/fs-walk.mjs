import fs from 'node:fs'
import path from 'node:path'

const DEFAULT_SKIP_DIRS = new Set(['.git', '.nsh', 'node_modules', 'target', 'dist', 'build', '.cache'])

/**
 * 同步遍历项目源码文件（排序保证审计结果顺序稳定）。
 * 遇到子目录里也有自己的 nsh.json 时视作嵌套独立应用跳过，除非显式 allowNestedApps。
 * 返回相对于 rootDir 的 POSIX 风格路径。
 */
export function walkSourceFiles(rootDir, options = {}) {
  const {
    extensions = ['.ts', '.tsx', '.js', '.jsx', '.rs', '.json', '.md'],
    includeTests = true,
    allowNestedApps = false,
    extraSkipDirs = [],
  } = options

  const root = path.resolve(rootDir)
  const skipDirs = new Set([...DEFAULT_SKIP_DIRS, ...extraSkipDirs])
  const out = []

  function visit(dirAbs, relDir) {
    let entries
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const name = entry.name
      if (entry.isSymbolicLink()) continue
      const abs = path.join(dirAbs, name)
      const rel = relDir ? `${relDir}/${name}` : name
      if (entry.isDirectory()) {
        if (skipDirs.has(name) || name.startsWith('.git')) continue
        if (!allowNestedApps && fs.existsSync(path.join(abs, 'nsh.json'))) continue
        visit(abs, rel)
        continue
      }
      if (!entry.isFile()) continue
      const ext = path.extname(name).toLowerCase()
      if (!extensions.includes(ext)) continue
      if (!includeTests && /\.(test|spec)\.[cm]?[jt]sx?$/.test(name)) continue
      out.push(rel)
    }
  }

  visit(root, '')
  return out
}

/**
 * 把以 root 为基准的相对路径规范成通用 POSIX 路径（报告内跨平台一致）。
 */
export function toPosix(p) {
  return String(p).split(path.sep).join('/')
}
