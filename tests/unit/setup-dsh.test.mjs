import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { buildCordisPatchYaml, generateLocalPatch, REPO_ROOT } from '../../scripts/setup-dsh-bundle.mjs'

test('DSH bundle 模板不含个人绝对路径；生成脚本产出当前机器可用的 cordis.patch.yml', () => {
  const tpl = fs.readFileSync(path.join(REPO_ROOT, 'dsh-bundle/cordis.patch.example.yml'), 'utf8')
  assert.ok(!tpl.includes('/Users/'), '提交的模板不得硬编码开发者个人目录路径')
  assert.ok(tpl.includes('__START_MCP_SH_ABSOLUTE_PATH__'))
  assert.throws(() => buildCordisPatchYaml(tpl, 'relative/start-mcp.sh'), /绝对路径/)

  const res = generateLocalPatch(REPO_ROOT)
  const generated = fs.readFileSync(res.targetPath, 'utf8')
  assert.ok(generated.includes(`command: ${path.join(REPO_ROOT, 'dsh-bundle', 'bin', 'start-mcp.sh')}`))
  assert.ok(!generated.includes('__START_MCP_SH_ABSOLUTE_PATH__'))
  assert.ok(fs.existsSync(res.commandPath) && (fs.statSync(res.commandPath).mode & 0o111), 'start-mcp.sh 应有可执行权限')

  // CLI 子进程方式再跑一次也应成功（模拟用户 npm run setup:dsh）
  const out = execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts/setup-dsh-bundle.mjs')], { encoding: 'utf8' })
  assert.equal(JSON.parse(out).ok, true)
})
