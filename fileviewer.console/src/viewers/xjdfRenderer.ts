/**
 * XJDF/JDF 结构化预览渲染器（CIP4 印刷作业票，ISO 10141，本质 XML）。
 *
 * 生态现状：CIP4 JDFEditor 是 Java 桌面程序、xJdfLib 仅解析层且只覆盖 XJDF 2.x，
 * 浏览器端无现成组件 ⇒ 自研。两种方言分治：
 *  - XJDF 2.x：<XJDF> 根——ProcessList/ProcessGroup 工艺链（ProcessIDRef 解引用）+ ResourceData 资源表；
 *  - JDF 1.x ：<JDF> 根——AgentPool/Agent 递归树（ResourceLinkPool 的 Input/Output 关联资源池）+ ResourcePool 表。
 * 安全纪律：XML 内容一律 textContent/createElement 落 DOM，绝不 innerHTML（文件内容不可信）；
 * 解析失败降级为源码视图，不白屏。
 */
import type { FileViewerRendererPlugin } from '@file-viewer/core'

const STYLE = `
.xjdf-shell{height:100%;overflow:auto;background:#f5f7fb;color:#142335;font-size:14px;padding:20px 24px;box-sizing:border-box}
.xjdf-shell *{box-sizing:border-box}
.xjdf-head{background:#fff;border-radius:12px;padding:16px 20px;box-shadow:0 1px 3px rgba(15,23,42,.08);margin-bottom:16px}
.xjdf-title{font-size:18px;font-weight:700;margin:0 0 4px}
.xjdf-sub{color:#64748b;font-size:12px;margin:0 0 12px}
.xjdf-meta{display:flex;flex-wrap:wrap;gap:8px 22px}
.xjdf-meta span{color:#475569;font-size:13px}
.xjdf-meta b{color:#0f172a;font-weight:600}
.xjdf-card{background:#fff;border-radius:12px;padding:14px 20px 18px;box-shadow:0 1px 3px rgba(15,23,42,.08);margin-bottom:16px}
.xjdf-card h3{margin:0 0 12px;font-size:15px}
.xjdf-card h3 em{font-style:normal;color:#94a3b8;font-weight:400;font-size:12px;margin-left:8px}
.xjdf-table{width:100%;border-collapse:collapse;font-size:13px}
.xjdf-table th{text-align:left;color:#64748b;font-weight:600;border-bottom:1px solid #e2e8f0;padding:6px 10px;white-space:nowrap}
.xjdf-table td{border-bottom:1px solid #f1f5f9;padding:6px 10px;vertical-align:top;word-break:break-all}
.xjdf-tag{display:inline-block;background:rgba(31,150,110,.12);color:#0f8f62;border-radius:6px;padding:1px 8px;font-size:12px;font-weight:600;margin-right:6px}
.xjdf-tag.gray{background:#eef2f7;color:#475569;font-weight:400}
.xjdf-tag.warn{background:#fff4ed;color:#b42318}
.xjdf-chain{display:flex;flex-direction:column;gap:0}
.xjdf-group{border-left:3px solid #0f8f62;padding:2px 0 8px 14px;margin-left:0}
.xjdf-group .xjdf-group{border-left-color:#94a3b8;margin-top:8px}
.xjdf-group-name{font-weight:700;margin-bottom:6px}
.xjdf-steps{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.xjdf-step{background:#f1f5f9;border:1px solid #e2e8f0;border-radius:8px;padding:4px 10px;font-size:13px}
.xjdf-step b{font-weight:600}
.xjdf-step small{color:#64748b;margin-left:6px}
.xjdf-arrow{color:#94a3b8}
.xjdf-agent{border:1px solid #e2e8f0;border-radius:10px;padding:10px 14px;margin:0 0 10px;background:#fbfcfe}
.xjdf-agent .xjdf-agent{margin-left:18px;background:#fff}
.xjdf-agent-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:4px}
.xjdf-agent-head b{font-size:14px}
.xjdf-io{color:#475569;font-size:12px;margin-top:4px}
.xjdf-io em{font-style:normal;color:#94a3b8;margin-right:4px}
.xjdf-err{background:#fff4ed;border:1px solid #fecdca;border-radius:10px;padding:10px 14px;color:#b42318;margin-bottom:14px;font-size:13px}
.xjdf-bar{position:sticky;top:0;z-index:5;display:flex;justify-content:flex-end;margin:-20px -24px 12px;padding:10px 24px;background:#f5f7fb}
.xjdf-toggle{border:1px solid #e2e8f0;background:#fff;border-radius:8px;padding:6px 14px;font-size:12px;color:#475569;cursor:pointer;box-shadow:0 1px 2px rgba(15,23,42,.05)}
.xjdf-toggle:hover{border-color:#0f8f62;color:#0f8f62}
.xjdf-raw{background:#0f172a;color:#d7e2f0;border-radius:10px;padding:14px 16px;font:12px/1.6 Consolas,Monaco,monospace;white-space:pre-wrap;word-break:break-all;margin:0}
.xjdf-empty{color:#94a3b8;font-size:13px}
.xjdf-svgwrap{overflow:auto;border:1px solid #e2e8f0;border-radius:10px;background:#f8fafc;padding:12px;margin-top:12px}
.xjdf-svg{display:block;width:100%;max-width:680px;height:auto;background:#fff;box-shadow:0 1px 4px rgba(15,23,42,.10)}
`

