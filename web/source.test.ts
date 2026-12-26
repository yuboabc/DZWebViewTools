// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type { Window as HappyWindow } from 'happy-dom'
import { encodeValue, SourceMapIndex, type InlineTarget } from './source'

const { settings } = (window as unknown as HappyWindow).happyDOM
settings.disableCSSFileLoading = true
settings.handleDisabledFileLoadingAsSuccess = true

function preview(html: string) {
  const doc = new DOMParser().parseFromString(html.replace(/^\uFEFF/, ''), 'text/html')
  return { doc, index: new SourceMapIndex(doc, 'gui/pages/index.html', html) }
}

function edit(html: string, target: InlineTarget, value: string) {
  const encoded = target.encode(value)
  if (target.closing)
    html = html.slice(0, target.closing.start) + encoded + html.slice(target.closing.end)
  return html.slice(0, target.start) + encoded + html.slice(target.end)
}

it('maps mixed and repeated DayZ text after preview substitution without touching surrounding markup', () => {
  const html = '\uFEFF<div>🌲 {{msg}} <i>{{msg}}</i> <!--keep-->\r\n  {{msg}}\r\n</div>'
  const { doc, index } = preview(html)
  const div = doc.querySelector('div')!
  const last = div.lastChild as Text
  last.data = '预览'
  const target = index.textTarget(last)!
  expect(target.value).toBe('{{msg}}')
  expect(target.start).toBe(html.lastIndexOf('{{msg}}'))
  expect(edit(html, target, '<测试> & 🌲\n下一行')).toBe(
    html.replace('{{msg}}\r\n', '&lt;测试> &amp; 🌲\r\n下一行\r\n'),
  )
  expect(index.textTarget(div.querySelector('i')!.firstChild as Text)?.value).toBe('{{msg}}')
  expect(index.textTarget(last.cloneNode() as Text)).toBeNull()
})

it('retains entity spelling and edits only the targeted attribute value or name', () => {
  const html = '<div data-ID = \'a&#x26;旧\' class=foo hidden title=""></div>'
  const { doc, index } = preview(html)
  const div = doc.querySelector('div')!
  div.setAttribute('data-id', 'rendered')
  const target = index.attributeTarget(div, 'data-id')!
  expect(target.value).toBe('a&旧')
  expect(edit(html, target, "a&新'")).toBe(html.replace('旧', '新&#39;'))
  expect(edit(html, index.attributeTarget(div, 'class')!, 'a b')).toBe(html.replace('foo', 'a&#32;b'))
  expect(edit(html, index.attributeTarget(div, 'class')!, '')).toBe(html.replace('foo', '""'))
  expect(edit(html, index.attributeTarget(div, 'title')!, 'a"b')).toBe(html.replace('""', '"a&quot;b"'))
  expect(edit(html, index.attributeTarget(div, 'hidden')!, 'x')).toBe(
    html.replace('hidden', 'hidden="x"'),
  )
  const name = index.attributeNameTarget(div, 'data-id')!
  expect(edit(html, name, 'id')).toBe(html.replace('data-ID', 'id'))
  expect(() => name.encode('ClAsS')).toThrow('已存在')
  expect(() => name.encode('a b')).toThrow()
  expect(index.attributeTarget(div, 'absent')).toBeNull()
})

it('renames paired tags in a template, validates openings and permits no void/normal conversion', () => {
  const html = '\uFEFF<div><template><DiV data-x=">">🌲</div ></template><img src="x"></div>'
  const { doc, index } = preview(html)
  const inner = doc.querySelector('template')!.content.firstElementChild!
  const tag = index.tagTarget(inner)!
  expect(edit(html, tag, 'section')).toBe(
    html.replace('DiV', 'section').replace('</div >', '</section >'),
  )
  expect(() => tag.encode('br')).toThrow()
  expect(() => tag.encode('div onclick')).toThrow()
  const opening = index.openingTarget(inner)!
  expect(opening.value).toBe('<DiV data-x=">">')
  expect(edit(html, opening, '<div a=">">')).toBe(html.replace(opening.value, '<div a=">">'))
  expect(() => opening.encode('<p>')).toThrow()
  expect(() => opening.encode('<div></div>')).toThrow()
  const img = doc.querySelector('img')!
  expect(index.tagTarget(img)?.closing).toBeUndefined()
  expect(() => index.tagTarget(img)!.encode('div')).toThrow()
  expect(index.emptyTextTarget(img)).toBeNull()
})

it('preserves unchanged text entities, guards raw-text elements and allows safe empty insertion', () => {
  const html = '<main><p>&#38;&nbsp;原</p><span></span><style>/* example */</style></main>'
  const { doc, index } = preview(html)
  const p = doc.querySelector('p')!
  const target = index.textTarget(p.firstChild as Text)!
  expect(edit(html, target, '&\u00a0新')).toBe(html.replace('原', '新'))
  const span = doc.querySelector('span')!
  expect(edit(html, index.emptyTextTarget(span)!, '<a&b')).toBe(
    html.replace('</span>', '&lt;a&amp;b</span>'),
  )
  expect(index.emptyTextTarget(doc.querySelector('main')!)).toBeNull()
  expect(index.emptyTextTarget(p)).toBeNull()
  expect(index.textTarget(doc.querySelector('style')!.firstChild as Text)).toBeNull()
  expect(index.tagTarget(doc.body)).toBeNull()
})

