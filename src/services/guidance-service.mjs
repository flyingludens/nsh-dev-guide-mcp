import fs from 'node:fs'
import path from 'node:path'
import { getRuleById, searchRules } from '../rules/registry.mjs'
import { findManifestDir } from './native-audit-service.mjs'
import { parseSource } from '../static/ts-parse.mjs'
import { collectTypeDecls } from '../static/ts-types-lite.mjs'
import { extractExportedComponents, resolveStringUnion } from '../probes/sample-props.mjs'
import { walkSourceFiles } from '../infra/fs-walk.mjs'
import { isUiLayerFile } from '../static/project-graph.mjs'
import { buildLanguageDecision, OFFICIAL_CODING_SCHEME, getOfficialStyleScheme } from './official-scheme.mjs'

const KIND_LABELS = {
  screen: '新屏幕/页面布局',
  component: 'ui 样式化组件',
  overlay: '浮层/菜单/对话框/选择器',
  form: '表单与设置',
  list: '长列表/数据密集视图',
  motion: '动效与状态过渡',
  copy: '界面文案/多语言',
  architecture: '应用架构/状态归属',
  api: '公开 API/nshm 设计',
  general: '通用 NSH 开发任务',
}

const KIND_SEEDS = {
  screen: [
    'design/theme-before-screens', 'design/feature-compose-ui-only', 'design/color-semantic-only', 'design/space-start-end-rtl',
    'design/a11y-ax-role-name-and-events', 'design/a11y-keyboard-reach-and-activation', 'design/a11y-focus-visible-state',
    'design/i18n-adapt-fontscale-rtl-contrast-matrix', 'design/motion-inventory-required', 'design/press-feedback-required',
    'design/i18n-truncate-label-tooltip', 'code/run-once-no-body-snapshot', 'code/no-body-destructure-props', 'code/no-dom-node-react-imports',
    'design/spacing-scale-membership', 'design/radius-scale-membership', 'design/font-token-scale-only', 'design/feature-no-visual-styling',
    'design/button-vs-link-external-only', 'code/naming-no-is-prefix-on-props',
  ],
  component: [
    'design/ui-wraps-counterpart', 'design/ui-limited-api', 'design/component-size-prop-drives-geometry', 'design/a11y-states-and-disabled-contract',
    'design/press-feedback-required', 'design/a11y-focus-visible-state', 'design/a11y-ax-role-name-and-events', 'design/variant-state-tokens-complete',
    'design/ui-select-not-popover', 'design/pointer-cursor-rules', 'code/naming-callback-payload-object-and-tense', 'code/naming-no-is-prefix-on-props',
    'code/public-api-docs-complete', 'code/public-api-options-object-and-defaults', 'code/controlled-single-source-no-drift',
  ],
  overlay: [
    'design/ui-select-not-popover', 'design/submenus-not-accordion', 'design/overlay-minimal-and-dismiss-focus', 'code/sync-decisions-as-props',
    'design/a11y-keyboard-reach-and-activation', 'design/button-vs-link-external-only', 'design/desktop-application-menu',
    'code/controlled-single-source-no-drift', 'code/control-feedback-loop-sample-test', 'code/command-single-model-keymap-menu',
  ],
  form: [
    'design/keyboard-avoidance-viewport', 'code/control-feedback-loop-sample-test', 'code/effect-no-self-write-or-signal-copy',
    'code/async-origin-and-resource-signal', 'code/sync-decisions-as-props', 'design/a11y-ax-role-name-and-events',
    'code/controlled-single-source-no-drift', 'code/async-explicit-states-error-ui', 'design/submit-inflight-and-error-near', 'design/form-field-and-indeterminate',
  ],
  list: [
    'code/stable-domain-keys', 'code/list-row-no-local-signal-or-snapshot', 'code/list-estimated-size-and-immutable', 'code/list-virtualization-runtime-probe',
    'code/no-signal-effect-in-binding-or-row', 'code/render-prop-functions-pure', 'design/scroll-edge-fading-not-mask',
    'design/alignment-scrollbar-edge', 'code/if-each-over-and-map', 'design/data-dense-selection-by-id',
  ],
  motion: [
    'design/motion-inventory-required', 'design/motion-no-recreate-in-binding', 'design/motion-reduce-compliance', 'design/motion-duration-token-and-budget',
    'design/motion-anim-transform-over-layout', 'design/motion-gesture-spring-velocity-and-tools', 'design/press-feedback-required',
    'design/hover-no-layout-shift-and-real-diff', 'code/ownership-cleanup-and-owner-scope', 'code/no-signal-effect-in-binding-or-row',
  ],
  copy: [
    'design/copy-ellipsis-period-case', 'design/copy-weak-button-and-filler', 'code/native-check-types-and-classes',
    'design/button-vs-link-external-only', 'design/space-start-end-rtl', 'code/native-check-types-and-classes',
  ],
  architecture: [
    'code/layer-downward-dependencies', 'code/store-private-signals', 'code/single-mount-root-flex-theme', 'code/ownership-cleanup-and-owner-scope',
    'code/context-read-in-owner-not-handler', 'code/no-dom-node-react-imports', 'code/async-origin-and-resource-signal', 'code/theme-token-source',
  ],
  api: [
    'code/rust-pub-struct-non-exhaustive-default', 'code/api-return-object-union-and-error-code', 'code/rust-shared-string-for-ui-text',
    'code/public-api-docs-complete', 'code/public-api-options-object-and-defaults', 'code/naming-callback-payload-object-and-tense',
    'code/nshm-api-compat-check', 'design/ui-limited-api', 'code/capabilities-hosts-and-denial-handling', 'code/platform-module-and-props-boundary',
  ],
  general: [
    'design/theme-before-screens', 'design/feature-compose-ui-only', 'design/color-semantic-only', 'design/a11y-ax-role-name-and-events',
    'design/a11y-keyboard-reach-and-activation', 'design/press-feedback-required', 'design/motion-inventory-required',
    'code/run-once-no-body-snapshot', 'code/no-body-destructure-props', 'code/layer-downward-dependencies', 'code/sync-decisions-as-props', 'code/stable-domain-keys',
  ],
}

