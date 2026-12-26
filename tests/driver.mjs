import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'

export async function testWindow(root, run) {
  const host = spawn(
    process.env.DZ_EXE || resolve('target/release/dz-inspector.exe'),
    ['--serve', root],
    { windowsHide: true },
  )
  let browser
  try {
    host.stderr.on('data', (text) => console.error(text.toString()))
    const url = await Promise.race([
      once(host.stdout, 'data').then(([buf]) => buf.toString().trim()),
      once(host, 'exit').then(([code]) => {
        throw Error('Inspector startup failed, code ' + code)
      }),
    ])
    browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage({ viewport: { width: 1512, height: 926 }, colorScheme: 'light' })
    page.setDefaultTimeout(5000)
    const errors = []
    page.on('pageerror', (e) => {
      errors.push(e)
      console.error(e)
    })
    await page.goto(url)
    await run(page, page.frameLocator('#frame'))
    if (errors.length) throw errors[0]
  } finally {
    await browser?.close()
    host.kill()
  }
}
