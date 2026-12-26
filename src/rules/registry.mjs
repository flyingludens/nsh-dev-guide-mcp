import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const STANDARDS_DIR = path.join(ROOT_DIR, 'standards')

let cachedCatalog = null
let cachedPolicy = null
let cachedProvenance = null
let byIdMap = null

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

export function loadCatalog() {
  if (!cachedCatalog) {
    cachedCatalog = readJson(path.join(STANDARDS_DIR, 'rules-catalog.json'))
    byIdMap = new Map(cachedCatalog.map((r) => [r.id, r]))
  }
  return cachedCatalog
}

export function getDefaultPolicy() {
  if (!cachedPolicy) cachedPolicy = readJson(path.join(STANDARDS_DIR, 'policy-default.json'))
  return cachedPolicy
}

export function getProvenance() {
  if (!cachedProvenance) cachedProvenance = readJson(path.join(STANDARDS_DIR, 'provenance.json'))
  return cachedProvenance
}

export function getRuleById(id) {
  loadCatalog()
  return byIdMap.get(id) || null
}

export function filterRules({ guide, level, mode, engine } = {}) {
  return loadCatalog().filter((r) => {
    if (guide && guide !== 'all' && r.guide !== guide) return false
    if (level && r.level !== level) return false
    if (mode && r.mode !== mode) return false
    if (engine && r.engine !== engine) return false
    return true
  })
}

function tokenize(text) {
  const lower = String(text || '').toLowerCase()
  const words = lower.match(/[a-z0-9_/-]+/g) || []
  const cjkRuns = lower.match(/[一-鿿]+/g) || []
  const cjkTokens = []
  for (const run of cjkRuns) {
    if (run.length <= 4) cjkTokens.push(run)
    for (let i = 0; i < run.length - 1; i++) cjkTokens.push(run.slice(i, i + 2))
    if (run.length >= 3) cjkTokens.push(run.slice(0, 3))
  }
  return [...new Set([...words.filter((w) => w.length >= 2), ...cjkTokens])]
}

/**
 * 规则检索：ruleIds 精确命中优先；否则按 query 词元在 id/title/section/quote/how 中加权打分。
 * 返回 { rules, missingRuleIds }，找不到的指定 ruleId 如实放在 missingRuleIds 里，绝不静默丢弃。
 */
export function searchRules({ query, ruleIds, guide, level, limit = 20 } = {}) {
  const catalog = loadCatalog()
  const missingRuleIds = []

  if (Array.isArray(ruleIds) && ruleIds.length > 0) {
    const out = []
    for (const id of ruleIds) {
      const hit = byIdMap.get(id)
      if (hit && (!guide || guide === 'all' || hit.guide === guide) && (!level || hit.level === level)) out.push(hit)
      else missingRuleIds.push(id)
    }
    return { rules: out, missingRuleIds }
  }

  const tokens = tokenize(query)
  if (!tokens.length) return { rules: [], missingRuleIds }

  const scored = []
  for (const r of catalog) {
    if (guide && guide !== 'all' && r.guide !== guide) continue
    if (level && r.level !== level) continue
    const idText = r.id.toLowerCase()
    const title = r.title.toLowerCase()
    const section = r.section.toLowerCase()
    const quote = r.quote.toLowerCase()
    const how = r.how.toLowerCase()
    let score = 0
    for (const t of tokens) {
      if (idText.includes(t)) score += 8
      if (title.includes(t)) score += 6
      if (section.includes(t)) score += 4
      if (quote.includes(t)) score += 3
      if (how.includes(t)) score += 1
    }
    // must 规则同分时优先，方便模型优先看到硬性约束
    if (score > 0) scored.push({ r, score: score + (r.level === 'must' ? 1.5 : 0) })
  }
  scored.sort((a, b) => b.score - a.score || (a.r.id < b.r.id ? -1 : 1))
  return { rules: scored.slice(0, limit).map((x) => x.r), missingRuleIds: [] }
}
