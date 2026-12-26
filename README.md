# nsh-dev-guide-mcp

NSH（Native Shell）应用的**官方开发指导与脚本/样例测试审计** MCP 服务器（stdio，基于官方 `@modelcontextprotocol/sdk`）。

它把 NSH 官方《设计指南》与《编码指南》固化成**锁定版本的规则台账（144 条）**、**官方样式/编码方案知识**与**经真机验证的起步模板**，并通过 10 个 MCP 工具和命令行接口提供两类能力：

1. **开发阶段指导**：新项目该用什么语言、目录结构怎么建、官方分层样式组件怎么封装（`nsh` / `nsh/base` / 应用 `ui/` / `pages/`）、主题语义 token 和 Tailwind `class` 怎么写，以及任务级的 `must`/`should` 规则简报和代码预检。
2. **可执行审计**：不靠提示词约束模型，而是真跑 `nsh check`、`nsh build`、TSX/Rust AST 静态规则、无头 `nsh test --trace` 应用场景矩阵、`ui/` 组件样本测试、受控组件回调环探针、可选 `nsh compat check` 与 TUI 单元格探针，产出严格区分「已检查通过 / 违规 / 代理检查干净 / 人工复核 / 不适用 / 未覆盖」的报告。

> **重要说明（诚实边界）**
> - 规则台账 144 条全部注册真实执行器（`list_rules` 的 `implemented` 全为 `true`），但「有执行器」不等于「所有项目默认都能跑出 `passed`」：需要显式配置或特定环境的规则在缺条件时会如实标 `notCovered` 并写明开启方式。
> - `proxy` 启发式规则检查干净标 `proxy-checked-clean`（不写机器硬 `passed`）；`manual` 规则只产出带实测数据的复核卡（`manual-review`）和 `manualReviewStatus: "pending-human"`，**机器永不替人工判通过**。
> - 本项目**不含离屏像素截图审计**；真机 VoiceOver / TalkBack 读屏等人工验收项保留给人工完成。
> - 内置两份中文指南 Markdown 快照与 SHA-256（见 `standards/provenance.json`），运行时不会联网偷偷更换审计标准；升级指南需手动执行同步脚本。

## 许可证（MITNC-1.0：MIT + No Claude）

