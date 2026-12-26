import './app.css'
import './layers.css'
import './network.css'
import './conversion.css'
import { installConversion } from './conversion'
import { InlineEditor } from './editing'
import { applyDayZ, previewPaa, refreshLayout } from './dz'
import { NetworkPanel } from './network'
import { SourceMapIndex } from './source'
import { Properties, type Edit } from './styles'
import { Files, DomTree, type Project } from './trees'
import { api, byId, button, input, layoutHandles, nameOf, toast, icon, glyphs } from './ui'
import { Viewport } from './viewport'

const hint = byId('hint')
const editing = new InlineEditor(
  () => (saving || opening || loading ? undefined : index),
  (edit) => commit(edit),
  () => mode(),
)
const guide = byId<HTMLDialogElement>('guide')
const viewport = new Viewport()
const frame = viewport.frame
const files = new Files((path) => void load(path))
const properties = new Properties((edit, restore) => commit(edit, 'edit', restore))
const network = new NetworkPanel(byId('network'), (page, since) => api('network', { page, since }))
const dom = new DomTree(
  (node) => viewport.hover(editing.active ? null : node),
  (node) => {
    if (!index) return
    viewport.layers.select(node)
    properties.show(index, node)
    const loc = index.range(node)
    button('edit').disabled = !loc
    byId('location').textContent = loc
      ? nameOf(loc.path) + ' · 第 ' + loc.line + ' 行'
      : '浏览器生成节点'
  },
  (node, part, token) => editing.token(node, part, token),
  (node, e) => contextMenu(node, e, false),
)
let index: SourceMapIndex | undefined
let page = ''
let inspect = true
let saving = false
let loading = false
let opening = false
let sequence = 0
const undo: Edit[] = [],
  redo: Edit[] = []

layoutHandles()
viewport.layers.onSelect = (node) => {
  if (editing.active || saving || loading) return
  showNetwork(false)
  dom.select(node)
}
viewport.layers.onContext = (node, e) => contextMenu(node, e, false)
installConversion(async (dir, saved) => files.converted(await api<Project>('tree'), dir, saved))
network.onCount = (n) => (byId('netcount').textContent = n ? String(n) : '')
viewport.onResize = () => {
  if (!index || editing.active) return
  dom.draw()
  properties.render()
}
function showNetwork(visible: boolean) {
  byId('network').hidden = !visible
  byId('elements').hidden = visible
  button('elements-tab').setAttribute('aria-selected', String(!visible))
  button('network-tab').setAttribute('aria-selected', String(visible))
  button('find').hidden = button('edit').hidden = visible
  network.show(visible)
}
function ready() {
  button('undo').disabled = !undo.length || saving || loading
  button('redo').disabled = !redo.length || saving || loading
  button('reload').disabled = !files.path || loading || saving
  button('layers').disabled = !index || loading
  button('open').disabled = button('rescan').disabled = saving || opening
  input('compat').disabled = saving
  byId('saved').querySelector('span')!.textContent = saving
    ? '正在保存'
    : loading
      ? '正在加载'
      : index
        ? '已同步'
        : '未载入'
}
function mode() {
  const layers = viewport.layers.active
  button('pick').setAttribute('aria-pressed', String(inspect && !layers))
  button('layers').setAttribute('aria-pressed', String(layers))
  button('layers').title = layers ? '返回平面预览 (Esc)' : '查看页面 3D 层级'
  hint.textContent = !files.path
    ? '请选择 HTML 文件'
    : layers
      ? '拖动旋转 · Shift + 拖动平移 · 滚轮缩放 · 点击选择元素 · Esc 退出 3D'
      : inspect
        ? '双击原位编辑，右键编辑为 HTML，单击样式值修改 CSS'
        : '浏览模式 · Ctrl+Shift+C 开启元素检查'
  viewport.hover(null)
}
function contextMenu(node: Element, e: MouseEvent, preview: boolean) {
  if (editing.active || !index || saving || loading) return
  e.preventDefault()
  viewport.hover(null)
  if (!document.body.classList.contains('focus')) showNetwork(false)
  dom.select(node)
  editing.menuAt(e, preview ? frame : null, () => editHtml(node))
}
function attach(doc: Document) {
  editing.listen(doc)
  doc.addEventListener('contextmenu', (e) => contextMenu(e.target as Element, e, true), true)
  const target = (e: Event) => e.target as Element
  doc.addEventListener(
    'pointermove',
    (e) => {
      if (!editing.active && inspect && target(e).nodeType === 1) viewport.hover(target(e))
    },
    true,
  )
  doc.addEventListener('pointerleave', () => viewport.hover(null))
  doc.addEventListener(
    'click',
    (e) => {
      if (editing.active || saving || loading) return
      if (inspect || target(e).closest('a')) e.preventDefault()
      if (!inspect) return
      showNetwork(false)
      dom.select(target(e))
    },
    true,
  )
  doc.addEventListener(
    'dblclick',
    (e) => {
      if (editing.active || saving || loading) return
      e.preventDefault()
      showNetwork(false)
      dom.select(target(e))
      viewport.hover(null)
      editing.preview(target(e), e)
    },
    true,
  )
  doc.addEventListener('submit', (e) => e.preventDefault())
  doc.addEventListener('keydown', shortcuts, true)
}

