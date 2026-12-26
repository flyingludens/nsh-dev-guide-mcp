> **历史文档说明**：本文为项目调研期记录（含当时的本机探测环境与他人本地项目参考）。其中路径均已脱敏为占位符；最终规则数（144 条）、测试数与工具接口请以根目录 [README.md](../../README.md) 与 [规则台账](../rules-catalog.json) 为准。

# NSH 设计与编码指南 MCP（开发指导 + 脚本审计）调研报告

- 调研日期：2026-12-26
- 指南来源（中文主依据，英文版交叉核对）：
  - [设计指南](https://nsh.dev/zh-CN/docs/design-guides/) → Markdown 原文 `https://nsh.dev/zh-CN/docs/design-guides.md`
  - [编码指南](https://nsh.dev/zh-CN/docs/coding-guides/) → Markdown 原文 `https://nsh.dev/zh-CN/docs/coding-guides.md`
- 本机 NSH 环境：`nsh 0.11.0 (02c8f4f)`（位于 `~/.local/bin/nsh` → `~/.nsh/bin/nsh`），Node `v24.16.0`，**未安装 `cargo`/`rustc`**。
- 本报告全部运行时结论都在本机用真实 `nsh` 命令跑过验证。原始探针工程保留在 `.research/probe-fixture/`，trace 日志与截图证据保存在 `.research/evidence/`。

---

## 1. 结论先行

**做这件事值得，而且「脚本 + 样例测试」路线在 NSH 上完全走得通，技术地基比预期好得多。**

1. **纯提示词层 NSH 官方已经做了，而且免费。** 官方提供两个 skill（`npx skills add longbridge/nsh`：`nsh` 与 `nsh-design-guides`）和远程 MCP（`https://mcp.nsh.dev`，只有 `docs` 与 `preview` 两个工具）。它们把两份指南交给模型读，并能在网页预览里跑单文件界面，但**都不能对本地已有项目做确定性的设计/编码合规审计**。
2. **NSH 自带的检查工具各管一段，且存在官方自己承认的漏检区。** 实测 `nsh check`（0.15 秒）和 `nsh build` 都不能抓出的问题包括：函数体内 `const { title } = props` 解构快照、行函数内创建 `signal`、列表行开头把 `item()` 拷成局部常量、`items().push(x); items.set(items())` 同引用更新、原始色值 `#hex` 与色板类（`bg-[#123456]` 作为合法 Tailwind 任意值类不会报 unknown class）、用 `View+onPress` 手搭控件、没写样式的 `Switch`。
3. **`nsh/test` 的无头测试引擎就是现成的 UI 审计运行时。** 文档明确写 `app.layoutTree()`「用于 UI lint 等布局检查」。本机实测它能在 **0.2 秒左右**打开一个应用，返回精确布局框、文字解析样式、无障碍树、主题 token 表和跨机器确定的工作量计数（`workCounts`）。
4. **我们把关键硬规则都在本机真机跑通了探针验证，而不是只读 API 文档。** 例如：无样式的 `Switch` 在 trace 里暴露 `h: 0`；裸 `<View onPress>` 完全不出现在无障碍树但 trace 里有按压 `EventMask`；固定高 32pt 按钮在 `fontScale: 1.5` 下内部文字框变成 90pt 高溢出（且 `clipped` 为 `false`）；Tab 焦点环的有无能从 trace `ViewStyle.outline.width` 批次精确判定；`glassEffect` 嵌套可直接沿 trace 树查 `glass_effect` 字段。
5. **有些「只能靠眼睛看」的项有确定性替代手段，也有少数确实只能人工判断。** 本机实测 `nsh test --target macos --headless` 在 1.3 秒内完成离屏真实 AppKit 渲染并输出 PNG 截图（屏幕上不弹窗、不抢焦点），可做 hover 前后像素变化对比并给人工留存截图。按下（`active:`）状态在纯无头 trace 里不发出状态批次，我们不硬编「已测按下视觉」的谎言：静态查 `active:`/`activeStyle` 必配 + 组件契约样例测试，把剩余视觉项如实标为 `proxy` 或 `manual`。

---

## 2. 两份指南的内容结构与规范口径

### 2.1 篇幅与版本关系

| 文件 | 中文行数 / 字节 | 英文行数 / 字节 | 本地缓存（`.research/raw/`） |
|---|---|---|---|
| 设计指南 | 1,400 行 / 124,432 B | 2,037 行 / 134,896 B | `zh-CN__docs__design-guides.md` / `docs__design-guides.md` |
| 编码指南 | 1,125 行 / 65,829 B | 1,306 行 / 70,746 B | `zh-CN__docs__coding-guides.md` / `docs__coding-guides.md` |

两份指南都是**单页长文 + 章节锚点**，不是多页子文档。英文行数多主要是英文代码块换行与排版差异；官方仓库 `longbridge/nsh` 有专门测试 `website/tests/skills.test.ts` 强制 skill 内的参考文件与 `website/docs/*.md` 逐字相等。因此中文 `.md` 作为主依据足够，行号引用也统一用中文文件行号。

### 2.2 规范级别以指南自己的定义为准

两份指南开头都明确定义了规范词（设计行 12、编码行 12）：

- **必须**：正确性、生命周期或生态约束（设计另把无障碍与键盘、动效清单标为「硬性要求」「必做」「阻断项」）。
- **应该**：默认选择 / 默认架构，偏离时需要明确理由。
- **可以**：可选方法。

规则台账据此用 `must` / `should` / `may` 三档 `level`，不自己发明另一套语义。同时单独设一个 `mode` 字段表示「工具自动化到什么程度」（见 §6），把「指南说得多硬」和「机器能不能判准」解耦。

### 2.3 章节地图（检索与路由的依据）

**设计指南（87 条规则覆盖）：**

| 行号范围 | 二级章节 | 核心可判内容 |
|---|---|---|
| 16–28 | 设计主张 | 8 条总纲（清晰优先、先组合后发明、先 token 后数值、平台约定、状态可见、几何表达包含、反馈真实、无障碍键盘硬性） |
| 29–109 | 先建立自己的设计系统 / `ui` 层 / 对应 base 元素 / 目标平台 | `ui/` 或 `src/ui/` 目录；`variant`/`size` 有限 API 拒颜色圆角字体 prop；`ui` 控件与 `nsh/base` 元素一一对应表（行 62–73）；Icon 图标组件与文字符号禁令；桌面/移动/TUI 三类尺寸输入标准 |
| 110–155 | Shadcn 借鉴 / 从用户任务开始 | 网页习惯纠偏表（行 124–136：手形光标、Link 样式执行命令、hover-only 工具栏等）；任务与 7 种内容状态 |
| 156–377 | 视觉语言 | 层级与少强调；颜色语义 token 与裸色/色板禁令；圆角有限尺度、同心公式 `inner ≈ max(0, outer − inset)`、裁剪表面；间距尺度（约 2/4/8/12/16/24/32）与空间语法 6 条；对齐轴/列几何/rendered-pixel 不变量（行 293）；密度（iOS 44 / Android 48 触摸目标）；文字缩放与基准字号；表面阴影层级；半透明必带模糊与窗口材质；`fadingEdgeLength`（约 12pt）与禁 `maskImage`；字体与图标 |
| 378–528 | 布局模式 / 可调整窗口 / 表单与设置 | 框架选型、`flex-1` 与 `min-w-0/min-h-0`、桌面自绘隐藏标题栏与 `titleBar()`；窗口变窄优先级；字段 label/help/error、Checkbox `indeterminate`、键盘避让、防重复提交 |
| 529–606 | 组件与组合 / 组件标准 | 变体语义（primary 给默认提交、destructive 只给破坏提交）；一个 `size` 决定全部几何（按钮 20/24/32、行 26/30/32/40 起点）；图标按钮正方形；两个圆角 token；变体状态 token；共享弹层样式；焦点环画在边框外 |
| 607–838 | 交互状态 / 指针 / 命令入口 / 桌面菜单 / 按钮 vs 链接 / 反馈浮层 | 9 个状态表；选中持久且暴露 AX、禁左侧竖条；默认指针 vs link 手形；命令入口可见与 ContextMenu 非唯一入口；Submenu 级联；`Menu.setApplicationMenu` 完整菜单与 `keymap` 同步；`link` 只给外部 URL/Email（行 799）；浮层选型、最小 surface、Escape/返回关闭与焦点回归 |
| 839–990 | 动效 | 变化→工具选型表（行 845–855）；**动效清单必做**（9 类变化、工具/token、减少动态行为、非全淡入）；动效 token（instant 120 / fast 180 / base 240 / slow 360 / slower 500ms）与 <300ms/<200ms 参考；按下 0.97/0.95；弹层从触发器长出、选中背景滑动、波浪入场前 10–12 行；手势 velocity 与临界阻尼；Shader 规则；`motion-reduce` |
| 991–1091 | 声音 / 数据密集 / 界面用词 | 声音克制（不在 hover/每按键/每 token 播）；表格/列表域 ID 选择与空状态；上下文承担上下文、分别写作、按钮与确认框推荐/弱词表（行 1062–1067）、sentence case、全大写禁区、句号与 `…` |
| 1092–1254 | i18n 与平台适配 / Liquid Glass 与 macOS | NavPage 同时给 `title`+`header`；env 安全区/键盘；跨平台玻璃材质表（行 1134–1143）与回退陷阱（macOS 14–15 需 `behindWindow`、26+ 必须留空 `macos.backdrop`、iOS 26 裸玻璃三件套、Linux/Android<31 不透明）；单层玻璃不嵌套；交互玻璃不被不透明填充闷死；`continuous` 圆角曲线；`controlsOffset`、Dock `reopen` 聚焦 |
| 1255–1399 | AI 规则 / 无障碍硬性 / 无障碍清单 / 完成清单 / 设计评审 | 不发明 API；键盘与无障碍 7 条硬性 + 11 项清单；**完成检查清单 15 个分组**（行 1295–1386）及「没检查的组不算通过」（行 1293–1294）；设计评审 8 问 |

**编码指南（55 条规则覆盖）：**

| 行号范围 | 二级章节 | 核心可判内容 |
|---|---|---|
| 15–143 | 先建立基础 / 架构总览 / 文件布局 | 开发顺序；`store.ts` signal 私有只导出函数（行 90–105）；依赖方向 `App.tsx → pages/ → store.ts/components/`（行 135–141） |
| 144–280 | 初始化与根 / 只运行一次 / 组成单元 | 单次 `mount(App)`；函数体 vs 绑定 vs `computed` vs `effect` vs `<Each>` 行 vs `<List>` cell 执行时机表（行 187–194）；context 读取位置（行 204）；普通函数 vs 组件边界（行 209–267） |
| 281–527 | 状态所有权 / SharedString / 反馈环 / 稳定标识 | Rust `SharedString`（`Prop<SharedString>`）；受控单一真相；`cleanup` 与归属者（行 477–485 事件回调里建 `effect` 无归属永不释放！）；禁无条件自写与 signal 复制 effect；同步外部值不回传用户回调；key 用领域 id 不用 index/随机（行 500–504） |
| 528–648 | 渲染组合 / 行为表现边界 / 主题样式 / 字号缩放 | 声明式组件体；渲染函数无副作用（行 564）；分支用 `when`/`<If>`；Base 拥有行为不选产品外观；状态样式用 `active:`/`hover:`/`focus-visible:`；`focus-visible` vs `focus`；文字随 `fontScale()` 缩放、容器给 min-h 而非固定高；字面量评审例外 |
| 649–790 | 事件焦点 / 异步 / 布局测量滚动 | `onPress` vs touch；命令建模一次；link 只外部；决定是同步 prop（`popOnBack` 等，行 687–690）；焦点管理；异步从事件/effect/resource 启动且用 `info.signal`；resource 状态与错误上屏；Flex 默认方向注意（NSH 默认纵向、`flex` 类为横向，layout.md 补充默认 flexShrink 为 0）；测量是深层工具；单滚动归属者与 `contentClass` 内边距 |
| 790–890 | 列表大数据 / 公共 API / 平台能力 | cell 复用两条「必须」（行 807–808）；不可变更新与 `estimatedItemSize`；props 默认值与文档注释（行 848）；API 演进只放宽 7 条（行 856–863）+ Rust 公开字段 `pub struct` 必须 `#[non_exhaustive]` 和 `Default`（行 866）；平台 props 对象与 `default` 分支；`capabilities` 与 `ERR_ACCESS_DENIED` |
| 890–991 | 命名与词汇 | `*Props`/`*Event`/`<Control>State`/`on<Value>Change({...})` 命名表（行 905–929）；props 不用 `is` 前缀（行 931）；`can` 改 `is<Adj>`/`has<Noun>`；外层上下文不重复（`dialogBackdropClass` 反例）；领域词辨析；事件单对象载荷、现在时、`Start/End`、`Enter/Move/Leave` |
| 992–1125 | 测试策略 / 性能 / 失败模式 / 代理规则 / 上游缺陷 / 检查表 | 4 层测试金字塔；按角色名称查视图；禁只调内部函数（行 1059）；性能 8 条（行 1032–1040）；14 条常见失败模式（行 1044–1059）；代理 6 问（行 1066–1073）；**NSH 自身出错时向上游修复而非藏绕过**（行 1078–1106，推送前须用户同意）；实现检查表 11 项 |

### 2.4 指南内部的张力与通用性原则（直接决定误报率）

通读全文后发现几处必须提前处理的细节，否则审计工具会跟指南自己对打：

1. **「检查的是一致性，不是特定数值」。** 设计行 1293 明确写：完成检查清单「检查的是与应用自身设计系统（token、尺寸、圆角和动效）的一致性，而不是特定数值」；行 596 也说组件标准数值「是还没有自己风格的应用的起点」。因此引擎要做的是**尺度成员校验 + 关系不变量（同心、单调、同组等高、边缘像素相等）+ 项目自身 token 集合**，而不是写死「圆角必须等于 6」。设计行 92 写桌面高 24–32，行 598 又写 xs=20 起点——这类只能以「同组一致性」硬判、绝对数值宽判。
2. **功能代码写样式的宽窄张力。** 行 54 允许功能代码「使用 `ui` 组件和布局原语…配合间距 class 和文字 token」；完成清单行 1346 简写成「不写颜色、圆角、padding 或字号」。按更具体的行 54 落地：允许容器间距类与 `<Text>` 的 `text-foreground`/`text-muted-foreground`，拦向 `ui` 控件传视觉覆盖、裸 `bg-*`/`rounded-*` 自造控件外观。
3. **指南自己的示例也会触发字面正则。** 这些官方片段已在我们的规则豁免中处理：
   - 行 705 / 733：`backdropClass="bg-black/50"` 用了调色板黑色 → 黑色半透明遮罩豁免。
   - 行 464/468：Stepper 按钮里用 `−`/`+` 文本字符；行 485：Checkbox indicator 里用 `✓`/`–` → 文本图标禁令豁免 stepper 运算符与勾选标记，主要查下拉箭头 `▾`、关闭叉 `✕`、菜单 `☰`、emoji 等装饰图标。
   - 行 460：按钮按下用 `active:opacity-60` → 按下反馈接受缩放、加深底色或 opacity 变化任一，不只认 `scale`。
   - 行 830（Rust）：List 行函数里用了 `computed(...)` → 「绑定/行内禁创建」只针对 `signal`、`effect`、按键绑定，**不能禁 `computed`**。
4. **文档旧表已过时，规则必须按当前运行时实测。** 官方 `skills/nsh/references/tsx.md` 的「Who reports what」表写于 `nsh 0.4.0`，说 `<View>{count()}</View>` 和 `<Button>Save</Button>` 没人报或只运行期警告。我们在本机 `nsh 0.11.0` 实测：
   - `<View>{count()}</View>`：运行期 stderr 已经输出 `warn a string in a <View> is not shown: text shows in a <Text>`，且 `<View>` 里没有对应 Text mount item（见 `.research/evidence/bare-trace.txt`）。
   - `<Button>Save</Button>`：字符串 "Save" 已经出现在 `app.texts()` 里，能正常显示。
   - 结论：**MCP 必须把规则判定基准跟项目本地安装的 `nsh --version` 与 `.nsh/types` 绑定**，而不是把某个版本文档的附表当真理。

---

## 3. 官方生态与本机工具链实测

### 3.1 官方已有的三个供给（我们不重复造）

| 供给 | 实测/抓取情况 | 能做什么 | 做不到什么（我们的空间） |
|---|---|---|---|
| 官方 skills（`skills/nsh` 与 `skills/nsh-design-guides`） | 已抓取 `SKILL.md`（436 行 / 72 行）与 `tsx.md` 到 `.research/official-skill/` | 把两份指南原封不动塞给 agent，给架构/响应式食谱与「非协商项」提示词 | 纯文字约束；靠模型自觉读完上千行指南；不知道当前项目 `ui` 里已有哪些 variant/size；官方测试只校验拷贝一致性和链接有效，不校验代码合规 |
| 官方远程 MCP `https://mcp.nsh.dev` | 实测 `tools/list`（无需认证） | 只有 `docs`（按 topic/section 查 NSH 文档）和 `preview`（交一份项目在聊天里出 Web 预览）两个工具 | `preview` 是 Web 后端、单文件、无网络、无 npm，在浏览器里跑；不读本机项目文件、不跑原生 QuickJS/无头引擎测试、不按设计/编码指南出审计报告 |
| `nsh` CLI 自带检查 | 本机 `nsh 0.11.0` 逐项实测 | 类型检查、部分源码检查、打包错误与 bundler 警告、无头测试、离屏截图、nshm API 兼容 | 指南里大量设计/架构/交互/视觉约束不在 CLI 检查范围 |

结论：新 MCP 的定位应该是 **「项目感知的开发指导员 + 把指南跑成代码和样例测试的本地审计器」**，与官方 `docs`/`preview` MCP 和官方 skills 互补。查元素 props 细节时优先读项目本地 `.nsh/types`（它跟项目锁定 NSH 版本严格一致，且离线）。

### 3.2 `nsh` CLI 实测能力与边界

| 命令 | 本机实测耗时（最小工程） | 输出格式（实测） | 抓到的问题 | 抓不到 / 注意点 |
|---|---|---|---|---|
| `nsh init <dir> --template ts` | 秒级 | 生成 `nsh.json`、`App.tsx`、`App.test.tsx`、`tsconfig.json`、`.gitignore`（含 `.nsh/`） | 脚手架 | `nsh.json` 初始无 `entry` 键（默认旁边 `App.tsx`） |
| `nsh check --format json` | **约 0.15s** | stdout 纯 JSON：`{version:1, ok, root, errors, warnings, diagnostics:[{code,severity,source,file,line,column,message}]}` | `TS*` 类型与 prop 错误；`nsh-unknown-class`（静态 `class`/`classList` 键）、`nsh-invalid-shader`、`nsh-locale`（语言缺键与 `%{name}` 不一致）、`nsh-fs-root`、`nsh-tsconfig`、`nsh-nshm-requirement`、manifest 字段警告码 | **不打包！** 实测 `Bad.tsx` 里 `<View>` 裸写 `loose text` 且解构 props，`nsh check Bad.tsx` 返回 `errors:0, warnings:1`（只报了未知类）；未接入入口的不可达文件 bundler 看不到；有 warning 时退出码仍为 0，必须读 JSON |
| `nsh build [entry] -o <dir>` | 打包 `EntryBad.tsx` 仅 17ms | 人类可读文本到 stderr/stdout | `<View>loose text</View>` **编译错误**（`x text in <View> is not shown`，带源码框与行列号）；参数解构警告 `warn Bad.tsx:2:30: Destructured takes its props apart ...`；缺失资源、capabilities 拼写错误 | 只给 warn 不改退出码（需主动解析所有 `warn ` 行）；只覆盖入口依赖图可达文件；**必须传 `-o` 到临时目录，避免覆盖用户默认 `.nsh/out`** |
| `nsh test --reporter json` | **约 0.15–0.25s** | **stdout 是单个纯 JSON**（`ok`、`summary`、`files[].tests[].status/failure{message,location,code,stack,screen}`）；**stderr 放 `warn ...` 和 `console.log`**（实测分流干净） | 测试失败、应用抛异常、引擎 panic、运行期 NSH 警告（`warn a string in a <View> is not shown`、`warn unsupported style property 'bogusProp'`）、`potential infinite loop` | 不带 `--trace` 时无 mount item 详情；默认并行跑测试文件（`-j` 核数）；默认跳过 `.nsh` 隐藏目录（生成探针放里面正合适） |
| `nsh test <file> --trace` | 单文件约 0.25s | 文本流：`perf ...` 行 + `── <step>: N items` 批次 + mount item 行 | 全部挂载视图、树结构、父相对 Frame、完整 `ViewStyle`/`ViewProps`、`Events`、解析后主题 `Tokens`、transition 参数、耗时 | **与 `--reporter json` 参数冲突**，且 `--trace` 强制文件串行执行；需要深度样式采集时单独跑一轮，别和常规并行测试混一起 |
| `nsh test --target macos --headless` | **约 1.3s** | 与测试 reporter 相同；`await app.screenshot(path?)` 返回 `Uint8Array` PNG | **真实 AppKit 离屏渲染与 PNG 截图**（实测产出 35,339 字节 PNG），窗口不上屏 | 纯无头（不加 `--target`）**不绘制像素**，`app.screenshot()` 只在真实平台绘制；截图步骤会等动画静止（最多 2s），适合截稳态画面 |
| `nsh compat check --format json` | 未实测（需 Rust crate 与 `nsh-api/` 基线） | JSON | Rust nshm API 跨版本兼容 | 本机没有 cargo，项目无基线记录时不适用，标 `notApplicable`/`skipped` |

官方 `tsx.md` 表里明确标为 **Nothing**（官方工具链抓不到）的漏检项，是我们静态 AST + 样例测试的主攻方向：

- `const { title } = props`（函数体内解构）、`const v = count()`（函数体快照）：官方表行 687 标 Nothing。
- `items().push(x); items.set(items())`（原地改后 set 同引用）：行 688 标 Nothing。
- `effect(() => b.set(a()))`（signal 复制 effect 多跑一次）：行 689 标 Nothing。
- `cond() && <A />`、`.map(...)` 代替 `<If>`/`<Each>` 重建丢状态：行 690 标 Nothing。
- `List` 行里 `signal` 或 `const t = row().title` 快照：行 691 标 Nothing（cell 复用后串数据）。
- 手搭 `View` 下拉、原始 `#hex` / `bg-[#123456]`、`Switch` 无 track/thumb 样式：行 692–694 标 Nothing。

### 3.3 `.nsh/types` 里的 API 真相（防止审计工具自己发明 API）

我们直接对本机生成的 `.nsh/types/nsh/*.d.ts` 做了 grep 核实，以下事实已写进规则台账：

- **`<If>` 和 `<Each>` 是全局组件，不用 import！** 声明在 `globals.d.ts:42-62`（同名局部绑定会覆盖它们）。`<If>` 的 props 是 `when` / `else?` / `children`（children 函数拿 `() => NonNullable<T>` 访问器）；`<Each>` 的 props 是 `of` / `key?` / `children(item, index)`，其中 **`children` 的 `item` 和 `index` 都是函数（写 `item()`），而 `key` 回调的 `item` 是普通值（写 `(p) => p.id`）**。
  - `Each.key` 类型是 `"index" | ((item: T, index: number) => unknown)`：省略时默认按 item 引用/值；`key="index"` 是 `.d.ts` 明确写出的合法模式（用于原地修改的字符串流），所以对可重排领域对象数据禁 index key，对纯字符串原地流不乱报。
- **`List` 的 `keyExtractor` 可选且有多级回退。** `types.d.ts:706` 注释：优先 `keyExtractor`，其次 item 的 `key` 或 `id`，最后才用 index。因此只有元素类型既没有 `id` 也没有 `key` 时才需要提示补 `keyExtractor`。`estimatedItemSize` 默认 `50`（`types.d.ts:1302` 附近）。`contentClass`/`contentStyle` 在 `types.d.ts:169-172`。
- **context 的读取是调用 Context 函数本身。** `index.d.ts:695` `context(defaultValue)` 创建 `Context<T>`，`Context<T> extends Accessor<T>`（行 61–64），注释原话 ``Theme()`` reads the nearest one`；提供值用 `<Ctx.Provider value={...}>`。
- **`tooltip` prop 是 `JSX.Element`**（`types.d.ts:1044`），不是字符串；此外还有 `nsh/base` 的 `<Tooltip>` 组件。
- **已核实存在的关键 props**：`accessibilityLabel`、`accessibilityElementsHidden`、`fadingEdgeLength`（`number | {start?, end?}`）、`maxLength`、`contentBackground`、`popOnBack`、`closeOnEscape`、`paused`、`trackClass`、`thumbClass`、`indicatorClass`、`popupClass`。
- **标题栏 API**：`titleBar()` 从 `nsh/desktop` 导出（`desktop.d.ts:758`），`TitleBarOptions` 含 `style`/`height`/`controlsOffset`/`controls`。

---

## 4. 运行时探针真机实测记录（可行性与踩坑证据）

### 4.1 `nsh/test` 可用探针接口实测表

| API（本机运行验证过） | 返回内容与单位 | 对审计的价值与边界 |
|---|---|---|
| `app.layout(selector)` | `{x,y,width,height,hidden,clipped}`（pt，根坐标） | 支持 `view:<原生id>` 选择器（实测 `app.layout("view:2")` 成功）；**忽略 transform**；零面积或被遮挡元素匹配不到返回 `null`（选择器只匹配用户可见视图） |
| `app.layoutTree()` | 递归树 `{type,testID?,frame,hidden,clipped,children}` | 文档明确「用于 UI lint」；包含无 `testID` 的视图；可拿全部子元素框做重叠/对齐/包含计算，但节点本身不带可直接反查样式的句柄，需结合 trace 的 `Insert` 树 |
| `app.viewStyle(selector)` | `{backgroundColor?:"#rrggbbaa", opacity, effectiveOpacity, cornerRadii?, borderWidths?, borderColors?, boxShadow?}` | 支持 `view:<id>`；**返回应用设置的基态样式**：`hover:` 覆盖与动画中间帧读不到（文档说动画返回终值） |
| `app.spanStyle(selector)` | `{color:"#rrggbbaa", backgroundColor?, fontSize, fontWeight, lineHeight?, letterSpacing, fontFamily?, italic, ...}` | `fontSize` 和 `lineHeight` 已乘 `fontScale`（实测 `fontScale:1.5` 时 `14→21`、`lineHeight 20→30`）；选择器限制见踩坑 #3 |
| `app.accessibility(selector?)` | 树 `{role?,label?,name,disabled,selected,checked?,expanded?,pressed?,...}` | 只含带 `role` 或 `accessibilityLabel` 的节点：无 `role` 的 `<View onPress>` 不在树中；`name` 取 `accessibilityLabel` 或拼接内部文字（适合做名称检查） |
| `app.workCounts()` | `{ops, commits, mountItems, layouts, textMeasures}` | **跨机器、跨运行确定**（文档明确说断言用计数不用微秒），适合做 hover 零布局、局部更新范围有界等硬断言 |
| `app.audio()` | 播放/加载指令列表（`command:"play"`、`src`、`volume` 等） | 不碰扬声器就能测「hover/连续输入/流式更新时有没有乱播声音」与音量大小 |
| `app.openedUrls()` / `app.requests()` | 打开的 URL 列表 / 请求列表（method,url,headers,body） | 测 `role="link"` 按下后是否真的打开外部 URL（链接 vs 按钮语义）；测实际请求域名是否声明进 `capabilities` |
| `app.setViewport(w,h)` / `setColorScheme(s)` / `setKeyboardHeight(h)` / `setLocaleSettings(s)` | 动态改变运行环境 | 在同一个 app 实例里连续切窗口尺寸、深浅色、软键盘高度，省去反复 `open` 的开销 |
| `app.press` / `hover` / `keyboard.press` / `type` / `scroll` / `dragAndHold` | 失败抛带稳定 `code` 的错误 | `code` 枚举：`ERR_NSH_TEST_NOT_FOUND`、`ERR_NSH_TEST_DISABLED`、`ERR_NSH_TEST_COVERED`（被遮罩/下层控件盖住！）、`ETIMEDOUT`、`ERR_NSH_TEST_NO_BACK`、`ERR_NSH_TEST_UNSUPPORTED`；错误对象还会带 `screen` 文字现场 |

### 4.2 七条实测踩坑（每条都是真跑失败后总结的，已转化为设计约束）

1. **`layout()` 不含 transform。**
   用 `translate-x-0` → `translate-x-40` 配 `transition-transform` 测试，`layout().x` 一直不变（预期内，因为 `translate` 是视觉变换不改布局框）。改测 `margin-left` 等布局属性时能看到位移。**后果**：对齐/间距检查用 `layoutTree`/`layout()` 没问题，但不要把 `scale`/`translate` 当作改变 frame 的依据；缩放比例去 trace 的 `ViewStyle.transform` 里读。
2. **测试文件里的 `import` 不在被测应用的引擎里！**
   文档第 107 行说 `open` 在另一个全新引擎启动应用。我们在测试文件里 `import { setLocale } from "nsh/i18n"` 再调 `setLocale("ar")`，trace 的 `LayoutDirection` 仍是 `rtl:false`；`open({ locale: "ar-SA" })` 也只改 locale 字符串不翻转布局。
   **有效方案（已实测通过）**：在生成的**探针入口文件**（被 `open()` 加载进被测引擎执行的 `.tsx`）里把目标组件包进 `<View style={{ direction: "rtl" }} class="flex-1">`——同一个 badge 的 `x` 立刻从 `16` 变成 `296`（320pt 宽视口的最右侧）。同理，任何要注入应用内的东西（Context Provider、主题覆盖、sample props）都必须写进探针入口文件，不能靠测试文件顶层调用。
3. **`spanStyle` 的选择器有硬限制，且一个查询失败会炸掉整个 test。**
   实测 `app.spanStyle("id:label")`（`<Text testID="label">`）抛 `ERR_NSH_TEST_NOT_FOUND: no span matches 'id:label'`；`app.spanStyle("role:button")` 抛 `a span is named by id:<testID> or text:<text>`。而 `app.spanStyle("text:保存更改...")` 成功。
   **设计约束**：探针脚本里**所有查询都必须逐个 `try { ... } catch (e) { return { error: e.code } }` 包裹**，绝不让一个节点查询失败丢掉整组场景数据；文字样式优先通过 trace 的 `Text { id, text }` 拿到精确渲染字符串后用 `text:<text>` 查询（重复文本可用 `id:` 兜底或取首匹配，尺寸位置用 `view:<id>`）。
4. **trace 里的 `Frame` 是父相对坐标，`Color(u32)` 是 `0xRRGGBBAA`。**
   trace 里父框 `x:16,y:80` 的子文本 `Frame { id:14, x:12, y:4 }` 对应根坐标 `app.layout` 的 `x:28,y:84`（16+12、80+4）。`background_color: Color(387389439)` 换算成十六进制正好是 `0x171717FF`（白 `4294967295` = `0xFFFFFFFF`）。
   **附带大好处**：因为 trace 保留零面积节点的 `Frame`（未样式化 Switch 为 `w:358, h:0`），而 `app.layout(selector)` 会跳过零面积节点，所以查「没样式的部件/零尺寸控件」用 trace `Frame` 或 `app.layout("view:"+id)`，不要用普通文字选择器。
5. **`hover:` / `active:` 在纯无头下不通过核心 mount 批次下发，`viewStyle()` 也读不到；`app.touch` 不触发原生按压状态。**
   - `app.hover("id:b1")` 后 `viewStyle` 的 `backgroundColor` 没变，也没有新 mount 批次（因为 hover 状态样式在原生视图层本地解析）。
   - `app.touch` 发 `down` 时 trace 只有 `perf event Touch`，没有按压状态更新——文档行 424 写明 `app.touch` 是原始触摸，「原生按压…不接收这些触摸」。
   - `app.dragAndHold` 能按住，但只在 headless / Linux / Windows / iOS 可用（`--target macos` 下明确抛 `ERR_NSH_TEST_UNSUPPORTED`）。
   - **可行替代（已验证）**：Tab 键盘焦点环**会**发 `ViewStyle` 批次！实测按一次 Tab 后 `outline.width` 从 `0pt` 变成 `2pt`（对应 `focus-visible:outline-2`），第二次 Tab 移到一个没写 `focus-visible` 样式的按钮上时，旧视图 outline 归零而没有任何新视图获得 outline——**焦点环缺失可以被确定性抓出**。桌面 hover 视觉反馈则用 `--target macos --headless` 前后截图 PNG 字节对比（实测有效区分了有变化和无变化两次运行）+ `workCounts().layouts` 零增量证明不挤布局。
6. **默认主题里 `muted` 和 `accent` 是同一个颜色。**
   从 trace `Command ... Tokens(...)` 读到 `"muted": light l=0.9607843` 与 `"accent": light l=0.9607843` 完全一致。第一次测 `bg-muted hover:bg-accent` 时，连 macOS 离屏截图前后字节都一模一样（`hoverSame:true`）；换 `hover:bg-zinc-300` 后立刻 `hoverSame:false`。
   **启示**：「写了 `hover:` 类」不等于「用户看得见反馈」。我们可以结合 trace `Tokens` 色表解析 `bg-X` 与 `hover:bg-Y` 的实际 hex，自动抓出「hover token 撞色」这种静态类名检查永远漏掉的真实缺陷。
7. **测试 QuickJS 环境没有 Node `Buffer` 全局。**
   在测试文件里用 `Buffer.from(png)` 抛 `not a function`。纯 `Uint8Array` 循环比较字节即可，零环境依赖。

### 4.3 `--trace` 里能直接解析出的高价值字段（免 `testID` 的全树审计基础）

一次真实 trace 批次包含以下 mount item（证据在 `.research/evidence/poc-trace.txt` 等）：

- 结构与生命周期：`Create { id, kind }`、`Insert { parent, child, before }`、`Remove` / `Delete`、`LayoutDirection`。
- 几何：`Frame { id, x, y, w, h }`（父相对坐标）。
- 装饰 `ViewStyle`：`background_color: Color(u32)`、`border_radius`、`corner_radius { top_left.. }`、`continuous_corners`、`borders { widths, colors }`、`opacity`、`overflow_hidden`、`transform: [...]`、`elevation`、`effects`（backdrop blur）、`blend_mode`、`backdrop_material`、`glass_effect`、`glass_tint_color`、`glass_interactive`、`macos_backdrop`、`windows_backdrop`、`outline { width, color, offset }`、`cursor`、`transition: Some(Transition { duration: 150.0, easing: [0.4,0.0,0.2,1.0], ... })`。
- 行为与无障碍 `ViewProps`：`pointer_events`、`hit_slop`（四边点值！算有效触摸目标时用）、`accessibility { label, role, state { disabled, selected, checked, busy, ... } }`、`test_id`、`focusable`。
- 事件与状态：`Events { id, events: EventMask([...]) }`（纯按压 View 实测为 `EventMask([1, 0])`，Switch 为复合位掩码；实现时先标定 press 对应 bit）、`TrackStates`。
- 文本与主题：`Text { id, text: "...", content: WxH @ x,y }`、`Command { id, command: Tokens(Tokens { colors: {...light/dark Hsla...}, numbers: {"radius": 10.0, ...} }) }`（**完整主题色板和数值 token 直接到手**，可做运行时「颜色是否落在主题色板内」检查与对比度计算）。

用 trace 的 `Insert` 树 + `Frame` 根坐标累加（或 `app.layout("view:"+id)`），我们甚至不需要元素有 `testID` 就能对每个原生视图调 `app.viewStyle("view:"+id)`、`app.layout("view:"+id)` 并沿父链合成背景色算对比度。

### 4.4 对比度计算的工程细节（已验证数据结构支持）

指南要求浅色和深色下文字与有意义边界对比度达标（行 1271/1283，设计未指定死数值，实现时默认采用 WCAG AA 阈值作可配 policy：正文 ≥4.5、大字号 ≥3.0、有意义控件边界 ≥3.0，并在规则说明里注明这是工具采用的默认阈值）。

- 文字前景：`app.spanStyle('text:'+text).color` 得到 `#rrggbbaa`。
- 背景合成：沿 trace 父子链向上找非透明 `background_color`（`Color(u32)`），按 alpha 从下往上做 Porter-Duff source-over 合成（若有 `opacity`/`effectiveOpacity` 也乘进去）。
- 计算相对亮度（sRGB → 线性）得 `(L1+0.05)/(L2+0.05)`。
- 分别在 `colorScheme: "light"` 和 `"dark"` 以及自定义主题（`setTheme` 或项目主题）下运行。
- 渐变/图片/半透明材质背景（`glass_effect` 或 `effects` 非空且 wash 半透明）无法只靠纯色链算准 → 该节点对比度标 `needs-visual`（结合 `--headless` 真实截图取色或人工复核），不假装纯色算出来的数字绝对准确。

### 4.5 执行效率与可重复性

- 单文件最小 `nsh test` 热启动 **0.15–0.25 秒**，非 trace 测试按文件并行（机器核数）。
- 探针放在 `<应用目录>/.nsh/guide-audit/<runId>/`：
  - `.nsh/` 已被 `nsh init` 写进 `.gitignore`，`git status` 干净；
  - `nsh test` 默认忽略 `.nsh` 隐藏目录，不会污染用户跑 `nsh test`；
  - 打包器官方 `bundler_classes.rs` 注释也说明会跳过 `.nsh` 隐藏目录；
  - 跑完后在 `finally` 删除 `<runId>` 临时运行目录，同时把生成的测试源码副本、JSON 报告与截图留存在报告目录供用户审阅「工具到底执行了什么测试」。

---

## 5. 同类参考实现：`standards-audit-mcp`

本机会话里已经在运行的样式审计工具 `mcp__style__*`，源码在 `<local-standards-audit-project>`（`src/mcp-server.mjs` 等，零第三方运行时依赖，纯 `.mjs`）。我们调研了它的代码、测试与 DSH 打包：

**值得直接沿用的经验：**

1. **双入口（MCP stdio + CLI）**：`src/mcp-server.mjs` 供对话与 MCP 客户端调，`src/cli.mjs` 供脚本和 CI 调，有 error 时退出码 1。
2. **零依赖 stdio 协议层**：MCP stdio 就是换行分隔 JSON-RPC 2.0（不是 LSP 的 `Content-Length` 头）。它只实现 `initialize` / `notifications/initialized` / `ping` / `tools/list` / `tools/call`，串行处理消息保证响应顺序，异常捕获后返回 `isError: true` 与人话消息，所有启动日志写 stderr（stdout 只走协议）。这套代码在本会话里已被 `dsh-mcp-client` 稳定调用。
3. **`coverage` + `notApplied` 分离「没覆盖」与「合规」**：`README` 明确写「没覆盖不等于合规」。这正好对应 NSH 设计指南行 1294 的「没有检查的组不算通过」——我们会把这一原则做得更彻底（规则级状态 + 检查组级 `groupStatus`）。
4. **标准即数据 + 分层豁免**：`standard` 用 `{tokens, policy}` 表达；裸色值只在组件层报，token 定义层与 `var()` 兜底豁免；支持从项目自己的登记表/配置加载白名单；缺政策字段的规则进 `notApplied` 而不静默装死。
5. **DSH bundle 打包**：`dsh-bundle/` 含 `package.json`（声明 `dsh.bundle.patch`）、`cordis.patch.yml`（`@deepseek-ai/dsh-mcp-client` + `serverName` + `command` + `toolCallTimeoutMs` + `failOnStartupError: true`）、`bin/start-mcp.sh`、`locale/`、`icon.svg`、`docs/DETAIL.md`，可用 `plugin_manager` 的 `install_bundle` 一键装进 DSH。注意 `cordis.patch.yml` 里 command 需要绝对路径或安装时生成；我们的审计工具 `toolCallTimeoutMs` 应设到 `600000`（10 分钟），并设置 `startupTimeoutMs: 30000`。

**它的局限我们要避开：**

- 它的静态抽取主要靠手写文本/正则切 `<style>`、JSX `style={{}}`（`style-ir.mjs`），遇到嵌套括号、模板字符串嵌套 JSX、跨行三元表达式容易切错。NSH 这边 TSX 是核心输入，直接用 `typescript` 编译器 AST 拿精确节点和位置，远比正则切片稳。
- 它很多规则只有静态一层，「运行期才准的另一类」虽然 README 里点明了，但实际需要用户自己把页面跑成 web URL。NSH 自带无头引擎和 `nsh test`，我们能把运行时样例测试直接内置进工具，不用用户手动起服务。

---

## 6. 规则台账与自动化诚实分级

> 注：本节成稿时为 142 条；M3 实施时又基于真机 `--trace` 实测补充了 2 条运行时专属硬规则（`design/unstyled-base-parts` 部件未样式化检测、`design/text-contrast-minimum` 文字对比度），最终台账为 **144 条**（设计 89、编码 55；`must` 55、`should` 89；`auto` 101、`proxy` 40、`manual` 3）。下表为最新核对后的分布。

完整机器可读台账已输出到 [docs/rules-catalog.json](<../rules-catalog.json>)，已通过脚本校验：144 条 id 全局唯一、字段齐全、枚举合法、行号不超出对应指南 1,400 / 1,125 行范围，且 `provenance.json` 记录文件 SHA-256。

**总体分布：**

| 维度 | 分布 |
|---|---|
| 来源指南 | 设计 89 条，编码 55 条 |
| 指南规范级别 `level` | `must`（必须/硬性/阻断）55 条；`should`（应该/默认）89 条 |
| 自动化档位 `mode` | **`auto`（确定性脚本/样例测试可判）101 条**（设计 57 + 编码 44）；`proxy`（静态或半自动代理/启发式，结论标待确认）40 条；`manual`（纯人工判断，只供证据）3 条独立规则（另有更多 manual 子项挂在检查表条目下跟踪） |
| 默认严重度 `severity` | `error` 55、`warn` 80、`info` 9 |

已实现执行器的 52 条规则（其中 51 条 `auto`；`list_rules` 会逐条标 `implemented`）分布为：39 个静态 AST/manifest/doc 规则、4 组原生 CLI 门禁映射规则、9 个运行时样例/trace 规则（其中 1 条 `proxy` 见下）。全部 101 条 `auto` 规则的来源引擎类型分为三类：（有的规则组合两类）：

- **原生脚本输出映射**：`native-check`（2 条聚合规则映射 `nsh check` 的 7+ 种诊断码）、`native-build`（3 条：bundler 编译错误与 warn、`nsh test` 原生门禁、cargo/compat 条件门禁）、`runtime-warn`（1 条：引擎运行时警告 + AST 预定位）。
- **静态 AST / 配置 / 文档结构脚本**：`ast-tsx` 60 条、`ast-both` 20 条、`ast-rust` 5 条、`manifest` 8 条、`doc-check` 1 条（动效清单 Markdown 表格结构校验）。它们都在 Node 内以纯函数跑，单项目毫秒到一两秒出结果。
- **无头引擎样例测试与 trace 采集**：`probe-layout` 9、`probe-action` 13、`probe-ax` 3、`probe-trace` 8、`probe-style` 6，合计 **39 条运行时 `auto`/`proxy` 规则**（其中绝大多数为 `auto`）。

**三条诚实红线（写进规划约束）：**

1. `auto` 规则必须在测试里用「正例零误报 + 反例必命中」双向验证后才算实现完成。
2. `proxy` 规则产出的 finding 明确带 `mode: "proxy"` 与「代理判据说明」（比如「静态上没看到 focus 样式，请在真机确认」），默认不当作 `must` 硬失败阻断 CI（可在 `strictProxy` 下升级）。
3. `manual` 与未执行的探针**永远不算 pass**：`coverage` 给出 `violated` / `passed` / `skipped` / `not-applicable` / `proxy` / `manual` 状态及原因；完成检查清单 15 组同时给 `automatedStatus` 和严格的 `groupStatus`。

跨指南同问题去重：例如「颜色写死裸 hex」同时违反设计行 211 和编码行 30–34，「功能代码直接 import `nsh/base`」同时出现在两份指南。审计器按共享检测器组（`sharedGroup`）+ 文件位置合并成一条 finding，主 `ruleId` 选一个，`relatedRuleIds` 把两边出处都列上，不让用户看两遍同一句报错。

---

## 7. 依赖与打包形态调研

**建议方案：Node ESM `.mjs`（零构建步骤）+ 仅 2 个纯 JS 解析依赖 + 零依赖 stdio JSON-RPC 协议层。**

| 选型点 | 调研与实测结果 | 建议 |
|---|---|---|
| 源码语言与构建 | 同目录参考项目 `standards-audit-mcp` 用纯 `.mjs` + ESM，可直接 `node --check`、无需编译，DSH 的启动脚本直接 `exec node src/mcp-server.mjs` | 用 `.mjs`（ESM，Node ≥20），加 JSDoc 类型注释辅助阅读，不上 TS 编译流水线 |
| TSX 解析器 | `typescript` 在 npm 最新已到 7.x（TypeScript 7 为原生编译器路线，不保证老的 JS `ts.createSourceFile` 编程接口形态）。实测安装 **`typescript@5.9.3`** 精确可用 `ts.createSourceFile(..., ts.ScriptKind.TSX)`，import、BindingPattern、JSX 属性、行列位置全部准确 | 锁死 **`typescript@5.9.3`**（只用 `createSourceFile` 做纯语法解析，不跑类型检查；类型检查交给 `nsh check` 的 TS7） |
| Rust 解析器 | 本机无 cargo/rustc；`tree-sitter-rust` npm 包解压约 15MB 且常需 node-gyp 原生编译。实测 **`@lezer/rust@1.0.3`**（纯 JS 预生成语法表）2 秒装完（共 5 个小包），能把 `#[non_exhaustive]`、`pub` 字段可见性、builder 链式 `CallExpression`/`ArgList`、`ClosureExpression` vs `px(px(13.0))` 全部分出准确节点类型 | 用 `@lezer/rust`（自带 `@lezer/lr`/`@lezer/common`），零原生编译，跨 macOS/Linux/Windows |
| 官方 MCP SDK vs 自写 stdio | `@modelcontextprotocol/sdk` 依赖 express、hono、jose、cors、ajv 等 20+ 包（即便只用 stdio 也会装一整套）。而自写换行 JSON-RPC 已在 `standards-audit-mcp` 与当前 DSH 上稳定运行 | 用精简自研 stdio 传输层（参照已验证模式写我们自己的模块 + 完整测试覆盖），不引官方全家桶 SDK |
| 总体依赖成本 | 上面两个解析库加起来共 5 个纯 JS 包、无 postinstall 原生编译 | 离线/CI 友好，`npm install` 几秒完成 |

---

## 8. 调研阶段保留的材料（方便实施直接复用）

- `.research/raw/`：中英文设计/编码指南 `.md` 与 HTML，以及 `cli`、`testing-and-trace`、`tailwind`、`styling`、`layout`、`accessibility`、`animation`、`mcp` 等相关文档与 `.d.ts` 对应模块参考。
- `.research/evidence/`：
  - `poc-trace.txt`：含未命名 Switch（`h:0`）、假按钮（无 role 有 EventMask）、主题 `Tokens` 表。
  - `inter-trace.txt`：Tab 焦点环 `outline.width` 0→2→0 变化批次。
  - `bare-trace.txt`：`warn a string in a <View> is not shown`、`warn unsupported style property` 运行警告实录。
  - `hold-trace.txt`：`transition` 对象与 headless hold 行为实录。
  - `nsh-probe-shot.png`：`--target macos --headless` 离屏真实渲染截图样本（35,339 字节）。
  - `nsh-test-out.json` / `nsh-check-out.json`：原生 JSON 输出样例。
- `.research/probe-fixture/`：已装好 `.nsh/types`、带多个实测探针样例的最小 NSH 应用，可直接作为后续集成测试 fixture 的起点。
- `.research/official-skill/` 与 `.research/nsh-src/`：官方两个 `SKILL.md`、`tsx.md`、`tooling.md` 以及 `nsh-cli/src/check.rs` 等源码片段（核实了 JSON 诊断码与 bundler 警告产生位置）。