const MOTION_TEMPLATE_MD = `## 动效清单（本屏幕）

| 变化类别 | 工具与 token | 减少动态效果（reducedMotion）下的行为 |
|---|---|---|
| 控件按下 / hover | （填：transition-transform，duration fast，active:scale 0.97 / hover 底色；无则写「无：理由」） | 立即完成、取消 scale |
| 图标或标签变化 | （填：切换而非跳变，base 240ms；无则写理由） | 直接替换 |
| 选中项移动（tabs/侧栏） | （填：单个选中背景滑动，timing ease-in-out base） | 直接跳变 |
| 到达或离开的内容（行/消息/toast） | （填：Motion 或 popupStartingStyle，方向与距离 4/8pt） | 不位移，直接显示 |
| 浮层打开/关闭（菜单/dialog/sheet） | （填：从触发器角长出，scale 0.97→1，leave 用 base/fast） | 立即出现/关闭 |
| 用户造成的布局变化（侧栏收起等） | （填：仅该次更新前调用 LayoutAnimation base） | 直接切换 |
| 拖动松手 | （填：1:1 跟随 + 松手 spring 带 velocity；无则写理由） | 直接到位 |
| 加载与进度 | （填：骨架脉动/内容淡出工具与 token；无则写理由） | 静态骨架 |
| 实时/连续内容 | （填：Shader/动画值或「无」） | Shader paused / 光标静止 |
`

