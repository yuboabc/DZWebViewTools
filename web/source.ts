import {
  DecodingMode,
  EntityDecoder,
  htmlDecodeTree,
  decodeHTML,
  decodeHTMLAttribute,
} from 'entities/decode'
import { parse, type DefaultTreeAdapterTypes as Html } from 'parse5'
import postcss, { type ChildNode } from 'postcss'
import selectorParser from 'postcss-selector-parser'

/** Offsets are UTF-16 string indices in the complete, untouched source file. */
export type InlineTarget = {
  path: string
  start: number
  end: number
  value: string
  encode: (value: string) => string
  closing?: { start: number; end: number }
}
export type Declaration = {
  name: string
  value: string
  start: number
  end: number
  important: boolean
}
export type Rule = {
  selector: string
  path: string
  line: number
  declarations: Declaration[]
  inline: boolean
  quote?: string
}
type Weight = [number, number, number]
type IndexedRule = {
  rule: Rule
  selectors: { text: string; weight: Weight }[]
  media: string[]
}

/** Attribute values go through an extra HTML decoding step before CSS parsing. */
export function encodeValue(rule: Rule, value: string): string {
  if (!rule.inline) return value
  return escapeAttribute(value, rule.quote)
}

function escapeAttribute(value: string, quote?: string) {
  const escaped = value.replaceAll('&', '&amp;')
  if (quote === '"') return escaped.replaceAll('"', '&quot;')
  if (quote === "'") return escaped.replaceAll("'", '&#39;')
  return escaped.replace(/[\s"'=<>`]/g, (c) => `&#${c.charCodeAt(0)};`)
}

// Map offsets in decoded text back to positions in the original HTML.
// Multi-codepoint entities and CRLF may change the string length before a value.
function decodedOffsets(raw: string, base: number, mode = DecodingMode.Attribute): number[] {
  const offsets: number[] = [base]
  const decoder = new EntityDecoder(htmlDecodeTree, (cp, size) => {
    for (let i = 0; i < String.fromCodePoint(cp).length; i++) offsets.push(base + size)
  })
  for (let i = 0; i < raw.length;) {
    let size = 0
    if (raw[i] === '&') {
      decoder.startEntity(mode)
      size = decoder.write(raw, i + 1)
      if (size < 0) size = decoder.end()
    }
    if (!size) {
      size = raw.startsWith('\r\n', i) ? 2 : 1
      offsets.push(base + size)
    }
    i += size
    base += size
  }
  return offsets
}

const normalize = (s: string) => s.replace(/\r\n?/g, '\n')
const voidTag = /^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i
const rawText = /^(script|style|xmp|iframe|noembed|noframes|plaintext)$/i

// Keep the original spelling of unchanged entities. Fall back to a full
// escape if an edit splits a compound entity or changes how it is parsed.
function escapedTarget(
  path: string,
  start: number,
  raw: string,
  newline: string,
  quote?: string,
): InlineTarget {
  const attr = quote !== undefined
  const decode = attr ? decodeHTMLAttribute : decodeHTML
  const value = decode(normalize(raw))
  const escape = (s: string) =>
    (attr ? escapeAttribute(s, quote) : s.replaceAll('&', '&amp;').replaceAll('<', '&lt;')).replaceAll(
      '\n',
      newline,
    )
  const encode = (next: string) => {
    next = normalize(next)
    if (next === value) return raw
    if (quote === '' && !next) return '""'
    // An old literal '<' followed by new letters could become a live tag.
    if (!raw.includes('&') || (!attr && raw.includes('<'))) return escape(next)
    const offsets = decodedOffsets(raw, 0, attr ? DecodingMode.Attribute : DecodingMode.Legacy)
    let a = 0,
      b = 0
    const max = Math.min(next.length, value.length)
    while (a < max && next[a] === value[a]) a++
    while (a + b < max && next.at(-1 - b) === value.at(-1 - b)) b++
    const candidate =
      raw.slice(0, offsets[a]) +
      escape(next.slice(a, next.length - b)) +
      raw.slice(offsets[value.length - b])
    return decode(normalize(candidate)) === next ? candidate : escape(next)
  }
  return { path, start, end: start + raw.length, value, encode }
}

function compare(a: Weight, b: Weight) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

function specificity(selector: selectorParser.Selector): Weight {
  const result: Weight = [0, 0, 0]
  for (const n of selector.nodes) {
    if (n.type === 'id') result[0]++
    if (n.type === 'class' || n.type === 'attribute') result[1]++
    if (n.type === 'tag') result[2]++
    if (n.type !== 'pseudo') continue
    const name = n.value.toLowerCase()
    if (name === ':where') continue
    if ([':is', ':not', ':has'].includes(name)) {
      const max = n.nodes.map(specificity).sort(compare).at(-1)
      if (max) for (let i = 0; i < 3; i++) result[i] += max[i]
    } else if (name.startsWith('::') || name === ':before' || name === ':after') {
      result[2]++
    } else result[1]++
  }
  return result
}

function declarations(nodes: ChildNode[], css: string, offset: (index: number) => number) {
  const list: Declaration[] = []
  for (const decl of nodes) {
    if (decl.type !== 'decl' || !decl.source?.start) continue
    const index = decl.source.start.offset
    const prefix = decl.prop + decl.raws.between
    const raw = decl.raws.value?.raw ?? decl.value
    // Avoid guessing offsets after parser recovery, CSS hacks, etc.
    if (!css.startsWith(prefix + raw, index)) continue
    const start = index + prefix.length
    let value = raw.trimEnd()
    while (value.endsWith('*/') && value.includes('/*')) {
      value = value.slice(0, value.lastIndexOf('/*')).trimEnd()
    }
    list.push({
      name: decl.prop,
      value,
      important: !!decl.important,
      start: offset(start),
      end: offset(start + value.length),
    })
  }
  return list
}

// Diff by rule position, including repeated selectors and nested media queries.
// The live sheet keeps its URL base and cascade order throughout the save.
function patchSheet(sheet: CSSStyleSheet, before: string, after: string) {
  const rules = (list: CSSRuleList): CSSStyleRule[] =>
    Array.from(list).flatMap((r) => {
      if (r.type === CSSRule.STYLE_RULE) return [r as CSSStyleRule]
      return 'cssRules' in r ? rules((r as CSSGroupingRule).cssRules) : []
    })
  const parseRules = (text: string) => {
    const temp = new CSSStyleSheet()
    temp.replaceSync(text.replace(/^\uFEFF/, ''))
    return rules(temp.cssRules)
  }
  const live = rules(sheet.cssRules),
    old = parseRules(before),
    next = parseRules(after)
  if (
    live.length !== next.length ||
    old.length !== next.length ||
    live.some(
      (rule, i) =>
        rule.selectorText !== next[i].selectorText || rule.selectorText !== old[i].selectorText,
    )
  )
    throw new Error('样式规则结构已变化，请从磁盘刷新预览')
  for (let i = 0; i < live.length; i++) {
    if (next[i].style.cssText !== old[i].style.cssText) live[i].style.cssText = next[i].style.cssText
  }
}

export class SourceMapIndex {
  private toPath: (url: string) => string | null = () => null
  readonly warnings: string[] = []
  private readonly files = new Map<string, string>()
  private readonly locations = new WeakMap<Element, NonNullable<Html.Element['sourceCodeLocation']>>()
  private readonly texts = new WeakMap<Text, NonNullable<Html.TextNode['sourceCodeLocation']>>()
  private readonly newline: string
  private readonly inline = new WeakMap<Element, Rule>()
  private readonly styles: IndexedRule[] = []
  private readonly bom: number

  constructor(
    private doc: Document,
    private path: string,
    private html: string,
  ) {
    this.files.set(path, html)
    this.bom = Number(html.startsWith('\uFEFF'))
    this.newline = html.includes('\r\n') ? '\r\n' : '\n'
    const tree = parse(html.slice(this.bom), { sourceCodeLocationInfo: true, scriptingEnabled: false })
    this.bind(tree, doc)
  }

  // Match the two parsers' element trees, including implicit html/head/body/tbody.
  // Never identify elements by tag search, serialized outerHTML, or ID alone.
  private bind(parent: Html.ParentNode, live: ParentNode, updating = false) {
    const nodes = parent.childNodes.filter((n): n is Html.Element => 'tagName' in n)
    if (nodes.length !== live.children.length) {
      this.warnings.push('预览结构与源码不一致，已停用该分支的源码编辑')
      return
    }
    // Bind by node identity before DayZ replaces {{expressions}} with data.
    // Never search for rendered text, which can occur more than once.
    if (live.childNodes.length === parent.childNodes.length) {
      parent.childNodes.forEach((child, i) => {
        const text = live.childNodes[i]
        if (!('value' in child) || !child.sourceCodeLocation || text.nodeType !== 3) return
        if (!updating && normalize((text as Text).data) !== child.value) return
        // Browser table error recovery can merge text on opposite sides of
        // a tag into one node. Never let a text edit replace that markup.
        const { startOffset, endOffset } = child.sourceCodeLocation
        const raw = this.html.slice(this.bom + startOffset, this.bom + endOffset)
        if (decodeHTML(normalize(raw)) === child.value)
          this.texts.set(text as Text, child.sourceCodeLocation)
      })
    }
    nodes.forEach((node, i) => {
      const el = live.children[i]
      if (
        node.tagName !== el.localName ||
        (!updating &&
          node.attrs.some(
            (a) => el.getAttribute(a.prefix ? `${a.prefix}:${a.name}` : a.name) !== a.value,
          ))
      )
        return
      // A style-only save leaves the node identities and order intact.
      // DayZ data and image URLs can differ from their unexpanded source.
      if (updating) {
        const style = node.attrs.find((a) => a.name === 'style')
        if (style && el.getAttribute('style') !== style.value) el.setAttribute('style', style.value)
        if (node.tagName === 'style') {
          const css = node.childNodes.map((c) => ('value' in c ? c.value : '')).join('')
          if (css !== el.textContent) el.textContent = css
        }
      }
      const loc = node.sourceCodeLocation
      if (loc?.startTag) {
        this.locations.set(el, loc)
        const attr = loc.attrs?.style
        if (attr) this.indexInline(el, attr.startOffset, attr.endOffset, attr.startLine)
      }
      if ('content' in node && 'content' in el) {
        this.bind((node as Html.Template).content, (el as HTMLTemplateElement).content, updating)
      } else this.bind(node, el, updating)
    })
  }

  range(el: Element) {
    const loc = this.locations.get(el)
    if (!loc) return null
    const start = this.bom + loc.startOffset
    const end = this.bom + (loc.endTag?.endOffset ?? loc.endOffset)
    return { path: this.path, start, end, text: this.html.slice(start, end), line: loc.startLine }
  }

  textTarget(node: Text): InlineTarget | null {
    const loc = this.texts.get(node)
    if (!loc || rawText.test(node.parentElement?.localName ?? '')) return null
    let start = this.bom + loc.startOffset
    const raw = this.html.slice(start, this.bom + loc.endOffset)
    const leading = raw.match(/^[\t\n\f\r ]*/)![0].length
    const text = raw.slice(leading).replace(/[\t\n\f\r ]+$/, '')
    if (!text) return null
    start += leading
    return escapedTarget(this.path, start, text, this.newline)
  }

  emptyTextTarget(el: Element): InlineTarget | null {
    const loc = this.locations.get(el)
    if (!loc?.startTag || !loc.endTag || voidTag.test(el.localName) || rawText.test(el.localName))
      return null
    const start = this.bom + loc.startTag.endOffset
    const inside = this.html.slice(start, this.bom + loc.endTag.startOffset)
    if (!/^[\t\n\f\r ]*$/.test(inside)) return null
    return escapedTarget(this.path, start, '', this.newline)
  }

  private attribute(el: Element, name: string) {
    const attr = this.locations.get(el)?.attrs?.[name.toLowerCase()]
    if (!attr) return null
    const start = this.bom + attr.startOffset
    const raw = this.html.slice(start, this.bom + attr.endOffset)
    const match = /^([^\s=]+)(?:\s*=\s*(["']?))?/.exec(raw)
    if (!match || match[1].toLowerCase() !== name.toLowerCase()) return null
    return { start, raw, name: match[1], prefix: match[0], quote: match[2] }
  }

  attributeNameTarget(el: Element, name: string): InlineTarget | null {
    const attr = this.attribute(el, name)
    if (!attr) return null
    const encode = (value: string) => {
      if (!/^[^\s"'<>/=\x00-\x1f]+$/.test(value)) throw new Error('属性名无效')
      if (
        value.toLowerCase() !== name.toLowerCase() &&
        (el.hasAttribute(value) || this.attribute(el, value))
      )
        throw new Error('该属性名已存在')
      return value
    }
    return {
      path: this.path,
      start: attr.start,
      end: attr.start + attr.name.length,
      value: attr.name,
      encode,
    }
  }

  attributeTarget(el: Element, name: string): InlineTarget | null {
    const attr = this.attribute(el, name)
    if (!attr) return null
    const { raw, prefix, quote } = attr
    const start = attr.start + prefix.length
    if (quote === undefined) {
      return {
        path: this.path,
        start,
        end: start,
        value: '',
        encode: (value) =>
          value
            ? '="' + escapeAttribute(normalize(value), '"').replaceAll('\n', this.newline) + '"'
            : '',
      }
    }
    if (quote && !raw.endsWith(quote)) return null
    return escapedTarget(
      this.path,
      start,
      raw.slice(prefix.length, raw.length - quote.length),
      this.newline,
      quote,
    )
  }

  tagTarget(el: Element): InlineTarget | null {
    const loc = this.locations.get(el)
    if (!loc?.startTag) return null
    const start = this.bom + loc.startTag.startOffset + 1
    const value = this.html.slice(start, this.bom + loc.startTag.endOffset).match(/^[^\s/>]+/)?.[0]
    if (!value || value.toLowerCase() !== el.localName.toLowerCase()) return null
    const encode = (name: string) => {
      if (!/^[a-z][\w.:-]*$/i.test(name)) throw new Error('标签名无效')
      if (voidTag.test(value) !== voidTag.test(name))
        throw new Error('不能在空元素与成对标签之间直接改名')
      return name
    }
    const target: InlineTarget = { path: this.path, start, end: start + value.length, value, encode }
    if (loc.endTag) {
      const close = this.bom + loc.endTag.startOffset + 2
      if (this.html.slice(close, close + value.length).toLowerCase() !== value.toLowerCase()) return null
      target.closing = { start: close, end: close + value.length }
    }
    return target
  }

  openingTarget(el: Element): InlineTarget | null {
    const loc = this.locations.get(el)?.startTag
    if (!loc) return null
    const start = this.bom + loc.startOffset,
      end = this.bom + loc.endOffset
    const encode = (value: string) => {
      const name = /^<([^\s/>]+)/.exec(value)?.[1]
      if (!name || name.toLowerCase() !== el.localName.toLowerCase())
        throw new Error('要重命名元素，请双击标签名')
      if (!/^<(?:[^<>"']|"[^"]*"|'[^']*')+>$/.test(value)) throw new Error('请填写完整的起始标签')
      return normalize(value).replaceAll('\n', this.newline)
    }
    return { path: this.path, start, end, value: normalize(this.html.slice(start, end)), encode }
  }

  source(path: string) {
    const text = this.files.get(path)
    if (text === undefined) throw new Error(`未载入源码文件 ${path}`)
    return text
  }

  private indexInline(el: Element, start: number, end: number, line: number) {
    const attr = this.html.slice(this.bom + start, this.bom + end)
    const prefix = /^style\s*=\s*(["']?)/i.exec(attr)
    const css = el.getAttribute('style')
    if (!prefix || !css) return
    const quote = prefix[1]
    const base = this.bom + start + prefix[0].length
    const raw = this.html.slice(base, this.bom + end - quote.length)
    const offsets = decodedOffsets(raw, base)
    if (offsets.length !== css.length + 1) return
    try {
      const list = declarations(postcss.parse(css).nodes, css, (i) => offsets[i])
      if (list.length)
        this.inline.set(el, {
          selector: 'element.style',
          path: this.path,
          line,
          inline: true,
          quote,
          declarations: list,
        })
    } catch {
      this.warnings.push(`${this.path}:${line} 行内样式解析失败`)
    }
  }

  async updateStyle(path: string, before: string, content: string) {
    if (!this.files.has(path)) return // undo from another page
    if (path === this.path) {
      this.html = content
      this.bind(
        parse(content.slice(this.bom), { sourceCodeLocationInfo: true, scriptingEnabled: false }),
        this.doc,
        true,
      )
    } else {
      for (const link of this.doc.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet" i]')) {
        if (this.toPath(link.href) === path && link.sheet) patchSheet(link.sheet, before, content)
      }
    }
    this.files.set(path, content)
    await this.loadStyles(async (p) => this.source(p), this.toPath)
  }

  async loadStyles(read: (path: string) => Promise<string>, toPath: (url: string) => string | null) {
    this.toPath = toPath
    this.styles.length = 0
    for (const el of this.doc.querySelectorAll<HTMLStyleElement | HTMLLinkElement>('style, link')) {
      const loc = this.locations.get(el)
      if (!loc?.startTag || el.disabled || (el.type && el.type.toLowerCase() !== 'text/css')) continue
      const media = el.media ? [el.media] : []
      let path = this.path
      try {
        if ('href' in el) {
          if (!el.rel.toLowerCase().split(/\s+/).includes('stylesheet')) continue
          const local = toPath(el.href)
          if (!local) continue
          path = local
          if (!this.files.has(path)) this.files.set(path, await read(path))
          this.indexSheet(path, 0, this.source(path).length, 1, media)
        } else {
          this.indexSheet(
            path,
            this.bom + loc.startTag.endOffset,
            this.bom + (loc.endTag?.startOffset ?? loc.endOffset),
            loc.startTag.endLine,
            media,
          )
        }
      } catch (error) {
        this.warnings.push(`${path} 样式读取失败 · ${error instanceof Error ? error.message : error}`)
      }
    }
  }

  private indexSheet(path: string, base: number, end: number, line: number, media: string[]) {
    const text = this.source(path)
    if (text[base] === '\uFEFF') base++
    const css = text.slice(base, end)
    const walk = (nodes: ChildNode[], conditions: string[]) => {
      for (const n of nodes) {
        if (n.type === 'atrule' && n.name.toLowerCase() === 'media' && n.nodes) {
          walk(n.nodes, [...conditions, n.params])
        }
        if (n.type !== 'rule') continue
        const rule: Rule = {
          selector: n.selector,
          path,
          line: line + (n.source?.start?.line ?? 1) - 1,
          inline: false,
          declarations: declarations(n.nodes, css, (index) => base + index),
        }
        if (!rule.declarations.length) continue
        try {
          const selectors = selectorParser()
            .astSync(n.selector)
            .nodes.map((s) => ({
              text: s.toString().trim(),
              weight: specificity(s),
            }))
          this.styles.push({ rule, selectors, media: conditions })
        } catch {
          this.warnings.push(`${path}:${rule.line} 无法解析选择器`)
        }
      }
    }
    walk(postcss.parse(css).nodes, media)
  }

  rules(el: Element): Rule[] {
    const matches: { rule: Rule; weight: Weight }[] = []
    const view = this.doc.defaultView
    for (const { rule, selectors, media } of this.styles) {
      if (!media.every((query) => view?.matchMedia(query).matches)) continue
      let best: Weight | undefined
      for (const { text, weight } of selectors) {
        try {
          if (el.matches(text) && (!best || compare(weight, best) > 0)) best = weight
        } catch {
          /* Skip unsupported selectors. */
        }
      }
      if (best) matches.push({ rule, weight: best })
    }
    // Reverse source order for equal specificity. Only matching selector
    // branches participate in the weight of a comma-separated list.
    const result = matches
      .sort((a, b) => compare(a.weight, b.weight))
      .reverse()
      .map((m) => m.rule)
    const inline = this.inline.get(el)
    if (inline) result.unshift(inline)
    return result
  }
}
