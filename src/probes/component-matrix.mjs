import path from 'node:path'
import { parseSource } from '../static/ts-parse.mjs'
import { isUiLayerFile, isTestFile } from '../static/project-graph.mjs'
import { extractExportedComponents, buildSamplePlanForComponent, mergeOverridesIntoPlan } from './sample-props.mjs'
import { collectorSnippetSource } from './collector-snippet.mjs'
import { relativeModulePath } from './app-scenarios.mjs'

/**
 * 扫描项目 ui 目录源码文件，生成可合成样本列表（纯函数：输入 {path, text} 列表，不读磁盘）。
 * 返回 { componentPlans: [...], skipped: [{ component, reason }], totalComponents }。
 */
export function collectUiSamplePlans(files, policy) {
  const plans = []
  const skipped = []
  let total = 0
  const overrides = policy?.samplePropsOverrides || {}
  const uiDirs = policy?.uiDirs || ['ui', 'src/ui']

  for (const f of files) {
    const rel = f.path.replace(/\\/g, '/')
    if (!/\.[jt]sx$/.test(rel) || isTestFile(rel)) continue
    if (!isUiLayerFile(rel, uiDirs) && !rel.startsWith('ui/')) continue
    if (/(^|\/)index\.(tsx?|jsx?)$/.test(rel)) continue // barrel 文件由具体组件文件覆盖，避免重复
    const parsed = parseSource(rel, f.text)
    const unit = { parsed, relPath: rel }
    const comps = extractExportedComponents(unit, true)
    for (const c of comps) {
      total++
      let plan = buildSamplePlanForComponent(c, unit)
      if (plan.ok) plan = mergeOverridesIntoPlan(plan, c.name, overrides)
      if (!plan.ok) {
        skipped.push({ component: c.name, file: rel, reason: plan.reason })
        continue
      }
      plans.push({ ...plan, sourceRelPath: rel })
    }
  }

  return { componentPlans: plans, skipped, totalComponents: total }
}

/**
 * 生成组件样例矩阵的 .entry.tsx（一次挂载全部样本实例到带唯一 testID 的纵向 Scroll 卡片里）
 * 与 .test.tsx（每个 test 只 open 一次，跑 ios-light / android-light / ios-dark / macos-tab 四个场景）。
 */
