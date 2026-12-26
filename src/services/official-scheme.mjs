import fs from 'node:fs'
import { NSH_DEFAULT_THEME_COLORS } from '../rules/manifest-project-rules.mjs'

const STARTER_KIT = JSON.parse(fs.readFileSync(new URL('../../standards/starter-kit-ts.json', import.meta.url), 'utf8'))

/**
 * 官方语言与模板方案（依据 `nsh init --help` 三种官方模板实测、官方项目结构文档与编码指南行 15-35/65-88）。
 */
export function buildLanguageDecision(preferredMode, targetPlatforms = []) {
  const tuiOnly = targetPlatforms.length > 0 && targetPlatforms.every((p) => p === 'tui')
  const recommended = preferredMode === 'rust' ? 'rust' : preferredMode === 'mixed' ? 'mixed' : 'ts'
  return {
    recommendedTemplate: recommended,
    defaultForNewApps: 'ts',
    plainRule: '新项目默认用 TypeScript + TSX（--template ts，App.tsx 跑在 QuickJS）写界面和页面，样式用 Tailwind v4 的 class 类名；需要原生平台 API、重计算或复用 Rust 库时再加 Rust 模块，而不是一开始全用 Rust。',
    templates: [
      {
        template: 'ts',
        command: 'nsh init <目录> --template ts --name <应用名>',
        entry: 'App.tsx（最后 mount(App)）',
        runsOn: 'QuickJS 解释器执行 TSX，原生渲染器/布局/列表/样式执行原生代码',
        whenToUse: '默认首选：绝大多数 NSH 应用的页面、导航、表单与 ui 风格组件层（官方 nsh init 非交互默认就是 ts）',
        tradeoffs: 'TSX 解释执行，组件体与回调本身要轻量（编码指南行 44-45），避免每次渲染做重计算；超大重计算放 Rust 或原生模块',
      },
      {
        template: 'mixed',
        command: 'nsh init <目录> --template mixed --name <应用名>',
        entry: 'App.tsx（TSX 界面）+ ext/<name>-native/（自带 nshm Rust crate）',
        runsOn: 'TSX 主界面 + Rust nshm 原生组件/模块/类',
        whenToUse: '已经明确需要自定义 Rust 原生模块（#[native_module] 导出组件给 TSX import）且希望界面主要用 TSX 时',
        tradeoffs: '需要本机 cargo/rustc 工具链；Rust crate 用 nsh.json 的 dependencies（path 依赖）管理',
      },
      {
        template: 'rust',
        command: 'nsh init <目录> --template rust --name <应用名>',
        entry: 'src/lib.rs 根组件（nsh.json 的 "root" 指定组件路径，"rust": "." 指定 crate）',
        runsOn: '纯 Rust，不运行 QuickJS',
        whenToUse: '明确要求纯 Rust 实现（无 QuickJS 运行时）的应用；或给已有 Rust crate 配 nsh.json root（或在纯 Rust crate 旁加 TSX 入口混用）',
        tradeoffs: '所有界面用 Rust builder 方法链（.bg(move || theme().primary)、.p_4()）与 Props/Event 宏编写',
      },
    ],
    appOwnRustCrateNote: 'TSX 应用也可以不建 ext/，而是在应用根放 Cargo.toml/src/lib.rs 并在 nsh.json 写 "rust": "."，用 #[native_module] 暴露给 TSX import（编码指南行 70/86-88）。只有 Rust 组件足够多或明确纯 Rust 时才选 rust 模板。',
    platformHint: tuiOnly
      ? '当前目标仅 TUI：组件与布局按字符格整数对齐，禁用圆角/阴影与小数间距，所有操作配键盘快捷键（设计指南行 102-106）。'
      : '跨平台 UI（TSX 或 Rust）共享同一套语义 token；桌面/指针端与移动触屏端用 platform.idiom / platform.desktop 调整密度与呈现，不各写一套组件（设计指南行 86-108）。',
  }
}

