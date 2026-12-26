import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

/** 同步检查某命令在 PATH 或 ~/.cargo/bin 是否存在可执行文件（不启动子进程，毫秒级）。 */
export function commandExists(cmd, env = process.env) {
  if (cmd.includes('/')) {
    try { fs.accessSync(cmd, fs.constants.X_OK); return true } catch { return false }
  }
  const dirs = String(env.PATH || '').split(path.delimiter).filter(Boolean)
  dirs.push(path.join(env.HOME || '', '.cargo', 'bin'))
  for (const d of dirs) {
    const full = path.join(d, process.platform === 'win32' ? cmd + '.exe' : cmd)
    try {
      fs.accessSync(full, fs.constants.X_OK)
      if (fs.statSync(full).isFile()) return true
    } catch { /* 继续找下一个目录 */ }
  }
  return false
}

/**
 * 执行外部命令（数组参数，不走 shell 拼接）。
 * 超时或外部 AbortSignal 取消时杀掉整个进程组，避免 NSH 派生的 runner/cargo 变成孤儿进程。
 * spawn 失败（如找不到 nsh/cargo）不抛出未处理异常，返回 code=127 + spawnError 供上层写进 coverage。
 */
export function runCommand(command, args = [], options = {}) {
  const {
    cwd,
    env,
    input,
    timeoutMs = 120_000,
    maxBufferBytes = 64 * 1024 * 1024,
    signal,
  } = options

  return new Promise((resolve) => {
    const startedAt = Date.now()
    let child
    try {
      child = spawn(command, args, {
        cwd,
        env: env ? { ...process.env, ...env } : process.env,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (err) {
      resolve({
        code: 127,
        signal: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        spawnError: String(err?.message || err),
        stdoutTruncated: false,
        stderrTruncated: false,
        elapsedMs: Date.now() - startedAt,
      })
      return
    }

    let stdout = ''
    let stderr = ''
    let stdoutBytes = 0
    let stderrBytes = 0
    let stdoutTruncated = false
    let stderrTruncated = false
    let timedOut = false
    let spawnError = null
    let settled = false
    let timer = null

    const killTree = () => {
      try {
        if (process.platform !== 'win32' && child.pid) {
          process.kill(-child.pid, 'SIGKILL')
          return
        }
      } catch {
        // 进程组可能已退出，回退到单子进程 kill
      }
      try {
        child.kill('SIGKILL')
      } catch {
        // 已退出无需处理
      }
    }

    const onAbort = () => killTree()
    if (signal) {
      if (signal.aborted) killTree()
      else signal.addEventListener('abort', onAbort, { once: true })
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true
        killTree()
      }, timeoutMs)
    }

    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length
      if (stdoutBytes <= maxBufferBytes) stdout += chunk.toString('utf8')
      else {
        const keep = Math.max(0, maxBufferBytes - (stdoutBytes - chunk.length))
        if (keep > 0) stdout += chunk.subarray(0, keep).toString('utf8')
        stdoutTruncated = true
      }
    })
    child.stderr.on('data', (chunk) => {
      stderrBytes += chunk.length
      if (stderrBytes <= maxBufferBytes) stderr += chunk.toString('utf8')
      else {
        const keep = Math.max(0, maxBufferBytes - (stderrBytes - chunk.length))
        if (keep > 0) stderr += chunk.subarray(0, keep).toString('utf8')
        stderrTruncated = true
      }
    })

    child.on('error', (err) => {
      spawnError = String(err?.message || err)
    })

    child.stdin.on('error', () => {
      // 子进程提前退出导致 EPIPE 时不让未处理 error 事件崩溃主进程
    })
    if (input !== undefined && input !== null) {
      child.stdin.end(String(input))
    } else {
      child.stdin.end()
    }

    child.on('close', (code, sig) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      resolve({
        // spawn 失败（如 ENOENT）时 close 回调的 code 是负 errno（-2），统一规范成 127 并保留 spawnError
        code: spawnError ? 127 : typeof code === 'number' ? code : -1,
        signal: sig || null,
        stdout,
        stderr,
        timedOut,
        spawnError,
        stdoutTruncated,
        stderrTruncated,
        elapsedMs: Date.now() - startedAt,
      })
    })
  })
}

import os from 'node:os'

/**
 * 执行会把挂载批次写 stdout、把 console.log/warn 写 stderr 的命令（如 nsh test --trace），
 * 且必须保持两个流的真实交错顺序：让 fd 1 和 fd 2 共享同一个临时文件描述符。
 * 读回合并文本放在 output 字段返回，结束后删除临时日志文件。
 */
export function runCommandMergedOutput(command, args = [], options = {}) {
  const { cwd, env, timeoutMs = 180_000, signal } = options
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsh-guide-trace-'))
  const logFile = path.join(tmpDir, 'merged.log')

  return new Promise((resolve) => {
    const startedAt = Date.now()
    const fd = fs.openSync(logFile, 'w')
    let child
    try {
      child = spawn(command, args, {
        cwd,
        env: env ? { ...process.env, ...env } : process.env,
        detached: process.platform !== 'win32',
        stdio: ['pipe', fd, fd],
      })
    } catch (err) {
      fs.closeSync(fd)
      fs.rmSync(tmpDir, { recursive: true, force: true })
      resolve({ code: 127, timedOut: false, spawnError: String(err?.message || err), output: '', elapsedMs: Date.now() - startedAt })
      return
    }

    let timedOut = false
    let spawnError = null
    let settled = false
    let timer = null

    const killTree = () => {
      try {
        if (process.platform !== 'win32' && child.pid) { process.kill(-child.pid, 'SIGKILL'); return }
      } catch { /* 已退出 */ }
      try { child.kill('SIGKILL') } catch { /* 已退出 */ }
    }
    const onAbort = () => killTree()
    if (signal) {
      if (signal.aborted) killTree()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    if (timeoutMs > 0) {
      timer = setTimeout(() => { timedOut = true; killTree() }, timeoutMs)
    }

    child.on('error', (err) => { spawnError = String(err?.message || err) })
    child.stdin.on('error', () => {})
    child.stdin.end()

    child.on('close', (code) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      let output = ''
      try { fs.closeSync(fd) } catch { /* 已关闭 */ }
      try { output = fs.readFileSync(logFile, 'utf8') } catch (e) { spawnError = spawnError || e.message }
      try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* 临时目录清理失败不影响结果 */ }
      resolve({
        code: spawnError ? 127 : (typeof code === 'number' ? code : -1),
        timedOut,
        spawnError,
        output,
        elapsedMs: Date.now() - startedAt,
      })
    })
  })
}
