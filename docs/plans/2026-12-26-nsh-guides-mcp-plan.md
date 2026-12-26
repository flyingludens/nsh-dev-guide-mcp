> **历史文档说明**：本文为项目立项时的架构与分期规划稿，包含当时的 M1–M5 排期与候选设想（如 `nsh-guide.config.json`）。最终已交付范围、工具名（`nsh-dev-guide-mcp`）、144 条规则执行器状态与命令请以根目录 [README.md](../../README.md) 和 [架构说明](../ARCHITECTURE.md) 为准。

# NSH 设计与编码指南 MCP 实施规划（开发指导 + 脚本/样例测试审计）

- 配套调研：[调研报告](../research/2026-12-26-nsh-guides-mcp-research.md)
- 规则台账（成稿初稿 142 条，最终定稿 144 条）：[rules-catalog.json](../rules-catalog.json)
- 状态：**规划待评审**（用户要求先调研和规划，尚未开始写实现代码）

---

## 1. 目标、边界与核心设计原则

### 目标

做一个可独立运行的本地 MCP 工具（同时附带 CLI），面向 Native Shell（NSH，`nsh.json` 工程）提供两个核心能力：

1. **开发阶段的设计与编码指导**：不是把 190KB 指南原样丢给模型，而是按当前任务/组件/屏幕返回精准规则、规范代码骨架、必做的动效清单模板，并结合**当前项目已有的 theme token、`ui/` 组件及其 variant/size** 给出「别重造，用现有的」的具体建议；写代码前还能对草稿片段直接跑静态检查。
2. **已完成项目的可执行审计**：审计结论必须来自**真实执行的脚本和生成的 `nsh/test` 样例测试**（AST、原生 `nsh` 命令、无头引擎探针、trace 采集、可选离屏截图），而不是只给模型一段提示词让它「自己看着审」。报告严格区分「机器测过通过」「机器测出违规」「代理信号待确认」「没覆盖/只能人工看」，落实指南原文「没有检查的组不算通过」。

### 非目标（YAGNI）

- 不替代官方 `mcp.nsh.dev` 的聊天内嵌 Web 实时预览，也不自建一套预览 UI。
- 不自动修改用户的业务源码（开发期修复只给定位、原因与修复代码片段；除非用户后续单独授权，审计本身零源码改动）。
- 不自动向上游 `longbridge/nsh` 提交 issue/PR、不 push、不碰 git 提交历史；上游缺陷只生成报告包。
- 默认不接管用户正在运行的开发窗口（不默认 `--attach`），不触发线上真实网络（生成探针默认 `network: {}` 桩网络拒绝外连）。
- 不在审计运行时偷偷联网更新指南规则——审计标准随包版本锁定，保证「同一份代码今天和明天审计结论一致」。

### 六条设计原则

1. **指导与审计共用同一套规则数据与同一份检查器**：开发期 `guide_check_code` 报出来的违规，与最后 `audit_project` 报的口径完全一致，不会指导和验收两套标准打架。
2. **规则判断放在 Node 纯函数里，生成的 QuickJS 探针只做「傻采集 + 执行步骤」**：不在 QuickJS 测试脚本里写复杂规则推理。好处有三：规则函数可以用普通 `node:test` 喂合成快照毫秒级单测；一个查询没匹配不会导致规则崩溃；生成的 `.test.tsx` 短小透明，用户看得懂它在测什么。
3. **标准版本化 + 项目 `.nsh/types` 对齐 API**：规则随包带指南快照哈希与抓取日期；所有 API/prop 校验以项目本地 `.nsh/types`（跟项目 NSH 版本严格同步）为最终裁判，杜绝拿训练数据或新版文档 invent API。
4. **关系不变量优先于死数值**：遵守设计行 1293（一致性而非特定数值），把 token 来源、同组等高、尺度单调、同心圆公式、像素级对齐作为硬判依据；数值起点只做宽范围参考。
5. **跨指南同源问题合并，按位置只报一次**：一条裸 hex 同时违反设计与编码指南，合并为一条 finding，附两边条款出处。
6. **无副作用隔离**：临时探针全部写到 `<appDir>/.nsh/guide-audit/<runId>/`（已被 git 与 `nsh test` 默认忽略），构建输出用 `-o` 指定到该临时目录（绝不覆盖用户 `.nsh/out`），`finally` 清理临时运行目录；报告、截图和生成的测试源码副本留在报告目录供复查。

---

## 2. 分层架构与目录规划

**依赖方向严格单向：**

```text
入口层 (src/mcp-server.mjs, src/cli.mjs)
   ↓ 只装配，不写业务逻辑
服务层 (src/services/*)  ──→  静态分析层 (src/static/*)
   ↓                           ↓
   └────────→  原生/探针执行层 (src/runner/*, src/adapters/*)
                    ↓
              规则与领域纯层 (src/rules/*, src/domain/*)
                    ↓
              基础设施层 (src/infra/*)
```

任何下层文件都**不 import 上层**（尤其 `src/rules/`、`src/domain/` 纯数据与纯判定函数绝不 import 子进程、文件系统、MCP 协议代码）。这样规则能不能抓对，不需要启动 MCP 或真机就能测。

### 目录树与每个文件的职责