const el = (tag: string, cls?: string, text?: string) => {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  if (text !== undefined) n.textContent = text
  return n
}

const attr = (node: Element | null | undefined, name: string): string => node?.getAttribute(name) || ''

const childrenOf = (node: Element | null, tag: string): Element[] =>
  node ? [...node.children].filter(c => c.tagName === tag) : []

const firstChild = (node: Element | null, tag: string): Element | null =>
  node ? [...node.children].find(c => c.tagName === tag) || null : null

/** 从 AttributeList/AttributePool 里挑前 N 个非空属性做摘要 */
const attrSummary = (node: Element, limit = 4): Array<[string, string]> => {
  const out: Array<[string, string]> = []
  for (const a of node.children) {
    if (a.tagName !== 'Attribute' && a.tagName !== 'MergedAttribute') continue
    const name = a.getAttribute('Name') || ''
    const value = a.getAttribute('Value') || ''
    if (name && value && !['@', '$'].some(p => value.startsWith(p))) {
      out.push([name, value])
      if (out.length >= limit) break
    }
  }
  return out
}

const metaRow = (parent: HTMLElement, pairs: Array<[string, string]>) => {
  const row = el('div', 'xjdf-meta')
  for (const [k, v] of pairs) {
    if (!v) continue
    const s = el('span')
    s.append(el('b', undefined, k), ' ' + v)
    row.append(s)
  }
  if (row.children.length) parent.append(row)
}

/** XML DOM 的 getElementsByTagName 支持带前缀限定名（cw:Unit），比 CSS 转义选择器稳 */
const getAny = (node: Element | Document, tag: string): Element[] =>
  [...node.getElementsByTagName(tag)]

const num = (v: string): number => {
  const n = parseFloat(v)
  return Number.isFinite(n) ? n : NaN
}

const table = (headers: string[], rows: string[][]): HTMLElement => {
  const t = el('table', 'xjdf-table')
  const thead = el('thead')
  const trh = el('tr')
  headers.forEach(h => trh.append(el('th', undefined, h)))
  thead.append(trh)
  const tbody = el('tbody')
  for (const r of rows) {
    const tr = el('tr')
    r.forEach(c => tr.append(el('td', undefined, c)))
    tbody.append(tr)
  }
  t.append(thead, tbody)
  const wrap = el('div')
  wrap.append(t)
  return wrap
}

// ---------------- 拼版视图（cw: 印厂端拼版扩展，JDF/XJDF 通用） ----------------

