import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'

const version = readFileSync(new URL('../../VERSION', import.meta.url), 'utf8').trim()
const views = [
  'Services',
  'Processes',
  'Storage',
  'Network',
  'System',
  'Software',
  'Tasks & backups',
  'Settings',
  'Overview',
]

function navigation(page: Page) {
  return page.getByRole('navigation', {
    name: page.viewportSize()!.width < 1024 ? 'Mobile navigation' : 'Main navigation',
    exact: true,
  })
}

async function expectMenuVisible(page: Page) {
  const nav = navigation(page)
  const active = nav.locator('[aria-current="page"]')
  await expect(active).toBeInViewport({ ratio: 1 })
  if (page.viewportSize()!.width < 1024) {
    const header = await page.locator('header').boundingBox()
    const menu = await nav.boundingBox()
    expect(menu!.y).toBeGreaterThanOrEqual(header!.y + header!.height)
    expect(menu!.y + menu!.height).toBeLessThan(page.viewportSize()!.height)
  }
}

test('all views retain navigation after changing pages and scrolling', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Server overview' })).toBeVisible()
  for (const name of views) {
    await navigation(page)
      .locator(`a[href="#${name === 'Tasks & backups' ? 'tasks' : name.toLowerCase()}"]`)
      .click()
    const heading = page.getByRole('heading', { level: 1 })
    await expect(heading).toHaveText(name === 'Overview' ? 'Server overview' : name)
    await expect(heading).toBeFocused()
    await expectMenuVisible(page)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await expectMenuVisible(page)
  }
  expect(errors).toEqual([])
})

test('history, deep links, skip link, theme and version remain usable', async ({ page }) => {
  await page.goto('/#system')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('System')
  await expectMenuVisible(page)
  await navigation(page).locator('a[href="#software"]').click()
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('System')
  await expectMenuVisible(page)
  await page.goForward()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Software')
  await expectMenuVisible(page)
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Software')
  await page.getByRole('link', { name: 'Skip to content' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('#main-content')).toBeFocused()
  await expectMenuVisible(page)
  await page.getByRole('button', { name: 'Use dark theme' }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Use light theme' })).toBeVisible()
  const release = page.getByRole('link', { name: `Server Status v${version}`, exact: true })
  await expect(release).toHaveAttribute(
    'href',
    `https://github.com/adam-zielonka/server-status/releases/tag/v${version}`,
  )
  await page.getByRole('button', { name: 'Sign out' }).filter({ visible: true }).click()
  await expect(page.getByLabel('Username')).toBeVisible()
  await expect(release).toBeVisible()
})

test('CPU uses one standard metric without extra scales or CPU set', async ({ page }) => {
  await page.goto('/')
  const card = page.getByRole('group', { name: 'CPU usage', exact: true })
  await expect(card.getByText('Current utilization', { exact: true })).toBeVisible()
  await expect(card.locator('p[title]').first()).toHaveText(/\d+\.\d%/)
  await expect(card.getByRole('button')).toHaveCount(0)
  await expect(page.getByText('Relative to peak', { exact: true })).toHaveCount(0)
  await navigation(page).locator('a[href="#system"]').click()
  await expect(page.getByText('Logical CPUs', { exact: true })).toBeVisible()
  for (const name of [
    'CPU set',
    'CPU capacity scale',
    'Raw CPU utilization scale',
    'CPU quota',
    'Available logical CPUs',
  ]) {
    await expect(page.getByText(name, { exact: true })).toHaveCount(0)
  }
})

test('settings can be edited, saved and restored in the demo', async ({ page }) => {
  await page.goto('/#settings')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings')
  await expect(page.getByText('Using the configuration file')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Unsaved changes' })).toHaveCount(0)
  const service = page.getByRole('group', { name: 'service SSH', exact: true })
  await service.getByLabel('Unit').fill('sshd.service')
  await page.getByRole('button', { name: 'Add directory' }).click()
  const directory = page.getByRole('group', { name: 'directory 3', exact: true })
  await directory.getByLabel('Path').fill('/srv/example-cache')
  const bar = page.getByRole('region', { name: 'Unsaved changes' })
  await expect(bar).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await bar.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByText('Using settings saved in this panel')).toBeVisible()
  await expect(page.getByText(/Settings saved\./)).toBeVisible()
  await expect(bar).toHaveCount(0)
  // Saved demo settings survive a visit to another view.
  await navigation(page).locator('a[href="#overview"]').click()
  await navigation(page).locator('a[href="#settings"]').click()
  await expect(
    page.getByRole('group', { name: 'service SSH', exact: true }).getByLabel('Unit'),
  ).toHaveValue('sshd.service')
  await page.getByRole('button', { name: 'Restore file configuration' }).click()
  await page.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(page.getByText('Using the configuration file')).toBeVisible()
  await expect(
    page.getByRole('group', { name: 'service SSH', exact: true }).getByLabel('Unit'),
  ).toHaveValue('example-0.service')
})