```text
design-mcp/
├── package.json                     # ESM, type: module; scripts.test 带 --test-force-exit; bin 指向 src/cli.mjs
├── standards/                       # 规则与基准数据（纯 JSON，人可读可审）
│   ├── rules-catalog.json           # 142 条规则目录（开发完成后搬到 src/rules/data.json 或保持此路径发布）
│   ├── policy-default.json          # 默认阈值、ui 组件→nsh/base 映射、文案反例词表、豁免默认值
│   └── provenance.json              # 两份指南源 URL、抓取时间、SHA-256、生成规则台账时的 nsh 版本
├── src/
│   ├── infra/                       # 最底层工具，不依赖其他 src 模块
│   │   ├── proc.mjs                 # 起子进程：数组参数不拼 shell、超时杀整个进程组、stdout/stderr 分开收集、限长缓冲
│   │   ├── fs-walk.mjs              # 扫源码文件：跳过 .git/.nsh/node_modules/target/嵌套 nsh.json 子工程，识别测试与后缀文件
│   │   └── logger.mjs               # 只写 stderr 的诊断日志（stdout 留给 MCP 与 JSON 输出）
│   ├── domain/                      # 领域模型纯函数（无 IO）
│   │   ├── color.mjs                # 解析 #rrggbbaa / Color(u32) / Hsla、alpha 合成、WCAG 相对亮度与对比度
│   │   ├── geometry.mjs             # frame 包含/重叠/中心线/圆角内切安全区/间距计算（点与物理像素换算）
│   │   ├── finding.mjs              # Finding 构造、按 (sharedGroup ?? ruleId, file, line, kind) 去重合并 relatedRuleIds
│   │   └── schema.mjs               # 轻量手写参数校验器（校验类型/必填/枚举，出错抛中文人话 Error）
│   ├── rules/                       # 规则定义与纯判定器：每条一个职责清晰的小模块按引擎分组
│   │   ├── registry.mjs             # 加载 rules-catalog.json + policy，按 scope/规则过滤、给 group 分配
│   │   ├── native-map.mjs           # nsh check 诊断码 → 规则 finding 映射；bundler warn/error 解析；runtime warn 映射
│   │   ├── tsx-rules/               # TSX AST 纯规则（拆 4 文件，按调用时机分，不按文件类型混堆）
│   │   │   ├── imports-structure.mjs# import 边界、store 私有 signal、单次 mount、ui/base 依赖方向
│   │   │   ├── reactivity-state.mjs # 只运行一次快照、体内解构 props、effect 自写/复制、同引用 set、事件内建 effect
│   │   │   ├── jsx-lists-props.mjs   # List/Each key 与行快照/行 signal、If/Each、渲染纯度、estimatedItemSize、View 裸文本
│   │   │   ├── styling-naming-api.mjs # 颜色/圆角/间距/字号 token 与字面量、cursor 类、link、ui API 与命名/回调契约、style 键白名单
│   │   ├── rust-rules.mjs           # @lezer/rust 规则：非闭包 theme()/get() 快照、#[non_exhaustive]+Default、SharedString、builder set_、px 裸值
│   │   ├── manifest-rules.mjs       # nsh.json/theme light-dark 对、capabilities hosts vs fetch 字面量、tsconfig、ui 目录结构
│   │   ├── doc-rules.mjs            # DESIGN.md 动效清单表格结构判定（9 类变化、工具/token、非全淡入）
│   │   ├── probe-rules/             # 运行时快照上的纯判定（输入 Observation 对象，不碰 App 句柄）
│   │   │   ├── layout-rules.mjs     # 触摸目标+hit_slop、文字溢出固定父框/重叠、键盘遮挡、同组等高与尺度单调、对齐 spine
│   │   │   ├── style-rules.mjs      # 字号/字重集合与最小 12pt、同心圆/胶囊、hover 零布局、glass 嵌套/闷玻璃、cursor
│   │   │   ├── ax-rules.mjs         # 交互 role 缺名称、trace EventMask 找读屏不可见交互、部件未样式化零面积
│   │   │   ├── behavior-rules.mjs   # Tab 焦点可达与焦点环序列、disabled/readonly 契约、选中持久、一次输入一次回传、音效时机
│   │   └── runtime-snapshots.mjs    # 把采集器吐出的原始记录整理成 probe-rules 消费的 Observation 结构
│   ├── static/                      # AST 与项目索引层（有文件读取，但无子进程）
│   │   ├── ts-parse.mjs             # typescript@5.9.3 createSourceFile 封装、节点行列换算、JSDoc 提取、字面量字符串常量折叠
│   │   ├── ts-types-lite.mjs        # 轻量 Props 解析：展开本地 interface/type 交叉与继承、提取字符串联合取值（variant/size 枚举）
│   │   ├── rust-parse.mjs           # @lezer/rust 解析、AST 遍历游标与切片、找祖先/属性项
│   │   ├── project-graph.mjs        # 解析 import 相对路径成绝对文件图、分层、Tarjan SCC 循环检测、nsh 全局组件遮蔽检查
│   │   ├── project-profile.mjs      # 读 nsh.json/entry 应用根定位、theme token 名与 hex 值、ui/ 导出组件及 variant/size、DESIGN.md 摘要
│   │   └── dts-index.mjs            # 读项目 .nsh/types：Style 合法键集合、List/NavPage/If/Each prop 名、事件 prop 是否 boolean 返回
│   ├── adapters/                    # 外部命令输出解析器（纯函数优先，方便离线喂样本测试）
│   │   ├── nsh-json.mjs             # 解析 nsh check / nsh test --reporter json 输出，稳定错误码与路径归一化
│   │   ├── bundler-log.mjs          # 解析 miette 错误块（x ... ,-[l:c]）与 `warn file:line:col:` 行
│   │   ├── trace-parser.mjs         # 解析 --trace 流：切 `── step:` 批次、提取 Create/Insert/Remove/Frame/ViewStyle/ViewProps/Events/Text/Tokens
│   │   └── trace-state.mjs          # 把 mount items 归并成每个步骤后的活树快照（含父相对 frame → 根坐标换算）
│   ├── runner/                      # 执行层：真正起进程、跑测试、管理临时目录生命周期
│   │   ├── nsh-cli.mjs              # 封装 nsh check/build/test/compat 命令执行、超时与退出码处理
│   │   ├── cargo.mjs                # 探测 cargo（PATH 与 ~/.cargo/bin）；存在才跑 fmt/clippy/test，不存在返回结构化 skipped
│   │   ├── probe-workspace.mjs      # 创建/写入/清理 <appDir>/.nsh/guide-audit/<runId>/；拷留测试源码到 artifactsDir
│   │   ├── probe-runner.mjs         # 执行生成的 *.test.tsx（普通模式 --reporter json 并行；深度模式 --trace 串行），解析 __AUDIT__ 记录
│   │   └── screenshot-runner.mjs    # 跑 `--target macos --headless`（可选其他平台）截 PNG 与 hover 前后字节差对比
│   ├── probes/                      # 生成器：纯函数，输入配置/样本描述 → 输出 .entry.tsx 和 .test.tsx 源码字符串
│   │   ├── sample-props.mjs         # 从 Props TS AST 合成安全样本 props（联合字面量、boolean/number/string、no-op spy、<Text> 子节点）
│   │   ├── entry-templates.mjs      # 生成挂载目标组件/原入口的探针入口（支持 variant/size 矩阵网格、direction:rtl 包裹、Provider 注入）
│   │   ├── collector-snippet.mjs    # 嵌入测试文件的采集器代码（每个查询独立 try/catch、trace 文本列表、layoutTree、AX、workCounts、audio）
│   │   ├── scenario-dsl.mjs         # 把 JSON 步骤 DSL 编译成顺序 await 语句（press/type/keyboard/scroll/waitFor/setViewport/alignGroup 等）
│   │   ├── app-scenarios.mjs        # 入口场景矩阵生成器（平台 × 主题 × fontScale × reducedMotion × 视口 × RTL × 软键盘）
│   │   ├── component-matrix.mjs     # ui 组件样例矩阵生成器（variant × size × 状态 props + 语义契约测试 + 反馈环计数测试）
│   │   └── emit-standalone.mjs      # 导出用户可直接 `nsh test` 运行的独立测试文件（含测试头、清理模板与说明注释）
│   ├── services/                    # 组合层：把规则、静态扫描与 runner 编排成产品能力
│   │   ├── audit-service.mjs        # 审计总编排：预检→阶段 1/2→阶段 3 样例测试→阶段 4 trace→阶段 5 截图→coverage 与检查组汇总
│   │   ├── sample-audit-service.mjs # 单组件/单入口样例测试审计编排（audit_component_samples 的后端）
│   │   ├── coverage.mjs             # 规则级执行状态账本：auto 规则只有真正跑过且未命中才记 passed，其余如实记 skipped/not-applicable/proxy/manual
│   │   ├── checklists.mjs           # 汇总 finishing 15 组与 implementation 11 项（automatedStatus 与严格 groupStatus 分开）
│   │   ├── guidance-service.mjs     # guide_advise 路由与组装：硬规则兜底 + 章节关键词召回 + 项目 ui/theme 画像 + 骨架与动效清单模板
│   │   └── code-check-service.mjs   # guide_check_code：对传入源码内存跑同一套 AST/manifest 规则，附修复示例
│   ├── mcp-server.mjs               # stdio MCP 入口：换行 JSON-RPC 2.0、tools/list、tools/call、参数校验错误转 isError 人话、串行输出队列
│   └── cli.mjs                      # CLI 入口：audit / check-code / advise / emit-tests / list-rules 子命令，--json 输出与退出码 0/1/2
├── tests/
│   ├── unit/                        # 纯函数规则与解析器测试（不启动 nsh，毫秒级）
│   │   ├── rules/                   # 每条 auto 规则一对 good/bad 样本，CI 校验无孤儿规则（coverage.test.mjs 强制）
│   │   ├── golden-guides.test.mjs    # 抽取两份指南原文所有 tsx/rust 代码块跑静态规则，断言零 must/error 误报（白名单带理由）
│   │   ├── trace-golden.test.mjs    # 直接用调研期录下的真实 trace 文件（tests/fixtures/traces/*）离线验证 trace-parser 与样式规则
│   │   ├── color-geometry.test.mjs  # alpha 合成、WCAG 已知比值、圆角同心/像素对齐边界值
│   │   └── protocol.test.mjs        # 进程内 handleMessage 参数错误、未知方法、并发响应顺序
│   ├── fixtures/
│   │   ├── good-app/                # 合规范例 NSH 应用（ui/ + theme + motion token + DESIGN.md + 语义组件封装）
│   │   ├── bad-app/                 # 预埋 30+ 种违规的 NSH 应用（每个违规点带预期 ruleId 清单注释）
│   │   └── traces/                  # 录制的真实 trace 文本（复用 .research/evidence/*.txt 清理无关路径）
│   ├── integration/                 # 真起 nsh 的测试（临时目录或 fixtures 内 .nsh，跑完自清理）
│   │   ├── audit-good.test.mjs      # good-app 完整 fast 审计：零 auto error、git status 不变、临时目录清理、报告 schema 完整
│   │   ├── audit-bad.test.mjs       # bad-app 审计：预埋每个违规都命中对应 ruleId（少一个就 fail），未跑项标未覆盖
│   │   ├── sample-emit.test.mjs     # emit-tests 落盘后直接用 `nsh test` 能独立运行，且默认 overwrite:false 不覆盖已有文件
│   │   ├── mcp-stdio.test.mjs       # 子进程跑 mcp-server.mjs 走完整 initialize→tools/list→tools/call，验证 stdout 无脏字节
│   │   └── no-cargo-coverage.test.mjs # 模拟 PATH 无 cargo：cargo 检查项全部标 skipped 且整体流程正常返回
│   └── fixtures-manifest.mjs        # bad-app 预埋违规 ↔ 预期 ruleId 对照表（测试断言的数据源）
├── dsh-bundle/                      # DSH 插件 bundle（cordis.patch.yml、bin/start-mcp.sh、locale、icon、docs/DETAIL.md）
└── docs/                            # 本调研与规划（已存在）
```

为什么按「`rules/tsx-rules/*` 按职责拆 4 个文件、`runner/` 与 `adapters/` 分开」来分：

- `adapters/` 全是**纯解析函数**（字符串进、对象出），测试时直接喂 `.research/evidence` 里的 trace 和 JSON 样本，不用等子进程。`runner/` 才管进程与文件路径。混在一起会让离线单测被迫启动 NSH。
- `rules/probe-rules/*` 判的是**快照数据**，因此能拿假快照造极端边界（比如「刚好 43.99pt 触摸目标」「44pt 整」「同心圆差 0.4pt」）毫秒级测边界，不用真机摆几何。

---

## 3. 核心数据结构（纯层契约）

### 3.1 Finding（违规项）

```jsonc
{
  "id": "f-0001",                    // 报告内唯一序号，排序稳定
  "ruleId": "design/color-semantic-only",
  "relatedRuleIds": ["code/theme-token-source"],  // 跨指南同位置合并的其他出处
  "guide": ["design", "coding"],
  "title": "表现代码颜色来自语义 token，不写 hex/rgb/hsl 或色板类",
  "level": "must",                   // must | should | may（指南规范级别）
  "mode": "auto",                    // auto | proxy | manual（自动化判据性质）
  "severity": "error",               // error | warn | info（可受 policy 升降级影响）
  "origin": "ast-tsx",               // ast-tsx / native-check / native-build / runtime-warn / probe-* / screenshot
  "location": { "file": "src/pages/Home.tsx", "line": 14, "column": 28, "endLine": 14 },
  "locationKind": "exact",           // exact（AST/原生诊断精确位置）| candidate（运行期警告反查候选位置）| runtime-node（运行时节点）
  "node": { "testID": null, "viewId": 12, "role": null, "frame": { "x":16,"y":80,"width":358,"height":24 } }, // 运行期定位时提供
  "message": "在表现样式中使用了任意色值 bg-[#123456]，主题深色模式下不会跟随变化。",
  "evidence": {                      // 实测证据！让报告能复核而不是只给一句判断
    "className": "bg-[#123456]",
    "ruleQuote": "应用界面不应出现 raw hex…",
    "sourceUrl": "https://nsh.dev/zh-CN/docs/design-guides.md",
    "sourceLines": "211"
  },
  "fix": {
    "suggestion": "在主题文件定义语义角色（如 warning）的 light/dark 值，再改用 bg-warning。",
    "example": "<View class=\"bg-warning text-warning-foreground\" />"
  }
}
```

### 3.2 规则级执行账本（Coverage）

