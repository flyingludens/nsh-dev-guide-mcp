# nsh-dev-guide-mcp 架构说明

本文说明当前仓库（`nsh-dev-guide-mcp` 0.1.0）的实际代码结构、执行管线、规则执行器注册机制、覆盖合并口径与非破坏保证。所有模块均为 Node.js ≥ 20 ESM（`.mjs`），无编译步骤。

## 1. 总体分层（依赖单向向下）

```text
客户端（MCP stdio / 终端）
   │
   ├─▶ src/mcp-server.mjs         MCP 协议入口：ListTools 返回 MCP_TOOLS，CallTool 调 callTool
   └─▶ src/cli.mjs                CLI 入口：解析 argv，调用与 MCP 相同的工具或服务
              │
              ▼
src/services/mcp-tools.mjs        10 个工具的声明（inputSchema）、运行时参数校验（VALIDATORS 自动同步 inputSchema 属性与 enum）、分发
              │
              ▼
src/services/                     业务编排层（组合执行器与产出报告/简报）
   ├─ guidance-service.mjs        guide_advise 简报、项目画像读取、预算裁剪
   ├─ official-scheme.mjs         官方样式/编码方案结构化知识与语言/模板决策（读 starter-kit-ts.json）
   ├─ checklists.mjs              6 类检查表组装，ruleIds 绑定校验
   ├─ static-audit.mjs            96 个静态检测器注册表（STATIC_DETECTORS）与执行、行内豁免、scope/ruleIds 过滤
   ├─ native-audit-service.mjs    nsh check / 隔离目录 nsh build / 可选 nsh test 门禁
   ├─ probe-evaluator.mjs         38 个运行期规则执行器统一求值与计数、跨场景重复折叠
   ├─ coverage-merger.mjs         纯函数：多阶段贡献合并成规则级 coverage（真值表见下文）
   ├─ report-honesty.mjs          报告诚实自检器（design/finishing-groups-coverage-honesty）与 implementationChecklist
   ├─ project-audit-service.mjs   audit_project 总编排（原生 + 静态 + 运行时 + compat + TUI + manual 取证 + 自检）
   ├─ sample-audit-service.mjs    audit_component_samples 编排
   ├─ test-emit-service.mjs       audit_emit_tests 导出与冲突预检（默认拒绝覆盖）
   ├─ tui-audit.mjs               TUI 单元格与键盘探针执行器（design/tui-cell-and-keyboard）
   └─ executor-registry.mjs       getImplementedRuleIds()：汇总各执行器模块导出得到已实现规则集合
              │
              ▼
src/probes/   src/rules/   src/static/   src/adapters/   src/runner/   src/domain/   src/infra/
```

## 2. 目录职责速查

| 目录 | 职责与主要文件 |
|---|---|
| `src/domain/` | 纯函数领域计算，无 IO：`color.mjs`（解析颜色、WCAG 对比度、合成）、`geometry.mjs`（相交、insets、圆角切角距离、hitSlop 外扩）、`finding.mjs`（合并与排序）、`schema.mjs`（参数 JSON Schema 子集校验 `assertValid`） |
| `src/infra/` | 基础设施：`proc.mjs`（`runCommand`、`runCommandMergedOutput` 共享 fd 保序、`commandExists`、超时时杀进程组）、`fs-walk.mjs`（源码文件遍历）、`logger.mjs`（stderr 日志，不污染 MCP stdio stdout） |
| `src/static/` | 解析与静态分析基础：`ts-parse.mjs`（基于 `typescript@5.9.3` 的 AST、JSX 属性、类名提取、导入与节点定位）、`ts-types-lite.mjs`（类型别名/接口字段解析、字符串联合解析）、`rust-parse.mjs`（基于 `@lezer/rust` 的 Rust 语法树与文档注释）、`project-graph.mjs`（层级判定、依赖图与循环检测、路径归一） |
| `src/rules/` | 具体规则判据：`tsx-rules/`（按行为拆分的多组纯静态检测器）、`rust-rules.mjs` 与 `rust-extra-rules.mjs`、`manifest-rules.mjs` 与 `manifest-project-rules.mjs`（含默认主题色表与色板解析）、`static-remaining-rules.mjs`、`manual-evidence-rules.mjs`（3 条人工规则测量取证执行器）、`probe-rules/`（单快照与序列纯运行期规则：`index.mjs`、`style-geometry-glass.mjs`、`misc-runtime-rules.mjs`、`action-sequence-rules.mjs`、`snapshot-utils.mjs`）、`registry.mjs`（加载 144 条规则台账与 policy） |
| `src/probes/` | 生成嵌入到临时 `.test.tsx` 里的测试源码（纯字符串生成函数）：`collector-snippet.mjs`（`__emitAudit`、`__runHoverProbe`、disabled/列表/选中/链接/工作量探针函数）、`app-scenarios.mjs`（场景 DSL → TS 编译器与默认场景定义）、`component-matrix.mjs`（ui 组件采样计划与 gallery 源码生成）、`sample-props.mjs`（从 Props 类型合成安全样本值，含 `mergeOverridesIntoPlan`）、`feedback-loop-probe.mjs`（受控组件回调次数/重入环探针） |
| `src/adapters/` | 真实 NSH 输出解析：`trace-parser.mjs`（`parseTraceStream` 解析挂载批次与 `__AUDIT__` 行、`ViewStyle`/`ViewProps`/`Tokens` 字段）、`trace-state.mjs`（`createTraceWorld`/`buildTraceObservations` 维护原生视图树并按观测切快照）、`nsh-json.mjs`（`nsh check` JSON 诊断解析）、`bundler-log.mjs`（bundler warn/error 提取） |
| `src/runner/` | 子进程执行封装：`nsh-cli.mjs`（`runNshCheck`、`runNshCompatCheck`、`mapCompatCheckResult` 等）、`probe-workspace.mjs`（`.nsh/guide-audit/<runId>/` 隔离工作目录与幂等清理）、`probe-runner.mjs`（`runTraceProbes` 合并 stdout/stderr 跑 `nsh test --trace` 并返回 `snapshots`/`runtimeWarnings`/`testFailures`/`auditErrors`） |

