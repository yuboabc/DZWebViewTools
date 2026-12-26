import { CircleCheck, CircleAlert, FileImage, ArrowRightLeft, Folder } from 'lucide'
import { api, byId, el, icon, nameOf, span, toast } from './ui'

type Png = { name: string; source: string; file: File | null }

async function convert(directory: string, png: Png): Promise<string> {
  const response = await fetch('api/convert', {
    method: 'POST',
    headers: {
      'X-DZ-Session': location.hash.slice(1),
      'X-DZ-Dir': encodeURIComponent(directory),
      'X-DZ-Name': encodeURIComponent(png.name),
      'X-DZ-Source': encodeURIComponent(png.source),
    },
    body: png.file,
  })
  if (response.status === 403) throw new Error('会话失效，请重新启动调试工具')
  const result: { error?: string; path?: string } = await response.json()
  if (!response.ok || !result.path) throw new Error(result.error ?? '无法转换此图片')
  return result.path
}

export function installConversion(refresh: (directory: string, saved: string[]) => Promise<void>) {
  const tree = byId('tree')
  const dialog = el('dialog')
  dialog.id = 'conversion'
  dialog.setAttribute('aria-labelledby', 'conversion-title')
  const title = el('strong', '', 'PNG 转 PAA')
  title.id = 'conversion-title'
  const header = el('header')
  const percent = span('convert-percent')
  header.append(icon(ArrowRightLeft), title, percent)
  const summary = el('div', 'convert-summary')
  const destination = span('')
  const status = span('')
  status.setAttribute('role', 'status')
  summary.append(icon(Folder, 15), destination, status)
  const progress = el('progress')
  progress.max = 100
  progress.setAttribute('aria-label', '转换进度')
  const list = el('div', 'convert-list')
  const actions = el('div', 'convert-actions')
  const close = el('button', 'primary', '完成')
  close.id = 'conversion-close'
  close.onclick = () => dialog.close()
  const note = span('', '保留原图，同名文件自动加序号')
  actions.append(note, close)
  dialog.append(header, summary, progress, list, actions)
  dialog.oncancel = (e) => {
    if (close.disabled) e.preventDefault()
  }
  dialog.onkeydown = (e) => e.stopPropagation()
  document.body.append(dialog)

  function report(value: number) {
    progress.value = value
    percent.textContent = Math.floor(value) + '%'
  }

  async function run(directory: string, images: Png[]) {
    close.disabled = true
    report(0)
    destination.textContent = directory || '项目根目录'
    destination.title = destination.textContent
    note.textContent = '保留原图，同名文件自动加序号'
    list.replaceChildren()
    const rows = images.map(({ name }) => {
      const row = el('div', 'convert-row')
      row.append(icon(FileImage), span('', name), span('', '等待转换'))
      list.append(row)
      return row
    })
    dialog.showModal()
    const saved: string[] = []
    // The server reports a single conversion's progress. Process the queue in order,
    // ignoring delayed samples once the corresponding request has settled.
    for (const [i, png] of images.entries()) {
      const row = rows[i]
      status.textContent = '正在转换 ' + (i + 1) + ' / ' + images.length
      row.lastElementChild!.textContent = '转换中'
      row.scrollIntoView({ block: 'nearest' })
      let current = true
      let timer: number
      async function poll() {
        try {
          const value = await api<number>('progress')
          if (current && Number.isFinite(value)) {
            report(
              Math.max(progress.value, (i * 100 + Math.max(0, Math.min(value, 99))) / images.length),
            )
          }
        } catch {
          // The upload response remains authoritative if a progress sample fails.
        }
        if (current) timer = window.setTimeout(poll, 150)
      }
      timer = window.setTimeout(poll, 100)
      try {
        const path = await convert(directory, png)
        saved.push(path)
        row.classList.add('convert-saved')
        row.replaceChildren(icon(CircleCheck), span('', path), span('', '已保存'))
      } catch (e) {
        row.classList.add('convert-failed')
        row.replaceChildren(
          icon(CircleAlert),
          span('', png.name),
          span('', e instanceof Error ? e.message : String(e)),
        )
      } finally {
        current = false
        window.clearTimeout(timer)
        report(((i + 1) * 100) / images.length)
      }
    }
    const failed = images.length - saved.length
    status.textContent = '已保存 ' + saved.length + ' 项' + (failed ? '，失败 ' + failed + ' 项' : '')
    try {
      if (saved.length) await refresh(directory, saved)
    } catch {
      note.textContent = '文件已保存，请手动刷新目录'
    } finally {
      close.disabled = false
      close.focus()
    }
  }

  let source = ''
  let highlighted: HTMLElement | null = null
  function highlight(target: HTMLElement | null) {
    if (target === highlighted) return
    highlighted?.classList.remove('convert-drop')
    target?.classList.add('convert-drop')
    highlighted = target
  }
  function folder(e: DragEvent) {
    if (dialog.open || !(e.target instanceof Element) || !tree.contains(e.target)) return null
    return e.target === tree ? tree : e.target.closest<HTMLElement>('.file.folder')
  }
  tree.addEventListener('dragstart', (e) => {
    if (!e.dataTransfer || !(e.target instanceof Element)) return
    const row = e.target.closest<HTMLElement>('.file.png')
    if (!row?.dataset.path) return
    source = row.dataset.path
    e.dataTransfer.setData('application/x-dz-png', source)
    e.dataTransfer.effectAllowed = 'copy'
  })
  tree.addEventListener('dragend', () => {
    source = ''
    highlight(null)
  })
  document.addEventListener('dragover', (e) => {
    const data = e.dataTransfer
    if (!data || (!source && !data.types.includes('Files'))) return
    e.preventDefault()
    const target = folder(e)
    data.dropEffect = target ? 'copy' : 'none'
    highlight(target)
  })
  tree.addEventListener('dragleave', (e) => {
    if (!highlighted?.contains(e.relatedTarget as Node | null)) highlight(null)
  })
  document.addEventListener('drop', (e) => {
    const data = e.dataTransfer
    if (!data || (!source && !data.files.length)) return
    e.preventDefault()
    highlight(null)
    const target = folder(e)
    const images: Png[] = source
      ? [{ name: nameOf(source), source, file: null }]
      : [...data.files]
          .filter((file) => /\.png$/i.test(file.name))
          .map((file) => ({ name: file.name, source: '', file }))
    source = ''
    if (!target) return
    if (!images.length) return toast('请将 PNG 图片拖到项目文件夹')
    void run(target.dataset.path ?? '', images).catch(toast)
  })
}