function elementPath(node: Element | null): number[] {
  const path: number[] = []
  while (node?.parentElement) {
    path.unshift(Array.prototype.indexOf.call(node.parentElement.children, node))
    node = node.parentElement
  }
  return path
}
function restoreNode(doc: Document, positions: number[]) {
  let node = doc.documentElement
  for (const pos of positions) {
    const child = node.children[pos]
    if (!child) break
    node = child as HTMLElement
  }
  return node
}
function clear() {
  editing.reset()
  if (viewport.layers.active) {
    viewport.setLayers(false, null)
    mode()
  }
  index = undefined
  dom.clear()
  properties.clear()
  button('edit').disabled = true
  byId('location').textContent = ''
  viewport.hover(null)
}
async function load(path: string, keep = false, afterSave = false) {
  if ((saving || opening) && !afterSave) return
  const seq = ++sequence
  const restoreLayers = keep && viewport.layers.active
  const node = keep && dom.selected ? elementPath(dom.selected) : undefined
  const scroll = keep
    ? [
        frame.contentWindow?.scrollX || 0,
        frame.contentWindow?.scrollY || 0,
        byId('styles').scrollTop,
        byId('dom').scrollTop,
      ]
    : [0, 0, 0, 0]
  loading = true
  clear()
  files.select(path)
  ready()
  byId('empty').hidden = !!path
  byId('framebox').hidden = !path
  if (!keep) showNetwork(false)
  try {
    if (!path) {
      frame.src = 'about:blank'
      page = ''
      network.reset('')
      mode()
      return
    }
    hint.textContent = '正在加载 ' + path
    const start = await api<{ page: string; source: string }>('preview', {
      path,
      compat: input('compat').checked,
    })
    if (seq !== sequence) return
    page = start.page
    const id = page
    const prefix = '/_view/' + id + '/'
    const resource = (p: string) => prefix + p.split('/').map(encodeURIComponent).join('/')
    const toPath = (href: string) => {
      const url = new URL(href)
      if (url.origin !== location.origin) return null
      return decodeURIComponent(url.pathname.slice(url.pathname.startsWith(prefix) ? prefix.length : 1))
    }
    network.reset(id)
    viewport.update()
    const src = resource(path)
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(
        () => reject(new Error('页面载入超时，请检查外部资源后刷新')),
        20000,
      )
      frame.onload = () => {
        clearTimeout(timeout)
        resolve()
      }
      frame.src = src
    })
    if (seq !== sequence) return
    const doc = frame.contentDocument
    if (!doc?.body || !frame.contentWindow || doc.location.pathname !== src)
      throw new Error('无法读取页面，请检查文件路径')
    const next = new SourceMapIndex(doc, path, start.source)
    previewPaa(doc)
    const readData = async (path: string) => {
      if (!path.toLowerCase().endsWith('.json')) return api<string>('data', { path, page: id })
      const res = await fetch(resource(path))
      if (!res.ok) throw new Error('无法获取 ' + path)
      return res.text()
    }
    await Promise.all([
      input('compat').checked ? applyDayZ(doc, path, readData) : undefined,
      next.loadStyles((path) => api<string>('source', { path, page: id }), toPath),
    ])
    if (seq !== sequence) return
    network.observe(frame.contentWindow)
    index = next
    attach(doc)
    const selected = node
      ? restoreNode(doc, node)
      : doc.querySelector('main > header, main > section') ||
        doc.querySelector('main') ||
        doc.body.firstElementChild ||
        doc.body
    dom.mount(doc, selected)
    frame.contentWindow.scrollTo(scroll[0], scroll[1])
    if (restoreLayers) viewport.setLayers(true, selected)
    if (keep) {
      byId('styles').scrollTop = scroll[2]
      byId('dom').scrollTop = scroll[3]
    }
    mode()
    if (next.warnings.length) toast(next.warnings[0])
  } catch (error) {
    if (seq !== sequence) return
    byId('framebox').hidden = true
    byId('empty').hidden = false
    hint.textContent = '加载失败，请重新选择文件或刷新'
    toast(error)
  } finally {
    if (seq === sequence) {
      loading = false
      ready()
    }
  }
}

