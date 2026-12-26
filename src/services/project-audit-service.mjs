import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { findManifestDir, runNativeAudit } from './native-audit-service.mjs'
import { runStaticProjectAudit, STATIC_DETECTORS } from './static-audit.mjs'
import { loadCatalog, getDefaultPolicy, getRuleById } from '../rules/registry.mjs'
import { getChecklistRaw } from './checklists.mjs'
import { mergeAndSortFindings } from '../domain/finding.mjs'
import { walkSourceFiles } from '../infra/fs-walk.mjs'
import { isUiLayerFile } from '../static/project-graph.mjs'
import { defaultAppScenarios, generateAppScenarioTestSource } from '../probes/app-scenarios.mjs'
import { collectUiSamplePlans, generateComponentGallerySources } from '../probes/component-matrix.mjs'
import { selectFeedbackLoopTargets, generateFeedbackLoopSources } from '../probes/feedback-loop-probe.mjs'
import { createProbeWorkspace } from '../runner/probe-workspace.mjs'
import { runTraceProbes } from '../runner/probe-runner.mjs'
import { runNshCompatCheck } from '../runner/nsh-cli.mjs'
import { RUNTIME_RULE_IDS, evaluateProbeRun, explainRuntimeNotCovered } from './probe-evaluator.mjs'
import { runTuiExecutor } from './tui-audit.mjs'
import { MANUAL_EVIDENCE_RULE_IDS, runManualEvidenceExecutor } from '../rules/manual-evidence-rules.mjs'
import { evaluateReportHonesty, buildImplementationChecklist } from './report-honesty.mjs'
import { mergeCoverageContributions } from './coverage-merger.mjs'
import { getImplementedRuleIds } from './executor-registry.mjs'

export { RUNTIME_RULE_IDS }

const HONESTY_RULE_ID = 'design/finishing-groups-coverage-honesty'

