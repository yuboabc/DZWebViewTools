import { el } from './ui'

// Each text node belongs to its immediate parent. Range rectangles preserve
// the actual line breaks and the space occupied by inline siblings and icons.
function drawText(surface: HTMLElement, node: Element, css: CSSStyleDeclaration, box: DOMRect) {
  const preserve = /^(pre|pre-wrap|break-spaces)$/.test(css.whiteSpace)
  const x = box.left + parseFloat(css.borderLeftWidth)
  const y = box.top + parseFloat(css.borderTopWidth)
  const range = node.ownerDocument.createRange()
  for (const child of node.childNodes) {
    if (child.nodeType !== Node.TEXT_NODE) continue
    const text = child as Text
    if (!text.data.trim()) continue
    range.selectNodeContents(text)
    let start = 0
    let last = text.length
    if (!preserve) {
      start = text.data.search(/\S/)
      last = text.data.trimEnd().length
      range.setStart(text, start)
      range.setEnd(text, last)
    }
    const rects = Array.from(range.getClientRects())
    for (const [index, rect] of rects.entries()) {
      // Find the last offset in this fragment without measuring every glyph.
      let end = last
      if (index + 1 < rects.length) {
        let low = start
        while (low < end) {
          const mid = Math.ceil((low + end) / 2)
          range.setEnd(text, mid)
          if (range.getClientRects().length > index + 1) end = mid - 1
          else low = mid
        }
      }
      const part = text.data.slice(start, end)
      start = end
      if (!rect.width || !rect.height || !part.trim()) continue
      const value = preserve ? part.replace(/[\r\n]+$/, '') : part.replace(/[ \t\r\n\f]+/g, ' ').trim()
      const line = el('span', 'layer-text', value)
      line.style.left = rect.left - x + 'px'
      line.style.top = rect.top - y + 'px'
      line.style.lineHeight = rect.height + 'px'
      line.style.textDecoration = css.textDecoration
      if (css.textOverflow === 'ellipsis' && css.whiteSpace === 'nowrap') {
        line.style.maxWidth = Math.max(0, box.right - rect.left - parseFloat(css.paddingRight)) + 'px'
        line.style.overflow = 'hidden'
        line.style.textOverflow = 'ellipsis'
      }
      surface.append(line)
    }
  }
}

// Use inert inspector-owned surfaces. No handlers, page IDs or nested source
// markup are copied into the inspector document.
export function paintLayer(
  node: Element,
  css: CSSStyleDeclaration,
  box: DOMRect,
  previous?: HTMLElement,
) {
  const win = node.ownerDocument.defaultView!
  let surface: HTMLElement
  if (node instanceof win.HTMLImageElement && node.complete && node.naturalWidth) {
    if (previous instanceof HTMLCanvasElement && previous.dataset.src === node.currentSrc) {
      surface = previous
    } else {
      const canvas = el('canvas')
      canvas.width = node.naturalWidth
      canvas.height = node.naturalHeight
      canvas.getContext('2d')!.drawImage(node, 0, 0)
      canvas.dataset.src = node.currentSrc
      surface = canvas
    }
  } else if (node instanceof win.HTMLInputElement) {
    const control = el('input')
    control.type = node.type
    control.placeholder = node.placeholder
    control.min = node.min
    control.max = node.max
    control.step = node.step
    if (node.type !== 'file')
      control.value = node.type === 'password' ? '•'.repeat(node.value.length) : node.value
    control.checked = node.checked
    control.indeterminate = node.indeterminate
    control.disabled = node.disabled
    surface = control
  } else if (node instanceof win.HTMLTextAreaElement) {
    const field = el('textarea')
    field.value = node.value
    field.placeholder = node.placeholder
    surface = field
  } else if (node instanceof win.HTMLSelectElement) {
    const field = el('input')
    field.value = node.selectedOptions[0]?.label ?? ''
    surface = field
  } else {
    surface = previous instanceof HTMLDivElement ? previous : el('div')
    surface.replaceChildren()
    if (node instanceof win.HTMLImageElement) surface.textContent = node.alt
    else drawText(surface, node, css, box)
  }

  const body = node === node.ownerDocument.body
  Object.assign(surface.style, {
    width: box.width + 'px',
    height: box.height + 'px',
    padding: css.padding,
    borderWidth: css.borderWidth,
    borderStyle: css.borderStyle,
    borderColor: css.borderColor,
    borderRadius: css.borderRadius,
    backgroundColor: body ? 'transparent' : css.backgroundColor,
    backgroundImage: body ? 'none' : css.backgroundImage,
    backgroundPosition: css.backgroundPosition,
    backgroundSize: css.backgroundSize,
    backgroundRepeat: css.backgroundRepeat,
    backgroundOrigin: css.backgroundOrigin,
    backgroundClip: css.backgroundClip,
    backgroundBlendMode: css.backgroundBlendMode,
    objectFit: css.objectFit,
    objectPosition: css.objectPosition,
    imageRendering: css.imageRendering,
    filter: css.filter,
    accentColor: css.accentColor,
    color: css.color,
    fontFamily: css.fontFamily,
    fontSize: css.fontSize,
    fontStyle: css.fontStyle,
    fontWeight: css.fontWeight,
    fontStretch: css.fontStretch,
    fontVariant: css.fontVariant,
    lineHeight: css.lineHeight,
    letterSpacing: css.letterSpacing,
    wordSpacing: css.wordSpacing,
    direction: css.direction,
    textAlign: css.textAlign,
    textShadow: css.textShadow,
    textTransform: css.textTransform,
    writingMode: css.writingMode,
  })
  return surface
}
