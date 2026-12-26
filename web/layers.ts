import { paintLayer } from './layer-content'
import { button, byId, el, input, shortName } from './ui'

type Bounds = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>
type Plane = HTMLDivElement & { source: Element; depth: number; size: string }

export class LayerView {
  private tools = byId('layer-tools')
  private planes = byId('planes')
  private gap = input('layer-gap')
  private limit = input('layer-limit')
  private faces = new Map<Element, Plane>()
  private surfaces = new Map<Element, HTMLElement>()
  private selected: Element | null = null
  private hovered: Element | null = null
  private events?: AbortController
  private pending = 0
  private yaw = -35
  private pitch = 26
  private panX = 0
  private panY = 0
  private scale = 1
  private fixedScale = 0
  onSelect?: (node: Element) => void
  onContext?: (node: Element, event: MouseEvent) => void

  constructor(
    private stage: HTMLElement,
    private box: HTMLElement,
    private frame: HTMLIFrameElement,
    private zoom: HTMLSelectElement,
  ) {
    this.gap.oninput = () => this.position()
    this.limit.oninput = () => this.filter()
    button('layer-reset').onclick = () => this.reset()
  }

  get active() {
    return !this.tools.hidden
  }

  open(selected: Element | null) {
    this.tools.hidden = false
    this.frame.inert = true
    byId('workspace').classList.add('view3d')
    this.selected = selected
    this.reset()
    this.refresh()

    const doc = this.frame.contentDocument!
    this.events = new AbortController()
    const { signal } = this.events
    doc.addEventListener('load', this.refresh, { capture: true, signal })
    doc.addEventListener('error', this.refresh, { capture: true, signal })
    doc.addEventListener('scroll', this.refresh, { capture: true, signal })
    doc.addEventListener('transitionend', this.refresh, { capture: true, signal })
    doc.addEventListener('animationend', this.refresh, { capture: true, signal })
    doc.fonts.addEventListener('loadingdone', this.refresh, { signal })
    const changes = new MutationObserver(this.refresh)
    changes.observe(doc.body, { attributes: true, characterData: true, childList: true, subtree: true })
    const sizes = new ResizeObserver(this.refresh)
    sizes.observe(doc.body)
    signal.onabort = () => {
      changes.disconnect()
      sizes.disconnect()
    }

    const target = (e: MouseEvent) => (e.target as Plane).source ?? null
    this.stage.addEventListener('pointerover', (e) => this.hover(target(e)), { signal })
    this.stage.addEventListener('pointerleave', () => this.hover(null), { signal })
    this.stage.addEventListener(
      'contextmenu',
      (e) => {
        e.preventDefault()
        const node = target(e)
        if (node) this.onContext?.(node, e)
      },
      { signal },
    )
    this.stage.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0 && e.button !== 1) return
        if (e.button === 1) e.preventDefault()
        const node = target(e)
        const pan = e.shiftKey || e.button === 1
        const { panX, panY, yaw, pitch } = this
        let moved = false
        this.stage.setPointerCapture(e.pointerId)
        this.stage.onpointermove = (move) => {
          const dx = move.clientX - e.clientX
          const dy = move.clientY - e.clientY
          if (!moved && Math.hypot(dx, dy) < 4) return
          moved = true
          if (pan) {
            this.panX = panX + dx
            this.panY = panY + dy
          } else {
            this.yaw = Math.max(-82, Math.min(82, yaw + dx * 0.36))
            this.pitch = Math.max(-82, Math.min(82, pitch - dy * 0.36))
          }
          this.position()
        }
        this.stage.onpointerup = () => {
          if (!moved && node && e.button === 0) this.onSelect?.(node)
        }
        this.stage.onlostpointercapture = () => {
          this.stage.onpointermove = this.stage.onpointerup = null
          this.stage.onlostpointercapture = null
        }
      },
      { signal },
    )
    this.stage.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault()
        const r = this.stage.getBoundingClientRect()
        const x = e.clientX - r.left - r.width / 2
        const y = e.clientY - r.top - r.height / 2
        const next = Math.min(6, Math.max(0.01, this.scale * Math.exp(-e.deltaY * 0.0015)))
        this.panX = x + (this.panX - x) * (next / this.scale)
        this.panY = y + (this.panY - y) * (next / this.scale)
        this.fixedScale = next
        this.zoom.selectedIndex = -1
        this.position()
      },
      { passive: false, signal },
    )
  }

  close() {
    this.events?.abort()
    cancelAnimationFrame(this.pending)
    this.pending = 0
    this.frame.inert = false
    this.tools.hidden = true
    byId('workspace').classList.remove('view3d')
    this.planes.replaceChildren()
    this.faces.clear()
    this.surfaces.clear()
    this.selected = this.hovered = null
  }

  private reset() {
    this.yaw = -35
    this.pitch = 26
    this.gap.value = '100'
    this.limit.value = this.limit.max
    this.zoom.value = '0'
    this.fixedScale = this.panX = this.panY = 0
    this.filter()
  }

  setScale(scale: number) {
    this.fixedScale = scale
    this.panX = this.panY = 0
    this.position()
  }

  refresh = () => {
    if (!this.active || this.pending) return
    this.pending = requestAnimationFrame(() => {
      this.pending = 0
      this.measure()
    })
  }

  // The iframe only provides layout. Each visible element paints its own
  // content once, on the plane corresponding to its depth in the document.
  private measure() {
    const doc = this.frame.contentDocument!
    const win = doc.defaultView!
    const fragment = document.createDocumentFragment()
    const all = this.limit.value === this.limit.max
    let deepest = 0
    this.faces.clear()
    const visit = (node: Element, depth: number, clip: Bounds, parentOpacity: number) => {
      const css = win.getComputedStyle(node)
      if (css.display === 'none' || css.opacity === '0') return
      const opacity = parentOpacity * Number(css.opacity)
      const r = node.getBoundingClientRect()
      const left = Math.max(clip.left, r.left)
      const right = Math.min(clip.right, r.right)
      const top = Math.max(clip.top, r.top)
      const bottom = Math.min(clip.bottom, r.bottom)
      if (depth && css.visibility === 'visible' && left < right && top < bottom) {
        const size = Math.round(r.width) + ' × ' + Math.round(r.height)
        const face = Object.assign(el('div', 'layer-face'), {
          source: node,
          depth,
          size: css.zIndex === 'auto' ? size : size + ' · z-index ' + css.zIndex,
        })
        face.style.left = left + 'px'
        face.style.top = top + 'px'
        face.style.width = right - left + 'px'
        face.style.height = bottom - top + 'px'
        face.style.setProperty('--depth', String(depth))
        face.style.zIndex = css.zIndex
        face.classList.toggle('body-text', node === doc.body)
        face.classList.toggle('selected', node === this.selected)
        face.classList.toggle('over', node === this.hovered)

        const surface = paintLayer(node, css, r, this.surfaces.get(node))
        this.surfaces.set(node, surface)
        surface.style.left = r.left - left + 'px'
        surface.style.top = r.top - top + 'px'
        surface.style.opacity = String(opacity)
        const content = el('div', 'layer-content')
        content.inert = true
        content.append(surface)
        face.append(content)
        fragment.append(face)
        this.faces.set(node, face)
        deepest = Math.max(deepest, depth)
      }
      if (css.contentVisibility === 'hidden') return
      const clipX = node !== doc.body && css.overflowX !== 'visible'
      const clipY = node !== doc.body && css.overflowY !== 'visible'
      const bounds = {
        left: clipX ? left : clip.left,
        right: clipX ? right : clip.right,
        top: clipY ? top : clip.top,
        bottom: clipY ? bottom : clip.bottom,
      }
      for (const child of node.children) visit(child, depth + 1, bounds, opacity)
    }
    // A page-wide body isn't a backing plate. Keep a layer for bare body text.
    const bodyText = Array.from(doc.body.childNodes).some(
      (child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim(),
    )
    const viewport = { left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight }
    visit(doc.body, bodyText ? 1 : 0, viewport, 1)
    this.planes.replaceChildren(fragment)
    this.limit.min = deepest ? '1' : '0'
    this.limit.max = String(deepest)
    this.limit.disabled = deepest <= 1
    if (all) this.limit.value = this.limit.max
    this.filter()
  }

  private filter() {
    const limit = +this.limit.value
    for (const face of this.faces.values()) face.hidden = face.depth > limit
    byId('layer-count').textContent = limit + '/' + this.limit.max + ' 层'
    this.describe()
    this.position()
  }

  position() {
    const w = this.frame.offsetWidth
    const h = this.frame.offsetHeight
    const width = this.stage.clientWidth
    const height = this.stage.clientHeight
    const gap = (Math.min(w, h) * +this.gap.value * 0.007) / Math.max(9, +this.limit.max)
    const z = Math.max(0, +this.limit.max - 1) * gap
    // Orthographic bounds of the entire stack, including hidden levels so
    // peeling off a layer never moves the remaining ones.
    const x = (Math.abs(this.pitch) * Math.PI) / 180
    const y = (Math.abs(this.yaw) * Math.PI) / 180
    const spanX = w * Math.cos(y) + z * Math.sin(y)
    const spanY = h * Math.cos(x) + (w * Math.sin(y) + z * Math.cos(y)) * Math.sin(x)
    this.scale =
      this.fixedScale || Math.max(0.01, Math.min((width - 48) / spanX, (height - 125) / spanY))
    const s = this.scale
    this.box.style.setProperty(
      '--camera',
      `
      translate(${width / 2 + this.panX}px, ${height / 2 + this.panY}px)
      scale3d(${s}, ${s}, ${s}) rotateX(${this.pitch}deg) rotateY(${this.yaw}deg)
      translate3d(${-w / 2}px, ${-h / 2}px, ${-z / 2}px)`,
    )
    this.planes.style.setProperty('--gap', gap + 'px')
    this.planes.style.setProperty('--edge', Math.min(gap * 0.32, 6 / s) + 'px')
    this.planes.style.setProperty('--stroke', 1 / s + 'px')
    this.planes.classList.toggle('from-top', this.pitch < 0)
    this.planes.classList.toggle('from-left', this.yaw > 0)
    byId('zoom-label').textContent = (this.fixedScale ? '' : '适应 ') + Math.round(s * 100) + '%'
  }

  select(node: Element) {
    if (!this.active) return
    if (this.selected) this.faces.get(this.selected)?.classList.remove('selected')
    this.selected = node
    const face = this.faces.get(node)
    face?.classList.add('selected')
    if (face?.hidden) {
      this.limit.value = String(face.depth)
      this.filter()
    } else this.describe()
  }

  hover(node: Element | null) {
    if (this.hovered === node) return
    if (this.hovered) this.faces.get(this.hovered)?.classList.remove('over')
    this.hovered = node
    if (node) this.faces.get(node)?.classList.add('over')
    this.describe()
  }

  private describe() {
    const node = this.hovered || this.selected
    const face = node && this.faces.get(node)
    const visible = face && !face.hidden
    byId('layer-level').textContent = visible ? '第 ' + face.depth + ' 层' : '页面层级'
    byId('layer-name').textContent = visible ? shortName(face.source) : this.faces.size + ' 个元素'
    byId('layer-size').textContent = visible ? face.size : ''
  }
}
