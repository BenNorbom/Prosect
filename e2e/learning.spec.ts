import { test, expect, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { launch, waitFor3D, SHOTS } from './helpers'

/** Click a structure on the canvas by projecting its anchor into screen space. */
async function clickStructure(page: Page, structureName: string) {
  const pt = await page.evaluate(async (name) => {
    const w = window as any
    const files: string[] = w.__filesOf(name)
    const big = files.slice().sort((a: string, b: string) => w.__av.registry.get(b).geometry.getAttribute('position').count - w.__av.registry.get(a).geometry.getAttribute('position').count)[0]
    const views = ['anterior', 'posterior', 'left', 'right', 'superior', 'inferior']
    for (const v of views) {
      await w.__avView.focus([big], v, false, 2.2)
      w.__avView.controls.current.update(0)
      w.__av.camera.updateMatrixWorld()
      const a = w.__avView.anchors([big])[big]
      if (!a.visible) continue
      const T = w.__av.THREE
      const c = new T.Vector3(...a.pos).project(w.__av.camera)
      const r = (document.querySelector('canvas') as HTMLCanvasElement).getBoundingClientRect()
      return { x: r.left + ((c.x + 1) / 2) * r.width, y: r.top + ((1 - c.y) / 2) * r.height }
    }
    return null
  }, structureName)
  if (pt) {
    await page.waitForTimeout(150)
    await page.mouse.click(pt.x, pt.y)
  }
  return pt
}

test('lesson: find/name/pins drill → answers saved and survive restart (practice does not complete the lesson)', async () => {
  test.setTimeout(600000) // the shoulder lesson grew to 10 muscles (v1.3.0): its drill is now 31 questions
  const first = await launch()
  const { page } = first
  await page.getByTestId('nav-lessons').click()
  await page.getByTestId('category-muscles').locator('summary').click()
  await page.screenshot({ path: path.join(SHOTS, '10-lessons.png') })
  // Rotator cuff lesson
  const card = page.locator('.card', { hasText: 'Pectoral region, deltoid & rotator cuff' })
  await card.getByRole('button', { name: 'Practice only' }).click()
  await waitFor3D(page)

  let shots = 0
  for (let guard = 0; guard < 40; guard++) {
    const prompt = (await page.locator('.quiz .prompt').textContent()) ?? ''
    if (prompt.startsWith('Which nerve')) {
      const label = await page.evaluate(() => (window as any).__nerveAnswer())
      if (shots < 3) await page.screenshot({ path: path.join(SHOTS, '15b-nerve.png') }), shots++
      // Pick the exact answer: one option can contain another ("Lower subscapular nerve" / "Upper and lower subscapular nerves").
      const options = page.locator('.choices button')
      const texts = (await options.allTextContents()).map((t) => t.trim())
      const exact = texts.indexOf(String(label).trim())
      await options.nth(exact >= 0 ? exact : Math.max(0, texts.findIndex((t) => t.includes(label)))).click()
    } else if (prompt.startsWith('Name the highlighted')) {
      // answer honestly using the highlighted structure's name via debug hook
      const name = await page.evaluate(() => (window as any).__highlightedName?.() ?? '')
      await page.getByPlaceholder('Type the name…').fill(name || 'unknown')
      if (shots < 1) await page.screenshot({ path: path.join(SHOTS, '14-name-it.png') }), shots++
      await page.getByRole('button', { name: 'Check' }).click()
    } else if (prompt.startsWith('Click the')) {
      const target = await page.locator('.quiz .prompt b').textContent()
      if (shots < 2) await page.screenshot({ path: path.join(SHOTS, '15-find-it.png') }), shots++
      const pt = await clickStructure(page, target!)
      if (!pt) throw new Error('could not locate ' + target)
      await page.waitForTimeout(300)
    } else if (prompt.startsWith('Label the numbered pins')) {
      await page.waitForTimeout(1500)
      await page.screenshot({ path: path.join(SHOTS, '16-pins.png') })
      const pinIds: string[] = await page.evaluate(() => (window as any).__pinOrder?.() ?? [])
      for (let i = 0; i < pinIds.length; i++) {
        await page.locator('.word', { hasText: new RegExp(`^${pinIds[i]}$`) }).click()
        await page.locator('.pin .dot', { hasText: new RegExp(`^${i + 1}$`) }).click({ force: true })
      }
      await page.getByRole('button', { name: 'Check labels' }).click()
      await page.waitForTimeout(500)
      await page.screenshot({ path: path.join(SHOTS, '17-pins-checked.png') })
    }
    const nextBtn = page.getByRole('button', { name: /Next →|Finish/ })
    await nextBtn.waitFor({ timeout: 10000 })
    const label = await nextBtn.textContent()
    await nextBtn.click()
    if (label?.includes('Finish')) break
    await page.waitForTimeout(400)
  }
  await expect(page.getByText(/% correct/)).toBeVisible()
  await page.screenshot({ path: path.join(SHOTS, '18-result.png') })
  const resultText = await page.locator('h2').first().textContent()
  console.log('Lesson result:', resultText)
  await page.waitForTimeout(1500) // let debounced save flush
  await first.app.close()

  const saved = JSON.parse(fs.readFileSync(path.join(first.userData, 'progress.json'), 'utf8'))
  // since v1.5.0 only a mastered lesson quiz completes a lesson, never a practice drill
  expect(saved.lessons['ul.pectoral_shoulder']).toBeFalsy()
  const itemCount = Object.keys(saved.items).length
  expect(itemCount).toBeGreaterThan(5)

  // relaunch with the same data folder: progress must still be there (simulates an update)
  const second = await launch(first.userData)
  await second.page.getByText('Lessons complete').waitFor()
  await second.page.screenshot({ path: path.join(SHOTS, '19-home-after-restart.png') })
  expect(first.errors.filter((e) => !/DevTools|Autofill/.test(e))).toEqual([])
  await second.app.close()
  const after = JSON.parse(fs.readFileSync(path.join(first.userData, 'progress.json'), 'utf8'))
  expect(Object.keys(after.items).length).toBe(itemCount)
})
