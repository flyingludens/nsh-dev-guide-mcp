import { runCommandMergedOutput } from '../infra/proc.mjs'
import { parseTraceStream } from '../adapters/trace-parser.mjs'
import { buildTraceObservations } from '../adapters/trace-state.mjs'

/**
 * 运行生成的 *.test.tsx（--trace 模式，共享 fd 合并 stdout/stderr 保持精确时序），
 * 解析为按观测点切分的快照序列与运行期告警/测试失败列表。
 */
export async function runTraceProbes({ appRoot, testFilesAbs, timeoutMs = 180_000, env }) {
  const args = ['test', ...testFilesAbs, '--trace']
  const nshBin = (env && env.NSH_BINARY) || process.env.NSH_BINARY || 'nsh'
  const res = await runCommandMergedOutput(nshBin, args, {
    cwd: appRoot,
    timeoutMs,
    env,
  })

  const events = parseTraceStream(res.output)
  const obs = buildTraceObservations(events)
  return {
    ok: res.code === 0 && !res.timedOut && !res.spawnError,
    exitCode: res.code,
    timedOut: res.timedOut,
    spawnError: res.spawnError,
    elapsedMs: res.elapsedMs,
    command: `${nshBin} ${args.join(' ')}`,
    ...obs,
    outputTail: res.output.slice(-3000),
    totalBytes: res.output.length,
  }
}
