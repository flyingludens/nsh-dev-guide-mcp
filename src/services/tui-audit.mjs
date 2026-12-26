import fs from 'node:fs'
import { runCommandMergedOutput } from '../infra/proc.mjs'
import { createProbeWorkspace } from '../runner/probe-workspace.mjs'
import { relativeModulePath } from '../probes/app-scenarios.mjs'

/**
 * 纯判定函数：TUI 整格布局与键盘可达探针摘要 → 问题列表。
 * summary 由测试脚本从 app.screenshot() 返回的 nsh-tui-cells JSON 提炼。
 */
export function evaluateTuiSummary(summary) {
  const issues = []
  if (!summary || typeof summary !== 'object') {
    return { ok: false, issues: ['未拿到 TUI 单元格摘要（测试可能未成功执行 screenshot 解析）'], metrics: null }
  }
  if (summary.format !== 'nsh-tui-cells') {
    issues.push(`TUI 截图格式不是预期的 nsh-tui-cells，实际 format=${JSON.stringify(summary.format)}`)
  }
  if (!(Number(summary.width) > 0) || !(Number(summary.height) > 0) || summary.rowCount !== summary.height) {
    issues.push(`TUI 单元格尺寸/行数不一致：width=${summary.width}, height=${summary.height}, 实际行数组长度=${summary.rowCount}`)
  }
  if (!(Number(summary.nonBlankCells) > 0)) {
    issues.push('TUI 渲染出的单元格全部为空格（屏幕无可见内容，白屏）')
  }
  if (summary.keyboardTabError) {
    issues.push(`TUI 下按 Tab 键执行键盘导航报错：${summary.keyboardTabError}（键盘路径无法完成基本移动）`)
  }
  return {
    ok: issues.length === 0,
    issues,
    metrics: {
      width: summary.width,
      height: summary.height,
      nonBlankCells: summary.nonBlankCells,
      distinctFgColors: summary.distinctFgColors || [],
      keyboardCellsChanged: summary.keyboardCellsChanged,
    },
  }
}

/** 生成 TUI 测试脚本：不传 path 给 screenshot，避免往磁盘落 cells.json 文件。 */
export function buildTuiProbeTestSource(relEntry) {
  return [
    'import { open, test } from "nsh/test";',
    'test("tui-cells-and-keyboard", async () => {',
    `  const app = await open(${JSON.stringify(relEntry)}, { width: 400, height: 300 });`,
    '  const shot = await app.screenshot();',
    '  const txt = new TextDecoder().decode(shot);',
    '  const obj = JSON.parse(txt);',
    '  const rows = Array.isArray(obj.rows) ? obj.rows : [];',
    '  let nonBlank = 0;',
    '  const fgs = new Set();',
    '  for (const row of rows) {',
    '    const cells = Array.isArray(row) ? row : [];',
    '    for (const c of cells) {',
    '      const sym = c && typeof c.symbol === "string" ? c.symbol : "";',
    '      if (sym.trim()) { nonBlank++; if (c.fg) fgs.add(String(c.fg)); }',
    '    }',
    '  }',
    '  const before = txt;',
    '  let keyboardTabError = null;',
    '  try { for (let i = 0; i < 4; i++) await app.keyboard.press("tab"); } catch (e) { keyboardTabError = String(e && (e.code || e.message) || e); }',
    '  let after = txt;',
    '  try { after = new TextDecoder().decode(await app.screenshot()); } catch (e) {}',
    '  console.log("__TUI_AUDIT__" + JSON.stringify({ format: obj.format, width: Number(obj.width || (rows[0] && rows[0].length) || 0), height: Number(obj.height || rows.length), rowCount: rows.length, nonBlankCells: nonBlank, distinctFgColors: [...fgs].slice(0, 16), keyboardTabError, keyboardCellsChanged: before !== after }));',
    '}, 90_000);',
  ].join('\n') + '\n'
}

/**
 * TUI 规则执行器（design/tui-cell-and-keyboard，proxy 档）：
 * 在 .nsh/guide-audit/tui-* 临时目录写探针，用 `nsh test --target tui` 真跑，finally 清理临时目录。
 */
export async function runTuiExecutor({ appRoot, entryAbs, timeoutMs = 180_000, runner }) {
  if (!fs.existsSync(entryAbs)) {
    return { status: 'not-applicable', findings: [], reason: `未找到可挂载 TSX 入口 ${entryAbs}，未运行 TUI 探针` }
  }
  const runInWorkspace = async (ws) => {
    const testPath = ws.writeFile('tui-probe.test.tsx', buildTuiProbeTestSource(relativeModulePath(ws.runDir, entryAbs)))
    const exec = runner || ((args, opts) => runCommandMergedOutput('nsh', args, opts))
    const res = await exec(['test', testPath, '--target', 'tui'], { cwd: appRoot, timeoutMs })
    const out = String(res.output || res.stdout || '')
    const line = out.split(/\r?\n/).find((l) => l.includes('__TUI_AUDIT__'))
    if (!line) {
      return {
        status: 'notCovered',
        findings: [],
        reason: `nsh test --target tui 未产出 TUI 单元格观测（退出码 ${res.code ?? res.exitCode}，可能 TUI runtime 安装失败或目标不可用）：${(res.stderr || out).slice(-400)}`,
      }
    }
    let summary = null
    try { summary = JSON.parse(line.slice(line.indexOf('__TUI_AUDIT__') + '__TUI_AUDIT__'.length)) } catch (e) {
      return { status: 'notCovered', findings: [], reason: `TUI 观测 JSON 解析失败：${e.message}` }
    }
    const verdict = evaluateTuiSummary(summary)
    const findings = verdict.issues.map((msg, i) => ({
      message: `[TUI 探针] ${msg}`,
      dedupeKey: `tui-cells|${i}|${msg.slice(0, 40)}`,
      evidence: { tuiSummary: summary },
    }))
    return { status: verdict.ok ? 'passed' : 'violated', findings, details: verdict.metrics }
  }

  const ws = createProbeWorkspace(appRoot, `tui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`)
  try {
    return await runInWorkspace(ws)
  } finally {
    ws.cleanup()
  }
}
