import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getRuleById } from '../rules/registry.mjs'
import { mergeAndSortFindings } from '../domain/finding.mjs'
import { runNshCheck, runNshBuild, runProjectTests } from '../runner/nsh-cli.mjs'
import { extractRuntimeWarnings } from '../adapters/nsh-json.mjs'
import { removeDirSafe } from '../runner/nsh-cli.mjs'

export function findManifestDir(startPath) {
  const abs = path.resolve(startPath)
  let stat
  try {
    stat = fs.statSync(abs)
  } catch {
    throw Object.assign(new Error(`路径不存在：${abs}`), { code: 'ERR_INVALID_PARAMS' })
  }
  let dir = stat.isDirectory() ? abs : path.dirname(abs)
  const stopAt = path.parse(dir).root
  while (true) {
    if (fs.existsSync(path.join(dir, 'nsh.json'))) return dir
    if (dir === stopAt) break
    dir = path.dirname(dir)
  }
  throw Object.assign(new Error(`从 ${abs} 向上找不到 nsh.json，请确认这是 Native Shell 应用目录`), { code: 'ERR_INVALID_PARAMS' })
}

function makeFindingFromCatalog(ruleId, overrides) {
  const meta = getRuleById(ruleId)
  return {
    ruleId,
    sharedGroup: meta?.sharedGroup,
    guide: meta ? [meta.guide] : ['coding'],
    title: meta?.title || ruleId,
    level: meta?.level || 'must',
    mode: 'auto',
    severity: overrides.severity || meta?.severity || 'error',
    origin: overrides.origin || 'native',
    location: overrides.location || {},
    locationKind: overrides.locationKind || (overrides.location?.file ? 'exact' : 'runtime-node'),
    message: overrides.message,
    evidence: overrides.evidence || {},
    fix: overrides.fix || {},
    ...(overrides.relatedRuleIds ? { relatedRuleIds: overrides.relatedRuleIds } : {}),
  }
}

const CHECK_CODE_NOTES = {
  'nsh-unknown-class': 'Tailwind 类或应用主题中都未定义该类。运行期拼接的类名静态检查看不到，运行探针阶段会补查。',
  'nsh-invalid-shader': 'Shader 的 WGSL 源码编译失败。',
  'nsh-locale': '多语言翻译缺少某个语言的键，或不同语言之间的 %{name} 占位符不一致。',
  'nsh-fs-root': 'capabilities.fs 中配置的根目录在某些平台上不会授予任何权限。',
  'nsh-tsconfig': 'tsconfig.json 没有继承 ./.nsh/tsconfig.json，会丢失 NSH 的 JSX/moduleResolution/paths 设置。',
  'nsh-nshm-requirement': 'nsh.json 中声明的 nshm 版本早于代码实际用到的 API 首次提供的版本。',
}

/**
 * 原生门禁审计（脚本执行 nsh check + 隔离 nsh build [+ 可选 nsh test]）：
 * 不触碰用户源码，build 输出放到系统临时目录并在 finally 中删除。
 * 返回结果明确标注 scope='native-gates'，未执行的 AST/运行时规则绝不算 passed。
 */
