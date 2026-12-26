import { implementedStaticRuleIds } from './static-audit.mjs'
import { RUNTIME_RULE_IDS } from './probe-evaluator.mjs'
import { MANUAL_EVIDENCE_RULE_IDS } from '../rules/manual-evidence-rules.mjs'

/** 原生脚本门禁执行器覆盖的规则 id。 */
export const NATIVE_EXECUTOR_RULE_IDS = [
  'code/native-check-types-and-classes',
  'code/native-build-bundle-errors-and-warnings',
  'code/test-and-lint-native-gates',
  'code/runtime-warn-view-text-and-style-keys',
]

/** 项目审计中的专项服务执行器覆盖的规则 id（Rust API 兼容 CLI、TUI 探针、报告诚实性自检器）。 */
export const SERVICE_EXECUTOR_RULE_IDS = [
  'code/nshm-api-compat-check',
  'design/tui-cell-and-keyboard',
  'design/finishing-groups-coverage-honesty',
]

/**
 * 真实执行器注册集合（来自各执行器模块自身的导出，不是手写凑数列表）：
 * - 静态 AST/项目检测器：STATIC_DETECTORS 键集合（runStaticOnFiles 会逐键调用）
 * - 原生门禁：native-audit-service 实际运行的规则
 * - 运行时探针：evaluateProbeRun 实际求值的规则
 * - 专项服务与人工测量取证执行器：project-audit-service 实际调用的执行器
 */
export function getImplementedRuleIds() {
  return new Set([
    ...implementedStaticRuleIds(),
    ...NATIVE_EXECUTOR_RULE_IDS,
    ...RUNTIME_RULE_IDS,
    ...SERVICE_EXECUTOR_RULE_IDS,
    ...MANUAL_EVIDENCE_RULE_IDS,
  ])
}