审计器为每条**本次范围内被选中**的规则记录一条状态（避免「写了一条从没触发过的规则就宣称覆盖了指南」）：

```jsonc
{
  "ruleId": "code/rust-pub-struct-non-exhaustive-default",
  "mode": "auto",
  "status": "skipped",               // passed | violated | skipped | not-applicable | manual-review
  "checkedFiles": 0,
  "findingsCount": 0,
  "reason": "当前环境未找到 cargo，但纯静态规则实际仍可跑；此处示例仅针对 cargo clippy 门禁项。" // skipped 必填原因
}
```

注意 `status` 语义精确规定：

- `passed`：**规则的所有检查器都真实执行过**，且没有命中违规（proxy 规则不叫 passed，叫 `proxy-clean` 或在报告里单列，防止「静态没搜到 = 一定合规」）。
- 为方便消费，`coverage` 汇总对象里分五个计数桶：`passed`、`violated`、`proxy`（代理判据执行过，结果单独解释）、`notApplicable`（项目没有该特性，如无 TUI/无玻璃/非 Rust nshm）、`notCovered`（环境缺工具、没配场景、或属于 manual 待人工）。同时保留每条规则的细项列表。

### 3.3 完成检查清单（指南 15 组）

按设计行 1295–1386 的组名原样输出（圆角、字体、间距与 gap、对齐、颜色与界面层次、Hover、按下、`ui` 层、组件标准、其他状态、动效与声音、无障碍与键盘（阻断项）、平台、Liquid Glass 与半透明表面、平台与内容状态）：

```jsonc
{
  "group": "无障碍与键盘（阻断项）",
  "automatedStatus": "fail",          // pass | fail | partial | not-run：仅看本次实际跑了的 auto 规则
  "groupStatus": "fail",              // pass | fail | partial | not-checked：groupStatus==='pass' 要求 auto 全跑全过且无 manual/proxy 未决项
  "ruleIds": ["design/a11y-keyboard-reach-and-activation", "..."],
  "failedFindings": 2,
  "notCoveredReasons": ["未提供平台读屏软件人工验收（指南行 1273 要求 VoiceOver/TalkBack 实测）"],
  "manualItems": ["在至少一个真机/模拟器目标上用读屏软件完成一次完整读屏流程（行 1370）"]
}
```

这条「`groupStatus === 'pass'` 要求无未决 manual」的设计看起来严格，但正是指南行 1293–1294 原话（「在浅色和深色截图上运行它…没有检查的组不算通过」）与「自动化证据与人工证据分开报告」（编码行 1028）的要求。同时给 `automatedStatus` 让使用者一眼看到机器部分全过，两边都不耽误。

---

## 4. 审计流水线详细设计（`audit_project` 后端）

### 阶段 0：项目预检、配置合并与隔离目录准备

1. **定位应用根与入口根**：递归向上找 `nsh.json`（若 `path` 指到子目录），读取 `entry`（默认 `App.tsx`）与 `rust`/`root` 键：
   - 若 `nsh.json` 在仓库根但 `entry` 指向 `app/App.tsx`：按官方 `project-structure.md` 行 66，`.nsh/`、`locales/` 与 theme 路径相对于 `nsh.json` 所在的应用根，而 `tsconfig.json` 跟随入口目录——我们在阶段 1 跑完 `nsh check --format json` 后直接采用它返回的 `root` 作为应用基准目录，探针放 `<root>/.nsh/guide-audit/<runId>/`，测试里的 `open()` 用相对于该测试文件的相对路径指向入口（例如 `../../app/App.tsx`），彻底绕开目录推断歧义。
2. **探测执行环境**：`nsh --version`（找不到 `nsh` 时明确报错返回工具环境错误，不伪造审计结果）、`cargo` 是否在 PATH 或 `~/.cargo/bin`、本机可用无头平台（iOS/Android/macOS 平台逻辑均可纯 headless 模拟；截图目标默认 `macos`）。
3. **加载配置**：按优先级合并：MCP 调用参数 > `<project>/nsh-guide.config.json` > `standards/policy-default.json`。`mode` 默认 `fast`。
4. **运行标识 `runId`**：时间戳+随机短串（仅目录名用，不影响审计结果确定性）；探针工作目录 `<appRoot>/.nsh/guide-audit/<runId>/`。

### 阶段 1：原生脚本门禁（跑真实命令，解析原始输出）

| 子步骤 | 命令（数组参数，不用 shell 拼接） | 超时与隔离 | 产出 |
|---|---|---|---|
| 类型与原生源码检查 | `nsh check --format json`（cwd=appRoot） | 60s | stdout JSON 直接消费：全部 error 与所有 `nsh-*` warning 映射成 findings |
| 打包器门禁 | `nsh build -o <probeDir>/build`（cwd=appRoot） | 120s，`-o` 隔离 | 抓 `<View>` 裸文字、缺资源等编译错误与所有 `warn file:l:c:` bundler 警告（含 props 解构） |
| 现有测试回归 | `nsh test --reporter json`（cwd=appRoot，不带路径参数，让 NSH 默认忽略 `.nsh`） | 180s | 失败测试的 `name/file/location/message/screen` 全部转 findings；运行 stderr 里的 `warn`/`unknown classes` 也收录 |
| Rust 检查（有 cargo 才跑） | `cargo fmt --all --check`、`cargo clippy --all-targets --message-format short`、`cargo test` | 各 180s，cwd=crate 目录 | 无 cargo → `coverage` 中对应门禁项标 `skipped`（写明原因）；有失败解析行列转 findings |
| nshm API 兼容（有 `nsh-api/` 基线才跑） | `nsh compat check --format json` | 120s | API 破坏变更转 error；无基线记 `not-applicable` |

若 `mode: "static"`：只跑阶段 0、1（现有测试可选 `runProjectTests`）和阶段 2，直接跳到报告生成。若 `mode: "fast"` 或 `"full"`：继续阶段 3–5。

### 阶段 2：静态 AST / Manifest / Doc 扫描

1. 扫源码文件：`.ts/.tsx/.js/.jsx`（TS AST，`ScriptKind.TSX` 解析所有变体）、`.rs`（Lezer）、`nsh.json`、`tsconfig.json`、`theme.json`（或 `nsh.json.theme` 指定的 json/ts 文件）、`DESIGN.md`（或配置路径）。跳过 `.nsh`、`.git`、`node_modules`、`target` 和嵌套带自己 `nsh.json` 的子应用（除非用户显式把子应用设为审计目标）。
2. 先建共享索引（只算一次，供全部 TSX 规则复用，避免每条规则重复 parse）：
   - 每文件的 AST SourceFile、所有 import 记录、模块依赖图与 SCC 环；
   - 每个 `ui/` 组件导出的 Props 展开字段表（字段名、可选性、字符串联合取值如 `variant: "primary"|"ghost"`、`size: "sm"|"md"|"lg"`）；
   - 项目 theme 颜色 token 表（light/dark hex）与数值 token（`radius` 等）；
   - 项目 `.nsh/types` 中的 `If`/`Each` 全局组件存在性、Style 合法键集合、List/NavPage props 白名单。
3. 每个 TSX/Rust/manifest/doc 规则是纯函数 `(fileUnit, projectIndex, policy) => Finding[]`：
   - 行内豁免：允许开发者在确属物理/平台边界的行上方写注释 `// nsh-audit-allow: <rule-id> 理由文字`（`policy.allowInlineSuppressions` 默认开启，但报告里统计 `suppressedCount` 透明公开，不偷偷隐藏）。
   - 所有 AST 规则返回精确 `getLineAndCharacterOfPosition` 算出的 `line`（1 起）与 `column`（1 起）。

### 阶段 3：生成的样例测试（无头引擎，零真实网络）

#### 3.1 临时测试工作区与网络/状态沙箱

生成文件写到 `<probeDir>/`（`<appRoot>/.nsh/guide-audit/<runId>/`）：
- `*.entry.tsx`：入口包装器。负责 `import` 用户的组件（相对路径）或原入口、包 `<View style={{ direction: "rtl" }}>`（RTL 场景）、提供 Context Provider、按样本 props 渲染并 `mount(...)`。
- `*.test.tsx`：导入 `{ test, open, expect } from "nsh/test"`。每个 `test(...)` 内执行 `const app = await open("./xxx.entry.tsx", { network: {}, width, height, platform, colorScheme, fontScale, reducedMotion, safeArea, ... })`。
  - **`network: {}` 是关键安全设计**：官方测试文档规定 `open` 的请求按 `network` 路由应答、未匹配的请求直接失败（只有显式传 `"live"` 才走真实网络）。所以默认审计绝不会拿用户的应用去打真实生产接口、触发真实下单/删除！被拦截的请求仍能通过 `app.requests()` 读到 URL，用于检查 capabilities 域名声明。若用户在场景配置里显式给 `networkRoutes`（mock 响应数据），生成器把它们填进 `open({ network: routes })`。
  - 每个 `open()` 在独立引擎与全新存储里启动，测试结束自动关闭，不碰用户本地应用数据。
  - 内置场景跑完若需断言，测试里断言的是**采集过程本身不崩溃**；风格/布局规则违规**不让 test 提前 throw**，而是把违规证据写入 `console.log("__AUDIT__" + JSON.stringify(record))`（实测 stderr 收 `console.log`，JSON.stringify 保证单行无换行，前缀过滤提取）。这样一次 `nsh test` 跑完能把几十个问题一次报全，而不是第一个错就停。

#### 3.2 测试通信协议（普通并行轮 vs trace 串行轮）

- **普通轮（无 `--trace`，多文件并行）**：`nsh test <probeDir> --reporter json`。
  - stdout → 解析测试 `passed/failed`、耗时、原生失败堆栈（若探针本身挂了立刻知道是哪个 test 哪一行，归入工具诊断，不静默丢覆盖）。
  - stderr → 两行分流：以 `__AUDIT__` 开头的行解析为观测 JSON；其余匹配 `^warn `、`unknown classes:` 等归入 `runtime-warn` 规则。
  - 每个观测 JSON 携带 `{ runId, group: "app"|"component", scenarioId, checkpoint, data }`。`checkpoint` 用来跟用户配置的步骤序列对号。
