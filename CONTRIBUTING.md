# 贡献指南（nsh-dev-guide-mcp）

欢迎修改与提交 Issue。开始前请先阅读本说明，尤其是许可证与测试约束。

## 许可证须知（MITNC-1.0）

本项目采用 [`LICENSE`](./LICENSE) 中的 **MITNC-1.0（MIT + No Claude）** 许可证。它不是 OSI 开源许可证：第 2 条排除了 Anthropic, PBC 及其关联方和代表它们行事的工具/代理的复制、训练、评估与使用等权利。

- 提交贡献即表示你同意按 MITNC-1.0 授权你的贡献（包括保留版权声明与许可证的 flow-down 条款）。
- 被排除主体（Anthropic PBC 及其关联方/代理人）提交的代码或修改本作品的权利不受本许可证授予；项目维护者会拒绝违反许可证的自动化抓取或训练用途贡献。

## 环境与运行

- Node.js **≥ 20**（ESM，无构建步骤，不需要 TypeScript 编译）。
- 本机 `nsh` CLI（开发与测试基准为 `nsh 0.11.0`），用于原生门禁与无头 `nsh test --trace` 集成测试。
- 可选 `cargo`/`rustc`：无 cargo 时 Rust 相关原生门禁和 `nsh compat check` 应走 `notCovered` 分支，测试不允许依赖「本机一定有 cargo」。

```bash
npm install
npm test        # 等价于 node --test --test-force-exit tests/unit/*.test.mjs tests/integration/*.test.mjs
```

**测试规范（强制）：**
1. 测试脚本必须保留 `--test-force-exit`，因为 `nsh test` 子进程、定时器或测试 runner 句柄可能让 Node 进程跑完后挂住空转。
2. 输出保持干净：不得引入新的 Node 运行时警告（`Warning:` / `ExperimentalWarning` / `DeprecationWarning`）或未捕获的 Promise rejection。
3. 断言具体行为与具体值，优先 `assert.equal` / `assert.deepEqual` / `assert.match`；不要只写空泛的 `assert.ok(truthy)` 代替行为断言。
4. 测试不得修改仓库内真实用户 fixture 源码；临时工程一律建在 `os.tmpdir()` 下并在 `finally` 中清理（包括项目内生成的 `.nsh/guide-audit` 临时探针目录）。

## 新增或修改规则执行器

规则台账在 `standards/rules-catalog.json`（共 144 条，id 唯一）。仓库的底线是：**`implemented: true` 必须有真实执行器、真实调用点和测试证明它会响，绝不拿占位函数或空数组充数**。

### 加一条静态规则

1. 在 `src/rules/tsx-rules/`（TSX AST）或 `src/rules/rust-rules.mjs` / `src/rules/rust-extra-rules.mjs`（Rust Lezer 语法树）中实现纯函数检测器，或加入 `manifest-*.mjs`（项目级配置/文档）。
2. 把规则 id 注册进 `src/services/static-audit.mjs` 的 `STATIC_DETECTORS`。**键名必须是台账里真实存在的规则 id**（`runStaticOnFiles` 会校验 `STATIC_DETECTORS` 键都在台账中，有后缀的辅助函数不要直接 spread 进去，映射到正式规则 id 或合并成 `combineDetectors`）。
3. 若 `applicable === false` 返回 `{ findings: [], applicable: false, reason: '...' }`，审计器会自动记为 `not-applicable`（附原因），不要对不适用项目返回空数组冒充 `passed`。
4. 在 `tests/unit/static-rules.test.mjs` 的 `CASES` 中补齐正反例（文件顶部有键集合与 `STATIC_DETECTORS` 严格相等的检查）：
   - `good`：合法写法 + `policy`/`nshJson` 等上下文，`coverage.status` 应为 `passed` 或 `not-applicable` 且无违规；
   - `bad`：违规写法，指定准确的 `expectedBadLine`（或按 bad 下标返回行号的函数）；
   - 不确定是否误伤官方示例时，直接跑 `tests/unit/golden-guide-blocks.test.mjs`。
5. 写好后**先确认新反例确实让测试变红**（例如临时断言语义错误时断言必失败），再恢复绿。

### 加一条运行时规则

