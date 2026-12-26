import { getRuleById } from '../rules/registry.mjs'
import { NEW_PROJECT_CHECKLIST_ITEMS } from './official-scheme.mjs'

const PRE_CODE = [
  { id: 'task-primary', text: '用户的主要任务是什么？一句话说清，不靠卡片网格或组件目录当起点。', sourceLines: '设计 140-152', verification: 'manual', ruleIds: ['design/native-before-novel', 'design/review-manual-8-questions'] },
  { id: 'task-object', text: '用户正在查看或修改的对象是什么？入口与对象命名用领域名词。', sourceLines: '设计 143, 1038', verification: 'proxy', ruleIds: ['design/copy-weak-button-and-filler'] },
  { id: 'task-immediate-actions', text: '哪些操作必须立即可见？主操作保持可见，低频次要命令再进 Menu / ContextMenu。', sourceLines: '设计 144, 684, 771', verification: 'proxy', ruleIds: ['design/no-essential-hover-only-action'] },
  { id: 'task-decision-info', text: '做决定需要哪些信息？结果摘要与当前状态是否足够清楚（不能只有角落小数字）。', sourceLines: '设计 145, 152-154', verification: 'manual', ruleIds: ['design/review-manual-8-questions'] },
  { id: 'task-states', text: '空、加载、错误、离线、只读和无权限状态是否都有设计？加载是否对应真实等待？', sourceLines: '设计 146, 527, 1385', verification: 'proxy', ruleIds: ['design/submit-inflight-and-error-near', 'design/data-dense-selection-by-id', 'code/async-explicit-states-error-ui'] },
  { id: 'task-input-paths', text: '完整流程的键盘、触摸与读屏路径怎么走？组内方向键、Enter/Space、Escape、读屏名称是否成立？', sourceLines: '设计 147, 1265-1273', verification: 'auto', ruleIds: ['design/a11y-keyboard-reach-and-activation', 'design/a11y-ax-role-name-and-events'] },
  { id: 'task-host-platforms', text: '界面显示在哪里（独立应用还是宿主应用内）？支持哪几类平台（Desktop/Web、iOS/Android、TUI）？', sourceLines: '设计 88, 148', verification: 'auto', ruleIds: ['design/tokens-light-dark', 'design/i18n-navpage-dual-title-header', 'code/platform-module-and-props-boundary'] },
  { id: 'task-foundations', text: '项目是否已有主题语义 token 与 ui 层？缺的 token/variant 先加进所属层，不在页面临时手搭。', sourceLines: '设计 31-54; 编码 20-25', verification: 'auto', ruleIds: ['design/theme-before-screens', 'design/feature-compose-ui-only', 'design/ui-limited-api'] },
]