const PALETTE = ['#0f8f62', '#2563eb', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#be185d', '#4d7c0f']

/** 纸张尺寸：Media/@Dimension("787 1092") → Layout/@SurfaceContentsBox → 单元最大外框兜底 */
function sheetSize(root: Element, units: Element[]): [number, number] {
  for (const m of getAny(root, 'Media')) {
    const d = (attr(m, 'Dimension') || '').trim().split(/\s+/).map(num)
    if (d.length >= 2 && d[0] > 0 && d[1] > 0) return [d[0], d[1]]
  }
  for (const l of getAny(root, 'Layout')) {
    const b = (attr(l, 'SurfaceContentsBox') || '').trim().split(/\s+/).map(num)
    if (b.length === 4 && b[2] > 0 && b[3] > 0) return [b[2], b[3]]
  }
  let w = 0, h = 0
  for (const u of units) {
    w = Math.max(w, num(attr(u, 'XMm')) + num(attr(u, 'WMm')))
    h = Math.max(h, num(attr(u, 'YMm')) + num(attr(u, 'HMm')))
  }
  return [w, h]
}

const renderImpositionProbe = (root: Element) =>
  getAny(root, 'cw:Unit').some(u => !Number.isNaN(num(attr(u, 'XMm'))) && !Number.isNaN(num(attr(u, 'YMm'))))

function renderImposition(root: Element, host: HTMLElement): boolean {
  const units = getAny(root, 'cw:Unit').filter(u =>
    !Number.isNaN(num(attr(u, 'XMm'))) && !Number.isNaN(num(attr(u, 'YMm'))))
  if (!units.length) return false
  const items = getAny(root, 'cw:Item')
  const [sw, sh] = sheetSize(root, units)
  if (!(sw > 0 && sh > 0)) return false

  const card = el('div', 'xjdf-card')
  const h3 = el('h3', undefined, `拼版排布（${units.length} 个单元`)
  h3.append(el('em', undefined, `纸张 ${sw}×${sh}mm · PDF 坐标原点在左下`))
  h3.append('）')
  card.append(h3)

  // 图例：按 Item 上色
  const legend = el('div', 'xjdf-steps')
  const colorOf = new Map<string, string>()
  items.forEach((it, i) => colorOf.set(attr(it, 'Id') || attr(it, 'Name'), PALETTE[i % PALETTE.length]))
  items.forEach((it, i) => {
    const chip = el('span', 'xjdf-step')
    const dot = el('span', 'xjdf-tag', `${attr(it, 'Name') || '?'} ${attr(it, 'WMm')}×${attr(it, 'HMm')}mm`)
    dot.style.background = PALETTE[i % PALETTE.length] + '22'
    dot.style.color = PALETTE[i % PALETTE.length]
    chip.append(dot)
    if (attr(it, 'Qty')) chip.append(el('small', undefined, '数量 ' + attr(it, 'Qty')))
    legend.append(chip)
  })
  card.append(legend)

  // SVG 排布图（createElementNS 构造，无注入面）
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', `0 0 ${sw} ${sh}`)
  svg.setAttribute('class', 'xjdf-svg')
  const bg = document.createElementNS(NS, 'rect')
  bg.setAttribute('width', String(sw)); bg.setAttribute('height', String(sh))
  bg.setAttribute('fill', '#fff'); bg.setAttribute('stroke', '#94a3b8')
  svg.append(bg)
  for (const u of units) {
    const x = num(attr(u, 'XMm')), y = num(attr(u, 'YMm'))
    const w = num(attr(u, 'WMm')) || 10, h = num(attr(u, 'HMm')) || 10
    const r = document.createElementNS(NS, 'rect')
    r.setAttribute('x', String(x))
    // Y 翻转：PDF/JDF 原点在左下，SVG 在左上
    r.setAttribute('y', String(sh - y - h))
    r.setAttribute('width', String(w))
    r.setAttribute('height', String(h))
    const color = colorOf.get(attr(u, 'ItemId')) || '#64748b'
    const rotated = attr(u, 'Rotated') === '是'
    r.setAttribute('fill', color + (rotated ? '30' : '55'))
    r.setAttribute('stroke', color)
    r.setAttribute('stroke-width', '0.8')
    if (rotated) r.setAttribute('stroke-dasharray', '3 2')
    const title = document.createElementNS(NS, 'title')
    title.textContent = `#${attr(u, 'Index') || '?'} ${attr(u, 'ItemName') || ''} @(${x},${y}) ${w}×${h}mm${rotated ? ' 旋转' : ''}`
    r.append(title)
    svg.append(r)
  }
  const wrap = el('div', 'xjdf-svgwrap')
  wrap.append(svg)
  card.append(wrap)
  host.append(card)
  return true
}

/** 输出文件清单：FileSpec（版面图/刀模图/生产单等 PDF 名） */
function renderFileSpecs(root: Element, host: HTMLElement) {
  const specs = getAny(root, 'FileSpec').filter(f => attr(f, 'URL'))
  if (!specs.length) return
  const card = el('div', 'xjdf-card')
  card.append(el('h3', undefined, `输出文件（${specs.length}）`))
  const rows = specs.map(f => [attr(f, 'Name') || attr(f, 'ID'), attr(f, 'URL'), attr(f, 'MimeType'), attr(f, 'ResourceUsage')])
  card.append(table(['名称', '文件', '类型', '用途'], rows))
  host.append(card)
}

/** 资源表（通用收集：XJDF 的 ResourceData/ResourceSet 与 JDF 的 ResourcePool 一网打尽） */
function renderResources(root: Element, host: HTMLElement) {
  const resources = getAny(root, 'Resource').concat(getAny(root, 'Media'), getAny(root, 'Layout'))
  const seen = new Set<Element>()
  const uniq = resources.filter(r => !seen.has(r) && (seen.add(r), true))
  if (!uniq.length) return
  const card = el('div', 'xjdf-card')
  card.append(el('h3', undefined, `资源（${uniq.length}）`))
  const rows = uniq.map(r => {
    const set = r.parentElement && /ResourceSet|ResourceData|ResourcePool/.test(r.parentElement.tagName)
      ? (attr(r.parentElement, 'Name') || attr(r.parentElement, 'Usage') || '') : ''
    const al = firstChild(r, 'AttributeList') || r
    const attrs = attrSummary(al, 3).map(([k, v]) => `${k}=${v}`).join('；')
    const dims = ['VejU', 'VejL', 'VejV'].map(v => {
      const a = firstChild(firstChild(r, v), 'AttributeList')
      return a ? attr(a, 'Length') : ''
    }).filter(Boolean).join('×')
    return [
      r.tagName === 'Resource' ? attr(r, 'Class') || attr(r, 'Type') : r.tagName,
      attr(r, 'DescriptiveName') || attr(r, 'Name') || attr(r, 'ID') || attr(r, 'ResourceID'),
      set,
      dims || attr(r, 'Dimension') || attr(r, 'Quantity') || '',
      attrs,
    ]
  })
  card.append(table(['类别', '名称/ID', '来源组', '幅面/数量', '关键属性'], rows))
  host.append(card)
}

// ---------------- XJDF 2.x ----------------

function renderXjdf(root: Element, host: HTMLElement) {
  const head = el('div', 'xjdf-head')
  head.append(
    el('h2', 'xjdf-title', attr(root, 'DescriptiveName') || attr(root, 'Description') || attr(root, 'JobID') || attr(root, 'ID') || 'XJDF 作业'),
    el('p', 'xjdf-sub', 'XJDF ' + (attr(root, 'Version') || '2.x') + '（CIP4 作业票·结构化视图）'),
  )
  metaRow(head, [
    ['JobID', attr(root, 'JobID')], ['ID', attr(root, 'ID')], ['Customer', attr(root, 'Customer')],
    ['Type', attr(root, 'Type')], ['Category', attr(root, 'Category')], ['Types', attr(root, 'Types')],
    ['Created', attr(root, 'Created')], ['TotalSheets', attr(root, 'TotalSheets')],
    ['ProductID', attr(root, 'ProductID')],
  ])
  host.append(head)

  const hasImposition = renderImpositionProbe(root)

  // 工序映射：ProcessData 内全部 Process（含嵌套）按 ID 索引，供 ProcessList 解引用
  const processMap = new Map<string, Element>()
  root.querySelectorAll('Process').forEach(p => {
    const id = p.getAttribute('ID')
    if (id && !processMap.has(id)) processMap.set(id, p)
  })

  // 工艺链：ProcessList/ProcessGroup 递归
  const chainCard = el('div', 'xjdf-card')
  chainCard.append(el('h3', undefined, '工艺链'))
  const renderGroup = (group: Element, depth: number): HTMLElement => {
    const box = el('div', 'xjdf-group')
    const name = attr(group, 'DescriptiveName') || attr(group, 'ID') || '工序组'
    box.append(el('div', 'xjdf-group-name', name))
    const steps = el('div', 'xjdf-steps')
    const subGroups: Element[] = []
    const elements = childrenOf(group, 'ProcessGroupElement')
    elements.forEach((ge, i) => {
      if (i) steps.append(el('span', 'xjdf-arrow', '→'))
      const proc = processMap.get(ge.getAttribute('ProcessIDRef') || '')
      const step = el('div', 'xjdf-step')
      step.append(el('b', undefined, attr(proc, 'DescriptiveName') || attr(proc, 'Type') || ge.getAttribute('ProcessIDRef') || '?'))
      if (proc && attr(proc, 'Type')) step.append(el('small', undefined, attr(proc, 'Type')))
      steps.append(step)
      const sub = ge.getAttribute('ProcessGroupIDRef')
      if (sub && depth < 6) {
        const subGroup = [...root.querySelectorAll('ProcessGroup')].find(g => g.getAttribute('ID') === sub)
        if (subGroup) subGroups.push(subGroup)
      }
    })
    if (!elements.length) steps.append(el('span', 'xjdf-empty', '（空工序组）'))
    box.append(steps)
    subGroups.forEach(sg => box.append(renderGroup(sg, depth + 1)))
    return box
  }
  const processList = firstChild(root, 'ProcessList')
  const groups = childrenOf(processList, 'ProcessGroup')
  if (groups.length) {
    // XJDF 的 ProcessList 平铺全部工序组、嵌套靠 @ProcessGroupIDRef 引用——
    // 只渲染"未被任何 ProcessGroupElement 引用"的根组，其余仅经嵌套出现（防重复渲染）
    const referenced = new Set<string>()
    root.querySelectorAll('ProcessGroupElement').forEach(ge => {
      const ref = ge.getAttribute('ProcessGroupIDRef')
      if (ref) referenced.add(ref)
    })
    const roots = groups.filter(g => !referenced.has(g.getAttribute('ID') || ''))
    const chain = el('div', 'xjdf-chain')
    ;(roots.length ? roots : groups).forEach(g => chain.append(renderGroup(g, 0)))
    chainCard.append(chain)
    host.append(chainCard)
  } else if (!hasImposition) {
    chainCard.append(el('p', 'xjdf-empty', '未找到 ProcessList 工序定义'))
    host.append(chainCard)
  }

  // 拼版排布图（cw: 扩展）→ 输出文件 → 资源表（ResourceData/ResourceSet 通用收集）
  renderImposition(root, host)
  renderFileSpecs(root, host)
  renderResources(root, host)
}

// ---------------- JDF 1.x ----------------

function renderJdf(root: Element, host: HTMLElement, resourceIndex: Map<string, Element>) {
  const head = el('div', 'xjdf-head')
  head.append(
    el('h2', 'xjdf-title', attr(root, 'DescriptiveName') || attr(root, 'JobID') || 'JDF 作业'),
    el('p', 'xjdf-sub', 'JDF ' + (attr(root, 'JDFVersion') || attr(root, 'Version') || '1.x') + '（CIP4 作业票·结构化视图）'),
  )
  metaRow(head, [
    ['JobID', attr(root, 'JobID')], ['Type', attr(root, 'Type')], ['Types', attr(root, 'Types')],
    ['Action', attr(root, 'Type-Action')], ['Status', attr(root, 'Status')],
  ])
  host.append(head)

  // Agent 树
  const agentCard = el('div', 'xjdf-card')
  agentCard.append(el('h3', undefined, '工序树（Agent）'))
  const renderAgent = (agent: Element): HTMLElement => {
    const box = el('div', 'xjdf-agent')
    const h = el('div', 'xjdf-agent-head')
    h.append(el('b', undefined, attr(agent, 'Type') || 'Agent'))
    if (attr(agent, 'Type-Action')) h.append(el('span', 'xjdf-tag gray', attr(agent, 'Type-Action')))
    if (attr(agent, 'Status')) h.append(el('span', attr(agent, 'Status') === 'Finished' ? 'xjdf-tag' : 'xjdf-tag warn', attr(agent, 'Status')))
    if (attr(agent, 'AgentID')) h.append(el('span', 'xjdf-tag gray', 'AgentID: ' + attr(agent, 'AgentID')))
    box.append(h)
    const comment = childrenOf(agent, 'Comment').map(c => c.textContent || '').filter(Boolean).join(' / ')
    if (comment) box.append(el('div', 'xjdf-io', comment))
    const links = childrenOf(firstChild(agent, 'ResourceLinkPool'), 'ResourceLink')
    for (const usage of ['Input', 'Output']) {
      const names = links.filter(l => l.getAttribute('Usage') === usage).map(l => {
        const res = resourceIndex.get(l.getAttribute('rRef') || '')
        if (!res) return l.getAttribute('rRef') || '?'
        return `${attr(res, 'PoolType') || attr(res, 'Class')}${attr(res, 'Quantity') ? ' ×' + attr(res, 'Quantity') : ''}`
      })
      if (names.length) {
        const io = el('div', 'xjdf-io')
        io.append(el('em', undefined, usage === 'Input' ? '输入:' : '产出:'), names.join('、'))
        box.append(io)
      }
    }
    childrenOf(firstChild(agent, 'AgentPool'), 'Agent').forEach(child => box.append(renderAgent(child)))
    return box
  }
  const agents = childrenOf(firstChild(root, 'AgentPool'), 'Agent')
  if (agents.length) agents.forEach(a => agentCard.append(renderAgent(a)))
  else agentCard.append(el('p', 'xjdf-empty', '未找到 AgentPool'))
  host.append(agentCard)

  // 拼版排布图（cw: 扩展）→ 输出文件 → 资源表（ResourcePool/Resource + Media/Layout 通用收集）
  renderImposition(root, host)
  renderFileSpecs(root, host)
  renderResources(root, host)
}

// ---------------- 入口 ----------------

async function renderXjdfFile(buffer: ArrayBuffer, target: HTMLDivElement) {
  const style = document.createElement('style')
  style.textContent = STYLE
  target.append(style)
  const shell = el('div', 'xjdf-shell')
  target.append(shell)

  const text = new TextDecoder('utf-8').decode(buffer)

  // 顶栏(sticky 右上角) + 结构化/原始 XML 双视图互斥：切源码时结构化整体隐藏，不再同屏混排
  const bar = el('div', 'xjdf-bar')
  const btn = el('button', 'xjdf-toggle', '查看原始 XML')
  bar.append(btn)
  const structured = el('div', 'xjdf-structured')
  const raw = el('pre', 'xjdf-raw')
  raw.textContent = text
  raw.style.display = 'none' // 初态=结构化：源码块创建即隐藏（setMode 只在切换/降级时接管显隐）
  let mode: 'structured' | 'raw' = 'structured'
  const setMode = (m: 'structured' | 'raw') => {
    mode = m
    structured.style.display = m === 'raw' ? 'none' : ''
    raw.style.display = m === 'raw' ? '' : 'none'
    btn.textContent = m === 'raw' ? '返回结构化视图' : '查看原始 XML'
  }
  btn.addEventListener('click', () => setMode(mode === 'raw' ? 'structured' : 'raw'))
  // 降级提示独立于双视图（源码态也要看得见"为什么降级"）
  const notice = el('div', 'xjdf-notice')
  shell.append(bar, notice, structured, raw)

  const doc = new DOMParser().parseFromString(text, 'application/xml')
  const parseError = doc.querySelector('parsererror')
  const root = doc.documentElement

  if (parseError || !root) {
    notice.append(el('div', 'xjdf-err', 'XML 解析失败：' + (parseError?.textContent || '空文档') + '。已降级为源码视图。'))
    setMode('raw')
  } else {
    try {
      if (root.tagName === 'XJDF') renderXjdf(root, structured)
      else if (root.tagName === 'JDF') {
        const resourceIndex = new Map<string, Element>()
        doc.querySelectorAll('Resource').forEach(r => {
          const id = r.getAttribute('ResourceID') || r.getAttribute('ID')
          if (id && !resourceIndex.has(id)) resourceIndex.set(id, r)
        })
        renderJdf(root, structured, resourceIndex)
      } else structured.append(el('div', 'xjdf-err', `未识别的根元素 <${root.tagName}>（期望 XJDF 或 JDF）。`))
    } catch (e) {
      structured.append(el('div', 'xjdf-err', '结构化渲染异常：' + (e instanceof Error ? e.message : String(e))))
    }
    // 结构化面为空（未知根/异常）时直接进源码视图，不留白屏
    if (!structured.children.length) setMode('raw')
  }

  return {
    $el: target,
    unmount() {
      target.replaceChildren()
    },
  }
}

export const xjdfRenderer = {
  id: 'file-viewer-renderer-xjdf',
  label: 'micro-platform XJDF/JDF renderer',
  definitions: [{
    id: 'xjdf',
    label: 'XJDF/JDF',
    category: 'document',
    extensions: ['jdf', 'xjdf'],
    async: true,
    supportLevel: 'structured',
    status: 'stable',
    capabilities: { download: true, print: false, exportHtml: false },
  }],
  handlers: [{
    rendererId: 'xjdf',
    handler: (buffer: ArrayBuffer, target: HTMLDivElement) => renderXjdfFile(buffer, target),
  }],
} as unknown as FileViewerRendererPlugin

export default xjdfRenderer
