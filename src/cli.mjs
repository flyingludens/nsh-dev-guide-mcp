#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { callTool, MCP_TOOLS } from './services/mcp-tools.mjs'
import { runStaticProjectAudit } from './services/static-audit.mjs'
import { runProjectAudit } from './services/project-audit-service.mjs'

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]
    if (!tok.startsWith('--')) {
      out._.push(tok)
      continue
    }
    const eq = tok.indexOf('=')
    if (eq !== -1) {
      out[tok.slice(2, eq)] = tok.slice(eq + 1)
      continue
    }
    const key = tok.slice(2)
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next
      i++
    } else {
      out[key] = true
    }
  }
  return out
}

const USAGE = `nsh-dev-guide-mcp CLI

用法:
  node src/cli.mjs list-rules [--guide design|coding] [--level must|should] [--mode auto|proxy|manual] [--engine ast-tsx]
  node src/cli.mjs lookup --query "颜色 token" [--limit 10]
  node src/cli.mjs lookup --rule-ids design/color-semantic-only,code/theme-token-source
  node src/cli.mjs checklist --kind pre-code|motion-inventory|finishing|accessibility|implementation|new-project [--group 圆角]
  node src/cli.mjs standard
  node src/cli.mjs audit-native --project <NSH项目目录> [--with-tests] [--max-findings 100]
  node src/cli.mjs advise --goal "<任务描述>" [--kind screen|component|...] [--project <项目目录>] [--stage new|existing] [--mode tsx|rust] [--max-chars 48000]
  node src/cli.mjs audit-samples --project <NSH项目目录> [--component <导出组件名>]
  node src/cli.mjs emit-tests --project <NSH项目目录> --out-dir <导出目录> [--component 名称] [--overwrite]
  node src/cli.mjs audit --project <NSH项目目录> [--mode fast|static] [--no-project-tests] [--max-findings 100] [--timeout-ms 240000]
  node src/cli.mjs audit-static --project <NSH项目目录> [--scope all|design|coding] [--max-findings 100]
  node src/cli.mjs check-code --file <TSX或Rust文件路径> [--role ui|feature|store|theme]
  node src/cli.mjs check-code --code "<代码文本>" [--filename pages/Test.tsx] [--role feature]

说明: audit-native 执行 nsh check 与隔离目录 nsh build（可选 nsh test）脚本门禁。
      audit-static 运行 96 个静态检测器（TSX/Rust AST、项目分层与配置、动效清单等），只读源码、不修改任何文件。
      check-code 直接对文件或代码字符串做内存静态检查（开发期预检）。
      存在 error 级 finding（或有执行错误）时退出码为 1；参数错误退出码为 2。
      所有子命令输出均为格式化 JSON。
`

