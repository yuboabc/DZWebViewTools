// All paint coordinates are in the outer UI's CSS pixels. Only box geometry
// scales with the preview. Labels, strokes and hatching stay readable at 25%.
type Box = { x: number; y: number; w: number; h: number }
type Paint = {
  ctx: CanvasRenderingContext2D
  ratio: number
  hatch: CanvasPattern
  key: string
  element: Element | null
}
const cache = new WeakMap<HTMLElement, Paint>()
const px = (v: string) => parseFloat(v) || 0
const trackColor = 'rgba(194, 142, 255, .96)'
const rect = (r: DOMRect, s: number): Box => ({
  x: r.left * s,
  y: r.top * s,
  w: r.width * s,
  h: r.height * s,
})

function surface(layer: HTMLElement, ratio: number): Paint {
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none'
  const ctx = canvas.getContext('2d')!
  const tile = document.createElement('canvas')
  const n = (tile.width = tile.height = Math.round(7 * ratio))
  const g = tile.getContext('2d')!
  g.fillStyle = 'rgba(167, 99, 245, .18)'
  g.fillRect(0, 0, n, n)
  g.strokeStyle = 'rgba(186, 126, 255, .75)'
  g.lineWidth = ratio
  for (const i of [-n, 0, n]) {
    g.moveTo(i, n)
    g.lineTo(i + n, 0)
  }
  g.stroke()
  const hatch = ctx.createPattern(tile, 'repeat')!
  hatch.setTransform(new DOMMatrix().scale(1 / ratio))
  const result = { ctx, ratio, hatch, key: '', element: null }
  cache.set(layer, result)
  return result
}

function edge(b: Box, s: CSSStyleDeclaration, name: string, sx: number, sy: number) {
  const get = (side: string) =>
    px(s.getPropertyValue(`${name}-${side}${name === 'border' ? '-width' : ''}`))
  const x = get('left') * sx,
    y = get('top') * sy
  return {
    x: b.x + x,
    y: b.y + y,
    w: Math.max(0, b.w - x - get('right') * sx),
    h: Math.max(0, b.h - y - get('bottom') * sy),
  }
}

function ring(ctx: CanvasRenderingContext2D, outer: Box, inner: Box, fill: string) {
  ctx.beginPath()
  ctx.rect(outer.x, outer.y, outer.w, outer.h)
  ctx.rect(inner.x, inner.y, inner.w, inner.h)
  ctx.fillStyle = fill
  ctx.fill('evenodd')
}

function outline(p: Paint, b: Box, color: string) {
  const snap = (v: number, limit: number) => {
    const n = Math.floor(v * p.ratio)
    // Keep right and bottom edges visible on full-viewport containers.
    return (n === limit ? n - 0.5 : n + 0.5) / p.ratio
  }
  const { width, height } = p.ctx.canvas
  const x = snap(b.x, width),
    y = snap(b.y, height)
  p.ctx.strokeStyle = color
  p.ctx.strokeRect(x, y, snap(b.x + b.w, width) - x, snap(b.y + b.h, height) - y)
}

// Each gap spans a layout axis. Use the same geometry for horizontal and
// vertical runs (rows, columns, wrapped flex lines).
function stripe(p: Paint, horizontal: boolean, a: number, b: number, cross: number, size: number) {
  if (b - a <= 0.1 || size <= 0) return
  p.ctx.fillStyle = p.hatch
  if (horizontal) p.ctx.fillRect(a, cross, b - a, size)
  else p.ctx.fillRect(cross, a, size, b - a)
}

