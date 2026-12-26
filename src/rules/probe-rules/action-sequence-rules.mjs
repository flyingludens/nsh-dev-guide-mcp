import { nodeMap, scopedNodeSet, inScope, outerInteractiveRoots, walkAx, INTERACTIVE_ROLES, viewportOf } from './snapshot-utils.mjs'

const SIZE_RANK = { '3xs': 0, '2xs': 1, xs: 2, sm: 3, small: 3, md: 4, medium: 4, base: 4, default: 4, lg: 5, large: 5, xl: 6, '2xl': 7 }

function nodeSummary(n) {
  return { viewId: n.id, testID: n.viewProps?.testID || null, role: n.viewProps?.role || null, frame: n.frame }
}

function round1(v) { return Math.round(v * 10) / 10 }

function median(nums) {
  const s = nums.slice().sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

function axDialogCount(snap) {
  return walkAx(snap.ax).filter((a) => a.role === 'dialog' || a.role === 'alertdialog').length
}

function axNodeCount(snap) {
  return walkAx(snap.ax).length
}

function selectedTabInfo(snap) {
  const axTabs = walkAx(snap.ax).filter((a) => String(a.role || '').toLowerCase() === 'tab')
  if (axTabs.length > 0) {
    const sel = axTabs.filter((a) => a.selected === true || a.selected === 'true')
    return { total: axTabs.length, selectedCount: sel.length, selectedNames: sel.map((a) => String(a.name || a.label || a.value || '')) }
  }
  const vpTabs = (snap.nodes || []).filter((n) => !n.hidden && String(n.viewProps?.role || '').toLowerCase() === 'tab')
  const sel = vpTabs.filter((n) => n.viewProps?.selected)
  return { total: vpTabs.length, selectedCount: sel.length, selectedNames: sel.map((n) => String(n.viewProps?.label || n.id)) }
}

function countAxInteractive(ax) {
  return walkAx(ax).filter((a) => INTERACTIVE_ROLES.has(String(a.role || '').toLowerCase())).length
}

function tabStepHasFocusChange(s, prevById) {
  const outlineNodes = s.nodes.filter((n) => !n.hidden && (n.style?.outlineWidth || 0) > 0)
  if (outlineNodes.length) return true
  const curById = new Map(s.nodes.map((n) => [n.id, n]))
  return (s.updatedStyleIds || []).some((id) => {
    const prev = prevById.get(id)
    const cur = curById.get(id)
    if (!cur || cur.hidden) return false
    if (!prev) return Boolean(cur.style?.backgroundColor)
    return prev.style?.backgroundColor !== cur.style?.backgroundColor || (cur.style?.borderColor !== prev.style?.borderColor && (cur.style?.borderWidths || []).some((w) => w > 0)) || JSON.stringify(prev.style?.borderWidths) !== JSON.stringify(cur.style?.borderWidths)
  })
}

/** 4 条单快照动作/探针记录规则（描述符形式，与 SINGLE_SNAPSHOT_PROBE_RULES 同样接进 evaluateProbeRun）。 */
export const ACTION_SINGLE_DESCRIPTORS = {
  'code/control-feedback-loop-sample-test': {
    applicable: (snap) => snap.tag === 'feedback-loop-probe' && Boolean(snap.feedbackLoopInfo && snap.feedbackLoopInfo.attempted),
    evaluate: (snap) => {
      const fl = snap.feedbackLoopInfo
      const out = []
      if (fl.deltaCalls !== 1 || fl.settledDeltaCalls !== fl.deltaCalls) {
        out.push({
          dedupeKey: `${snap.scenarioId || ''}|feedback-loop|${fl.componentName}|${fl.sampleIndex}`,
          message: `受控组件 ${fl.componentName} 反馈环测试未通过：一次用户按下后 onChange 回传次数增量为 ${fl.deltaCalls}（期望恰好 1 次），额外静置等待后累计变为 ${fl.settledDeltaCalls} 次${fl.deltaCalls !== 1 && fl.deltaCalls > 1 ? '——一次输入触发了多次回调或外部值回写触发了重入环' : fl.deltaCalls === 0 ? '——点击受控开关未触发 onChange 通知父层（单向假受控）' : ''}。`,
          evidence: fl,
          fix: { suggestion: '受控组件只在真实用户交互 handler 中调用一次 props.onChange(e)；不要在 effect 里监听 props.value 再回写 onChange（会造成外部同步→回调→再同步的循环）。' },
        })
      }
      return out
    },
  },

  'design/a11y-states-and-disabled-contract': {
    applicable: (snap) => Boolean(snap.disabledProbe && snap.disabledProbe.attempted && !snap.disabledProbe.error),
    evaluate: (snap) => {
      const dp = snap.disabledProbe
      // 契约：禁用控件 enabled() 为 false，或测试驱动按下被拒绝；满足其一即证明输入被拒绝。
      if (dp.enabled === false || dp.rejected === true || dp.code === 'ERR_NSH_TEST_DISABLED') return []
      return [{
        dedupeKey: `${snap.scenarioId || ''}|disabled-contract|${snap.sampleMeta?.sampleIndex ?? dp.role}`,
        node: { role: dp.role },
        message: `组件在期望禁用（disabled）的样本中，${dp.role} 控件的 app.enabled() 实测为 ${JSON.stringify(dp.enabled)}，且测试按下未被平台拒绝（rejected=false）：禁用态没有真正阻止用户输入，或只是视觉变灰未传 disabled prop。`,
        evidence: { disabledProbe: dp },
        fix: { suggestion: '把 disabled 状态透传给底层 nsh/base 控件的 disabled prop（不要只改 opacity 颜色），确保 enabled() 为 false 且 AX 树 disabled=true。' },
      }]
    },
  },

  'design/sound-restraint-runtime-audio': {
    applicable: (snap) => snap.tag !== 'tab' && (Boolean(snap.audioSummary && typeof snap.audioSummary.playCount === 'number') || Boolean(snap.hoverInfo?.tested)),
    evaluate: (snap, policy) => {
      const out = []
      const maxVol = policy.sound?.maxVolume ?? 0.8
      const hoverPlays = Number(snap.hoverInfo?.audioPlayDuringHover || 0)
      if (hoverPlays > 0) {
        out.push({
          dedupeKey: `${snap.scenarioId || ''}|sound-hover`,
          message: `鼠标 hover 移入第一个按钮的过程触发了 ${hoverPlays} 次音效播放（app.audio() 中 command="play" 增量）。指针悬停只是试探性浏览，不应发出声音。`,
          evidence: { audioPlayDuringHover: hoverPlays },
          fix: { suggestion: '把 play 音效从 hover 事件移除，只在用户明确 press/confirm 完成关键操作时保留轻量音效。' },
        })
      }
      const a = snap.audioSummary
      if (a) {
        if (typeof a.maxVolume === 'number' && a.maxVolume > maxVol + 1e-6) {
          out.push({
            dedupeKey: `${snap.scenarioId || ''}|sound-vol|${a.maxVolume}`,
            message: `本次运行播放的音效最大音量为 ${a.maxVolume}，超过建议的克制音量上限 ${maxVol}。`,
            evidence: { maxVolume: a.maxVolume, maxAllowed: maxVol },
            fix: { suggestion: `把音效 volume 降到 ≤${maxVol}（默认建议 0.5–0.7 区间）。` },
          })
        }
        if (typeof a.deltaPlayCount === 'number' && a.deltaPlayCount > 3) {
          out.push({
            dedupeKey: `${snap.scenarioId || ''}|sound-burst|${snap.checkpoint || snap.tag}`,
            message: `单个场景步骤（${snap.checkpoint || snap.tag}）内连续播放了 ${a.deltaPlayCount} 次音效，短促音效密集叠加会显得吵闹。`,
            evidence: { deltaPlayCount: a.deltaPlayCount, checkpoint: snap.checkpoint },
            fix: { suggestion: '给音效触发加节流/去重（同一动作短时间内只播一次），连续输入或列表快速变化时不要每次都发声。' },
          })
        }
      }
      return out
    },
  },

  'code/perf-deterministic-work-counts': {
    applicable: (snap) => Boolean(snap.workBudgetInfo && snap.workBudgetInfo.tested),
    evaluate: (snap, policy) => {
      const info = snap.workBudgetInfo
      const delta = info.delta || {}
      const mounted = Number(delta.mountItems || 0)
      const screenNodes = (snap.nodes || []).length || 100
      const limit = policy.workBudget?.maxMountItemsPerClick ?? Math.max(100, Math.floor(screenNodes * 1.5))
      if (mounted <= limit) return []
      return [{
        dedupeKey: `${snap.scenarioId || ''}|work-budget|${mounted}`,
        message: `单次按钮点击（${info.selector}）的工作量计数 mountItems 增量高达 ${mounted}（当前快照可见节点 ${screenNodes} 个，阈值 ${limit}）：一次简单点击挂载了大批新原生节点，疑似给根容器换了 key 或用整树重建代替局部 signal 更新。`,
        evidence: { workDelta: delta, screenNodes, limit, selector: info.selector },
        fix: { suggestion: '检查点击回调里是否修改了顶层列表 key / 重建了整个数据源数组 / 重挂整个页面树；改用 signal 局部更新受影响文本或样式。用 app.workCounts() 做跨机器确定性回归断言。' },
      }]
    },
  },

  'code/list-virtualization-runtime-probe': {
    applicable: (snap) => Boolean(snap.listProbeInfo && snap.listProbeInfo.tested),
    evaluate: (snap) => {
      const info = snap.listProbeInfo
      const expected = Number(info.expectedItems || 0)
      if (expected < 50) return [] // 少于 50 条的短列表不强制虚拟化
      const out = []
      const afterTexts = Number(info.textNodesAfter || 0)
      const beforeTexts = Number(info.textNodesBefore || 0)
      const growth = afterTexts - beforeTexts
      if (afterTexts > expected * 0.75) {
        out.push({
          dedupeKey: `${snap.scenarioId || ''}|list-virt-count|${afterTexts}`,
          message: `大数据集列表探针（${info.selector}，数据总量 ${expected} 条）滚动后屏幕上仍挂载了 ${afterTexts} 个文本节点（超过总条数的 75%，初始 ${beforeTexts} 个）：所有行都在树里全量渲染，没有做 List 虚拟化。`,
          evidence: info,
          fix: { suggestion: '改用 nsh 的 <List each={...} keyExtractor={...}> 虚拟化列表替代 <Scroll> 内 .map 全量渲染，保持屏外行卸载/复用。' },
        })
      } else if (growth > Math.max(40, expected * 0.3)) {
        out.push({
          dedupeKey: `${snap.scenarioId || ''}|list-virt-growth|${beforeTexts}|${afterTexts}`,
          message: `列表滚动过程中挂载文本节点数从 ${beforeTexts} 持续累积增长到 ${afterTexts}（+${growth}，数据 ${expected} 条）：离屏行没有被回收，长时间滚动内存与视图节点会线性膨胀。`,
          evidence: info,
          fix: { suggestion: '使用具备离屏回收机制的 <List> 组件承载长列表。' },
        })
      }
      return out
    },
  },
}

/** 跨快照/场景序列与 policy 配置驱动的规则求值：统一返回 { items: [{ ruleId, finding }], evaluatedCounts: Map, violationCounts: Map }。 */
export function evaluateCrossSnapshotActionRules(run, policy) {
  const snapshots = run.snapshots || []
  const items = []
  const evaluatedCounts = new Map()
  const violationCounts = new Map()

  const record = (rid, evaluated, findings) => {
    if (evaluated <= 0) return
    evaluatedCounts.set(rid, (evaluatedCounts.get(rid) || 0) + evaluated)
    if (findings.length) {
      violationCounts.set(rid, (violationCounts.get(rid) || 0) + findings.length)
      for (const f of findings) items.push({ ruleId: rid, finding: f })
    }
  }

  // 1) design/alignment-sibling-spines：policy.alignSelectors 显式声明的左/右对齐轴（默认不臆测未声明的对齐关系）
  {
    const groups = normalizeAlignSelectors(policy.alignSelectors)
    const fs = []
    let evaluated = 0
    if (groups.length > 0) {
      for (const snap of snapshots) {
        if (!['initial', 'custom', 'sample'].includes(snap.tag) || !Array.isArray(snap.nodes)) continue
        for (const g of groups) {
          const matched = snap.nodes.filter((n) => !n.hidden && n.viewProps?.testID && g.testIDs.includes(n.viewProps.testID))
          if (matched.length < 2) continue
          const edge = g.edge === 'right' ? 'right' : 'left'
          const pos = matched.map((n) => (edge === 'right' ? n.frame.x + n.frame.width : n.frame.x))
          const diff = Math.max(...pos) - Math.min(...pos)
          evaluated++
          if (diff > 0.5) {
            fs.push({
              dedupeKey: `${snap.scenarioId}|align-spine|${g.testIDs.join(',')}|${edge}|${round1(diff)}`,
              message: `指定对齐组 [${matched.map((m) => m.viewProps.testID).join(', ')}] 的${edge === 'right' ? '右' : '左'}缘实测坐标为 ${pos.map(round1).join('/')}pt，最大偏差 ${round1(diff)}pt（超过 0.5pt 像素对齐要求）。`,
              evidence: { scenarioId: snap.scenarioId, testIDs: g.testIDs, edge, positions: pos, deviationPt: round1(diff) },
              fix: { suggestion: '把这些兄弟区域放进同一个网格列/共享 padding 的父容器，去掉单独偏移类的硬编码 margin/translate。' },
            })
          }
        }
      }
    }
    record('design/alignment-sibling-spines', evaluated, fs)
  }

  // 2) design/a11y-keyboard-reach-and-activation：桌面键盘 Tab 序列能否把焦点移到任何控件上
  {
    const byScen = new Map()
    for (const s of snapshots) {
      if (!byScen.has(s.scenarioId)) byScen.set(s.scenarioId, [])
      byScen.get(s.scenarioId).push(s)
    }
    const fs = []
    let evaluated = 0
    for (const [scenId, snaps] of byScen) {
      const tabSteps = snaps.filter((s) => s.tag === 'tab').sort((a, b) => (a.tabStep || 0) - (b.tabStep || 0))
      if (tabSteps.length < 4) continue
      const axInteractive = countAxInteractive(tabSteps[0].ax)
      if (axInteractive < 2) continue
      const baseline = snaps.find((s) => s.tag === 'initial') || tabSteps[0]
      let prevById = new Map(baseline.nodes.map((n) => [n.id, n]))
      let focusedSteps = 0
      for (const s of tabSteps) {
        if (tabStepHasFocusChange(s, prevById)) focusedSteps++
        prevById = new Map(s.nodes.map((n) => [n.id, n]))
      }
      evaluated++
      if (focusedSteps === 0) {
        fs.push({
          dedupeKey: `${scenId}|kbd-reach`,
          message: `键盘可达性失败：屏幕上存在 ${axInteractive} 个交互控件，但连续按 ${tabSteps.length} 次 Tab 没有任何一步出现可见焦点环或焦点样式移动，键盘用户无法把焦点移到交互目标上执行 Enter/Space 激活。`,
          evidence: { scenarioId: scenId, tabPresses: tabSteps.length, focusedSteps, axInteractive },
          fix: { suggestion: '确认交互控件使用原生 Button/Switch 等可聚焦基元（不要用无焦点能力的纯 View），并给 focus-visible 焦点样式保留可见对比度。' },
        })
      }
    }
    record('design/a11y-keyboard-reach-and-activation', evaluated, fs)
  }

  // 3) design/selection-persists-and-ax：选中态切换 + AX 暴露 + 后续 hover/移动后保持
  {
    const byScen = new Map()
    for (const s of snapshots) {
      if (!byScen.has(s.scenarioId)) byScen.set(s.scenarioId, [])
      byScen.get(s.scenarioId).push(s)
    }
    const fs = []
    let evaluated = 0
    for (const [scenId, snaps] of byScen) {
      const before = snaps.find((s) => s.tag === 'selection-before')
      const after = snaps.find((s) => s.tag === 'selection-after')
      const persist = snaps.find((s) => s.tag === 'selection-persist') || after
      if (!before || !after) continue
      const b = selectedTabInfo(before)
      const a = selectedTabInfo(after)
      const p = selectedTabInfo(persist)
      if (a.total < 2) continue
      evaluated++
      const newSelectedAppeared = a.selectedCount > 0 && a.selectedNames.some((n) => !b.selectedNames.includes(n))
      const persisted = p.selectedCount > 0 && p.selectedNames.join('|') === a.selectedNames.join('|')
      if (!newSelectedAppeared || !persisted) {
        const reasonText = !newSelectedAppeared
          ? `点击第 2 个 tab 后选中状态没有变化（点击前 selected=${JSON.stringify(b.selectedNames)}，点击后=${JSON.stringify(a.selectedNames)}）`
          : `点击后选中了 ${JSON.stringify(a.selectedNames)}，但后续指针/键盘移动后选中态变成了 ${JSON.stringify(p.selectedNames)}（选中未持久保持）`
        fs.push({
          dedupeKey: `${scenId}|selection-persist`,
          message: `选中状态探针失败（场景 ${scenId}）：${reasonText}。选中状态应由外部 signal 单源驱动并同步到 AX selected 状态。`,
          evidence: { scenarioId: scenId, before: b, after: a, persist: p },
          fix: { suggestion: 'tab 的 selected 值绑定 signal，在 onPress 里更新该 signal（不要在 hover/失焦时重置 selected），确保 AX selected 同步为 true。' },
        })
      }
    }
    record('design/selection-persists-and-ax', evaluated, fs)
  }

  // 4) design/button-vs-link-external-only：link 角色必须打开外部 URL，而不是做内部跳转/弹窗/死链
  {
    const byScen = new Map()
    for (const s of snapshots) {
      if (!byScen.has(s.scenarioId)) byScen.set(s.scenarioId, [])
      byScen.get(s.scenarioId).push(s)
    }
    const fs = []
    let evaluated = 0
    for (const [scenId, snaps] of byScen) {
      const before = snaps.find((s) => s.tag === 'link-before')
      const after = snaps.find((s) => s.tag === 'link-after')
      if (!before || !after || !after.linkProbeInfo || after.linkProbeInfo.attempted === false) continue
      const info = after.linkProbeInfo
      evaluated++
      const openedDelta = Number(info.openedAfter || 0) - Number(info.openedBefore || 0)
      if (openedDelta > 0) continue // 成功调用了 openUrl 打开外部链接 → 合规

      const beforeTexts = (before.texts || []).join('\n')
      const afterTexts = (after.texts || []).join('\n')
      const textsChanged = beforeTexts !== afterTexts
      const dialogDelta = axDialogCount(after) - axDialogCount(before)
      const behavior = info.pressError
        ? `测试按下抛错（${info.pressError}）且未打开外部链接`
        : textsChanged
          ? '屏幕文字发生了内部页面变化但未调用外部 URL 打开'
          : dialogDelta > 0
            ? `弹出了 ${dialogDelta} 层新弹窗但未打开外部 URL（内部弹窗应用 button 触发）`
            : '点击后无任何外部 URL 打开也无任何反馈（空动作/死链）'
      fs.push({
        dedupeKey: `${scenId}|link-vs-button|${info.selector || 'role:link'}`,
        message: `role="link" 的外部链接契约未满足：${behavior}。指南要求 link 角色只用于打开外部 URL（openUrl 或 TextView 链接），内部页面跳转、打开弹窗或命令动作应使用 button 角色。`,
        evidence: { scenarioId: scenId, ...info, textsChanged, dialogDelta },
        fix: { suggestion: '外部文档/官网链接在 onPress 中调用 openUrl("https://...")；若是内部切换页面或弹窗，把 role 改为 button（或直接使用 nsh/base Button）。' },
      })
    }
    record('design/button-vs-link-external-only', evaluated, fs)
  }

  // 5) design/overlay-minimal-and-dismiss-focus：浮层打开克制（不一次叠多层 dialog）+ Escape/返回可关闭
  {
    const byScen = new Map()
    for (const s of snapshots) {
      if (!byScen.has(s.scenarioId)) byScen.set(s.scenarioId, [])
      byScen.get(s.scenarioId).push(s)
    }
    const fs = []
    let evaluated = 0
    for (const [scenId, snaps] of byScen) {
      const base = snaps.find((s) => s.tag === 'overlay-baseline')
      const opened = snaps.find((s) => s.tag === 'overlay-opened')
      const closed = snaps.find((s) => s.tag === 'overlay-closed')
      if (!base || !opened || !closed) continue
      const meta = closed.overlayProbeMeta || opened.overlayProbeMeta || {}
      const metric = (s) => Math.max(axDialogCount(s), s.nodes.filter((n) => n.kind === 'Modal' && !n.hidden).length)
      const bMetric = metric(base)
      const oMetric = metric(opened)
      const cMetric = metric(closed)
      const appeared = oMetric > bMetric || axNodeCount(opened) >= axNodeCount(base) + 2
      if (!appeared) continue // 触发按钮没有打开浮层（或被打开按钮禁用）→ 不计入已评估分母，诚实说明
      evaluated++
      const bAx = axNodeCount(base)
      const oAx = axNodeCount(opened)
      const cAx = axNodeCount(closed)
      const stillOpen = oMetric > bMetric ? cMetric > bMetric : cAx >= oAx - 1
      const dismissName = meta.dismissBy === 'back' ? '返回(back)' : 'Escape'
      if (stillOpen) {
        fs.push({
          dedupeKey: `${scenId}|overlay-dismiss|${dismissName}`,
          message: `浮层关闭契约失败：点击触发器后浮层出现（dialog/Modal 数 ${bMetric} → ${oMetric}，AX 节点 ${bAx} → ${oAx}），但按 ${dismissName} 后浮层仍未关闭（关闭后 dialog/Modal=${cMetric}，AX 节点=${cAx}）。用户无法通过标准键盘键退出顶层浮层。`,
          evidence: { scenarioId: scenId, beforeMetric: bMetric, openMetric: oMetric, closedMetric: cMetric, bAx, oAx, cAx, dismissBy: meta.dismissBy || 'escape' },
          fix: { suggestion: '给弹层传 closeOnEscape（默认 true）并透传 onOpenChange/onClose 关闭状态；若自建浮层，需监听 Escape/back 关闭顶层。' },
        })
      }
      if (oMetric - bMetric > 1) {
        fs.push({
          dedupeKey: `${scenId}|overlay-minimal|${oMetric - bMetric}`,
          message: `一次触发同时打开了 ${oMetric - bMetric} 层新 dialog 浮层，违背浮层最小化/一次只展示一个顶层浮层的原则。`,
          evidence: { scenarioId: scenId, newDialogs: oMetric - bMetric },
          fix: { suggestion: '合并同一步操作的浮层，或先关闭旧弹层再打开新弹层。' },
        })
      }
    }
    record('design/overlay-minimal-and-dismiss-focus', evaluated, fs)
  }

  // 6) design/component-size-prop-drives-geometry：跨样本比较同一组件不同 size 档位的实测高度
  {
    const byCompScen = new Map()
    for (const s of snapshots) {
      if (s.tag !== 'sample' || !s.sampleMeta) continue
      const sizeVal = s.sampleMeta.size
      if (sizeVal === null || sizeVal === undefined || sizeVal === '') continue
      const key = `${s.scenarioId}|${s.sampleMeta.componentName}`
      if (!byCompScen.has(key)) byCompScen.set(key, new Map())
      const bySize = byCompScen.get(key)
      const sz = String(sizeVal)
      if (!bySize.has(sz)) bySize.set(sz, [])
      bySize.get(sz).push(s)
    }
    const fs = []
    let evaluated = 0
    for (const [key, bySize] of byCompScen) {
      if (bySize.size < 2) continue
      const heightsBySize = new Map()
      for (const [sz, snaps] of bySize) {
        const hs = []
        for (const s of snaps) {
          const h = primaryControlHeight(s)
          if (h !== null) hs.push(h)
        }
        if (hs.length) heightsBySize.set(sz, median(hs))
      }
      if (heightsBySize.size < 2) continue
      evaluated++
      const sizes = [...heightsBySize.keys()]
      const hs = sizes.map((k) => heightsBySize.get(k))
      const minH = Math.min(...hs)
      const maxH = Math.max(...hs)
      const [scenId, compName] = key.split('|')

      // 单调性颠倒（已知标准档位序）
      let inversion = null
      for (let i = 0; i < sizes.length && !inversion; i++) {
        for (let j = 0; j < sizes.length; j++) {
          const ra = SIZE_RANK[sizes[i]]
          const rb = SIZE_RANK[sizes[j]]
          if (ra !== undefined && rb !== undefined && ra < rb && heightsBySize.get(sizes[i]) - heightsBySize.get(sizes[j]) > 1) {
            inversion = { smallSize: sizes[i], smallH: round1(heightsBySize.get(sizes[i])), largeSize: sizes[j], largeH: round1(heightsBySize.get(sizes[j])) }
            break
          }
        }
      }
      if (inversion) {
        fs.push({
          dedupeKey: `${scenId}|size-geometry-inv|${compName}`,
          message: `组件 ${compName} 的 size prop 尺寸顺序颠倒（场景 ${scenId}）：较小档位 ${inversion.smallSize} 的实测控件高度 ${inversion.smallH}pt 反而大于较大档位 ${inversion.largeSize} 的 ${inversion.largeH}pt。`,
          evidence: { componentName: compName, scenarioId: scenId, ...inversion, heightsBySize: Object.fromEntries([...heightsBySize].map(([k, v]) => [k, round1(v)])) },
          fix: { suggestion: '检查 size variant 映射表（如 cva/variant map）里 sm/md/lg 对应的高度类是否写反或互相覆盖。' },
        })
      } else if (maxH - minH <= 0.5) {
        fs.push({
          dedupeKey: `${scenId}|size-geometry-flat|${compName}`,
          message: `组件 ${compName} 提供了多个 size 档位（${sizes.join(', ')}），但样本实测主控件高度完全相同（均为 ${round1(minH)}pt，场景 ${scenId}）：size prop 很可能没有在组件内部接到尺寸样式上。`,
          evidence: { componentName: compName, scenarioId: scenId, sizes, heightPt: round1(minH), heightsBySize: Object.fromEntries([...heightsBySize].map(([k, v]) => [k, round1(v)])) },
          fix: { suggestion: '把组件的 size prop 映射到具体的高度/内边距样式变体（如 sm: h-8, md: h-10, lg: h-12），而不是接收后不消费。' },
        })
      }
    }
    record('design/component-size-prop-drives-geometry', evaluated, fs)
  }

  return { items, evaluatedCounts, violationCounts }
}

function normalizeAlignSelectors(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) out.push({ testIDs: [item.trim()], edge: 'left' })
    else if (item && Array.isArray(item.testIDs) && item.testIDs.length) {
      out.push({ testIDs: item.testIDs.map(String), edge: item.edge === 'right' ? 'right' : 'left' })
    } else if (item && Array.isArray(item.selectors) && item.selectors.length) {
      out.push({ testIDs: item.selectors.map(String).map((s) => s.replace(/^id:/, '')), edge: item.edge === 'right' ? 'right' : 'left' })
    }
  }
  return out
}

function primaryControlHeight(snap) {
  const byId = nodeMap(snap)
  const roots = outerInteractiveRoots(snap, byId)
  if (roots.length) {
    const sorted = roots.slice().sort((a, b) => (b.frame.width * b.frame.height) - (a.frame.width * a.frame.height))
    return sorted[0].frame.height
  }
  // 非交互组件（如卡片 size）：找 scope 根下最高非文本子块
  const scope = scopedNodeSet(snap, byId)
  let best = 0
  for (const n of snap.nodes) {
    if (!inScope(n, scope) || n.hidden || n.kind === 'Text' || n.frame.height <= 8) continue
    if (n.frame.height < best) continue
    if (scope && scope.has(n.id)) {
      const isScopeRoot = snap.scopeTestID && n.viewProps?.testID === snap.scopeTestID
      if (!isScopeRoot && n.frame.height <= 400) best = n.frame.height
    }
  }
  return best > 0 ? best : null
}
