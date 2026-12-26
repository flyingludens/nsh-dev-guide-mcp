import { loadCatalog, filterRules, searchRules, getDefaultPolicy, getProvenance } from '../rules/registry.mjs'
import { buildChecklistResult } from './checklists.mjs'
import { assertValid } from '../domain/schema.mjs'
import { runNativeAudit } from './native-audit-service.mjs'
import { runStaticOnFiles, implementedStaticRuleIds } from './static-audit.mjs'
import { runProjectAudit } from './project-audit-service.mjs'
import { getImplementedRuleIds } from './executor-registry.mjs'
export { getImplementedRuleIds }
import { runComponentSampleAudit } from './sample-audit-service.mjs'
import { emitAuditTests } from './test-emit-service.mjs'
import { buildGuidanceBrief } from './guidance-service.mjs'

const CATALOG_FULL_FIELDS_NOTE = 'quote=原文短引；lines=中文 Markdown 原文行号；how=脚本/样例测试怎么判；guard=误报防线与豁免条件'

export const MCP_TOOLS = [
  {
    name: 'guide_advise',
    description: '开发前/开发中指导简报，内置 NSH 官方样式设计/编码方案与经过实测的新项目起步包（144 条规则台账之外的直接指导知识）。新项目开发（projectStage=new 或不给 projectPath）时返回：1) 官方样式组件方案（nsh 原语 / nsh/base 无样式行为组件完整来源表、ui/ 组件封装对应表、官方无内置需自建的 Icon/Badge/Field/IconButton/Textarea 清单、theme.json 语义 token 精确格式、间距/字号/圆角刻度、状态样式写法、已实测通过 nsh check 和全量 audit_project 零 findings 的 11 个起步文件原文）；2) 官方编码方案（TSX 默认 vs mixed vs 纯 Rust 语言选择与 nsh init 命令、目录结构树、六层职责与依赖方向、nsh.json 字段、新项目开发顺序）；3) 任务 must/should 规则简报、项目已有组件/token 复用画像与验证计划。按 maxChars 预算优先裁 should 与辅助示例，绝不裁 mustRules。',
    annotations: { title: '获取任务级设计编码指导简报', readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      required: ['goal'],
      properties: {
        goal: { type: 'string', minLength: 1, maxLength: 2000, description: '这次要实现或修改的任务描述，如「做一个带侧栏分组的聊天主界面」或「封装一个带尺寸的 Switch」' },
        kind: { type: 'string', enum: ['screen', 'component', 'overlay', 'form', 'list', 'motion', 'copy', 'architecture', 'api', 'general'], description: '任务类型（不给时按 goal 自动推断）' },
        platforms: { type: 'array', items: { type: 'string' }, description: '目标平台列表，如 ["ios","android","macos","web","tui"]' },
        mode: { type: 'string', enum: ['tsx', 'rust', 'mixed'], description: '开发模式（默认按项目画像推断，纯新项目默认 tsx）' },
        projectPath: { type: 'string', description: '当前 NSH 项目目录路径（可选；给了会读取真实 theme token 与 ui 组件清单供复用参考，并按是否存在 nsh.json 判断已有/新项目）' },
        projectStage: { type: 'string', enum: ['new', 'existing'], description: '项目阶段：new（新项目，默认返回完整官方样式/编码方案与全部起步文件原文）；existing（已有项目，默认复用现有 ui 组件，只给官方规则摘要）。不传时按 projectPath 是否含 nsh.json 判断，无 projectPath 时默认 new' },
        includeStarterFiles: { type: 'boolean', description: '是否包含官方起步文件完整源码（默认新项目 true、已有 ui 组件的项目 false）' },
        maxChars: { type: 'number', description: '简报 JSON 最大字符预算（不传默认 48000 以容纳完整新项目官方方案与起步包；显式给小时按预算裁减并记录 trimmedSections；mustRules 永不裁剪）' },
      },
    },
  },
  {
    name: 'audit_component_samples',
    description: '针对项目 ui/ 组件做样例测试审计：自动从导出组件的 Props 类型合成样本（variant/size 联合值矩阵、disabled/checked/readonly 等状态变体与 propsVariants 覆盖），生成带唯一 testID 的样例 gallery 入口和 *.test.tsx，在无头 NSH 引擎里跑 ios-light / android-light / ios-dark / macos Tab 测试，检查部件是否画出来（如 Switch 非零高有底色）、触摸目标、无障碍名称与不可见交互、对比度、字体尺度与文字溢出、Tab 焦点环和 disabled 拒交互契约。结果附带生成的测试源码，可直接复制进项目当回归测试。',
    annotations: { title: '运行组件样例测试审计', readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string', minLength: 1, description: 'NSH 项目目录（含 nsh.json）绝对路径' },
        component: { type: 'string', description: '要测的 ui 导出组件名（如 "Button" 或 "UiSwitch"）；省略则测 ui/ 下所有可合成样本的组件' },
        propsVariants: { type: 'array', items: { type: 'object' }, description: '追加自定义 props 覆盖样本数组，如 [{"open": true, "size": "lg"}]（需配合单个 component）' },
        platforms: { type: 'array', items: { type: 'string' }, description: '自定义样本运行平台列表（默认 ios, android, macos）' },
        appearances: { type: 'array', items: { type: 'string', enum: ['light', 'dark'] }, description: '自定义主题外观列表（默认 light, dark）' },
        policy: { type: 'object', description: '策略覆盖，如 samplePropsOverrides（给必填 prop 提供样本值）' },
        includeSource: { type: 'boolean', description: '是否在返回里附带生成的测试与入口源码（默认 true）' },
        maxFindings: { type: 'number', description: '最多返回多少条 findings（默认 200）' },
        timeoutMs: { type: 'number', description: '探针测试超时毫秒（默认 180000）' },
      },
    },
  },
  {
    name: 'audit_emit_tests',
    description: '把审计样例测试编译成标准的 *.test.tsx（+ .entry.tsx）写入指定 outputDir，供 CI 或开发者直接运行 `nsh test <目录>`，不依赖本 MCP 进程在线。默认 overwrite=false：任一目标文件已存在则整批拒绝写入并列出冲突路径，绝不覆盖用户文件。relative 导入按 outputDir 真实位置计算。',
    annotations: { title: '导出可独立运行的审计测试文件', readOnlyHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      required: ['path', 'outputDir'],
      properties: {
        path: { type: 'string', minLength: 1, description: 'NSH 项目根目录（用于定位 nsh.json、ui 源码与相对导入）' },
        outputDir: { type: 'string', minLength: 1, description: '测试导出目录（相对 path 或绝对路径）' },
        component: { type: 'string', description: '只导出某个 ui 组件的样本测试' },
        components: { type: 'array', items: { type: 'string' }, description: '只导出指定 ui 组件列表的样本测试' },
        onlyAppScenarios: { type: 'boolean', description: 'true 时只导出应用入口场景测试，不导出组件样本测试' },
        includeAppScenarios: { type: 'boolean', description: '是否包含应用入口场景测试（默认 true）' },
        includeDefaultScenarios: { type: 'boolean', description: '是否包含默认平台/主题矩阵场景（默认 true）' },
        scenarios: { type: 'array', items: { type: 'object' }, description: '追加自定义场景 DSL 数组' },
        overwrite: { type: 'boolean', description: '默认 false：目标文件已存在时拒绝写入；显式 true 才覆盖' },
      },
    },
  },
  {
    name: 'audit_project',
    description: '对已完成的 Native Shell 项目执行脚本与样例测试审计（默认 mode="fast"）。144 条规则全部注册执行器：原生 nsh check/build/test、96 个静态 AST/配置/动效清单检测器、38 个运行时快照/序列执行器（触摸/AX/对比度/溢出/焦点环 + 玻璃嵌套与遮挡/圆角同心/光标/图标槽位/滚动归属/外链 vs 按钮/浮层 Escape 开关/列表虚拟化/工作量计数/选中持久化/受控回调环/size 驱动几何等）、nsh compat check、可选 TUI 单元格探针、3 条人工规则实测取证卡与报告诚实自检。绝不改用户源码、默认禁外网、临时探针在 finally 清理。proxy 干净标 proxy-checked-clean，manual 标 manual-review，未执行一律 notCovered 附原因。',
    annotations: { title: '运行项目脚本与样例测试审计', readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string', description: 'NSH 项目目录绝对路径（含 nsh.json）' },
        mode: { type: 'string', enum: ['fast', 'static'], description: 'fast（默认）：原生门禁 + 静态 AST + 生成无头样例测试；static：只跑前两步（秒级）' },
        scope: { type: 'string', enum: ['all', 'design', 'coding'], description: '规则来源范围（默认 all）' },
        runProjectTests: { type: 'boolean', description: '是否运行项目自身已有的 nsh test（默认 true；项目测试很慢时可关）' },
        targets: { type: 'array', items: { type: 'string', enum: ['ios', 'android', 'macos', 'web', 'tui'] }, description: '默认场景平台列表（默认 ["ios","android","macos"]；含 tui 时同时启用 TUI 探针）' },
        checkTui: { type: 'boolean', description: '设为 true 时额外执行 design/tui-cell-and-keyboard 的 nsh test --target tui 单元格与键盘探针（默认 false，启用约需数秒）' },
        scenarios: {
          type: 'array',
          description: '追加自定义场景 DSL（会在无头引擎真实执行，步骤白名单 press/type/keyboard.press/scroll/waitFor/setViewport/setColorScheme/setKeyboardHeight/assertText/assertShows/checkKeyboardAvoidance 等）',
          items: {
            type: 'object',
            required: ['id', 'steps'],
            properties: {
              id: { type: 'string' },
              open: { type: 'object' },
              steps: { type: 'array', items: { type: 'object', required: ['do'], properties: { do: { type: 'string' } } } },
            },
          },
        },
        rules: { type: 'object', properties: { include: { type: 'array', items: { type: 'string' } }, exclude: { type: 'array', items: { type: 'string' } } } },
        policy: { type: 'object', description: '阈值/白名单覆盖（如 touchTargetPt、contrast、uiDirs、samplePropsOverrides、alignSelectors 对齐轴 testID 组等）' },
        maxFindings: { type: 'number', description: 'MCP 返回 findings 的最大条数（默认 200；totalFindingsBeforeCap 给完整数）' },
        includeSamples: { type: 'boolean', description: '是否生成 ui/ 组件样例矩阵（默认 true）' },
        returnGeneratedTests: { type: 'boolean', description: '是否在结果里附带本次生成的探针测试源码供审阅（默认 false，源码会在临时目录清理前读取保留在内存返回）' },
        timeoutMs: { type: 'number', description: '各子命令阶段超时毫秒数（默认原生 120s、探针测试 240s）' },
      },
    },
  },
  {
    name: 'list_rules',
    description: '列出 NSH 设计指南与编码指南的规则台账（id、来源指南、must/should 规范级别、auto/proxy/manual 自动化档位、执行引擎、严重度、中文原文行号与标题）。支持按 guide/level/mode/engine 过滤。结果只包含规则元数据，不返回冗长实现说明（需要说明用 guide_lookup）。',
    annotations: { title: '列出规则目录', readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        guide: { type: 'string', enum: ['design', 'coding', 'all'], description: '按指南过滤：design=设计指南，coding=编码指南，all 或省略为全部' },
        level: { type: 'string', enum: ['must', 'should', 'may'], description: '按指南规范级别过滤（must=必须/硬性，should=应该/默认）' },
        mode: { type: 'string', enum: ['auto', 'proxy', 'manual'], description: '按自动化档位过滤：auto=确定性脚本/样例测试可判，proxy=静态代理/启发式待确认，manual=人工判断' },
        engine: { type: 'string', description: '按执行引擎过滤，如 ast-tsx、ast-rust、native-check、native-build、probe-layout、probe-action 等' },
      },
    },
  },
  {
    name: 'guide_lookup',
    description: '按规则 id 精确查，或按中文/英文关键词检索两份 NSH 指南的具体规则，返回规范级别、原文引句、中文行号、脚本判定方法与误报豁免条件。开发前查某主题「指南到底怎么要求」时使用，避免凭印象写 API 或样式。',
    annotations: { title: '查询指南规则与原文依据', readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词，如 "下拉 Select"、"对比度"、"props 解构"、"key"、"动效时长"' },
        ruleIds: { type: 'array', items: { type: 'string' }, description: '要精确查询的规则 id 列表，如 ["design/color-semantic-only"]' },
        guide: { type: 'string', enum: ['design', 'coding', 'all'], description: '限定指南来源（默认 all）' },
        level: { type: 'string', enum: ['must', 'should', 'may'], description: '限定规范级别' },
        limit: { type: 'number', description: '关键词检索最多返回多少条，默认 12，范围 1–50' },
      },
    },
  },
  {
    name: 'guide_check_code',
    description: '在写代码前或改代码过程中，直接对 TSX/Rust 草稿源码跑与静态审计同一套 AST/结构规则（纯内存毫秒级，不落盘、不需要启动 nsh）。覆盖 props 解构与函数体快照、effect 自写/复制、同引用 set、行内 signal 与快照、key 稳定性、ui 层 API 与导入边界、裸色/色板与任意尺寸字面量、命名与事件载荷契约、View 裸文字与无 role 按压 View、Rust 闭包绑定/non_exhaustive/SharedString 等。返回精确行列号与改写建议。',
    annotations: { title: '即时静态检查草稿代码', readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: {
            type: 'object',
            required: ['path', 'text'],
            properties: { path: { type: 'string' }, text: { type: 'string' } },
          },
          description: '要检查的文件数组（path 建议给真实相对路径如 pages/Home.tsx 或 ui/button.tsx 以触发分层规则）',
        },
        policy: { type: 'object', description: '静态规则阈值/白名单覆盖（如 uiDirs、forbiddenUiVisualProps 等），与静态审计 policy 同口径' },
        code: { type: 'string', description: '单文件代码字符串（与 files 二选一；给 code 时默认按 filename 判断）' },
        filename: { type: 'string', description: 'code 模式下的文件名，默认 draft.tsx（放 pages/ 下可模拟功能页规则）' },
        roleHint: { type: 'string', enum: ['ui', 'feature', 'store', 'theme'], description: '当 path 是虚拟文件名时指定代码角色：ui 组件 / 功能页 / store / theme 定义' },
        scope: { type: 'string', enum: ['all', 'design', 'coding'], description: '限定只跑设计或编码规则（默认 all）' },
        ruleIds: { type: 'array', items: { type: 'string' }, description: '只跑指定的规则 id 子集' },
        maxFindings: { type: 'number', description: '最多返回多少条 findings（默认 100）' },
      },
    },
  },
  {
    name: 'guide_checklist',
    description: '返回结构化开发/设计检查表（每项标明是机器可自动判 auto、代理判据 proxy 还是只能人工判断 manual，并绑定对应规则 id）。可用 kind 获取：写代码前任务核对 pre-code、9 类动效清单 motion-inventory、设计完成检查 15 组 finishing、无障碍清单 accessibility、编码实现检查 11 项 implementation、新项目官方方案落地清单 new-project。',
    annotations: { title: '获取阶段检查表', readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      required: ['kind'],
      properties: {
        kind: { type: 'string', enum: ['pre-code', 'motion-inventory', 'finishing', 'accessibility', 'implementation', 'new-project'], description: '检查表种类；new-project 为新项目官方样式与编码方案落地核对清单' },
        group: { type: 'string', description: '仅 kind="finishing" 时可用：按分组名过滤（如 "圆角"、"无障碍与键盘（阻断项）"）' },
        maxItems: { type: 'number', description: '最多返回多少条 item（默认全部，最少 1）' },
      },
    },
  },
  {
    name: 'get_standard',
    description: '返回当前审计标准摘要：规则统计、默认阈值与政策（对比度、触摸目标、字号字重上限、ui 组件与 nsh/base 对照等）、内置指南快照的来源 URL 与 SHA-256（保证审计基准可复现）。',
    annotations: { title: '获取当前审计标准摘要', readOnlyHint: true, openWorldHint: false },
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'audit_native_gates',
    description: '用真实脚本对 NSH 项目执行原生工具门禁审计：运行 nsh check --format json 和输出到临时目录的 nsh build（解析类型错误、未知类、i18n/WGSL/配置警告、<View>裸文字编译错误、bundler 解构警告），可选运行项目现有 nsh test --reporter json。本工具只执行原生门禁（结果 scope=native-gates，未覆盖的 AST/样例测试规则明确标 notCovered 而不算通过）。完整 AST 与运行时样例矩阵由后续 audit_project 提供。',
    annotations: { title: '执行 NSH 原生脚本门禁审计', readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string', minLength: 1, description: 'NSH 项目目录（含 nsh.json 的目录或其子目录）的绝对路径' },
        runTests: { type: 'boolean', description: '是否同时运行项目现有 nsh test --reporter json，默认 false' },
        maxFindings: { type: 'number', description: '返回 findings 的最大条数（默认 150；totalFindings 始终给出完整总数，完整报告不丢失计数）' },
      },
    },
  },
]