function gridAxis(p: Paint, box: Box, s: CSSStyleDeclaration, horizontal: boolean, scale: number) {
  const template = horizontal ? s.gridTemplateColumns : s.gridTemplateRows
  // Chromium resolves repeat(), fr, minmax() and implicit tracks to px.
  const tracks = (template.replace(/\[[^\]]*\]/g, '').match(/[\d.]+px/g) ?? []).map((t) => px(t) * scale)
  if (!tracks.length) return
  const total = horizontal ? box.w : box.h
  const rawGap = horizontal ? s.columnGap : s.rowGap
  let gap = px(rawGap) * (rawGap.endsWith('%') ? total / 100 : scale)
  const used = tracks.reduce((a, b) => a + b, 0)
  // Empty auto-fit tracks collapse together with the adjoining gutters.
  const widths = used + gap * (tracks.length - 1) > total + 1 ? tracks.filter(Boolean) : tracks
  const available = total - used - gap * (widths.length - 1)
  const align = horizontal ? s.justifyContent : s.alignContent
  const rtl = horizontal && s.direction === 'rtl'
  let offset = 0
  if (align.endsWith('center')) offset = available / 2
  if (align.endsWith('end') || align === (rtl ? 'left' : 'right')) offset = available
  if (available > 0 && widths.length) {
    if (align === 'space-between' && widths.length > 1) gap += available / (widths.length - 1)
    if (align === 'space-evenly') {
      offset = available / (widths.length + 1)
      gap += offset
    }
    if (align === 'space-around') {
      offset = available / widths.length / 2
      gap += 2 * offset
    }
  }
  const cross = horizontal ? box.y : box.x
  const extent = horizontal ? box.h : box.w
  const origin = horizontal ? box.x : box.y
  widths.forEach((width, i) => {
    const start = origin + (rtl ? total - offset - width : offset)
    if (i) {
      const a = rtl ? start + width : start - gap
      stripe(p, horizontal, a, a + gap, cross, extent)
    }
    outline(
      p,
      horizontal
        ? { x: start, y: cross, w: width, h: extent }
        : { x: cross, y: start, w: extent, h: width },
      trackColor,
    )
    offset += width + gap
  })
}

function flex(
  p: Paint,
  box: Box,
  style: CSSStyleDeclaration,
  children: [Element, Box][],
  sx: number,
  sy: number,
) {
  const row = style.flexDirection.startsWith('row')
  const reverse = style.flexDirection.endsWith('reverse') !== (row && style.direction === 'rtl')
  const items = children
    .flatMap(([child, border]) => {
      const s = child.ownerDocument.defaultView!.getComputedStyle(child)
      if (s.position === 'absolute' || s.position === 'fixed' || s.display === 'none') return []
      const b = edge(border, s, 'margin', -sx, -sy)
      return [
        {
          border,
          order: px(s.order),
          start: row ? b.x : b.y,
          end: row ? b.x + b.w : b.y + b.h,
          top: row ? b.y : b.x,
          bottom: row ? b.y + b.h : b.x + b.w,
        },
      ]
    })
    .sort((a, b) => a.order - b.order)
  // Detect wrapping by main-axis resets in flex order. Retain measured gap
  // widths, including free space distributed by justify-content.
  const lines: { start: number; end: number; items: typeof items }[] = []
  for (const item of items) {
    let line = lines.at(-1)
    const last = line?.items.at(-1)
    if (
      !line ||
      (last &&
        style.flexWrap !== 'nowrap' &&
        (reverse ? item.end > last.start + 0.5 : item.start < last.end - 0.5))
    ) {
      line = { start: item.top, end: item.bottom, items: [] }
      lines.push(line)
    }
    line.start = Math.min(line.start, item.top)
    line.end = Math.max(line.end, item.bottom)
    line.items.push(item)
  }
  lines.sort((a, b) => a.start - b.start)
  lines.forEach((line, i) => {
    if (i) stripe(p, !row, lines[i - 1].end, line.start, row ? box.x : box.y, row ? box.w : box.h)
    line.items.sort((a, b) => a.start - b.start)
    line.items.forEach((item, j) => {
      if (j) stripe(p, row, line.items[j - 1].end, item.start, line.start, line.end - line.start)
      outline(p, item.border, trackColor)
    })
  })
}

function label(
  ctx: CanvasRenderingContext2D,
  box: Box,
  name: string,
  display: string,
  bounds: DOMRect,
  width: number,
  height: number,
) {
  const font = '11px "Segoe UI", "Microsoft YaHei", sans-serif'
  const format = (n: number) => Math.round(n * 10) / 10
  const size = `${format(bounds.width)} × ${format(bounds.height)}`
  ctx.font = font
  const measure = (text: string) => Math.ceil(ctx.measureText(text).width)
  const sizeW = measure(size),
    layoutW = measure(display)
  if (width < 100 + sizeW + layoutW) display = ''
  ctx.font = '600 ' + font
  const fixed = 28 + sizeW + (display ? layoutW + 12 : 0)
  const max = Math.min(230, width - fixed - 10)
  name = name.slice(0, 60)
  while (name.length > 1 && measure(name) > max) name = name.slice(0, -2) + '…'
  const w = measure(name) + fixed,
    h = 25
  const x = Math.round(Math.max(4, Math.min(box.x, width - w - 4)))
  const above = box.y >= h + 10
  const y = Math.round(
    above
      ? box.y - h - 7
      : box.y + box.h + h + 10 <= height
        ? box.y + box.h + 7
        : Math.max(4, box.y + 4),
  )
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, 5)
  ctx.fillStyle = '#12212c'
  ctx.shadowColor = '#0005'
  ctx.shadowBlur = 6
  ctx.shadowOffsetY = 2
  ctx.fill()
  ctx.shadowColor = 'transparent'
  ctx.strokeStyle = '#52616d'
  ctx.stroke()
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#68eed8'
  ctx.fillText(name, x + 9, y + 12.5)
  ctx.font = font
  ctx.fillStyle = '#cfabff'
  if (display) ctx.fillText(display, x + w - 21 - layoutW - sizeW, y + 12.5)
  ctx.fillStyle = '#edf3f6'
  ctx.fillText(size, x + w - 9 - sizeW, y + 12.5)
}