async function runCli() {
  const args = parseArgs(process.argv.slice(2))
  const cmd = args._[0]
  if (!cmd || cmd === 'help' || args.help) {
    process.stdout.write(USAGE)
    process.exit(cmd ? 0 : 2)
  }

  let toolName
  let toolArgs
  switch (cmd) {
    case 'list-rules':
      toolName = 'list_rules'
      toolArgs = {
        ...(args.guide ? { guide: args.guide } : {}),
        ...(args.level ? { level: args.level } : {}),
        ...(args.mode ? { mode: args.mode } : {}),
        ...(args.engine ? { engine: args.engine } : {}),
      }
      break
    case 'lookup':
      toolName = 'guide_lookup'
      toolArgs = {
        ...(args.query ? { query: String(args.query) } : {}),
        ...(args['rule-ids'] ? { ruleIds: String(args['rule-ids']).split(',').map((s) => s.trim()).filter(Boolean) } : {}),
        ...(args.guide ? { guide: args.guide } : {}),
        ...(args.level ? { level: args.level } : {}),
        ...(args.limit ? { limit: Number(args.limit) } : {}),
      }
      break
    case 'checklist':
      toolName = 'guide_checklist'
      toolArgs = {
        kind: String(args.kind || ''),
        ...(args.group ? { group: args.group } : {}),
        ...(args['max-items'] ? { maxItems: Number(args['max-items']) } : {}),
      }
      break
    case 'standard':
      toolName = 'get_standard'
      toolArgs = {}
      break
    case 'audit-native':
      toolName = 'audit_native_gates'
      toolArgs = {
        path: String(args.project || '.'),
        runTests: args['with-tests'] === true || args['with-tests'] === 'true',
        ...(args['max-findings'] ? { maxFindings: Number(args['max-findings']) } : {}),
      }
      break
    case 'advise': {
      toolName = 'guide_advise'
      toolArgs = {
        goal: String(args.goal || args._[1] || ''),
        ...(args.kind ? { kind: args.kind } : {}),
        ...(args.project ? { projectPath: String(args.project) } : {}),
        ...(args['max-chars'] ? { maxChars: Number(args['max-chars']) } : {}),
        ...(args.stage ? { projectStage: String(args.stage) } : {}),
        ...(args.mode ? { mode: String(args.mode) } : {}),
      }
      break
    }
    case 'audit-samples': {
      toolName = 'audit_component_samples'
      toolArgs = {
        path: String(args.project || '.'),
        ...(args.component ? { component: String(args.component) } : {}),
      }
      break
    }
    case 'emit-tests': {
      toolName = 'audit_emit_tests'
      toolArgs = {
        path: String(args.project || '.'),
        outputDir: String(args['out-dir'] || args.outputDir || ''),
        ...(args.component ? { component: String(args.component) } : {}),
        overwrite: args.overwrite === true || args.overwrite === 'true',
      }
      break
    }
    case 'audit': {
      const r = await runProjectAudit({
        path: String(args.project || '.'),
        mode: args.mode ? String(args.mode) : 'fast',
        runProjectTests: !(args['no-project-tests'] === true || args['no-project-tests'] === 'true'),
        ...(args['max-findings'] ? { maxFindings: Number(args['max-findings']) } : {}),
        ...(args['timeout-ms'] ? { timeoutMs: Number(args['timeout-ms']) } : {}),
      })
      process.stdout.write(JSON.stringify(r, null, 2) + '\n')
      process.exit(r.ok ? 0 : 1)
      return
    }
    case 'audit-static': {
      const projectDir = path.resolve(String(args.project || '.'))
      const result = runStaticProjectAudit(projectDir, {
        ...(args.scope ? { scope: args.scope } : {}),
      })
      const cap = args['max-findings'] ? Number(args['max-findings']) : 100
      const out = {
        scope: 'static-ast',
        scopeNote: '仅运行静态 AST/配置/文档规则；未执行的原生门禁与运行时样例测试见 coverage（未执行项不计通过）。完整运行时样例矩阵由 audit_project（或本 CLI 的 audit 默认 fast 模式）提供。',
        ok: !result.hasErrorFindings,
        ...result,
        findings: result.findings.slice(0, cap),
        totalFindingsBeforeCap: result.findings.length,
      }
      process.stdout.write(JSON.stringify(out, null, 2) + '\n')
      process.exit(result.hasErrorFindings ? 1 : 0)
      return
    }
    case 'check-code': {
      toolName = 'guide_check_code'
      toolArgs = {
        ...(args.file
          ? { files: [{ path: String(args.file), text: fs.readFileSync(String(args.file), 'utf8') }] }
          : { code: String(args.code || ''), filename: args.filename || 'draft.tsx' }),
        ...(args.role ? { roleHint: args.role } : {}),
        ...(args.scope ? { scope: args.scope } : {}),
        ...(args['rule-ids'] ? { ruleIds: String(args['rule-ids']).split(',').map((s) => s.trim()) } : {}),
      }
      break
    }
    default:
      process.stderr.write(`未知子命令 "${cmd}"\n\n${USAGE}`)
      process.exit(2)
  }

  try {
    const result = await callTool(toolName, toolArgs)
    process.stdout.write(JSON.stringify(result, null, 2) + '\n')
    if ((cmd === 'audit-native' || cmd === 'check-code') && result.ok === false) process.exit(1)
    process.exit(0)
  } catch (err) {
    process.stderr.write(`错误：${err?.message || String(err)}\n`)
    process.exit(2)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli().catch((err) => {
    process.stderr.write(`未处理错误：${err?.stack || err}\n`)
    process.exit(2)
  })
}

export { MCP_TOOLS }