- **trace 轮（`--trace` 串行 `-j 1`）**：
  - 跑 `--trace` 且不加 `--reporter json`（二者互斥）。
  - `trace-parser.mjs` 按 `── <stepLabel>: N items` 切批次，用 `trace-state.mjs` 维护活树（`Create` 建节点、`Insert` 挂父子并插到兄弟位置、`Remove/Delete` 摘除、`Frame` 更新父相对位置、`ViewStyle`/`ViewProps`/`Events`/`Text` 合并到节点状态，遇到 `Remove`/`Delete` 移除整棵子树）。
  - 需要把探针内 `console.log("__AUDIT_STEP__<label>")` 标记与 trace 步骤对齐：由于 `--trace` 的每个批次本身带步骤标签（如 `open(...)`、`press(...)`、`keyboard.press(tab)`），我们按执行顺序把 `__AUDIT__` 观测记录归属到最近一个已完成的 trace 批次。匹配不到批次时（纯查询无渲染）归属到上一个批次快照——逻辑确定、可单测。

#### 3.3 三类样例测试生成器

**A. 应用入口场景矩阵（`app-scenarios.mjs`）**

默认对应用入口跑以下场景（用户可用 `scenarios` 覆盖或追加）：

| 场景组 | `open` 参数 / 探针入口包装 | 主要验证的规则 |
|---|---|---|
| `mobile-ios-light` / `mobile-android-light` | `platform:"ios"` / `"android"`，`colorScheme:"light"`，`safeArea:{top:47,bottom:34}`，390×844 | 44/48 触摸目标（含 `hit_slop`）、移动布局适配、安全区、对比度、字体 |
| `mobile-ios-dark` / `mobile-android-dark` | 同上但 `colorScheme:"dark"`（同实例也可 `setColorScheme` 对比） | 深色对比度、主题 token 是否跟随（若两套主题解析出色板外硬色值） |
| `desktop-macos` / `desktop-web` | `platform:"macos"` / `"web"`，1280×800，指针键盘环境 | Tab 键盘可达/焦点环/组内方向键/Escape 关浮层/焦点回归、hover 零布局变化、桌面紧凑尺寸一致性、link vs button |
| `large-font-1.3` / `large-font-1.5` | `fontScale:1.3` / `1.5` | 固定高控件内文字框溢出（子文本 `layout` 超出父控件 frame）、兄弟文字重叠、换行与缩放存活 |
| `narrow-phone-320` 与 `min-window` | `setViewport(320,640)` 与 `policy.minWindow`（或 `nsh.json` window 最小尺寸） | 窄窗口挤压/主操作挤出视口、截断恢复路径 |
| `rtl` | 探针入口根包 `<View style={{direction:"rtl"}} class="flex-1">` | `ps/pe` 镜像布局不塌、图标文字顺序不反、文本框重叠 |
| `reduced-motion` | `reducedMotion:true` | 动效关闭后功能立即可用、弹层/Tab/按钮状态照常切换不超时 |
| `keyboard-open` | `setKeyboardHeight(300)` + `app.type` 聚焦输入框 | 输入框底缘 ≤ `视口高 - 键盘高`（键盘避让） |

每个场景内还执行用户场景配置的 `steps`（见 C），自动执行 `alignSelectors`（如配置了）与主 smoke 检查（界面非空、未抛异常、引擎未 panic）。

**B. `ui` 组件样例矩阵（`component-matrix.mjs`）——「样例测试」的核心**

这是对「审计阶段要以脚本和样例测试形式进行」最直接的回答：工具给项目自己的组件库**造出一组可运行的样例测试程序**，在真实 NSH 引擎里渲染并逐项测契约。

1. **组件发现**：用 TS AST 扫 `ui/`（或配置 `uiDirs`）的导出函数组件，过滤出返回 JSX 且有 Props 类型的组件；读取其 Props 的字段表。
2. **样本 props 合成（`sample-props.mjs`）**：按字段 TS 类型节点合成合法值（绝不瞎传 `as never`）：
   - `variant` / `size` 的字符串字面量联合（如 `"primary" | "secondary" | "ghost"`）：收集全部成员，生成笛卡尔积矩阵。
   - `boolean` 类状态 prop（`disabled`/`selected`/`checked`/`loading`/`invalid`/`readonly`）：先测默认态，再单独为每个支持的布尔 prop 生成 true 变体实例。
   - `string`（label/title/placeholder 等）：给语义化短样例 `"Sample"`；`number`：给合理中值（有 min/max 字段约束时取范围内值，如 `min=0,max=10,value=3`）。
   - 回调函数类型（`onPress`/`onChange` 等）：生成带记录器的处理函数，把调用次数和载荷对象 `JSON.stringify` 存进一个模块级数组并渲染到隐藏但 `testID` 可查的计数 Text 上（让测试内能读回「回调了几次、载荷是什么」，测反馈环与事件契约！）。
   - `children` / ReactNode 插槽 prop：给 `<Text>Sample</Text>`；无 label 的纯图标按钮场景：若 props 里需要 `icon`，提供 `<View class="size-4" />` 简单占位或从配置取 Icon 示例。
   - 用户可通过 `policy.samplePropsOverrides` 或 `audit_component_samples` 参数对特定组件指定 `propsVariants`（如 `[{ open: true }, { open: false }]`）与自定义 JSX wrapper 片段。
3. **渲染隔离策略**：避免同屏挂 20 个 Button 导致选择器匹配不唯一，每个样本用**包一层带唯一 `testID` 的固定卡片容器** `<View testID={"sample-"+i}>` 包起来，配合 NSH 的 `>>` 后代选择器（`id:sample-3 >> role:button[nth?]` 或 `id:sample-3 >> role:button`）精确定位；同时在 `--trace` 模式下可以直接用该容器子树的 `view:<id>` 定位任意后代。对于浮层类组件（Dialog/Menu/Popover/Select/Tabs）：每个生成一个交互场景 test（点击 trigger 打开 → 测弹层宽 ≥ 触发器（Select）、Escape 关闭、焦点进出、按选项 label 选中并等结果），因为官方 skill 专门强调「只等标题的测试什么也证明不了浮层和控件」。
4. **每个组件自动生成的测试断言维度**：
   - 部件与可见性：Switch track/thumb、Checkbox indicator 非零高度/宽度、非全透明不可见（trace + layout）。
   - 几何一致性：同组件同 `size` 高度一致，不同 size 单调；图标按钮方形；同组图标按钮一致。
   - 状态反馈契约：AST 已有 `active:` 检查 + 运行时 Tab 焦点环可见、disabled 拒交互（`ERR_NSH_TEST_DISABLED`）、readonly 不改值、受控组件 1 次输入只回传 1 次 `onChange`。
   - 视觉 token 一致性：字体在尺度内、文字 ≥12pt、对比度在浅/深主题下达标、圆角来自主题尺度与嵌套同心。

**C. 场景 DSL（`scenario-dsl.mjs`）——把业务主流程变成可执行键盘/交互测试**

配置文件里支持声明具名场景，MCP 参数也可直接传：

```jsonc
{
  "name": "settings-theme-by-keyboard",
  "entry": "App.tsx",
  "open": { "platform": "macos", "width": 1100, "height": 760, "network": { "GET https://api.example.test/me": { "status": 200, "body": "{\"name\":\"Ada\"}" } } },
  "steps": [
    { "do": "keyboard.press", "keys": "mod+k" },
    { "do": "waitFor", "selector": "role:dialog", "timeout": 3000 },
    { "do": "type", "selector": "role:dialog >> input", "text": "theme" },
    { "do": "press", "selector": "text:Theme" },
    { "do": "assertAxState", "selector": "role:radio[Dark]", "field": "checked", "equals": "true" },
    { "do": "pressEscape" },
    { "do": "assertNotCovered", "selector": "label:Save" },
    { "do": "checkAlign", "selectors": ["id:label-1", "id:label-2", "id:label-3"], "edge": "x" },
    { "do": "checkKeyboardTask", "startTabIndex": 0, "maxTabs": 20, "targetSelector": "role:button[Save]", "activateKey": "enter" }
  ]
}
```

DSL 步骤枚举在编译前由 `schema.mjs` 严格校验（非法 `do` 或缺必填字段直接报人话错误，不生成跑不起来的测试）；每个步骤生成一行可读 `await app.xxx(...)` 加一行 `__AUDIT__` 观测，用户打开生成的 `.test.tsx` 就能直接读懂并复制到自己的项目测试里。

### 阶段 4：离屏截图与像素对比（`screenshots: true` 或 `mode: "full"`）

- 跑 `nsh test --target macos --headless <shotTest> --reporter json`（本机实测不显示任何窗口、不抢焦点、1.3 秒左右）。
- 产出：每个重点场景（默认主题浅/深、大字体、最小窗口、RTL）的 PNG 存到报告目录 `screenshots/<scenario>.png`；报告里给出绝对路径，方便用户直接打开看，也可供 agent 用读图工具做后续视觉复核（但在我们的结构化报告里明确标为「截图证据，非机器自动通过项」）。
- 机器自动判的两条像素事实：
  - **非空渲染**：PNG 解码（用 Node 内置 `zlib` 写一个几十行的 PNG 解码器，或检查 PNG 文件字节方差——为稳妥建议写基于 `zlib.inflateSync` 的标准 PNG 解码器支持 RGBA8，零依赖）统计唯一颜色数与像素方差，纯单色空屏报 error。
  - **hover 像素反馈**：桌面样例按钮 hover 前后截图字节完全相等且主题解析色也不变 → 报「桌面按钮 hover 无可见反馈」warn（证据附两个截图文件路径）。

### 阶段 5：聚合、coverage 对账与清理