export async function runProjectAudit(args = {}) {
  const mode = args.mode || 'fast'
  const scope = args.scope || 'all'
  const runProjectTests = args.runProjectTests !== false
  const targets = Array.isArray(args.targets) && args.targets.length ? args.targets : ['ios', 'android', 'macos']
  const maxFindings = args.maxFindings || 200
  const startedAt = Date.now()
  const runId = `run-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`

  const appRoot = findManifestDir(args.path)
  const nshJson = JSON.parse(fs.readFileSync(path.join(appRoot, 'nsh.json'), 'utf8'))
  const entryRel = typeof nshJson.entry === 'string' ? nshJson.entry : 'App.tsx'
  const entryAbs = path.resolve(appRoot, entryRel)
  const hasTsxEntry = fs.existsSync(entryAbs) && !nshJson.root
  const policy = { ...getDefaultPolicy(), ...(args.policy || {}) }
  const implementedRuleIds = getImplementedRuleIds()

  const requestedRuleSet = Array.isArray(args.rules?.include) && args.rules.include.length ? new Set(args.rules.include) : null
  const excludeRuleSet = new Set(args.rules?.exclude || [])
  const allowRule = (rid) => {
    if (excludeRuleSet.has(rid)) return false
    if (requestedRuleSet && !requestedRuleSet.has(rid)) return false
    return true
  }

  const native = await runNativeAudit({ path: appRoot, runTests: runProjectTests, timeoutMs: args.timeoutMs || 120_000 })
  const staticRes = runStaticProjectAudit(appRoot, {
    scope,
    ruleIds: requestedRuleSet ? [...requestedRuleSet] : undefined,
    policy,
    isSingleSnippet: false,
  })

  const findingsRaw = []
  const executionErrors = [...(native.executionErrors || [])]
  const stageReports = {
    native: { elapsedMs: native.elapsedMs, findingsCount: native.findings.length, scope: native.scope },
    static: { findingsCount: staticRes.findings.length, summary: staticRes.summary },
  }
  const contributionsByRule = new Map()
  const addContribution = (rid, c) => {
    if (!allowRule(rid)) return
    if (!contributionsByRule.has(rid)) contributionsByRule.set(rid, [])
    contributionsByRule.get(rid).push(c)
  }

  for (const f of native.findings) if (allowRule(f.ruleId)) findingsRaw.push(f)
  for (const c of native.coverage || []) {
    addContribution(c.ruleId, { source: 'native', status: c.status, reason: c.reason || undefined, findingsCount: c.findingsCount || 0 })
  }

  const staticDetectorIds = new Set(Object.keys(STATIC_DETECTORS))
  for (const f of staticRes.findings) if (allowRule(f.ruleId)) findingsRaw.push(f)
  for (const c of staticRes.coverage) {
    if (!staticDetectorIds.has(c.ruleId)) continue // 静态阶段未实现的运行期规则由运行时执行器自己报告覆盖
    addContribution(c.ruleId, { source: 'static', status: c.status, reason: c.reason || undefined, findingsCount: c.findingsCount || 0 })
  }

  const runtimeStats = { ran: false, samplesTested: 0, componentsPlanned: 0, componentsSkipped: [], scenariosRun: [], scenariosFailed: [] }
  const runtimeEvalCounts = new Map()
  const runtimeViolCounts = new Map()
  let capturedSnapshots = []
  const generatedSourcesForReturn = []

  if (mode === 'fast' || mode === 'full') {
    runtimeStats.ran = true
    const workspace = createProbeWorkspace(appRoot, runId)
    try {
      const probeTestPaths = []

      if (hasTsxEntry) {
        const customSpecs = Array.isArray(args.scenarios) ? args.scenarios : []
        const defaultSpecs = defaultAppScenarios(targets)
        const allSpecs = [...defaultSpecs, ...customSpecs]
        const src = generateAppScenarioTestSource({
          entryAbs, testDirAbs: workspace.runDir, scenarios: allSpecs, networkDefaults: true,
        })
        probeTestPaths.push(workspace.writeFile('app-scenarios.test.tsx', src))
        generatedSourcesForReturn.push({ fileName: 'app-scenarios.test.tsx', source: src })
        runtimeStats.scenariosRun = allSpecs.map((s) => s.id)
      } else {
        runtimeStats.appEntrySkipReason = `未找到可直接挂载的 TSX 入口 ${entryRel}（纯 Rust root 或未生成入口时跳过默认应用入口场景）`
      }

      const needSampleMatrix = args.includeSamples !== false && (
        allowRule('code/control-feedback-loop-sample-test') || RUNTIME_RULE_IDS.some((id) => allowRule(id))
      )
      if (needSampleMatrix) {
        const allProjectFiles = walkSourceFiles(appRoot, { extensions: ['.tsx', '.ts', '.jsx'], includeTests: false })
        const uiFiles = allProjectFiles
          .filter((rel) => isUiLayerFile(rel, policy.uiDirs) && !/(^|\/)index\.(tsx?)$/.test(rel))
          .map((rel) => ({ path: rel, text: fs.readFileSync(path.join(appRoot, rel), 'utf8') }))
        const plans = collectUiSamplePlans(uiFiles, policy)
        runtimeStats.componentsPlanned = plans.componentPlans.length
        runtimeStats.componentsSkipped = plans.skipped
        runtimeStats.samplesPlanned = plans.componentPlans.reduce((acc, p) => acc + p.samples.length, 0)
        if (plans.componentPlans.length > 0 && args.includeSamples !== false) {
          const gal = generateComponentGallerySources({ componentPlans: plans.componentPlans, appRoot, testDirAbs: workspace.runDir })
          workspace.writeFile(gal.entryFileName, gal.entrySource)
          probeTestPaths.push(workspace.writeFile(gal.testFileName, gal.testSource))
          generatedSourcesForReturn.push({ fileName: gal.entryFileName, source: gal.entrySource }, { fileName: gal.testFileName, source: gal.testSource })
          runtimeStats.samplesTested = gal.samplesFlat.length
        }

        // 受控组件回调次数/重入环探针（独立于 gallery 受控初值，自带 signal 父层包装与计数器）
        if (allowRule('code/control-feedback-loop-sample-test') && targets.includes('ios')) {
          const fbTargets = selectFeedbackLoopTargets(plans.componentPlans)
          if (fbTargets.length > 0) {
            const fb = generateFeedbackLoopSources({ targets: fbTargets, appRoot, testDirAbs: workspace.runDir })
            workspace.writeFile(fb.entryFileName, fb.entrySource)
            probeTestPaths.push(workspace.writeFile(fb.testFileName, fb.testSource))
            generatedSourcesForReturn.push({ fileName: fb.entryFileName, source: fb.entrySource }, { fileName: fb.testFileName, source: fb.testSource })
            runtimeStats.feedbackLoopTargets = fbTargets.map((t) => t.componentName)
          }
        }
      }

      if (probeTestPaths.length > 0) {
        const run = await runTraceProbes({ appRoot, testFilesAbs: probeTestPaths, timeoutMs: args.timeoutMs || 240_000 })
        capturedSnapshots = run.snapshots || []
        stageReports.runtime = {
          ok: run.ok, exitCode: run.exitCode, timedOut: run.timedOut, spawnError: run.spawnError, elapsedMs: run.elapsedMs,
          testFailures: run.testFailures, auditErrors: run.auditErrors, snapshotsProduced: capturedSnapshots.length,
        }
        if (run.spawnError || run.timedOut || run.auditErrors.length > 0 || run.testFailures.length > 0) {
          executionErrors.push({
            stage: 'generated-probe-tests',
            command: run.command,
            timedOut: run.timedOut,
            exitCode: run.exitCode,
            auditErrors: run.auditErrors.slice(0, 10),
            testFailures: run.testFailures.slice(0, 10),
            outputTail: run.outputTail.slice(-1500),
          })
        }

        const ev = evaluateProbeRun(run, { policy, allowRule })
        findingsRaw.push(...ev.findings)
        for (const [k, v] of ev.evaluatedCounts) runtimeEvalCounts.set(k, (runtimeEvalCounts.get(k) || 0) + v)
        for (const [k, v] of ev.violationCounts) runtimeViolCounts.set(k, (runtimeViolCounts.get(k) || 0) + v)
        if (allowRule('code/runtime-warn-view-text-and-style-keys')) {
          const warnViol = (ev.violationCounts.get('code/runtime-warn-view-text-and-style-keys') || 0)
          const warnFindingCount = ev.findings.filter((f) => f.ruleId === 'code/runtime-warn-view-text-and-style-keys').length
          addContribution('code/runtime-warn-view-text-and-style-keys', {
            source: 'runtime-probe-warnings',
            status: warnFindingCount > 0 || warnViol > 0 ? 'violated' : 'passed',
            findingsCount: Math.max(warnViol, warnFindingCount),
            evaluated: capturedSnapshots.length || 1,
          })
        }
      }
    } finally {
      workspace.cleanup()
    }

    // nsh compat check（nshm 公开 API 跨版本兼容）：对有 Cargo.toml 的 Rust crate 真跑；无 cargo 或无基线如实记 notCovered
    if (allowRule('code/nshm-api-compat-check')) {
      const crateDirs = findRustCrateDirs(appRoot, nshJson)
      if (!crateDirs.length) {
        addContribution('code/nshm-api-compat-check', { source: 'native-compat', status: 'not-applicable', reason: '项目未声明 Rust crate（根目录无 Cargo.toml 且 nsh.json 无 rust 字段），nshm API 兼容性检查不适用' })
      } else {
        const results = []
        for (const dir of crateDirs) {
          const r = await runNshCompatCheck(dir, { appDir: appRoot, timeoutMs: Math.min(args.timeoutMs || 120_000, 180_000) })
          results.push({ dir, r })
        }
        const violated = results.filter((x) => x.r.status === 'violated')
        const allPassed = results.every((x) => x.r.status === 'passed')
        for (const x of violated) {
          for (const f of x.r.findings || []) {
            findingsRaw.push({
              ruleId: 'code/nshm-api-compat-check',
              severity: 'error',
              origin: 'native-compat',
              location: { file: path.relative(appRoot, path.join(x.dir, 'Cargo.toml')) || 'Cargo.toml' },
              locationKind: 'project',
              message: f.message,
              evidence: { crateDir: x.dir, ...(f.evidence || {}) },
              fix: {},
            })
          }
        }
        if (violated.length > 0) {
          addContribution('code/nshm-api-compat-check', { source: 'native-compat', status: 'violated', findingsCount: findingsRaw.filter((f) => f.ruleId === 'code/nshm-api-compat-check').length })
        } else if (allPassed) {
          addContribution('code/nshm-api-compat-check', { source: 'native-compat', status: 'passed', findingsCount: 0 })
        } else {
          const reasons = [...new Set(results.map((x) => `${path.relative(appRoot, x.dir) || '.'}: ${x.r.reason || (x.r.status === 'not-applicable' ? '非 crate 目录' : '未覆盖')}`))]
          addContribution('code/nshm-api-compat-check', { source: 'native-compat', status: 'notCovered', findingsCount: 0, reason: reasons.join('；') })
        }
      }
    }

    // TUI 整格与键盘执行器（默认不跑，targets 含 tui 或 checkTui/policy.checkTui 开启）
    if (allowRule('design/tui-cell-and-keyboard')) {
      if (args.checkTui === true || targets.includes('tui') || policy.checkTui === true) {
        const tuiRes = await runTuiExecutor({ appRoot, entryAbs, timeoutMs: Math.min(args.timeoutMs || 180_000, 180_000) })
        if (tuiRes.findings?.length) {
          for (const f of tuiRes.findings) {
            findingsRaw.push({
              ruleId: 'design/tui-cell-and-keyboard',
              severity: 'warn',
              origin: 'probe-tui',
              location: {},
              locationKind: 'runtime-node',
              dedupeKey: f.dedupeKey,
              message: f.message,
              evidence: f.evidence || {},
              fix: {},
            })
          }
        }
        addContribution('design/tui-cell-and-keyboard', {
          source: 'tui-probe',
          status: tuiRes.status,
          reason: tuiRes.reason,
          findingsCount: tuiRes.findings?.length || 0,
          details: tuiRes.details,
        })
      } else {
        addContribution('design/tui-cell-and-keyboard', { source: 'tui-probe', status: 'notCovered', reason: 'TUI 探针默认未开启；把 "tui" 加入 targets 或传 checkTui: true（或 policy.checkTui=true）即执行 nsh test --target tui 实测单元格网格' })
      }
    }
  } else {
    // static 模式：compat/TUI 是脚本执行器，静态模式如实标未运行
    addContribution('code/nshm-api-compat-check', { source: 'native-compat', status: 'notCovered', reason: 'mode="static" 未运行 nsh compat check 子进程（改跑 mode="fast" 或设 scope 包含原生门禁）' })
    addContribution('design/tui-cell-and-keyboard', { source: 'tui-probe', status: 'notCovered', reason: 'mode="static" 未运行 TUI 探针（改跑 mode="fast" 并开启 checkTui）' })
  }

  // 为每个运行期规则补 evaluated/violation 计数与未覆盖原因贡献
  for (const rid of RUNTIME_RULE_IDS) {
    if (!allowRule(rid)) continue
    const evalCount = runtimeEvalCounts.get(rid) || 0
    const violCount = runtimeViolCounts.get(rid) || 0
    if (violCount > 0) {
      addContribution(rid, { source: 'runtime-probe', status: 'violated', findingsCount: violCount, evaluated: evalCount })
    } else if (evalCount > 0) {
      addContribution(rid, { source: 'runtime-probe', status: 'passed', evaluated: evalCount, findingsCount: 0 })
    } else {
      addContribution(rid, { source: 'runtime-probe', status: 'notCovered', evaluated: 0, findingsCount: 0, reason: explainRuntimeNotCovered(rid, { mode, hasTsxEntry, policy, runtimeStats }) })
    }
  }

  // 3 条 manual 规则的测量取证执行器：真实运行并产出复核卡
  const manualReviewCards = []
  for (const rid of MANUAL_EVIDENCE_RULE_IDS) {
    if (!allowRule(rid)) continue
    const card = runManualEvidenceExecutor(rid, { snapshots: capturedSnapshots, findings: findingsRaw })
    card.measuredScenarioCount = card.measuredEvidence.perScenario ? card.measuredEvidence.perScenario.length : undefined
    manualReviewCards.push(card)
    addContribution(rid, {
      source: 'manual-evidence-executor',
      status: 'manual-review',
      reason: capturedSnapshots.length
        ? '人工判断规则：已生成基于真实运行快照测量的复核卡（见 manualReviewCards），机器不判 passed'
        : '人工判断规则：本次无运行快照可测量（已生成空测量基线复核卡），机器不判 passed',
    })
  }

  // 先组装不含自检结果的报告草稿，跑「报告诚实」自检器（自检器规则本身在草稿中暂记为 notCovered 占位，不参与 pass 判断）
  const scopeFilteredCatalog = loadCatalog().filter((r) => {
    if (!allowRule(r.id)) return false
    if (scope === 'design' && r.guide !== 'design') return false
    if (scope === 'coding' && r.guide !== 'coding') return false
    return true
  })
  const defaultReasonFor = (r) => {
    if (RUNTIME_RULE_IDS.includes(r.id)) return explainRuntimeNotCovered(r.id, { mode, hasTsxEntry, policy, runtimeStats })
    return `本次审计未执行该规则的执行器（mode=${mode} 或规则被过滤条件排除；未检查不计为通过）`
  }

  if (allowRule(HONESTY_RULE_ID)) {
    addContribution(HONESTY_RULE_ID, { source: 'report-self-check', status: 'notCovered', findingsCount: 0, reason: '自检器运行前的占位状态（自检完成后立即更新为真实结果）' })
  }
  const draftCoverage = mergeCoverageContributions({ catalogRules: scopeFilteredCatalog, contributionsByRule, defaultReasonFor })
  const draftCoverageMap = new Map(draftCoverage.map((c) => [c.ruleId, c]))
  const draftReport = {
    finishingChecklist: buildFinishingGroups([], draftCoverageMap),
    coverage: draftCoverage,
    findings: findingsRaw,
    totalFindingsBeforeCap: findingsRaw.length,
  }
  const honestyIssues = allowRule(HONESTY_RULE_ID) ? evaluateReportHonesty(draftReport) : []
  if (allowRule(HONESTY_RULE_ID)) {
    // 替换占位贡献，写入自检真实结论
    const list = contributionsByRule.get(HONESTY_RULE_ID) || []
    contributionsByRule.set(HONESTY_RULE_ID, [...list.filter((c) => c.reason !== '自检器运行前的占位状态（自检完成后立即更新为真实结果）'), {
      source: 'report-self-check',
      status: honestyIssues.length ? 'violated' : 'passed',
      findingsCount: honestyIssues.length,
      reason: `报告诚实性自检器已核对 15 组顺序/autoStatus/manualReviewStatus、未覆盖不冒充 pass、manual 不标 passed、notCovered 必附原因、截断计数一致性（本次发现 ${honestyIssues.length} 处问题）`,
    }])
    for (const iss of honestyIssues) {
      findingsRaw.push({
        ...iss,
        guide: ['design'],
        title: getRuleById(HONESTY_RULE_ID)?.title || HONESTY_RULE_ID,
        level: 'must',
        mode: 'auto',
        origin: 'report-self-check',
        location: {},
        locationKind: 'manifest',
        fix: { suggestion: '修正报告组装逻辑：未覆盖/未检查的规则不得计入 pass，manual 规则不得标机器 passed，notCovered 必须写明原因。' },
      })
    }
  }

  const coverageList = mergeCoverageContributions({ catalogRules: scopeFilteredCatalog, contributionsByRule, defaultReasonFor })
  const coverageMap = new Map(coverageList.map((c) => [c.ruleId, c]))

  const mergedFindings = mergeAndSortFindings(findingsRaw).map((f) => {
    const meta = getRuleById(f.ruleId)
    return { level: meta?.level || f.level, mode: meta?.mode || f.mode, guide: meta ? [meta.guide] : f.guide, title: meta?.title || f.title, ...f }
  })

  const autoCov = coverageList.filter((c) => (getRuleById(c.ruleId)?.mode || 'auto') === 'auto')
  const autoErrorFindings = mergedFindings.filter((f) => f.severity === 'error' && f.mode === 'auto')
  const finishingChecklist = buildFinishingGroups(mergedFindings, coverageMap)

  return {
    scope: 'project-audit',
    mode,
    ok: autoErrorFindings.length === 0 && executionErrors.length === 0,
    appRoot,
    nshEntry: entryRel,
    runId,
    elapsedMs: Date.now() - startedAt,
    summary: {
      findingsTotal: mergedFindings.length,
      errors: mergedFindings.filter((f) => f.severity === 'error').length,
      warnings: mergedFindings.filter((f) => f.severity === 'warn').length,
      info: mergedFindings.filter((f) => f.severity === 'info').length,
      autoErrors: autoErrorFindings.length,
      autoWarnings: mergedFindings.filter((f) => f.severity === 'warn' && f.mode === 'auto').length,
      proxyFindings: mergedFindings.filter((f) => f.mode === 'proxy').length,
      rulesTotalInScope: scopeFilteredCatalog.length,
      implementedRulesInScope: scopeFilteredCatalog.filter((r) => implementedRuleIds.has(r.id)).length,
      autoRulesPassed: autoCov.filter((c) => c.status === 'passed').length,
      autoRulesViolated: autoCov.filter((c) => c.status === 'violated').length,
      autoRulesNotCovered: autoCov.filter((c) => c.status === 'notCovered').length,
      autoRulesNotApplicable: autoCov.filter((c) => c.status === 'not-applicable').length,
      proxyRulesCheckedClean: coverageList.filter((c) => c.status === 'proxy-checked-clean').length,
      manualReviewCardsCount: manualReviewCards.length,
      executionErrorCount: executionErrors.length,
    },
    stages: stageReports,
    runtimeSamples: runtimeStats,
    executionErrors,
    coverage: coverageList,
    finishingChecklist,
    implementationChecklist: buildImplementationChecklist(coverageList),
    manualReviewCards,
    reportSelfCheck: { ruleId: HONESTY_RULE_ID, issuesFound: honestyIssues.length },
    ...(args.returnGeneratedTests ? { generatedTests: generatedSourcesForReturn } : {}),
    findings: mergedFindings.slice(0, maxFindings),
    totalFindingsBeforeCap: mergedFindings.length,
    truncated: mergedFindings.length > maxFindings,
  }
}