const TSX_SNIPPETS = {
  screen: `import { Text, View } from "nsh";
import { Button } from "../ui/button";

export function ProjectPage(props: { projectName: string; onCreate: () => void }) {
  return (
    <View class="flex-1 bg-background p-4 gap-4">
      <View class="flex-row items-center justify-between">
        <Text class="text-xl font-semibold text-foreground">{props.projectName}</Text>
      </View>
      <Button variant="primary" size="md" onPress={props.onCreate}>新建项目</Button>
    </View>
  );
}`,
  list: `import { Text, View } from "nsh";
import { Button } from "../ui/button";

export function ProjectList(props: { items: { id: string; title: string }[]; selectedId: string | null; onSelect: (id: string) => void }) {
  return (
    <List each={props.items} estimatedItemSize={56} keyExtractor={(p) => p.id} class="flex-1">
      {(item) => (
        <Button
          variant={item().id === props.selectedId ? "secondary" : "ghost"}
          onPress={() => props.onSelect(item().id)}
          class="w-full"
        >
          <Text class="text-foreground">{item().title}</Text>
        </Button>
      )}
    </List>
  );
}`,
  overlay: `import { Text, View } from "nsh";
import { Dialog } from "../ui/dialog";
import { Button } from "../ui/button";

export function ConfirmDeleteDialog(props: { open: boolean; projectTitle: string; onOpenChange: (e: { open: boolean }) => void; onConfirmDelete: () => void }) {
  return (
    <Dialog open={props.open} onOpenChange={(e) => props.onOpenChange({ open: e.open })}>
      <View class="flex-col gap-4 p-4 bg-popover rounded-(--radius)">
        <Text class="text-lg text-popover-foreground">删除“{props.projectTitle}”？</Text>
        <View class="flex-row justify-end gap-2">
          <Button variant="ghost" onPress={() => props.onOpenChange({ open: false })}>取消</Button>
          <Button variant="danger" onPress={props.onConfirmDelete}>删除</Button>
        </View>
      </View>
    </Dialog>
  );
}`,
  form: `import { View, Text } from "nsh";
import { Switch } from "../ui/switch";

export function NotificationSetting(props: { enabled: boolean; onEnabledChange: (e: { enabled: boolean }) => void }) {
  return (
    <View class="flex-row items-center justify-between py-3 gap-3">
      <Text class="text-base text-foreground">消息通知</Text>
      <Switch checked={props.enabled} onChange={(e) => props.onEnabledChange({ checked: e.checked })} accessibilityLabel="消息通知" />
    </View>
  );
}`,
}

// 组件骨架直接采用官方方案中已通过 nsh check 与全量 audit_project 零 findings 验证的 ui/button.tsx
const UI_COMPONENT_SNIPPET = getOfficialStyleScheme().starterKit.files['ui/button.tsx'].content

const RUST_SNIPPET = `use nsh_core::prelude::*;
use nsh_base::theme;

pub fn project_row(props: &RowProps, cx: Scope<RowEvent>) -> impl IntoElement {
    // props 在闭包绑定处读取，组件体只运行一次
    view()
        .flex_row()
        .items_center()
        .justify_between()
        .p_4()
        .gap_3()
        .child(text(move || props.title.get()).text_color(move || theme().foreground))
}
`

function inferKind(goal, kind) {
  if (kind) return kind
  const g = String(goal || '').toLowerCase()
  if (/弹窗|浮层|菜单|下拉|对话框|dialog|popover|menu|sheet|select/.test(g)) return 'overlay'
  if (/列表|表格|长列表|list|table|虚拟/.test(g)) return 'list'
  if (/动效|动画|过渡|按下反馈|motion|animat|transition/.test(g)) return 'motion'
  if (/表单|输入框|设置项|switch|checkbox|form/.test(g)) return 'form'
  if (/组件|button|封装.*控件|ui 控件/.test(g)) return 'component'
  if (/命名|公共 api|导出|nshm|props 设计/.test(g)) return 'api'
  if (/文案|翻译|多语言|i18n|省略号|按钮文字/.test(g)) return 'copy'
  if (/架构|store|状态|目录|挂载|依赖/.test(g)) return 'architecture'
  return 'general'
}