- `finally` 中删除 `<appRoot>/.nsh/guide-audit/<runId>/`（构建缓存、临时入口全部清走）；把本次生成的 `.test.tsx` 与 `.entry.tsx` 源码复制一份到 `artifactsDir/generated-tests/` 留存（`keepGeneratedTests` 默认 `true`，方便用户审阅与复用；不想要可关）。
- 报告默认写到 `<appRoot>/.nsh/guide-audit-reports/<runId>.json`（在 `.nsh` 下，不污染 git），MCP 返回精简但完整的结构化 JSON（若 findings 超过 `maxFindings` 默认 200，截断 findings 列表并给 `totalFindings` 总数、`truncated: true` 与报告文件路径——**报告文件里永远存全量**）。
- `coverage` 对账：检查每条 `mode==="auto"` 的规则是否真的有执行记录支撑它的状态——若一个 runtime 规则因为入口启动失败没跑到任何探针快照，它必须被标为 `notCovered`（原因：「应用入口在探针场景下启动/打包失败」），绝不能在没找到问题时因为循环体没跑而标 `passed`。这是审计工具最常见的造假漏洞（空循环返回 0 违规 = 通过），我们在 `coverage.mjs` 用「执行次数计数器 + passed 门槛校验」从机制上堵死。

---

## 5. 开发阶段指导功能的设计（`guidance-service.mjs` 等）

指导功能同样由**脚本代码和结构化规则数据**驱动，不是工具只回一句「请自行阅读设计指南」。

### 5.1 `guide_advise`：任务级设计与编码简报组装器

输入任务的 `kind` 与 `goal` 后，按以下固定流水线生成简报（每一步都是代码逻辑）：

1. **建立章节/规则召回映射表（代码内置路由表 + 词法检索）**：
   - 硬路由表把开发意图映射到指南章节与规则集合。例如：
     - `kind: "overlay"` / goal 含「弹窗、菜单、下拉、popover」→ 设计「反馈与浮层」「命令入口」「按钮 vs 链接」+ 编码「事件、命令与焦点」中 overlay/Escape/focus 相关规则全部收录；且 `must` 级的无障碍/语义组件规则强制加入，不因关键词没命中而漏。
     - `kind: "list"` / 含「列表、表格、长列表、滚动」→ 编码「列表、表格与大数据集」「性能规则」+ 设计「数据密集界面」「滚动边缘」+ 列表复用 `List` 样例测试代码模板。
     - `kind: "motion"` → 动效全部章节 + 9 类动效清单模板 + motion token 表。
     - `kind: "copy"` → 界面用词章节 + 文案正反例表。
     - 未指定 `kind` 时：用 `goal` 的中文/英文分词（去停用词 + 组件名精确匹配权重最高）在规则的 `title`/`quote`/`section` 上打分取 Top 相关章节，并始终附带全局硬底线子集（颜色 token、ui 层、键盘无障碍、只运行一次、不发明 API）。
2. **读取项目现状画像（`project-profile.mjs`，仅在给了 `projectPath` 且项目存在时执行）**：
   - `nsh.json` 模式（纯 TSX / mixed / 纯 Rust）与 theme 文件里**已存在的颜色 token 名列表**（如 `primary`, `warning`, `up`）——指导里明确写「可直接使用的 token 有 …，缺角色请在该文件 light/dark 添加，不要在页面写裸色」。
   - `ui/` 目录**已导出的组件清单及各自的 `variant`/`size` 联合取值**（TS AST 提取）——输出「本项目已有 `<Button variant="primary|secondary|ghost" size="sm|md|lg">`，直接使用；新外观先在 `ui/button.tsx` 加 variant，不要在页面传 color/class 覆盖」。
   - `DESIGN.md` 是否已存在动效清单；`.nsh/types` 是否存在（不存在则提示先跑 `nsh check` 生成声明）。
3. **组装简报输出**（受 `maxChars` 默认 14,000 字预算约束；裁剪顺序先裁 SHOULD 长尾，**绝不裁掉 MUST 规则或把一条规则的依据行截半句**）：
   - `projectContext`：上述项目画像摘要。
   - `mustRules` 与 `shouldRules`：每条 `{ ruleId, level, rule, quote, sourceLines, check }`（`check` 告诉 agent 这条将由什么脚本/测试验证——写代码时就知道验收标准）。
   - `componentPlan`：该场景建议用的 `ui` 组件与对应 `nsh/base` 元素对照、不该用的替代（如 Select 不要拿 Popover 拼）。
   - `starterSnippet`：来自内置模板的 TSX 或 Rust 起步代码（模板里的 prop/API 名全部来自经 `.d.ts` 核实过的白名单表；例如菜单代码用 `<Menu>`/`<MenuItem>`/`<Submenu>`、`<If when={...}>`/`<Each of={...}>` 全局组件、`<List each estimatedItemSize>`）。
   - `motionInventoryTemplate`：9 类变化的 Markdown 表格模板（按下/hover、图标或标签变化、移动选中项、到达/离开内容、打开/关闭界面、布局变化、拖动松手、加载进度、实时内容），每行预填「无（说明理由）或建议工具与 token 占位」，要求写进 `DESIGN.md`。
   - `verificationPlan`：开发完成后该跑哪些命令与哪个 MCP 审计调用（例如「写完调用 `guide_check_code` 预检草稿；完成后调用 `audit_component_samples` 测你新增的 ui 组件」）。

### 5.2 `guide_check_code`：落盘前的即时静态检查

- 输入 `files: [{ path, text }]`（或直接 `code` + `filename`）：
  - 若 `path` 是绝对路径，用它推断在项目中的层级（是 `ui/` 还是 `pages/`，决定 `ui-limited-api` 还是 `feature-compose-ui-only` 适用）；若 `path` 只是虚拟名（如 `draft.tsx`），允许参数指定 `roleHint: "ui"|"feature"|"store"|"theme"`，让规则按指定角色判定而不靠猜路径。
  - 直接调用 `src/rules/tsx-rules/*` 与 `src/rules/rust-rules.mjs` 的纯函数——**零子进程、零临时文件**，单文件通常 <10ms。
- 返回每条违规的位置（精确行列）、原文条款引用、为什么违反（用大白话解释后果，如「组件体只跑一次，这个值会停在首次渲染那一帧」）和可直接参考的改写片段。

### 5.3 `guide_checklist` 与 `guide_lookup`

- `guide_checklist`：按 `kind` 返回结构化检查项数组，每项含 `{ id, text, sourceLines, verification: "auto"|"proxy"|"manual", ruleIds }`。
  - 支持 `kind: "pre-code"`（从用户任务开始的 7 个必答问题：主任务/对象/立即可见操作/决策信息/空加载错误离线只读无权限/键盘触摸读屏路径/宿主还是独立）、`"motion-inventory"`、`"finishing"`（15 组全列）、`"accessibility"`、`"implementation"`（编码 12 项）。
- `guide_lookup`：按 `ruleIds` 精确查、或按 `query` 关键词 + `guide`/`level` 过滤查规则，返回原文短引文、行号、可检测性说明，控制返回条数（默认 20）。

---

## 6. 8 个 MCP 工具清单与 Schema

MCP 服务名（`serverInfo.name`）与 DSH `serverName` 统一为 `nsh-dev-guide-mcp`，挂载后工具形如 `mcp__nsh-dev-guide-mcp__*`（2026-12-27 起由原 `nsh-guide` 重命名）。

所有工具都返回 MCP `content: [{ type: "text", text: JSON.stringify(result, null, 2) }]`，并在运行时附带 `structuredContent: result`（如果客户端支持新版 MCP 规范——我们的协议层在 `tools/call` 返回 `{ content, structuredContent }` 对老客户端也完全向后兼容，老客户端只看 content）。工具声明 `annotations`（只读类标 `readOnlyHint: true`；`audit_emit_tests` 写文件标 `readOnlyHint: false, openWorldHint: false`）。

| 工具名 | 功能 | 主要输入字段（JSON Schema 要点） | 是否执行脚本 |
|---|---|---|---|
| `guide_lookup` | 按关键词/规则 id/级别检索指南规则、原文引文与行号 | `{ query?, ruleIds?: string[], guide?: "design"\|"coding"\|"all", level?: "must"\|"should"\|"may", limit?: number (1–100, 默认 20) }` | 纯查内置台账（毫秒） |
| `guide_advise` | 开发前/开发中针对任务给设计+编码指导简报（含项目 ui/theme 画像、动效清单模板、代码骨架） | `{ goal: string (必填，1–2000字), kind?: "screen"\|"component"\|"overlay"\|"form"\|"list"\|"motion"\|"copy"\|"architecture"\|"api"\|"general", platforms?: string[], mode?: "tsx"\|"rust"\|"mixed", projectPath?: string, maxChars?: number (默认 14000, 最大 60000) }` | 读项目画像（TS AST 解析 ui/theme），无子进程 |
| `guide_check_code` | 对草稿/未落盘 TSX/Rust 代码跑与审计一致的静态规则 | `{ files?: [{ path: string, text: string }], code?: string, filename?: string, roleHint?: "ui"\|"feature"\|"store"\|"theme", scope?: "all"\|"design"\|"coding", ruleIds?: string[] }`（`files` 与 `code` 二选一） | 纯 AST 内存检查，毫秒级 |
| `guide_checklist` | 返回结构化检查表（每项标明机器 auto/proxy/manual 与对应规则 id） | `{ kind: "pre-code"\|"motion-inventory"\|"finishing"\|"accessibility"\|"implementation", maxItems?: number }` | 纯查内置清单映射 |
| `list_rules` | 列出全部规则目录与统计（支持按来源/级别/自动化档位过滤） | `{ guide?: string, level?: string, mode?: string, engine?: string }` | 纯查内置台账 |
| `audit_project` | **完整项目审计**：原生 check/build/test 脚本 + AST 规则 + 自动生成的 `nsh/test` 样例测试矩阵 + trace 采集 + 可选离屏截图 | `{ path: string (必填), scope?: "all"\|"design"\|"coding", mode?: "fast"\|"static"\|"full" (默认 "fast"), runProjectTests?: boolean (默认 true), targets?: string[], scenarios?: ScenarioSpec[], screenshots?: boolean, rules?: { include?: string[], exclude?: string[] }, policy?: object, maxFindings?: number (默认 200), keepArtifacts?: boolean (默认 true), timeoutMs?: number (默认 480000) }` | **跑真实 `nsh` 子进程与生成 `nsh/test` 样例测试**；产物写 `<app>/.nsh/` 下隔离目录并清理临时运行目录 |
| `audit_component_samples` | **组件样例测试审计**：针对某个组件文件/导出组件（或显式 entry）自动合成样本 props，渲染 variant×size×状态矩阵跑契约/几何/对比度/键盘测试，返回违规与生成的测试代码 | `{ path: string (项目根或组件路径，必填), component?: string (导出名，省略且 path 是单文件则取该文件主导出), propsVariants?: object[], variantsFilter?: { variant?: string[], size?: string[] }, platforms?: string[], appearances?: ("light"\|"dark")[], includeSource?: boolean (默认 true，返回生成的测试源码供直接复制) }` | 生成 `.entry.tsx` + `.test.tsx` 并用 `nsh test` 真跑 |
| `audit_emit_tests` | **导出可独立 `nsh test` 运行的审计测试文件**：把选定规则样例/场景编译成标准 `*.test.tsx` 写到指定目录供 CI 直接跑 | `{ path: string (项目根，必填), outputDir: string (必填，目标目录绝对路径或相对项目路径), scenarios?: ScenarioSpec[], components?: string[], overwrite?: boolean (默认 false：目标已存在同名文件时拒绝覆盖并报错列出文件) }` | 写测试文件（不覆盖已有文件除非显式 `overwrite:true`），不自动改业务代码；返回运行命令 `nsh test <outputDir>` |

