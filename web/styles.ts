import { button, byId, el, input, nameOf, span, toast } from './ui'
import { SourceMapIndex, encodeValue, type Rule, type Declaration } from './source'
import postcss from 'postcss'

export type Edit = { path: string; expected: string; content: string; style?: boolean }

// Keep strings, URLs and comments intact so their contents are never stepped.
const valueTokens = /\/\*.*?\*\/|url\((?:\\.|[^)\\])*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s(),/*]+/gi
const numericValue = /^([+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?)(?:[a-z]+|%)?$/i

function stepValue(
  field: HTMLInputElement,
  property: string,
  e: KeyboardEvent | WheelEvent,
  direction: number,
) {
  const value = field.value
  const start = field.selectionStart!
  const end = field.selectionEnd!
  for (const token of value.matchAll(valueTokens)) {
    const from = token.index
    const to = from + token[0].length
    const hit = start === end ? from <= start && start <= to : from < end && start < to
    if (!hit) continue
    const number = numericValue.exec(token[0])
    if (!number) continue

    e.preventDefault()
    const step = e.shiftKey ? 10 : e.altKey ? 0.1 : 1
    const current = Number(number[1])
    let next = String(Number((current + direction * step).toFixed(4)))
    // A bare zero is valid in both "padding: 0" and "opacity: 0".
    if (current === 0 && number[1] === token[0]) {
      const prefix = value.slice(0, from)
      const suffix = value.slice(to)
      if (
        !CSS.supports(property, prefix + '1' + suffix) &&
        CSS.supports(property, prefix + '1px' + suffix)
      )
        next += 'px'
    }
    field.setRangeText(next, from, from + number[1].length, 'select')
    field.dispatchEvent(new Event('input'))
    return
  }
}

function boxModel(style: CSSStyleDeclaration) {
  const box = el('div', 'box-model')
  const number = (key: string) => parseFloat(style.getPropertyValue(key)) || 0
  const sides = ['top', 'right', 'bottom', 'left']
  let parent = box
  const subtract = [0, 0]
  for (const layer of ['margin', 'border', 'padding']) {
    const part = el('div')
    part.append(el('em', '', layer))
    sides.forEach((side, i) => {
      const value = number(layer + '-' + side + (layer === 'border' ? '-width' : ''))
      part.append(el('b', '', String(Math.round(value))))
      if (layer !== 'margin' && style.boxSizing === 'border-box') subtract[i % 2] += value
    })
    parent.append(part)
    parent = part
  }
  const size = (name: string, i: number) =>
    style.getPropertyValue(name) === 'auto'
      ? 'auto'
      : Math.round(Math.max(0, number(name) - subtract[i]))
  parent.append(el('div', '', size('width', 1) + ' × ' + size('height', 0)))
  return box
}

export class Properties {
  private panel = byId('styles')
  private computed = false
  private index?: SourceMapIndex
  private selected?: Element
  private filter = input('property-filter')
  constructor(private save: (edit: Edit, restore: () => void) => Promise<void>) {
    button('styles-tab').onclick = () => this.switchTab(false)
    button('computed-tab').onclick = () => this.switchTab(true)
    this.filter.oninput = () => this.render()
  }
  private switchTab(computed: boolean) {
    this.computed = computed
    button('styles-tab').setAttribute('aria-selected', String(!computed))
    button('computed-tab').setAttribute('aria-selected', String(computed))
    this.render()
    this.panel.scrollTop = 0
  }
  clear() {
    this.index = undefined
    this.selected = undefined
    this.panel.replaceChildren()
  }
  show(index: SourceMapIndex, node: Element) {
    this.index = index
    this.selected = node
    this.render()
    this.panel.scrollTop = 0
  }
  refresh() {
    const scroll = this.panel.scrollTop
    const focused = this.panel.querySelector<HTMLInputElement>(':focus')
    const i = focused ? [...this.panel.querySelectorAll('input')].indexOf(focused) : -1
    const caret = focused?.selectionStart,
      end = focused?.selectionEnd
    this.render()
    const next = this.panel.querySelectorAll('input')[i]
    if (next && focused && next.getAttribute('aria-label') === focused.getAttribute('aria-label')) {
      next.focus({ preventScroll: true })
      next.setSelectionRange(caret ?? 0, end ?? 0)
    }
    this.panel.scrollTop = scroll
  }
  render() {
    if (!this.index || !this.selected) return
    const query = this.filter.value.toLowerCase().trim()
    const matches = (...texts: string[]) => texts.some((t) => t.toLowerCase().includes(query))
    const fragment = document.createDocumentFragment()
    if (this.computed) {
      const s = this.selected.ownerDocument.defaultView!.getComputedStyle(this.selected)
      if (!query) fragment.append(boxModel(s))
      for (const key of Array.from(s).sort()) {
        const value = s.getPropertyValue(key)
        if (!matches(key, value)) continue
        const line = el('div', 'computed')
        line.append(span('', key), span('', value))
        fragment.append(line)
      }
    } else {
      const rules = this.index.rules(this.selected)
      const winners = new Map<string, Declaration>()
      for (const rule of rules)
        for (const d of [...rule.declarations].reverse()) {
          const old = winners.get(d.name)
          if (!old || (!old.important && d.important)) winners.set(d.name, d)
        }
      for (const rule of rules) {
        const block = el('div', 'rule')
        const title = el('div', 'rule-title')
        const origin = span('origin', nameOf(rule.path) + ':' + rule.line)
        origin.title = rule.path + ':' + rule.line
        title.append(el('strong', '', rule.selector + ' {'), origin)
        block.append(title)
        let count = 0
        for (const d of rule.declarations) {
          if (!matches(rule.selector, d.name, d.value)) continue
          block.append(this.declaration(rule, d, winners.get(d.name) !== d))
          count++
        }
        if (!count) continue
        block.append('}')
        fragment.append(block)
      }
    }
    if (!fragment.childNodes.length)
      fragment.append(
        el(
          'div',
          'empty',
          query ? '没有匹配的属性' : '没有直接匹配的本地样式，可切换到计算值查看继承属性',
        ),
      )
    this.panel.replaceChildren(fragment)
  }
  private declaration(rule: Rule, d: Declaration, overridden: boolean) {
    const line = el('div', 'declaration' + (overridden ? ' overridden' : ''))
    line.append(span('name', d.name), ': ')
    const index = this.index!
    const selected = this.selected as HTMLElement
    if (CSS.supports('color', d.value) && !d.value.includes('var(')) {
      const color = span('swatch')
      color.style.backgroundColor = d.value
      line.append(color)
    }
    const field = el('input')
    field.value = d.value.replace(/[\r\n]+/g, ' ')
    const initial = field.value
    field.spellcheck = false
    field.setAttribute('aria-label', d.name)
    field.title = d.value + ' · ↑↓ 或滚轮调整当前数值，Shift ±10，Alt ±0.1 · Enter 保存，Esc 取消'
    let before: string | null = null
    let preview = false
    const restore = () => {
      if (!preview) return
      if (before === null) selected.removeAttribute('style')
      else selected.setAttribute('style', before)
      preview = false
    }
    field.onfocus = () => {
      if (!field.matches(':active')) field.select()
      before = selected.getAttribute('style')
    }
    field.oninput = () => {
      if (!selected.style) return
      preview = true
      selected.style.setProperty(d.name, field.value, 'important')
    }
    field.onkeydown = (e) => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        field.value = initial
        field.blur()
        e.preventDefault()
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        field.blur()
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown')
        stepValue(field, d.name, e, e.key === 'ArrowUp' ? 1 : -1)
    }
    field.onwheel = (e) => {
      if (document.activeElement !== field || e.ctrlKey || e.metaKey) return
      const delta = e.deltaY || (e.shiftKey ? e.deltaX : 0)
      if (delta) stepValue(field, d.name, e, delta < 0 ? 1 : -1)
    }
    field.onblur = async () => {
      const value = field.value.trim()
      if (value === initial || value === d.value) return restore()
      try {
        if (!value || /<\/style/i.test(value)) throw new Error('请填写有效的 CSS 属性值')
        const parsed = postcss.parse(d.name + ':' + value).nodes
        if (
          parsed.length !== 1 ||
          parsed[0].type !== 'decl' ||
          parsed[0].important ||
          value.endsWith(';')
        )
          throw new Error('只能编辑单个 CSS 属性值')
        if (
          !d.name.startsWith('--') &&
          CSS.supports(d.name, 'initial') &&
          !CSS.supports(d.name, value)
        ) {
          throw new Error('浏览器无法识别此属性值，未保存')
        }
        const expected = index.source(rule.path)
        const content = expected.slice(0, d.start) + encodeValue(rule, value) + expected.slice(d.end)
        await this.save({ path: rule.path, expected, content, style: true }, restore)
      } catch (error) {
        restore()
        field.value = initial
        toast(error)
      }
    }
    line.append(field)
    if (d.important) line.append(span('important', ' !important'))
    line.append(';')
    return line
  }
}