1. 纯判定函数放进 `src/rules/probe-rules/` 下的合适模块（按单快照描述符 `{ applicable, evaluate }` 或跨快照 `evaluateCrossSnapshotActionRules` 形式），只读 `snap` 和 `policy`，不在规则内做 IO。
2. 在 `src/services/probe-evaluator.mjs` 中接入 `EXTRA_SINGLE_DESCRIPTORS` 或跨快照列表，使其进入 `RUNTIME_RULE_IDS`；`evaluateProbeRun` 会自动统计 `evaluatedCounts` 与 `violationCounts`。
3. 如果该规则只在特定条件下适用（如需要玻璃节点、需要 `policy.alignSelectors`），把它的专属 `notCovered` 原因写进 `explainRuntimeNotCovered`。**绝不能在没有评估样本时把 `evaluatedCount` 写成非零来凑 `passed`**。
4. 测试要求：
   - 在 `tests/unit/new-runtime-rules.test.mjs`（或相应单测文件）写通过 `evaluateProbeRun` 的正反例；
   - 在 `tests/integration/new-executors-live.test.mjs` 或新集成测试中，用真实 `nsh test` 跑好/坏对照，断言违规只落在坏样本、好样本 0 误报；
   - 若规则在空默认场景下必须保持 `notCovered`（例如需要显式配置的列表/浮层/对齐探针），在默认审计测试中断言未误报且 `reason` 可读。

### 改完任何执行器后

运行 `tests/unit/executor-manifest.test.mjs`：它会检查 `getImplementedRuleIds()` 与台账完全相等，并检查每条规则登记在清单中的测试文件真实存在且包含该规则 id 字符串。

## 修改 `guide_advise` 官方方案或起步模板

- 官方样式/编码方案的结构化知识在 `src/services/official-scheme.mjs`；起步模板文件在 `standards/starter-kit-ts.json`。
- **不要给 AI 编不存在组件导出或模块路径**：`tests/integration/official-scheme-starter.test.mjs` 会从 `nsh init` 生成的真实 `.d.ts` 核对 `nsh`/`nsh/base` 导出，并核对 `appMustBuildInUi` 里的组件确实没有同名内置导出。
- 修改 `starter-kit-ts.json` 中的任何文件后，必须跑该集成测试——它会把整套文件写进临时 `nsh init` 工程，要求 `nsh check --format json` 0 诊断且默认全量 `runProjectAudit` **0 findings**。达不到就不要合入。

## 修改 MCP 工具入参 schema

`src/services/mcp-tools.mjs` 中 `MCP_TOOLS` 的 `inputSchema` 是对外声明，`VALIDATORS` 是 `callTool` 的运行时严格校验表。模块加载时会自动把 `inputSchema` 的属性与 `enum` 合并进 `VALIDATORS`，同时保留 `VALIDATORS` 更严格的数值上下限和 `additionalProperties: false`。测试里有一条「两份 schema 属性键集合与 `enum` 完全同步」的断言，修改时请两边一起理解，不要为了过测试删掉 `additionalProperties` 或必要校验。

## 同步官方指南快照

指南快照随仓库锁定（`standards/provenance.json` 记录两份 `.md` 与台账的 SHA-256）。更新标准必须显式执行：

```bash
npm run sync:guides
# 或离线：node scripts/sync-guides.mjs --from-dir <含 zh-CN__docs__design-guides.md 的目录>
```

哈希变化后：
1. 脚本不会自动改写规则行号。请对照新 Markdown 人工/代理核对台账中受影响规则的 `lines`、`quote`、语义。
2. 跑 `npm test`，其中黄金测试会把新版指南的全部代码块抽出来跑 `auto` 静态规则，必须保持 **0 `auto` 误报**。
3. 同步更新 `README.md` 中相应数字（行数、规则统计、测试数）后再提交。

## 提交前自查清单

- `npm test` 全绿，输出无 Node 警告。
- 无 `/Users/...` 等个人机器绝对路径写进源码、模板或通用文档示例（本机生成的 `dsh-bundle/cordis.patch.yml` 已在 `.gitignore` 中，不提交）。
- 没有把密钥、token、个人配置写进代码或文档。
- 遵守仓库风格：简体中文注释/文档说明「为什么」，代码标识符用英文原名，依赖保持单向，不为凑功能造未使用的占位模块。