**参数错误的协议行为**：任何工具缺必填参数、类型不对、路径不存在，统一返回 `{ content: [{ type: "text", text: "参数错误：<具体哪个字段、期望什么、收到什么>" }], isError: true }`（HTTP/MCP 层不返回 500 也不抛裸堆栈给客户端）；未知工具名返回 JSON-RPC `-32602`。

**MCP 资源（可选低成本加分项，M1 之后视需要加）**：用 `resources/list` + `resources/read` 暴露 `nsh-guide://catalog` 与两份指南快照分章内容，方便支持的客户端浏览。不影响核心 8 个工具交付。

---

## 7. 项目配置文件 `nsh-guide.config.json`（可选）

放在项目根目录（`nsh.json` 同级），用户在审计里不想每次传参时使用；所有字段都有默认值，零配置也能跑 `audit_project`：

```jsonc
{
  "uiDirs": ["ui", "src/ui"],
  "themeFile": "theme.json",
  "galleryEntry": null,
  "targets": ["ios", "android", "macos", "web"],
  "samplePropsOverrides": {
    "Button": [{ "children": "确定" }, { "loading": true, "children": "提交中" }]
  },
  "scenarios": [
    {
      "name": "open-main-dialog",
      "entry": "App.tsx",
      "open": { "platform": "macos", "width": 1280, "height": 800, "colorScheme": "light" },
      "steps": [
        { "do": "press", "selector": "role:button[Settings]" },
        { "do": "waitFor", "selector": "role:dialog" },
        { "do": "pressEscape" }
      ]
    }
  ],
  "policy": {
    "minWindow": { "width": 960, "height": 600 },
    "contrast": { "normalText": 4.5, "largeText": 3.0, "uiBoundary": 3.0 },
    "maxFontSizesPerScreen": 4,
    "maxFontWeightsPerScreen": 2,
    "minBodyPt": 12,
    "strictProxy": false,
    "strictNaming": false,
    "strictDesktopTitleBar": false,
    "motionInventoryRequired": true,
    "featureAllowCardStyling": false,
    "alignSelectors": [],
    "uiAllowProps": [],
    "exemptGlobs": ["legacy/**"],
    "dataColorFiles": ["src/data/palette.ts"],
    "iconImportPattern": ""
  }
}
```

---

## 8. 运行安全、非干扰与错误处理设计

1. **源码零写入承诺**：审计全流程只读用户源码。所有探针写入都在 `<appRoot>/.nsh/guide-audit/<runId>/`；`audit_emit_tests` 是唯一主动写用户指定输出目录的工具，且默认 `overwrite: false`。
2. **网络与宿主隔离**：探针 `open` 默认 `network: {}`（未匹配请求失败，仅放行测试配置里写的 mock 路由）；宿主调用 `host.handlers` 未提供时 NSH 默认调用失败而不出网；系统对话框由 NSH 无头测试框架默认按取消/关闭回答，测试探针避免触发不可逆动作。不碰用户剪贴板（NSH 测试自带独立剪贴板，文档行 666 确认）。
3. **无窗口与焦点保护**：默认纯无头引擎运行；截图阶段只用 `--target ... --headless`，且**绝不传 `--foreground`**（官方文档行 659 说明不加 foreground 时窗口不成为活跃 app、不抢用户正在输入的键盘）。
4. **超时与进程组清理**：所有子进程用 `detached: true`（独立进程组）启动；超时或 MCP 取消时执行 `process.kill(-child.pid, "SIGKILL")` 杀掉整个进程组（包括 NSH 可能拉起的 cargo/rustc/headless runner），防止留下孤儿进程占 CPU。`finally` 确保即使抛异常也执行临时目录清理。
5. **协议通道纯净**：`process.stdout` 只由唯一的 `send(msg)` 函数写 JSON-RPC 消息；日志全部走 stderr。连续快速调用的响应统一放进 Promise 队列串行 `write`，避免大 JSON 分片交错导致客户端 JSON 解析报错。
6. **子进程错误如实上报**：`nsh` 不存在、构建失败、测试崩溃、超时——在返回 JSON 的 `executionErrors` 数组里给原始 stderr 摘要、命令、退出码，同时在 `coverage` 把未跑成的规则标 `notCovered`；绝不把「构建没起来」伪装成「审计通过，0 违规」。

---

## 9. 打包、CLI 与接入方式

### CLI（与 MCP 同一份 service 层）

```bash
node src/cli.mjs list-rules [--json]
node src/cli.mjs advise --goal "做一个带分组的设置页" --project /path/to/nsh-app
node src/cli.mjs check-code --file /path/to/draft.tsx [--json]
node src/cli.mjs audit --project /path/to/nsh-app --mode fast|static|full --json [--out report.json]
node src/cli.mjs emit-tests --project /path/to/nsh-app --out-dir tests/nsh-guide-audit
```

退出码：`0` = 无 `severity === "error"` 的违规（且关键 auto 阶段未被环境错误阻断）；`1` = 存在 error 级违规（CI 失败信号）；`2` = 参数错误或工具/环境问题（如找不到 `nsh`）。加 `--strict` 时 warning 也让退出码为 1。

### 通用 MCP 客户端接入（stdio）

任意支持 stdio MCP 的客户端（Claude Code、Codex、Cursor 等）：

```json
{
  "mcpServers": {
    "nsh-dev-guide-mcp": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/design-mcp/src/mcp-server.mjs"]
    }
  }
}
```

Claude Code 命令行：`claude mcp add --transport stdio nsh-dev-guide-mcp -- node /absolute/path/to/design-mcp/src/mcp-server.mjs`。

### DSH bundle（与 `standards-audit-mcp` 相同形态）

- `dsh-bundle/package.json`：`{ "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }, ... }`。
- `dsh-bundle/cordis.patch.yml`：`insert` 一个 `@deepseek-ai/dsh-mcp-client` 配置，`serverName: "nsh-dev-guide-mcp"`、`transport: "stdio"`、`command` 指向 `bin/start-mcp.sh` 的绝对路径、`toolCallTimeoutMs: 600000`（完整审计有多场景编译与运行，给足超时）、`startupTimeoutMs: 30000`、`failOnStartupError: true`。
- `bin/start-mcp.sh`：参考现有项目写法，自动在常见位置（nvm、系统路径）定位 `node`，`cd` 到仓库根后 `exec node .../src/mcp-server.mjs`。
- 同时安装测试用 `plugin_manager` 的 `install_bundle` 在本地 profile 验证（实施验收阶段征得你同意后执行，避免未经确认改你的 profile）。

---

## 10. 规则与 MCP 自身的测试策略（不靠嘴保证质量）

对齐你的 `AGENTS.md` 测试原则：测试带 `--test-force-exit`、断言真实行为与具体值、新测试造违规确认变红、断言用户可见结果而非内部调用次数。

### 10.1 每条 `auto` 规则必须有「正例 + 反例」配对测试（CI 强制门禁）

写 `tests/unit/rules/coverage.test.mjs`：

1. 扫描 `src/rules/` 下所有注册实现的 `ruleId` 与 `rules-catalog.json` 里 `mode === "auto"` 的 id 集合对比——**规则目录里标了 auto 却没代码实现，直接 fail**（从机制上杜绝「台账吹牛」）。
2. 检查每条 auto 静态规则在 `tests/unit/rules/fixtures/<ruleId>.mjs` 导出了 `{ good: [...], bad: [...] }`：
   - 在 `good` 样本上跑该规则，断言 `findings.length === 0`（防误报）；
   - 在 `bad` 样本上跑，断言至少一条 `finding.ruleId === 该规则` 且 `location.line` 指向预埋违规那一行（不断言内部怎么调 AST，断言用户拿到的文件行号和规则 id）。
3. 对 probe 类 auto 规则：在 `probe-rules.test.mjs` 用合成的 Observation/trace 快照喂 good/bad 断言，再在集成测试里用真机 `bad-app` 复核至少覆盖核心 `must` 探针规则。

