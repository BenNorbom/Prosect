import { test, expect } from '@playwright/test'
import { launch, waitFor3D } from './helpers'

test('touchpad pinch and small scroll deltas zoom noticeably; mouse notch unchanged', async () => {
  const { app, page } = await launch()
  await page.getByTestId('nav-explore').click()
  await waitFor3D(page)
  const box = (await page.locator('canvas').first().boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  const dist = () => page.evaluate(() => (window as any).__av.controls._sphericalEnd.radius as number)
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  const fire = (init: { deltaY: number; ctrlKey?: boolean }) =>
    page.evaluate((i: any) => document.querySelector('canvas')!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ...i })), { clientX: cx, clientY: cy, ...init })
  const d0 = await dist()
  // a touchpad pinch-in: 10 small ctrlKey events (deltaY -5 each)
  for (let i = 0; i < 10; i++) await fire({ deltaY: -5, ctrlKey: true })
  const d1 = await dist()
  expect(d1 / d0).toBeLessThan(0.5)
  // two-finger scroll out: small deltas
  for (let i = 0; i < 10; i++) await fire({ deltaY: 8 })
  const d2 = await dist()
  expect(d2 / d1).toBeGreaterThan(1.8)
  // mouse notch: ~2.8x as before (zoom in first so we are not at the max-distance clamp)
  await fire({ deltaY: -200 })
  const d2b = await dist()
  await fire({ deltaY: 100 })
  const d3 = await dist()
  expect(d3 / d2b).toBeGreaterThan(2.5)
  expect(d3 / d2b).toBeLessThan(3.1)
  await app.close()
})

test('zoom is centred on the mouse: the point under the pointer stays under it', async () => {
  const { app, page } = await launch()
  await page.getByTestId('nav-explore').click()
  await waitFor3D(page)
  const box = (await page.locator('canvas').first().boundingBox())!
  /** the visible surface point under a screen position (or null over the background) */
  const pointAt = (x: number, y: number) =>
    page.evaluate(
      ({ x, y, r }) => {
        const { camera, registry, THREE } = (window as any).__av
        const ray = new THREE.Raycaster()
        ray.setFromCamera(new THREE.Vector2(((x - r.x) / r.width) * 2 - 1, -((y - r.y) / r.height) * 2 + 1), camera)
        const shown = [...registry.values()].filter((m: any) => m.visible && (m.material.opacity ?? 1) > 0.05)
        const hit = ray.intersectObjects(shown, false)[0]
        return hit ? hit.point.toArray() : null
      },
      { x, y, r: box }
    )
  const screenOf = (p: number[]) =>
    page.evaluate(
      ({ p, r }) => {
        const { camera, THREE } = (window as any).__av
        const v = new THREE.Vector3().fromArray(p).project(camera)
        return [((v.x + 1) / 2) * r.width + r.x, ((1 - v.y) / 2) * r.height + r.y]
      },
      { p, r: box }
    )
  // a spot on the body away from the centre of the view (the head/shoulder region, right of centre)
  let x = 0
  let y = 0
  let p: number[] | null = null
  for (const [fx, fy] of [[0.53, 0.3], [0.52, 0.4], [0.54, 0.5], [0.51, 0.6]]) {
    // whole pixels: the browser reports the pointer in whole pixels, and at a 20x zoom a fraction of a pixel grows large
    x = Math.round(box.x + box.width * fx)
    y = Math.round(box.y + box.height * fy)
    p = await pointAt(x, y)
    if (p) break
  }
  expect(p, 'no body under the test pointer').not.toBeNull()
  await page.mouse.move(x, y)
  for (let i = 0; i < 4; i++) {
    await page.mouse.wheel(0, -100)
    await page.waitForTimeout(60)
  }
  await page.waitForTimeout(2000) // let the glide settle
  const [sx, sy] = await screenOf(p!)
  console.log(`pointer ${x.toFixed(1)},${y.toFixed(1)} → point now at ${sx.toFixed(1)},${sy.toFixed(1)}`)
  expect(Math.hypot(sx - x, sy - y)).toBeLessThan(3)
  // and it really zoomed in
  const dist = await page.evaluate(() => (window as any).__av.controls.distance as number)
  expect(dist).toBeLessThan(1)
  await page.screenshot({ path: 'e2e/screenshots/zoom-to-cursor.png' })
  await app.close()
})
