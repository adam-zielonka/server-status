import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'

const version = readFileSync(new URL('../../VERSION', import.meta.url), 'utf8').trim()
const views: [hash: string, heading: string][] = [
  ['services', 'Services'],
  ['processes', 'Processes'],
  ['storage', 'Storage'],
  ['network', 'Network'],
  ['system', 'System'],
  ['software', 'Software'],
  ['tasks', 'Tasks & backups'],
  ['settings', 'Modules'],
  ['overview', 'Server overview'],
]

const compact = (page: Page) => page.viewportSize()!.width < 1024

// The navigation is a sidebar on wide screens and a menu on narrow ones.
async function openMenu(page: Page) {
  if (!compact(page)) return
  await page.getByRole('button', { name: 'Open menu' }).click()
  await expect(page.getByRole('dialog', { name: 'Menu' })).toBeVisible()
}

async function goTo(page: Page, hash: string) {
  await openMenu(page)
  // Inside the settings the pages are one step back.
  const back = page.getByRole('link', { name: 'Back to dashboard' })
  if (hash !== 'settings' && (await back.isVisible())) {
    await back.click()
    await openMenu(page)
  }
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .locator(`a[href="#${hash}"]`)
    .click()
  if (compact(page)) await expect(page.getByRole('dialog', { name: 'Menu' })).toHaveCount(0)
}

const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)

test('all views are reachable and fit the screen', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Server overview' })).toBeVisible()
  for (const [hash, name] of views) {
    await goTo(page, hash)
    const heading = page.getByRole('heading', { level: 1 })
    await expect(heading).toHaveText(name)
    await expect(heading).toBeFocused()
    expect(await fits(page)).toBe(true)
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    // The bar with the menu and refresh stays in reach while scrolling.
    await expect(page.getByRole('button', { name: 'Refresh all metrics' })).toBeInViewport()
    if (!compact(page))
      await expect(
        page.getByRole('complementary', { name: 'Sidebar' }).locator('[aria-current="page"]'),
      ).toBeInViewport({ ratio: 1 })
  }
  expect(errors).toEqual([])
})

test('every settings section fits the screen', async ({ page }) => {
  await page.goto('/#settings')
  const sections = [
    'Overview',
    'Alerts',
    'General',
    'Appearance',
    'Services & ports',
    'Storage',
    'Network',
    'Tasks & backups',
    'Software',
    'Collection',
    'Configuration file',
    'About',
    'Modules',
  ]
  for (const name of sections) {
    await openMenu(page)
    await page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('link', { name, exact: true })
      .click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(name)
    expect(await fits(page)).toBe(true)
  }
})

