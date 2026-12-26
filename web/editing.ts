import { byId, button, el, toast } from './ui'
import type { InlineTarget, SourceMapIndex } from './source'
import type { Edit } from './styles'

export type Part =
  | { kind: 'tag' | 'opening' }
  | { kind: 'attribute' | 'name'; name: string }
  | { kind: 'text'; node: Text }

interface Session {
  field: HTMLElement
  restore: () => void
  busy: boolean
}

// DOM nodes are only used for picking. Edits always splice the original source,
// including for template text whose rendered value was supplied by the engine.
function replacement(index: SourceMapIndex, target: InlineTarget, value: string): Edit {
  const { path, start, end, closing } = target
  const expected = index.source(path)
  const newline = expected.includes('\r\n') ? '\r\n' : '\n'
  const text = target.encode(value).replace(/\r\n?|\n/g, newline)
  let tail = expected.slice(end)
  if (closing) tail = expected.slice(end, closing.start) + text + expected.slice(closing.end)
  return { path, expected, content: expected.slice(0, start) + text + tail }
}

function hitText(node: Element, e: MouseEvent) {
  const range = node.ownerDocument.caretRangeFromPoint(e.clientX, e.clientY)
  const hit = range?.startContainer
  if (hit?.nodeType === Node.TEXT_NODE && hit.parentElement === node && hit.textContent?.trim())
    return hit as Text
  const texts = Array.from(node.childNodes).filter(
    (c): c is Text => c.nodeType === Node.TEXT_NODE && !!c.textContent?.trim(),
  )
  return texts.length === 1 ? texts[0] : null
}

export class InlineEditor {
  private session?: Session
  private menu = byId('node-menu')
  private menuItem = button('edit-html')

  constructor(
    private getIndex: () => SourceMapIndex | undefined,
    private commit: (edit: Edit) => Promise<void>,
    private resetHint: () => void,
  ) {
    this.listen(document)
    window.addEventListener('resize', () => this.hideMenu())
  }
  get active() {
    return !!this.session
  }