/** 官方编码方案：分层架构、项目结构、nsh.json 字段与状态组织。 */
export const OFFICIAL_CODING_SCHEME = {
  sourceLines: '编码 15-35、47-142、567-630；设计 29-85',
  architectureLayers: [
    { layer: 'app shell（应用外壳）', location: 'App.tsx（或纯 Rust nsh.json 的 root）', responsibility: '调用 mount、组合根视图与 NavStack 导航栈、持有 NavPage 导航外壳；不堆页面业务逻辑', canImport: ['nsh', 'nsh/base', 'pages/', 'ui/', 'store.ts'] },
    { layer: 'pages（页面内容）', location: 'pages/<Name>.tsx（编码行 73-76 约定目录）', responsibility: '一个页面模块一个文件：用 ui 样式控件 + nsh 的 View/Text/Scroll/List 布局原语 + store 的 signal/函数组合出页面内容与交互；由 App.tsx 放进 NavPage', canImport: ['nsh（View/Text/Scroll/List 等原语）', 'ui/', 'components/', 'store.ts'], mustNot: ['不直接 import nsh/base 控件（我们的 design/feature-compose-ui-only 会报错）', '不写颜色/圆角/字号等视觉样式', '不 import App.tsx 或其他页面的私有内部'] },
    { layer: 'components（跨页领域组件）', location: 'components/<Pattern>.tsx', responsibility: '多个页面共用的、带业务语义的组合模式（如 ProjectPicker、MessageItem），内部组合 ui/ 与布局原语', canImport: ['nsh', 'ui/', 'store.ts（只读导出函数）'] },
    { layer: 'store（共享状态）', location: 'store.ts', responsibility: 'signal 保持模块私有，只导出读 signal 的函数和修改它的函数；页面间共享状态只通过 store，互不写对方私有状态（编码行 84/90-91）', canImport: ['nsh（signal 等）'] },
    { layer: 'ui（应用风格组件层）', location: 'ui/ 或 src/ui/（每个组件或组件家族一个文件，如 ui/button.tsx）', responsibility: '在 nsh/base 之上封装产品视觉语言：只暴露 variant、size、状态、内容 slot 与事件；内部统一 hover/active/focus-visible/selected/checked/disabled 外观', canImport: ['nsh/base', 'nsh', 'ui/tokens、motion 等共享定义'] },
    { layer: 'nsh/base（无样式行为层）', location: 'import { ... } from "nsh/base"', responsibility: '官方可复用行为与必要内部结构：浮层定位、键盘导航、焦点管理、关闭、虚拟化、无障碍 role/state；本身没有品牌外观', note: '不是“只有一个空 View”，也不替应用决定颜色/变体（编码行 567-579）' },
    { layer: 'nsh（核心原语层）', location: 'import { View, Text, Scroll, List, ... } from "nsh"', responsibility: '原语、布局、Tailwind 样式类、响应式 signal、环境/主题 token() 等（对应 Rust 的 nsh-core）' },
  ],
  dependencyDirection: 'App.tsx ──▶ pages/ ──▶ store.ts；App.tsx/pages/ ──▶ components/、ui/ ──▶ nsh/base、nsh（依赖只向下，ui 不反向依赖 pages，通用组件不依赖具体页面，编码行 51/135-140）',
  directoryTreesVerifiedNote: '以下 TSX 目录为指南约定推荐布局；rustTemplateVerified 与 mixedTemplateVerified 的 nsh.json 字段和文件清单取自本机 `nsh init --template rust|mixed` 真实生成结果（生成过程不依赖 cargo）。',
  rustTemplateVerified: {
    realNshJsonFields: { rust: '.', root: 'App' },
    generatedFiles: ['.gitignore', 'Cargo.toml', 'src/lib.rs（根组件与 #[native_module] UI 集）', 'src/main.rs（cargo run 桌面后端入口）', 'App.test.tsx（纯 Rust 模板同样会生成 nsh/test 测试文件）', 'tsconfig.json', 'nsh.json'],
    directoryTreeRust: `my-rust-app/
├── nsh.json           # 真实生成含 "rust": ".", "root": "App"
├── Cargo.toml         # nsh-core、nsh-base 依赖（cargo check/test 用，需本机装 Rust 工具链）
├── src/
│   ├── lib.rs         # 根组件 App 与 #[native_module] 导出
│   └── main.rs        # cargo run 本机桌面后端入口
├── App.test.tsx       # 纯 Rust 应用也用 *.test.tsx 跑 nsh test 验证行为
└── .gitignore`,
  },
  mixedTemplateVerified: {
    realDependenciesField: { dependencies: { '<name>-native': { path: 'ext/<name>-native' } } },
    generatedFiles: ['App.tsx（TSX 入口）', 'App.test.tsx', 'ext/<name>-native/Cargo.toml', 'ext/<name>-native/src/lib.rs', 'nsh.json（通过 dependencies.path 引用扩展 crate）', 'tsconfig.json'],
  },
  directoryTreeTsx: `my-app/
├── nsh.json                 # 应用清单：name、id、theme（主题文件路径或内联对象）、window、capabilities、tailwind
├── theme.json               # 主题 token（shadcn 结构：cssVars.light / cssVars.dark），被 nsh.json 的 "theme" 引用
├── App.tsx                  # 入口：组合根视图、NavStack/NavPage 导航外壳并 mount(App)
├── App.test.tsx              # 入口旁测试（nsh test 直接跑；nsh test <目录> 时要求目录有 App.tsx，也可显式传文件路径）
├── DESIGN.md                # 设计标准 + 9 类动效清单（design/motion-inventory-required 检查）
├── tsconfig.json
├── store.ts                 # 可选：私有 signal + 导出读写函数
├── pages/                   # 页面内容组件（页面级文件，不写视觉颜色）
│   ├── HomePage.tsx
│   └── ComponentGalleryPage.tsx  # ui 组件总览 gallery 页（设计行 56 建议保留，浅/深色评审）
├── ui/                      # 或 src/ui/：基于 nsh/base 的应用自有风格组件（每组件/家族一个文件）
│   ├── button.tsx
│   ├── field.tsx
│   └── badge.tsx
├── components/              # 跨页面复用、带领域语义的组合组件
├── ext/                     # 可选：mixed 模板的应用自有 Rust nshm crate
├── assets/                  # 图片（logo@2x.png）、字体（.ttf）等资源，import 引用
└── locales/                 # 可选：i18n 翻译文件`,
  nshJsonGuide: {
    pathRule: 'nsh.json 所在目录就是应用根目录；entry（默认 App.tsx）、theme、icon、window 等相对路径都相对它解析（项目结构文档）。',
    keyFields: {
      theme: '主题文件相对路径（如 "theme.json"）或内联主题对象，格式为 { "cssVars": { "light": {...}, "dark": {...} } }，叠加在 NSH 默认 neutral 主题上',
      window: '桌面窗口启动设置，如 { "defaultSize": { "width": 1100, "height": 720 }, "titleBar": { "style": "hidden" }, "backdrop": "sidebar" }',
      tailwind: '扩展 Tailwind 刻度（spacing 步长默认 4 点、colors 调色板、fontSize、radius 等）；注意 Tailwind colors 优先级高于同名 theme token',
      rust: '应用 Rust crate 相对路径（如 "." 表示根 crate，TSX 按 #[native_module] 名导入），可写数组',
      entry: '可选自定义入口路径（默认 App.tsx；纯 Rust 应用用 "root" 指定根组件而不写 entry）',
      capabilities: '沙箱外资源权限（网络主机、状态栏等）；未声明的能力在运行时会拒绝',
    },
    minimalExample: {
      name: 'my-app',
      id: 'com.example.myapp',
      version: '1.0.0',
      build: 1,
      theme: 'theme.json',
      window: { defaultSize: { width: 1100, height: 720 } },
    },
  },
  newProjectSequence: [
    '1. 先明确目标平台类别（桌面/Web 指针紧凑、iOS/Android 触屏 ≥44/48pt、TUI 字符格键盘）与导航模型（侧栏/tab 还是移动端 NavStack）。',
    '2. 执行 nsh init <目录> --template ts --name <应用名> 生成骨架（需要自带 Rust 扩展 crate 时用 --template mixed；纯 Rust 用 --template rust）。',
    '3. 先配主题再写页面：在 nsh.json 加 "theme": "theme.json"，按下面 starterFiles 的 theme.json 定义浅色/深色语义 token、状态 token（如 primary-hover/primary-active）与 radius。',
    '4. 建 ui/ 核心组件集（Button、IconButton、Input/Field/Textarea、Checkbox、Switch、Select、Tabs、Menu、Dialog/Sheet、Badge、Card、Icon 等），每个基于对应的 nsh/base 元素封装，只暴露 variant/size/状态/slot，不接受颜色/圆角/padding prop。',
    '5. 建 ui 组件 Gallery 展示页（pages/ComponentGalleryPage.tsx），在浅色/深色主题下展示全部 variant/size/状态，先评审组件再铺页面。',
    '6. 写 store.ts（私有 signal + 导出函数）与 pages/ 页面内容组件；在 App.tsx 里用 NavStack + NavPage（title 与 header 都提供）组合导航外壳。',
    '7. 同步更新 App.test.tsx（nsh init 默认模板自带测试断言 "Tap"，替换了界面后不改它会让 nsh test 失败！），并在 DESIGN.md 填好动效清单。',
    '8. 开发循环验证：写代码时用 guide_check_code 毫秒预检；组件用 audit_component_samples 跑样本矩阵；阶段完成跑 nsh check --format json、nsh build 与 audit_project。',
  ],
}