本项目使用 **[MITNC-1.0 License](./LICENSE)**（SPDX 标识：`LicenseRef-MITNC-1.0`），许可证原文取自上游 [`the-shop/mitnc`](https://github.com/the-shop/mitnc) 的冻结版本 [`versions/MITNC-1.0/LICENSE`](https://github.com/the-shop/mitnc/blob/main/versions/MITNC-1.0/LICENSE)。

- **性质**：Source-Available（源码可见）许可证，**不是 OSI 意义上的开源许可证**（因为它排除了特定主体）。
- **条款要点**：除「Excluded Party（被排除主体）」外，任何个人或实体都可以免费使用、复制、修改、合并、发布、分发、转许可和出售本作品，条件包括保留版权与许可证声明（第 1 条），且衍生作品与转许可必须继续遵守第 2 条。
- **被排除主体（第 2(a) 条）**：Anthropic, PBC 及其关联公司、代表其行事的董事/员工/承包商，以及由 Anthropic 拥有或运营、为其利益服务的爬虫、训练管线、模型与产品（包括 Claude、Claude Code、ClaudeBot、Claude-Web 等，见许可证原文）。
- **独立第三方使用自己的 AI 工具不受限制**：许可证第 2(c) 条明确，独立的非被排除许可方为自己的非 Anthropic 目的使用所选工具处理本作品不受限制，但 Anthropic 不因此获得任何权利。公开发布本仓库本身也不违反第 2(c) 条。

## 运行要求

- **Node.js ≥ 20**（纯 ESM `.mjs`，无编译步骤）。
- **`nsh` CLI 在 `PATH` 中**：开发测试基于 `nsh 0.11.0`。没有 `nsh` 时纯静态预检（`guide_check_code`）和规则查询仍可用，原生门禁与无头样例测试无法执行（报告如实记 `notCovered` / `executionErrors`）。
- **可选：`cargo` / `rustc`**：Rust 原生检查与 `nsh compat check` 需要 Rust 工具链。本机无 `cargo` 时相关门禁标 `notCovered` 并写明原因，**不冒充通过**；TSX 审计照常完成。
- 支持 TUI 目标探针时会自动调用 `nsh test --target tui`（由 `nsh` 自动准备 TUI runtime，首次运行较慢）。

## 快速开始

```bash
git clone https://github.com/flyingludens/nsh-dev-guide-mcp.git
cd nsh-dev-guide-mcp
npm install
npm test          # 全部测试（package.json 已带 --test-force-exit）
```

`npm test` 包含 144 条执行器注册核对、正反例配对测试、52 段官方指南代码块零 `auto` 误报黄金测试、真实 `nsh test` 无头集成测试、官方 MCP 客户端 stdio 协议测试，以及组件/项目来源 `.d.ts` 真实性核对测试。运行测试需要本机 `nsh` CLI。

## 10 个 MCP 工具

工具共 **10 个**，全部有真实逻辑与测试，没有占位工具：

### 开发指导类

| 工具 | 作用与关键参数 |
|---|---|
| `guide_advise` | **开发前/中指导简报**，内置官方样式组件方案与编码/结构方案。必填 `goal`。可选 `kind`（`screen`/`component`/`overlay`/`form`/`list`/`motion`/`copy`/`architecture`/`api`/`general`）、`projectStage`（`new`/`existing`；不传时按 `projectPath` 有无 `nsh.json` 判断，无 `projectPath` 默认按新项目返回完整方案与 11 个起步文件原文）、`projectPath`、`platforms`、`mode`（`tsx`/`rust`/`mixed`）、`includeStarterFiles`、`maxChars`（未传默认 48000；显式传小值优先裁 `should` 与辅助示例，绝不裁 `mustRules`）。 |
| `guide_check_code` | **内存 AST 静态预检**（毫秒级，不起子进程、不落盘）。参数 `code` + `filename`，或 `files: [{ path, text }]`；可选 `roleHint`（`ui`/`feature`/`store`/`theme`）、`scope`（`all`/`design`/`coding`）、`ruleIds`、`policy`、`maxFindings`。与最终静态审计调用同一套规则函数。 |
| `guide_lookup` | 按 `ruleIds`（数组，最多 50 条）精确查规则，或按 `query` 关键词检索；返回原文引句、中文 Markdown 行号、检测方式与误报豁免条件。支持 `guide`/`level`/`limit` 过滤。 |
| `guide_checklist` | 返回 **6 类检查表**，`kind` 可选：`pre-code`（写前任务核对）、`motion-inventory`（9 类动效清单）、`finishing`（设计完成检查 15 组，`group` 参数可过滤分组）、`accessibility`（无障碍 11 项）、`implementation`（编码实现 11 项）、`new-project`（新项目官方方案落地清单）。每项标明 `auto`/`proxy`/`manual` 验证方式与绑定规则 id。 |
| `list_rules` | 列出 144 条规则，每条含 `implemented` 标志（当前全为 `true`，由真实执行器注册表动态计算并有测试锁定与台账完全相等）。支持 `guide`/`level`/`mode`/`engine` 过滤。 |
| `get_standard` | 返回标准摘要：144 条规则统计、默认阈值 policy（`standards/policy-default.json`）与指南快照 SHA-256。 |

### 审计类

| 工具 | 执行内容与非破坏保证 |
|---|---|
| `audit_project` | **主项目审计工具，默认 `mode: "fast"`**：① 原生 `nsh check --format json` 与输出到系统临时目录的 `nsh build`（可选项目自身 `nsh test`）；② 96 个静态检测器（TSX/Rust AST、项目分层与配置、动效清单）；③ 自动生成并在无头 NSH 引擎跑 `nsh test --trace`：7 个默认应用场景（iOS 浅/深、fontScale 1.5、320 窄屏、reducedMotion、Android、桌面 macOS Tab 与 hover）+ 自定义场景 DSL；④ `ui/` 导出组件自动样本矩阵与受控回调次数探针；⑤ `nsh compat check`（有 Rust crate 时）、可选 TUI 探针（`checkTui: true` 或 `targets` 含 `tui`）；⑥ 3 条人工规则测量复核卡与报告诚实自检。参数：`path`（必填）、`mode`（`fast`/`static`）、`scope`（`all`/`design`/`coding`）、`runProjectTests`、`targets`、`scenarios`、`rules.include/exclude`、`policy`、`maxFindings`（默认 200）、`includeSamples`、`returnGeneratedTests`、`timeoutMs`。绝不改用户源码、默认 `network: {}` 禁外网、临时探针写在 `.nsh/guide-audit/<runId>/` 并在 `finally` 清理。 |
| `audit_component_samples` | 针对项目 `ui/` 某个或全部导出组件合成样本 props（`variant`/`size` 字符串联合矩阵、`disabled`/`checked` 等状态变体、`propsVariants` 自定义覆盖）跑组件样例测试。检查未样式化部件（如零高 Switch）、触摸目标、无障碍名称、对比度、字号/溢出、Tab 焦点环、disabled 拒输入契约等，并返回生成的测试源码（`includeSource` 默认 `true`）。可选 `component`、`propsVariants`、`platforms`、`appearances`、`policy`。 |
| `audit_native_gates` | 只跑原生脚本门禁（`nsh check`、隔离目录 `nsh build`，`runTests: true` 时加跑项目 `nsh test`）的轻量入口，参数 `path`、`runTests`、`maxFindings`。 |
| `audit_emit_tests` | 把样例测试与场景测试导出成标准 `*.test.tsx`（+ `.entry.tsx`）供 CI 用纯 `nsh test` 直接运行。参数 `path`、`outputDir`（必填），`component`/`components`、`onlyAppScenarios`、`includeAppScenarios`、`includeDefaultScenarios`、`scenarios`、`overwrite`（**默认 `false`**，任一目标文件已存在则整批拒绝写入，不做半写覆盖）。返回的 `runCommand` 显式列出测试文件路径，可直接执行。 |

## 接入 MCP 客户端

本服务使用标准 stdio 传输。在支持 MCP 的客户端配置文件中添加（将 `args` 改为本机克隆后的真实绝对路径）：

```json
{
  "mcpServers": {
    "nsh-dev-guide-mcp": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/nsh-dev-guide-mcp/src/mcp-server.mjs"]
    }
  }
}
```

直接启动命令：`npm run mcp`（等价于 `node src/mcp-server.mjs`）。

## 接入 DeepSeek Harness（DSH）插件

仓库附带纯配置型 DSH bundle 目录 `dsh-bundle/`。因为每台电脑仓库路径不同，bundle 的 `cordis.patch.yml` 由脚本在本机生成（模板 `dsh-bundle/cordis.patch.example.yml` 提交进 git，生成文件已加入 `.gitignore`）：

```bash
npm install
npm run setup:dsh
```

执行后会在 `dsh-bundle/cordis.patch.yml` 写入本机启动脚本的绝对路径（`serverName: nsh-dev-guide-mcp`）。然后在 DSH 的 **Plugins → Add plugin** 选择本仓库的 `dsh-bundle` 目录（或调用 `plugin_manager` 的 `install_bundle`，`target` 传 `<仓库路径>/dsh-bundle`）。

- 安装后工具以 `mcp__nsh-dev-guide-mcp__<工具名>` 形式提供（例如 `mcp__nsh-dev-guide-mcp__guide_advise`）。
- `dsh-bundle/bin/start-mcp.sh` 按脚本自身位置自动定位仓库根目录和 `node`，以后移动仓库目录也不需要改脚本。

## CLI 用法

所有子命令向 stdout 输出格式化 JSON。退出码约定：存在 `error` 级 finding 或执行错误时为 `1`（`advise`/查询类成功为 `0`）；参数错误为 `2`。查看完整帮助：`node src/cli.mjs help`。

| 子命令 | 示例 |
|---|---|
| `list-rules` | `node src/cli.mjs list-rules [--guide design\|coding] [--level must\|should] [--mode auto\|proxy\|manual] [--engine ...]` |
| `lookup` | `node src/cli.mjs lookup --query "颜色 token" [--limit 10]` 或 `--rule-ids id1,id2` |
| `checklist` | `node src/cli.mjs checklist --kind new-project`（也可 `--kind finishing --group 圆角`） |
| `standard` | `node src/cli.mjs standard` |
| `advise` | `node src/cli.mjs advise --goal "从零开发一个任务管理应用" --stage new`；已有项目加 `--project /path/to/app` |
| `check-code` | `node src/cli.mjs check-code --file pages/Home.tsx --role feature` 或 `--code '<View>x</View>' --filename pages/Test.tsx` |
| `audit-native` | `node src/cli.mjs audit-native --project /path/to/app [--with-tests] [--max-findings 100]` |
| `audit-static` | `node src/cli.mjs audit-static --project /path/to/app [--scope all\|design\|coding] [--max-findings 100]` |
| `audit` | `node src/cli.mjs audit --project /path/to/app [--mode fast\|static] [--no-project-tests] [--max-findings 100] [--timeout-ms 240000]`（默认 `fast`） |
| `audit-samples` | `node src/cli.mjs audit-samples --project /path/to/app [--component Button]` |
| `emit-tests` | `node src/cli.mjs emit-tests --project /path/to/app --out-dir tests/nsh-guide-exported [--component Button] [--overwrite]`，随后直接运行返回 JSON 中的 `runCommand` |

## 官方开发指导包含什么（新项目场景）

新项目调用 `guide_advise`（`projectStage: "new"` 或不传 `projectPath`）时，返回里除任务规则简报外还包含：

- `headlineDirectives`：五条最上层的原则速览（组件分层、语言与样式方案、页面规则、`ui` 规则、开发顺序）。
- `officialCodingScheme`：
  - `languageDecision`：默认推荐 TSX（`nsh init --template ts --name <app>`）及理由；对比 `mixed`（TSX + `ext/<name>-native` Rust nshm 扩展 crate，通过 `nsh.json` `dependencies` path 引用）和纯 `rust`（`src/lib.rs` + `"rust": "."` + `"root": "App"`，不跑 QuickJS）。含经本机真实生成验证的 Rust / Mixed `nsh.json` 字段和目录树。
  - 六层架构职责与依赖方向（`app shell` / `pages` / `components` / `store` / `ui` / `nsh/base` / `nsh`）、标准 TSX 目录树、`nsh.json` 关键字段、新项目 8 步落地顺序。
- `officialStyleScheme`：
  - `componentSources`：经真实 `.d.ts` 核对的 `nsh` 原语与 65 个常用 `nsh/base` 行为组件分组表；官方「`ui` 组件 → 封装哪个 `nsh/base` 元素 → 不要用什么手搭」9 行对照表；官方**没有内置导出、需在 `ui/` 自建**的组件清单（`Icon`、`IconButton`、`Field`、`Textarea`、`Badge`、`Separator`、`Surface/Card` 等）。
  - `themeAndTokens` / `scalesAndGeometry` / `interactionStates` / `variantAndDensityGuide`：`theme.json` 的 `cssVars.light` / `cssVars.dark` 精确格式（键不带 `--`，`radius` 写在 `cssVars`）、语义角色清单与默认色值、间距/字号/圆角刻度、状态变体优先级、三平台密度差异与玻璃材质约束。
  - `starterKit`：11 个实测起步文件原文（`theme.json`、`ui/button.tsx`、`ui/switch.tsx`、`ui/field.tsx`、`ui/badge.tsx`、`ui/dialog.tsx`、`pages/HomePage.tsx`、`pages/ComponentGalleryPage.tsx`、`App.tsx`、`App.test.tsx`、`DESIGN.md`）和 `nshJsonPatch`。这套文件已实测 `nsh check` 0 诊断、默认全量 `audit_project` 0 findings。
  - `rustStyleStarter`：采用官方指南原文 builder 链的 Rust 样式片段（本机无 cargo，未做 Rust 编译验证，已注明）。

对已有项目（`projectStage: "existing"`），`guide_advise` 会读取项目真实主题 token 和 `ui/` 组件及其 `variant`/`size` 取值放入 `projectContext`，提示优先复用现有组件。

## 场景 DSL（`audit_project.scenarios`）

`scenarios` 是在默认场景之外追加的自定义场景数组。每个场景形如：

```json
{
  "id": "custom-dialog-flow",
  "open": { "platform": "ios", "colorScheme": "light", "width": 390, "height": 844 },
  "steps": [
    { "do": "press", "selector": "id:open-dialog" },
    { "do": "assertShows", "selector": "role:dialog" },
    { "do": "probeOverlay", "trigger": "id:open-dialog", "dismissBy": "escape" }
  ]
}
```

白名单步骤（每个 `do` 值及参数如下表，来自 `src/probes/app-scenarios.mjs` 实际编译器）：

| `do` | 参数 | 说明 |
|---|---|---|
| `press` | `selector`, `position?` | 点击控件 |
| `type` | `selector`, `text` | 向输入控件输入文字 |
| `clear` | `selector` | 清空输入 |
| `submit` | `selector` | 提交/回车 |
| `keyboard.press` | `keys`（如 `"escape"`, `"mod+k"`, `"tab"`） | 硬件键盘按键 |
| `hover` | `selector` | 指针悬停 |
| `scroll` | `selector`, `distance`（默认 200） | 滚动 |
| `back` | — | 触发返回 |
| `waitFor` | `selector`, `timeout?`（默认 5000）, `state?`（`"gone"` 表示等消失） | 等元素出现或消失 |
| `wait` | `ms`（默认 100） | 等待毫秒 |
| `setViewport` | `width`, `height` | 改变视口尺寸 |
| `setColorScheme` | `scheme`（`"light"`/`"dark"`） | 切换外观 |
| `setKeyboardHeight` | `height` | 模拟软键盘高度 |
| `assertText` | `text`, `not?` | 断言屏幕文字包含/不包含（失败记执行错误） |
| `assertShows` | `selector`, `not?` | 断言控件可见/不可见 |
| `checkKeyboardAvoidance` | `selector`, `keyboardHeight?`（默认 320） | 测量软键盘弹出后输入框是否被遮挡 |
| `probeList` | `selector`, `expectedItems?`（默认 200）, `scrollBy?`（默认 1600） | 滚动列表并统计挂载文本节点数，抓未虚拟化全量渲染 |
| `probeOverlay` | `trigger`, `dismissBy?`（`"escape"` 默认或 `"back"`） | 测浮层打开、按 Escape/返回后能否关闭及是否一次叠多层 dialog |
| `probeSelection` | — | 点第 2 个 `role:tab`（需 ≥2 个 tab），验证选中切换、AX `selected` 与后续保持 |
| `probeLink` | `selector?`（默认第一个 `role:link`） | 验证 `role="link"` 是否通过 `openUrl` 打开外部 URL，而非内部跳转/死链 |
| `probeWorkBudget` | `selector?`（默认第一个按钮，建议显式指定轻量按钮） | 测单次点击的 `workCounts().mountItems` 增量 |

除 `steps` 外，场景对象还支持 `listProbes: [{ selector, expectedItems, scrollBy }]` 或 `workBudgetProbe: { selector }` 字段。默认桌面场景会在页面上存在对应控件时自动执行 Tab 焦点序列、hover 零布局变化、选中探针与链接探针；**不自动乱点未知按钮测工作量或开浮层**，避免正常业务触发误报。

## policy 与规则过滤

常用 `policy` 覆盖项（默认值见 `standards/policy-default.json`）：

| 字段 | 默认/说明 |
|---|---|
| `contrast` | `{ normalText: 4.5, largeText: 3.0 }`（常规/大字对比度阈值） |
| `touchTargetPt` | `{ ios: 44, android: 48 }`（最小触摸目标，按 `hitSlop` 外扩后计算有效热区） |
| `minBodyPt` | `12`（最小阅读文字基准字号 pt） |
| `maxFontSizesPerScreen` / `maxFontWeightsPerScreen` | `4` / `2` |
| `alignSelectors` | 默认未配置。设为 `[{ "testIDs": ["a", "b"], "edge": "left" }]` 后，`design/alignment-sibling-spines` 对声明组的左/右缘偏差 >0.5pt 报违规 |
| `samplePropsOverrides` | 给复杂必填 prop 的 `ui` 组件提供样本值：`{ "ComponentName": [{ "prop": "值" }] }` |
| `uiDirs` | 默认 `["ui", "src/ui"]` |

其它常用过滤参数：`rules: { include: [...], exclude: [...] }`、`scope: "design" | "coding" | "all"`、`targets: ["ios", "android", "macos", "web"]`、`runProjectTests: false`（跳过项目原有测试）、`mode: "static"`（只跑原生门禁与静态检测器，不跑 `nsh test` 运行期探针）。

代码中的行内临时豁免（会计入 `suppressedInline` 公开计数，不悄悄吞掉）：

```tsx
// nsh-audit-allow: design/spacing-scale-membership 平台窗口物理边距，与系统按钮对齐
<View class="p-[13px]" />
```

## 审计结果怎么读

`audit_project` 报告主要字段：

- `findings` / `totalFindingsBeforeCap` / `truncated`：按严重度排序并跨规则合并的违规项（合并项用 `relatedRuleIds` 列出关联出处）。每条包含 `ruleId`、`severity`（`error`/`warn`/`info`）、`mode`（`auto`/`proxy`/`manual`）、`level`（`must`/`should`）、`origin`、`location`（静态/原生项有 `file/line/column`）、`evidence`（运行期项常含 `scenarioId` 与跨场景复现列表 `seenInScenarios`）、`message`、`fix`。
- `coverage`：本次范围内每条规则一条记录，`status` 取值严格为：
  - `passed`：仅 `auto` 规则，真实执行器评估过适用样本且零违规。
  - `violated`：任一执行器发现违规。
  - `proxy-checked-clean`：`proxy` 启发式规则执行过且无命中（不是硬 `passed`）。
  - `manual-review`：`manual` 规则已生成复核卡（见 `manualReviewCards`）。
  - `not-applicable`：客观前提不满足（如无 Rust crate 不查 nshm 兼容），附 `reason`。
  - `notCovered`：未执行（环境缺失、未开启探针、未配置选择器或场景无适用元素），**必附具体 `reason`**，绝不计入通过。
- `finishingChecklist`：严格按原文顺序的 **15 组**，含机器 `autoStatus`（`pass`/`fail`/`partial`/`not-run`）和恒为 `"pending-human"` 的 `manualReviewStatus`。组内只要还有未覆盖 `auto` 规则或有违规，`autoStatus` 就不会是 `pass`。
- `implementationChecklist`：编码实现检查表 11 项聚合结果。
- `manualReviewCards`：3 张带实测统计（间距直方图、色块/投影统计、8 问评审证据）的人工复核卡，卡上 `status` 恒为 `manual-review`。
- `reportSelfCheck` / `design/finishing-groups-coverage-honesty`：报告组装后自动跑一次诚实自检器（核对 15 组顺序、未覆盖不误标 pass、manual 不标 passed、notCovered 必附原因、计数一致）。发现的问题会直接作为 `error` 违规写入 `findings` 并把该规则标 `violated`。
- `ok` / `executionErrors`：`ok` 只在没有 `auto` error 违规且没有执行错误时为 `true`；探针超时、编译失败、场景断言失败等原文记录在 `executionErrors`。
- `summary`：findings 计数、`autoRulesPassed` / `autoRulesViolated` / `autoRulesNotCovered` / `autoRulesNotApplicable`、`proxyRulesCheckedClean`、`implementedRulesInScope`（144）等汇总指标。

## 规则台账与指南基准升级

- 规则台账：`standards/rules-catalog.json`（人读副本 `docs/rules-catalog.json`），每条含 `id`、`title`、`guide`、`lines`（中文 Markdown 行号）、`quote`（原文短引）、`level`、`severity`、`mode`、`engine` 等字段。
- 两份指南快照在 `standards/guides/`（设计 1,400 行、编码 1,125 行中文 Markdown），哈希记录在 `standards/provenance.json`。
- 升级基准使用手动脚本：

```bash
npm run sync:guides                                  # 从 nsh.dev 拉取最新中文指南
node scripts/sync-guides.mjs --from-dir /path/to/md  # 从本地目录离线同步（目录内需含 zh-CN__docs__design-guides.md 等文件）
```

若哈希变化，脚本只更新快照与 SHA-256 并给出提示：必须人工/代理核对 `rules-catalog.json` 中受影响规则的 `lines` 和语义，再运行 `npm test` 确认 52 段官方代码块黄金测试零 `auto` 误报后才使用新标准。

## 已知边界

- 不含像素截图视觉对比（离屏截图审计未实现）；视觉观感类判断只给测量证据与人工复核卡。
- 需要人工硬件/系统能力的验证（如真机 VoiceOver/TalkBack 读屏）永远保留 `pending-human`。
- 无 `cargo` 环境下 Rust 原生 cargo 门禁和 `nsh compat check` 不执行并如实标 `notCovered`。
- `guide_advise` 与 `guide_check_code` 不替代真机多平台验证；指南明确要求「无法验证的平台应明确记录，不能用一张截图代替所有目标的验证」。

## 仓库结构与开发

- `src/mcp-server.mjs`：stdio MCP 入口；`src/services/mcp-tools.mjs`：10 个工具注册与参数校验。
- `src/services/`：指导（`guidance-service`、`official-scheme`）、项目审计（`project-audit-service`）、静态审计（`static-audit`）、运行期求值（`probe-evaluator`）、覆盖合并（`coverage-merger`）、报告诚实（`report-honesty`）、样例与导出（`sample-audit-service`、`test-emit-service`）、原生门禁与 TUI（`native-audit-service`、`tui-audit`）等。
- `src/rules/`、`src/static/`、`src/probes/`、`src/adapters/`、`src/runner/`、`src/domain/`、`src/infra/` 各层职责详见 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)。
- 详细贡献与测试规范见 [CONTRIBUTING.md](./CONTRIBUTING.md)；规划与调研历史记录见 `docs/plans/` 与 `docs/research/`（成文较早，最终交付状态以本 README 和代码测试为准）。