test('history, deep links, skip link, theme and version remain usable', async ({ page }) => {
  await page.goto('/#system')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('System')
  await goTo(page, 'software')
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('System')
  await page.goForward()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Software')
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Software')
  await page.goto('/#settings/appearance')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Appearance')
  await page.getByRole('link', { name: 'Skip to content' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('#main-content')).toBeFocused()
  await page.getByRole('button', { name: 'Use dark theme' }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Use light theme' })).toBeVisible()
  await page.getByRole('radio', { name: 'Teal' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'teal')
  const release = page.getByRole('link', { name: `Server Status v${version}`, exact: true })
  await expect(release).toHaveAttribute(
    'href',
    `https://github.com/adam-zielonka/server-status/releases/tag/v${version}`,
  )
  await openMenu(page)
  await page.getByRole('button', { name: 'Sign out' }).filter({ visible: true }).click()
  await expect(page.getByLabel('Username')).toBeVisible()
  // The sign-in page keeps the chosen appearance.
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect(release).toBeVisible()
})

test('CPU uses one standard metric without extra scales or CPU set', async ({ page }) => {
  await page.goto('/')
  const card = page.getByRole('group', { name: 'CPU usage', exact: true })
  await expect(card.getByText('Current utilization', { exact: true })).toBeVisible()
  await expect(card.locator('p[title]').first()).toHaveText(/\d+\.\d%/)
  await expect(card.getByRole('button')).toHaveCount(0)
  await expect(page.getByText('Relative to peak', { exact: true })).toHaveCount(0)
  await goTo(page, 'system')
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

test('modules and overview sections can be turned off and restored', async ({ page }) => {
  await page.goto('/#settings')
  const row = (id: string) => page.locator(`#${id}`)
  await row('module-software').getByRole('combobox').selectOption('Off for everyone')
  await row('module-tailscale').getByRole('combobox').selectOption('Hidden on this device')
  await expect(page.getByText('13 of 14 modules are on, 1 hidden on this device')).toBeVisible()
  await openMenu(page)
  await page
    .getByRole('navigation', { name: 'Settings sections' })
    .getByRole('link', { name: 'Overview', exact: true })
    .click()
  await row('widget-history').getByRole('switch').click()
  // The software section went with its module.
  await expect(row('widget-software').getByRole('switch')).toBeDisabled()
  await openMenu(page)
  await page.getByRole('link', { name: 'Back to dashboard' }).click()
  await expect(page.getByRole('heading', { name: 'Server overview' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Resource history' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Software updates' })).toHaveCount(0)
  await expect(page.getByRole('group', { name: 'CPU usage', exact: true })).toBeVisible()
  await openMenu(page)
  const nav = page.getByRole('navigation', { name: 'Main navigation' })
  await expect(nav.locator('a[href="#software"]')).toHaveCount(0)
  await nav.locator('a[href="#network"]').click()
  await expect(page.getByRole('heading', { name: 'Cloudflare Tunnels' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Tailscale connection' })).toHaveCount(0)
  // What this device chose survives a reload; the demo server starts over.
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Tailscale connection' })).toHaveCount(0)
  await goTo(page, 'settings')
  await page.getByRole('button', { name: 'Restore defaults' }).click()
  const dialog = page.getByRole('dialog', { name: 'Restore defaults?' })
  await expect(dialog.getByText('Modules hidden on this device, Overview sections')).toBeVisible()
  expect(await fits(page)).toBe(true)
  await dialog.getByRole('button', { name: 'Restore defaults' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText('14 of 14 modules are on.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Restore defaults' })).toBeDisabled()
})

test('monitored items are edited in a dialog and found through search', async ({ page }) => {
  await page.goto('/#settings/storage')
  const directories = page.getByRole('region', { name: 'Directories', exact: true })
  await expect(directories.getByRole('listitem')).toHaveCount(2)
  await directories.getByRole('button', { name: 'Add directory' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add directory' })
  await dialog.getByLabel('Name').fill('Cache')
  await dialog.getByLabel('Path').fill('/srv/example-cache')
  expect(await fits(page)).toBe(true)
  await dialog.getByRole('button', { name: 'Add directory' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(directories.getByRole('listitem')).toHaveCount(3)
  await expect(directories.getByText('/srv/example-cache')).toBeVisible()
  await directories.getByRole('button', { name: 'Edit directory Cache' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit directory' })
  await edit.getByLabel('Name').fill('Build cache')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(directories.getByText('Build cache')).toBeVisible()
  // The change survives a visit to the dashboard.
  await openMenu(page)
  await page.getByRole('link', { name: 'Back to dashboard' }).click()
  await goTo(page, 'settings')
  await openMenu(page)
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('directory scans')
  if (compact(page)) await page.keyboard.press('Escape')
  await page
    .getByRole('list', { name: 'Matching settings' })
    .getByRole('link', { name: /Directory scans/ })
    .click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Collection')
  await expect(page.getByRole('heading', { name: 'Directory scans', level: 3 })).toBeInViewport()
  await openMenu(page)
  await page
    .getByRole('navigation', { name: 'Settings sections' })
    .getByRole('link', { name: 'Storage', exact: true })
    .click()
  await page
    .getByRole('region', { name: 'Directories', exact: true })
    .getByRole('button', { name: 'Remove directory Build cache' })
    .click()
  await page
    .getByRole('region', { name: 'Directories', exact: true })
    .getByRole('button', { name: 'Remove', exact: true })
    .click()
  await expect(
    page.getByRole('region', { name: 'Directories', exact: true }).getByRole('listitem'),
  ).toHaveCount(2)
})