/** 官方样式方案：样式机制、组件来源对照、token 与刻度、交互状态、平台密度。 */
export function buildOfficialStyleScheme() {
  const wrapPairingTable = [
    { ui: 'Button、IconButton', wrap: 'Button（nsh/base）', never: '可按下的 View 加一个 Text' },
    { ui: 'Select', wrap: 'Select（nsh/base）', never: '带列表的 Popover、列出值的 Menu（Select 弹层至少与触发器同宽；手机上是 sheet）' },
    { ui: 'Combobox', wrap: 'Combobox（nsh/base）', never: 'Input 加一个手动定位的列表' },
    { ui: 'Menu、右键菜单', wrap: 'Menu、嵌套项用 Submenu（nsh/base）', never: '原地展开嵌套项的行；把 MenuButton 当锚定下拉菜单（下拉用 Menu）' },
    { ui: 'Tabs、分段控件', wrap: 'Tabs / Tab、ToggleGroup（nsh/base）', never: '一排带选中标记的可按下 View' },
    { ui: 'Checkbox、Switch、Radio、Slider', wrap: '同名元素（nsh/base）', never: '画出来的方框或轨道加 onPress' },
    { ui: 'Dialog、AlertDialog、Sheet、Popover、Tooltip、HoverCard', wrap: '同名元素（nsh/base）', never: '绝对定位的 View 假装弹层（拿不到键盘/焦点/Escape 关闭）' },
    { ui: 'Toast', wrap: 'Toast（nsh/base）', never: '定时显示的浮层 View' },
    { ui: 'Input、Textarea、NumberInput、DatePicker', wrap: 'Input（multiline 做多行）、NumberInput、DatePicker（nsh/base）', never: '自己编辑文字的 Text' },
  ]

  // 组件来源速查：仅收录已从真实 .d.ts 导出声明核对过的名字
  const nshBaseExportsGrouped = {
    动作与开关: ['Button', 'Toggle', 'ToggleGroup', 'Link'],
    文本与数值输入: ['Input', 'NumberInput', 'OtpInput', 'ShortcutInput', 'ColorField', 'Editor', 'TextView', 'RichEditor'],
    选择控件: ['Select', 'Combobox', 'Checkbox', 'Switch', 'Radio', 'RadioGroup', 'Slider', 'ColorPicker', 'ColorSwatch'],
    导航与标签: ['NavPage', 'NavStack', 'Tabs', 'Tab', 'Pagination'],
    菜单: ['Menu', 'MenuItem', 'MenuSeparator', 'Submenu', 'MenuBar', 'MenuButton', 'ContextMenu'],
    浮层与提示: ['Popover', 'Tooltip', 'HoverCard', 'Dialog', 'AlertDialog', 'Sheet', 'Toast', 'ToastStack'],
    折叠分栏工具栏: ['Accordion', 'Collapsible', 'ResizablePanel', 'ResizablePanelGroup', 'SplitView', 'Toolbar', 'ToolbarGroup', 'ToolbarSeparator', 'TitleBar'],
    数据展示: ['Table', 'TableRow', 'TableHead', 'TableHeader', 'TableBody', 'TableCell', 'DataTable', 'Tree', 'Avatar', 'AvatarGroup', 'Progress', 'Calendar', 'DatePicker', 'TimeField', 'Command'],
  }

  return {
    sourceLines: '设计 29-137、174-241、306-335、529-605；编码 15-37、567-630',
    coreTruthForAi: 'NSH 官方没有一套“开箱即带皮肤”的成品 UI 组件库。官方样式方案是 Shadcn 模式：nsh 提供原生原语与 Tailwind v4 样式引擎，nsh/base 提供无外观行为基元，应用必须拥有自己的 ui/ 风格组件层和 theme.json 语义 token。新项目第一步不是直接往页面堆 View onPress，而是先写主题与 ui 组件，再写页面。',
    stylingMechanism: {
      tsx: '用属性 class（不是 className！）写 Tailwind CSS v4 类名；数字单位是点（pt），间距 1 步 = 4pt，1rem = 16pt。文字类（text-*、font-*、leading-*）写在父 View 上会继承给内部 Text/Input。',
      rust: '用类型化样式方法链：view().bg(move || theme().card).rounded(move || theme().radius).p_4().border_1().border_color(move || theme().border)；状态用 .active(|s| s.bg(...))、.hover(...)、.focus_visible(...)。',
      classVsInlineStyle: '优先 class 与组件的 <part>Class（如 Switch 的 trackClass/thumbClass）；style prop 只在类表达不了的动态计算值时用，颜色仍用 token() 读取，不写死 hex。',
      platformProps: '平台差异样式用 desktop={{...}} prop 或 platform.select({ desktop, mobile, default })（select 返回 T | undefined，务必写 default 分支）。',
    },
    componentSources: {
      fromNshPrimitives: {
        module: 'nsh',
        components: ['View', 'Text', 'Scroll', 'List', 'Image', 'Canvas', 'Picker', 'WebView', 'Video', 'Loading', 'Overlay'],
        role: '布局、排版、滚动/虚拟列表、图像与画布等原生原语（pages 与 ui 都可用）；配合 class 使用。',
        commonMistake: '不要把 NSH 的 View 当 DOM div 写 className 或直接放裸字符串子节点（View 里裸文字编译报错，文字必须包在 Text 里）。',
      },
      fromNshBaseBehavior: {
        module: 'nsh/base',
        role: '无外观行为组件（拥有 focus、键盘、无障碍、浮层定位、关闭行为）。应用只在 ui/（以及导航外壳里的 NavPage/NavStack）中使用并赋予 token 外观；功能页面不直接 import。',
        groups: nshBaseExportsGrouped,
        nonComponentHelpers: ['createNavStack(routes)', 'theme()', 'keymap', 't() / i18n（按模块）'],
      },
      componentImportCheatSheet: [
        'import { View, Text, Scroll, List, Image } from "nsh"; // 布局/文字原语：pages/ 与 ui/ 都可用，按需解构导入',
        'import { signal, token, mount, openUrl } from "nsh"; // 响应式/主题值/挂载/打开外部 URL（按需用哪个导哪个）',
        'import { Button, Input, Switch } from "nsh/base"; // 仅限 ui/ 层封装样式控件时按需导入（用几个写几个，不要整行全导未用符号）',
        'import { NavPage, NavStack, createNavStack } from "nsh/base"; // 仅限 App.tsx 导航外壳（pages/ 页面内容文件不要直接导 nsh/base）',
        'import type { JSX } from "nsh"; // Props 里写 children?: JSX.Element 必须显式导入，否则 nsh check 的 tsc 报 TS2503',
      ],
      appMustBuildInUi: [
        { name: 'Icon', why: '官方无内置 Icon 导出。用一套 SVG 图标（默认 Lucide），以 .svg 资源或 data: URI 导入（Image/图标原语），颜色取 token；禁用 ▾ ▼ › ✕ ☰ 文字字符或 emoji 充当 GUI 图标（设计行 76）。' },
        { name: 'IconButton', why: 'nsh/base 只有 Button。封装 Button 使外框与控件同高且为正方形（图标 14–16pt），必须传 accessibilityLabel 并提供 tooltip/可见名称。' },
        { name: 'Field', why: '无内置 Field。用 ui Text + nsh/base Input + 帮助/错误 Text 组合；label 文字同时传给 Input 的 accessibilityLabel。' },
        { name: 'Textarea', why: 'nsh/base 无 Textarea 导出。封装 Input 并传 multiline（onChange 载荷为 { value }）。' },
        { name: 'Badge', why: 'nsh/base 无 Badge 导出。在 ui/ 用 View + Text 自建；默认 neutral 中性样式，只有 success/warning/danger/info 真实状态才上色且保持稀缺。' },
        { name: 'Separator', why: '无通用 Separator 导出（只有 MenuSeparator/ToolbarSeparator）。用 View 画 hairline 边框或固定高度/宽度 1pt（边界只画一次）。' },
        { name: 'Surface / Card', why: '用 View 封装统一表面：bg-card text-card-foreground rounded-(--radius-lg) border border-border（同层用底色与细边区分，不滥用阴影）。' },
        { name: 'Skeleton / Empty', why: '无内置 Skeleton/Empty 同名导出，在 ui/ 统一加载骨架与空状态样式。' },
      ],
      uiComponentContract: {
        allowedProps: ['variant（字符串联合，少量语义变体）', 'size（xs/sm/md/lg）', '状态 props（disabled、loading、selected、invalid 等）', '内容与插槽（children、label、icon 等）', '事件回调（onPress、onChange 等，事件载荷用对象且不含 is 前缀布尔 prop）'],
        forbiddenProps: '禁止 color、backgroundColor、borderRadius、padding、fontSize 等视觉覆盖 prop（ui-limited-api 与 ui-limited-api 静态规则自动判违规）；class 若暴露只能传布局宽度/flex/外边距，不收视觉类。',
        wrapTableSourceLines: '设计指南行 62-72 原表',
        wrapPairingTable,
      },
    },
    themeAndTokens: {
      config: 'nsh.json 写 "theme": "theme.json"（也可直接内联同结构对象）。主题文件顶层为 { "cssVars": { "light": { ... }, "dark": { ... } } }。',
      verifiedFormatNotes: [
        'cssVars.light / cssVars.dark 内的键名不带 -- 前缀（实测："primary": "#1d4ed8" 生成 bg-primary、text-primary、bg-primary/10 和 token("primary")，nsh check 0 警告）。',
        'radius 直接写在 cssVars 里（实测 "radius": "8px" 使 rounded-(--radius) 的 border_radius 精确为 8pt；放顶层 theme 区不会改到 --radius）。',
        '明暗两套值自动按 colorScheme 切换，不写 dark: 类（tailwind 主题文档与编码行 620-624）。',
        '引用 token 的类在主题切换时在原生侧重算，不需要 JS 重跑；不要把 token() 值复制进 signal 存起来。',
      ],
      semanticRoles: [
        'background / foreground：页面主表面与正文',
        'card / card-foreground、popover / popover-foreground、sidebar / sidebar-foreground：具名容器与浮层表面',
        'muted / muted-foreground：次级底色与辅助说明文字（正文弱化优先靠字重/字号与位置，但 muted-foreground 对比度仍需达标）',
        'primary / primary-foreground：当前决策区唯一主操作或选中强调；primary-hover / primary-active 为按下与悬停变体状态 token（组件标准行 601）',
        'secondary、accent（各配 -foreground）：次级动作与较弱强调/悬停底色',
        'destructive（配 -foreground）及应用补充的 success、warning、info：只表达对应语义（破坏性/成功/警告），不当装饰',
        'border、input、ring：结构分隔线、输入框边框、键盘焦点环',
        'chart-1 到 chart-5：图表数据序列',
      ],
      colorUsageRules: [
        '页面与组件里禁止裸 hex/rgb()/hsl()、禁止 bg-zinc-100 等调色板色类；缺角色就在 theme.json 的 light 和 dark 各补一个语义角色（如 warning）。',
        '透明强调用 token 透明度写法 bg-primary/10、bg-primary/90（合法且保留语义），不要自己算 rgba 值。',
        '默认主题实测关键色（light/dark）：' + Object.entries(NSH_DEFAULT_THEME_COLORS).map(([k, v]) => `${k} ${v.light}/${v.dark}`).join('；'),
      ],
    },
    scalesAndGeometry: {
      spacing: [
        { class: 'gap-0.5', pt: 2, relation: '光学校正、紧凑分隔' },
        { class: 'gap-1 / p-1', pt: 4, relation: '同一控件内部部件（图标与标签）' },
        { class: 'gap-2 / p-2', pt: 8, relation: '紧密相关的控件（对话框按钮组）' },
        { class: 'gap-3', pt: 12, relation: '同一内容 group' },
        { class: 'gap-4 / p-4', pt: 16, relation: '同一 section 的不同 group / 面板内边距' },
        { class: 'gap-6', pt: 24, relation: '不同 section' },
        { class: 'gap-8', pt: 32, relation: '主要区域边界与空状态留白' },
      ],
      spacingRules: 'label 到 control 间距 < 组间距 < 区块间距（相等间距表达相等关系）；组件内部 padding 归组件、组件之间 gap 归父容器；用 ps-*/pe-*/ms-*/me-*（start/end）支持 RTL；禁写 p-[13px] 等任意值。',
      typography: '基准正文 text-base（16pt，编码行 321/634 明确写 text-base = 16 点）；辅助文字 text-sm（14）、text-xs（12）、标题 text-lg（18）/text-xl（20）。文字跟随系统 fontScale 缩放：控件用 min-h-* 与内边距而非固定死高，一屏字号档 ≤4、字重档 ≤2。',
      radius: '控件圆角用 rounded-(--radius)（主题 radius token），容纳控件的容器可用 rounded-(--radius-lg)，或 rounded-sm…rounded-2xl 档位；rounded-full 只给胶囊与圆点；同心关系 inner radius ≈ max(0, outer radius − inset)；圆角父容器配 overflow-hidden 防止方角子块戳出圆角（但要给焦点环留出内侧空间）。',
    },
    interactionStates: {
      hover: 'hover: 只用于有指针平台（桌面/Web），移动端不能存在只能 hover 才出现的唯一操作。',
      active: '按下反馈必须由应用提供（NSH 不自动给按钮画按下态）：如 active:bg-primary-active、active:opacity-90 或 active:scale-*（配 motion-reduce）。',
      focusVisibleVsFocus: '键盘焦点环写 focus-visible:outline-2 focus-visible:outline-ring（键盘来焦点才显示，点击不显示）；输入框聚焦边框或列表行高亮用 focus:border-ring / focus: 背景。',
      semanticStates: '选中、勾选、禁用用 selected:、checked:、disabled: 语义变体。优先级：自身样式 < 状态样式（后写的状态优先），disabled 最高且不响应 hover/active。',
      popupOwnership: '弹层开关状态由外部受控 open + onOpenChange 持有；nsh/base 的 onOpenChange 回调载荷为对象 { open: boolean, reason }（实测 .d.ts），不要直接当布尔传（跨层封装的 ui 可自定义只回 { open } 对象的契约）。',
      cursor: '按钮用默认指针（不设 cursor 或默认 Auto），只有链接用 cursor-pointer；严禁给按钮/开关设 cursor="text"（会出现 I 形文本光标，设计行 81/126）。',
    },
    variantAndDensityGuide: {
      variantSemantics: 'primary 只给当前决策区的默认提交（表单“创建/保存”，桌面回车提交的那个），不是“最重要/想让人点的”都用它；工具栏“添加”用默认 secondary/outline；ghost 用于低强调工具栏；danger/destructive 只给破坏性提交；Button 文案写动词短语、弱按钮少用“确定”泛词。Badge 大多保持 neutral（设计行 533、209、616）。',
      sizeModel: '一个 size（xs、sm、md 默认、lg）同时决定高度、水平 padding、字号、图标尺寸、gap 与圆角，不允许每次调用逐项拼高度（设计行 598）。',
      desktopWeb: '桌面/Web 是同一类：紧凑控件高约 24–32pt（默认 32），图标 14–16pt，行高 28–36pt；所有可按控件有 hover、focus-visible、快捷键/右键菜单，纯图标配 tooltip，浮层 Escape 关闭（设计行 90-94、598）。',
      mobile: 'iOS 触摸目标 ≥44×44pt、Android ≥48×48dp（绘制框较小就给 hitSlop 外扩有效热区，本包 starter Button 已用 hitSlop 使 xs/sm 在两端同时达标），控件行高 44–56pt，长正文 ≥16pt；弹层/选择器用 sheet 或整页，不用 tooltip，支持返回手势与 Android 返回键（设计行 96-100）。',
      tui: '字符格对齐（整数尺寸）、方框线条字符、无圆角阴影；Tab/方向键移动焦点，Enter 激活、Escape 返回；16 色与单色可读，绝不只靠颜色区分状态（设计行 102-106）。',
      glassRule: '毛玻璃浮层 backdropFilter（blur）打底 + 支持平台加 glassEffect；交互玻璃写 glassEffect: "regular interactive"，不叠不透明 backgroundColor、实线 border 或厚 elevation，也不玻璃套玻璃（设计行 345、1136-1140、1231、1240）。',
    },
    starterKit: { ...STARTER_KIT, language: 'tsx' },
    rustStyleStarter: `use nsh_base::{button, theme};
use nsh_core::prelude::*;

pub fn ui_form_actions(cancel: impl Fn() + 'static, create: impl Fn() + 'static) -> impl IntoElement {
    view()
        .flex_row()
        .justify_end()
        .gap_2()
        .child(
            button()
                .on_press(cancel)
                .rounded(move || theme().radius)
                .border_1()
                .border_color(move || theme().border)
                .px_4()
                .py_2()
                .active(|s| s.bg(move || theme().muted))
                .child(text("取消").text_color(move || theme().foreground)),
        )
        .child(
            button()
                .on_press(create)
                .rounded(move || theme().radius)
                .bg(move || theme().primary)
                .px_4()
                .py_2()
                .active(|s| s.bg(move || theme().primary.opacity(0.9)))
                .child(text("创建").text_color(move || theme().primary_foreground)),
        )
}`,
    rustVerificationNote: '以上 Rust 片段采用官方编码指南行 561-597 出现过的 builder 方法（含 .active(|s| ...) 闭包状态样式）。当前机器没有 cargo/rustc，未做 Rust 编译运行验证；Rust 项目在装有 cargo 的环境中应以 cargo check 与 nsh build 为准。',
    relatedAuditableRules: [
      'design/theme-before-screens', 'design/theme-token-source', 'design/color-semantic-only', 'design/spacing-scale-membership',
      'design/radius-scale-membership', 'design/font-token-scale-only', 'design/ui-layer-location', 'design/ui-limited-api',
      'design/ui-wraps-counterpart', 'design/feature-compose-ui-only', 'design/feature-no-visual-styling', 'design/variant-state-tokens-complete',
      'design/press-feedback-required', 'design/a11y-focus-visible-state', 'design/liquid-glass-no-nested', 'design/liquid-glass-interactive-unobscured',
      'design/icons-via-icon-component', 'code/native-check-types-and-classes', 'design/motion-inventory-required',
    ],
  }
}

