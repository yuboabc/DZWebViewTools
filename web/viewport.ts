import { byId, input, button } from './ui'
import { drawOverlay } from './overlay'
import { LayerView } from './layers'

const presets: [string, number, number][] = [
  ['HD', 1280, 720],
  ['WXGA', 1280, 800],
  ['笔记本', 1366, 768],
  ['HD+', 1600, 900],
  ['全高清', 1920, 1080],
  ['2K', 2560, 1440],
  ['超宽屏', 3440, 1440],
  ['4K', 3840, 2160],
  ['平板', 1024, 768],
  ['手机', 390, 844],
]

class Rulers {
  private x = byId<HTMLCanvasElement>('ruler-x')
  private y = byId<HTMLCanvasElement>('ruler-y')
  private last = ''
  draw(scale: number, highlight: Element | null) {
    const stage = byId('stage')
    const frame = byId('framebox')
    const origin = stage.getBoundingClientRect()
    const r = frame.getBoundingClientRect()
    const target = highlight?.getBoundingClientRect()
    const ratio = devicePixelRatio
    const style = getComputedStyle(stage)
    const color = style.getPropertyValue('--ruler')
    const accent = style.getPropertyValue('--accent')
    const stamp = JSON.stringify([origin, r, target, scale, ratio, color])
    if (this.last === stamp) return
    this.last = stamp
    const rail = stage.offsetLeft
    for (const canvas of [this.x, this.y]) {
      const vertical = canvas === this.y
      const start = vertical ? r.top - origin.top : r.left - origin.left
      const length = vertical ? origin.height : origin.width
      const end = start + (vertical ? r.height : r.width)
      const w = vertical ? rail : length,
        h = vertical ? length : rail
      canvas.style.width = w + 'px'
      canvas.style.height = h + 'px'
      canvas.width = Math.ceil(w * ratio)
      canvas.height = Math.ceil(h * ratio)
      if (frame.hidden) continue
      const ctx = canvas.getContext('2d')!
      ctx.scale(ratio, ratio)
      if (vertical) {
        ctx.translate(rail, 0)
        ctx.rotate(Math.PI / 2)
      }
      ctx.fillStyle = color
      ctx.font = '10px Consolas, monospace'
      const major = [25, 50, 100, 200, 250, 500, 1000, 2000].find((n) => n * scale >= 48) ?? 4000
      const step = major / 5
      const line = (x: number, size: number) =>
        ctx.fillRect(Math.round(x * ratio) / ratio, vertical ? 0 : rail - size, 1 / ratio, size)
      for (let n = Math.ceil(-start / scale / step) * step; start + n * scale <= length; n += step) {
        const x = start + n * scale
        const large = n % major === 0
        const inside = x >= start - 0.5 && x <= end + 0.5
        ctx.globalAlpha = inside ? (large ? 0.92 : 0.55) : 0.28
        line(x, large ? 7 : 3)
        if (large) ctx.fillText(String(n), x + 2, vertical ? 17 : 11)
      }
      ctx.globalAlpha = 0.8
      line(end, 8)
      if (target && target.width && target.height) {
        const low = Math.max(start, start + scale * (vertical ? target.top : target.left))
        const high = Math.min(end, start + scale * (vertical ? target.bottom : target.right))
        if (low >= high) continue
        ctx.fillStyle = accent
        ctx.globalAlpha = 0.15
        ctx.fillRect(low, 0, high - low, rail)
        ctx.globalAlpha = 0.95
        line(low, rail)
        line(high, rail)
      }
    }
  }
}

export class Viewport {
  private scale = 1
  private rulers = new Rulers()
  private over: Element | null = null
  private raf = 0
  private presets = byId<HTMLSelectElement>('presets')
  private zoom = byId<HTMLSelectElement>('zoom')
  private width = input('width')
  private height = input('height')
  private stage = byId('stage')
  private box = byId('framebox')
  private flat = { x: 0, y: 0, zoom: '0' }
  readonly frame = byId<HTMLIFrameElement>('frame')
  readonly layers = new LayerView(this.stage, this.box, this.frame, this.zoom)
  onResize?: () => void
  constructor() {
    this.presets.add(new Option('自定义', ''))
    for (const [label, x, y] of presets)
      this.presets.add(new Option(label + ' · ' + x + ' × ' + y, x + 'x' + y))
    this.presets.onchange = () => {
      if (!this.presets.value) return this.width.select()
      ;[this.width.value, this.height.value] = this.presets.value.split('x')
      this.update()
    }
    for (const dim of [this.width, this.height]) {
      dim.onfocus = () => dim.select()
      dim.onchange = () => this.update()
      dim.onkeydown = (e) => {
        if (e.key === 'Enter') dim.blur()
      }
    }
    this.zoom.onchange = () => {
      if (this.layers.active) this.layers.setScale(+this.zoom.value)
      else this.update()
    }
    button('swap').onclick = () => {
      ;[this.width.value, this.height.value] = [this.height.value, this.width.value]
      this.update()
    }
    this.stage.onscroll = () => {
      if (!this.layers.active) this.rulers.draw(this.scale, this.over)
    }
    new ResizeObserver(() => this.update()).observe(this.stage)
    matchMedia('(prefers-color-scheme:dark)').onchange = () => this.update()
    this.frame.addEventListener('mouseleave', () => this.hover(null))
    this.update()
  }
  setLayers(enabled: boolean, selected: Element | null) {
    this.hover(null)
    if (enabled) {
      this.flat = { x: this.stage.scrollLeft, y: this.stage.scrollTop, zoom: this.zoom.value }
      this.stage.scrollTo(0, 0)
      this.layers.open(selected)
    } else {
      this.layers.close()
      this.zoom.value = this.flat.zoom
    }
    this.update()
    if (!enabled) this.stage.scrollTo(this.flat.x, this.flat.y)
  }
  update() {
    for (const dim of [this.width, this.height])
      dim.value = String(Math.round(Math.min(8192, Math.max(240, Number(dim.value)))))
    const w = +this.width.value,
      h = +this.height.value
    const preset = presets.find(([, x, y]) => w === x && h === y)
    this.presets.value = preset ? w + 'x' + h : ''
    byId('screen-label').textContent = preset?.[0] ?? '自定义'
    this.box.classList.toggle('adapt', input('compat').checked)
    const changed = this.frame.width !== String(w) || this.frame.height !== String(h)
    this.frame.width = String(w)
    this.frame.height = String(h)
    this.scale = this.layers.active
      ? 1
      : +this.zoom.value ||
        Math.max(0.01, Math.min((this.stage.offsetWidth - 33) / w, (this.stage.offsetHeight - 33) / h))
    const x = w * this.scale,
      y = h * this.scale
    this.frame.style.transform = 'scale(' + this.scale + ')'
    this.box.style.width = x + 'px'
    this.box.style.height = y + 'px'
    if (this.layers.active) {
      if (changed) this.layers.refresh()
      else this.layers.position()
    } else {
      byId('zoom-label').textContent =
        (this.zoom.value === '0' ? '适应 ' : '') + Math.round(this.scale * 100) + '%'
      this.rulers.draw(this.scale, this.over)
    }
    if (changed) requestAnimationFrame(() => this.onResize?.())
  }
  hover(node: Element | null) {
    if (this.layers.active) return this.layers.hover(node)
    if (this.over === node) return
    this.over = node
    cancelAnimationFrame(this.raf)
    const paint = () => {
      drawOverlay(byId('overlay'), this.over, this.scale)
      this.rulers.draw(this.scale, this.over)
      if (this.over?.isConnected) this.raf = requestAnimationFrame(paint)
    }
    paint()
  }
}