function findRustCrateDirs(appRoot, nshJson) {
  const candidates = [appRoot]
  if (nshJson.rust) {
    const list = Array.isArray(nshJson.rust) ? nshJson.rust : [nshJson.rust]
    for (const r of list) if (typeof r === 'string') candidates.push(path.resolve(appRoot, r))
  }
  const out = []
  const seen = new Set()
  for (const c of candidates) {
    const resolved = path.resolve(c)
    if (seen.has(resolved)) continue
    seen.add(resolved)
    if (fs.existsSync(path.join(resolved, 'Cargo.toml'))) out.push(resolved)
  }
  return out
}

function buildFinishingGroups(findings, coverageMap) {
  const rawGroups = getChecklistRaw('finishing').groups
  return rawGroups.map((g) => {
    const autoRules = g.ruleIds.filter((rid) => getRuleById(rid)?.mode === 'auto')
    const statuses = autoRules.map((rid) => coverageMap.get(rid)?.status || 'notCovered')
    const violated = statuses.filter((s) => s === 'violated').length
    const passed = statuses.filter((s) => s === 'passed').length
    const notCovered = statuses.filter((s) => s === 'notCovered').length
    let autoStatus = 'pass'
    if (!autoRules.length) autoStatus = 'not-run'
    else if (violated > 0) autoStatus = 'fail'
    else if (notCovered > 0 || passed === 0) autoStatus = 'partial'
    const groupFindings = findings.filter((f) => autoRules.includes(f.ruleId) || (f.relatedRuleIds || []).some((r) => autoRules.includes(r)))
    return {
      group: g.group,
      sourceLines: g.sourceLines,
      autoStatus,
      manualReviewStatus: 'pending-human',
      groupStatusNote: 'autoStatus 只反映 auto 规则的执行结果；proxy 与 manual 规则不计入机器通过（manualReviewStatus 单独列出，人工确认前绝不标整组完整通过）',
      autoRuleCounts: { total: autoRules.length, passed, violated, notCovered },
      findingsCount: groupFindings.length,
      notCoveredRules: autoRules.filter((rid) => (coverageMap.get(rid)?.status || 'notCovered') === 'notCovered'),
      manualItems: g.manual || [],
    }
  })
}