const MOTION_INVENTORY = [
  { id: 'mi-press-hover', text: '类别 1：每个控件的按下和 hover（如 Button 0.97、IconButton 0.95，hover 淡底色 120ms 且不挤邻居）。', sourceLines: '设计 864, 915-916, 1338-1339', verification: 'auto', ruleIds: ['design/press-feedback-required', 'design/hover-no-layout-shift-and-real-diff', 'design/motion-inventory-required'] },
  { id: 'mi-glyph-label', text: '类别 2：变化的图标或标签（播放/暂停、发送/停止、计数）——图标切换而非跳变（旧缩淡出新长出约 240ms），标签上升几点淡入。', sourceLines: '设计 865, 917-918', verification: 'auto', ruleIds: ['design/motion-inventory-required'] },
  { id: 'mi-selection', text: '类别 3：移动的选中项（tabs、侧栏当前项、分段控件）——一个选中背景滑动过去，不是每个条目各自开关背景。', sourceLines: '设计 866, 937', verification: 'proxy', ruleIds: ['design/motion-inventory-required', 'design/selection-persists-and-ax'] },
  { id: 'mi-arrive-leave', text: '类别 4：到达或离开的内容（页面、列表行、消息、结果、toast）——写清工具（Motion / *StartingStyle / *EndingStyle）与进入/离开方向。', sourceLines: '设计 848, 867, 935-938', verification: 'proxy', ruleIds: ['design/motion-inventory-required'] },
  { id: 'mi-overlays', text: '类别 5：打开或关闭的界面（菜单、popover、对话框、sheet、面板）——弹层从触发器角长出，离开更快；对话框约 0.97 + 上升 10pt。', sourceLines: '设计 848, 868, 935-936', verification: 'proxy', ruleIds: ['design/motion-inventory-required', 'design/overlay-minimal-and-dismiss-focus'] },
  { id: 'mi-layout-change', text: '类别 6：因用户操作而改变的布局（侧栏收起、增删条目、断点）——仅那次更新前调用 LayoutAnimation，不在每次 resize 都做。', sourceLines: '设计 853, 869, 941', verification: 'proxy', ruleIds: ['design/motion-inventory-required'] },
  { id: 'mi-gesture-release', text: '类别 7：松手的拖动、滑动或抛出——拖动 1:1 跟随指针，松手把 velocity 交给 spring/decay，被打断从当前值继续。', sourceLines: '设计 870, 945-953', verification: 'auto', ruleIds: ['design/motion-gesture-spring-velocity-and-tools'] },
  { id: 'mi-loading', text: '类别 8：加载和进度（骨架屏脉动、流式回复、spinner）——加载过渡而非突然出现，骨架缓慢脉动且内容在其上淡出。', sourceLines: '设计 871, 939', verification: 'proxy', ruleIds: ['design/motion-inventory-required', 'code/async-explicit-states-error-ui'] },
  { id: 'mi-realtime', text: '类别 9：实时或连续的内容（播放、录音、正在生成的回复）——适合时考虑带 uniforms 的 Shader，无变化时 paused。', sourceLines: '设计 854, 872, 960-965', verification: 'auto', ruleIds: ['design/shader-paused-and-hidden', 'design/motion-inventory-required'] },
  { id: 'mi-tokens-reduce', text: '每一行都标明所用工具与动效 token（instant/fast/base/slow/slower 或自定义 motion token）以及减少动态效果（reducedMotion）下的行为。', sourceLines: '设计 873-874, 896-905, 989', verification: 'auto', ruleIds: ['design/motion-inventory-required', 'design/motion-duration-token-and-budget', 'design/motion-reduce-compliance'] },
  { id: 'mi-not-all-fade', text: '清单不能每行都只是「淡入 / hover 变色」；允许写「无」但必须附理由（如每秒更新多次的密集数字）。', sourceLines: '设计 877', verification: 'auto', ruleIds: ['design/motion-inventory-required'] },
  { id: 'mi-created-once', text: '动效创建纪律：motion 只在组件体创建一次绑定样式；优先 opacity/transform 而非每帧动画宽高；不在绑定/行函数里创建 motion 或每帧 signal。', sourceLines: '设计 980-983; 编码 1039-1040', verification: 'auto', ruleIds: ['design/motion-no-recreate-in-binding', 'design/motion-anim-transform-over-layout'] },
  { id: 'mi-verify-running', text: '完成前在运行中的应用里逐条验证（审计样例测试负责能机器测的部分，最终截图与动效主观感受由人复核）。', sourceLines: '设计 875, 1364', verification: 'manual', ruleIds: ['design/motion-inventory-required'] },
]

// 设计指南行 1295–1386 共 15 个粗体分组标题（第 14 个标题行 1378 带括号尾注，完整列表经原文脚本核对）。
export const FINISHING_GROUP_TITLES = [
  '圆角',
  '字体',
  '间距与 gap',
  '对齐',
  '颜色与界面层次',
  'Hover',
  '按下',
  '`ui` 层',
  '组件标准',
  '其他状态',
  '动效与声音',
  '无障碍与键盘（阻断项）',
  '平台',
  'Liquid Glass 与半透明表面',
  '平台与内容状态',
]

