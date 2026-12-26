import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runStaticOnFiles, STATIC_DETECTORS } from '../../src/services/static-audit.mjs'

/**
 * 每个已实现静态检测器都必须在此登记正例（零命中）与反例（精确命中行号）。
 * 测试末尾校验登记表与 STATIC_DETECTORS 键集合完全相等，杜绝漏测。
 * 字段格式：[label, filesOrCode, options?]，filesOrCode 为字符串(默认 filePath) 或 {path,text} 或数组。
 */
const GOOD_DESIGN_MD = `# 设计文档

## 动效清单

| 变化类别 | 工具与 token | 减少动态效果 |
|---|---|---|
| 按钮按下与 hover | transition fast | 立即完成 |
| 图标与标签变化 | 图标切换 base | 立即替换 |
| 当前选中项移动 | 滑动选中背景 base | 直接跳变 |
| 新消息到达/离开 | Motion slow 淡入+上移 | 不位移直接显示 |
| 菜单/对话框浮层开关 | popupStartingStyle base | 立即出现 |
| 侧栏收起布局改变 | LayoutAnimation base | 直接切换 |
| 拖动松手 | spring velocity | 直接到位 |
| 加载进度骨架 | 脉动 slow | 静态骨架 |
| 实时流式光标 | 呼吸 slow 空闲暂停 | 光标静止（reducedMotion） |
`

const ALL_FADE_MD = `# 设计

## 动效清单

| 变化 | 动效 |
|---|---|
| 按下 hover 图标 标签 选中 消息 菜单 布局 拖动 加载 实时 | 淡入 |
| 其他 | 减少动态效果下淡入 |
`