/** 读取真实项目画像：theme token 名与 ui 组件 variant/size 选项（供指导时优先复用已有组件）。 */
export function readProjectProfile(projectPath) {
  const appRoot = findManifestDir(projectPath)
  const nshJson = JSON.parse(fs.readFileSync(path.join(appRoot, 'nsh.json'), 'utf8'))
  const mode = nshJson.root ? 'rust' : 'tsx'

  const themeTokens = new Set()
  if (nshJson.tailwind?.colors) Object.keys(nshJson.tailwind.colors).forEach((k) => themeTokens.add(k))
  if (typeof nshJson.theme === 'string') {
    const tf = path.resolve(appRoot, nshJson.theme)
    if (tf.endsWith('.json') && fs.existsSync(tf)) {
      try {
        const obj = JSON.parse(fs.readFileSync(tf, 'utf8'))
        if (obj.cssVars?.light) {
          for (const k of Object.keys(obj.cssVars.light)) {
            const v = obj.cssVars.light[k]
            if (typeof v === 'string' || typeof v === 'number') themeTokens.add(k.replace(/^--/, ''))
          }
        }
        if (obj.colors) Object.keys(obj.colors).forEach((k) => themeTokens.add(k))
      } catch { /* 非标准 JSON 主题时跳过 */ }
    }
  }

  const uiComponents = []
  const uiDirs = ['ui', 'src/ui']
  const allFiles = walkSourceFiles(appRoot, { extensions: ['.tsx', '.ts', '.jsx'], includeTests: false })
    .filter((rel) => isUiLayerFile(rel, uiDirs) && !/(^|\/)index\.(tsx?)$/.test(rel))
  for (const rel of allFiles) {
    const text = fs.readFileSync(path.join(appRoot, rel), 'utf8')
    const parsed = parseSource(rel, text)
    const unit = { parsed, relPath: rel }
    const decls = collectTypeDecls(parsed.sf)
    for (const c of extractExportedComponents(unit, true)) {
      const vField = c.fields.find((f) => f.name === 'variant')
      const sField = c.fields.find((f) => f.name === 'size')
      uiComponents.push({
        name: c.name,
        file: rel,
        variantOptions: vField ? resolveStringUnion(vField.typeNode, decls) : null,
        sizeOptions: sField ? resolveStringUnion(sField.typeNode, decls) : null,
        propCount: c.fields.length,
      })
    }
  }

  const hints = []
  if (uiComponents.length) {
    hints.push('项目已存在 ui 组件（直接复用它们的 variant/size，不要在页面给 ui 控件传颜色/圆角覆盖）：' + uiComponents.map((c) => `${c.name}(${c.variantOptions ? `variant: ${c.variantOptions.join('|')}` : '无 variant'}${c.sizeOptions ? `, size: ${c.sizeOptions.join('|')}` : ''})`).join('；'))
  } else {
    hints.push('项目尚未发现 ui/ 组件导出。指南要求页面之前先在 ui/ 或 src/ui/ 封装核心样式化控件（Button/Input/Switch/Select/Dialog 等，基于 nsh/base）。')
  }
  if (themeTokens.size) {
    hints.push(`当前主题已有颜色 token（可写 bg-<token>/text-<token>/token("<token>")）：${[...themeTokens].slice(0, 40).join(', ')}。缺角色先在主题文件 light 与 dark 中添加。`)
  }

  return {
    appRoot,
    mode,
    hasDesignMd: fs.existsSync(path.join(appRoot, 'DESIGN.md')),
    themeTokens: [...themeTokens].sort(),
    uiComponents,
    hints,
  }
}

