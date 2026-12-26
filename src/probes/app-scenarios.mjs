import path from 'node:path'
import { collectorSnippetSource } from './collector-snippet.mjs'

/** 把绝对入口路径转换为从测试文件目录出发的相对模块路径（./ 或 ../ 开头，POSIX 分隔符）。 */
export function relativeModulePath(fromDirAbs, targetAbs) {
  let r = path.relative(fromDirAbs, targetAbs).split(path.sep).join('/')
  if (!r.startsWith('.')) r = './' + r
  return r
}

export function defaultAppScenarios(targets = ['ios', 'android', 'macos']) {
  const list = []
  if (targets.includes('ios')) {
    list.push(
      { id: 'app-ios-light', open: { platform: 'ios', colorScheme: 'light', width: 390, height: 844, safeArea: { top: 47, bottom: 34 } }, emitInitial: true },
      { id: 'app-ios-dark', open: { platform: 'ios', colorScheme: 'dark', width: 390, height: 844, safeArea: { top: 47, bottom: 34 } }, emitInitial: true },
      { id: 'app-ios-large-font-1.5', open: { platform: 'ios', colorScheme: 'light', width: 390, height: 844, fontScale: 1.5 }, emitInitial: true },
      { id: 'app-ios-narrow-320', open: { platform: 'ios', colorScheme: 'light', width: 320, height: 640 }, emitInitial: true },
      { id: 'app-ios-reduced-motion', open: { platform: 'ios', colorScheme: 'light', width: 390, height: 844, reducedMotion: true }, emitInitial: true },
    )
  }
  if (targets.includes('android')) {
    list.push({ id: 'app-android-light', open: { platform: 'android', colorScheme: 'light', width: 390, height: 844 }, emitInitial: true })
  }
  if (targets.includes('macos') || targets.includes('web')) {
    list.push({ id: 'app-desktop-keyboard-hover', open: { platform: targets.includes('macos') ? 'macos' : 'web', colorScheme: 'light', width: 1280, height: 800 }, emitInitial: true, tabSteps: 10, hoverProbe: true })
  }
  return list
}

/**
 * 编译场景 DSL 步骤为 TS 代码行（严格白名单方法，不执行任意配置 JS 字符串）。
 * 每个步骤后输出一条 __AUDIT__ 观测（tag 默认 'custom'，让布局/对比度/触摸等单快照规则生效）。
 */
