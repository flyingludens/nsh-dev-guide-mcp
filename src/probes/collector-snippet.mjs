/**
 * 嵌入到生成的 *.test.tsx 里的采集器函数源码。
 * 原则：只采集原始观测（trace 快照由外部 trace 提供，测试内补 spanStyle 颜色字号、AX 树、workCounts、audio 调用记录和行为探针结果），
 * 每次查询独立 try/catch，绝不因单个查询失败中断整组测试；不使用 Node Buffer 等 NSH 环境没有的全局。
 */
export function collectorSnippetSource() {
  return `
let __prevAudioPlays = 0;

function __safe(fn) {
  try { return fn(); } catch (e) { return { __err: (e && e.code) ? e.code : String(e && e.message || e) }; }
}

function __collectSpanByText(app) {
  const out = {};
  let all = [];
  try { all = app.texts(); } catch (e) { return out; }
  const seen = new Set();
  let count = 0;
  for (const t of all) {
    if (typeof t !== 'string' || !t.trim() || seen.has(t)) continue;
    seen.add(t);
    if (t.startsWith('/')) continue; // text:/.../ 会被当正则解析，跳过这类以斜杠开头的特殊文本
    if (count >= 180) break;
    count++;
    out[t] = __safe(() => app.spanStyle('text:' + t));
  }
  return out;
}

function __collectAudioSummary(app) {
  const list = __safe(() => app.audio());
  if (!Array.isArray(list)) return null;
  let plays = 0;
  let maxVol = null;
  for (const c of list) {
    if (c && c.command === 'play') {
      plays++;
      if (typeof c.volume === 'number' && (maxVol === null || c.volume > maxVol)) maxVol = c.volume;
    }
  }
  const delta = plays - __prevAudioPlays;
  __prevAudioPlays = plays;
  return { playCount: plays, deltaPlayCount: delta, maxVolume: maxVol, totalAudioCalls: list.length };
}

async function __emitAudit(app, meta) {
  const ax = meta.scopeTestID ? __safe(() => app.accessibility('id:' + meta.scopeTestID)) : __safe(() => app.accessibility());
  const work = __safe(() => app.workCounts());
  const spanByText = __collectSpanByText(app);
  const texts = meta.scopeTestID ? __safe(() => app.texts('id:' + meta.scopeTestID)) : __safe(() => app.texts());
  const audioSummary = __collectAudioSummary(app);
  const payload = Object.assign({}, meta, { ax, work, spanByText, texts, audioSummary });
  console.log('__AUDIT__' + JSON.stringify(payload));
}

async function __runHoverProbe(app) {
  try {
    const sels = ['role:button >> nth=0'];
    let sel = null;
    for (const s of sels) { if (app.count(s) > 0) { sel = s; break; } }
    if (!sel) {
      return { tested: false, reason: '屏幕上没有 role:button 控件可做 hover 布局零变化探针' };
    }
    const before = app.layout(sel);
    const w0 = app.workCounts();
    const a0 = __safe(() => app.audio());
    await app.hover(sel);
    const w1 = app.workCounts();
    const after = app.layout(sel);
    const a1 = __safe(() => app.audio());
    let audioPlayDuringHover = 0;
    if (Array.isArray(a0) && Array.isArray(a1) && a1.length >= a0.length) {
      for (let i = a0.length; i < a1.length; i++) { if (a1[i] && a1[i].command === 'play') audioPlayDuringHover++; }
    }
    return { tested: true, selector: sel, before, after, layoutsDelta: w1.layouts - w0.layouts, mountItemsDelta: w1.mountItems - w0.mountItems, audioPlayDuringHover };
  } catch (e) {
    return { tested: false, reason: String((e && (e.code + ': ' + e.message)) || e) };
  }
}

async function __probeDisabledInSample(app, wrapperId) {
  const roles = ['button', 'switch', 'checkbox', 'radio', 'tab', 'menuitem'];
  for (const role of roles) {
    const sel = 'id:' + wrapperId + ' >> role:' + role + ' >> nth=0';
    try {
      if (app.count(sel) === 0) continue;
      const enabled = app.enabled(sel);
      try {
        await app.press(sel);
        return { attempted: true, role, enabled, rejected: false, code: null };
      } catch (pressErr) {
        return { attempted: true, role, enabled, rejected: true, code: (pressErr && pressErr.code) || String(pressErr && pressErr.message || pressErr) };
      }
    } catch (e) {
      return { attempted: true, role, error: String(e && e.code || e) };
    }
  }
  return { attempted: false, reason: '样本内未找到可 press 的标准 role 节点' };
}

function __countTextsInTree(nodes) {
  let c = 0;
  for (const n of nodes || []) {
    if (n && n.type === 'text') c++;
    if (n && Array.isArray(n.children)) c += __countTextsInTree(n.children);
  }
  return c;
}

function __findLayoutByTestID(nodes, tid) {
  for (const n of nodes || []) {
    if (n && n.testID === tid) return n;
    if (n && Array.isArray(n.children)) {
      const r = __findLayoutByTestID(n.children, tid);
      if (r) return r;
    }
  }
  return null;
}

async function __runListProbe(app, meta, spec) {
  const selector = String(spec.selector);
  const expectedItems = Number(spec.expectedItems || 200);
  const scrollBy = Number(spec.scrollBy || 1600);
  const tid = selector.startsWith('id:') ? selector.slice(3) : null;
  const beforeTree = __safe(() => app.layoutTree());
  const rootNode = Array.isArray(beforeTree) ? (tid ? __findLayoutByTestID(beforeTree, tid) : null) : null;
  const scopeTrees = rootNode ? [rootNode] : (Array.isArray(beforeTree) ? beforeTree : []);
  const textNodesBefore = __countTextsInTree(scopeTrees);
  let scrollsDone = 0;
  for (let i = 0; i < 2; i++) {
    try { await app.scroll(selector, scrollBy); scrollsDone++; } catch (e) { break; }
  }
  const afterTree = __safe(() => app.layoutTree());
  const afterRoot = Array.isArray(afterTree) ? (tid ? __findLayoutByTestID(afterTree, tid) : null) : null;
  const afterScope = afterRoot ? [afterRoot] : (Array.isArray(afterTree) ? afterTree : []);
  const textNodesAfter = __countTextsInTree(afterScope);
  await __emitAudit(app, Object.assign({}, meta, {
    tag: 'list-probe',
    checkpoint: 'probeList:' + selector,
    listProbeInfo: { tested: true, selector, expectedItems, scrollBy, scrollsDone, textNodesBefore, textNodesAfter },
  }));
}

async function __runSelectionProbe(app, meta) {
  if (app.count('role:tab') < 2) return false;
  await __emitAudit(app, Object.assign({}, meta, { tag: 'selection-before', checkpoint: 'selection-before' }));
  let pressError = null;
  try { await app.press('role:tab >> nth=1'); } catch (e) { pressError = String(e && (e.code || e.message) || e); }
  await __emitAudit(app, Object.assign({}, meta, { tag: 'selection-after', checkpoint: 'selection-after', selectionPressError: pressError }));
  // 移开指针/键盘焦点并静置，验证选中态保持
  try { if (app.count('role:tab >> nth=0') > 0) await app.hover('role:tab >> nth=0'); } catch (e) { /* hover 不支持平台忽略 */ }
  try { await app.keyboard.press('tab'); } catch (e) { /* 部分平台无键盘忽略 */ }
  await app.wait(50);
  await __emitAudit(app, Object.assign({}, meta, { tag: 'selection-persist', checkpoint: 'selection-persist' }));
  return true;
}

async function __runLinkProbe(app, meta, opts) {
  const sel = (opts && opts.selector) ? String(opts.selector) : 'role:link >> nth=0';
  if (app.count(sel) < 1) return false;
  const urlsBefore = __safe(() => app.openedUrls());
  const openedBefore = Array.isArray(urlsBefore) ? urlsBefore.length : 0;
  await __emitAudit(app, Object.assign({}, meta, { tag: 'link-before', checkpoint: 'link-before' }));
  let pressError = null;
  try { await app.press(sel); } catch (e) { pressError = String(e && (e.code || e.message) || e); }
  await app.wait(60);
  const urls = __safe(() => app.openedUrls());
  await __emitAudit(app, Object.assign({}, meta, {
    tag: 'link-after',
    checkpoint: 'link-after',
    linkProbeInfo: {
      attempted: true,
      selector: sel,
      openedAfter: Array.isArray(urls) ? urls.length : 0,
      openedBefore,
      openedUrls: Array.isArray(urls) ? urls : [],
      pressError,
    },
  }));
  return true;
}

async function __runWorkBudgetProbe(app, meta, opts) {
  const sel = (opts && opts.selector) ? String(opts.selector) : 'role:button >> nth=0';
  if (app.count(sel) < 1) return false;
  try { if (!app.enabled(sel)) return false; } catch (e) { /* enabled 不可查时继续 */ }
  const w0 = app.workCounts();
  let pressError = null;
  try { await app.press(sel); } catch (e) { pressError = String(e && (e.code || e.message) || e); }
  await app.wait(40);
  const w1 = app.workCounts();
  await __emitAudit(app, Object.assign({}, meta, {
    tag: 'work-budget-check',
    checkpoint: 'work-budget',
    workBudgetInfo: {
      tested: !pressError,
      selector: sel,
      pressError,
      delta: {
        ops: w1.ops - w0.ops,
        commits: w1.commits - w0.commits,
        mountItems: w1.mountItems - w0.mountItems,
        layouts: w1.layouts - w0.layouts,
        textMeasures: w1.textMeasures - w0.textMeasures,
      },
    },
  }));
  return true;
}
`
}