export function buildGuidanceBrief(args) {
  const goal = String(args.goal || '').trim()
  if (!goal) throw Object.assign(new Error('guide_advise 需要 goal（这次要做什么，例如「做一个带分组和搜索的设置页」）'), { code: 'ERR_INVALID_PARAMS' })
  const kind = inferKind(goal, args.kind)
  const budgetSpecified = args.maxChars !== undefined && args.maxChars !== null
  const maxChars = budgetSpecified ? Number(args.maxChars) : 48_000

  // 1) 规则选择：种子规则顺序优先 + 关键词补充（保证硬规则一定在场）
  const extraNewSeeds = ['design/ui-limited-api', 'design/ui-wraps-counterpart', 'design/press-feedback-required', 'design/ui-layer-location']
  const seedIds = [...new Set([...(KIND_SEEDS[kind] || KIND_SEEDS.general), ...(args.projectStage === 'new' || (!args.projectStage && !args.projectPath) ? extraNewSeeds : [])])]
  const seedRules = seedIds.map((id) => getRuleById(id)).filter(Boolean)
  const kwRes = searchRules({ query: goal, limit: 12 })
  const mergedMap = new Map()
  for (const r of [...seedRules, ...kwRes.rules]) if (!mergedMap.has(r.id)) mergedMap.set(r.id, r)
  const allRelevant = [...mergedMap.values()]

  // must 规则放 mustRules，should 规则放 shouldRules（各附可执行性说明）
  const mustRules = allRelevant.filter((r) => r.level === 'must').map((r) => ({
    id: r.id, guide: r.guide, level: r.level, title: r.title, rule: r.quote, sourceLines: r.lines,
    verifiedBy: r.mode === 'auto' ? `脚本/样例测试自动判定（${r.engine}）` : r.mode === 'proxy' ? '启发式提示 + 需确认' : '人工复核',
  }))
  const shouldRules = allRelevant.filter((r) => r.level === 'should').map((r) => ({
    id: r.id, guide: r.guide, level: r.level, title: r.title, rule: r.quote, sourceLines: r.lines,
  }))

  // 2) 项目画像（可选）
  let projectContext = null
  if (args.projectPath) {
    try {
      projectContext = readProjectProfile(args.projectPath)
    } catch (e) {
      projectContext = { error: `读取项目画像失败：${e.message}` }
    }
  }

  // 项目阶段：显式 projectStage 优先；给了 projectPath 时看目录里有没有 nsh.json；未给时默认按新项目给出完整官方起步包
  const projectStage = args.projectStage === 'new' || args.projectStage === 'existing'
    ? args.projectStage
    : args.projectPath
      ? (fs.existsSync(path.join(path.resolve(args.projectPath), 'nsh.json')) ? 'existing' : 'new')
      : 'new'

  const mode = args.mode || (projectContext?.mode === 'rust' ? 'rust' : 'tsx')
  const languageDecision = buildLanguageDecision(mode, args.platforms || [])
  const officialStyleScheme = structuredClone(getOfficialStyleScheme())
  const includeStarterFiles = args.includeStarterFiles !== undefined ? Boolean(args.includeStarterFiles) : (projectStage === 'new' || !projectContext || projectContext.uiComponents?.length === 0)
  const rawKitFiles = officialStyleScheme.starterKit.files || {}
  if (!includeStarterFiles || (mode === 'rust' && args.includeStarterFiles !== true)) {
    const fileSummaries = Object.fromEntries(Object.entries(rawKitFiles).map(([k, v]) => [k, { purpose: v.purpose, chars: v.content.length }]))
    const isRustModeWithoutExplicitTsx = mode === 'rust' && args.includeStarterFiles !== true
    officialStyleScheme.starterKit = {
      language: 'tsx',
      note: isRustModeWithoutExplicitTsx
        ? '当前为纯 Rust（mode="rust"）方案：不要把下列 TSX 文件当 Rust 代码落盘。Rust 项目的 nsh.json 用 realRustNshJson（"rust":"."、"root":"App"），目录结构见 officialCodingScheme.rustTemplateVerified；Rust 样式写法参考 rustStyleStarter，TSX 模板仅作对照参考（传 includeStarterFiles: true 可取全文）。'
        : '项目已有 ui 组件层，优先复用 projectContext 中列出的现有组件与 variant/size；下方列出官方 TSX 参考起步模板清单，需要原文时传 includeStarterFiles: true 重新调用 guide_advise。',
      nshJsonPatch: officialStyleScheme.starterKit.nshJsonPatch,
      ...(isRustModeWithoutExplicitTsx ? { realRustNshJson: { rust: '.', root: 'App' } } : {}),
      filesSummary: fileSummaries,
    }
  }

  const officialCodingScheme = { ...OFFICIAL_CODING_SCHEME, languageDecision }

  // 3) 起步代码骨架与动效模板
  let snippets = {}
  if (mode === 'rust') {
    snippets = { tsxNote: '当前按 Rust 模式给出骨架', rust: RUST_SNIPPET, rustNote: '文本绑定写 move || props.title.get()；主题色写 move || theme().foreground' }
  } else {
    const s = kind === 'component' ? UI_COMPONENT_SNIPPET : (TSX_SNIPPETS[kind] || TSX_SNIPPETS.screen)
    snippets = { tsx: s, fileName: kind === 'component' ? 'ui/button.tsx' : kind === 'overlay' ? 'components/ConfirmDialog.tsx' : kind === 'list' ? 'components/ProjectList.tsx' : 'pages/ProjectPage.tsx' }
  }

  const verificationPlan = [
    '草稿阶段：把写好的文件或代码片段传给 MCP `guide_check_code`（内存毫秒级）做与审计同口径的静态预检。',
    '组件级：给新增的 ui 组件调用 `audit_component_samples` 生成并运行样本测试（几何/部件/对比度/无障碍/禁用契约）。',
    '完成前：在项目根运行 `nsh check --format json` 与 `nsh build`（看 bundler warn），并用 `audit_project`（默认 fast）跑原生门禁 + 静态 + 无头场景样例测试。',
    '动效清单：把 DESIGN.md 的动效清单逐行与运行结果核对；无障碍「读屏软件实测」组需按指南在至少一个目标平台用 VoiceOver/TalkBack 人工完成。',
  ]

  const brief = {
    taskKind: kind,
    kindLabel: KIND_LABELS[kind] || kind,
    goal,
    projectStage,
    headlineDirectives: [
      '组件分层：nsh（View/Text/Scroll/List 原语）+ nsh/base（无外观行为基元）→ 你的 ui/ 样式组件层（variant/size/状态）→ pages/ 功能页面。官方不带皮肤成品组件库，Shadcn 模式由你拥有 ui/ 代码。',
      '新项目默认语言与样式：TypeScript + TSX（nsh init --template ts）+ Tailwind class（不是 className）+ theme.json 语义 token；禁止裸 hex、调色板类（如 bg-zinc-100）与任意值尺寸。',
      'pages/ 规则：只用 ui/ 组件和 nsh 布局原语组合，不直接 import nsh/base 控件、不写颜色/圆角/字号样式；NavStack/NavPage 由 App.tsx 外壳组合（NavPage 提供 title + header）。',
      'ui/ 规则：每个控件封装对应的 nsh/base 元素（不要 View onPress 手搭 Button/Tabs/Select），只暴露 variant、size、状态与 slot；官方无内置 Badge/Field/IconButton/Textarea/Icon，需在 ui/ 自建（模板见 starterKit）。',
      '先主题后页面：先在 nsh.json 配 "theme" 与 theme.json（cssVars.light/dark 不带 -- 的 token 键），建好 ui/ 核心组件与 Gallery 页，再写 pages/ 和 store.ts，并同步更新 App.test.tsx 与 DESIGN.md。',
    ],
    targetPlatforms: args.platforms || ['ios', 'android', 'desktop/web'],
    projectContext,
    officialCodingScheme,
    officialStyleScheme,
    mustRules,
    shouldRules,
    motionInventoryTemplate: kind === 'motion' || kind === 'screen' || kind === 'general' || kind === 'overlay' || kind === 'form' ? MOTION_TEMPLATE_MD : undefined,
    starterSnippets: snippets,
    verificationPlan,
    budget: { maxChars, mustRulesPreserved: true, trimmedShouldRules: 0, trimmedSections: [] },
  }

  // 4) 预算裁剪：先裁 shouldRules，再裁骨架（非 must），绝不动 mustRules 与 must 的原文依据
  let serialized = JSON.stringify(brief)
  if (serialized.length > maxChars) {
    while (serialized.length > maxChars && brief.shouldRules.length > 0) {
      brief.shouldRules.pop()
      brief.budget.trimmedShouldRules++
      serialized = JSON.stringify(brief)
    }
    if (serialized.length > maxChars && brief.motionInventoryTemplate) {
      delete brief.motionInventoryTemplate
      brief.budget.trimmedSections.push('motionInventoryTemplate')
      serialized = JSON.stringify(brief)
    }
    if (serialized.length > maxChars) {
      brief.starterSnippets = { note: '因 maxChars 预算过小省略任务示例骨架；mustRules 全部保留（ui/button 官方模板在 officialStyleScheme.starterKit 中可优先保留）。' }
      brief.budget.trimmedSections.push('starterSnippets')
      serialized = JSON.stringify(brief)
    }
    if (serialized.length > maxChars && brief.officialStyleScheme?.starterKit?.files) {
      const files = brief.officialStyleScheme.starterKit.files
      const keepPaths = ['theme.json', 'ui/button.tsx']
      brief.officialStyleScheme.starterKit = {
        ...brief.officialStyleScheme.starterKit,
        files: Object.fromEntries(Object.entries(files).filter(([k]) => keepPaths.includes(k))),
        omittedFiles: Object.keys(files).filter((k) => !keepPaths.includes(k)),
        note: `因 maxChars=${maxChars} 预算只保留 theme.json 与 ui/button.tsx 原文；其余官方起步文件可传 includeStarterFiles 或更大 maxChars 获取。`,
      }
      brief.budget.trimmedSections.push('starterKitExtraFiles')
      serialized = JSON.stringify(brief)
    }
  }

  // 记录最终序列化大小（收敛自引用数字位数），便于调用方判断预算是否装下
  for (let i = 0; i < 3; i++) {
    const n = JSON.stringify(brief).length
    if (brief.budget.serializedChars === n) break
    brief.budget.serializedChars = n
  }
  return brief
}
