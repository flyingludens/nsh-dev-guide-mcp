/**
 * 维护 --trace 挂载批次的增量状态树，并在每次 __AUDIT__ 观测点产出独立快照。
 * 规则：每次新应用的 `open(...)` 批次开始时清空状态树（每个生成测试只 open 一次，双保险防跨 app id 冲突）。
 */
export function createTraceWorld() {
  const nodes = new Map()
  let tokens = { numbers: {}, colors: {} }
  let lastBatchLabel = null
  let lastBatchIndex = -1
  let lastBatchUpdatedStyleIds = []
  let batchCounter = 0

  function ensureNode(id, kind = 'View') {
    if (!nodes.has(id)) {
      nodes.set(id, {
        id,
        kind,
        parentId: null,
        childIds: [],
        frameRel: null,
        hasEvents: false,
        style: {},
        viewProps: {},
        text: null,
      })
    } else if (kind && kind !== 'View') {
      nodes.get(id).kind = kind
    }
    return nodes.get(id)
  }

  function detachFromParent(node) {
    if (node.parentId !== null && nodes.has(node.parentId)) {
      const p = nodes.get(node.parentId)
      p.childIds = p.childIds.filter((c) => c !== node.id)
    }
    node.parentId = null
  }

  function deleteSubtree(id) {
    const n = nodes.get(id)
    if (!n) return
    detachFromParent(n)
    for (const c of [...n.childIds]) deleteSubtree(c)
    nodes.delete(id)
  }

  function applyItem(item) {
    switch (item.type) {
      case 'create':
        ensureNode(item.id, item.kind)
        break
      case 'insert': {
        const child = ensureNode(item.child)
        const parent = ensureNode(item.parent, item.parent === 1 ? 'Root' : 'View')
        detachFromParent(child)
        child.parentId = parent.id
        const idx = item.before !== null && item.before !== undefined ? parent.childIds.indexOf(item.before) : -1
        if (idx === -1) parent.childIds.push(child.id)
        else parent.childIds.splice(idx, 0, child.id)
        break
      }
      case 'remove': {
        const n = nodes.get(item.id)
        if (n) detachFromParent(n)
        break
      }
      case 'delete':
        deleteSubtree(item.id)
        break
      case 'frame': {
        const n = ensureNode(item.id)
        n.frameRel = { x: item.x, y: item.y, width: item.w, height: item.h }
        break
      }
      case 'style': {
        const n = ensureNode(item.id)
        Object.assign(n.style, item.style)
        lastBatchUpdatedStyleIds.push(n.id)
        break
      }
      case 'props': {
        const n = ensureNode(item.id)
        Object.assign(n.viewProps, item.viewProps)
        break
      }
      case 'events': {
        const n = ensureNode(item.id)
        n.hasEvents = item.hasEvents
        break
      }
      case 'text': {
        const n = ensureNode(item.id)
        n.text = item.text
        n.textContentSize = { width: item.contentW, height: item.contentH }
        break
      }
      case 'tokens': {
        tokens = {
          numbers: { ...tokens.numbers, ...item.tokens.numbers },
          colors: { ...tokens.colors, ...item.tokens.colors },
        }
        break
      }
      default:
        break
    }
  }

  return {
    applyBatch(batch) {
      // 空批次（仅由无操作日志触发）不覆盖上一个真实批次的 label 与样式变更 id
      if (!batch.items || batch.items.length === 0) return
      if (batch.label.startsWith('open(')) {
        nodes.clear()
        tokens = { numbers: {}, colors: {} }
      }
      lastBatchLabel = batch.label
      lastBatchIndex = batchCounter++
      lastBatchUpdatedStyleIds = []
      for (const item of batch.items) applyItem(item)
      computeAbsoluteFrames()
    },
    snapshot(extraMeta = {}) {
      // 快照独立深拷贝一份扁平节点数组，后续批次变化不会污染已产生的快照
      const flat = []
      const computeDepth = (id, depth, memo) => {
        if (memo.has(id)) return memo.get(id)
        const n = nodes.get(id)
        if (!n || n.parentId === null || !nodes.has(n.parentId)) {
          memo.set(id, depth)
          return depth
        }
        const d = computeDepth(n.parentId, depth, memo) + 1
        memo.set(id, d)
        return d
      }
      const memo = new Map()
      const all = [...nodes.values()]
      for (const n of all) {
        computeDepth(n.id, 0, memo)
        // hidden 综合 styleHidden 与祖先 hidden（后处理）
        const parent = n.parentId !== null ? nodes.get(n.parentId) : null
        flat.push({
          id: n.id,
          kind: n.kind,
          parentId: n.parentId,
          childIds: [...n.childIds],
          depth: memo.get(n.id) || 0,
          frameRel: n.frameRel ? { ...n.frameRel } : { x: 0, y: 0, width: 0, height: 0 },
          frame: computeRootFrame(n),
          hasEvents: n.hasEvents,
          style: { ...n.style },
          viewProps: { ...n.viewProps, hitSlop: { ...(n.viewProps.hitSlop || {}) } },
          text: n.text,
          textContentSize: n.textContentSize ? { ...n.textContentSize } : undefined,
          hidden: Boolean(n.style.styleHidden || (parent && parent.hidden)),
        })
      }
      // 继承祖先 hidden
      const byId = new Map(flat.map((f) => [f.id, f]))
      for (const f of flat) {
        if (f.hidden) continue
        let p = f.parentId
        while (p !== null && byId.has(p)) {
          if (byId.get(p).hidden || byId.get(p).style.styleHidden) { f.hidden = true; break }
          p = byId.get(p).parentId
        }
      }
      return {
        ...extraMeta,
        batchLabel: lastBatchLabel,
        batchIndex: lastBatchIndex,
        updatedStyleIds: [...lastBatchUpdatedStyleIds],
        tokens: JSON.parse(JSON.stringify(tokens)),
        nodes: flat,
      }
    },
  }

  function computeRootFrame(n) {
    let x = n.frameRel ? n.frameRel.x : 0
    let y = n.frameRel ? n.frameRel.y : 0
    let p = n.parentId
    const seen = new Set([n.id])
    while (p !== null && nodes.has(p) && !seen.has(p)) {
      seen.add(p)
      const pn = nodes.get(p)
      x += pn.frameRel ? pn.frameRel.x : 0
      y += pn.frameRel ? pn.frameRel.y : 0
      p = pn.parentId
    }
    return {
      x: round2(x),
      y: round2(y),
      width: n.frameRel ? round2(n.frameRel.width) : 0,
      height: n.frameRel ? round2(n.frameRel.height) : 0,
    }
  }

  function computeAbsoluteFrames() {
    // 根坐标已按需计算，无额外写回
  }
}

function round2(v) {
  return Math.round(v * 100) / 100
}

/**
 * 把 parseTraceStream 的有序事件流重放为按 __AUDIT__ 分段的快照列表，
 * 同时收集运行期警告、测试失败与 audit-error 记录。
 */
export function buildTraceObservations(events) {
  const world = createTraceWorld()
  const snapshots = []
  const runtimeWarnings = []
  const testFailures = []
  const auditErrors = []
  const parseErrors = []

  for (const ev of events) {
    if (ev.type === 'batch') {
      world.applyBatch(ev)
    } else if (ev.type === 'audit') {
      snapshots.push(world.snapshot(ev.record || {}))
    } else if (ev.type === 'audit-error') {
      auditErrors.push(ev.record)
    } else if (ev.type === 'runtime-warn') {
      runtimeWarnings.push(ev.line)
    } else if (ev.type === 'test-fail') {
      testFailures.push(ev.line)
    } else if (ev.type === 'parse-error') {
      parseErrors.push(ev.message)
    }
  }
  return { snapshots, runtimeWarnings, testFailures, auditErrors, parseErrors }
}