const FINISHING_GROUPS = [
  {
    group: '圆角', lines: '1295-1300',
    ruleIds: ['design/radius-scale-membership', 'design/radius-inner-outer-order', 'design/radius-concentric', 'design/radius-clips-surface'],
    manual: ['肉眼检查代表性屏幕的同心曲线观感与自定义 token 比例是否符合产品风格'],
  },
  {
    group: '字体', lines: '1302-1307',
    ruleIds: ['design/font-token-scale-only', 'design/font-per-screen-scale-and-min12', 'design/font-ui-vs-mono-and-tracking', 'design/i18n-adapt-fontscale-rtl-contrast-matrix'],
    manual: ['确认粗体与强调色的克制程度符合产品层级（指南要求粗体稀缺，机器只统计字重档数）'],
  },
  {
    group: '间距与 gap', lines: '1309-1313',
    ruleIds: ['design/spacing-scale-membership', 'design/feature-no-visual-styling', 'design/space-start-end-rtl', 'design/space-no-offset-fudge'],
    manual: ['判断 label-control < group < section 的间距递增是否符合真实语义分组（工具输出实测间距分布辅助）'],
  },
  {
    group: '对齐', lines: '1315-1322',
    ruleIds: ['design/alignment-sibling-spines', 'design/alignment-icon-slot-stable', 'design/alignment-hairline-once', 'design/alignment-scrollbar-edge', 'design/space-no-offset-fudge'],
    manual: ['确认基线对齐与滚动条贴尾端在实际像素截图上的视觉表现'],
  },
  {
    group: '颜色与界面层次', lines: '1324-1328',
    ruleIds: ['design/color-semantic-only', 'design/tokens-light-dark', 'design/color-status-and-badge-scarcity', 'design/surface-elevation-and-radius-family'],
    manual: ['在浅/深自定义主题和宿主主题下确认色彩平衡与主操作稀缺感'],
  },
  {
    group: 'Hover', lines: '1330-1335',
    ruleIds: ['design/hover-no-layout-shift-and-real-diff', 'design/hover-token-contrast-not-colliding', 'design/variant-state-tokens-complete', 'design/no-essential-hover-only-action'],
    manual: ['确认触摸设备点击后不残留 hover（需真机或平台目标检查）'],
  },
  {
    group: '按下', lines: '1337-1342',
    ruleIds: ['design/press-feedback-required', 'design/press-scale-target-values', 'design/a11y-states-and-disabled-contract'],
    manual: ['确认按下状态覆盖整个点击区域、外部松开取消不触发（业务回调取消行为需场景步骤）'],
  },
  {
    group: '`ui` 层', lines: '1344-1351',
    ruleIds: ['design/theme-before-screens', 'design/ui-layer-location', 'design/ui-limited-api', 'design/feature-compose-ui-only', 'design/feature-no-visual-styling', 'design/ui-wraps-counterpart', 'design/ui-select-not-popover', 'design/icons-via-icon-component', 'design/pointer-cursor-rules', 'design/ui-showcase-page'],
    manual: ['在 ui gallery 页面对照全部 variant/size/状态截图审阅整体家族一致性'],
  },
  {
    group: '组件标准', lines: '1353-1356',
    ruleIds: ['design/component-size-prop-drives-geometry', 'design/variant-state-tokens-complete', 'design/surface-elevation-and-radius-family', 'design/i18n-adapt-fontscale-rtl-contrast-matrix'],
    manual: ['确认同尺寸按钮/输入框/select/工具栏跨页面视觉 padding 一致（可配置 alignSelectors 自动测）'],
  },
  {
    group: '其他状态', lines: '1358-1361',
    ruleIds: ['design/a11y-focus-visible-state', 'design/icon-button-square-and-name', 'design/icons-single-family-and-size', 'design/selection-persists-and-ax'],
    manual: ['肉眼区分 loading 与 disabled、selected 与 hover 的辨识度'],
  },
  {
    group: '动效与声音', lines: '1363-1366',
    ruleIds: ['design/motion-inventory-required', 'design/motion-duration-token-and-budget', 'design/motion-reduce-compliance', 'design/sound-restraint-runtime-audio'],
    manual: ['确认运动是否「解释了变化」而非无理由运动；静音环境下界面理解完整性'],
  },
  {
    group: '无障碍与键盘（阻断项）', lines: '1368-1371',
    ruleIds: ['design/a11y-keyboard-reach-and-activation', 'design/a11y-focus-visible-state', 'design/a11y-ax-role-name-and-events', 'design/color-not-only-cue', 'design/i18n-adapt-fontscale-rtl-contrast-matrix'],
    manual: ['至少在一个目标上用平台读屏软件（VoiceOver/TalkBack/Narrator/Orca）完整操作主要任务（指南硬性要求，机器读 AX 树不能替代真读屏）'],
  },
  {
    group: '平台', lines: '1373-1376',
    ruleIds: ['design/mobile-touch-targets', 'design/i18n-navpage-dual-title-header', 'design/desktop-titlebar-theme-fit', 'design/desktop-application-menu', 'design/tui-cell-and-keyboard', 'design/macos-settings-and-dock-details'],
    manual: ['按实际发布目标平台跑一遍真机/模拟器交互'],
  },
  {
    group: 'Liquid Glass 与半透明表面', lines: '1378-1382',
    ruleIds: ['design/liquid-glass-no-nested', 'design/liquid-glass-interactive-unobscured', 'design/liquid-glass-platform-fallbacks', 'design/liquid-glass-window-material-base', 'design/glass-continuous-corners-and-hover-wash'],
    manual: ['在激活与非激活窗口、复杂壁纸和深浅色下检查玻璃通透度（需真实窗口/壁纸环境）'],
  },
  {
    group: '平台与内容状态', lines: '1384-1386',
    ruleIds: ['design/i18n-adapt-fontscale-rtl-contrast-matrix', 'design/data-dense-selection-by-id', 'code/async-explicit-states-error-ui'],
    manual: ['设计评审确认空状态、加载、错误与长内容状态「设计过」而不只是不崩'],
  },
]