const CASES = {
  'design/feature-compose-ui-only': {
    good: [
      ['功能页从 ui 导入', 'import { Button } from "../ui/Button";\nexport function P() { return <Button />; }', { roleHint: 'feature' }],
      ['import type 豁免', 'import type { ButtonProps } from "nsh/base";\nexport const x = 1;', { roleHint: 'feature' }],
      ['components/ 允许引 nsh/base', { path: 'components/Card.tsx', text: 'import { Button } from "nsh/base";\nexport function Card() { return <Button />; }' }, {}],
    ],
    bad: [
      ['功能页直接引 nsh/base Button', { path: 'pages/Home.tsx', text: 'import { Button } from "nsh/base";\nexport function Home() { return <Button />; }' }, {}],
    ],
    expectedBadLine: 1,
  },

  'code/store-private-signals': {
    good: [
      ['私有 signal + 导出函数', { path: 'store.ts', text: 'import { signal } from "nsh";\nconst name = signal("Untitled");\nexport const workspaceName = () => name();\nexport function renameWorkspace(next: string) { name.set(next); }' }, {}],
    ],
    bad: [
      ['export const 直接导出 signal', { path: 'store.ts', text: 'import { signal } from "nsh";\nexport const name = signal("Untitled");' }, {}],
      ['底部 export 列表导出 signal', { path: 'store.ts', text: 'import { signal } from "nsh";\nconst count = signal(0);\nexport { count };' }, {}],
    ],
    expectedBadLine: (i) => (i === 0 ? 2 : 3),
  },

  'code/single-mount-root-flex-theme': {
    good: [
      ['单次 mount 传组件标识符', { path: 'App.tsx', text: 'import { mount } from "nsh";\nfunction App() { return null; }\nmount(App);' }, {}],
      ['测试文件里的 open/mount 不计', { path: 'App.test.tsx', text: 'import { mount } from "nsh";\nimport { mount as m2 } from "other";\n' }, {}],
    ],
    bad: [
      ['两处 mount', [
        { path: 'App.tsx', text: 'import { mount } from "nsh";\nmount(() => null);' },
        { path: 'other.tsx', text: 'import { mount } from "nsh";\nmount(() => null);' },
      ], {}],
    ],
    expectedBadLine: 2,
  },

  'code/no-dom-node-react-imports': {
    good: [
      ['nsh + 许可的标准模块 fs/promises', 'import { View } from "nsh";\nimport { readFile } from "fs/promises";\nexport const a = 1;', {}],
      ['相对路径模块', 'import { store } from "./store";\nexport const a = 1;', {}],
    ],
    bad: [
      ['import react', 'import { useState } from "react";\nexport const x = 1;', {}],
      ['import node:fs', 'import fs from "node:fs";\nexport const x = 1;', {}],
      ['使用 window', 'export const w = window.innerWidth;', {}],
      ['使用 document', 'document.querySelector("div");', {}],
    ],
    expectedBadLine: 1,
  },

  'code/no-body-destructure-props': {
    good: [
      ['在使用处读 props.x', 'export function Row(props: { title: string }) {\n  return <Text>{props.title}</Text>;\n}', {}],
    ],
    bad: [
      ['体内解构 props', 'export function Row(props: { title: string }) {\n  const { title } = props;\n  return <Text>{title}</Text>;\n}', {}],
      ['别名 props 参数同样识别', 'export function Row(p: { title: string }) {\n  const { title } = p;\n  return <Text>{title}</Text>;\n}', {}],
    ],
    expectedBadLine: (i) => (i === 0 ? 2 : 2),
  },

  'code/run-once-no-body-snapshot': {
    good: [
      ['JSX 里直接调用 signal 是绑定', 'function C() {\n  const count = signal(0);\n  return <Text>{count()}</Text>;\n}', {}],
      ['JSX 里直接求 props 方法是绑定', 'function C(props: { title: string }) {\n  return <Text>{props.title.toUpperCase()}</Text>;\n}', {}],
      ['初始化 signal 初值合法', 'function C() {\n  const outer = signal(1);\n  const inner = signal(outer());\n  return <Text>{inner()}</Text>;\n}', {}],
    ],
    bad: [
      ['const v = count() 快照', 'function C() {\n  const count = signal(0);\n  const v = count();\n  return <Text>{v}</Text>;\n}', {}],
      ['props.title 方法快照', 'function C(props: { title: string }) {\n  const upper = props.title.toUpperCase();\n  return <Text>{upper}</Text>;\n}', {}],
    ],
    expectedBadLine: (i) => (i === 0 ? 3 : 2),
  },

  'code/no-same-ref-mutate-set': {
    good: [
      ['不可变新数组更新', 'function f(items: any) {\n  items.update((list: any) => [...list, "x"]);\n}', {}],
    ],
    bad: [
      ['push 后 set 同引用', 'function f() {\n  const items = signal<string[]>([]);\n  items().push("x");\n  items.set(items());\n}', {}],
    ],
    expectedBadLine: 4,
  },

  'code/no-signal-effect-in-binding-or-row': {
    good: [
      ['组件体顶层创建 signal 合法', 'function C() {\n  const s = signal(0);\n  return <View>{s()}</View>;\n}', {}],
      ['行内用 computed 合法', '<List each={items()} estimatedItemSize={50}>{(item) => { const doubled = computed(() => item().n * 2); return <Text>{doubled()}</Text>; }}</List>', {}],
    ],
    bad: [
      ['List 行函数内创建 signal', '<List each={items()} estimatedItemSize={50}>{(item) => {\n  const local = signal(0);\n  return <Text>{local()}</Text>;\n}}</List>', {}],
      ['JSX 绑定回调内创建 effect', '<Comp renderRow={() => { effect(() => {}); return <View/>; }} />', {}],
    ],
    expectedBadLine: (i) => (i === 0 ? 2 : 1),
  },

  'code/effect-no-self-write-or-signal-copy': {
    good: [
      ['条件守卫内的写入不算无条件写', 'effect(() => {\n  const n = a();\n  if (b() !== n) b.set(n);\n});', {}],
      ['untracked 读取不跟踪', 'effect(() => {\n  const cur = untracked(() => a());\n  a.set(cur + 1);\n});', {}],
      ['事件回调里的 set 不算 effect 同步写', 'function C() {\n  const a = signal(1);\n  return <Button onPress={() => a.set(a() + 1)}>go</Button>;\n}', {}],
    ],
    bad: [
      ['effect 无条件写自己读的 signal', 'effect(() => {\n  a.set(a() + 1);\n});', {}],
      ['signal 复制 effect（warn 也算违规）', 'effect(() => b.set(a()));', {}],
    ],
    expectedBadLine: (i) => (i === 0 ? 2 : 1),
  },

  'code/ownership-cleanup-and-owner-scope': {
    good: [
      ['setInterval 配 cleanup 合法', 'function C() {\n  const id = setInterval(tick, 100);\n  cleanup(() => clearInterval(id));\n  return <View />;\n}', {}],
      ['组件体顶层 effect 合法', 'function C() {\n  effect(() => console.log("mounted"));\n  return <View />;\n}', {}],
    ],
    bad: [
      ['onPress 回调里创建 effect 泄漏', 'function C() {\n  return <View onPress={() => {\n    effect(() => console.log(a()));\n  }} />;\n}', {}],
      ['setInterval 无 cleanup', 'function C() {\n  setInterval(tick, 1000);\n  return <View />;\n}', {}],
    ],
    expectedBadLine: (i) => (i === 0 ? 3 : 2),
  },

  'code/context-read-in-owner-not-handler': {
    good: [
      ['组件体先读 Context 再在事件里用值', 'const ThemeCtx = context("light");\nfunction C() {\n  const theme = ThemeCtx();\n  return <View onPress={() => apply(theme)} />;\n}', {}],
    ],
    bad: [
      ['事件回调里临时读 Context', 'const ThemeCtx = context("light");\nfunction C() {\n  return <View onPress={() => apply(ThemeCtx())} />;\n}', {}],
    ],
    expectedBadLine: 3,
  },

  'code/stable-domain-keys': {
    good: [
      ['key 用领域 id（p.id）', '<Each of={items()} key={(p) => p.id}>{(item) => <Text>{item().id}</Text>}</Each>', {}],
      ['默认按 item 引用/值的合法省略 key', '<Each of={todos()}>{(todo) => <Text>{todo().title}</Text>}</Each>', {}],
      ['keyExtractor 用 item.id', '<List each={posts()} estimatedItemSize={64} keyExtractor={(p) => p.id}>{(p) => <Text>{p().title}</Text>}</List>', {}],
      ['List 数据项本身有 id 时缺省 keyExtractor 不误报', '<List each={[{ id: "a", title: "A" }]} estimatedItemSize={50}>{(p) => <Text>{p().title}</Text>}</List>', {}],
    ],
    bad: [
      ['Each key 返回 index', '<Each of={items()} key={(p, i) => i}>{(item) => <Text>{item()}</Text>}</Each>', {}],
      ['Each key 随机数', '<Each of={items()} key={() => Math.random()}>{(item) => <Text>{item()}</Text>}</Each>', {}],
      ['List keyExtractor 用 index', '<List each={items()} estimatedItemSize={50} keyExtractor={(p, i) => i}>{(p) => <Text>{p()}</Text>}</List>', {}],
      ['List 字面量项无 id/key 退到 index', '<List each={[{ title: "a" }]} estimatedItemSize={50}>{(p) => <Text>{p().title}</Text>}</List>', {}],
    ],
    expectedBadLine: 1,
  },

  'code/list-row-no-local-signal-or-snapshot': {
    good: [
      ['官方 List 写法（绑定中 item() 读取）', 'const liked = signal(new Set());\n<List each={posts()} estimatedItemSize={64} class="flex-1">{(post) => (\n  <View class="flex-row p-4">\n    <Text class="flex-1">{post().title}</Text>\n  </View>\n)}</List>', {}],
    ],
    bad: [
      ['行开头拷 item().title 快照', '<List each={posts()} estimatedItemSize={64}>{(post) => {\n  const t = post().title;\n  return <Text>{t}</Text>;\n}}</List>', {}],
      ['行内建本地 signal', '<List each={posts()} estimatedItemSize={64}>{(post) => {\n  const s = signal(false);\n  return <Text>{post().title}</Text>;\n}}</List>', {}],
      ['把 item 函数当普通对象读 post.title', '<List each={posts()} estimatedItemSize={64}>{(post) => (\n  <Text>{post.title}</Text>\n)}</List>', {}],
      ['行内解构 item() 快照', '<Each of={posts()}>{(item) => {\n  const { title } = item();\n  return <Text>{title}</Text>;\n}}</Each>', {}],
    ],
    expectedBadLine: (i) => (i === 2 ? 2 : 2),
  },

  'code/list-estimated-size-and-immutable': {
    good: [
      ['显式给 estimatedItemSize', '<List each={items()} estimatedItemSize={64} class="flex-1">{(p) => <Text>{p()}</Text>}</List>', {}],
    ],
    bad: [
      ['缺 estimatedItemSize', '<List each={items()} class="flex-1">{(p) => <Text>{p()}</Text>}</List>', {}],
    ],
    expectedBadLine: 1,
  },

  'code/render-prop-functions-pure': {
    good: [
      ['事件回调里发请求是用户交互非渲染副作用', '<TextView renderCodeBlock={(code) => <View onPress={() => fetch("/api/copy")}><Text>{code}</Text></View>} />', {}],
    ],
    bad: [
      ['渲染函数同步路径直接 fetch', '<TextView renderCodeBlock={(code) => { fetch("/api/log"); return <Text>{code}</Text>; }} />', {}],
    ],
    expectedBadLine: 1,
  },

  'design/a11y-semantic-base-not-raw-view': {
    good: [
      ['裸 View onPress 但有 role 不报此静态条（交运行期语义复核）', '<View onPress={go} role="button" accessibilityLabel="更多" class="active:bg-muted" />', {}],
      ['普通无 onPress 容器', '<View class="flex-1 p-4" />', {}],
    ],
    bad: [
      ['裸 View onPress 无 role（读屏不可见）', '<View onPress={go} class="p-2"><Text>Go</Text></View>', {}],
    ],
    expectedBadLine: 1,
  },

  'design/color-semantic-only': {
    good: [
      ['语义 token 类', '<View class="gap-1 rounded-(--radius) border border-border bg-background p-4"><Text class="text-foreground">余额</Text><Text class="text-sm text-muted-foreground">刚刚更新</Text></View>', {}],
      ['token 透明度与黑半透明遮罩', '<View class="active:bg-primary/90" backdropClass="bg-black/50" />', {}],
      ['theme 文件定义层豁免', { path: 'theme.ts', text: 'export const theme = { background: "#ffffff" };' }, {}],
    ],
    bad: [
      ['色板类与任意 hex 与 style 色值', '<View class="bg-zinc-100 bg-[#123456]"><Text style={{ color: "#ff0000" }}>x</Text></View>', {}],
      ['深色变体前缀里的色板类', '<View class="dark:bg-blue-500">x</View>', {}],
      ['tintColor 属性直接给 hex 字面量', '<Icon tintColor="#ff0000" />', {}],
      ['classList 对象键中的调色板类', '<View classList={{ "bg-zinc-100": true }} />', {}],
    ],
    expectedBadLine: 1,
  },

  'design/spacing-scale-membership': {
    good: [
      ['刻度间距 + env 安全区 + 1pt hairline', '<View class="p-4 gap-2 pt-[env(safe-area-inset-top)] m-[1px]" />', {}],
    ],
    bad: [
      ['任意点值间距类', '<View class="p-[13px] mb-[20px]" />', {}],
    ],
    expectedBadLine: 1,
  },

  'design/radius-scale-membership': {
    good: [
      ['圆角 token 与尺度类', '<View class="rounded-(--radius) rounded-sm" />', {}],
    ],
    bad: [
      ['圆角任意数值', '<View class="rounded-[10px]" />', {}],
    ],
    expectedBadLine: 1,
  },

  'design/font-token-scale-only': {
    good: [
      ['字号刻度类', '<Text class="text-sm text-foreground">正文</Text>', {}],
    ],
    bad: [
      ['字号任意像素', '<Text class="text-[15px]">正文</Text>', {}],
    ],
    expectedBadLine: 1,
  },

  'design/space-start-end-rtl': {
    good: [
      ['逻辑方向 ps/me', '<View class="ps-4 me-2" />', {}],
    ],
    bad: [
      ['物理方向 pl/ml', '<View class="pl-4 ml-2" />', {}],
    ],
    expectedBadLine: 1,
  },

  'design/ui-limited-api': {
    good: [
      ['ui 组件只暴露 variant/size', { path: 'ui/button.tsx', text: 'export interface ButtonProps { variant?: "primary" | "ghost"; size?: "sm" | "md"; label: string; onPress?: () => void }' }, {}],
    ],
    bad: [
      ['ui Props 暴露 color/borderRadius', { path: 'ui/button.tsx', text: 'export interface ButtonProps {\n  color: string;\n  borderRadius: number;\n}' }, {}],
      ['ui 函数内联 Props 暴露视觉 prop', { path: 'ui/custom-button.tsx', text: 'export function CustomButton(props: {\n  backgroundColor: string;\n}) { return <View />; }' }, { roleHint: 'ui' }],
    ],
    expectedBadLine: 2,
  },

  'code/naming-no-is-prefix-on-props': {
    good: [
      ['正向形容词与 slotVisible', 'interface SwitchProps { open: boolean; headerVisible?: boolean }', {}],
      ['Event 数据接口允许 is 前缀', 'interface AvailabilityEvent { isAvailable: boolean }', {}],
    ],
    bad: [
      ['props 用 isOpen', 'interface SwitchProps { isOpen: boolean }', {}],
      ['部件显隐用 Shown', 'interface BoxProps { footerShown: boolean }', {}],
      ['shows 前缀', 'interface BoxProps { showsFooter: boolean }', {}],
    ],
    expectedBadLine: 1,
  },

  'code/naming-callback-payload-object-and-tense': {
    good: [
      ['onChange 传对象、onOpen 现在时', 'interface ListProps { onChange?: (e: { value: string }) => void; onOpen?: () => void }', {}],
      ['原生事件对象引用参数', 'interface InputProps { onKeyPress?: (e: KeyEvent) => void }', {}],
    ],
    bad: [
      ['onChange 参数是原始 string', 'interface ListProps { onChange: (value: string) => void }', {}],
      ['过去时事件名 onOpened', 'interface DialogProps { onOpened: () => void }', {}],
    ],
    expectedBadLine: 1,
  },

  'code/naming-capability-adjective-and-domain-vocab': {
    good: [
      ['形容词能力 prop', 'interface WindowProps { closable: boolean }', {}],
    ],
    bad: [
      ['can 前缀布尔', 'interface WindowProps { canClose: boolean }', {}],
    ],
    expectedBadLine: 1,
  },

  'code/naming-component-prop-camel-pascal': {
    good: [
      ['camelCase props', 'interface ButtonProps { onPress: () => void }', {}],
    ],
    bad: [
      ['snake_case props', 'interface ButtonProps { on_press: () => void }', {}],
    ],
    expectedBadLine: 1,
  },

  'code/press-activation-not-touchend': {
    good: [
      ['读取触摸坐标的手势处理', '<View onTouchEnd={(e) => { if (e.clientX > 50) open.set(true); }} />', {}],
      ['使用 onPress', '<View onPress={() => open.set(true)} role="button" />', {}],
    ],
    bad: [
      ['onTouchEnd 单纯当点击改 signal', '<View onTouchEnd={() => open.set(true)} />', {}],
    ],
    expectedBadLine: 1,
  },

  'design/ui-wraps-counterpart': {
    good: [
      ['Button 封装 nsh/base Button', { path: 'ui/button.tsx', text: 'import { Button as BaseButton } from "nsh/base";\nexport function Button(props: any) { return <BaseButton>{props.children}</BaseButton>; }' }, {}],
    ],
    bad: [
      ['ui Button 用 View+onPress 重搭', { path: 'ui/button.tsx', text: 'import { View, Text } from "nsh";\nexport function Button(props: any) {\n  return <View onPress={props.onPress}><Text>{props.children}</Text></View>;\n}' }, {}],
    ],
    expectedBadLine: 2,
  },

  'design/ui-select-not-popover': {
    good: [
      ['Select 封装 nsh/base Select', { path: 'ui/select.tsx', text: 'import { Select as BaseSelect } from "nsh/base";\nexport function Select(props: any) { return <BaseSelect />; }' }, {}],
    ],
    bad: [
      ['Select 用 Popover 手搭', { path: 'ui/select.tsx', text: 'import { Popover } from "nsh/base";\nexport function Select() {\n  return <Popover />;\n}' }, {}],
    ],
    expectedBadLine: 1,
  },

  'code/rust-pub-struct-non-exhaustive-default': {
    good: [
      ['non_exhaustive + derive(Default)', { path: 'src/lib.rs', text: '#[non_exhaustive]\n#[derive(Default, Clone)]\npub struct Config {\n    pub width: u32,\n}' }, {}],
      ['官方 Props 结构体豁免（调和指南自身示例）', { path: 'src/lib.rs', text: '#[derive(Debug, Clone, PartialEq, Props)]\npub struct SearchProps {\n    /// Shown while the field is empty.\n    pub placeholder: Prop<SharedString>,\n}' }, {}],
      ['私有字段 Workspace 豁免', { path: 'src/lib.rs', text: 'pub struct Workspace {\n    name: Signal<u32>,\n}' }, {}],
      ['impl Default 满足条件', { path: 'src/lib.rs', text: '#[non_exhaustive]\npub struct Config {\n    pub width: u32,\n}\nimpl Default for Config {\n    fn default() -> Self { Self { width: 10 } }\n}' }, {}],
    ],
    bad: [
      ['公开字段缺 non_exhaustive 与 Default', { path: 'src/lib.rs', text: '#[derive(Clone)]\npub struct Config {\n    pub width: u32,\n}' }, {}],
    ],
    expectedBadLine: 2,
  },

  'code/rust-shared-string-for-ui-text': {
    good: [
      ['Prop<SharedString>', { path: 'src/lib.rs', text: '#[derive(Props)]\npub struct InputProps {\n    pub label: Prop<SharedString>,\n}' }, {}],
    ],
    bad: [
      ['Prop<String> label', { path: 'src/lib.rs', text: '#[derive(Props)]\npub struct InputProps {\n    pub label: Prop<String>,\n}' }, {}],
    ],
    expectedBadLine: 3,
  },

  'code/rust-closure-bindings-and-theme': {
    good: [
      ['闭包绑定 theme 与 move || text', { path: 'src/lib.rs', text: 'view()\n    .bg(move || theme().background)\n    .text_color(move || theme().foreground)\n    .child(text(move || format!("{}", count.get())))' }, {}],
      ['静态字符串与字面量颜色不需要闭包', { path: 'src/lib.rs', text: 'view().child(text("余额"))' }, {}],
    ],
    bad: [
      ['非闭包 theme().primary 传给 bg', { path: 'src/lib.rs', text: 'view().bg(theme().primary);' }, {}],
      ['非闭包 get() 传给 text', { path: 'src/lib.rs', text: 'view().child(text(count.get().to_string()));' }, {}],
    ],
    expectedBadLine: (i) => (i === 0 ? 1 : 1),
  },

  'code/rust-naming-and-builder-self': {
    good: [
      ['合规 builder 不带 set_，原地修改可带 set_', { path: 'src/lib.rs', text: 'struct MyCard {}\nfn checked(mut self) -> Self { self }\nfn set_checked(&mut self) { }\nconst MAX_COUNT: u32 = 10;' }, {}],
    ],
    bad: [
      ['返回 Self 的 builder 带 set_ 与蛇形类型名', { path: 'src/lib.rs', text: 'struct my_card {}\nfn set_width(self) -> Self { self }' }, {}],
    ],
    expectedBadLine: 1,
  },

  'code/capabilities-hosts-and-denial-handling': {
    good: [
      ['fetch 域名在声明 hosts 内与通配内', 'fetch("https://api.example.com/items");\nfetch("https://cdn.example.com/a.png");', { nshJson: { capabilities: { network: { hosts: ['api.example.com', '*.example.com'] } } } }],
    ],
    bad: [
      ['fetch 未声明域名', 'fetch("https://unlisted.other.org/data");', { nshJson: { capabilities: { network: { hosts: ['api.example.com'] } } } }],
    ],
    expectedBadLine: 1,
  },

  'code/no-broad-allow-or-ts-ignore': {
    good: [
      ['具体 clippy lint 与非 any/never 断言', '// @ts-expect-error 测试非法输入\nconst x = 1 as number;\n', {}],
      ['Rust 具体 lint allow', { path: 'src/lib.rs', text: '#[allow(clippy::too_many_arguments)]\nfn f() {}' }, {}],
    ],
    bad: [
      ['TS @ts-ignore', '// @ts-ignore\nconst x = 1;\n', {}],
      ['JSX prop 里 as never', 'const el = <Comp nonExistentProp={"x" as never} />;', {}],
      ['Rust #[allow(unused)]', { path: 'src/lib.rs', text: '#[allow(unused)]\nfn f() {}' }, {}],
    ],
    expectedBadLine: (i) => (i === 0 ? 1 : 1),
  },

  'code/layer-downward-dependencies': {
    good: [
      ['Shell→pages→components/store 正向无环', [
        { path: 'App.tsx', text: 'import { Home } from "./pages/Home";\nexport default Home;' },
        { path: 'pages/Home.tsx', text: 'import { Card } from "../components/Card";\nexport function Home() { return <Card />; }' },
        { path: 'components/Card.tsx', text: 'export function Card() { return <View />; }' },
      ], { isSingleSnippet: false }],
    ],
    bad: [
      ['components 反向依赖 pages', [
        { path: 'components/Card.tsx', text: 'import { Home } from "../pages/Home";\nexport const C = 1;' },
        { path: 'pages/Home.tsx', text: 'export const Home = 1;' },
      ], { isSingleSnippet: false }],
    ],
    expectedBadLine: 1,
  },

  'design/motion-inventory-required': {
    good: [
      ['DESIGN.md 含 9 类覆盖与非全淡入表格', [
        { path: 'pages/Home.tsx', text: 'export function Home() { return <View onPress={go} role="button" class="active:opacity-60" />; }' },
        { path: 'DESIGN.md', text: GOOD_DESIGN_MD },
      ], { isSingleSnippet: false, designMdText: GOOD_DESIGN_MD }],
    ],
    bad: [
      ['有交互页面但缺 DESIGN.md', [
        { path: 'pages/Home.tsx', text: 'export function Home() { return <View onPress={go} role="button" />; }' },
      ], { isSingleSnippet: false, designMdText: null }],
      ['全行只有淡入', [
        { path: 'pages/Home.tsx', text: 'export function Home() { return <View onPress={go} role="button" />; }' },
      ], { isSingleSnippet: false, designMdText: ALL_FADE_MD }],
    ],
    expectedBadLine: 1,
  },

  'design/tokens-light-dark': {
    good: [
      ['自定义色 token light 与 dark 都齐', 'const a = 1;', { themeJsonObjects: [{ label: 'theme.json', relPath: 'theme.json', obj: { cssVars: { light: { '--up': '#16a34a' }, dark: { '--up': '#22c55e' } } } }] }],
      ['官方不带 -- 前缀键名且非颜色 token 不误报', 'const a = 1;', { themeJsonObjects: [{ label: 'theme.json', relPath: 'theme.json', obj: { cssVars: { light: { brand: '#16a34a', radius: '8px' }, dark: { brand: '#22c55e' } } } }] }],
    ],
    bad: [
      ['缺 dark 的自定义色 token', 'const a = 1;', { themeJsonObjects: [{ label: 'theme.json', relPath: 'theme.json', obj: { cssVars: { light: { '--up': '#16a34a' }, dark: {} } } }] }],
      ['官方不带 -- 前缀键名缺 dark 也能抓出', 'const a = 1;', { themeJsonObjects: [{ label: 'theme.json', relPath: 'theme.json', obj: { cssVars: { light: { brand: '#16a34a', radius: '8px' }, dark: {} } } }] }],
      ['tailwind colors 色值对象缺 dark 抓出', 'const a = 1;', { themeJsonObjects: [{ label: 'tailwind', relPath: 'theme.json', obj: { tailwind: { colors: { up: { light: '#111111' } } } } }] }],
    ],
    expectedBadLine: 1,
  },

  'code/test-strategy-behavior-and-selectors': {
    good: [
      ['有 press 交互的测试合规', { path: 'App.test.tsx', text: 'import { expect, open, test } from "nsh/test";\ntest("counts taps", async () => {\n  const app = await open("./App.tsx");\n  await app.press("Tap");\n  expect(app.texts()).toContain("1");\n});' }, {}],
      ['不打开应用的纯 store 单测合规', { path: 'store.test.ts', text: 'import { test, expect } from "nsh/test";\ntest("adds pure", () => { expect(add(1,2)).toBe(3); });' }, {}],
      ['冒烟测试命名豁免无交互提示', { path: 'App.test.tsx', text: 'import { expect, open, test } from "nsh/test";\ntest("smoke renders without crashing", async () => {\n  const app = await open("./App.tsx");\n  expect(app.texts().length).toBeGreaterThan(0);\n});' }, {}],
    ],
    bad: [
      ['open 后只断言初始文本不交互', { path: 'pages/Inbox.test.tsx', text: 'import { expect, open, test } from "nsh/test";\ntest("shows inbox", async () => {\n  const app = await open("./Inbox.tsx");\n  expect(app.texts()).toContain("Inbox");\n});' }, {}],
    ],
    expectedBadLine: 2,
  },
}