function compileStepLines(step, scenarioId, stepIndex) {
  const sid = JSON.stringify(scenarioId)
  const lines = []
  const a = (v) => JSON.stringify(v)

  switch (step.do) {
    case 'press':
      lines.push(`await app.press(${a(step.selector)}${step.position ? `, { position: ${JSON.stringify(step.position)} }` : ''});`)
      break
    case 'type':
      lines.push(`await app.type(${a(step.selector)}, ${a(String(step.text ?? ''))});`)
      break
    case 'clear':
      lines.push(`await app.clear(${a(step.selector)});`)
      break
    case 'submit':
      lines.push(`await app.submit(${a(step.selector)});`)
      break
    case 'keyboard.press':
      lines.push(`await app.keyboard.press(${a(step.keys)});`)
      break
    case 'hover':
      lines.push(`await app.hover(${a(step.selector)});`)
      break
    case 'scroll':
      lines.push(`await app.scroll(${a(step.selector)}, ${Number(step.distance || 200)});`)
      break
    case 'back':
      lines.push(`await app.back();`)
      break
    case 'waitFor':
      lines.push(`await app.waitFor(${a(step.selector)}, { timeout: ${Number(step.timeout || 5000)}${step.state === 'gone' ? `, state: "gone"` : ''} });`)
      break
    case 'wait':
      lines.push(`await app.wait(${Number(step.ms || 100)});`)
      break
    case 'setViewport':
      lines.push(`await app.setViewport(${Number(step.width)}, ${Number(step.height)});`)
      break
    case 'setColorScheme':
      lines.push(`await app.setColorScheme(${a(step.scheme)});`)
      break
    case 'setKeyboardHeight':
      lines.push(`await app.setKeyboardHeight(${Number(step.height)});`)
      break
    case 'assertText': {
      const cond = `app.texts().some((t) => String(t).includes(${a(String(step.text || ''))}))`
      lines.push(`if (${step.not ? cond : `!(${cond})`}) { throw new Error(${a(`场景断言失败：期望${step.not ? '不包含' : '包含'}文本 "${String(step.text || '')}"，屏幕实际文字：`) } + app.texts().join(" | ").slice(0, 300)); }`)
      break
    }
    case 'assertShows': {
      const cond = `app.shows(${a(step.selector)})`
      lines.push(`if (${step.not ? cond : `!(${cond})`}) { throw new Error(${a(`场景断言失败：选择器 ${step.selector} 的可见性不符合预期`)}); }`)
      break
    }
    case 'probeList': {
      lines.push(`await __runListProbe(app, Object.assign({}, __openMeta, { scenarioId: ${sid}, kind: 'app', viewport: ${JSON.stringify({ width: Number(step.viewportWidth || 390), height: Number(step.viewportHeight || 844) }) } }), ${JSON.stringify({ selector: String(step.selector || 'id:list'), expectedItems: Number(step.expectedItems || 200), scrollBy: Number(step.scrollBy || 1600) })});`)
      return lines
    }
    case 'probeOverlay': {
      const dismissBy = step.dismissBy === 'back' ? 'back' : 'escape'
      const ovMeta = `Object.assign({}, __openMeta, { scenarioId: ${sid}, kind: 'app', tag: %TAG%, overlayProbeMeta: ${JSON.stringify({ dismissBy, trigger: step.trigger })} })`
      lines.push(`await __emitAudit(app, ${ovMeta.replace('%TAG%', `'overlay-baseline'`)});`)
      lines.push(`try { await app.press(${a(step.trigger)}); } catch (e) { console.log('__AUDIT_ERR__' + JSON.stringify({ scenarioId: ${sid}, nonFatal: true, code: (e && e.code) || null, error: 'probeOverlay 触发按钮按下失败：' + String(e && e.message || e) })); }`)
      lines.push(`await app.wait(60);`)
      lines.push(`await __emitAudit(app, ${ovMeta.replace('%TAG%', `'overlay-opened'`)});`)
      if (dismissBy === 'back') {
        lines.push(`try { await app.back(); } catch (e) {}`)
      } else {
        lines.push(`try { await app.keyboard.press('escape'); } catch (e) {}`)
      }
      lines.push(`await app.wait(60);`)
      lines.push(`await __emitAudit(app, ${ovMeta.replace('%TAG%', `'overlay-closed'`)});`)
      return lines
    }
    case 'probeSelection':
      lines.push(`await __runSelectionProbe(app, Object.assign({}, __openMeta, { scenarioId: ${sid}, kind: 'app' }));`)
      break
    case 'probeLink':
      lines.push(`await __runLinkProbe(app, Object.assign({}, __openMeta, { scenarioId: ${sid}, kind: 'app' }), ${step.selector ? `{"selector": ${a(String(step.selector))}}` : '{}'});`)
      break
    case 'probeWorkBudget':
      lines.push(`await __runWorkBudgetProbe(app, Object.assign({}, __openMeta, { scenarioId: ${sid}, kind: 'app' }), ${step.selector ? `{"selector": ${a(String(step.selector))}}` : '{}'});`)
      break
    case 'checkKeyboardAvoidance':
      // 测试脚本直接测量指定输入框在键盘弹出后的位置并作为观测元数据发出（确定性几何断言在 Node 侧完成）
      lines.push(`{ const __rect = __safe(() => app.layout(${a(step.selector)})); await app.setKeyboardHeight(${Number(step.keyboardHeight || 320)}); const __after = __safe(() => app.layout(${a(step.selector)})); await __emitAudit(app, Object.assign({}, __openMeta, { scenarioId: ${sid}, kind: 'app', tag: 'keyboard-check', selector: ${a(step.selector)}, keyboardHeight: ${Number(step.keyboardHeight || 320)}, inputBefore: __rect, inputAfter: __after, viewportSize: ${JSON.stringify({ width: step.viewportWidth || 390, height: step.viewportHeight || 844 }) } })); }`)
      return lines
    default:
      throw new Error(`场景步骤不支持的 do 类型 "${step.do}"（步骤序号 ${stepIndex}）`)
  }
  // 普通步骤后发观测（挂接键盘避让元数据或默认 viewport）
  lines.push(`await __emitAudit(app, Object.assign({}, __openMeta, { scenarioId: ${sid}, kind: 'app', tag: 'custom', checkpoint: ${a(step.label || `${step.do}#${stepIndex}`)}, stepIndex: ${stepIndex} }));`)
  return lines
}

function openMetaExpr(openOpts) {
  const clean = { platform: openOpts.platform, colorScheme: openOpts.colorScheme, fontScale: openOpts.fontScale ?? 1 }
  return JSON.stringify(clean)
}

/**
 * 生成应用入口场景探针 .test.tsx 源码（把默认场景与用户自定义场景 DSL 编译进同一个文件，
 * 每个 test 只 open 一次应用，避免多 app 节点 id 在 trace 中相互覆盖）。
 */
export function generateAppScenarioTestSource({ entryAbs, testDirAbs, scenarios, networkDefaults = true }) {
  const relEntry = relativeModulePath(testDirAbs, entryAbs)
  const blocks = []
  blocks.push('import { expect, open, test } from "nsh/test";')
  blocks.push(collectorSnippetSource())

  for (const spec of scenarios) {
    const specOpen = spec.open || {}
    const openOpts = {
      width: 390,
      height: 844,
      platform: 'ios',
      colorScheme: 'light',
      ...specOpen,
      network: networkDefaults ? (specOpen.network || {}) : specOpen.network,
    }
    if (openOpts.network === undefined && networkDefaults) openOpts.network = {}
    const openOptsStr = JSON.stringify(openOpts)
    const metaExpr = openMetaExpr(openOpts)
    const lines = []
    lines.push(`test(${JSON.stringify(spec.id)}, async () => {`)
    lines.push(`  try {`)
    lines.push(`    const __openMeta = ${metaExpr};`)
    lines.push(`    const app = await open(${JSON.stringify(relEntry)}, ${openOptsStr});`)
    lines.push(`    await __emitAudit(app, Object.assign({}, __openMeta, { scenarioId: ${JSON.stringify(spec.id)}, kind: 'app', tag: 'initial', viewport: { width: ${Number(openOpts.width || 390)}, height: ${Number(openOpts.height || 844)} } }));`)

    if (spec.tabSteps) {
      lines.push(`    for (let __t = 0; __t < ${Number(spec.tabSteps)}; __t++) {`)
      lines.push(`      await app.keyboard.press('tab');`)
      lines.push(`      await __emitAudit(app, Object.assign({}, __openMeta, { scenarioId: ${JSON.stringify(spec.id)}, kind: 'app', tag: 'tab', tabStep: __t + 1 }));`)
      lines.push(`    }`)
    }
    if (spec.hoverProbe) {
      lines.push(`    { const __h = await __runHoverProbe(app); await __emitAudit(app, Object.assign({}, __openMeta, { scenarioId: ${JSON.stringify(spec.id)}, kind: 'app', tag: 'hover-check', hoverInfo: __h })); }`)
    }
    if (spec.defaultActionProbes !== false && (spec.id === 'app-desktop-keyboard-hover' || spec.platform === 'macos' || spec.open?.platform === 'macos' || spec.open?.platform === 'web')) {
      lines.push(`    await __runSelectionProbe(app, Object.assign({}, __openMeta, { scenarioId: ${JSON.stringify(spec.id)}, kind: 'app' }));`)
      lines.push(`    await __runLinkProbe(app, Object.assign({}, __openMeta, { scenarioId: ${JSON.stringify(spec.id)}, kind: 'app' }));`)
    }
    if (spec.workBudgetProbe && typeof spec.workBudgetProbe === 'object') {
      lines.push(`    await __runWorkBudgetProbe(app, Object.assign({}, __openMeta, { scenarioId: ${JSON.stringify(spec.id)}, kind: 'app' }), ${JSON.stringify({ selector: String(spec.workBudgetProbe.selector || 'role:button >> nth=0') })});`)
    }
    if (Array.isArray(spec.listProbes)) {
      for (const lp of spec.listProbes) {
        lines.push(`    await __runListProbe(app, Object.assign({}, __openMeta, { scenarioId: ${JSON.stringify(spec.id)}, kind: 'app', viewport: { width: ${Number(openOpts.width || 390)}, height: ${Number(openOpts.height || 844)} } }), ${JSON.stringify({ selector: String(lp.selector), expectedItems: Number(lp.expectedItems || 200), scrollBy: Number(lp.scrollBy || 1600) })});`)
      }
    }
    if (Array.isArray(spec.steps)) {
      spec.steps.forEach((step, i) => {
        for (const l of compileStepLines(step, spec.id, i)) lines.push('    ' + l)
      })
    }

    lines.push(`  } catch (e) {`)
    lines.push(`    console.log('__AUDIT_ERR__' + JSON.stringify({ scenarioId: ${JSON.stringify(spec.id)}, code: (e && e.code) || null, error: String(e && e.message || e), screenHint: null }));`)
    lines.push(`    throw e;`)
    lines.push(`  }`)
    lines.push(`}, ${Number(spec.timeoutMs || 30_000)});`)
    blocks.push(lines.join('\n'))
  }

  return blocks.join('\n\n')
}