const ACCESSIBILITY_ITEMS = [
  { id: 'ax-all-actions', text: '所有 action 都能通过键盘、触摸和读屏软件到达和执行', sourceLines: '设计 1279', verification: 'auto', ruleIds: ['design/a11y-keyboard-reach-and-activation', 'design/a11y-ax-role-name-and-events'] },
  { id: 'ax-focus-order', text: 'focus 顺序符合视觉与任务顺序', sourceLines: '设计 1280', verification: 'auto', ruleIds: ['design/a11y-keyboard-reach-and-activation'] },
  { id: 'ax-focus-visible-restore', text: 'focus 始终可见，overlay 关闭后正确恢复', sourceLines: '设计 1281', verification: 'auto', ruleIds: ['design/a11y-focus-visible-state', 'design/overlay-minimal-and-dismiss-focus'] },
  { id: 'ax-name-tooltip', text: 'control 有无障碍名称；仅图标 control 仅在含义、范围或快捷键需要解释时使用 tooltip', sourceLines: '设计 1282', verification: 'auto', ruleIds: ['design/a11y-ax-role-name-and-events'] },
  { id: 'ax-contrast', text: '文字与有意义边界对比度充足', sourceLines: '设计 1283', verification: 'auto', ruleIds: ['design/i18n-adapt-fontscale-rtl-contrast-matrix'] },
  { id: 'ax-not-color-only', text: '状态不只依赖颜色', sourceLines: '设计 1284', verification: 'proxy', ruleIds: ['design/color-not-only-cue'] },
  { id: 'ax-disabled-readonly', text: 'disabled 与 read-only 可区分', sourceLines: '设计 1285', verification: 'auto', ruleIds: ['design/a11y-states-and-disabled-contract'] },
  { id: 'ax-label-near', text: 'label、error、description 靠近对应 control', sourceLines: '设计 1286', verification: 'proxy', ruleIds: ['design/form-field-and-indeterminate'] },
  { id: 'ax-long-rtl-font', text: '长翻译、从右到左和更大字体下仍可用', sourceLines: '设计 1287', verification: 'auto', ruleIds: ['design/i18n-adapt-fontscale-rtl-contrast-matrix'] },
  { id: 'ax-screen-reader', text: '每个操作都能只用键盘（焦点可见）和读屏软件完成', sourceLines: '设计 1288', verification: 'manual', ruleIds: ['design/a11y-keyboard-reach-and-activation'] },
  { id: 'ax-touch-target', text: '触摸目标在 iOS 上至少 44 × 44pt、在 Android 上至少 48 × 48dp，pointer target 仍舒适', sourceLines: '设计 1289', verification: 'auto', ruleIds: ['design/mobile-touch-targets'] },
]

