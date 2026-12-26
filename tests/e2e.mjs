import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { testWindow } from './driver.mjs'

const dir = await mkdtemp(join(tmpdir(), 'dz-inspector-'))
const html =
  '\uFEFF<!doctype html>\r\n<html><head><meta charset="utf-8"><link rel="stylesheet" href="/界面/base.css?rev=8">\r\n' +
  '<style>p { color: #123456 }</style></head>\r\n<body><main><section class="items">\r\n' +
  '<p>同名</p><p style="color: #12abcd">同名</p></section><div class="row"><button>按钮</button><b>文字</b></div></main>' +
  '<img src="missing.png"><script>parent.document.body.textContent="BAD"</script></body></html>'
const css =
  '\uFEFF/* 注释 */\r\n.items {display:grid; grid-template-columns: 1fr 1fr; gap: 23px !important; padding:10px;}\r\n' +
  '.row {display:flex; gap:13px;}\r\n@media (max-width: 960px) { .row { gap: 3px; }}\r\n'
const main = join(dir, '界面', '测试 1.html')
const file = join(dir, '界面', 'base.css')
const read = (path) => readFile(path, 'utf8')
const ready = (page) =>
  page
    .locator('#saved span')
    .getByText('已同步', { exact: true })
    .or(page.locator('#saved span:text-is("已同步")'))
    .first()
    .waitFor()
