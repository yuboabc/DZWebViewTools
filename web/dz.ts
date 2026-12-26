// Preview-only equivalents of DZWStyle defaults. An adopted sheet keeps tooling
// nodes out of the inspected DOM, and an early layer lets project rules win.
const defaults = `
  @layer dz-defaults {
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    html { font: 16px/1.35 "Noto Sans CJK SC", "Microsoft YaHei", sans-serif; color: white; }
    h1 { font-size: 2em; } h2 { font-size: 1.8em; } h3 { font-size: 1.6em; }
    h4 { font-size: 1.4em; } h5 { font-size: 1.2em; } h6 { font-size: 1em; }
    code, pre { font-family: inherit; }
    small { font-size: .84em; }
    blockquote { margin-inline: 2em; }
    ul { padding-left: 1.5em; } ol { padding-left: 2em; }
    th, td { vertical-align: middle; }
    hr { height: 1px; border: 0; background: #ffffff50; }
    a { color: inherit; text-decoration: none; }
    button, input { display: inline-block; padding: 7px 12px; font: inherit; color: inherit;
                    border: 0; background-color: #303940; }
    button { text-align: center; }
    input:is([type=checkbox],[type=radio]) { width: 18px; height: 18px; padding: 0; accent-color: #288a77; }
    [hidden], input[type=hidden], head { display: none !important; }
    [width]:not(img) { width: attr(width type(<length-percentage>), attr(width px, auto)); }
    [height]:not(img) { height: attr(height type(<length-percentage>), attr(height px, auto)); }
  }
`

type Read = (path: string) => Promise<string>