### 10.2 指南官方代码块「零误报」黄金测试

- 测试启动时读取打包随附的两份指南 Markdown 快照（`standards/` 或测试 fixture），用脚本抽取所有 ```` ```tsx ```` 与 ```` ```rust ```` 代码块（设计+编码合计几十个真实官方片段）。
- 片段若是组件局部（非完整可运行 app）则只跑 AST 静态规则（包进最小文件壳解析），跳过需要完整入口的规则。
- 断言：**在这些官方示例代码块上，默认 policy 下 `mode: "auto"` 且 `level: "must"` 的规则产出 0 条违规**。
- 如果某个官方片段本身确实触发了某条规则（例如我们调研中发现的 `Switch` 示例 track `w-11` 是 44pt 宽度、Text 放 `▾` 等），处理方式只有两种：要么修正规则本身过宽的判据（首选），要么在测试里给该具体 `(blockHash, ruleId)` 写一条带**理由说明**的显式豁免注释，并在测试日志里打印数量——严禁悄悄放宽全部断言。

### 10.3 真机 `nsh` 集成测试（好坏双工程对照）

- **`good-app`**：按指南手写的干净应用——`theme.json` 有 light/dark 语义 token、`ui/` 封装 `Button`/`Switch`/`Select`（包 `nsh/base`，带 hover/active/focus-visible/active:scale 与 reducedMotion）、`DESIGN.md` 含完整动效清单表格、`pages/` 只用 `ui` 组件、键盘可达且 `App.test.tsx` 有交互断言。
  - 跑 `audit_project({ mode: "fast" })`：断言所有已执行的 `must` auto 规则无 `error` 违规（若个别引擎默认行为有出入，修探针判据直到干净应用不误报，而不是往白名单塞）。
- **`bad-app`**：在 `tests/fixtures-manifest.mjs` 声明预埋违规对照表（至少 30 个独立点，覆盖主要引擎）：
  - 静态类：参数解构 props、函数体解构 `props`、函数体快照 `const v = count()`、store 直接 export signal、page import App、组件 import page、`items().push` + `set` 同引用、effect 自写/复制、事件回调内建 `effect`、无 cleanup `setInterval`、`onTouchEnd` 当点击、返回 bool 的 `onBeforeClose`、`List` 行内 `signal` 与快照、`index`/`Math.random` key、裸 `<View onPress>` 假按钮、`#hex` 与 `bg-zinc-100`、`<View>裸文字</View>`、`p-[13px]`、`text-[13px]`、`rounded-[9px]`、`pl-4` 物理方向、`onChange(value: string)` 非对象载荷、`isOpen` prop、`role='link'` 内部动作、`Switch` 不写 trackClass/thumbClass、iOS 上 24pt 小触摸目标、固定 `h-8` 按钮放大字体溢出、嵌套 `glassEffect`、`glass interactive` 叠不透明背景、DESIGN.md 缺动效清单或全写「淡入」、缺 `focus-visible` 焦点环等。
  - 审计 `bad-app` 后，**对照表里的每一行都必须至少产出对应 `ruleId` 的 finding**，少一条测试就失败——这直接证明「规则真的生效」，而不是测试里手动构造条件喂给纯函数骗过自己。
- **trace 离线黄金测试**：把调研期抓到的 `.research/evidence/poc-trace.txt`（含 `h:0` Switch、假按钮、`Tokens` 色表）、`inter-trace.txt`（含 `outline` 批次）、`bare-trace.txt`（含运行期 warn）复制到 `tests/fixtures/traces/`（路径脱敏成相对路径）。离线跑 `trace-parser` 断言解析出的节点数、`background_color` 转 `#rrggbbaa`、`outline.width` 值、`Tokens.numbers.radius === 10` 等与实测完全一致。

### 10.4 覆盖诚实性与非破坏测试

- `no-cargo-coverage.test.mjs`：起 `nsh` 时用精简 `PATH`（确保找不到 cargo）→ 断言 Rust cargo 门禁项 `status: "skipped"` 且有原因文字，而 TSX AST 审计照常完成。
- 空场景/构建失败场景：构造一个入口会抛错的 fixture，断言报告里运行时规则**没有**一条标成 `passed`，而是标 `notCovered`，且 `executionErrors` 有原始报错。
- 非破坏测试：在 fixture 临时副本（`git init` 干净状态）上跑 `audit_project`，断言：
  - `git status --porcelain` 在审计前后完全一致（除了显式开 `keepArtifacts` 到自定义非忽略目录的情况，测试里关掉或指到系统临时目录）；
  - 审计前手动放一个标记文件在用户 `.nsh/out/sentinel.txt`，审计后内容字节不变（验证 `-o` 隔离真的没覆盖 `.nsh/out`）；
  - `<appRoot>/.nsh/guide-audit/` 下无遗留 `<runId>` 目录；
  - `ps` 检查没有残留的测试 host 进程。
- `audit_emit_tests` 覆盖保护测试：目标目录预放一个同名文件且内容 `"keep me"`，`overwrite` 默认调用后断言拒绝写入且文件内容不变；把导出测试复制进临时 app 后跑 `nsh test` 确认它们本身语法/类型合法可执行。

### 10.5 MCP stdio 端到端测试

子进程启动 `src/mcp-server.mjs`，用行分隔 JSON-RPC 发：
1. `initialize` → 断言 `protocolVersion` 与 `serverInfo`；
2. `notifications/initialized` → 断言不返回消息；
3. `tools/list` → 断言 8 个工具 schema 合法（inputSchema 都是合法 object schema）；
4. 依次调用 `list_rules`、`guide_lookup`、`guide_check_code`（正确样本与违规样本）、`guide_advise`、`guide_checklist`、`audit_component_samples`（跑 bad-app 的一个 `Switch` 组件，断言返回未样式化部件违规且 `includeSource` 里有 `nsh/test` 代码）、`audit_emit_tests`（输出到系统临时目录）；
5. 发非法参数与未知工具名 → 断言返回 `isError: true` 人话或 `-32602`，进程不退出，后续请求照常工作；
6. 连续并发发 10 个请求 → 断言 stdout 每一行都能单独 `JSON.parse` 成功且 id 全部对上。

### 10.6 性能与稳定性预算（目标值，实施后实测校准）

调研期实测基线：单文件 `nsh check` 0.15s、`nsh build` 17ms（不含启动）、`nsh test` 热跑 0.15–0.25s/文件、macOS 离屏截图 1.3s。

设定实现预算（在真实中型样例上验收，不预先编造实测数字）：
- `guide_check_code` 单文件纯静态：**P95 < 50ms**（不含 node 冷启动）。
- `guide_advise` 含读项目 ui/theme 画像：**< 200ms**（带简单 mtime 缓存，项目文件变了自动失效）。
- `audit_project` `mode: "static"`：在 50–100 个源码文件的测试工程上 **目标 < 5s**（主要开销是两次 `nsh` 进程调用与一次 AST 解析共享索引）。
- `audit_project` `mode: "fast"`（含约 8–12 个场景文件并行无头测试 + 少量 ui 组件矩阵）：目标 **< 30s**；超时时优雅停止剩余探针并在报告里标明哪些没跑完。

---

## 11. 分期实施里程碑（每期结束都是可独立运行的完整产品切片）

不做「先把 142 条规则全部写完再第一次运行」的大爆炸开发。每个里程碑都包含「测试先写→跑红→实现→跑绿→对预埋违规验证命中」的闭环。

### M1：工程底座、协议层、规则台账与原生检查（纯骨架即可用）

- 交付：`package.json`（含 `test` 脚本带 `--test-force-exit`）、`src/infra/*`、`src/domain/{finding,schema,color,geometry}.mjs`、`src/mcp-server.mjs`（8 个工具 schema 注册齐，未实现的服务先明确返回「该工具将在 Mx 提供」的 `isError` 而非假数据——**交付时不能留着假占位**，所以 M1 先把 `list_rules`/`guide_lookup`/`guide_checklist` 做实，其余工具随里程碑逐个上线，上线前不出现在 `tools/list`）、`src/cli.mjs` 骨架、`src/adapters/{nsh-json,bundler-log}.mjs`、`src/runner/{proc 在 infra, nsh-cli}.mjs`。
- 首期上线的工具：`list_rules`、`guide_lookup`、`guide_checklist`，外加 `audit_project` 的 `mode: "static"` 初版（只跑 `nsh check` + `nsh build` + 阶段 2 最基础的静态规则）。
- 验收命令：`npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)|^✖|AssertionError"`；手动 `node src/mcp-server.mjs` 用 JSON-RPC 管道测通 `initialize`/`tools/list`/`list_rules`。

### M2：静态 AST 引擎全量落地 + 开发期即时检查

- 交付：`src/static/*`（TS AST 解析、Props 轻量展开、模块依赖图、theme 与 `.d.ts` 索引）、`src/rules/{tsx-rules/*,rust-rules,manifest-rules,doc-rules}.mjs`、覆盖率门禁测试（每条已实现 auto 规则必须有 good/bad）、指南官方代码块零误报测试、CLI `check-code` 与 MCP `guide_check_code`。
- 验收标准：
  - 测试覆盖**全部 100 条 `auto` 规则中的静态部分（约 60+ 条静态/manifest/doc 规则）**的 good/bad 单元测试；
  - 官方代码块黄金测试全绿（`must` auto 零误报）；
  - 在 `bad-app` 静态样本上预埋的静态违规 100% 命中对应 `ruleId`。

### M3：无头探针运行时与入口场景矩阵（让「自动跑样例测试」真跑起来）

