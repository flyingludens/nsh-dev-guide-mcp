import path from 'node:path'
import fs from 'node:fs'
import { runCommand, commandExists } from '../infra/proc.mjs'
import { parseNshCheckJson, parseNshTestJson } from '../adapters/nsh-json.mjs'
import { parseBundlerOutput } from '../adapters/bundler-log.mjs'

export function nshBinary(env = process.env) {
  return env.NSH_BINARY || 'nsh'
}

/**
 * 执行 `nsh check --format json`。若 nsh 进程本身异常导致 stdout 不是 JSON，返回 ok:false + executionError 而不是抛裸异常。
 */
export async function runNshCheck(appDir, options = {}) {
  const runner = options.runner || runCommand
  const res = await runner(nshBinary(options.env), ['check', '--format', 'json'], {
    cwd: appDir,
    timeoutMs: options.timeoutMs ?? 60_000,
  })
  let parsed = null
  let parseError = null
  try {
    parsed = parseNshCheckJson(res.stdout)
  } catch (err) {
    parseError = err.message
  }
  return {
    ok: res.code === 0 && res.timedOut === false && !res.spawnError && parsed ? parsed.ok : false,
    exitCode: res.code,
    timedOut: res.timedOut,
    spawnError: res.spawnError,
    elapsedMs: res.elapsedMs,
    command: `${nshBinary(options.env)} check --format json`,
    parsed,
    parseError,
    rawStdoutTail: res.stdout.slice(-2000),
    stderrTail: res.stderr.slice(-3000),
  }
}

/**
 * 执行 `nsh build -o <outDir>`，强制把构建产物隔离到指定临时目录，不触碰用户默认 .nsh/out。
 */
export async function runNshBuild(appDir, options = {}) {
  const runner = options.runner || runCommand
  const outDir = path.resolve(appDir, options.outDir)
  const args = ['build', '-o', outDir]
  if (options.entry) args.push(options.entry)
  const res = await runner(nshBinary(options.env), args, {
    cwd: appDir,
    timeoutMs: options.timeoutMs ?? 120_000,
  })
  // bundler 同时向 stdout/stderr 打进度与诊断，合并解析
  const logs = parseBundlerOutput(`${res.stdout}\n${res.stderr}`)
  return {
    ok: res.code === 0 && !res.timedOut && !res.spawnError,
    exitCode: res.code,
    timedOut: res.timedOut,
    spawnError: res.spawnError,
    elapsedMs: res.elapsedMs,
    outDir,
    command: `${nshBinary(options.env)} ${args.join(' ')}`,
    errors: logs.errors,
    warnings: logs.warnings,
    stdoutTail: res.stdout.slice(-2000),
    stderrTail: res.stderr.slice(-4000),
  }
}

/**
 * 运行项目自身已有的 `nsh test --reporter json`（不传路径，默认扫描应用测试并忽略 .nsh 隐藏目录）。
 */
export async function runProjectTests(appDir, options = {}) {
  const runner = options.runner || runCommand
  const res = await runner(nshBinary(options.env), ['test', '--reporter', 'json'], {
    cwd: appDir,
    timeoutMs: options.timeoutMs ?? 180_000,
  })
  let parsed = null
  let parseError = null
  try {
    parsed = parseNshTestJson(res.stdout)
  } catch (err) {
    parseError = err.message
  }
  return {
    ok: res.code === 0 && res.timedOut === false && !res.spawnError && parsed ? parsed.ok : false,
    exitCode: res.code,
    timedOut: res.timedOut,
    spawnError: res.spawnError,
    elapsedMs: res.elapsedMs,
    parsed,
    parseError,
    stdoutTail: res.stdout.slice(-2000),
    stderrTail: res.stderr.slice(-4000),
  }
}

/** 若目录存在则递归删除（只用于我们自己创建的隔离 outDir/probeDir）。 */
export function removeDirSafe(dirAbs) {
  if (dirAbs && fs.existsSync(dirAbs)) fs.rmSync(dirAbs, { recursive: true, force: true })
}

/**
 * 纯映射函数：把 `nsh compat check --format json` 的结果映射成统一审计结论。
 * 官方退出码约定：0 兼容（或无可比项），1 API 不兼容，2 无已发布版本基线可比。
 */
export function mapCompatCheckResult(res, crateDir) {
  if (res.spawnError || res.timedOut) {
    return { status: 'notCovered', findings: [], reason: res.spawnError ? `启动失败：${res.spawnError}` : 'nsh compat check 超时' }
  }
  if (res.code === 2) {
    return { status: 'notCovered', findings: [], reason: 'nsh compat check 退出码 2：没有找到可对比的已发布版本基线（非 API 违规）' }
  }
  let parsed = null
  try { parsed = JSON.parse(String(res.stdout || '').trim()) } catch { /* 非 JSON 输出时读文本 */ }

  if (res.code === 0 && (!parsed || parsed.ok !== false)) {
    return { status: 'passed', findings: [], raw: parsed || undefined }
  }

  const findings = []
  if (parsed && Array.isArray(parsed.diagnostics)) {
    for (const d of parsed.diagnostics) {
      findings.push({ message: `[nshm API 兼容] ${d.message || JSON.stringify(d)}`, evidence: d })
    }
  } else if (Array.isArray(parsed)) {
    for (const item of parsed) findings.push({ message: `[nshm API 兼容] ${item.message || item.summary || JSON.stringify(item)}`, evidence: item })
  }
  if (!findings.length) {
    findings.push({
      message: `nsh compat check 报告 API 不兼容（退出码 ${res.code}）：${(res.stderr || res.stdout || '').trim().slice(-600) || '未提供文本详情'}`,
      evidence: { exitCode: res.code, stdoutTail: String(res.stdout || '').slice(-1500), stderrTail: String(res.stderr || '').slice(-1500) },
    })
  }
  return { status: 'violated', findings, raw: parsed || undefined, crateDir }
}

/** 执行 nsh compat check（只有本机存在 cargo 且目录是 Rust crate 时才真正运行，否则给出明确 notCovered 原因）。 */
export async function runNshCompatCheck(appDir, options = {}) {
  const runner = options.runner || runCommand
  const crateDir = options.crateDir ? path.resolve(appDir, options.crateDir) : appDir
  if (!fs.existsSync(path.join(crateDir, 'Cargo.toml'))) {
    return { status: 'not-applicable', findings: [], reason: `${crateDir} 下没有 Cargo.toml（非 Rust nshm crate）` }
  }
  const env = options.env || process.env
  const hasCargo = options.cargoAvailable !== undefined ? options.cargoAvailable : commandExists('cargo', env)
  if (!hasCargo) {
    return { status: 'notCovered', findings: [], reason: '当前环境未安装 cargo（PATH 与 ~/.cargo/bin 均不可执行），无法编译 crate 运行 nsh compat check' }
  }
  const args = ['compat', 'check', crateDir, '--format', 'json']
  if (options.baseline) args.push('--baseline', String(options.baseline))
  if (options.offline) args.push('--offline')
  const res = await runner(nshBinary(env), args, { cwd: appDir, timeoutMs: options.timeoutMs ?? 180_000 })
  return mapCompatCheckResult(res, crateDir)
}