async function loadData(doc: Document, path: string, read: Read) {
  const data = new Map<string, string>()
  const href = doc.querySelector('link[rel="dz-actions" i]')?.getAttribute('href')
  if (href) {
    try {
      const base = new URL(path.split('/').map(encodeURIComponent).join('/'), 'https://mod.invalid/')
      const file = new URL(href, base)
      if (file.origin === base.origin && /\.json$/i.test(file.pathname)) {
        const json = await read(decodeURIComponent(file.pathname.slice(1)))
        const config = JSON.parse(json.replace(/^\uFEFF/, ''))
        if (config?.version === 1) {
          for (const [key, value] of Object.entries(config.data ?? {})) {
            if (key.startsWith('ui.') && typeof value === 'string') data.set(key, value)
          }
        }
      }
    } catch {
      // A missing or invalid config should not prevent inspecting the markup.
    }
  }

  // The bundled samples supply extra values before LoadFile / LoadURL. Read
  // literal SetData arguments only. Never evaluate Enforce Script or JS.
  let controller: string | undefined
  if (path.endsWith('tools/remote/gui/pages/expedition/index.html')) {
    controller = path.replace(
      /tools\/remote\/gui\/pages\/expedition\/index\.html$/,
      'source/DZWebViewDemo/Scripts/5_Mission/DZWRadioMenu.c',
    )
  } else if (path.endsWith('gui/pages/duty/index.html') && doc.getElementById('schedule')) {
    controller = path.replace(
      /gui\/pages\/duty\/index\.html$/,
      'Scripts/5_Mission/UI/Duty/FieldPanelDutyMenu.c',
    )
  }
  if (controller) {
    const script = await read(controller).catch(() => '')
    const initial = script.split(/\.Load(?:File|URL)\(/, 1)[0]
    const literals = /^\s*\w+\.SetData\(\s*"([^"\r\n]+)"\s*,\s*"([^"\\\r\n]*)"\s*\);/gm
    for (const [, key, value] of initial.matchAll(literals)) data.set(key, value)
  }
  return data
}

function selector(el: Element): string {
  const parts = []
  for (let node: Element | null = el; node?.parentElement; node = node.parentElement) {
    parts.unshift(
      ':nth-child(' + (Array.prototype.indexOf.call(node.parentElement.children, node) + 1) + ')',
    )
  }
  return [':root', ...parts].join(' > ')
}

// Chromium resolves url() inside var() against the consuming stylesheet.
// DZWebView resolves an image variable against the stylesheet defining it.
function resolveImageVariables(rules: CSSRuleList, base: string) {
  for (const rule of rules) {
    if ('cssRules' in rule) resolveImageVariables((rule as CSSGroupingRule).cssRules, base)
    if (!('style' in rule)) continue
    const style = (rule as CSSStyleRule).style
    for (const property of style) {
      if (!property.startsWith('--')) continue
      const text = style.getPropertyValue(property).trim()
      const match = /^url\(\s*(['"]?)([^'")]+)\1\s*\)$/i.exec(text)
      if (!match || /^(?:[a-z]+:|[\/#])/i.test(match[2])) continue
      const path = new URL(match[2].trim(), base).href
      style.setProperty(property, 'url("' + path + '")', style.getPropertyPriority(property))
    }
  }
}

// DZWLayout places absolute children against the direct parent's content box.
// Chromium normally uses the nearest positioned ancestor's padding box.
function positionChildren(doc: Document, sheet: CSSStyleSheet) {
  const win = doc.defaultView
  if (!win || !doc.body) return
  sheet.replaceSync('')
  const rules = new Set<string>()
  for (const child of doc.body.querySelectorAll('*')) {
    const parent = child.parentElement!
    if (win.getComputedStyle(child).position !== 'absolute') continue
    const box = win.getComputedStyle(parent)
    if (box.position === 'static') rules.add(selector(parent) + ' { position: relative }')

    const style = child.computedStyleMap()
    const specified = (side: string) => String(style.get(side)) !== 'auto'
    const x = specified('left')
      ? parseFloat(box.paddingLeft)
      : specified('right')
        ? -parseFloat(box.paddingRight)
        : 0
    const y = specified('top')
      ? parseFloat(box.paddingTop)
      : specified('bottom')
        ? -parseFloat(box.paddingBottom)
        : 0
    if (x || y) rules.add(selector(child) + ' { translate: ' + x + 'px ' + y + 'px }')
  }
  if (rules.size) sheet.replaceSync('@layer dz-defaults { ' + [...rules].join('\n') + ' }')
}

export const isPaa = (url: string) => /\.paa(?:[?#]|$)/i.test(url.trim())

// Use the game texture in either layout mode. The source index must already
// be bound to the author's attributes before changing the live image.
export function previewPaa(doc: Document) {
  for (const img of doc.images) {
    const paa = img.getAttribute('data-dayz-src')?.trim()
    if (!paa || !isPaa(paa)) continue
    const fallback = img.getAttribute('src')
    const candidates = img.getAttribute('srcset')
    if (fallback || candidates) {
      img.addEventListener(
        'error',
        () => {
          if (candidates) img.srcset = candidates
          if (fallback) img.src = fallback
          else img.removeAttribute('src')
        },
        { once: true },
      )
    }
    if (candidates) img.removeAttribute('srcset')
    img.src = paa
  }
}

const layouts = new WeakMap<Document, CSSStyleSheet>()
export function refreshLayout(doc: Document) {
  const positions = layouts.get(doc)
  if (!positions) return
  for (const sheet of doc.styleSheets) {
    if (!sheet.href) continue
    try {
      resolveImageVariables(sheet.cssRules, sheet.href)
    } catch {
      /* Cross-origin stylesheet. */
    }
  }
  positionChildren(doc, positions)
}

export async function applyDayZ(doc: Document, path: string, read: Read): Promise<void> {
  const win = doc.defaultView
  if (!win || !doc.body) return
  const reset = new win.CSSStyleSheet()
  const positions = new win.CSSStyleSheet()
  layouts.set(doc, positions)
  reset.replaceSync(defaults)
  doc.adoptedStyleSheets = [reset, positions, ...doc.adoptedStyleSheets]
  for (const sheet of doc.styleSheets) {
    if (!sheet.href) continue
    try {
      resolveImageVariables(sheet.cssRules, sheet.href)
    } catch {
      // Cross-origin stylesheets do not expose their CSSOM.
    }
  }

  const data = await loadData(doc, path, read)
  if (!doc.defaultView) return
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const text = walker.currentNode as Text
    if (!text.data.includes('{{') || text.parentElement?.closest('script, style, template')) continue
    text.data = text.data.replace(/\{\{([^{}]+)\}\}/g, (_, key: string) => data.get(key.trim()) ?? '')
  }

  positionChildren(doc, positions)
  win.addEventListener('resize', () => positionChildren(doc, positions))
}
