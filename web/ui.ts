import {
  createElement,
  type IconNode,
  FolderOpen,
  CheckCheck,
  Undo2,
  Redo2,
  CircleHelp,
  RefreshCw,
  ListCollapse,
  Search,
  PanelLeft,
  SquareDashedMousePointer,
  Box,
  Layers,
  RotateCcw,
  Monitor,
  ChevronDown,
  ArrowLeftRight,
  RotateCw,
  Maximize,
  FileCode2,
  CodeXml,
  Activity,
  SquarePen,
  X,
  ListFilter,
  Save,
  ChevronRight,
  Folder,
  Braces,
  File,
  FileImage,
  FileJson,
  FileText,
  FileCode,
  Files,
  Minimize,
} from 'lucide'

export const glyphs = {
  FolderOpen,
  CheckCheck,
  Undo2,
  Redo2,
  CircleHelp,
  RefreshCw,
  ListCollapse,
  Search,
  PanelLeft,
  SquareDashedMousePointer,
  Box,
  Layers,
  RotateCcw,
  Monitor,
  ChevronDown,
  ArrowLeftRight,
  RotateCw,
  Maximize,
  FileCode2,
  CodeXml,
  Activity,
  SquarePen,
  X,
  ListFilter,
  Save,
  ChevronRight,
  Folder,
  Braces,
  File,
  FileImage,
  FileJson,
  FileText,
  FileCode,
  Files,
  Minimize,
}

export function icon(symbol: IconNode, size = 16) {
  return createElement(symbol, { width: size, height: size, 'aria-hidden': 'true', 'stroke-width': 1.8 })
}
export const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
export const input = (id: string) => byId<HTMLInputElement>(id)
export const button = (id: string) => byId<HTMLButtonElement>(id)
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, style = '', text = '') {
  const node = document.createElement(tag)
  node.className = style
  node.textContent = text
  return node
}
export const span = (style: string, text = '') => el('span', style, text)
export const nameOf = (path: string) => path.split('/').at(-1) ?? path
export const shortName = (node: Element) =>
  node.localName +
  (node.id
    ? '#' + node.id
    : Array.from(node.classList)
        .slice(0, 2)
        .map((c) => '.' + c)
        .join(''))
export const clip = (value: string, n = 48) => (value.length > n ? value.slice(0, n) + '…' : value)

for (const slot of document.querySelectorAll<HTMLElement>('[data-i]')) {
  slot.replaceWith(icon(glyphs[slot.dataset.i as keyof typeof glyphs]))
}
for (const b of document.querySelectorAll<HTMLButtonElement>('button[title]')) {
  if (!b.textContent?.trim()) b.setAttribute('aria-label', b.title)
}
let timer = 0
export function toast(message: unknown) {
  const t = byId('toast')
  t.textContent = message instanceof Error ? message.message : String(message)
  t.hidden = false
  t.onclick = () => (t.hidden = true)
  clearTimeout(timer)
  timer = window.setTimeout(() => (t.hidden = true), 4800)
}
export async function api<T>(action: string, body: object = {}): Promise<T> {
  const resp = await fetch('api/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-DZ-Session': location.hash.slice(1) },
    body: JSON.stringify(body),
  })
  if (resp.status === 403) throw new Error('会话失效，请重新启动调试工具')
  const data = await resp.json()
  if (!resp.ok) throw new Error(data.error)
  return data
}
export function layoutHandles() {
  const body = document.body
  const widths = () => ({
    left: byId('files').offsetWidth,
    right: byId('debug').offsetWidth,
  })
  for (const id of ['left-handle', 'right-handle', 'split']) {
    const h = byId(id)
    h.onpointerdown = (e) => {
      h.setPointerCapture(e.pointerId)
      h.classList.add('drag')
      body.classList.add('drag')
      h.onpointermove = (ev) => {
        const w = widths()
        if (id === 'split') {
          const rect = byId('elements').getBoundingClientRect()
          body.style.setProperty(
            '--split',
            Math.max(20, Math.min(76, (100 * (ev.clientY - rect.y)) / rect.height)) + '%',
          )
        } else if (id === 'left-handle') {
          body.style.setProperty(
            '--left',
            Math.max(154, Math.min(innerWidth - w.right - 365, ev.clientX)) + 'px',
          )
        } else {
          body.style.setProperty(
            '--right',
            Math.max(310, Math.min(innerWidth - w.left - 365, innerWidth - ev.clientX)) + 'px',
          )
        }
      }
    }
    h.onlostpointercapture = () => {
      body.classList.remove('drag')
      h.classList.remove('drag')
      h.onpointermove = null
    }
  }
  addEventListener('resize', () => {
    if (byId('preview').offsetWidth < 340) {
      body.style.removeProperty('--right')
      body.style.removeProperty('--left')
    }
  })
  button('toggle-files').onclick = () => {
    const show = !byId('files').offsetWidth
    body.classList.toggle('nofiles', !show)
    body.classList.toggle('forcefiles', show)
  }
  button('expand').onclick = () => {
    const focus = body.classList.toggle('focus')
    button('expand').replaceChildren(icon(focus ? glyphs.Minimize : glyphs.Maximize))
  }
}