export function generateComponentGallerySources({ componentPlans, appRoot, testDirAbs, scenarioOverrides }) {
  const imports = []
  const entryLines = [
    'import { mount, Scroll, Text, View } from "nsh";',
  ]

  // 去重导入：同组件名不同文件时加后缀别名
  const aliasMap = new Map()
  componentPlans.forEach((p, i) => {
    const alias = `C${i}`
    const modPath = relativeModulePath(testDirAbs, path.resolve(appRoot, p.sourceRelPath))
    entryLines.push(`import { ${p.componentName} as ${alias} } from ${JSON.stringify(modPath)};`)
    aliasMap.set(p.componentName, alias)
  })
  entryLines.push('import { Text as __SampleText } from "nsh";') // children 模板里写的是 <Text>，重命名统一替换

  entryLines.push('function Gallery() {')
  entryLines.push('  return (')
  entryLines.push('    <Scroll class="flex-1 bg-background" contentClass="p-4 gap-3">')
  const samplesFlat = []
  componentPlans.forEach((p, compIdx) => {
    const alias = aliasMap.get(p.componentName)
    p.samples.forEach((s, sIdx) => {
      const globalIdx = samplesFlat.length
      const wrapperId = `__sample_${globalIdx}`
      const attrs = s.pairs.map((pr) => `${pr.name}={${pr.exprCode}}`).join(' ')
      const childJsx = (s.childrenCodeOverride !== undefined ? s.childrenCodeOverride : p.childrenCode)?.replace(/<Text/g, '<__SampleText').replace(/<\/Text>/g, '</__SampleText>') || null
      entryLines.push(`      <View testID="${wrapperId}" class="mb-3 p-2">${childJsx ? `<${alias} ${attrs}>${childJsx}</${alias}>` : `<${alias} ${attrs} />`}</View>`)
      samplesFlat.push({
        sampleIndex: globalIdx,
        wrapperId,
        componentName: p.componentName,
        label: s.label,
        sizeValue: s.sizeValue,
        variantValue: s.variantValue,
        isDisabledExpected: Boolean(s.isDisabledExpected),
      })
    })
  })
  entryLines.push('    </Scroll>')
  entryLines.push('  );')
  entryLines.push('}')
  entryLines.push('mount(Gallery);')

  // 测试文件：每个场景独立 open 一次
  const testBlocks = [
    'import { open, test } from "nsh/test";',
    collectorSnippetSource(),
  ]
  const scenarios = scenarioOverrides && scenarioOverrides.length
    ? scenarioOverrides
    : [
      { id: 'samples-ios-light', platform: 'ios', colorScheme: 'light', mode: 'samples' },
      { id: 'samples-android-light', platform: 'android', colorScheme: 'light', mode: 'samples' },
      { id: 'samples-ios-dark', platform: 'ios', colorScheme: 'dark', mode: 'samples' },
      { id: 'samples-desktop-tab', platform: 'macos', colorScheme: 'light', mode: 'tab', tabSteps: 18 },
    ]

  const samplesJson = JSON.stringify(samplesFlat)
  for (const sc of scenarios) {
    const t = []
    t.push(`test(${JSON.stringify(sc.id)}, async () => {`)
    t.push(`  try {`)
    t.push(`    const app = await open("./gallery.entry.tsx", ${JSON.stringify({ platform: sc.platform, colorScheme: sc.colorScheme, width: sc.platform === 'macos' ? 1280 : 390, height: sc.platform === 'macos' ? 900 : 844, network: {} })});`)
    t.push(`    const __meta = { platform: ${JSON.stringify(sc.platform)}, colorScheme: ${JSON.stringify(sc.colorScheme)}, fontScale: 1 };`)
    if (sc.mode === 'samples') {
      t.push(`    const __samples = ${samplesJson};`)
      t.push(`    for (const s of __samples) {`)
      t.push(`      const __wrapperId = s.wrapperId;`)
      t.push(`      let __disabledProbe = null;`)
      t.push(`      if (s.isDisabledExpected) { __disabledProbe = await __probeDisabledInSample(app, __wrapperId); }`)
      t.push(`      await __emitAudit(app, Object.assign({}, __meta, { scenarioId: ${JSON.stringify(sc.id)}, kind: 'component-sample', tag: 'sample', scopeTestID: __wrapperId, viewport: { width: ${sc.platform === 'macos' ? 1280 : 390}, height: ${sc.platform === 'macos' ? 900 : 844} }, sampleMeta: { sampleIndex: s.sampleIndex, componentName: s.componentName, label: s.label, size: s.sizeValue, variant: s.variantValue, isDisabledExpected: s.isDisabledExpected }, disabledProbe: __disabledProbe }));`)
      t.push(`    }`)
    } else {
      t.push(`    await __emitAudit(app, Object.assign({}, __meta, { scenarioId: ${JSON.stringify(sc.id)}, kind: 'app', tag: 'initial', viewport: { width: 1280, height: 900 } }));`)
      t.push(`    for (let __i = 1; __i <= ${sc.tabSteps || 18}; __i++) {`)
      t.push(`      await app.keyboard.press('tab');`)
      t.push(`      await __emitAudit(app, Object.assign({}, __meta, { scenarioId: ${JSON.stringify(sc.id)}, kind: 'app', tag: 'tab', tabStep: __i }));`)
      t.push(`    }`)
    }
    t.push(`  } catch (e) {`)
    t.push(`    console.log('__AUDIT_ERR__' + JSON.stringify({ scenarioId: ${JSON.stringify(sc.id)}, code: (e && e.code) || null, error: String(e && e.message || e) }));`)
    t.push(`    throw e;`)
    t.push(`  }`)
    t.push(`}, 60_000);`)
    testBlocks.push(t.join('\n'))
  }

  return {
    entryFileName: 'gallery.entry.tsx',
    entrySource: entryLines.join('\n') + '\n',
    testFileName: 'gallery.test.tsx',
    testSource: testBlocks.join('\n\n') + '\n',
    samplesFlat,
    scenarioIds: scenarios.map((s) => s.id),
  }
}