const VALIDATORS = {
  guide_advise: {
    type: 'object',
    required: ['goal'],
    properties: {
      goal: { type: 'string', minLength: 1, maxLength: 2000 },
      kind: { type: 'string', enum: ['screen', 'component', 'overlay', 'form', 'list', 'motion', 'copy', 'architecture', 'api', 'general'] },
      platforms: { type: 'array', items: { type: 'string' } },
      mode: { type: 'string', enum: ['tsx', 'rust', 'mixed'] },
      projectPath: { type: 'string' },
      projectStage: { type: 'string', enum: ['new', 'existing'] },
      includeStarterFiles: { type: 'boolean' },
      maxChars: { type: 'number', minimum: 2000, maximum: 60000 },
    },
    additionalProperties: false,
  },
  audit_component_samples: {
    type: 'object',
    required: ['path'],
    properties: {
      path: { type: 'string', minLength: 1 },
      component: { type: 'string' },
      propsVariants: { type: 'array', items: { type: 'object' } },
      platforms: { type: 'array', items: { type: 'string' } },
      appearances: { type: 'array', items: { type: 'string', enum: ['light', 'dark'] } },
      policy: { type: 'object' },
      includeSource: { type: 'boolean' },
      maxFindings: { type: 'number' },
      timeoutMs: { type: 'number' },
    },
    additionalProperties: false,
  },
  audit_emit_tests: {
    type: 'object',
    required: ['path', 'outputDir'],
    properties: {
      path: { type: 'string', minLength: 1 },
      outputDir: { type: 'string', minLength: 1 },
      component: { type: 'string' },
      components: { type: 'array', items: { type: 'string' } },
      onlyAppScenarios: { type: 'boolean' },
      includeAppScenarios: { type: 'boolean' },
      includeDefaultScenarios: { type: 'boolean' },
      scenarios: { type: 'array', items: { type: 'object' } },
      overwrite: { type: 'boolean' },
    },
    additionalProperties: false,
  },
  audit_project: {
    type: 'object',
    required: ['path'],
    properties: {
      path: { type: 'string', minLength: 1 },
      mode: { type: 'string', enum: ['fast', 'static'] },
      scope: { type: 'string', enum: ['all', 'design', 'coding'] },
      runProjectTests: { type: 'boolean' },
      targets: { type: 'array', items: { type: 'string', enum: ['ios', 'android', 'macos', 'web', 'tui'] } },
      checkTui: { type: 'boolean' },
      scenarios: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'steps'],
          properties: { id: { type: 'string', minLength: 1 }, open: { type: 'object' }, steps: { type: 'array', items: { type: 'object', required: ['do'], properties: { do: { type: 'string' } } } } },
        },
      },
      rules: { type: 'object' },
      policy: { type: 'object' },
      maxFindings: { type: 'integer', minimum: 1, maximum: 5000 },
      includeSamples: { type: 'boolean' },
      returnGeneratedTests: { type: 'boolean' },
      timeoutMs: { type: 'integer', minimum: 1000, maximum: 900000 },
    },
  },
  list_rules: {
    type: 'object',
    properties: {
      guide: { type: 'string', enum: ['design', 'coding', 'all'] },
      level: { type: 'string', enum: ['must', 'should', 'may'] },
      mode: { type: 'string', enum: ['auto', 'proxy', 'manual'] },
      engine: { type: 'string' },
    },
    additionalProperties: false,
  },
  guide_lookup: {
    type: 'object',
    properties: {
      query: { type: 'string', maxLength: 300 },
      ruleIds: { type: 'array', items: { type: 'string' }, maxItems: 50 },
      guide: { type: 'string', enum: ['design', 'coding', 'all'] },
      level: { type: 'string', enum: ['must', 'should', 'may'] },
      limit: { type: 'integer', minimum: 1, maximum: 50 },
    },
    additionalProperties: false,
  },
  guide_checklist: {
    type: 'object',
    required: ['kind'],
    properties: {
      kind: { type: 'string', enum: ['pre-code', 'motion-inventory', 'finishing', 'accessibility', 'implementation', 'new-project'] },
      group: { type: 'string' },
      maxItems: { type: 'integer', minimum: 1, maximum: 1000 },
    },
    additionalProperties: false,
  },
  get_standard: { type: 'object', properties: {}, additionalProperties: false },
  guide_check_code: {
    type: 'object',
    properties: {
      files: {
        type: 'array',
        minItems: 1,
        maxItems: 100,
        items: {
          type: 'object',
          required: ['path', 'text'],
          properties: { path: { type: 'string', minLength: 1 }, text: { type: 'string' } },
        },
      },
      code: { type: 'string' },
      filename: { type: 'string' },
      roleHint: { type: 'string', enum: ['ui', 'feature', 'store', 'theme'] },
      scope: { type: 'string', enum: ['all', 'design', 'coding'] },
      ruleIds: { type: 'array', items: { type: 'string' }, maxItems: 100 },
      policy: { type: 'object' },
      maxFindings: { type: 'integer', minimum: 1, maximum: 2000 },
    },
  },
  audit_native_gates: {
    type: 'object',
    required: ['path'],
    properties: {
      path: { type: 'string', minLength: 1 },
      runTests: { type: 'boolean' },
      maxFindings: { type: 'integer', minimum: 1, maximum: 5000 },
    },
    additionalProperties: false,
  },
}

