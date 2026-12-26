const SEV_RANK = { error: 0, warn: 1, info: 2 }

/**
 * 跨指南/多来源 finding 合并：
 * 同一 sharedGroup 或同一 ruleId 在同一文件同一行（或同一运行时节点 viewId）只出一条主 finding，
 * 其余出处并入 relatedRuleIds，严重度取最高档，并保留所有证据片段。
 */
export function mergeAndSortFindings(rawList) {
  const buckets = new Map()
  for (const raw of rawList) {
    if (!raw || !raw.ruleId) continue
    const loc = raw.location || {}
    const nodeKey = raw.node?.viewId !== undefined && raw.node?.viewId !== null ? `view:${raw.node.viewId}` : ''
    const posKey = raw.dedupeKey || nodeKey || `${loc.file || ''}:${loc.line ?? 0}`
    const key = `${raw.sharedGroup || raw.ruleId}|${loc.file || ''}|${posKey}`
    const item = normalizeOne(raw)
    if (!buckets.has(key)) {
      buckets.set(key, item)
      continue
    }
    const cur = buckets.get(key)
    if ((SEV_RANK[item.severity] ?? 3) < (SEV_RANK[cur.severity] ?? 3)) {
      // 更严重的候选成为主 finding，原主 ruleId 进 related
      const keepRelated = new Set([...(cur.relatedRuleIds || []), cur.ruleId, ...(item.relatedRuleIds || [])])
      keepRelated.delete(item.ruleId)
      const merged = { ...item, relatedRuleIds: [...keepRelated].sort(), evidence: mergeEvidence(cur.evidence, item.evidence) }
      buckets.set(key, merged)
    } else {
      const extra = [item.ruleId, ...(item.relatedRuleIds || [])].filter((id) => id !== cur.ruleId)
      cur.relatedRuleIds = [...new Set([...(cur.relatedRuleIds || []), ...extra])].sort()
      cur.evidence = mergeEvidence(cur.evidence, item.evidence)
    }
  }

  const sorted = [...buckets.values()].sort((a, b) => {
    const sa = SEV_RANK[a.severity] ?? 3
    const sb = SEV_RANK[b.severity] ?? 3
    if (sa !== sb) return sa - sb
    const fa = a.location?.file || ''
    const fb = b.location?.file || ''
    if (fa !== fb) return fa < fb ? -1 : 1
    const la = a.location?.line ?? 0
    const lb = b.location?.line ?? 0
    if (la !== lb) return la - lb
    return a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0
  })

  return sorted.map((f, i) => ({
    id: `F${String(i + 1).padStart(4, '0')}`,
    ...f,
  }))
}

function normalizeOne(raw) {
  return {
    ruleId: raw.ruleId,
    relatedRuleIds: [...new Set(raw.relatedRuleIds || [])].filter((x) => x !== raw.ruleId).sort(),
    sharedGroup: raw.sharedGroup,
    guide: Array.isArray(raw.guide) ? raw.guide : raw.guide ? [raw.guide] : undefined,
    title: raw.title || raw.ruleId,
    level: raw.level || 'should',
    mode: raw.mode || 'auto',
    severity: raw.severity || 'warn',
    origin: raw.origin || 'unknown',
    location: raw.location || {},
    locationKind: raw.locationKind || (raw.location?.file ? 'exact' : 'runtime-node'),
    ...(raw.dedupeKey ? { dedupeKey: raw.dedupeKey } : {}),
    ...(raw.node ? { node: raw.node } : {}),
    message: String(raw.message || raw.title || raw.ruleId),
    evidence: raw.evidence || {},
    fix: raw.fix || {},
  }
}

function mergeEvidence(a, b) {
  if (JSON.stringify(a) === JSON.stringify(b)) return a
  return { primary: a, related: b }
}
