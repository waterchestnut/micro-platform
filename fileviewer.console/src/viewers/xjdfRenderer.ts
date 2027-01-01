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
.xjdf-toggle{border:1px solid #e2e8f0;background:#fff;border-radius:8px;padding:4px 12px;font-size:12px;color:#475569;cursor:pointer;float:right}
.xjdf-toggle:hover{border-color:#0f8f62;color:#0f8f62}
.xjdf-raw{background:#0f172a;color:#d7e2f0;border-radius:10px;padding:14px 16px;font:12px/1.6 Consolas,Monaco,monospace;white-space:pre-wrap;word-break:break-all;margin:0}
.xjdf-empty{color:#94a3b8;font-size:13px}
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

// ---------------- XJDF 2.x ----------------

function renderXjdf(root: Element, host: HTMLElement) {
  const head = el('div', 'xjdf-head')
  head.append(
    el('h2', 'xjdf-title', attr(root, 'Description') || attr(root, 'JobID') || attr(root, 'ID') || 'XJDF 作业'),
    el('p', 'xjdf-sub', 'XJDF ' + (attr(root, 'Version') || '2.x') + '（CIP4 作业票·结构化视图）'),
  )
  metaRow(head, [
    ['JobID', attr(root, 'JobID')], ['ID', attr(root, 'ID')], ['Customer', attr(root, 'Customer')],
    ['Type', attr(root, 'Type')], ['Created', attr(root, 'Created')], ['TotalSheets', attr(root, 'TotalSheets')],
    ['ProductID', attr(root, 'ProductID')],
  ])
  host.append(head)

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
  } else {
    chainCard.append(el('p', 'xjdf-empty', '未找到 ProcessList 工序定义'))
  }
  host.append(chainCard)

  // 资源表：ResourceData/Resource
  const resCard = el('div', 'xjdf-card')
  const resources = childrenOf(firstChild(root, 'ResourceData'), 'Resource')
  resCard.append(el('h3', undefined, `资源（${resources.length}）`))
  if (resources.length) {
    const rows = resources.map(r => {
      const attrs = attrSummary(firstChild(r, 'AttributeList') || r, 4)
        .map(([k, v]) => `${k}=${v}`).join('；')
      const dims = ['VejU', 'VejL', 'VejV'].map(v => {
        const al = firstChild(firstChild(r, v), 'AttributeList')
        return al ? attr(al, 'Length') : ''
      }).filter(Boolean).join('×')
      return [attr(r, 'Class'), attr(r, 'Name') || attr(r, 'ID'), dims || attr(r, 'Quantity') || '', attrs]
    })
    resCard.append(table(['类别', '名称/ID', '幅面/数量', '关键属性'], rows))
  } else {
    resCard.append(el('p', 'xjdf-empty', '无 ResourceData'))
  }
  host.append(resCard)
}

// ---------------- JDF 1.x ----------------

function renderJdf(root: Element, host: HTMLElement, resourceIndex: Map<string, Element>) {
  const head = el('div', 'xjdf-head')
  head.append(
    el('h2', 'xjdf-title', attr(root, 'JobID') || 'JDF 作业'),
    el('p', 'xjdf-sub', 'JDF ' + (attr(root, 'JDFVersion') || '1.x') + '（CIP4 作业票·结构化视图）'),
  )
  metaRow(head, [
    ['JobID', attr(root, 'JobID')], ['Type', attr(root, 'Type')],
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

  // 资源池表
  const resCard = el('div', 'xjdf-card')
  const resources = childrenOf(firstChild(root, 'ResourcePool'), 'Resource')
  resCard.append(el('h3', undefined, `资源池（${resources.length}）`))
  if (resources.length) {
    const rows = resources.map(r => {
      const poolAl = firstChild(r, 'MergedAttributePool')
      const attrs = attrSummary(poolAl || r, 4).map(([k, v]) => `${k}=${v}`).join('；')
      return [attr(r, 'Class'), attr(r, 'PoolType'), attr(r, 'ResourceID'), attr(r, 'Quantity'), attrs]
    })
    resCard.append(table(['类别', '池类型', '资源ID', '数量', '关键属性'], rows))
  } else {
    resCard.append(el('p', 'xjdf-empty', '无 ResourcePool'))
  }
  host.append(resCard)
}

// ---------------- 入口 ----------------

async function renderXjdfFile(buffer: ArrayBuffer, target: HTMLDivElement) {
  const style = document.createElement('style')
  style.textContent = STYLE
  target.append(style)
  const shell = el('div', 'xjdf-shell')
  target.append(shell)

  const text = new TextDecoder('utf-8').decode(buffer)
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  const parseError = doc.querySelector('parsererror')
  const root = doc.documentElement

  const rawCard = el('div', 'xjdf-card')
  const btn = el('button', 'xjdf-toggle', '查看原始 XML')
  let rawShown = false
  const raw = el('pre', 'xjdf-raw')
  raw.textContent = text
  btn.addEventListener('click', () => {
    rawShown = !rawShown
    btn.textContent = rawShown ? '返回结构化视图' : '查看原始 XML'
    rawCard.replaceChildren(btn, ...(rawShown ? [raw] : []))
  })
  rawCard.append(btn)

  if (parseError || !root) {
    shell.append(el('div', 'xjdf-err', 'XML 解析失败：' + (parseError?.textContent || '空文档') + '。已降级为源码视图。'))
    rawShown = true
    rawCard.replaceChildren(btn, raw)
    shell.append(rawCard)
  } else {
    const resourceIndex = new Map<string, Element>()
    doc.querySelectorAll('Resource').forEach(r => {
      const id = r.getAttribute('ResourceID') || r.getAttribute('ID')
      if (id && !resourceIndex.has(id)) resourceIndex.set(id, r)
    })
    try {
      if (root.tagName === 'XJDF') renderXjdf(root, shell)
      else if (root.tagName === 'JDF') renderJdf(root, shell, resourceIndex)
      else shell.append(el('div', 'xjdf-err', `未识别的根元素 <${root.tagName}>（期望 XJDF 或 JDF）。`))
    } catch (e) {
      shell.append(el('div', 'xjdf-err', '结构化渲染异常：' + (e instanceof Error ? e.message : String(e))))
    }
    shell.append(rawCard)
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