function toCompactRule(r) {
  return {
    id: r.id,
    guide: r.guide,
    level: r.level,
    mode: r.mode,
    engine: r.engine,
    severity: r.severity,
    section: r.section,
    lines: r.lines,
    title: r.title,
    ...(r.sharedGroup ? { sharedGroup: r.sharedGroup } : {}),
  }
}

function toFullRule(r) {
  const prov = getProvenance()
  const base = prov.guides[r.guide]
  return {
    ...toCompactRule(r),
    quote: r.quote,
    how: r.how,
    guard: r.guard,
    sourceUrl: `${base.pageUrl}（Markdown: ${base.url}，中文第 ${r.lines} 行附近）`,
    ...(r.externalRef ? { externalRef: r.externalRef } : {}),
  }
}

export const TOOL_HANDLERS = {
  guide_advise(args) {
    return buildGuidanceBrief(args)
  },
  async audit_component_samples(args) {
    return await runComponentSampleAudit(args)
  },
  audit_emit_tests(args) {
    return emitAuditTests(args)
  },
  async audit_project(args) {
    return await runProjectAudit(args)
  },
  list_rules(args) {
    const rules = filterRules(args)
    return {
      total: rules.length,
      catalogTotal: loadCatalog().length,
      stats: rules.reduce((acc, r) => {
        acc.byLevel[r.level] = (acc.byLevel[r.level] || 0) + 1
        acc.byMode[r.mode] = (acc.byMode[r.mode] || 0) + 1
        return acc
      }, { byLevel: {}, byMode: {} }),
      rules: rules.map((r) => ({ ...toCompactRule(r), implemented: isRuleImplemented(r.id, r.mode, r.engine) })),
    }
  },

  guide_lookup(args) {
    if (!args.query?.trim() && (!args.ruleIds || args.ruleIds.length === 0)) {
      throw Object.assign(new Error('guide_lookup 至少需要提供 query（关键词）或 ruleIds（规则 id 数组）之一；若只想按级别浏览规则列表请用 list_rules。'), { code: 'ERR_INVALID_PARAMS' })
    }
    const { rules, missingRuleIds } = searchRules({
      query: args.query,
      ruleIds: args.ruleIds,
      guide: args.guide || 'all',
      level: args.level,
      limit: args.limit || 12,
    })
    return {
      count: rules.length,
      missingRuleIds,
      fieldNote: CATALOG_FULL_FIELDS_NOTE,
      rules: rules.map(toFullRule),
    }
  },

  guide_check_code(args) {
    const rawFiles = args.files
      ? args.files.map((f) => ({ path: f.path, text: f.text }))
      : [{ path: args.filename || 'draft.tsx', text: args.code }]
    const roleHints = {}
    if (args.roleHint) for (const f of rawFiles) roleHints[f.path.replace(/\\/g, '/')] = args.roleHint
    const staticResult = runStaticOnFiles(rawFiles, {
      roleHints,
      scope: args.scope || 'all',
      ruleIds: args.ruleIds,
      policy: args.policy,
      isSingleSnippet: true,
    })
    const limit = args.maxFindings || 100
    return {
      mode: 'static-code-check',
      ok: !staticResult.hasErrorFindings,
      summary: staticResult.summary,
      rulesNotImplementedInStaticEngine: staticResult.rulesNotImplementedInStaticEngine,
      coverage: staticResult.coverage,
      findings: staticResult.findings.slice(0, limit),
      totalFindingsBeforeCap: staticResult.findings.length,
    }
  },

  guide_checklist(args) {
    return buildChecklistResult({ kind: args.kind, group: args.group, maxItems: args.maxItems })
  },

  get_standard() {
    const prov = getProvenance()
    const catalog = loadCatalog()
    return {
      server: 'nsh-dev-guide-mcp',
      ruleCount: catalog.length,
      guideSnapshot: {
        verifiedOnNshVersion: prov.verifiedOnNshVersion,
        fetchedAt: prov.fetchedAt,
        designSha256: prov.guides.design.sha256,
        codingSha256: prov.guides.coding.sha256,
        designUrl: prov.guides.design.url,
        codingUrl: prov.guides.coding.url,
      },
      policy: getDefaultPolicy(),
    }
  },

  async audit_native_gates(args) {
    const result = await runNativeAudit({
      path: args.path,
      runTests: args.runTests === true,
    })
    const cap = args.maxFindings || 150
    const total = result.findings.length
    return {
      ...result,
      findings: result.findings.slice(0, cap),
      totalFindingsBeforeCap: total,
      truncated: total > cap,
    }
  },
}

