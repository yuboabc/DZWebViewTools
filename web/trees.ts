import type { Part } from './editing'
import { byId, input, button, el, span, icon, glyphs, clip, shortName, toast } from './ui'

type Entry = { name: string; path: string; children?: Entry[] }
export type Project = { name: string; root: string; tree: Entry[] }
const isHtml = (s: string) => /\.html?$/i.test(s)

export class Files {
  private open = new Set<string>()
  private project!: Project
  private html: string[] = []
  path = ''
  constructor(private load: (path: string) => void) {
    input('filter').oninput = () => this.draw()
    input('filter').onkeydown = (e) => {
      if (e.key === 'Enter') byId('tree').querySelector<HTMLButtonElement>('.file.html')?.click()
      if (e.key === 'Escape') {
        input('filter').value = ''
        this.draw()
      }
    }
    button('collapse').onclick = () => {
      this.open.clear()
      input('filter').value = ''
      this.draw()
    }
  }
  setProject(project: Project, rescan = false) {
    this.project = project
    this.html = []
    const collect = (entries: Entry[]) =>
      entries.forEach((e) =>
        e.children ? collect(e.children) : isHtml(e.name) && this.html.push(e.path),
      )
    collect(project.tree)
    if (!rescan) {
      this.open.clear()
      input('filter').value = ''
    }
    const page =
      (rescan && this.html.includes(this.path) ? this.path : '') ||
      this.html.find((s) => s === 'tools/remote/gui/pages/expedition/index.html') ||
      this.html.find((s) => s === 'gui/pages/expedition/index.html') ||
      this.html.find((s) => /^index\.html?$/i.test(s)) ||
      this.html[0] ||
      ''
    byId('file-info').replaceChildren(icon(glyphs.CodeXml, 15), this.html.length + ' 个 HTML 页面')
    this.select(page)
    return page
  }
  converted(project: Project, dir: string, saved: string[]) {
    this.project = project
    this.open.add('')
    input('filter').value = ''
    const parts = dir.split('/')
    for (let i = 1; i <= parts.length; i++) this.open.add(parts.slice(0, i).join('/'))
    this.draw()
    const rows = Array.from(byId('tree').querySelectorAll<HTMLElement>('.file'))
    rows.find((row) => row.dataset.path === saved[0])?.scrollIntoView({ block: 'nearest' })
  }
  select(path: string) {
    this.path = path
    this.open.add('')
    const parts = path ? path.split('/') : []
    for (let i = 1; i < parts.length; i++) this.open.add(parts.slice(0, i).join('/'))
    const nav = byId('path')
    nav.replaceChildren()
    nav.title = this.project.root + (path ? '/' + path : '')
    const crumbs = [this.project.name, ...parts]
    if (crumbs.length > 5) crumbs.splice(1, crumbs.length - 4, '…')
    crumbs.forEach((p, i) => {
      if (i) nav.append(icon(glyphs.ChevronRight, 12))
      if (path && i === crumbs.length - 1) {
        const svg = icon(glyphs.CodeXml, 16)
        svg.classList.add('html-icon')
        nav.append(svg)
      }
      nav.append(span('', p))
    })
    this.draw()
    byId('tree').querySelector('.active')?.scrollIntoView({ block: 'nearest' })
  }
  private draw() {
    if (!this.project) return
    const q = input('filter').value.trim().toLowerCase()
    const tree = byId('tree')
    const root = { name: this.project.name, children: this.project.tree, path: '' }
    const hits = new Set<Entry>()
    function find(node: Entry) {
      node.children?.forEach(find)
      if (node.path.toLowerCase().includes(q) || node.children?.some((n) => hits.has(n))) hits.add(node)
    }
    if (q) find(root)
    const frag = document.createDocumentFragment()
    const render = (node: Entry, depth: number) => {
      if (q && !hits.has(node)) return
      const folder = !!node.children
      const opened = folder && (q || this.open.has(node.path))
      const ext = node.name.split('.').at(-1)?.toLowerCase()
      const kind = folder
        ? 'folder'
        : isHtml(node.name)
          ? 'html'
          : ext === 'css'
            ? 'css'
            : /\.(paa|jpe?g|png|webp|bmp|svg|gif)$/i.test(node.name)
              ? 'image'
              : 'other'
      const row = el(
        'button',
        'file ' +
          kind +
          (depth === 0 ? ' root' : '') +
          (this.path && this.path === node.path ? ' active' : ''),
      )
      row.dataset.path = node.path
      if (!folder && ext === 'png') {
        row.classList.add('png')
        row.draggable = true
      }
      row.style.paddingLeft = 11 + depth * 13 + (folder ? 0 : 19) + 'px'
      if (folder) {
        row.setAttribute('aria-expanded', String(!!opened))
        row.append(icon(opened ? glyphs.ChevronDown : glyphs.ChevronRight, 13))
      }
      const symbol = folder
        ? opened
          ? glyphs.FolderOpen
          : glyphs.Folder
        : kind === 'css'
          ? glyphs.Braces
          : kind === 'html'
            ? glyphs.CodeXml
            : kind === 'image'
              ? glyphs.FileImage
              : ext === 'json'
                ? glyphs.FileJson
                : ext === 'c' || ext === 'cpp'
                  ? glyphs.FileCode
                  : ext === 'md'
                    ? glyphs.FileText
                    : glyphs.File
      row.append(icon(symbol, 15), node.name)
      row.title =
        (node.path || this.project.root) +
        (folder ? ' · 拖入 PNG 转换为 PAA' : ext === 'png' ? ' · 拖到项目文件夹转换为 PAA' : '')
      row.onclick = () => {
        if (folder) {
          if (q) input('filter').value = ''
          if (opened) this.open.delete(node.path)
          else this.open.add(node.path)
          this.draw()
        } else if (isHtml(node.name)) this.load(node.path)
        else
          toast(
            kind === 'css'
              ? '请从 HTML 预览选中元素，在右侧样式中编辑 CSS'
              : '当前版本支持预览 HTML 文件',
          )
      }
      frag.append(row)
      if (opened) node.children?.forEach((c) => render(c, depth + 1))
    }
    render(root, 0)
    if (!frag.childNodes.length) frag.append(el('div', 'empty', '没有匹配的文件'))
    tree.replaceChildren(frag)
  }
}