const edited = async (page) => {
  await page
    .locator('#hint')
    .filter({ hasText: /已(保存|重做|撤销)/ })
    .waitFor()
  await ready(page)
}
try {
  await mkdir(join(dir, '界面'))
  await writeFile(main, html)
  await writeFile(file, css)
  await writeFile(join(dir, 'index.html'), '<body><p>第二页</p></body>')
  await testWindow(dir, async (page, frame) => {
    await ready(page)
    await page.locator('#filter').fill('测试')
    await page.locator('.file.html').click()
    await frame.locator('p').nth(1).waitFor()
    await ready(page)
    assert.equal(await frame.locator('p').count(), 2)
    assert.equal(await frame.locator('.items').evaluate((n) => getComputedStyle(n).gap), '23px')
    await page.locator('#network-tab').click()
    await page.locator('.net-row').filter({ hasText: '404' }).waitFor()
    assert.equal(await page.locator('.net-row').filter({ hasText: 'base.css' }).count(), 1)
    await page.locator('#elements-tab').click()
    const grid = page.locator('.dom-row').filter({ hasText: '"items"' })
    await grid.hover()
    await page.locator('#overlay canvas').waitFor()
    assert.ok(
      await page.locator('#overlay canvas').evaluate((c) =>
        c
          .getContext('2d')
          .getImageData(0, 0, c.width, c.height)
          .data.some((v) => v),
      ),
    )
    await grid.click()
    assert.equal(await page.locator('.dom-row.active .layout-tag').textContent(), 'grid')
    const gap = page.locator('#styles input[aria-label="gap"]').first()
    await gap.fill('31px')
    assert.equal(await frame.locator('.items').evaluate((n) => getComputedStyle(n).gap), '31px')
    // Hold the save long enough to catch a flash back to the old rule, even
    // on a fast local disk. Check every browser paint, not just the final DOM.
    await page.route(
      '**/_dz/api/save',
      async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 240))
        await route.continue()
      },
      { times: 1 },
    )
    await page.evaluate(() => {
      const frame = document.getElementById('frame')
      const doc = frame.contentDocument
      const grid = doc.querySelector('.items')
      window.originalDocument = doc
      window.paintLog = []
      function sample() {
        window.paintLog.push(
          doc === frame.contentDocument && grid.isConnected && frame.getBoundingClientRect().width > 0
            ? doc.defaultView.getComputedStyle(grid).gap
            : 'detached',
        )
        window.paintId = requestAnimationFrame(sample)
      }
      sample()
    })
    await gap.press('Enter')
    await edited(page)
    const samples = await page.evaluate(() => {
      cancelAnimationFrame(window.paintId)
      return window.paintLog
    })
    assert.ok(samples.length > 2)
    assert.deepEqual([...new Set(samples)], ['31px'])
    console.log('PASS CSS save, same document, stable gap on all ' + samples.length + ' sampled frames')
    const changed = css.replace('23px', '31px')
    assert.equal(await read(file), changed)
    await page.locator('#undo').click()
    await edited(page)
    assert.equal(await read(file), css)
    assert.equal(await frame.locator('.items').evaluate((n) => getComputedStyle(n).gap), '23px')
    await page.locator('#redo').click()
    await edited(page)
    assert.equal(await read(file), changed)
    assert.equal(
      await page.evaluate(
        () => window.originalDocument === document.getElementById('frame').contentDocument,
      ),
      true,
    )
    assert.equal(await frame.locator('.items').evaluate((n) => getComputedStyle(n).gap), '31px')
    console.log('PASS project tree / sandbox / network / Grid overlay / CSS / undo-redo')
    const other = frame.locator('p').nth(1)
    const previewField = frame.locator('[contenteditable="plaintext-only"]')
    const markup = page.locator('#dom textarea#markup')
    const row = page.locator('#dom .dom-row.active')
    const field = page.locator('#dom .inline-field')
    const asHtml = page.locator('#node-menu').getByRole('menuitem', { name: '编辑为 HTML', exact: true })
    await other.dblclick()
    await previewField.waitFor()
    assert.equal(await previewField.textContent(), '同名')
    assert.equal(await page.locator('dialog[open]').count(), 0)
    await previewField.fill('取消此次修改')
    await previewField.press('Escape')
    await previewField.waitFor({ state: 'hidden' })
    assert.equal(await other.textContent(), '同名')
    assert.equal(await read(main), html)
    await other.dblclick()
    await previewField.fill('第二项 🌲')
    await previewField.press('Enter')
    await edited(page)
    const editedHTML = html.replace('#12abcd">同名', '#12abcd">第二项 🌲')
    assert.equal(await read(main), editedHTML)
    const color = page.locator('#styles input[aria-label="color"]')
    await page.evaluate(() => {
      window.originalDocument = document.getElementById('frame').contentDocument
    })
    await color.first().fill('tomato')
    await color.first().press('Escape')
    assert.equal(await read(main), editedHTML)
    await color.first().fill('#102030')
    await color.first().press('Tab')
    await edited(page)
    const nextHTML = editedHTML.replace('#12abcd', '#102030')
    assert.equal(await read(main), nextHTML)
    await color.nth(1).fill('green')
    await color.nth(1).press('Enter')
    await edited(page)
    let expected = nextHTML.replace('#123456', 'green')
    assert.equal(await read(main), expected)
    assert.equal(
      await page.evaluate(
        () => window.originalDocument === document.getElementById('frame').contentDocument,
      ),
      true,
    )
    assert.equal(await other.evaluate((n) => getComputedStyle(n).color), 'rgb(16, 32, 48)')
    assert.equal(
      await frame
        .locator('p')
        .first()
        .evaluate((n) => getComputedStyle(n).color),
      'rgb(0, 128, 0)',
    )
    console.log('PASS preview double click / UTF-8 BOM and CRLF / emoji / inline and embedded CSS')
    await row.locator('.txt').dblclick()
    assert.equal(await field.inputValue(), '第二项 🌲')
    await field.fill('A & B < 10')
    await field.press('Enter')
    await edited(page)
    expected = expected.replace('第二项 🌲', 'A &amp; B &lt; 10')
    assert.equal(await read(main), expected)
    assert.equal(await other.textContent(), 'A & B < 10')
    await row.locator('.value').first().dblclick()
    assert.equal(await field.inputValue(), 'color: #102030')
    await field.fill('color: purple')
    await field.blur()
    await edited(page)
    expected = expected.replace('color: #102030', 'color: purple')
    assert.equal(await read(main), expected)
    await row.locator('.attr').first().dblclick()
    assert.equal(await field.inputValue(), 'style')
    await field.fill('title')
    await field.press('Enter')
    await edited(page)
    expected = expected.replace('style="color: purple"', 'title="color: purple"')
    assert.equal(await read(main), expected)
    await row.locator('.tag').first().dblclick()
    assert.equal(await field.inputValue(), 'p')
    await field.fill('span')
    await field.press('Enter')
    await edited(page)
    expected = expected.replace('<p title=', '<span title=').replace('10</p>', '10</span>')
    assert.equal(await read(main), expected)
    console.log(
      'PASS direct DOM text, value, attribute and paired tag edits / entity encoding / blur save',
    )

    const changedNode = '<span title="color: purple">A &amp; B &lt; 10</span>'
    await row.click({ button: 'right' })
    await asHtml.click()
    assert.equal(await markup.inputValue(), changedNode)
    assert.equal(await page.locator('dialog[open]').count(), 0)
    await markup.fill('<span>取消</span>')
    await markup.press('Escape')
    await markup.waitFor({ state: 'hidden' })
    assert.equal(await read(main), expected)
    await frame.locator('.items span').click({ button: 'right' })
    await asHtml.click()
    assert.equal(await markup.inputValue(), changedNode)
    const mixed = '<span title="color: purple">前缀<strong>标记</strong>后缀</span>'
    await markup.fill(mixed)
    await markup.press('Control+Enter')
    await edited(page)
    expected = expected.replace(changedNode, mixed)
    assert.equal(await read(main), expected)
    await frame.locator('.items span').dblclick({ position: { x: 6, y: 8 } })
    assert.equal(await previewField.textContent(), '前缀')
    await previewField.fill('新 & 前缀')
    await previewField.press('Enter')
    await edited(page)
    expected = expected.replace('前缀', '新 &amp; 前缀')
    assert.equal(await read(main), expected)
    assert.equal(await frame.locator('.items strong').textContent(), '标记')
    await page.keyboard.press('F2')
    assert.equal(await markup.inputValue(), mixed.replace('前缀', '新 &amp; 前缀'))
    await markup.fill(mixed)
    await markup.press('Control+s')
    await edited(page)
    assert.equal(await read(main), expected.replace('新 &amp; 前缀', '前缀'))
    console.log('PASS both context menus / inline HTML / Escape / nested siblings / F2 / Ctrl+S')
    await page.locator('#presets').selectOption('390x844')
    await page.locator('#width').fill('880')
    await page.locator('#width').press('Enter')
    await page.waitForFunction(() => document.querySelector('#frame').contentWindow.innerWidth === 880)
    const flex = page.locator('.dom-row').filter({ hasText: '"row"' })
    await flex.hover()
    await page.locator('#overlay canvas').waitFor()
    await flex.click()
    assert.equal(await gap.inputValue(), '3px')
    await writeFile(file, changed + '/* external */')
    await gap.fill('99px')
    await gap.press('Enter')
    await page.locator('#toast').waitFor()
    assert.equal(await read(file), changed + '/* external */')
    assert.ok(await page.locator('#toast').textContent())
    console.log('PASS DOM double click / media query / viewport / flex overlay / conflicting save')
  })
  const png = await readFile(resolve('tools/remote/gui/shared/images/compass.png'))
  const images = join(dir, '界面')
  await writeFile(join(images, '指南针.png'), png)
  await writeFile(join(images, '指南针.paa'), 'existing texture')
  await writeFile(join(images, '预览.html'), '<body><img id="generated" src="指南针_2.paa"></body>')
  await testWindow(dir, async (page, frame) => {
    await ready(page)
    const folder = page.locator('.file.folder').filter({ hasText: '界面' })
    const conversion = page.locator('#conversion')
    const complete = async () => {
      await conversion.waitFor()
      await page.locator('#conversion-close:enabled').waitFor()
      const progress = conversion.locator('progress')
      assert.equal(await progress.evaluate((n) => n.max), 100)
      assert.equal(await progress.evaluate((n) => n.value), 100)
    }
    const dataTransfer = await page.evaluateHandle((base64) => {
      const data = new DataTransfer()
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      for (const name of ['指南针.png', '损坏.png', '另一张.png']) {
        data.items.add(new File([name === '损坏.png' ? 'invalid' : bytes], name, { type: 'image/png' }))
      }
      return data
    }, png.toString('base64'))
    await folder.dispatchEvent('dragover', { dataTransfer })
    await folder.dispatchEvent('drop', { dataTransfer })
    await dataTransfer.dispose()
    await complete()
    assert.match(await conversion.textContent(), /界面\/指南针_2\.paa/)
    assert.match(await conversion.textContent(), /界面\/另一张\.paa/)
    assert.match(await conversion.textContent(), /损坏\.png/)
    assert.match(await conversion.textContent(), /失败 1 项/)
    await page.locator('#conversion-close').click()
    assert.equal(await read(join(images, '指南针.paa')), 'existing texture')
    assert.deepEqual(await readFile(join(images, '指南针.png')), png)
    await assert.rejects(readFile(join(images, '损坏.paa')), { code: 'ENOENT' })
    for (const path of ['指南针_2.paa', '另一张.paa']) {
      await page.locator('.file').filter({ hasText: path }).waitFor()
      const bytes = await readFile(join(images, path))
      assert.ok([0xff01, 0xff05].includes(bytes.readUInt16LE(0)))
    }
    await page.locator('.file.html').filter({ hasText: '预览.html' }).click()
    const texture = frame.locator('#generated')
    await texture.waitFor()
    assert.deepEqual(await texture.evaluate((n) => [n.naturalWidth, n.naturalHeight]), [128, 128])
    await ready(page)
    await page.locator('.file.png').filter({ hasText: '指南针.png' }).dragTo(folder)
    await complete()
    assert.match(await conversion.textContent(), /界面\/指南针_3\.paa/)
    await page.locator('#conversion-close').click()
    assert.deepEqual(await readFile(join(images, '指南针.png')), png)
    console.log(
      'PASS PNG drop / progress / collision / corrupt file recovery / PAA preview / internal drag',
    )
  })
  await testWindow(resolve('tools/remote'), async (page, frame) => {
    await ready(page)
    await frame.locator('#hero').waitFor()
    assert.equal(await frame.locator('.summary h3').textContent(), '沿岸小径')
    // The real sample must never be edited or serialized using the bound runtime text.
    await frame.locator('#route').dblclick()
    const template = frame.locator('[contenteditable="plaintext-only"]')
    assert.equal(await template.textContent(), '{{ui.route}}')
    await template.press('Escape')
    await template.waitFor({ state: 'hidden' })
    assert.equal(await frame.locator('#route').textContent(), '沿岸小径')
    await page.locator('#network-tab').click()
    await page
      .locator('.net-row')
      .filter({ hasText: 'lookout_co.paa' })
      .filter({ hasText: '200' })
      .waitFor()
    await page.locator('#elements-tab').click()
    await page.locator('#find').click()
    await page.locator('#dom-search').fill('.sheet')
    const row = page.locator('.dom-row.active')
    await row.filter({ hasText: 'sheet' }).waitFor()
    await page.locator('#close-find').click()
    await page.emulateMedia({ colorScheme: 'dark' })
    await row.hover()
    await page.locator('#overlay canvas').waitFor()
    await page.screenshot({ path: 'dist/inspection.png' })
    const tracks = () =>
      page.evaluate(() => {
        const rect = (id) => document.getElementById(id).getBoundingClientRect()
        const area = rect('workspace'),
          top = rect('ruler-x'),
          left = rect('ruler-y')
        return [
          top.top - area.top,
          left.left - area.left,
          top.right - area.right,
          left.bottom - area.bottom,
        ]
      })
    assert.deepEqual(await tracks(), [0, 0, 0, 0])
    await page.locator('#zoom').selectOption('1.5')
    await page.locator('#stage').evaluate((n) => n.scrollTo(250, 100))
    await page.waitForFunction(() => document.querySelector('#stage').scrollLeft > 0)
    assert.deepEqual(await tracks(), [0, 0, 0, 0])
    await page.locator('#zoom').selectOption('0')
    await page.locator('#computed-tab').click()
    await page.locator('.box-model').waitFor()
    console.log('PASS real expedition preview / PAA / data / DOM search / computed styles')
  })
} finally {
  await rm(dir, { recursive: true, force: true })
}
