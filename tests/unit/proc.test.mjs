import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runCommand } from '../../src/infra/proc.mjs'

test('runCommand 分离 stdout/stderr 并透传退出码与 stdin 输入', async () => {
  const res = await runCommand(process.execPath, ['-e', 'process.stdin.on("data",d=>process.stdout.write("got:"+d)); process.stderr.write("err-line\\n"); process.stdin.on("end",()=>process.exit(7))'], {
    input: 'hello',
    timeoutMs: 5000,
  })
  assert.equal(res.code, 7)
  assert.equal(res.stdout, 'got:hello')
  assert.match(res.stderr, /err-line/)
  assert.equal(res.timedOut, false)
  assert.equal(res.spawnError, null)
})

test('超时会杀掉挂死子进程并返回 timedOut=true', async () => {
  const start = Date.now()
  const res = await runCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 200 })
  const elapsed = Date.now() - start
  assert.equal(res.timedOut, true)
  assert.ok(elapsed < 4000, `超时清理耗时异常：${elapsed}ms`)
})

test('找不到命令（ENOENT）不崩溃，返回 spawnError 和 code=127', async () => {
  const res = await runCommand('definitely-not-exist-nsh-guide-binary-xyz', ['--help'], { timeoutMs: 2000 })
  assert.equal(res.code, 127)
  assert.ok(res.spawnError && res.spawnError.length > 0)
  assert.equal(res.timedOut, false)
})