export function drawOverlay(layer: HTMLElement, element: Element | null, scale: number): void {
  let p = cache.get(layer)
  const clear = () => {
    if (p?.element) {
      p.element = null
      p.ctx.canvas.remove()
    }
  }
  const view = element?.ownerDocument.defaultView
  if (!element?.isConnected || !view || scale <= 0) return clear()
  const bounds = element.getBoundingClientRect()
  const box = rect(bounds, scale)
  const width = layer.clientWidth,
    height = layer.clientHeight
  if (
    !width ||
    !height ||
    (!box.w && !box.h) ||
    box.x + box.w <= 0 ||
    box.y + box.h <= 0 ||
    box.x >= width ||
    box.y >= height
  )
    return clear()
  const ratio = Math.min(devicePixelRatio, 2, Math.sqrt(12e6 / (width * height)))
  if (!p || p.ratio !== ratio) p = surface(layer, ratio)
  const s = view.getComputedStyle(element)
  const isFlex = s.display.endsWith('flex'),
    isGrid = s.display.endsWith('grid')
  const children: [Element, Box][] = isFlex
    ? Array.from(element.children, (node) => [node, rect(node.getBoundingClientRect(), scale)])
    : []
  const name =
    element.localName +
    (element.id ? '#' + element.id : '') +
    Array.from(element.classList)
      .slice(0, 2)
      .map((c) => '.' + c)
      .join('')
  const key = JSON.stringify([
    width,
    height,
    scale,
    box,
    name,
    s.display,
    s.margin,
    s.padding,
    s.borderWidth,
    s.gridTemplateColumns,
    s.gridTemplateRows,
    s.gap,
    s.justifyContent,
    s.alignContent,
    s.flexFlow,
    s.direction,
    element.scrollLeft,
    element.scrollTop,
    children.map(([, b]) => b),
  ])
  if (p.element === element && p.key === key && p.ctx.canvas.parentNode === layer) return
  p.element = element
  p.key = key
  const { ctx } = p
  if (ctx.canvas.parentNode !== layer) layer.replaceChildren(ctx.canvas)
  if (ctx.canvas.width !== Math.ceil(width * ratio)) ctx.canvas.width = Math.ceil(width * ratio)
  if (ctx.canvas.height !== Math.ceil(height * ratio)) ctx.canvas.height = Math.ceil(height * ratio)
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx.clearRect(0, 0, width, height)
  ctx.lineWidth = 1 / ratio
  const sx =
    element instanceof view.HTMLElement && element.offsetWidth ? box.w / element.offsetWidth : scale
  const sy =
    element instanceof view.HTMLElement && element.offsetHeight ? box.h / element.offsetHeight : scale
  const margin = edge(box, s, 'margin', -sx, -sy)
  const padding = edge(box, s, 'border', sx, sy)
  const content = edge(padding, s, 'padding', sx, sy)
  ring(ctx, margin, box, 'rgba(249, 161, 90, .29)')
  ring(ctx, box, padding, 'rgba(249, 219, 107, .42)')
  ring(ctx, padding, content, 'rgba(73, 207, 147, .28)')
  ctx.fillStyle = 'rgba(66, 175, 232, .19)'
  ctx.fillRect(content.x, content.y, content.w, content.h)
  if (isFlex || isGrid) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(content.x, content.y, content.w, content.h)
    ctx.clip()
    ctx.setLineDash([4, 3])
    if (isFlex) flex(p, content, s, children, sx, sy)
    if (isGrid) {
      content.x -= element.scrollLeft * sx
      content.y -= element.scrollTop * sy
      gridAxis(p, content, s, true, sx)
      gridAxis(p, content, s, false, sy)
    }
    ctx.restore()
  }
  outline(p, box, '#28d9c1')
  label(ctx, margin, name, s.display, bounds, width, height)
}