// 自动把对外 inputSchema 的属性键与 enum 合并进运行时 VALIDATORS（保留 VALIDATORS 更严的数值边界与 additionalProperties:false），防止双份 schema 漂移。
for (const tool of MCP_TOOLS) {
  const v = VALIDATORS[tool.name]
  if (!v) continue
  v.properties = v.properties || {}
  for (const [key, spec] of Object.entries(tool.inputSchema.properties || {})) {
    if (!v.properties[key]) v.properties[key] = spec
    else if (spec.enum) v.properties[key] = { ...v.properties[key], enum: spec.enum }
  }
}

export function getToolValidators() {
  return VALIDATORS
}

function isRuleImplemented(id) {
  return getImplementedRuleIds().has(id)
}

export async function callTool(name, args = {}) {
  const handler = TOOL_HANDLERS[name]
  if (!handler) {
    const err = new Error(`未知工具：${name}。当前可用工具：${Object.keys(TOOL_HANDLERS).join(', ')}`)
    err.code = 'ERR_UNKNOWN_TOOL'
    throw err
  }
  assertValid(VALIDATORS[name], args ?? {}, 'arguments')
  if (name === 'guide_check_code') {
    if (!Array.isArray(args.files) || args.files.length === 0) {
      if (typeof args.code !== 'string') {
        throw Object.assign(new Error('guide_check_code 需要提供 files: [{path, text}] 或 code: string（二选一）。'), { code: 'ERR_INVALID_PARAMS' })
      }
    }
  }
  return await handler(args ?? {})
}