async function openProject(action: 'open' | 'tree', rescan = false) {
  if (opening || saving) return
  opening = true
  ready()
  try {
    const project = await api<Project | null>(action)
    if (!project) return
    if (!rescan) {
      undo.length = 0
      redo.length = 0
    }
    const previous = files.path
    const path = files.setProject(project, rescan)
    opening = false
    await load(path, rescan && path === previous)
  } catch (error) {
    toast(error)
    if (!files.path) {
      byId('empty').hidden = false
      hint.textContent = '请打开模组源码目录'
    }
  } finally {
    opening = false
    ready()
  }
}

function editHtml(node: Element) {
  if (editing.active || !index || saving || loading) return
  viewport.hover(null)
  document.body.classList.remove('focus')
  button('expand').replaceChildren(icon(glyphs.Maximize))
  showNetwork(false)
  dom.select(node)
  const row = dom.row(node)
  if (row) editing.html(node, row)
}

async function commit(
  edit: Edit,
  action: 'edit' | 'undo' | 'redo' = 'edit',
  restorePreview?: () => void,
) {
  if (saving || loading || opening) throw new Error('正在处理其他操作，请稍后重试')
  if (edit.content === edit.expected) return restorePreview?.()
  saving = true
  ready()
  try {
    await api('save', { page, ...edit })
    if (action === 'edit') {
      undo.push(edit)
      redo.length = 0
      while (
        undo.length > 1 &&
        (undo.length > 50 ||
          undo.reduce((n, e) => n + e.expected.length + e.content.length, 0) > 32 * 1024 * 1024)
      )
        undo.shift()
    } else if (action === 'undo') redo.push(undo.pop()!)
    else undo.push(redo.pop()!)
    if (edit.style && index) {
      // Keep the provisional inline value while disk I/O is pending. Restore
      // and patch in the same task, before the browser can paint the old value.
      restorePreview?.()
      try {
        await index.updateStyle(edit.path, edit.expected, edit.content)
        refreshLayout(frame.contentDocument!)
        viewport.layers.refresh()
        properties.refresh()
        dom.refreshStyles()
      } catch (error) {
        toast('样式已保存，预览更新失败，请刷新。' + String(error))
      }
    } else await load(files.path, true, true)
    if (index)
      hint.textContent =
        (action === 'edit' ? '已保存 ' : action === 'undo' ? '已撤销 ' : '已重做 ') + edit.path
  } finally {
    saving = false
    ready()
  }
}
function history(reverse: boolean) {
  const edit = (reverse ? undo : redo).at(-1)
  if (!edit) return
  void commit(
    reverse ? { ...edit, expected: edit.content, content: edit.expected } : edit,
    reverse ? 'undo' : 'redo',
  ).catch(toast)
}

button('help').onclick = () => guide.showModal()
button('dismiss').onclick = () => guide.close()
button('edit').onclick = () => dom.selected && editHtml(dom.selected)
button('pick').onclick = () => {
  if (viewport.layers.active) {
    viewport.setLayers(false, null)
    inspect = true
  } else inspect = !inspect
  mode()
}
button('layers').onclick = () => {
  if (editing.active) return
  viewport.setLayers(!viewport.layers.active, dom.selected)
  mode()
}
button('undo').onclick = () => history(true)
button('redo').onclick = () => history(false)
button('elements-tab').onclick = () => showNetwork(false)
button('network-tab').onclick = () => showNetwork(true)
button('open').onclick = button('choose').onclick = () => void openProject('open')
button('rescan').onclick = () => void openProject('tree', true)
button('reload').onclick = input('compat').onchange = () => void load(files.path, true)

function shortcuts(e: KeyboardEvent) {
  const k = e.key.toLowerCase()
  const ctrl = e.ctrlKey || e.metaKey
  if (editing.active || guide.open || document.querySelector('#conversion[open]') || e.isComposing)
    return
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as Element)?.tagName)
  if (ctrl && k === 'o') button('open').click()
  else if (ctrl && k === 'p') {
    if (!byId('files').offsetWidth) button('toggle-files').click()
    input('filter').focus()
    input('filter').select()
  } else if ((ctrl && k === 'r') || k === 'f5') button('reload').click()
  else if (ctrl && k === 'b') button('toggle-files').click()
  else if (ctrl && k === 'f') {
    showNetwork(false)
    button('find').click()
  } else if (ctrl && e.shiftKey && k === 'c') button('pick').click()
  else if (ctrl && k === 's' && typing) (e.target as HTMLElement).blur()
  else if (k === 'escape' && viewport.layers.active && (!typing || byId('preview').contains(e.target as Node)))
    button('layers').click()
  else if (typing) return
  else if (ctrl && k === 'z') history(!e.shiftKey)
  else if (ctrl && k === 'y') history(false)
  else if (k === 'f2') button('edit').click()
  else if (k === 'f11' || (k === 'escape' && document.body.classList.contains('focus')))
    button('expand').click()
  else if (k === '?') guide.showModal()
  else return
  e.preventDefault()
}
document.addEventListener('keydown', shortcuts)
void openProject('tree')