// 编码指南行 1112–1122 原文恰好 11 条 bullet，逐条对应
const IMPLEMENTATION_ITEMS = [
  { id: 'impl-owner', text: '状态与副作用的归属是否明确', ruleIds: ['code/store-private-signals', 'code/ownership-cleanup-and-owner-scope', 'code/async-origin-and-resource-signal', 'code/layer-downward-dependencies'] },
  { id: 'impl-unit-props', text: '普通函数与组件是否有意选择，props 和 signal 是否在使用处读取', ruleIds: ['code/run-once-no-body-snapshot', 'code/no-body-destructure-props', 'code/tsx-unit-choice-plain-vs-persistent'] },
  { id: 'impl-keys', text: '重复元素是否使用稳定的、基于领域的 key 和测试 id', ruleIds: ['code/stable-domain-keys'] },
  { id: 'impl-tokens', text: '主题 token 与 Tailwind 刻度是否替代孤立的视觉字面量', ruleIds: ['code/theme-token-source', 'design/radius-scale-membership', 'design/spacing-scale-membership', 'design/font-token-scale-only'] },
  { id: 'impl-input-overlay', text: '按压、键盘快捷键、焦点、禁用状态与浮层是否共同工作', ruleIds: ['design/press-feedback-required', 'code/command-single-model-keymap-menu', 'design/a11y-keyboard-reach-and-activation', 'design/a11y-states-and-disabled-contract', 'design/overlay-minimal-and-dismiss-focus'] },
  { id: 'impl-sync-prop', text: '系统需要立即回答的决定是否是事先设置的 prop', ruleIds: ['code/sync-decisions-as-props'] },
  { id: 'impl-async-states', text: '加载、空、错误、取消路径是否存在', ruleIds: ['code/async-explicit-states-error-ui', 'design/data-dense-selection-by-id', 'design/submit-inflight-and-error-near'] },
  { id: 'impl-list', text: '长数据是否使用 List，每个条目的状态是否放在数据中', ruleIds: ['code/list-row-no-local-signal-or-snapshot', 'code/list-virtualization-runtime-probe', 'code/list-estimated-size-and-immutable'] },
  { id: 'impl-api', text: '公开 API 的新增是否只做放宽，并保持依赖方向与封装', ruleIds: ['code/rust-pub-struct-non-exhaustive-default', 'code/api-return-object-union-and-error-code', 'code/nshm-api-compat-check', 'code/layer-downward-dependencies'] },
  { id: 'impl-tests-layer', text: '测试是否在适当的层证明行为，既在无界面环境中，也在改动涉及的平台上', ruleIds: ['code/test-strategy-behavior-and-selectors', 'code/test-and-lint-native-gates'] },
  { id: 'impl-lint-check', text: '格式化、Clippy、nsh check、针对性的测试与相关示例是否通过', ruleIds: ['code/native-check-types-and-classes', 'code/native-build-bundle-errors-and-warnings', 'code/test-and-lint-native-gates', 'code/no-broad-allow-or-ts-ignore'] },
]

