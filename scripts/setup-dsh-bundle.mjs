#!/usr/bin/env node
/**
 * 从模板生成当前机器可用的 dsh-bundle/cordis.patch.yml（绝对路径指向本机仓库的启动脚本）。
 * 原因：cordis.patch.yml 的 stdio command 必须指向真实存在的可执行脚本，而每台电脑克隆仓库的位置不同，
 * 所以把模板提交进 git、把机器相关的 cordis.patch.yml 放进 .gitignore 由本脚本生成。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function buildCordisPatchYaml(templateText, commandPathAbs) {
  if (!path.isAbsolute(commandPathAbs)) throw new Error(`command 必须是绝对路径，收到：${commandPathAbs}`)
  const out = String(templateText).replaceAll('__START_MCP_SH_ABSOLUTE_PATH__', commandPathAbs)
  if (out.includes('__START_MCP_SH_ABSOLUTE_PATH__') === true && !String(templateText).includes('__START_MCP_SH_ABSOLUTE_PATH__')) {
    throw new Error('模板格式异常')
  }
  if (!out.includes(`command: ${commandPathAbs}`)) throw new Error('替换失败：生成文本中未找到目标 command 路径')
  return out
}

export function generateLocalPatch(repoRoot = REPO_ROOT) {
  const bundleDir = path.join(repoRoot, 'dsh-bundle')
  const templatePath = path.join(bundleDir, 'cordis.patch.example.yml')
  const targetPath = path.join(bundleDir, 'cordis.patch.yml')
  const scriptAbs = path.join(bundleDir, 'bin', 'start-mcp.sh')

  if (!fs.existsSync(scriptAbs)) throw new Error(`缺少启动脚本：${scriptAbs}`)
  fs.chmodSync(scriptAbs, 0o755)
  const yaml = buildCordisPatchYaml(fs.readFileSync(templatePath, 'utf8'), scriptAbs)
  fs.writeFileSync(targetPath, yaml, 'utf8')
  return { targetPath, commandPath: scriptAbs, serverName: 'nsh-dev-guide-mcp' }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const res = generateLocalPatch()
    process.stdout.write(`${JSON.stringify({ ok: true, ...res, nextStep: `在 DSH 的 Plugins → Add plugin 选择 ${path.dirname(res.targetPath)}（或 plugin_manager install_bundle target 传该目录）。` }, null, 2)}\n`)
  } catch (e) {
    process.stderr.write(`[setup-dsh] 失败：${e.message}\n`)
    process.exit(1)
  }
}