const childNodes = (n: Element) =>
  n.localName === 'template' && 'content' in n ? (n as HTMLTemplateElement).content.children : n.children
const parent = (node: Element, doc: Document) =>
  node.parentElement ||
  Array.from(doc.querySelectorAll('template')).find((t) => t.content === node.parentNode) ||
  null

export class DomTree {
  private expanded = new Set<Element>()
  private rows = new Map<Element, HTMLElement>()
  private doc!: Document
  private matches: Element[] = []
  private matchIndex = 0
  private tree = byId('dom')
  selected: Element | null = null
  constructor(
    private hover: (node: Element | null) => void,
    private change: (node: Element) => void,
    private edit: (node: Element, part: Part, token: HTMLElement) => void,
    private context: (node: Element, event: MouseEvent) => void,
  ) {
    this.tree.onmouseleave = () => hover(null)
    button('find').onclick = () => {
      byId('dom-filter').hidden = false
      input('dom-search').focus()
      input('dom-search').select()
    }
    button('close-find').onclick = () => (byId('dom-filter').hidden = true)
    button('next').onclick = () => this.findNext()
    input('dom-search').oninput = () => {
      const q = input('dom-search').value.trim()
      this.matchIndex = 0
      this.matches = []
      if (q && this.doc) {
        try {
          this.matches = Array.from(this.doc.querySelectorAll(q))
        } catch {}
        if (!this.matches.length) {
          const includes = (s: string) => s.toLowerCase().includes(q.toLowerCase())
          this.matches = Array.from(this.doc.querySelectorAll('*')).filter(
            (n) =>
              includes(shortName(n)) ||
              [...n.attributes].some((a) => includes(a.value)) ||
              [...n.childNodes].some((c) => c.nodeType === 3 && includes(c.textContent || '')),
          )
        }
      }
      byId('matches').textContent = q ? String(this.matches.length) : ''
      if (this.matches.length) this.findNext()
    }
    input('dom-search').onkeydown = (e) => {
      if (e.key === 'Enter') this.findNext()
      if (e.key === 'Escape') button('close-find').click()
    }
  }
  private findNext() {
    if (!this.matches.length) return
    const i = this.matchIndex++ % this.matches.length
    this.select(this.matches[i], true)
    this.rows.get(this.matches[i])?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    byId('matches').textContent = i + 1 + '/' + this.matches.length
  }
  clear() {
    this.selected = null
    this.expanded.clear()
    this.rows.clear()
    this.matches = []
    input('dom-search').value = ''
    byId('matches').textContent = ''
    byId('trail').replaceChildren()
    this.tree.replaceChildren()
  }
  mount(doc: Document, node: Element) {
    this.clear()
    this.doc = doc
    this.expanded = new Set([doc.documentElement, doc.body, node])
    this.select(node)
  }
  select(node: Element, scroll = false) {
    const crumbs: Element[] = []
    for (let p: Element | null = node; p; p = parent(p, this.doc)) crumbs.unshift(p)
    for (const p of crumbs.slice(0, -1)) this.expanded.add(p)
    if (this.selected) this.rows.get(this.selected)?.classList.remove('active')
    this.selected = node
    if (!this.rows.has(node)) this.draw()
    const row = this.rows.get(node)
    row?.classList.add('active')
    if (!scroll) {
      row?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      this.tree.scrollLeft = 0
    }
    if (scroll && node.isConnected) node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const trail = byId('trail')
    trail.replaceChildren()
    for (const p of crumbs) {
      if (trail.children.length) trail.append(icon(glyphs.ChevronRight, 12))
      const b = el('button', '', shortName(p))
      b.onclick = () => this.select(p, true)
      b.onmouseenter = () => this.hover(p)
      b.onmouseleave = () => this.hover(null)
      trail.append(b)
    }
    trail.scrollLeft = trail.scrollWidth
    this.change(node)
  }