Object.assign(CASES, {
  'code/api-return-object-union-and-error-code': {
    good: [
      ['对象返回与 throw 重抛', 'export async function loadItems(): Promise<{ items: string[] }> { try { return { items: [] }; } catch (e) { throw e; } }', {}],
    ],
    bad: [
      ['返回元组', 'export function pair(): [string, number] { return ["a", 1]; }', {}],
      ['混合原始类型返回', 'export function val(): string | number { return 1; }', {}],
      ['catch 吞掉异常返回 null', 'export async function fetchIt(): Promise<string | null> { try { return "x"; } catch (e) { return null; } }', {}],
    ],
    expectedBadLine: 1,
  },

  'code/async-explicit-states-error-ui': {
    good: [
      ['catch 写错误 signal 到界面', 'function f() { try { load(); } catch (e) { err.set(String(e)); } }', {}],
      ['resource 处理 errored 分支', 'function P() { const r = resource(() => 1, load); return <If when={r.state() === "errored"}><Text>失败</Text></If>; }', {}],
    ],
    bad: [
      ['catch 只打 console', 'async function f() {\n  try { await load(); } catch (e) {\n    console.error(e);\n  }\n}', {}],
    ],
    expectedBadLine: 2,
  },

  'code/async-origin-and-resource-signal': {
    good: [
      ['事件里 fetch 合法', 'function P() { return <Button onPress={() => fetch("https://a.test")}>go</Button>; }', {}],
      ['resource 传 signal 合法', 'const r = resource(() => id(), async (id, { signal }) => fetch("https://a.test/" + id, { signal }));', {}],
    ],
    bad: [
      ['组件体顶层裸 fetch', 'function P() {\n  fetch("https://api.example.test/data");\n  return <View />;\n}', {}],
      ['resource 内 fetch 没带 signal 参数', 'const r = resource(() => id(), async (id, info) => {\n  return fetch("https://api.example.test/" + id);\n});', {}],
    ],
    expectedBadLine: (i) => (i === 0 ? 2 : 2),
  },

  'code/command-single-model-keymap-menu': {
    good: [
      ['keymap.label 动态快捷键显示与单绑定', 'keymap.bind("mod+s", save);\nconst el = <MenuItem shortcut={keymap.label("mod+s")} />;', {}],
    ],
    bad: [
      ['同键重复 keymap.bind', 'keymap.bind("mod+s", a);\nkeymap.bind("mod+s", b);', {}],
      ['写死 Cmd+ 快捷键字符串', '<MenuItem shortcut="Cmd+S" />', {}],
    ],
    expectedBadLine: (i) => (i === 0 ? 2 : 1),
  },

  'code/controlled-single-source-no-drift': {
    good: [
      ['受控值直接用 props.value', 'interface PProps { value: string; onChange?: (e: { value: string }) => void }\nfunction C(props: PProps) { return <Input value={props.value} />; }', {}],
      ['defaultValue 非受控初始副本不误报（本规则只匹配 props.value 直拷且无 default 命名）', 'interface PProps { defaultValue?: string }\nfunction C(props: PProps) { const draft = signal(props.defaultValue ?? ""); return <Input value={draft()} />; }', {}],
    ],
    bad: [
      ['props.value 复制成本地 signal 漂移', 'interface PProps { value: string; onChange: (e: { value: string }) => void }\nfunction C(props: PProps) {\n  const local = signal(props.value);\n  return <Input value={local()} />;\n}', {}],
    ],
    expectedBadLine: 1,
  },

  'code/focus-managed-not-unconditional-render': {
    good: [
      ['effect 中响应打开状态聚焦', 'function C(props: { open: boolean }) {\n  effect(() => { if (props.open) inputRef.current?.focus(); });\n  return <Input ref={inputRef} />;\n}', {}],
      ['事件回调聚焦', '<Button onPress={() => ref.current.focus()}>聚焦</Button>', {}],
    ],
    bad: [
      ['组件体同步无条件 .focus()', 'function C() {\n  ref.current.focus();\n  return <Input ref={ref} />;\n}', {}],
    ],
    expectedBadLine: 2,
  },

  'code/if-each-over-and-map': {
    good: [
      ['使用全局 <If> 和 <Each>', '<If when={user()}><Each of={items()} key={(p) => p.id}>{(p) => <Text>{p().title}</Text>}</Each></If>', {}],
    ],
    bad: [
      ['signal() && 分支重建', 'const open = signal(false);\nconst el = <View>{open() && <Dialog />}</View>;', {}],
      ['JSX 里 .map 重建行', 'const el = <View>{items().map((p) => <Text>{p.title}</Text>)}</View>;', {}],
    ],
    expectedBadLine: (i) => (i === 0 ? 2 : 1),
  },

  'code/layout-not-measure-by-default': {
    good: [
      ['onLayout 写宽度几何状态', '<View onLayout={(e) => widthState.set(e.width)} />', {}],
      ['onLayout 在 if 阈值条件里更新', '<View onLayout={(e) => { if (e.width > 600) wide.set(true); }} />', {}],
    ],
    bad: [
      ['onLayout 无条件写业务状态', '<View onLayout={() => cartCount.set(99)} />', {}],
    ],
    expectedBadLine: 1,
  },

  'code/naming-outer-context-and-vague-words': {
    good: [
      ['不重复外层上下文命名', 'interface DialogProps { backdropClass: string; contentStyle?: string }', {}],
    ],
    bad: [
      ['DialogProps 里重复 dialogTitle 前缀', 'interface DialogProps { dialogTitle: string }', {}],
      ['含糊变量名 handleAction', 'function f() { const handleAction = () => {}; return handleAction; }', {}],
    ],
    expectedBadLine: 1,
  },

  'code/no-blind-stop-propagation': {
    good: [
      ['有 if 条件保护地阻止嵌套交互冒泡', '<View onTouchMove={(e) => { if (isDraggingInner) e.stopPropagation(); }} />', {}],
    ],
    bad: [
      ['onTouchMove 无差别 stopPropagation', '<View onTouchMove={(e) => e.stopPropagation()} />', {}],
    ],
    expectedBadLine: 1,
  },

  'code/nsh-base-behavior-vs-look-boundary': {
    good: [
      ['开启检查后 base 文件无硬编码品牌色', { path: 'base/button.tsx', text: 'export function button() { return view().class("bg-muted"); }' }, { policy: { checkBaseBoundary: true } }],
    ],
    bad: [
      ['base 文件写死品牌色 hex', { path: 'base/button.tsx', text: 'export const brandColor = "#ff3366";' }, { policy: { checkBaseBoundary: true } }],
    ],
    expectedBadLine: 1,
  },

  'code/perf-light-handlers-and-native-motion': {
    good: [
      ['短事件回调轻量', '<Button onPress={() => count.update(c => c + 1)}>点</Button>', {}],
    ],
    bad: [
      ['超过 120 行的超长内联事件函数体', '<Button onPress={() => {\n' + Array.from({ length: 125 }, (_, i) => `  step${i}();`).join('\n') + '\n}}>go</Button>', {}],
    ],
    expectedBadLine: 1,
  },

  'code/platform-module-and-props-boundary': {
    good: [
      ['platform.os switch 带 default', 'const x = (platform) => { switch (platform.os) { case "ios": return 1; default: return 0; } };', {}],
      ['platform.select 带 default 字段', 'const x = platform.select({ ios: 1, default: 2 });', {}],
    ],
    bad: [
      ['platform.os switch 缺 default', 'switch (platform.os) {\n  case "ios": break;\n}', {}],
      ['platform.select 缺 default 字段', 'const x = platform.select({ ios: 1, android: 2 });', {}],
    ],
    expectedBadLine: 1,
  },

  'code/public-api-docs-complete': {
    good: [
      ['导出 Props 全字段有 JSDoc', '/** 按钮参数 */\nexport interface ButtonProps {\n  /** 尺寸档 */\n  size?: string;\n  /** 文案 */\n  label: string;\n}', {}],
      ['未导出的私有局部 Props 不强制', 'interface LocalProps { a: string }\nconst x = 1;', {}],
    ],
    bad: [
      ['导出 ButtonProps 两个字段没 JSDoc', '/** Button */\nexport interface ButtonProps {\n  /** 有文档 */\n  variant?: string;\n  size?: string;\n  label: string;\n}', {}],
    ],
    expectedBadLine: 2,
  },

  'code/public-api-options-object-and-defaults': {
    good: [
      ['位置参数少或末位已是 options 对象', 'export function scrollToIndex(index: number, opts?: { animated?: boolean }) {}\nexport function make(a: number, b: number, opts?: { mode?: string }) {}', {}],
    ],
    bad: [
      ['4 个无 options 对象的位置参数', 'export function createWindow(title: string, width: number, height: number, visible: boolean) {}', {}],
    ],
    expectedBadLine: 1,
  },

  'code/sync-decisions-as-props': {
    good: [
      ['popOnBack 同步 prop + onBackPress 事件通知', 'const el = <NavPage popOnBack={!dirty()} onBackPress={() => setConfirm(true)} />;', {}],
      ['普通 onPress 事件不是 bool 决策回调', 'interface ButtonProps { onPress?: () => void }', {}],
      ['Rust 非拦截方法或静态 prop 不触发', { path: 'src/lib.rs', text: 'fn f() {\n  view().pop_on_back(!dirty());\n}' }, {}],
    ],
    bad: [
      ['Props 里 onBeforeClose 返回 boolean', 'interface DialogProps { onBeforeClose?: () => boolean }', {}],
      ['JSX 传 shouldClose 布尔返回箭头', '<CustomDialog shouldClose={() => !dirty()} />', {}],
      ['Rust 拦截回调闭包返回 bool', { path: 'src/lib.rs', text: 'fn f() {\n  view().on_before_close(|cx| true);\n}' }, {}],
    ],
    expectedBadLine: (i) => (i === 2 ? 2 : 1),
  },

  'design/copy-ellipsis-period-case': {
    good: [
      ['使用单字符省略号与短词无句号', '<Button>重命名…</Button><MenuItem label="保存" />', {}],
      ['正文完整句带句号不受影响', '<Text>这是一句完整的说明句子。</Text>', {}],
      ['OK 缩写按钮不算全大写违规', '<Button>OK</Button>', {}],
    ],
    bad: [
      ['三个句点省略号', '<Button>加载中...</Button>', {}],
      ['按钮末尾带句号', '<Button>保存。</Button>', {}],
      ['按钮全大写', '<Button>RESET ALL</Button>', {}],
      ['按钮 Title Case', '<Button>Reset Layout</Button>', {}],
    ],
    expectedBadLine: 1,
  },

  'design/copy-weak-button-and-filler': {
    good: [
      ['结果动词按钮与用户名词', '<Button>保存</Button><View label="用户" />', {}],
    ],
    bad: [
      ['点击进行保存', '<Button>点击进行保存</Button>', {}],
      ['您确定要套话', '<Text>您确定要删除吗？</Text>', {}],
      ['Sure 弱词', '<Button label="Sure" />', {}],
      ['用户管理包装词', '<NavItem title="用户管理" />', {}],
    ],
    expectedBadLine: 1,
  },

  'design/data-dense-selection-by-id': {
    good: [
      ['排序筛选下用 selectedId', 'const selectedId = signal<string | null>(null); const s = items().sort(cmp);', {}],
    ],
    bad: [
      ['筛选排序同时用 selectedIndex 记选中', 'const selectedIndex = signal<number>(0);\nconst sorted = items().filter(Boolean).sort(cmp);', {}],
    ],
    expectedBadLine: 1,
  },

  'design/feature-no-visual-styling': {
    good: [
      ['功能页用布局与间距类不写视觉 style', { path: 'pages/Home.tsx', text: 'export function Home() { return <View class="flex-1 p-4 gap-2"><Text>hi</Text></View>; }' }, {}],
    ],
    bad: [
      ['功能页裸 View 手搭圆角底色卡片', { path: 'pages/Home.tsx', text: 'export function Home() { return <View class="bg-card rounded-xl p-4">card</View>; }' }, {}],
      ['功能页 style 写圆角字面量', { path: 'pages/Home.tsx', text: 'export function Home() { return <View style={{ borderRadius: "12px" }} />; }' }, {}],
    ],
    expectedBadLine: 1,
  },

  'design/motion-no-recreate-in-binding': {
    good: [
      ['组件体顶层创建一次 motion 后绑定', 'import { createMotion } from "nsh";\nfunction C() {\n  const m = createMotion({ enter: { opacity: 0 } });\n  return <View style={m} />;\n}', {}],
    ],
    bad: [
      ['JSX 绑定/渲染函数里创建 motion', 'import { createMotion } from "nsh";\nfunction C() {\n  return <List each={items()}>{(it) => { const m = createMotion({}); return <View>{m}</View>; }}</List>;\n}', {}],
    ],
    expectedBadLine: 3,
  },

  'design/motion-duration-token-and-budget': {
    good: [
      ['duration-150 短过渡合规', '<View class="transition-opacity duration-150" />', {}],
      ['Rust .duration(150.0) 合规', { path: 'src/lib.rs', text: 'view().transition_opacity().duration(150.0);' }, {}],
    ],
    bad: [
      ['duration-[800ms] 过长', '<View class="transition-opacity duration-[800ms]" />', {}],
      ['duration-600 过长', '<View class="transition-opacity duration-600" />', {}],
      ['Rust .duration(500.0) 过长', { path: 'src/lib.rs', text: 'view().duration(500.0);' }, {}],
    ],
    expectedBadLine: 1,
  },

  'design/motion-anim-transform-over-layout': {
    good: [
      ['onScroll 阈值条件判断非每帧写', '<Scroll onScroll={() => { if (nearEnd()) loadMore(); }} />', {}],
    ],
    bad: [
      ['onScroll 无守卫每帧写 signal', '<Scroll onScroll={() => scrollOffset.set(1)} />', {}],
    ],
    expectedBadLine: 1,
  },

  'design/motion-gesture-spring-velocity-and-tools': {
    good: [
      ['松手 spring 带 velocity', '<View onPanEnd={(e) => x.spring(0, { velocity: e.velocity.x })} />', {}],
      ['Rust 松手 spring 带 velocity', { path: 'src/lib.rs', text: 'fn f() {\n  view().on_pan_end(|e| animate.spring(velocity: e.velocity));\n}' }, {}],
    ],
    bad: [
      ['松手 spring 没带 velocity', '<View onPanEnd={(e) => x.spring(0)} />', {}],
      ['Rust 手势结束 spring 没带 velocity', { path: 'src/lib.rs', text: 'fn f() {\n  view().on_pan_end(|e| animate.spring(1.0));\n}' }, {}],
    ],
    expectedBadLine: (i) => (i === 1 ? 2 : 1),
  },

  'design/scroll-edge-fading-not-mask': {
    good: [
      ['使用原生 fadingEdgeLength 无 maskImage', '<Scroll fadingEdgeLength={12} class="flex-1" />', {}],
    ],
    bad: [
      ['Scroll style 里写 maskImage', '<Scroll style={{ maskImage: "linear-gradient(black, transparent)" }} />', {}],
      ['List 上传 maskImage 属性', '<List maskImage="linear-gradient(black)" />', {}],
    ],
    expectedBadLine: 1,
  },

  'design/selected-not-left-bar': {
    good: [
      ['选中用底色表达', '<Tab class="selected:bg-muted selected:text-foreground">标签</Tab>', {}],
    ],
    bad: [
      ['selected:border-l-4 左侧竖条', '<Tab class="selected:border-l-4 selected:border-primary">标签</Tab>', {}],
    ],
    expectedBadLine: 1,
  },

  'design/shader-paused-and-hidden': {
    good: [
      ['Shader 同时有 paused 与 accessibilityElementsHidden', '<Shader source={src} paused={!playing()} accessibilityElementsHidden={true} />', {}],
    ],
    bad: [
      ['缺 paused 与隐藏属性', '<Shader source={src} />', {}],
      ['只有 paused 缺无障碍隐藏', '<Shader source={src} paused={false} />', {}],
    ],
    expectedBadLine: 1,
  },

  'design/space-no-offset-fudge': {
    good: [
      ['尺度类间距无小数偏移补丁', '<View class="mt-2" />', {}],
    ],
    bad: [
      ['mt-[1.5px] 小数偏移微调', '<View class="mt-[1.5px]" />', {}],
    ],
    expectedBadLine: 1,
  },

  'design/a11y-image-alt-or-decorative': {
    good: [
      ['图片有 accessibilityLabel', '<Image src={u} accessibilityLabel="用户头像" />', {}],
      ['装饰图标记隐藏', '<Image src={u} accessibilityElementsHidden={true} />', {}],
      ['父 IconButton 有 label 的内部图豁免', '<View accessibilityLabel="设置" role="button"><Image src={u} /></View>', {}],
    ],
    bad: [
      ['裸 Image 无描述也无隐藏', '<Image src={photoUrl} class="w-20 h-20" />', {}],
    ],
    expectedBadLine: 1,
  },

  'design/alignment-scrollbar-edge': {
    good: [
      ['padding 放 contentClass', '<Scroll class="flex-1" contentClass="px-4 py-2" />', {}],
    ],
    bad: [
      ['Scroll 自身带 px-4', '<Scroll class="flex-1 px-4" />', {}],
      ['外层 View px-4 包 Scroll', '<View class="px-4 flex-1"><Scroll class="flex-1" /></View>', {}],
    ],
    expectedBadLine: 1,
  },

  'design/form-field-and-indeterminate': {
    good: [
      ['全选 Checkbox 传了 indeterminate', '<Checkbox indeterminate={some} checked={all}>全选</Checkbox>', {}],
      ['普通非全选 Checkbox 不需 indeterminate', '<Checkbox checked={ok}>同意条款</Checkbox>', {}],
    ],
    bad: [
      ['全选 Checkbox 缺 indeterminate', '<Checkbox checked={all}>全选</Checkbox>', {}],
    ],
    expectedBadLine: 1,
  },

  'design/i18n-navpage-dual-title-header': {
    good: [
      ['NavPage 同时有 title 和 header', '<NavPage title="项目" header={<Header />}>content</NavPage>', {}],
    ],
    bad: [
      ['只有 title 缺 header', '<NavPage title="项目">content</NavPage>', {}],
    ],
    expectedBadLine: 1,
  },

  'design/i18n-truncate-label-tooltip': {
    good: [
      ['Button 内 truncate 配了 tooltip 恢复路径', '<Button><Text class="truncate" tooltip={<Text>很长很长的完整标题</Text>}>长标题</Text></Button>', {}],
      ['非 label 上下文普通段落截断不误伤', '<View><Text class="line-clamp-1">普通段落</Text></View>', {}],
    ],
    bad: [
      ['Button 内 truncate 无 tooltip', '<Button><Text class="truncate">这是一个很长的标签文字</Text></Button>', {}],
      ['MenuItem 内单行截断无 tooltip', '<MenuItem><Text numberOfLines={1}>很长很长的菜单选项名称</Text></MenuItem>', {}],
    ],
    expectedBadLine: 1,
  },

  'design/submenus-not-accordion': {
    good: [
      ['菜单下级用 Submenu', 'import { Menu, Submenu } from "nsh/base";\nconst x = <Menu><Submenu label="更多"><MenuItem>甲</MenuItem></Submenu></Menu>;', {}],
    ],
    bad: [
      ['Menu 里直接嵌套 Menu', 'const x = <Menu><Menu><MenuItem>子</MenuItem></Menu></Menu>;', {}],
    ],
    expectedBadLine: 1,
  },

  'design/no-essential-hover-only-action': {
    good: [
      ['hover 快捷操作同时有 ContextMenu 入口', 'import { ContextMenu } from "nsh/base";\nconst x = <ContextMenu><View class="opacity-0 group-hover:opacity-100"><Button>删除</Button></View></ContextMenu>;', {}],
    ],
    bad: [
      ['删除操作只在 group-hover 显示且无菜单入口', '<View class="opacity-0 group-hover:opacity-100"><Button>删除</Button></View>', {}],
    ],
    expectedBadLine: 1,
  },

  'design/icons-via-icon-component': {
    good: [
      ['普通文字标签不是图标字符', '<Text>保存</Text><Text>+</Text>', {}],
    ],
    bad: [
      ['用字符 ▾ 当图标', '<Text>▾</Text>', {}],
      ['用 emoji 当图标', '<Text>🔍</Text>', {}],
    ],
    expectedBadLine: 1,
  },

  'design/icons-single-family-and-size': {
    good: [
      ['图标来源统一', { path: 'a.tsx', text: 'import iconA from "../assets/icons/a.svg";\nimport iconB from "../assets/icons/b.svg";' }, {}],
    ],
    bad: [
      ['图标来源跨 3 个不同库/目录', [
        { path: 'a.tsx', text: 'import a from "lucide-icons/a.svg";' },
        { path: 'b.tsx', text: 'import b from "heroicons/b.svg";' },
        { path: 'c.tsx', text: 'import c from "custom-icons/c.svg";' },
      ], {}],
    ],
    expectedBadLine: undefined, // 项目级聚合 finding 无行号（locationKind project），测试单独校验
  },

  'design/platform-idiom-over-os': {
    good: [
      ['ui 用 platform.idiom 判形态', { path: 'ui/popover.tsx', text: 'export function P(platform: any) { const isPhone = platform.idiom === "phone"; return isPhone ? <Sheet /> : <Popover />; }' }, {}],
      ['pages 不按 ui 规则查', { path: 'pages/P.tsx', text: 'const isIos = platform.os === "ios"; export const x = isIos;' }, {}],
    ],
    bad: [
      ['ui 组件只按 os === ios 切 Sheet/Popover 不看 idiom', { path: 'ui/overlay.tsx', text: 'export function Overlay(platform: any) { return platform.os === "ios" ? <Sheet /> : <Popover />; }' }, {}],
    ],
    expectedBadLine: 1,
  },

  'design/variant-state-tokens-complete': {
    good: [
      ['ui Button 覆盖 active/focus/disabled 状态', { path: 'ui/button.tsx', text: 'export function Button(props: any) { return <buttonLike class="bg-muted active:opacity-80 focus-visible:outline-2 disabled:opacity-40" disabled={props.disabled} />; }' }, {}],
      ['Rust ui 按钮具备 active 与 focus_visible 状态', { path: 'src/ui/my_button.rs', text: 'pub fn my_button() -> impl IntoElement {\n    button().active(|s| s.bg(1)).focus_visible()\n}' }, {}],
    ],
    bad: [
      ['ui Button 缺 active 与 focus 状态类', { path: 'ui/button.tsx', text: 'export function Button(props: any) {\n  return <Base class="bg-muted" disabled={props.disabled} />;\n}' }, {}],
      ['Rust ui 按钮函数缺 active 与 focus_visible 状态', { path: 'src/ui/my_button.rs', text: 'pub fn my_button() -> impl IntoElement {\n    button().p_2()\n}' }, {}],
    ],
    expectedBadLine: 1,
  },

  'design/press-feedback-required': {
    good: [
      ['ui Button 有 active: 反馈（含常量类）', { path: 'ui/button.tsx', text: 'const btn = "bg-primary active:bg-primary/80";\nexport function Button() { return <BaseButton class={btn} />; }' }, {}],
      ['ui Button 用 activeStyle prop', { path: 'ui/button.tsx', text: 'export function Button() { return <BaseButton activeStyle={{ opacity: 0.6 }} />; }' }, {}],
      ['Rust ui 按钮带 .active(', { path: 'src/ui/button.rs', text: 'pub fn button() -> impl IntoElement { button().on_press(cb).active(|s| s.opacity(0.7)) }' }, {}],
    ],
    bad: [
      ['ui Button 无 active 类无 activeStyle', { path: 'ui/button.tsx', text: 'export function Button() {\n  return <BaseButton class="bg-primary px-4" />;\n}' }, {}],
      ['Rust ui 按钮缺 .active(', { path: 'src/ui/button.rs', text: 'pub fn button() -> impl IntoElement {\n  button().on_press(cb)\n}' }, {}],
    ],
    expectedBadLine: 2,
  },

  'design/press-scale-target-values': {
    good: [
      ['0.97 与 0.95 在参考区间内', '<View class="active:scale-[0.97]" /><View class="active:scale-[0.95]" />', {}],
    ],
    bad: [
      ['0.8 缩得过猛', '<View class="active:scale-[0.8]" />', {}],
    ],
    expectedBadLine: 1,
  },

  'design/liquid-glass-platform-fallbacks': {
    good: [
      ['macos.backdrop 有版本小于 26 保护', 'const style = parseInt(platform.version, 10) < 26 ? { macos: { backdrop: { material: "popover" } } } : { glassEffect: "regular" };', {}],
    ],
    bad: [
      ['无版本保护使用 macos backdrop', 'const style = { macos: { backdrop: { material: "popover" } } };', {}],
      ['Linux/noBlur 分支写半透明 rgba', 'function noBlur() { return { backgroundColor: "rgba(255, 255, 255, 0.5)" }; } // linux', {}],
    ],
    expectedBadLine: (i) => 1,
  },

  'design/desktop-application-menu': {
    good: [
      ['桌面项目调用了 Menu.setApplicationMenu', [
        { path: 'main.tsx', text: 'import { Menu } from "nsh/desktop";\nMenu.setApplicationMenu([]);' },
      ], { isSingleSnippet: false, targets: ['macos'] }],
      ['纯移动项目不适用（status not-applicable 在 cov 上单独测）', { path: 'App.tsx', text: 'export const x = 1;' }, { isSingleSnippet: false, targets: ['ios'] }],
    ],
    bad: [
      ['桌面项目未调用 Menu.setApplicationMenu', [
        { path: 'main.tsx', text: 'export const app = 1;' },
      ], { isSingleSnippet: false, targets: ['macos'] }],
    ],
    expectedBadLine: undefined,
  },

  'code/theme-token-source': {
    good: [
      ['TS 主题变量 opacity 保持语义来源', '<View class="bg-primary/90 text-foreground" />', {}],
      ['Rust theme() 闭包合规', { path: 'src/lib.rs', text: 'view().bg(move || theme().primary);' }, {}],
    ],
    bad: [
      ['TSX 调色板与 hex', '<View class="bg-blue-500" style={{ color: "#ff0000" }} />', {}],
      ['Rust 非闭包 rgb(0x) 写死颜色', { path: 'src/lib.rs', text: 'view().bg(rgb(0x123456));' }, {}],
    ],
    expectedBadLine: (i) => (i === 1 ? 1 : 1),
  },

  'design/theme-before-screens': {
    good: [
      ['有 pages 同时有 theme 与 ui 组件', [
        { path: 'pages/Home.tsx', text: 'export const a = 1;' },
        { path: 'theme.json', text: '{"cssVars":{"light":{"--background":"#fff"},"dark":{"--background":"#000"}}}' },
        { path: 'ui/button.tsx', text: 'export function Button() { return null; }' },
      ], { isSingleSnippet: false, nshJson: { theme: 'theme.json' } }],
      ['无 pages 的初始脚手架不适用', [
        { path: 'App.tsx', text: 'export const a = 1;' },
      ], { isSingleSnippet: false, nshJson: {} }],
    ],
    bad: [
      ['有 pages 但缺 ui 层与主题文件', [
        { path: 'pages/Home.tsx', text: 'export const a = 1;' },
        { path: 'nsh.json', text: '{"name":"x"}' },
      ], { isSingleSnippet: false, nshJson: { name: 'x' } }],
    ],
    expectedBadLine: undefined,
  },

  'design/ui-layer-location': {
    good: [
      ['标准 ui/ 目录按家族命名', [
        { path: 'ui/button.tsx', text: 'export const a = 1;' },
      ], { isSingleSnippet: false }],
    ],
    bad: [
      ['用了非约定目录名 ui-components', [
        { path: 'ui-components/button.tsx', text: 'export const a = 1;' },
      ], { isSingleSnippet: false }],
      ['ui 目录混入 utils.ts 杂项文件', [
        { path: 'ui/utils.ts', text: 'export const a = 1;' },
      ], { isSingleSnippet: false }],
    ],
    expectedBadLine: 1,
  },

  'design/ui-showcase-page': {
    good: [
      ['存在 ui-gallery.tsx 展示页', [
        { path: 'ui-gallery.tsx', text: 'export const G = 1;' },
      ], { isSingleSnippet: false }],
      ['存在渲染 ≥4 个 ui 组件的调试页', [
        { path: 'DebugPage.tsx', text: 'import { A, B, C, D } from "./ui";\nexport const P = () => <View><A/><B/><C/><D/></View>;' },
      ], { isSingleSnippet: false }],
    ],
    bad: [
      ['无任何 gallery/showcase 页', [
        { path: 'pages/Home.tsx', text: 'export const Home = 1;' },
      ], { isSingleSnippet: false }],
    ],
    expectedBadLine: undefined,
  },

  'design/hover-token-contrast-not-colliding': {
    good: [
      ['bg-background 与 hover:bg-muted 颜色不同', '<View class="bg-background hover:bg-muted" />', {}],
      ['自定义主题把 accent 改成不同颜色后不再撞 muted', '<View class="bg-muted hover:bg-accent" />', { nshJson: { tailwind: { colors: { accent: '#dddddd' } } } }],
    ],
    bad: [
      ['默认主题 bg-muted 配 hover:bg-accent 实际同色 #f5f5f5', '<View class="bg-muted hover:bg-accent" />', {}],
      ['bg-secondary 配 hover:bg-accent 也同色', '<View class="bg-secondary hover:bg-accent" />', {}],
    ],
    expectedBadLine: 1,
  },

  'design/desktop-titlebar-theme-fit': {
    good: [
      ['nsh.json window.titleBar hidden 且源码用 titleBar()', [
        { path: 'App.tsx', text: 'import { titleBar } from "nsh/desktop";\nconst tb = titleBar(); export const A = 1;' },
      ], { isSingleSnippet: false, nshJson: { window: { titleBar: { style: 'hidden', height: 32 } } } }],
      ['纯移动配置不适用（cov 记 not-applicable）', [
        { path: 'App.tsx', text: 'export const A = 1;' },
      ], { isSingleSnippet: false, nshJson: {} }],
    ],
    bad: [
      ['声明桌面 window 但 titleBar 未隐藏', [
        { path: 'App.tsx', text: 'export const A = 1;' },
      ], { isSingleSnippet: false, nshJson: { window: { titleBar: { style: 'default' } } }, targets: ['macos'] }],
      ['titleBar hidden 但源码没调用 titleBar 让位', [
        { path: 'App.tsx', text: 'export const A = 1;' },
      ], { isSingleSnippet: false, nshJson: { window: { titleBar: { style: 'hidden' } } } }],
    ],
    expectedBadLine: undefined,
  },

  'design/macos-settings-and-dock-details': {
    good: [
      ['macOS 应用接了 Application.on("reopen")', { path: 'main.tsx', text: 'import { Application } from "nsh/desktop";\nimport { Menu } from "nsh/desktop";\nApplication.on("reopen", () => {});' }, {}],
    ],
    bad: [
      ['用了桌面应用菜单但没接 reopen', { path: 'main.tsx', text: 'import { Menu } from "nsh/desktop";\nMenu.setApplicationMenu([]);' }, {}],
    ],
    expectedBadLine: undefined,
  },

  'code/implementation-checklist-and-when-nsh-wrong': {
    good: [
      ['注释带 issue 链接的合规临时绕过说明', '// workaround: https://github.com/longbridge/nsh/issues/123\nconst x = 1;', {}],
    ],
    bad: [
      ['workaround 注释没写缺陷链接', '// workaround for text layout\nconst x = 1;', {}],
    ],
    expectedBadLine: 1,
  },
})