export function getChecklistRaw(kind) {
  switch (kind) {
    case 'pre-code':
      return { kind, title: '画界面/写代码之前的任务与基础核对（设计「从用户任务开始」）', items: PRE_CODE }
    case 'motion-inventory':
      return { kind, title: '屏幕动效清单模板与规则（设计「动效清单（必做）」9 类 + 纪律）', items: MOTION_INVENTORY }
    case 'finishing': {
      const groups = FINISHING_GROUPS.map((g) => {
        const ruleIds = [...new Set(g.ruleIds)]
        return { group: g.group, sourceLines: `设计 ${g.lines}`, ruleIds, manual: g.manual }
      })
      return {
        kind,
        title: '完成检查清单（设计指南行 1291–1386 原文 15 组；没有检查的组不算通过）',
        groups,
        flatItems: groups.flatMap((g) => [
          ...g.ruleIds.map((rid) => ruleItem(rid, g.group, `设计 ${FINISHING_GROUPS.find((x) => x.group === g.group).lines}`)),
          ...g.manual.map((text, i) => ({
            id: `${g.group}-manual-${i + 1}`,
            group: g.group,
            text,
            sourceLines: g.sourceLines,
            verification: 'manual',
            ruleIds: ['design/finishing-groups-coverage-honesty'],
          })),
        ]),
      }
    }
    case 'accessibility':
      return { kind, title: '无障碍检查表（设计指南行 1275–1289 原文 11 项，任何一项不通过都不能完成）', items: ACCESSIBILITY_ITEMS }
    case 'new-project': {
      return {
        kind,
        title: '新项目官方样式与编码方案落地核对清单（基于官方设计/编码指南与 nsh 0.11 实测起步模板）',
        items: NEW_PROJECT_CHECKLIST_ITEMS.map((it) => {
          const modes = it.ruleIds.map((rid) => getRuleById(rid)?.mode || 'manual')
          return {
            ...it,
            verification: modes.every((m) => m === 'auto') ? 'auto' : modes.some((m) => m === 'manual') ? 'manual' : 'proxy',
          }
        }),
      }
    }
    case 'implementation':
      return {
        kind,
        title: '编码实现检查表（编码指南「实现检查表」行 1112–1122 原文 11 项）',
        items: IMPLEMENTATION_ITEMS.map((it) => {
          const modes = it.ruleIds.map((rid) => getRuleById(rid)?.mode || 'manual')
          return {
            ...it,
            // 混合规则里只要含启发式 proxy 项，整体就标 proxy，不虚报为纯 auto
            verification: modes.every((m) => m === 'auto') ? 'auto' : modes.some((m) => m === 'manual') ? 'manual' : 'proxy',
            sourceLines: '编码 1112-1122',
          }
        }),
      }
    default:
      throw Object.assign(new Error(`未知检查表类型 "${kind}"，可选：pre-code / motion-inventory / finishing / accessibility / implementation / new-project`), { code: 'ERR_INVALID_PARAMS' })
  }
}

function ruleItem(ruleId, group, sourceLines) {
  const r = getRuleById(ruleId)
  if (!r) throw new Error(`内部检查表配置错误：规则 ${ruleId} 不在台账中`)
  return {
    id: `${group}-${ruleId.split('/')[1]}`,
    group,
    text: r.title,
    sourceLines,
    verification: r.mode === 'auto' ? 'auto' : r.mode === 'proxy' ? 'proxy' : 'manual',
    ruleIds: [ruleId],
  }
}

export function buildChecklistResult({ kind, group, maxItems }) {
  const data = getChecklistRaw(kind)
  let items = (data.kind === 'finishing' ? data.flatItems : data.items).map((it) => ({
    ...it,
    ruleIds: it.ruleIds.map((rid) => {
      if (!getRuleById(rid)) throw new Error(`内部检查表配置错误：规则 ${rid} 不在台账中`)
      return rid
    }),
  }))

  if (group !== undefined && group !== null && group !== '') {
    if (kind !== 'finishing') {
      throw Object.assign(new Error('group 参数只用于 kind="finishing" 的分组过滤'), { code: 'ERR_INVALID_PARAMS' })
    }
    items = items.filter((it) => it.group === group)
    if (!items.length) {
      throw Object.assign(new Error(`完成检查清单中没有分组 "${group}"，可选分组：${FINISHING_GROUP_TITLES.join('、')}`), { code: 'ERR_INVALID_PARAMS' })
    }
  }

  const allIds = [...new Set(items.flatMap((it) => it.ruleIds))]
  const totalBeforeCap = items.length
  const cap = maxItems || 500
  if (items.length > cap) items = items.slice(0, cap)
  return {
    kind: data.kind,
    title: data.title,
    summary: {
      totalItems: totalBeforeCap,
      returnedItems: items.length,
      byVerification: items.reduce((acc, it) => {
        acc[it.verification] = (acc[it.verification] || 0) + 1
        return acc
      }, {}),
      referencedRuleCount: allIds.length,
    },
    ...(data.groups && !group ? { groups: data.groups } : {}),
    items,
    ruleIds: allIds,
  }
}