/** 供 guide_advise 与 guide_checklist 复用的新项目官方落地核对项（ruleIds 均在 144 条台账中真实存在）。 */
export const NEW_PROJECT_CHECKLIST_ITEMS = [
  { id: 'np-platform-targets', group: '新项目落地', text: '先定目标平台类别与输入方式（桌面/Web 紧凑指针、iOS/Android 触摸 ≥44/48pt、TUI 整格键盘），明确导航模型', sourceLines: '设计 86-108', verification: 'manual', ruleIds: ['design/platform-idiom-over-os'] },
  { id: 'np-lang-template', group: '新项目落地', text: '选对语言与模板：默认 --template ts（TSX + QuickJS）；需要 Rust 原生扩展用 mixed（ext/ nshm），明确不要 QuickJS 才选纯 rust', sourceLines: 'nsh init --help；编码 65-88', verification: 'auto', ruleIds: ['code/native-check-types-and-classes'] },
  { id: 'np-theme-tokens', group: '新项目落地', text: '先写 nsh.json "theme" 与 theme.json（cssVars.light/dark 语义 token + radius + 状态 token），不写裸 hex 或调色板类', sourceLines: '编码 23/30-32/620-624；设计 174-211', verification: 'auto', ruleIds: ['design/theme-before-screens', 'design/color-semantic-only', 'code/theme-token-source', 'design/tokens-light-dark'] },
  { id: 'np-ui-layer-dir', group: '新项目落地', text: '建 ui/ 或 src/ui/ 风格组件目录，每个组件/家族一个文件，位于功能模块同级', sourceLines: '设计 49-52；编码 24', verification: 'auto', ruleIds: ['design/ui-layer-location', 'design/theme-before-screens'] },
  { id: 'np-ui-wrap-base', group: '新项目落地', text: '每个 ui 控件封装对应的 nsh/base 行为元素（Button→Button、Select→Select、Switch→Switch 等），不用 View onPress 手搭控件', sourceLines: '设计 58-74', verification: 'auto', ruleIds: ['design/ui-wraps-counterpart', 'design/a11y-semantic-base-not-raw-view'] },
  { id: 'np-ui-limited-api', group: '新项目落地', text: 'ui 组件只暴露 variant、size、状态与 slot；不收颜色/圆角/padding prop，统一 hover/active/focus-visible/disabled 状态样式', sourceLines: '设计 53；编码 24；设计 598-604', verification: 'auto', ruleIds: ['design/ui-limited-api', 'design/press-feedback-required', 'design/variant-state-tokens-complete', 'design/component-size-prop-drives-geometry'] },
  { id: 'np-icons-field-textarea', group: '新项目落地', text: '自建官方无内置导出的组件：Icon（SVG/Lucide，不用 ▾/✕ 字符或 emoji）、IconButton、Field、Textarea（Input multiline）、Badge（默认中性）', sourceLines: '设计 52、72、76、80', verification: 'auto', ruleIds: ['design/icons-via-icon-component', 'design/icons-single-family-and-size', 'design/form-field-and-indeterminate', 'design/color-status-and-badge-scarcity'] },
  { id: 'np-gallery', group: '新项目落地', text: '保留一个组件 Gallery 展示页，集中渲染 ui 组件全部 variant/size/状态供浅色/深色评审', sourceLines: '设计 56', verification: 'proxy', ruleIds: ['design/ui-showcase-page'] },
  { id: 'np-pages-shell', group: '新项目落地', text: 'App.tsx 组合 NavStack/NavPage（提供 title + header 双标题）与私有 signal/store；pages/ 只组合 ui 组件和 nsh 布局原语，不直接 import nsh/base 控件、不写视觉样式', sourceLines: '编码 54-91、135-140；设计 54-55、1102', verification: 'auto', ruleIds: ['design/feature-compose-ui-only', 'design/feature-no-visual-styling', 'design/i18n-navpage-dual-title-header', 'code/store-private-signals', 'code/single-mount-root-flex-theme'] },
  { id: 'np-scales-spacing-type', group: '新项目落地', text: '用 4pt 间距刻度与字号刻度（正文 text-base 16pt），写 ps/me 逻辑方向类，文字容器用 min-h 随 fontScale 增长', sourceLines: '设计 223-249、321-333；编码 604-605', verification: 'auto', ruleIds: ['design/spacing-scale-membership', 'design/font-token-scale-only', 'design/space-start-end-rtl', 'design/space-no-offset-fudge'] },
  { id: 'np-tests-motion-doc', group: '新项目落地', text: '同步更新旁置 *.test.tsx（改掉 nsh init 模板的 Tap 断言）并填 DESIGN.md 9 类动效清单', sourceLines: '编码 85；设计 859-892', verification: 'auto', ruleIds: ['code/test-strategy-behavior-and-selectors', 'design/motion-inventory-required'] },
  { id: 'np-verify-gates', group: '新项目落地', text: '验证：开发草稿用 guide_check_code，组件用 audit_component_samples，提交前跑 nsh check/build/nsh test 与 audit_project 全量审计', sourceLines: '编码 1108-1125；设计完成检查', verification: 'auto', ruleIds: ['code/native-check-types-and-classes', 'code/native-build-bundle-errors-and-warnings', 'code/test-and-lint-native-gates'] },
]

let cachedStyleScheme = null
export function getOfficialStyleScheme() {
  if (!cachedStyleScheme) cachedStyleScheme = buildOfficialStyleScheme()
  return cachedStyleScheme
}