Object.assign(CASES, {
  'code/tsx-unit-choice-plain-vs-persistent': {
    good: [
      ['带 signal 的持久状态 Rust 组件合理', { path: 'src/ui/counter.rs', text: '#[component]\nfn Counter() -> impl IntoElement {\n    let c = signal(0);\n    view()\n}' }, {}],
      ['带 Scope 事件契约的组件合理', { path: 'src/ui/item.rs', text: '#[component]\npub fn Item(cx: Scope<ItemEvent>) -> impl IntoElement {\n    view()\n}' }, {}],
    ],
    bad: [
      ['ui 下无状态无 Scope 组件建议普通函数', { path: 'src/ui/badge_text.rs', text: '#[component]\nfn BadgeText() -> impl IntoElement {\n  view()\n}' }, {}],
    ],
    expectedBadLine: 2,
  },

  'design/submit-inflight-and-error-near': {
    good: [
      ['异步 fetch 提交按钮带 disabled 状态绑定', '<Button disabled={pending()} onPress={async () => { pending.set(true); await fetch("/submit"); pending.set(false); }}>提交</Button>', {}],
    ],
    bad: [
      ['fetch 提交按钮没有 disabled 防重复点击', '<Button onPress={async () => { await fetch("/submit"); }}>提交</Button>', {}],
    ],
    expectedBadLine: 1,
  },

  'design/tabular-nums-numbers': {
    good: [
      ['数值列加了 tabular-nums', '<Text class="text-end tabular-nums">{value.toFixed(2)}</Text>', {}],
      ['非数字格式化右对齐不触发', '<Text class="text-end">{label}</Text>', {}],
    ],
    bad: [
      ['数值格式化右对齐缺 tabular-nums', '<Text class="text-right">{price.toFixed(2)}</Text>', {}],
    ],
    expectedBadLine: 1,
  },

  'design/ai-api-verified-and-typed': {
    good: [
      ['正常类型传参无断言', '<Button size="md" variant="primary" />', {}],
    ],
    bad: [
      ['JSX prop 用 as never 蒙混', '<CustomBtn nonExistentProp={"x" as never} />', {}],
      ['JSX prop 用 as any 硬塞', '<CustomBtn size={123 as any} />', {}],
    ],
    expectedBadLine: 1,
  },

  'design/motion-reduce-compliance': {
    good: [
      ['带 transition 且配了 motion-reduce', '<View class="transition-opacity duration-150 motion-reduce:transition-none" />', {}],
      ['用 reduceMotion() 分支控制动效', 'const cls = reduceMotion() ? "" : "transition-transform duration-150";', {}],
    ],
    bad: [
      ['写 transition 时长却没 motion-reduce 处理', '<View class="transition-transform duration-150 active:scale-[0.97]" />', {}],
    ],
    expectedBadLine: 1,
  },

  'design/liquid-glass-window-material-base': {
    good: [
      ['窗口有 backdrop 时 NavPage 传了 contentBackground={false}', { path: 'App.tsx', text: '<NavPage title="A" contentBackground={false}>x</NavPage>' }, { isSingleSnippet: false, nshJson: { window: { backdrop: 'sidebar' } } }],
      ['无窗口材质时规则不适用（not-applicable）', '<View>x</View>', { isSingleSnippet: true }],
    ],
    bad: [
      ['窗口 backdrop 开启但 NavPage 没关 contentBackground', { path: 'App.tsx', text: '<NavPage title="A">x</NavPage>' }, { isSingleSnippet: false, nshJson: { window: { backdrop: 'sidebar' } } }],
    ],
    expectedBadLine: 1,
  },
})