## 3. 144 条规则如何对应真实执行器

`standards/rules-catalog.json` 共 **144 条**规则（`auto` 101、`proxy` 40、`manual` 3）。`getImplementedRuleIds()`（`src/services/executor-registry.mjs`）直接取各执行器注册表的并集：

| 执行器来源 | 数量/覆盖 | 调用点 |
|---|---|---|
| `STATIC_DETECTORS`（`src/services/static-audit.mjs`） | 96 个键，每个键唯一对应台账规则 id | `runStaticOnFiles` / `runStaticProjectAudit` 逐键调用，支持返回数组或 `{ findings, applicable, reason, details }` |
| `RUNTIME_RULE_IDS`（`src/services/probe-evaluator.mjs`） | 38 个运行期规则 id（无静态/运行期 id 交集） | `evaluateProbeRun` 对 `run.snapshots` 执行 23 个新单快照描述符 + 9 个原有单快照函数 + 键盘避让，再执行序列规则与 6 个跨快照/配置规则，统计 `evaluatedCounts` 和 `violationCounts` |
| 原生门禁映射 | 4 条规则 id | `runNativeAudit` 产出 `native.coverage`（`nsh check`、`nsh build`、项目 `nsh test` 门禁、运行期 warn） |
| 专项服务执行器（`SERVICE_EXECUTOR_RULE_IDS`） | 3 条：`code/nshm-api-compat-check`、`design/tui-cell-and-keyboard`、`design/finishing-groups-coverage-honesty` | `runProjectAudit` 中分别调用 `runNshCompatCheck`、`runTuiExecutor`、`evaluateReportHonesty` |
| 人工测量取证执行器（`MANUAL_EVIDENCE_RULE_IDS`） | 3 条 `manual` 规则 | `runManualEvidenceExecutor` 基于本次捕获的真实运行快照生成复核卡 |

`tests/unit/executor-manifest.test.mjs` 强制断言 `getImplementedRuleIds()` 与台账 144 个 id 集合 `deepEqual`，且每条规则映射到真实存在、含该规则 id 断言的测试文件。`list_rules` 的 `implemented` 直接查这个集合，不会手写凑数。

## 4. 覆盖状态合并真值表（`coverage-merger.mjs`）

`runProjectAudit` 把每个阶段的结果转成统一贡献（`{ source, status, reason?, findingsCount?, evaluated? }`），由纯函数 `mergeCoverageContributions` 合并：

- **`manual` 规则**：有执行器产出复核卡 → `manual-review`（永远不写 `passed`）；否则 `notCovered` 附原因。
- **任一执行器 `violated`** → 最终 `status: "violated"`（违规优先，不被其它干净执行器抵消）。
- **`proxy` 规则**：无违规但有干净执行贡献 → `proxy-checked-clean`（`reason` 明确这不是机器硬 `passed`）；全部为 `not-applicable` → `not-applicable`；其余 `notCovered` 并带非空 `reason`。
- **`auto` 规则**：有干净执行贡献（静态/原生 `passed` 或运行期 `evaluatedCount > 0`）→ `passed`；全部 `not-applicable` → `not-applicable`；其余 `notCovered` 且 `reason` 非空（由贡献原因或 `explainRuntimeNotCovered` 生成）。

### 报告诚实自检固定点

`runProjectAudit` 先用占位状态组装草稿报告，调用 `evaluateReportHonesty` 检查 15 组名称与顺序、`autoStatus` 枚举、`manualReviewStatus: "pending-human"`、有 `notCovered` 或违规时不标 `autoStatus: "pass"`、`manual` 不标机器 `passed`、`notCovered` 必有 `reason`、计数一致性。自检完成后再把自检规则自身状态更新为 `passed`/`violated` 并重新组装最终 coverage 与报告，保证最终报告再次交给 `evaluateReportHonesty` 时返回空数组（集成测试对这一点有明确断言）。

