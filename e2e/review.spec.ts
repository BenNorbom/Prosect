import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launch } from './helpers'

// A user who has already completed the carpals lesson.
function seed(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anatomyviz-e2e-'))
  const now = new Date().toISOString()
  fs.writeFileSync(
    path.join(dir, 'progress.json'),
    JSON.stringify({
      schemaVersion: 1,
      createdAt: now,
      updatedAt: now,
      settings: { medSchoolStart: '2027-07-26', nameItMode: 'typed', newPerDay: 15 },
      items: {},
      lessons: { 'ul.carpals': { completedAt: now, bestScore: 1, attempts: 1 } },
      notes: {},
      activity: {}
    })
  )
  return dir
}

test('completed lesson: Review skips the build-up and goes straight to the (shuffled) quiz', async () => {
  test.setTimeout(180000)
  const { app, page } = await launch(seed())
  await page.getByTestId('nav-lessons').click()
  await page.getByTestId('category-bones').locator('summary').click()
  await page.locator('.card', { hasText: 'Carpal bones' }).getByRole('button', { name: 'Review' }).click()
  await page.waitForSelector('[data-testid="lesson-next"]', { timeout: 120000 })
  await expect(page.locator('.lesson-card')).toContainText('random order')
  await page.getByTestId('lesson-next').click() // overview -> first question
  await page.waitForFunction(() => (window as any).__lessonStep?.()?.kind === 'check')
  const st = await page.evaluate(() => (window as any).__lessonStep())
  expect(st.final).toBe(true)
  // 8 carpals: the quiz runs until 10 are right in a row
  await expect(page.locator('.lesson-card .eyebrow')).toContainText('Quiz')
  await expect(page.getByTestId('quiz-streak')).toContainText('0 / 10 in a row')
  await app.close()
})

test('practice offers a comprehensive review of everything learned', async () => {
  const { app, page } = await launch(seed())
  await page.getByTestId('nav-practice').click()
  await expect(page.getByRole('heading', { name: 'Comprehensive review' })).toBeVisible()
  await page.getByRole('button', { name: 'Review everything' }).click()
  await expect(page.locator('body')).toContainText('Comprehensive review · ')
  await app.close()
})