// 校验登记表与 STATIC_DETECTORS 完全一一对应（不许有漏测的规则）
test('检测器测试登记表与 STATIC_DETECTORS 键集合完全相等（每条检测器都有正反例）', () => {
  const keysA = Object.keys(CASES).sort()
  const keysB = Object.keys(STATIC_DETECTORS).sort()
  assert.deepEqual(keysA, keysB)
  for (const [rid, spec] of Object.entries(CASES)) {
    assert.ok(Array.isArray(spec.good) && spec.good.length >= 1, `${rid} 的正例数组不能为空（防循环空转假通过）`)
    assert.ok(Array.isArray(spec.bad) && spec.bad.length >= 1, `${rid} 的反例数组不能为空（防循环空转假通过）`)
  }
})

for (const [ruleId, spec] of Object.entries(CASES)) {
  test(`规则 ${ruleId}：正例不误报`, () => {
    for (const [label, input, options] of spec.good) {
      const files = normalizeFiles(input)
      const res = runStaticOnFiles(files, { ...options, ruleIds: [ruleId], isSingleSnippet: options.isSingleSnippet ?? true })
      const hits = res.findings.filter((f) => f.ruleId === ruleId || (f.relatedRuleIds || []).includes(ruleId))
      assert.equal(hits.length, 0, `正例[${label}] 不应命中 ${ruleId}，实际：${JSON.stringify(hits.map((h) => h.message))}`)
      const cov = res.coverage.find((c) => c.ruleId === ruleId)
      assert.ok(cov?.status === 'passed' || cov?.status === 'not-applicable', `coverage 中该规则应记 passed 或 not-applicable，实际 ${cov?.status} (${cov?.reason})`)
    }
  })

  test(`规则 ${ruleId}：反例必命中且行号正确`, () => {
    spec.bad.forEach(([label, input, options], i) => {
      const files = normalizeFiles(input)
      const res = runStaticOnFiles(files, { ...options, ruleIds: [ruleId], isSingleSnippet: options.isSingleSnippet ?? true })
      const hits = res.findings.filter((f) => f.ruleId === ruleId || (f.relatedRuleIds || []).includes(ruleId))
      assert.ok(hits.length > 0, `反例[${label}] 应命中 ${ruleId}，实际未命中（共 ${res.summary.filesScanned} 文件）`)
      const expLine = typeof spec.expectedBadLine === 'function' ? spec.expectedBadLine(i) : spec.expectedBadLine
      const primary = hits[0]
      if (expLine !== undefined) {
        assert.equal(primary.location.line, expLine, `反例[${label}] 行号应为 ${expLine}，实际 ${primary.location.line}：${primary.message}`)
      } else {
        assert.ok(primary.message.length > 10, `反例[${label}] 应给出具体原因说明`)
      }
      const cov = res.coverage.find((c) => c.ruleId === ruleId)
      assert.equal(cov?.status, 'violated', `命中后 coverage 应记 violated`)
    })
  })
}

test('内联 nsh-audit-allow 注释可抑制指定行违规且 suppressedInline 计数公开', () => {
  const code = '// nsh-audit-allow: design/spacing-scale-membership 平台窗口物理边距\n<View class="p-[13px]" />;'
  const res = runStaticOnFiles([{ path: 'demo.tsx', text: code }], { ruleIds: ['design/spacing-scale-membership'] })
  assert.equal(res.findings.length, 0)
  assert.equal(res.summary.suppressedInline, 1)
  const res2 = runStaticOnFiles([{ path: 'demo.tsx', text: code }], { ruleIds: ['design/spacing-scale-membership'], policy: { allowInlineSuppressions: false } })
  assert.equal(res2.findings.length, 1)
})

function normalizeFiles(input) {
  if (Array.isArray(input)) return input
  if (typeof input === 'string') return [{ path: 'snippet.tsx', text: input }]
  return [input]
}