export async function runNativeAudit({ path: startPath, runTests = false, timeoutMs = 120_000 }) {
  const appRoot = findManifestDir(startPath)
  const startedAt = Date.now()
  const executionErrors = []
  const findingsRaw = []
  const coverage = []

  // 1) nsh check --format json
  const check = await runNshCheck(appRoot, { timeoutMs: Math.min(timeoutMs, 60_000) })
  if (check.spawnError || check.timedOut || !check.parsed) {
    executionErrors.push({
      stage: 'nsh-check',
      command: check.command,
      message: check.spawnError || (check.timedOut ? 'nsh check 超时' : check.parseError || 'nsh check 未返回有效 JSON'),
      stderrTail: check.stderrTail,
      rawStdoutTail: check.rawStdoutTail,
    })
    coverage.push({
      ruleId: 'code/native-check-types-and-classes',
      status: 'notCovered',
      findingsCount: 0,
      reason: check.spawnError ? `找不到 nsh 可执行文件：${check.spawnError}` : 'nsh check 未正常产出 JSON 诊断，详见 executionErrors',
    })
  } else {
    for (const d of check.parsed.diagnostics) {
      const isErr = d.severity === 'error'
      const loc = d.file ? { file: d.file, line: d.line, column: d.column } : {}
      const note = CHECK_CODE_NOTES[d.code] || ''
      findingsRaw.push(makeFindingFromCatalog('code/native-check-types-and-classes', {
        severity: isErr ? 'error' : 'warn',
        origin: 'native-check',
        location: loc,
        locationKind: d.file ? 'exact' : 'candidate',
        message: `[${d.code}] ${d.message}${note ? '（' + note + '）' : ''}`,
        evidence: { nativeCode: d.code, nativeSource: d.source, severityFromNsh: d.severity, root: check.parsed.root },
        fix: d.code === 'nsh-tsconfig' ? { suggestion: '让 tsconfig.json 保留 "extends": "./.nsh/tsconfig.json"。' } : {},
      }))
    }
    coverage.push({
      ruleId: 'code/native-check-types-and-classes',
      status: findingsRaw.length ? 'violated' : 'passed',
      findingsCount: findingsRaw.length,
      checkedDiagnostics: check.parsed.diagnostics.length,
      reason: findingsRaw.length ? null : undefined,
    })
  }

  // 2) nsh build 隔离输出到系统临时目录，finally 删除
  const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsh-guide-build-'))
  let buildResult
  try {
    buildResult = await runNshBuild(appRoot, { outDir: tmpBuildDir, timeoutMs })
  } finally {
    removeDirSafe(tmpBuildDir)
  }

  let nativeBuildFindingCount = 0
  if (buildResult.spawnError || buildResult.timedOut) {
    executionErrors.push({
      stage: 'nsh-build',
      command: buildResult.command,
      message: buildResult.spawnError || `nsh build 超时（>${timeoutMs}ms）`,
      stderrTail: buildResult.stderrTail,
    })
  } else {
    for (const e of buildResult.errors) {
      nativeBuildFindingCount++
      findingsRaw.push(makeFindingFromCatalog('code/native-build-bundle-errors-and-warnings', {
        severity: 'error',
        origin: 'native-build',
        location: e.file ? { file: e.file, line: e.line, column: e.column } : {},
        locationKind: e.file ? 'exact' : 'candidate',
        message: `[bundler 错误] ${e.message}`,
        evidence: { context: e.context, stderrTail: buildResult.stderrTail },
      }))
    }
    // 如果退出码非零但没解析出 miette 块，把原始 stderr 作为一条构建失败报告，绝不漏报
    if (buildResult.exitCode !== 0 && buildResult.errors.length === 0) {
      nativeBuildFindingCount++
      findingsRaw.push(makeFindingFromCatalog('code/native-build-bundle-errors-and-warnings', {
        severity: 'error',
        origin: 'native-build',
        message: `nsh build 退出码为 ${buildResult.exitCode}，原始输出：${buildResult.stderrTail.slice(-600)}`,
        evidence: { stderrTail: buildResult.stderrTail, stdoutTail: buildResult.stdoutTail },
      }))
    }
    for (const w of buildResult.warnings) {
      const isProps = w.kind === 'props-destructure'
      nativeBuildFindingCount++
      findingsRaw.push(makeFindingFromCatalog('code/native-build-bundle-errors-and-warnings', {
        severity: 'warn',
        origin: 'native-build',
        location: { file: w.file, line: w.line, column: w.column },
        message: `[bundler 警告] ${w.message}`,
        relatedRuleIds: isProps ? ['code/no-body-destructure-props'] : [],
        evidence: { warningKind: w.kind, note: '官方 skill 要求每一条 bundler warn 都作为 finding 处理' },
        fix: isProps ? { suggestion: '参数改为接收 props，在使用处读 props.xxx，不要解构参数。' } : {},
      }))
    }
  }

  coverage.push({
    ruleId: 'code/native-build-bundle-errors-and-warnings',
    status: buildResult.spawnError || buildResult.timedOut ? 'notCovered' : nativeBuildFindingCount > 0 ? 'violated' : 'passed',
    findingsCount: nativeBuildFindingCount,
    ...(buildResult.spawnError || buildResult.timedOut ? { reason: 'nsh build 未能执行或超时' } : {}),
  })

  // 3) 可选：项目现有 nsh test 回归
  if (runTests) {
    const tests = await runProjectTests(appRoot, { timeoutMs })
    let testFindingCount = 0
    if (tests.parsed) {
      for (const f of tests.parsed.files) {
        for (const t of f.tests || []) {
          if (t.status === 'failed') {
            testFindingCount++
            findingsRaw.push(makeFindingFromCatalog('code/test-and-lint-native-gates', {
              severity: 'error',
              origin: 'native-test',
              location: t.failure?.location ? { file: t.failure.location.file || f.file, line: t.failure.location.line, column: t.failure.location.column } : { file: f.file },
              message: `测试失败：${t.name} — ${t.failure?.message || '未提供失败信息'}`,
              evidence: { testName: t.name, code: t.failure?.code, screen: t.failure?.screen, stack: t.failure?.stack },
            }))
          }
        }
      }
      for (const rw of extractRuntimeWarnings(tests.stderrTail)) {
        testFindingCount++
        findingsRaw.push(makeFindingFromCatalog('code/runtime-warn-view-text-and-style-keys', {
          severity: rw.kind === 'warn' ? 'warn' : 'error',
          origin: 'runtime-warn',
          message: `运行期引擎输出：${rw.message}`,
          evidence: { kind: rw.kind },
        }))
      }
      coverage.push({
        ruleId: 'code/test-and-lint-native-gates',
        status: testFindingCount > 0 || tests.timedOut || tests.exitCode !== 0 ? 'violated' : 'passed',
        findingsCount: testFindingCount,
        summary: tests.parsed.summary,
      })
    } else {
      executionErrors.push({ stage: 'nsh-test', message: tests.spawnError || tests.parseError || 'nsh test 未返回 JSON', stderrTail: tests.stderrTail })
      coverage.push({ ruleId: 'code/test-and-lint-native-gates', status: 'notCovered', findingsCount: 0, reason: 'nsh test 未正常完成，详见 executionErrors' })
    }
  } else {
    coverage.push({ ruleId: 'code/test-and-lint-native-gates', status: 'notCovered', findingsCount: 0, reason: '本次调用未开启 runTests（默认只跑 check 与 build 门禁）' })
  }

  // 明确声明范围之外的规则不计入本次执行
  const outOfScopeRuleCount = 142 - coverage.length
  const findings = mergeAndSortFindings(findingsRaw)
  const errorCount = findings.filter((f) => f.severity === 'error').length

  return {
    scope: 'native-gates',
    scopeNote: '本报告执行了 nsh check、隔离目录 nsh build' + (runTests ? '、nsh test' : '') + '。仅覆盖原生门禁脚本；未执行的其他规则不计为通过（完整审计请用 audit_project）。',
    ok: errorCount === 0 && executionErrors.length === 0,
    appRoot,
    elapsedMs: Date.now() - startedAt,
    summary: {
      findingsTotal: findings.length,
      errors: errorCount,
      warnings: findings.filter((f) => f.severity === 'warn').length,
      info: findings.filter((f) => f.severity === 'info').length,
      rulesPassed: coverage.filter((c) => c.status === 'passed').length,
      rulesViolated: coverage.filter((c) => c.status === 'violated').length,
      rulesNotCovered: coverage.filter((c) => c.status === 'notCovered').length + outOfScopeRuleCount,
    },
    executionErrors,
    coverage,
    outOfScope: {
      ruleCount: outOfScopeRuleCount,
      reason: 'M1 原生门禁阶段尚未接入 TSX/Rust AST 全量规则与 nsh/test 样例探针（分别在 M2、M3/M4 里程碑交付）',
    },
    findings,
  }
}