it('does not turn a literal less-than sign into markup when the next character changes', () => {
  const { doc, index } = preview('<p>A &amp; B < 4</p>')
  const target = index.textTarget(doc.querySelector('p')!.firstChild as Text)!
  expect(target.encode('A & B <em>')).toBe('A &amp; B &lt;em>')
})

it('targets repeated elements in the original UTF-16 string, including BOM and CRLF', () => {
  const item = "<p class='entry'>同名🪵 {{name}}</p>"
  const html = `\uFEFF<!doctype html>\r\n<section>\r\n  ${item}\r\n  ${item}\r\n</section>`
  const { doc, index } = preview(html)
  const second = doc.querySelectorAll('p')[1]
  second.textContent = 'preview data'
  const range = index.range(second)!
  expect(range).toMatchObject({ start: html.lastIndexOf(item), text: item, line: 4 })
  expect(html.slice(0, range.start) + '<p>NEW</p>' + html.slice(range.end)).toBe(
    html.replace(item + '\r\n</section>', '<p>NEW</p>\r\n</section>'),
  )
  expect(index.range(doc.body)).toBeNull()
  expect(index.range(second.cloneNode(true) as Element)).toBeNull()
})

it('keeps void elements and template children editable without crossing sibling boundaries', () => {
  const { doc, index } = preview('<div><img id=a><template><b>{{row.$index}}</b></template></div>')
  expect(index.range(doc.querySelector('img')!)?.text).toBe('<img id=a>')
  const child = doc.querySelector('template')!.content.querySelector('b')!
  expect(index.range(child)?.text).toBe('<b>{{row.$index}}</b>')
})

it('edits inline values with HTML entities, preserving quoting, comments and !important', () => {
  const html = `<section style = "content: &quot;中文&amp;🪵&quot;; gap: /*x*/ 12px /*y*/ !important"></section>`
  const { doc, index } = preview(html)
  const rule = index.rules(doc.querySelector('section')!)[0]
  const [content, gap] = rule.declarations
  expect(content.value).toBe('"中文&🪵"')
  expect(html.slice(content.start, content.end)).toBe('&quot;中文&amp;🪵&quot;')
  expect(encodeValue(rule, '"a&b"')).toBe('&quot;a&amp;b&quot;')
  expect(gap).toMatchObject({ name: 'gap', value: '12px', important: true })
  expect(html.slice(0, gap.start) + '8px' + html.slice(gap.end)).toBe(html.replace('12px', '8px'))
})

it('maps external, embedded and inline CSS back to different absolute offsets', async () => {
  const html =
    '<html><head>\r\n<link rel="stylesheet" href="base.css?v=2">\r\n' +
    '<style>\r\n.hero {height:200px} </style></head>\r\n' +
    '<body><div class="hero" style=display:grid></div></body></html>'
  const css = '\uFEFF/* 🧩 */\r\n.hero { display : flex; background: url("a;b.jpg"); height: 280px  }'
  const { doc, index } = preview(html)
  const resolve = vi.fn((_url: string) => 'gui/pages/base.css')
  const read = vi.fn(async () => css)
  await index.loadStyles(read, resolve)
  expect(resolve.mock.calls[0][0]).toContain('base.css?v=2')
  expect(read).toHaveBeenCalledWith('gui/pages/base.css')
  expect(index.warnings).toEqual([])
  const [inline, embedded, external] = index.rules(doc.querySelector('div')!)
  expect(encodeValue(inline, 'inline flex')).toBe('inline&#32;flex')
  expect(embedded).toMatchObject({ line: 4, path: 'gui/pages/index.html' })
  expect(external).toMatchObject({ line: 2, path: 'gui/pages/base.css' })
  expect(external.declarations.map((d) => d.value)).toEqual(['flex', 'url("a;b.jpg")', '280px'])
  for (const rule of [inline, embedded, external]) {
    for (const d of rule.declarations) {
      expect(index.source(rule.path).slice(d.start, d.end)).toBe(d.value)
    }
  }
})

it('evaluates media queries on each selection and ranks only matching selector branches', async () => {
  const { doc, index } = preview(`<html><head><style>
    .entry { display: flex }
    #not-matched, div { display: block }
    #selected { display: inline }
    @media (max-width: 700px) { .entry { display: grid } }
    @keyframes fade { from { opacity: 0 } to { opacity: 1 } }
  </style></head><body><div id="selected" class="entry"></div></body></html>`)
  let narrow = false
  vi.spyOn(doc.defaultView!, 'matchMedia').mockImplementation(
    () => ({ matches: narrow }) as MediaQueryList,
  )
  await index.loadStyles(
    async () => '',
    () => null,
  )
  const values = () => index.rules(doc.querySelector('div')!).map((r) => r.declarations[0].value)
  expect(values()).toEqual(['inline', 'flex', 'block'])
  narrow = true
  expect(values()).toEqual(['inline', 'grid', 'flex', 'block'])
  vi.restoreAllMocks()
})

it('isolates broken sheets and refuses to guess an offset for stale DOM structure', async () => {
  const { doc, index } = preview(
    '<html><head><style>.a{</style><style>div{gap:4px}</style></head>' +
      '<body><div></div></body></html>',
  )
  await index.loadStyles(
    async () => '',
    () => null,
  )
  expect(index.warnings).toHaveLength(1)
  const div = doc.querySelector('div')!
  expect(index.rules(div)[0].declarations[0].value).toBe('4px')
  const stale = new SourceMapIndex(doc, 'index.html', '<div></div><div></div>')
  expect(stale.range(div)).toBeNull()
})
