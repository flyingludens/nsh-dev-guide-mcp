import fs from 'node:fs'
import path from 'node:path'
import { findManifestDir } from './native-audit-service.mjs'
import { getDefaultPolicy } from '../rules/registry.mjs'
import { defaultAppScenarios, generateAppScenarioTestSource } from '../probes/app-scenarios.mjs'
import { buildSampleGalleryBundle } from './sample-audit-service.mjs'

/**
 * 将可独立用 `nsh test` 运行的审计样例测试导出到 outputDir。
 * 安全规则：默认 overwrite=false，若任何一个目标文件已存在则整批拒绝写入（不做半写状态），列出让用户确认的文件。
 */
export function emitAuditTests(args) {
  if (!args.outputDir) throw Object.assign(new Error('emit-tests 需要 outputDir（导出测试文件的目录）'), { code: 'ERR_INVALID_PARAMS' })
  const appRoot = findManifestDir(args.path)
  const outputDirAbs = path.isAbsolute(args.outputDir) ? args.outputDir : path.resolve(appRoot, args.outputDir)
  const policy = { ...getDefaultPolicy(), ...(args.policy || {}) }

  const toWrite = []

  // 组件样例测试（.entry.tsx + .test.tsx，open("./gallery.entry.tsx") 同目录引用，可整体搬移）
  const wantedComps = args.components || (args.component ? [args.component] : undefined)
  if (wantedComps !== false && !args.onlyAppScenarios) {
    const bundle = buildSampleGalleryBundle(appRoot, outputDirAbs, policy, { components: wantedComps, platforms: args.platforms, appearances: args.appearances })
    if (bundle.componentPlans.length > 0) {
      toWrite.push({ fileName: 'nsh-guide-ui-samples.entry.tsx', source: bundle.entrySource.replace('"./gallery.entry.tsx"', '"./nsh-guide-ui-samples.entry.tsx"'), kind: 'entry' })
      toWrite.push({ fileName: 'nsh-guide-ui-samples.test.tsx', source: bundle.testSource.replaceAll('./gallery.entry.tsx', './nsh-guide-ui-samples.entry.tsx'), kind: 'test' })
    }
  }

  // 应用入口场景测试（引用相对 outputDir 的真实入口路径）
  if (args.includeAppScenarios !== false) {
    const nshJson = JSON.parse(fs.readFileSync(path.join(appRoot, 'nsh.json'), 'utf8'))
    const entryAbs = path.resolve(appRoot, nshJson.entry || 'App.tsx')
    if (fs.existsSync(entryAbs)) {
      const custom = Array.isArray(args.scenarios) ? args.scenarios : []
      const specs = [...(args.includeDefaultScenarios === false ? [] : defaultAppScenarios(args.targets || ['ios', 'android', 'macos'])), ...custom]
      if (specs.length) {
        const src = generateAppScenarioTestSource({ entryAbs, testDirAbs: outputDirAbs, scenarios: specs, networkDefaults: true })
        toWrite.push({ fileName: 'nsh-guide-app-scenarios.test.tsx', source: src, kind: 'test' })
      }
    }
  }

  if (!toWrite.length) {
    throw Object.assign(new Error('没有可导出的测试内容（项目无 ui 样本组件或入口，且未提供 scenarios）'), { code: 'ERR_INVALID_PARAMS' })
  }

  // 冲突预检：全量检查通过后才创建目录写任何文件
  const targets = toWrite.map((t) => path.join(outputDirAbs, t.fileName))
  const existing = targets.filter((p) => fs.existsSync(p))
  if (existing.length && args.overwrite !== true) {
    throw Object.assign(new Error(`以下目标文件已存在，本次未写入任何文件（如需覆盖请显式传 overwrite: true）：\n${existing.map((p) => '  - ' + p).join('\n')}`), { code: 'ERR_FILE_EXISTS', code2: 'ERR_INVALID_PARAMS' })
  }

  fs.mkdirSync(outputDirAbs, { recursive: true })
  for (let i = 0; i < toWrite.length; i++) fs.writeFileSync(targets[i], toWrite[i].source, 'utf8')

  const testFiles = targets.filter((p) => p.endsWith('.test.tsx'))
  const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`
  // nsh test <目录> 要求目录里有 App.tsx 才自动扫描；显式列出测试文件路径则可直接在任何导出目录上运行
  const relTestPaths = testFiles.map((t) => path.relative(appRoot, t).split(path.sep).join('/'))
  const runCommand = `nsh test ${relTestPaths.map(shellQuote).join(' ')} --reporter json`

  return {
    ok: true,
    appRoot,
    outputDir: outputDirAbs,
    writtenFiles: targets,
    testFiles,
    runCommand,
    runCommandInOutputDir: `在 ${outputDirAbs} 下执行 nsh test ${testFiles.map((t) => shellQuote(path.basename(t))).join(' ')} --reporter json`,
    note: '导出的测试完全独立，直接用 nsh CLI 执行上面的 runCommand 即可（在 appRoot 下运行）。nsh test 指定目录时要求目录内有 App.tsx，所以命令里显式列出了测试文件路径。',
  }
}
