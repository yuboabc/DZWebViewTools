import {
  Activity,
  Ban,
  Braces,
  createElement,
  File,
  FileCode,
  Image,
  Search,
  X,
  type IconNode,
} from 'lucide'

export type RecordRow = {
  id: number
  url: string
  status: number
  mime: string
  size: number
  duration: number
  error: string
}

function icon(node: IconNode) {
  return createElement(node, { width: 15, height: 15, 'aria-hidden': 'true' })
}

function text(tag: string, value: string) {
  const node = document.createElement(tag)
  node.textContent = value
  return node
}

function bytes(value: number) {
  if (value < 0) return '—'
  if (value < 1024) return value + ' B'
  if (value < 1048576) return (value / 1024).toFixed(1) + ' KB'
  return (value / 1048576).toFixed(1) + ' MB'
}

function elapsed(value: number) {
  if (value >= 1000) return (value / 1000).toFixed(2) + ' s'
  if (value > 0 && value < 0.1) return '<0.1 ms'
  return Number(value.toFixed(1)) + ' ms'
}

function filename(url: string) {
  const name = url.split(/[?#]/, 1)[0].split('/').pop() || url
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

function fileIcon({ mime, url }: RecordRow) {
  if (mime.startsWith('image/') || /\.(png|webp|jpe?g|svg|paa|gif|avif)([?#]|$)/i.test(url)) return Image
  if (mime.startsWith('text/css') || /\.css([?#]|$)/i.test(url)) return Braces
  if (mime.startsWith('text/html')) return FileCode
  return File
}

export class NetworkPanel {
  onCount?: (n: number) => void
  private panel = document.createElement('section')
  private filter: HTMLInputElement
  private list: HTMLElement
  private details: HTMLElement
  private empty: HTMLElement
  private summary: HTMLElement
  private warning: HTMLElement
  private requests = new Map<HTMLButtonElement, RecordRow>()
  private selected?: HTMLButtonElement
  private observer?: PerformanceObserver
  private timer?: number
  private page = ''
  private since = 0
  private revision = 0
  private externalId = -1

  constructor(
    container: HTMLElement,
    private query: (page: string, since: number) => Promise<RecordRow[]>,
  ) {
    const panel = this.panel
    panel.className = 'net-panel'
    panel.hidden = true
    panel.innerHTML = `
      <div class="net-tools">
        <label><input type="search" aria-label="筛选网络请求" placeholder="筛选名称、路径或状态码"></label>
        <button title="清空网络记录" aria-label="清空网络记录"></button>
      </div>
      <div class="net-table">
        <div class="net-head"><span>名称</span><span>状态</span><span>大小</span><span>耗时</span></div>
        <div class="net-list"></div>
        <div class="net-empty"><strong></strong><span></span></div>
      </div>
      <div class="net-details" hidden>
        <div><strong>请求详情</strong><button title="关闭详情" aria-label="关闭详情"></button></div>
        <dl></dl>
      </div>
      <div class="net-warning" role="alert" hidden></div>
      <div class="net-summary"></div>`
    container.replaceChildren(panel)
    this.list = panel.querySelector('.net-list')!
    this.details = panel.querySelector('.net-details')!
    this.empty = panel.querySelector('.net-empty')!
    this.summary = panel.querySelector('.net-summary')!
    this.warning = panel.querySelector('.net-warning')!
    this.filter = panel.querySelector('input')!
    this.filter.parentElement!.prepend(icon(Search))
    this.filter.oninput = () => this.update()
    this.empty.prepend(icon(Activity))
    const [clear, close] = panel.querySelectorAll('button')
    clear.append(icon(Ban))
    clear.onclick = () => this.clear()
    close.append(icon(X))
    close.onclick = () => this.select()
    panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.selected) {
        this.selected.focus()
        this.select()
      }
    })
    this.update()
  }

  reset(page: string) {
    this.observer?.disconnect()
    this.observer = undefined
    this.page = page
    this.since = 0
    this.externalId = -1
    this.filter.value = ''
    this.clear()
  }

  observe(win: Window) {
    this.observer?.disconnect()
    // Resource timing must come from the iframe's realm, not the inspector.
    // Local resources already have exact status and byte counts in the Rust log.
    const Observer = (win as Window & typeof globalThis).PerformanceObserver
    const page = this.page
    if (Observer) {
      this.observer = new Observer((list, observer) => {
        if (page !== this.page || observer !== this.observer) return
        const rows: RecordRow[] = []
        for (const item of list.getEntries() as PerformanceResourceTiming[]) {
          if (!/^https?:/i.test(item.name) || new URL(item.name).origin === location.origin) continue
          rows.push({
            id: this.externalId--,
            url: item.name,
            duration: item.duration,
            status: item.responseStatus || 0,
            size: item.encodedBodySize || -1,
            mime: ('contentType' in item && String(item.contentType)) || '',
            error: '',
          })
        }
        this.append(rows)
      })
      this.observer.observe({ type: 'resource', buffered: true })
    }
    void this.poll()
    window.setTimeout(() => {
      if (page === this.page) void this.poll()
    }, 350)
  }

  show(visible: boolean) {
    this.panel.hidden = !visible
    window.clearInterval(this.timer)
    if (visible) {
      void this.poll()
      this.timer = window.setInterval(() => void this.poll(), 1000)
    }
  }

  clear() {
    this.revision++
    this.observer?.takeRecords()
    this.requests.clear()
    this.list.replaceChildren()
    this.select()
    this.warning.hidden = true
    this.onCount?.(0)
    this.update()
  }

  private async poll() {
    if (!this.page) return
    const page = this.page
    const revision = this.revision
    try {
      const result = await this.query(page, this.since)
      if (page !== this.page) return
      // A previous poll may finish after a clear. Advance its cursor without
      // restoring cleared rows. Parallel show/load calls must not duplicate IDs.
      const rows = result.filter((row) => row.id > this.since)
      if (rows.length) this.since = rows[rows.length - 1].id
      if (revision !== this.revision) return
      this.warning.hidden = true
      this.append(rows)
    } catch (error) {
      if (revision !== this.revision) return
      this.warning.textContent = error instanceof Error ? error.message : '网络记录读取失败'
      this.warning.hidden = false
    }
  }

  private append(rows: RecordRow[]) {
    if (!rows.length) return
    const fragment = document.createDocumentFragment()
    for (const row of rows) {
      const button = document.createElement('button')
      const name = text('span', filename(row.url))
      const kind = fileIcon(row)
      name.prepend(icon(kind))
      if (kind === Image) name.className = 'net-image'
      if (kind === Braces) name.className = 'net-css'
      if (kind === FileCode) name.className = 'net-html'
      button.title = row.url
      button.className = 'net-row' + (row.status >= 400 ? ' net-failed' : '')
      button.setAttribute('aria-pressed', 'false')
      button.append(
        name,
        text('span', String(row.status || '—')),
        text('span', bytes(row.size)),
        text('span', elapsed(row.duration)),
      )
      button.onclick = () => this.select(button === this.selected ? undefined : button)
      this.requests.set(button, row)
      fragment.append(button)
    }
    this.list.append(fragment)
    // Keep the same rolling window as the server's local request log.
    while (this.requests.size > 1500) {
      const first = this.list.firstElementChild as HTMLButtonElement
      if (first === this.selected) this.select()
      this.requests.delete(first)
      first.remove()
    }
    this.onCount?.(this.requests.size)
    this.update()
  }

  private select(button?: HTMLButtonElement) {
    this.selected?.setAttribute('aria-pressed', 'false')
    this.selected = button
    this.details.hidden = !button
    if (!button) return
    button.setAttribute('aria-pressed', 'true')
    const row = this.requests.get(button)!
    const body = this.details.querySelector('dl')!
    body.replaceChildren()
    const field = (label: string, value: string) => body.append(text('dt', label), text('dd', value))
    const local = row.id > 0
    field(local ? '项目路径' : '请求 URL', row.url)
    field('状态码', String(row.status || '未知'))
    field('响应类型', row.mime || '未知')
    field('响应大小', row.size >= 0 ? row.size.toLocaleString() + ' B' : '未知')
    field(local ? '服务耗时' : '加载耗时', elapsed(row.duration))
    if (row.error) field('错误', row.error)
    if (!local && (!row.status || row.size < 0)) field('说明', '浏览器未提供完整的跨域响应信息。')
    body.scrollTop = 0
    button.scrollIntoView({ block: 'nearest' })
  }

  private update() {
    const keyword = this.filter.value.trim().toLowerCase()
    let count = 0,
      size = 0,
      failed = 0,
      unknown = false
    for (const [button, row] of this.requests) {
      button.hidden =
        !!keyword && ![row.url, row.mime, row.status].join(' ').toLowerCase().includes(keyword)
      if (button.hidden) continue
      count++
      if (row.status >= 400) failed++
      if (row.size < 0) unknown = true
      else size += row.size
    }
    if (this.selected?.hidden) this.select()
    this.empty.hidden = count > 0
    this.empty.querySelector('strong')!.textContent = keyword
      ? '没有匹配的请求'
      : this.page
        ? '正在监听网络请求'
        : '暂无预览页面'
    this.empty.querySelector('span')!.textContent = keyword
      ? '请更换筛选条件'
      : this.page
        ? '刷新预览可重新捕获页面资源'
        : '打开 HTML 文件后开始记录'
    this.summary.replaceChildren(
      text('span', (keyword ? count + ' / ' : '') + this.requests.size + ' 个请求'),
    )
    if (failed) this.summary.append(text('span', failed + ' 个失败'))
    this.summary.append(text('span', (unknown ? '已知大小 ' : '') + bytes(size)))
  }
}