- 交付：`src/probes/{probe-workspace 在 runner, collector-snippet, entry-templates, scenario-dsl, app-scenarios}`、`src/adapters/trace-parser.mjs` 与 `trace-state.mjs`（先用 `.research/evidence` trace 黄金测试写解析器，再接真机）、`src/runner/{probe-workspace,probe-runner,screenshot-runner}.mjs`、`src/rules/probe-rules/*`、`src/services/{coverage,checklists,audit-service}`、`audit_project` 完整 `fast` 模式。
- 验收标准：
  - `good-app` 跑 `fast` 无 auto `must` 误报；`bad-app` 预埋的运行时违规（假按钮读屏不可见、Switch `h:0` 部件未样式化、iOS 触摸目标不足 44、fontScale 1.5 文字溢出固定按钮、软键盘遮挡输入框、焦点环缺失、Tab 不可达、对比度不达标、遮罩盖按钮等）全部在集成测试里命中；
  - 非破坏测试（git status、`.nsh/out` sentinel、无残留进程）全绿；
  - 报告 `finishingChecklist` 15 组齐全，`groupStatus` 与 `automatedStatus` 分离逻辑通过断言。

### M4：`ui` 组件样例矩阵与测试导出（样例测试成为一等公民）

- 交付：`src/probes/{sample-props,component-matrix,emit-standalone}.mjs`、`src/services/sample-audit-service.mjs`、MCP 工具 `audit_component_samples` 与 `audit_emit_tests`、受控组件一次输入一次回传测试、disabled/readonly/选中/焦点/Select 弹层宽度等组件契约测试。
- 验收标准：
  - 对一个新建的 `ui` 样例库（包含合规 Button/Switch/Input/Select/Tabs 与故意写坏的变体）自动跑样例测试：坏组件被抓出对应违规，好组件不误报；
  - `audit_component_samples` 返回的测试源码和 `audit_emit_tests` 落盘的测试文件**单独用 `nsh test <dir>` 命令运行也能通过/按预期失败**（证明不是靠 MCP 内部私有状态才能跑的伪测试）；
  - `overwrite: false` 保护测试通过。

### M5：开发指导简报与项目画像

- 交付：`src/services/guidance-service.mjs`（`guide_advise`）、`project-profile` 缓存与 `ui` variant/size 提取、代码骨架模板库（TSX/Rust）、动效清单模板、MCP 工具 `guide_advise` 与 CLI `advise`。
- 验收标准：
  - 给两种项目画像测试（空项目无 ui vs 已有 `Button(variant: "primary"|"ghost", size: "sm"|"md")` 的项目），`guide_advise` 的输出里前者提示先建 `ui` 基础，后者明确列出已有 variant/size 且不推荐重造；
  - `must` 规则在各类 `kind` 下不被 `maxChars` 裁剪掉（用长输出压力测试断言）；
  - 骨架模板代码本身放进 `guide_check_code` 跑过 `must` 静态规则（**自己的示例代码先过自己工具的检查**！）。

### M6：离屏截图增强、上游缺陷报告包、打包与收尾验收

- 交付：PNG 解码与空屏/hover 像素对比（`screenshots: true` / `mode: "full"` 完整支持）、`code/implementation-checklist-and-when-nsh-wrong` 的上游缺陷候选包生成、`dsh-bundle/` 打包与 CLI 完善、README/使用说明（此时用户明确要求交付成品工具，文档属交付一部分）。
- 验收标准：
  - `nsh test --target macos --headless` 在测试里产出截图且非空断言生效；确认运行期间屏幕无窗口弹出、无焦点被抢（后台跑+检查应用激活态）；
  - 全量测试套件一次性通过、测试输出无未解释 warning；
  - 用一个真实本地 NSH 项目（如你指定的某个已有项目路径，或官方 gallery 示例目录）做一次端到端试用，人工抽查 20 条 findings 记录准确率并调优误报（如实记录抽查命中数）。

---

## 12. 用户已拍板的决定（2026-12-26）

1. **开始实现**：按规划从 M1 开始实现，逐里程碑交付并自验；M1 只把已完成的工具暴露进 `tools/list`，不把未实现的占位工具暴露给调用方。
2. **MCP 协议层选型（用户指定）**：使用官方 **`@modelcontextprotocol/sdk`**（`Server` + `StdioServerTransport`，低层 `setRequestHandler` 搭配显式 JSON Schema 输入定义，入参校验仍走我们自己的 `src/domain/schema.mjs` 以返回中文人话 `isError`）。解析库仍用 `typescript@5.9.3` 与 `@lezer/rust`。stdio 下由官方 `StdioServerTransport` 负责消息帧，业务代码严禁向 `process.stdout` 直接写日志。
3. **`audit_project` 默认模式（用户选定）**：默认 `mode: "fast"`（含无头样例测试矩阵），允许显式传 `mode: "static"` 走秒级纯静态。因此 `audit_project` 直到 M3 把 `fast` 模式做完整后才在 `tools/list` 上线（M1 先在底层把原生 CLI runner 与适配器写好并测过）。
4. **严格度默认值**：`auto` 的 `must` 违规报 `error`（CLI 退出码 1）；`proxy` 启发式默认单独标注不阻断 CI；未覆盖/人工项显式列出。可用 `strictProxy` / `strictNaming` 升级。
5. **规则快照更新方式**：规则与指南快照随包锁定版本（附源 URL 与 SHA-256），另附手动 `npm run sync-guides` 脚本（M6 提供），不在 MCP 运行时自动联网改规则。


---

## 附录：已交付实施状态与验证记录（2026-12-26 更新）

按用户拍板的三项决定（从 M1 开始实现；MCP 用官方 `@modelcontextprotocol/sdk`；`audit_project` 默认 `fast`），M1–M5 主体已完成并在本机 `nsh 0.11.0` 上实测通过：

| 里程碑 | 交付内容 | 状态 |
|---|---|---|
| M1 底座与原生门禁 | 官方 SDK `Server` + `StdioServerTransport`；`list_rules`、`guide_lookup`、`guide_checklist`（5 类，严格按原文 15 组完成检查 / 11 项无障碍 / 11 项实现检查）、`get_standard`、`audit_native_gates`（隔离 `-o` 的 `nsh build`）；CLI 对应子命令 | 已完成并测试 |
| M2 静态 AST 与开发期预检 | `typescript@5.9.3` TSX AST + `@lezer/rust` Rust AST + 模块依赖图/循环检测；39 个静态检测器（每条有正例零误报 + 反例行号精确命中测试）；52 段官方指南代码块黄金测试 `auto` 0 误报；`guide_check_code` 上线 | 已完成并测试 |
| M3 运行时样例测试与项目审计 | `nsh test --trace` 共享 fd 合并流保持交错顺序解析器与活树重建；应用入口 7 个默认场景 + 场景 DSL 白名单步骤与断言；`ui/` 组件自动样本 props 合成与样例 gallery；`audit_project`（默认 `fast`）上线，带按真实快照评估次数判定的 `coverage` 与 15 组 `autoStatus`/`pending-human` 分离 | 已完成并测试 |
| M4 样例测试导出与单组件审计 | 共用 `probe-evaluator`；`audit_component_samples`（返回测试源码、`propsVariants` 覆盖）与 `audit_emit_tests`（默认拒绝覆盖同名文件，导出后用纯 `nsh test` 命令实测通过）上线 | 已完成并测试 |
| M5 任务级开发指导 | `guide_advise`：must 种子规则保底 + 项目画像（theme token 与 ui variant/size）+ 9 类动效模板 + 起步骨架（骨架自身已通过 must auto 静态检查）+ maxChars 预算绝不裁 must | 已完成并测试 |
| M6 部分项 | 已完成：DSH bundle（`dsh-bundle/`，启动脚本实测拉起）、CLI 完整子命令、README、`sync:guides` 手动离线/在线同步脚本。**尚未做（后续可选增强）**：`--target macos --headless` 离屏截图作为 `audit_project` 默认内置阶段（调研期已验证可行，1.3s/次）；把剩余 `implemented: false` 的规则逐步实现为执行器 | 部分完成 |

验证数据（本机实测）：
- `npm test`（含 `--test-force-exit`）：**137 个测试通过，0 失败，Node 运行时警告 0**，总耗时约 2.6 秒。
- 单次 `audit_project`（默认 `fast`，含原生 check/build + 静态 + 7 个应用场景 + ui 样例矩阵在真实无头引擎 `--trace` 下执行）在测试样例工程上实测约 **0.4–1 秒**。
- 真实 MCP stdio 客户端（官方 `Client`）已把 10 个工具各调用成功一遍；`dsh-bundle/bin/start-mcp.sh` 从 `/tmp` 目录拉起也通过协议握手。


## 追加实施记录：144 条规则执行器全量补齐（不含截图审计）

- 规则台账 **144/144 全部注册真实执行器**（`list_rules` 的 `implemented` 全为 `true`，`tests/unit/executor-manifest.test.mjs` 校验注册集合与台账完全相等，并逐条检查映射的测试文件真实存在且含该规则断言）。
- 新增静态检测器把 `STATIC_DETECTORS` 扩到 **96 个**；运行期规则执行器扩到 **38 个**（`evaluateProbeRun` 统一计数），另有 `nsh compat check`、TUI `nsh test --target tui` 单元格探针、3 个人工规则测量取证执行器（`manual-review`）与报告诚实自检器。
- 新增受控组件回调次数与重入环探针（`src/probes/feedback-loop-probe.mjs`）、5 种动作探针场景 DSL（`probeList`/`probeOverlay`/`probeSelection`/`probeLink`/`probeWorkBudget`），以及 `policy.alignSelectors` 与 `checkTui` 参数。
- 覆盖合并抽成纯函数 `src/services/coverage-merger.mjs`，统一处理多阶段违规优先、proxy 永不标机器 `passed`、manual 永不标 `passed`、notCovered 必有 `reason`；每次 `audit_project` 报告跑 `evaluateReportHonesty` 自检。
- 验证：`npm test`（`--test-force-exit`）**300 个测试全部通过，0 失败，Node 运行时警告 0**，总耗时约 16 秒；52 段官方代码块 `auto` 零误报保持通过；未改动的 `nsh init` 默认模板上所有新增 `auto` 规则零误报（实测记录见 `tests/integration/new-executors-live.test.mjs`）。