  listen(doc: Document) {
    doc.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.menu.contains(e.target as Node)) this.hideMenu()
      },
      true,
    )
    // Selecting an element may itself scroll the tree or the breadcrumbs.
    // Dismiss for deliberate scrolling, not the selection's scroll event.
    doc.addEventListener('wheel', () => this.hideMenu(), { capture: true, passive: true })
    doc.addEventListener(
      'keydown',
      (e) => {
        if (!this.menu.hidden && (e.key === 'Escape' || e.key === 'Tab')) {
          e.preventDefault()
          e.stopImmediatePropagation()
          this.hideMenu()
        }
      },
      true,
    )
  }
  private hideMenu() {
    this.menu.hidden = true
    this.menuItem.onclick = null
  }
  menuAt(e: MouseEvent, frame: HTMLIFrameElement | null, open: () => void) {
    e.preventDefault()
    if (this.active) return
    const rect = frame?.getBoundingClientRect()
    const x = frame && rect ? rect.left + (e.clientX * rect.width) / frame.offsetWidth : e.clientX
    const y = frame && rect ? rect.top + (e.clientY * rect.height) / frame.offsetHeight : e.clientY
    this.menu.hidden = false
    this.menu.style.left = Math.max(4, Math.min(x, innerWidth - this.menu.offsetWidth - 5)) + 'px'
    this.menu.style.top = Math.max(4, Math.min(y, innerHeight - this.menu.offsetHeight - 5)) + 'px'
    this.menuItem.onclick = () => {
      this.hideMenu()
      open()
    }
    this.menuItem.focus({ preventScroll: true })
  }
  reset() {
    this.hideMenu()
    if (!this.session) return
    const previous = this.session
    this.session = undefined
    previous.restore()
    this.resetHint()
  }

  private start(
    index: SourceMapIndex,
    target: InlineTarget,
    field: HTMLElement,
    read: () => string,
    restore: () => void,
    html = false,
  ) {
    const initial = read()
    const session = { field, restore, busy: false }
    this.session = session
    field.spellcheck = false
    const hint = byId('hint')
    hint.textContent = html
      ? '编辑为 HTML · Ctrl+Enter 或 Ctrl+S 保存，Esc 取消'
      : '原位编辑 · Enter 或移出焦点保存，Esc 取消'
    if (!html && target.value.includes('{{'))
      hint.textContent = '正在编辑模板源码 · 替换 {{…}} 会移除对应绑定，Esc 取消'
    const finish = async () => {
      if (session !== this.session || session.busy) return
      const value = read()
      if (value === initial) {
        this.reset()
        return
      }
      session.busy = true
      try {
        const edit = replacement(index, target, value)
        await this.commit(edit)
        if (session === this.session) this.reset()
      } catch (err) {
        if (session !== this.session) return
        session.busy = false
        toast(err)
        field.setAttribute('aria-invalid', 'true')
        field.focus({ preventScroll: true })
      }
    }
    field.addEventListener('blur', () => void finish())
    field.addEventListener('input', () => field.removeAttribute('aria-invalid'))
    field.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.isComposing || e.keyCode === 229) return
      const ctrl = e.ctrlKey || e.metaKey
      if (e.key === 'Escape') {
        e.preventDefault()
        if (!session.busy) this.reset()
      } else if ((e.key === 'Enter' && (ctrl || !html)) || (ctrl && e.key.toLowerCase() === 's')) {
        e.preventDefault()
        void finish()
      } else if (e.key === 'Tab' && html && !e.shiftKey) {
        e.preventDefault()
        const area = field as HTMLTextAreaElement
        area.setRangeText('  ', area.selectionStart, area.selectionEnd, 'end')
      }
    })
    field.focus({ preventScroll: true })
  }

  preview(node: Element, e: MouseEvent) {
    const index = this.getIndex()
    if (!index || this.active) return
    const text = hitText(node, e)
    const target = text ? index.textTarget(text) : index.emptyTextTarget(node)
    if (
      !target ||
      node.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
      node.matches('textarea,select,option,script,style')
    )
      return toast('此处没有可单独编辑的文字，请右键选择“编辑为 HTML”')
    const doc = node.ownerDocument
    const field = doc.createElement('span')
    field.contentEditable = 'plaintext-only'
    field.setAttribute('role', 'textbox')
    field.setAttribute('aria-label', '编辑文字')
    field.style.cssText =
      'all:unset!important;display:inline!important;user-select:text!important;cursor:text!important;outline:2px solid #24b89a!important;outline-offset:2px!important;caret-color:currentColor!important;white-space:pre-wrap!important;background:#18bf9722!important'
    field.textContent = target.value
    if (text) text.replaceWith(field)
    else node.append(field)
    this.start(
      index,
      target,
      field,
      () => field.innerText,
      () => {
        if (text) field.replaceWith(text)
        else field.remove()
      },
    )
    doc.getSelection()?.selectAllChildren(field)
  }

  token(node: Element, part: Part, token: HTMLElement) {
    const index = this.getIndex()
    if (!index || this.active) return
    const target =
      part.kind === 'text'
        ? index.textTarget(part.node)
        : part.kind === 'attribute'
          ? index.attributeTarget(node, part.name)
          : part.kind === 'name'
            ? index.attributeNameTarget(node, part.name)
            : part.kind === 'tag'
              ? index.tagTarget(node)
              : index.openingTarget(node)
    if (!target) return toast('这部分没有可定位的源码，请右键选择“编辑为 HTML”')
    const field = target.value.includes('\n')
      ? el('textarea', 'inline-field')
      : el('input', 'inline-field')
    field.setAttribute('aria-label', '编辑当前部分')
    field.value = target.value
    field.style.maxWidth = Math.max(110, byId('dom').clientWidth - 40) + 'px'
    for (const action of ['click', 'dblclick', 'contextmenu'])
      field.addEventListener(action, (e) => e.stopPropagation())
    token.replaceWith(field)
    this.start(
      index,
      target,
      field,
      () => field.value,
      () => field.replaceWith(token),
    )
    field.select()
    field.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  html(node: Element, row: HTMLElement) {
    const index = this.getIndex()
    if (!index || this.active) return
    const loc = index.range(node)
    if (!loc) return toast('该节点由浏览器生成，请选择有源码的节点')
    const target = { ...loc, value: loc.text, encode: (s: string) => s }
    const container = el('div', 'dom-html')
    const area = el('textarea')
    area.id = 'markup'
    area.setAttribute('aria-label', '编辑为 HTML')
    area.value = loc.text
    const note = el('div', 'markup-hint', 'Ctrl+Enter 保存　Esc 取消')
    container.append(area, note)
    const hidden: HTMLElement[] = []
    for (
      let next = row.nextElementSibling as HTMLElement | null;
      next && Number(next.dataset.depth) > Number(row.dataset.depth);
      next = next.nextElementSibling as HTMLElement | null
    ) {
      hidden.push(next)
      next.hidden = true
    }
    const tree = byId('dom')
    const left = tree.scrollLeft
    row.replaceWith(container)
    tree.scrollLeft = 0
    area.style.maxHeight = Math.max(60, tree.clientHeight - 40) + 'px'
    this.start(
      index,
      target,
      area,
      () => area.value,
      () => {
        container.replaceWith(row)
        hidden.forEach((n) => (n.hidden = false))
        tree.scrollLeft = left
      },
      true,
    )
    container.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    area.select()
    area.scrollTop = 0
  }
}