## 5. 运行期探针管线

1. `project-audit-service` 在 `.nsh/guide-audit/<runId>/` 下生成 `app-scenarios.test.tsx`（默认 7 场景 + 自定义场景 DSL）、组件 gallery 的 `.entry.tsx` + `.test.tsx`，以及可选的 `feedback-loop.test.tsx`（对带 `checked` 受控 prop 的组件生成 signal 父层与 `onChange` 计数器 Text，统计一次按下后的即时回调次数与 120ms 静置后回调次数）。
2. `runTraceProbes` 用 `runCommandMergedOutput` 让子进程把 `--trace` 批次（stdout）与 `console.log('__AUDIT__'+...)` / 引擎 `warn`（stderr）写入同一文件描述符，保证交错时序严格按真实发生顺序。
3. `parseTraceStream` 按 `── <label>: N items` 批次切分（3 空格缩进行解析为 `Create`/`Insert`/`Remove`/`Delete`/`Frame`/`Events`/`ViewStyle`/`ViewProps`/`Text`/`Tokens`），`buildTraceObservations` 维护原生节点树并在遇到 `__AUDIT__` 行时切出带 `nodes`、`ax`、`spanByText`、`work`、`texts`、探针附加信息的快照。
4. `evaluateProbeRun` 只把快照交给纯规则函数判定，不在规则层做 IO。

### 探针默认行为与误报防线

- **禁外网**：默认每个 `open` 都带 `network: {}`（桩网络），不会请求真实外部接口。
- **默认不乱点副作用未知的按钮**：默认桌面场景不自动测工作量或自动开浮层；`probeWorkBudget` 与 `probeOverlay` 由用户通过场景步骤显式指定目标。
- **不平铺 `open=true` 浮层样本**：`sample-props.mjs` 默认状态采样只含 `disabled`/`checked`/`readonly`/`selected`，避免模态 Dialog 弹出劫持 Tab 焦点造成整屏焦点误报。
- **样本作用域隔离**：组件样本包装在带唯一 `testID`（`__sample_N`）的容器内，`scopeTestID` 将几何/对比度等检查限定在样本子树内；受控反馈环计数器 Text 放在包装容器外部。

## 6. 非破坏保证与沙箱边界

- **不修改被测用户源码**：所有审计器只读源码文件；临时生成物只写入 `<app>/.nsh/guide-audit/<runId>/`（`.nsh/` 默认在 `.gitignore` 中且被 `nsh test` 扫描忽略），并在 `finally` 中删除 `runId` 子目录，父目录为空时顺手删除父目录。
- **不覆盖项目默认构建产物**：`nsh build` 输出通过 `-o` 重定向到系统临时目录（如 `os.tmpdir()/nsh-guide-build-*`）并在结束后删除，不碰用户 `.nsh/out`。
- **测试沙箱无真实外部副作用**：`openUrl` 在无头 `nsh test` 沙箱中只记录进 `app.openedUrls()` 而不打开浏览器；`probeOverlay` 仅在用户显式给 `trigger` 时执行；`probeLink` 点击链接也只会在沙箱内改本地状态。
- **行内豁免公开计数**：`nsh-audit-allow: <ruleId> <理由>` 行内注释只抑制对应行/指定规则，审计汇总中公开 `suppressedInline` 计数。

## 7. 测试结构（`npm test`）

`package.json` 的 `test` 脚本固定带 `--test-force-exit`，运行 `tests/unit/*.test.mjs` 和 `tests/integration/*.test.mjs`。主要防线：

- **静态正反例配对**：`tests/unit/static-rules.test.mjs` 断言测试用例登记表键集合与 `STATIC_DETECTORS` 键集合严格 `deepEqual`，每个检测器都有正例不误报和反例命中行号测试。
- **官方代码块黄金测试**：`tests/unit/golden-guide-blocks.test.mjs` 抽取两份内置指南全部 **52 段**官方 `tsx`/`rust` 代码块，断言 `mode: "auto"` 规则 **0 误报**。
- **运行期纯规则单测**：`probe-rules.test.mjs`、`new-runtime-rules.test.mjs` 通过真实 `evaluateProbeRun` 入口测适用性判断与命中判据。
- **真机集成测试**：用 `nsh init` 建临时工程实测原生门禁、坏组件样本、应用场景动作探针、受控反馈环、compat 无 cargo 分支、TUI 探针、起步模板全量审计 0 findings、MCP 官方客户端 stdio 协议（10 个工具全调用一遍）以及 `dsh-bundle/bin/start-mcp.sh` 外部拉起握手。
- **数据真实性核对**：`official-scheme-starter.test.mjs` 从 `nsh init` 生成的真实 `.d.ts` 核对 `official-scheme.mjs` 声称的每一个 `nsh`/`nsh/base` 导出确实存在、声称需自建的确实未内置；`executor-manifest.test.mjs` 锁定 144 执行器与测试文件映射。
