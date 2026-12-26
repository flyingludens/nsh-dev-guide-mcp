import path from 'node:path'
import { collectorSnippetSource } from './collector-snippet.mjs'
import { relativeModulePath } from './app-scenarios.mjs'

/**
 * 挑出 props 含 checked 布尔值的受控组件样本（Switch/Checkbox 等开关类），生成「外部 signal + onChange 计数器」探针：
 * 1) 一次 press 后立即统计 onChange 次数增量，期望恰好 1（0 表示点了不回传，>1 表示一次输入回调多次或重入环）；
 * 2) 再静置 120ms 看计数是否继续自增（捕获 effect 回写父 signal 的异步循环）。
 */
export function selectFeedbackLoopTargets(componentPlans) {
  const out = []
  for (const p of componentPlans || []) {
    const base = p.samples.find((s) => s.label === 'default') || p.samples[0]
    if (!base) continue
    const checkedPair = base.pairs.find((pr) => pr.name === 'checked')
    if (!checkedPair) continue
    const otherAttrs = base.pairs.filter((pr) => pr.name !== 'checked' && pr.name !== 'onChange' && pr.name !== 'defaultChecked')
    out.push({
      componentName: p.componentName,
      sourceRelPath: p.sourceRelPath,
      initialChecked: checkedPair.exprCode,
      otherAttrsCode: otherAttrs.map((pr) => `${pr.name}={${pr.exprCode}}`).join(' '),
      childrenCode: p.childrenCode,
    })
  }
  return out
}

export function generateFeedbackLoopSources({ targets, appRoot, testDirAbs }) {
  const entry = [
    'import { mount, View, Text, signal } from "nsh";',
  ]
  targets.forEach((t, i) => {
    const mod = relativeModulePath(testDirAbs, path.resolve(appRoot, t.sourceRelPath))
    const alias = `FB${i}`
    entry.push(`import { ${t.componentName} as ${alias} } from ${JSON.stringify(mod)};`)
  })

  for (let i = 0; i < targets.length; i++) {
    const t = targets[i]
    const alias = `FB${i}`
    const childJsx = t.childrenCode || ''
    entry.push(`function __FbHarness${i}() {`)
    entry.push(`  const val = signal(${t.initialChecked});`)
    entry.push('  const calls = signal(0);')
    entry.push('  return (')
    entry.push('    <View class="flex-row items-center gap-3 p-2">')
    entry.push(`      <View testID="__fb_scope_${i}" class="flex-row items-center">`)
    entry.push(`        <${alias} ${t.otherAttrsCode} checked={val()} onChange={(e: any) => { calls.set(calls() + 1); const nv = e && typeof e.checked === 'boolean' ? e.checked : Boolean(e); val.set(nv); }}>${childJsx}</${alias}>`)
    entry.push('      </View>')
    entry.push(`      <Text testID="__fb_calls_${i}">{String(calls())}</Text>`)
    entry.push('    </View>')
    entry.push('  );')
    entry.push('}')
  }

  entry.push('function Gallery() {')
  entry.push('  return (')
  entry.push('    <View class="p-4 gap-3">')
  targets.forEach((_, i) => { entry.push(`      <__FbHarness${i} />`) })
  entry.push('    </View>')
  entry.push('  );')
  entry.push('}')
  entry.push('mount(Gallery);')

  const test = [
    'import { open, test } from "nsh/test";',
    collectorSnippetSource(),
    'function __readCalls(app, id) {',
    '  try { const arr = app.texts("id:" + id); const n = parseInt(String(arr.join("")).replace(/[^0-9-]/g, "") || "0", 10); return Number.isNaN(n) ? 0 : n; } catch (e) { return -1; }',
    '}',
    'test("feedback-loop-probe", async () => {',
    '  const app = await open("./feedback-loop.entry.tsx", { platform: "ios", colorScheme: "light", width: 390, height: 844, network: {} });',
    '  const meta = { platform: "ios", colorScheme: "light", fontScale: 1 };',
    `  const specs = ${JSON.stringify(targets.map((t, i) => ({ index: i, componentName: t.componentName })))};`,
    '  for (const s of specs) {',
    '    const scopeId = "__fb_scope_" + s.index;',
    '    const roles = ["switch", "checkbox", "radio", "button"];',
    '    let sel = null;',
    '    for (const r of roles) { const cand = "id:" + scopeId + " >> role:" + r + " >> nth=0"; if (app.count(cand) > 0) { sel = cand; break; } }',
    '    if (!sel) {',
    '      await __emitAudit(app, Object.assign({}, meta, { scenarioId: "feedback-loop-samples", kind: "app", tag: "feedback-loop-probe", feedbackLoopInfo: { attempted: false, componentName: s.componentName, sampleIndex: s.index, reason: "样本内没有可 press 的交互 role 控件" } }));',
    '      continue;',
    '    }',
    '    const c0 = __readCalls(app, "__fb_calls_" + s.index);',
    '    let pressError = null;',
    '    try { await app.press(sel); } catch (e) { pressError = String(e && (e.code || e.message) || e); }',
    '    await app.wait(40);',
    '    const c1 = __readCalls(app, "__fb_calls_" + s.index);',
    '    await app.wait(120);',
    '    const c2 = __readCalls(app, "__fb_calls_" + s.index);',
    '    const didComplete = !pressError && c0 >= 0 && c1 >= 0 && c2 >= 0;',
    '    await __emitAudit(app, Object.assign({}, meta, { scenarioId: "feedback-loop-samples", kind: "app", tag: "feedback-loop-probe", scopeTestID: scopeId, feedbackLoopInfo: { attempted: didComplete, skippedReason: didComplete ? null : (pressError || "counter 读取失败"), componentName: s.componentName, sampleIndex: s.index, selector: sel, beforeCalls: c0, afterImmediateCalls: c1, settledCalls: c2, deltaCalls: c1 - c0, settledDeltaCalls: c2 - c0 } }));',
    '  }',
    '}, 60_000);',
  ]

  return {
    entryFileName: 'feedback-loop.entry.tsx',
    entrySource: entry.join('\n') + '\n',
    testFileName: 'feedback-loop.test.tsx',
    testSource: test.join('\n') + '\n',
  }
}