  row(node: Element) {
    return this.rows.get(node)
  }
  refreshStyles() {
    const win = this.doc.defaultView!
    for (const [node, row] of this.rows) {
      const display = win.getComputedStyle(node).display.replace('inline-', '')
      const badge = row.querySelector('.layout-tag')
      if (display === 'grid' || display === 'flex') {
        if (!badge) row.append(span('layout-tag', display))
        else if (badge.textContent !== display) badge.textContent = display
      } else badge?.remove()
      if (node.hasAttribute('style')) {
        const field = row.querySelector('.style-value')
        const value = clip(node.getAttribute('style')!)
        if (field && field.textContent !== value) field.textContent = value
      }
      if (node.localName === 'style') {
        const text = row.querySelector('.txt')
        const value = clip(node.textContent?.trim().replace(/\s+/g, ' ') || '', 65)
        if (text && text.textContent !== value) text.textContent = value
      }
    }
  }
  draw() {
    if (!this.doc) return
    const frag = document.createDocumentFragment()
    this.rows.clear()
    const win = this.doc.defaultView!
    const makeRow = (n: Element, depth: number) => {
      const row = el('div', 'dom-row')
      row.setAttribute('role', 'treeitem')
      row.style.paddingLeft = 6 + depth * 13 + 'px'
      row.dataset.depth = String(depth)
      row.onmouseenter = () => this.hover(n)
      row.onmouseleave = () => this.hover(null)
      row.onclick = () => this.select(n, true)
      row.oncontextmenu = (e) => this.context(n, e)
      row.onkeydown = (e) => {
        if (e.key === 'Enter') button('edit').click()
      }
      return row
    }
    const token = (node: Element, part: Part, style: string, text: string) => {
      const item = span(style + ' editable-part', text)
      item.ondblclick = (e) => {
        e.stopPropagation()
        this.hover(null)
        this.edit(node, part, item)
      }
      return item
    }
    const textToken = (node: Element, t: Text) =>
      token(node, { kind: 'text', node: t }, 'txt', clip(t.data.trim().replace(/\s+/g, ' '), 65))
    const render = (n: Element, depth: number) => {
      const row = makeRow(n, depth)
      row.classList.toggle('active', n === this.selected)
      row.tabIndex = n === this.selected ? 0 : -1
      this.rows.set(n, row)
      const children =
        n.localName === 'template' && 'content' in n
          ? (n as HTMLTemplateElement).content.childNodes
          : n.childNodes
      const expandable = !!childNodes(n).length
      const open = expandable && this.expanded.has(n)
      const arrow = span('chev')
      if (expandable) {
        arrow.append(icon(open ? glyphs.ChevronDown : glyphs.ChevronRight, 14))
        arrow.onclick = (e) => {
          e.stopPropagation()
          if (open) this.expanded.delete(n)
          else this.expanded.add(n)
          this.hover(null)
          this.draw()
        }
        row.setAttribute('aria-expanded', String(open))
      }
      const opening = span('opening')
      const tag = () => token(n, { kind: 'tag' }, 'tag', n.localName)
      opening.append(span('tag-punct', '<'), tag())
      for (const attr of n.attributes) {
        opening.append(
          ' ',
          token(n, { kind: 'name', name: attr.name }, 'attr', attr.name),
          span('', '='),
          span('quote', '"'),
          token(
            n,
            { kind: 'attribute', name: attr.name },
            attr.name === 'style' ? 'value style-value' : 'value',
            clip(attr.value),
          ),
          span('quote', '"'),
        )
      }
      opening.append(span('tag-punct', '>'))
      row.append(arrow, opening)
      if (expandable && !open) row.append(span('dots', '…'))
      if (!expandable) {
        for (const child of children) {
          if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim())
            row.append(textToken(n, child as Text))
        }
      }
      if (
        !open &&
        !/^(input|link|meta|img|br|hr|area|base|embed|param|source|track|wbr|col)$/i.test(n.localName)
      ) {
        row.append(span('tag-punct', '</'), tag(), span('tag-punct', '>'))
      }
      const layout = win.getComputedStyle(n).display.replace('inline-', '')
      if (layout === 'flex' || layout === 'grid') row.append(span('layout-tag', layout))
      row.ondblclick = (e) => {
        if ((e.target as Element).closest('.chev')) return
        this.hover(null)
        this.edit(n, { kind: 'opening' }, opening)
      }
      frag.append(row)
      if (open)
        for (const c of children) {
          if (c.nodeType === Node.ELEMENT_NODE) render(c as Element, depth + 1)
          else if (c.nodeType === Node.TEXT_NODE && c.textContent?.trim()) {
            const line = makeRow(n, depth + 1)
            line.append(span('chev'), textToken(n, c as Text))
            frag.append(line)
          }
        }
    }
    render(this.doc.documentElement, 0)
    this.tree.replaceChildren(frag)
  }
}
