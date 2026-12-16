import { test, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test'
import { cp, writeFile, readFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { availableUpdate } from '../src/updates'

let context: BrowserContext, worker: Worker, settings: Page, app: string
const failures: string[] = []
test.beforeAll(async ({}, info) => {
  const dir = info.outputPath('extension')
  await mkdir(dir, { recursive: true })
  await cp(path.resolve('extension'), dir, { recursive: true })
  const manifest = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'))
  // Simulate the toolbar click's activeTab grant for an offline, intercepted fixture only.
  manifest.host_permissions.push('https://article.test/*')
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest))
  // Headless Chromium has no native context-menu UI. Capture the very same
  // listener registered with Chrome so we can replay its native event payload.
  const workerPath = path.join(dir, 'background.js')
  const background = await readFile(workerPath, 'utf8')
  // Intercept the very first release check, before the worker starts.
  const releases = `
    const setIcon = chrome.action.setIcon.bind(chrome.action)
    chrome.action.setIcon = async details => {
      const path = details.path
      await setIcon(details)
      self.toolbarIcon = path
    }
    const originalFetch = self.fetch.bind(self)
    self.releases = { calls: [], body: { tag_name: 'v1.0.0', assets: [] } }
    self.fetch = async (url, options) => {
      if (!String(url).startsWith('https://api.github.com/')) return originalFetch(url, options)
      const { calls, body } = self.releases
      calls.push({url, credentials: options.credentials, referrerPolicy: options.referrerPolicy})
      if (!body) throw new Error('Offline')
      return Response.json(body)
    }
  `
  await writeFile(
    workerPath,
    releases +
      background
        .replace(
          'chrome.contextMenus.onClicked.addListener(',
          'chrome.contextMenus.onClicked.addListener(globalThis.testMenuAction = '
        )
        .replace(
          'chrome.runtime.onStartup.addListener(',
          'chrome.runtime.onStartup.addListener(globalThis.testStartup = '
        )
  )
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1366, height: 880 },
    args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir],
  })
  context.on('weberror', err => failures.push(err.error().message))
  await context.route('https://api.elevenlabs.io/v2/voices?page_size=1', r =>
    r.fulfill({ json: { voices: [] } })
  )
  await context.route('https://api.mistral.ai/v1/models', r => r.fulfill({ json: { data: [] } }))
  worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'))
  app = worker.url().replace(/background.js$/, '')
  settings = await context.newPage()
  await settings.goto(app + 'settings.html')
  await settings.waitForSelector('#voice option', { state: 'attached' })
})
test.afterAll(async () => {
  await context?.close()
  expect(failures).toEqual([])
})

test('Cardinal branding appears in Chrome and settings with every required icon size', async () => {
  const manifest = await worker.evaluate(() => chrome.runtime.getManifest())
  expect(manifest.name).toBe('Cardinal')
  expect(manifest.short_name).toBe('Cardinal')
  expect(manifest.action?.default_title).toBe('Show or hide Cardinal')
  await expect(settings).toHaveTitle('Settings · Cardinal')
  const heading = settings.getByRole('heading', { name: 'Cardinal Settings' })
  await expect(heading).toBeVisible()
  await expect(heading.locator('img')).toHaveJSProperty('naturalWidth', 128)
  const icons = { ...manifest.icons, ...manifest.action?.default_icon } as Record<string, string>
  expect(Object.keys(icons)).toEqual(['16', '20', '24', '32', '48', '128'])
  // Brave retains Lamplight's cached tab icon when the image URL is reused.
  const favicons = [app + 'cardinal-16.png', app + 'cardinal-32.png']
  expect(
    await settings
      .locator('link[rel="icon"]')
      .evaluateAll(links => links.map(link => (link as HTMLLinkElement).href))
  ).toEqual(favicons)
  await expect
    .poll(() =>
      settings.evaluate(
        async urls => urls.includes((await chrome.tabs.getCurrent())?.favIconUrl ?? ''),
        favicons
      )
    )
    .toBe(true)
  for (const [size, file] of Object.entries(icons)) {
    expect(file).toBe('cardinal-' + size + '.png')
    if (manifest.icons?.[Number(size)]) expect(manifest.icons[Number(size)]).toBe(file)
    const dimensions = await settings.evaluate(async file => {
      const img = new Image()
      img.src = file
      await img.decode()
      return [img.naturalWidth, img.naturalHeight]
    }, file)
    expect(dimensions).toEqual([Number(size), Number(size)])
  }
})

async function useCloud(page: Page, id: string, secret: string) {
  await page.waitForSelector('#local option', { state: 'attached' })
  await page.locator('#' + id + ' input[type=radio]').check()
  const field = page.locator(id === 'mistral' ? '#mistral-key' : '#key')
  if (!(await field.isVisible())) await page.locator('#' + id + ' .fold').click()
  if ((await field.inputValue()) !== secret) await field.fill(secret)
  if (await page.locator('#save').isEnabled()) {
    await page.locator('#save').click()
    await expect(page.locator('#status')).toHaveText('Changes saved')
  }
}

test('a fresh article speaks with a device voice before settings have been saved', async ({}, info) => {
  const page = await context.newPage()
  await page.route('https://article.test/**', r => r.fulfill({ contentType: 'text/html', body: fixture }))
  await page.goto('https://article.test/fresh')
  const spoken = () =>
    worker.evaluate(async url => {
      const [tab] = await chrome.tabs.query({ url })
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.id! },
        func: () => {
          const state = globalThis as any
          if (!state.localUtterances) {
            state.localUtterances = []
            state.SpeechSynthesisUtterance = class {
              constructor(public text: string) {}
            }
            state.speechSynthesis.getVoices = () => [
              { localService: true, voiceURI: 'machine', lang: 'en-US' },
            ]
            state.speechSynthesis.speak = (utterance: any) => {
              state.localUtterances.push(utterance.voice.voiceURI)
              utterance.onstart()
            }
          }
          return state.localUtterances
        },
      })
      return result.result
    }, page.url())
  expect(await spoken()).toEqual([])
  await inject(page)
  await page.waitForTimeout(250)
  await page.screenshot({ path: info.outputPath('fresh.png') })
  await click(page, 'Play')
  await expect.poll(spoken).toEqual(['machine'])
  await click(page, 'Close player')
  await page.close()
})

test('only Save verifies the draft key and a stale or rejected check cannot change the active voice', async ({}, info) => {
  const page = await context.newPage()
  const requests: string[] = []
  let release!: () => void
  const pending = new Promise<void>(resolve => {
    release = resolve
  })
  await page.route('https://api.elevenlabs.io/**', async route => {
    const req = route.request()
    expect(req.method()).toBe('GET')
    expect(req.postData()).toBeNull()
    expect(req.url()).toBe('https://api.elevenlabs.io/v2/voices?page_size=1')
    const key = req.headers()['xi-api-key']
    requests.push(key)
    if (key === 'old') await pending
    if (key === 'offline') return route.abort()
    if (key === 'denied')
      return route.fulfill({ status: 401, json: { detail: { status: 'invalid_api_key' } } })
    return route.fulfill({ json: { voices: [] } })
  })
  await page.route('https://api.mistral.ai/**', async route => {
    const req = route.request()
    expect(req.method()).toBe('GET')
    expect(req.url()).toBe('https://api.mistral.ai/v1/models')
    expect(req.postData()).toBeNull()
    requests.push(req.headers().authorization)
    return route.fulfill({ status: 403, json: {} })
  })
  await page.goto(app + 'settings.html')
  await page.waitForSelector('#local option', { state: 'attached' })
  const key = page.locator('#key')
  const save = page.locator('#save')
  const stored = () => worker.evaluate(() => chrome.storage.local.get(['key', 'mistralKey', 'prefs']))
  await page.locator('#eleven input[type=radio]').check()
  await expect(page.locator('#preview-provider')).toContainText('Device voices')
  await expect(page.getByRole('button', { name: /verify/i })).toHaveCount(0)
  await key.fill('   ')
  await save.click()
  await expect(page.locator('#key-warning')).toContainText('Enter an API key')
  await key.fill('denied')
  expect(requests).toEqual([])
  await save.click()
  await expect(page.locator('#key-warning')).toContainText('rejected')
  await expect(key).toBeFocused()
  await expect(key).toHaveAttribute('aria-invalid', 'true')
  await expect(key).toHaveCSS('border-color', 'rgb(205, 67, 83)')
  expect(await stored()).toEqual({})
  await page.screenshot({ path: info.outputPath('verification.png') })
  await key.fill('offline')
  await save.click()
  await expect(page.locator('#key-warning')).toContainText('Could not reach')
  await key.fill('old')
  await save.click()
  await expect.poll(() => requests.length).toBe(3)
  await expect(save).toBeDisabled()
  await key.fill('replacement')
  release()
  await expect(save).toBeEnabled()
  expect(await stored()).toEqual({})
  await save.click()
  await expect(page.locator('#status')).toHaveText('Changes saved')
  await expect(page.locator('#preview-provider')).toBeHidden()
  const valid = await stored()
  expect(valid).toMatchObject({ key: 'replacement', prefs: { provider: 'eleven' } })
  await page.locator('#mistral input[type=radio]').check()
  await page.locator('#mistral-key').fill('bad')
  await expect(page.locator('#preview-provider')).toContainText('ElevenLabs')
  expect(requests).toEqual(['denied', 'offline', 'old', 'replacement'])
  await save.click()
  await expect(page.locator('#mistral-key-warning')).toContainText('rejected')
  expect(requests).toEqual(['denied', 'offline', 'old', 'replacement', 'Bearer bad'])
  expect(await stored()).toEqual(valid)
  await page.reload()
  await expect(page.locator('#eleven input[type=radio]')).toBeChecked()
  await page.close()
  await worker.evaluate(() => chrome.storage.local.remove(['key', 'mistralKey', 'prefs', 'verifiedRevision']))
})

test('opening saved settings makes no API check and revoked speech access deactivates the provider', async () => {
  const page = await context.newPage()
  await worker.evaluate(() =>
    chrome.storage.local.set({
      prefs: { provider: 'mistral', revision: 'legacy' },
      mistralKey: 'existing',
    })
  )
  let checks = 0
  await page.route('https://api.mistral.ai/v1/models', route => {
    checks++
    expect(route.request().headers().authorization).toBe('Bearer existing')
    return route.fulfill({ json: { data: [] } })
  })
  await page.route('https://api.mistral.ai/v1/audio/speech', r => r.fulfill({ status: 401, json: {} }))
  await page.goto(app + 'settings.html')
  await expect(page.locator('#mistral input[type=radio]')).toBeChecked()
  await page.reload()
  await expect(page.locator('#mistral input[type=radio]')).toBeChecked()
  expect(checks).toBe(0)
  await click(page, 'Play')
  await expect(page.locator('#mistral-key-warning')).toBeVisible()
  await expect(page.locator('#device input')).toBeChecked()
  await expect
    .poll(() =>
      worker.evaluate(async () => (await chrome.storage.local.get('verifiedRevision')).verifiedRevision)
    )
    .toBe('')
  await page.reload()
  await expect(page.locator('#mistral-key-warning')).toBeVisible()
  await expect(page.locator('#device input')).toBeChecked()
  expect(checks).toBe(0)
  await worker.evaluate(async () => {
    await chrome.storage.local.remove(['prefs', 'mistralKey', 'verifiedRevision'])
    await chrome.storage.local.set({ draft: { provider: 'eleven', revision: 'draft' }, key: '   ' })
  })
  await page.reload()
  await page.waitForSelector('#local option', { state: 'attached' })
  await expect(page.locator('#device input')).toBeChecked()
  await page.close()
  await worker.evaluate(() => chrome.storage.local.remove(['draft', 'key']))
})

test('settings preview, masking, accordion and saved values', async ({}, info) => {
  await settings.waitForTimeout(300)
  await settings.screenshot({ path: info.outputPath('settings.png'), fullPage: true })
  await settings.setViewportSize({ width: 390, height: 840 })
  await settings.screenshot({ path: info.outputPath('narrow.png'), fullPage: true })
  expect(await settings.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await settings.setViewportSize({ width: 1366, height: 880 })
  const key = settings.locator('#key')
  await expect(settings.locator('header,dialog,#guide,.tip,#preview-note')).toHaveCount(0)
  expect(await settings.evaluate(() => document.fonts.check('16px "Noto Sans"'))).toBe(true)
  expect(await settings.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain('Noto Sans')
  await expect(settings.locator('#model option')).toHaveCount(5)
  await expect(settings.locator('#model option[value="eleven_v4"]')).toHaveCount(1)
  await expect(settings.locator('#model option[value="eleven_v4_turbo"]')).toHaveCount(1)
  await expect(settings.locator('#model')).toHaveValue('eleven_v4_turbo')
  await expect(settings.locator('.tuning')).toBeHidden()
  const save = settings.locator('#save')
  await expect(save).toBeDisabled()
  const device = settings.locator('#device input[type=radio]')
  await expect(device).toBeChecked()
  await expect(settings.locator('#local')).toHaveValue('')
  await expect(settings.locator('.key-warning:visible')).toHaveCount(0)
  await expect(settings.locator('#auto-pause')).toHaveValue('off')
  await settings.locator('#auto-pause').selectOption('hidden')
  await expect(key).toHaveAttribute('type', 'password')
  await settings.locator('#mistral input[type=radio]').check()
  await settings.locator('#mistral-key').fill('mock-mistral')
  await settings.locator('#mistral-eye').click()
  await expect(settings.locator('#mistral-key')).toHaveAttribute('type', 'text')
  await save.click()
  await expect(settings.locator('#status')).toHaveText('Changes saved')
  await expect(settings.locator('#mistral-key')).toHaveAttribute('type', 'password')
  await settings.locator('#eleven input[type=radio]').check()
  await key.fill('test-key')
  await expect(save).toBeEnabled()
  await expect(settings.locator('#key-warning')).toBeHidden()
  await settings.locator('#eye').click()
  await expect(key).toHaveAttribute('type', 'text')
  await settings.locator('#eye').click()
  await settings.locator('#device input[type=radio]').check()
  await expect(settings.locator('#device-fields')).toBeVisible()
  await expect(settings.locator('#eleven-fields')).toBeHidden()
  await settings.locator('#eleven input[type=radio]').check()
  await settings.getByRole('button', { name: 'Sky' }).click()
  await settings.locator('#model').selectOption('eleven_flash_v2_5')
  await settings.locator('#save').click()
  await expect(settings.locator('#status')).toHaveText('Changes saved')
  await settings.reload()
  await expect(key).toHaveValue('test-key')
  await expect(key).toHaveAttribute('type', 'password')
  await expect(settings.locator('#model')).toHaveValue('eleven_flash_v2_5')
  await expect(settings.locator('#auto-pause')).toHaveValue('hidden')
  await expect(settings.locator('[title=Sky]')).toHaveAttribute('aria-pressed', 'true')
  await key.fill('')
  await save.click()
  await expect(settings.locator('#key-warning')).toBeVisible()
  expect(await worker.evaluate(async () => (await chrome.storage.local.get('key')).key)).toBe('test-key')
  await settings.locator('#mistral input[type=radio]').check()
  await save.click()
  await expect(settings.locator('#status')).toHaveText('Changes saved')
  await settings.locator('#mistral-key').fill('')
  await save.click()
  await expect(settings.locator('#mistral-key-warning')).toBeVisible()
  expect(await worker.evaluate(async () => (await chrome.storage.local.get('mistralKey')).mistralKey)).toBe(
    'mock-mistral'
  )
  await settings.reload()
  await expect(settings.locator('#mistral input[type=radio]')).toBeChecked()
})

function tone() {
  // Generate a 3 s, low-volume 220 Hz PCM fixture in memory. Chromium sniffs
  // the encoded format, so the real media clock runs without network access.
  const length = 24000
  const buffer = Buffer.alloc(44 + length * 2)
  buffer.write('RIFF')
  buffer.writeUInt32LE(buffer.length - 8, 4)
  buffer.write('WAVEfmt ', 8)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(8000, 24)
  buffer.writeUInt32LE(16000, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(length * 2, 40)
  for (let i = 0; i < length; i++)
    buffer.writeInt16LE(Math.round(180 * Math.sin((2 * Math.PI * 220 * i) / 8000)), 44 + i * 2)
  return buffer.toString('base64')
}

test('a provider error stops the preview without using local speech', async () => {
  const preview = await context.newPage()
  await preview.addInitScript(() => {
    const state = globalThis as any
    state.localCalls = 0
    window.speechSynthesis.speak = () => {
      state.localCalls++
    }
  })
  await preview.route('https://api.elevenlabs.io/v1/**', route =>
    route.fulfill({
      status: 401,
      json: { detail: { status: 'invalid_api_key' } },
    })
  )
  await preview.route('https://api.mistral.ai/v1/audio/speech', route =>
    route.fulfill({ status: 403, json: {} })
  )
  await preview.goto(app + 'settings.html')
  await useCloud(preview, 'eleven', 'revoked-key')
  await preview.locator('#model').selectOption('eleven_v4')
  await preview.waitForTimeout(300)
  await click(preview, 'Play')
  await expect(preview.locator('#key-warning')).toHaveText('Check your ElevenLabs key and its permissions.')
  await expect(preview.locator('#device input')).toBeChecked()
  await useCloud(preview, 'mistral', 'revoked-key')
  await click(preview, 'Play')
  await expect(preview.locator('#mistral-key-warning')).toHaveText(
    'Check your Mistral API key and speech access.'
  )
  await expect(preview.locator('#device input')).toBeChecked()
  expect(await preview.evaluate(() => (globalThis as any).localCalls)).toBe(0)
  await preview.close()
})

async function inject(page: Page) {
  await worker.evaluate(async url => {
    const [tab] = await chrome.tabs.query({ url })
    await chrome.scripting.executeScript({ target: { tabId: tab.id! }, files: ['content.js'] })
  }, page.url())
}

// Read the closed shadow tree through Chromium's accessibility protocol, then
// use real mouse events so trusted-click checks and pointer capture stay active.
async function locate(page: Page, name: string) {
  const client = await context.newCDPSession(page)
  try {
    const { nodes } = await client.send('Accessibility.getFullAXTree')
    // The trigger also displays the selected speed. Target the menu item when open.
    const matches = nodes.filter(n => n.name?.value === name && n.backendDOMNodeId)
    const match = matches.find(n => n.role?.value === 'menuitemradio') ?? matches[0]
    if (!match)
      throw new Error(
        'Missing ' +
          name +
          ': ' +
          nodes
            .map(n => n.name?.value)
            .filter(Boolean)
            .join(' ')
            .slice(-650)
      )
    const { model } = await client.send('DOM.getBoxModel', { backendNodeId: match.backendDOMNodeId })
    return {
      x: (model.border[0] + model.border[4]) / 2,
      y: (model.border[1] + model.border[5]) / 2,
      height: model.border[5] - model.border[1],
      checked: match.properties?.find(p => p.name === 'checked')?.value.value,
      focused: match.properties?.some(p => p.name === 'focused' && p.value.value),
    }
  } finally {
    await client.detach()
  }
}

async function click(page: Page, name: string) {
  const point = await locate(page, name)
  await page.mouse.click(point.x, point.y)
}
const grip = 'Move player with arrow keys. Hold Control for free placement.'

test('release tags compare numeric components and can only link to Cardinal', () => {
  for (const tag of ['v1.4.3', '1.4.3.0', 'v1.3.99', 'v1.5.0-rc.1', 'v9.0.0/../other', 'next', null]) {
    expect(availableUpdate(tag, '1.4.3')).toBeUndefined()
  }
  expect(availableUpdate('v1.10.0', '1.9.9')).toEqual({
    version: '1.10.0',
    url: 'https://github.com/yunidev-uk/cardinal/releases/tag/v1.10.0',
  })
  expect(availableUpdate('1.4.3.1', '1.4.3')?.version).toBe('1.4.3.1')
})

test('daily release check shows a working download link only for a newer packaged release', async ({}, info) => {
  const day = 86400000
  const notice = settings.locator('#update')
  const toolbar = () =>
    worker.evaluate(async () => ({
      path: (globalThis as any).toolbarIcon,
      badge: await chrome.action.getBadgeText({}),
      title: await chrome.action.getTitle({}),
    }))
  const action = await worker.evaluate(() => chrome.runtime.getManifest().action!)
  const normal = { path: action.default_icon, badge: '', title: action.default_title }
  const restart = () =>
    worker.evaluate(async () => {
      const state = globalThis as any
      await Promise.all([state.testStartup(), state.testStartup()])
      return state.releases.calls.length
    })
  const nextDay = (body: object | null) =>
    worker.evaluate(
      async ({ body, day }) => {
        const state = globalThis as any
        state.releases.body = body
        await chrome.storage.local.set({ releaseCheckedAt: Date.now() - day })
        await Promise.all([state.testStartup(), state.testStartup()])
        return state.releases.calls.length
      },
      { body, day }
    )
  const release = {
    tag_name: 'v9.10.0',
    html_url: 'https://example.test/untrusted',
    assets: [{ name: 'cardinal-9.10.0.zip', state: 'uploaded' }],
  }
  expect(await restart()).toBe(1)
  const first = await worker.evaluate(async () => ({
    calls: (globalThis as any).releases.calls,
    checked: (await chrome.storage.local.get<any>('releaseCheckedAt')).releaseCheckedAt,
    alarm: await chrome.alarms.get('cardinal-release'),
  }))
  expect(first.calls).toEqual([
    {
      url: 'https://api.github.com/repos/yunidev-uk/cardinal/releases/latest',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    },
  ])
  expect(first.alarm?.scheduledTime).toBe(first.checked + day)
  await expect(notice).toBeHidden()
  expect(await toolbar()).toEqual(normal)
  expect(await nextDay({ ...release, prerelease: true })).toBe(2)
  expect(await toolbar()).toEqual(normal)
  expect(await nextDay({ ...release, draft: true })).toBe(3)
  expect(await toolbar()).toEqual(normal)
  expect(await nextDay({ ...release, assets: [] })).toBe(4)
  expect(await toolbar()).toEqual(normal)

  // Deliver an actual alarm, then verify both surfaces without reloading settings.
  await worker.evaluate(
    async ({ release, day }) => {
      ;(globalThis as any).releases.body = release
      await chrome.storage.local.set({ releaseCheckedAt: Date.now() - day })
      await chrome.alarms.create('cardinal-release', { when: Date.now() + 50 })
    },
    { release, day }
  )
  const url = 'https://github.com/yunidev-uk/cardinal/releases/tag/v9.10.0'
  await expect(notice).toBeVisible()
  await expect(notice).toHaveAttribute('href', url)
  await expect(notice).toHaveAttribute('rel', 'noopener noreferrer')
  const path = Object.fromEntries(
    Object.keys(action.default_icon!).map(n => [n, 'cardinal-update-' + n + '.png'])
  )
  const available = {
    path,
    badge: '',
    title: 'Cardinal 9.10.0 available · Open the player for the download link',
  }
  await expect.poll(toolbar).toEqual(available)
  await settings.screenshot({ path: info.outputPath('update-settings.png') })
  await settings.setViewportSize({ width: 360, height: 800 })
  expect(await settings.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
  await settings.setViewportSize({ width: 1366, height: 880 })
  const page = await context.newPage()
  await page.route('https://article.test/**', route =>
    route.fulfill({ contentType: 'text/html', body: fixture })
  )
  await page.goto('https://article.test/update')
  await inject(page)
  await page.waitForTimeout(250)
  await page.screenshot({ path: info.outputPath('update-player.png') })
  await context.route('https://github.com/**', route =>
    route.fulfill({ contentType: 'text/html', body: 'Release' })
  )
  const opened = context.waitForEvent('page')
  await click(page, 'Cardinal 9.10.0 available Download')
  const tab = await opened
  await expect(tab).toHaveURL(url)
  await tab.close()
  await context.unroute('https://github.com/**')
  await page.close()
  expect(await restart()).toBe(5)
  expect(await nextDay(null)).toBe(6)
  await worker.evaluate(
    async day => chrome.storage.local.set({ releaseCheckedAt: Date.now() - day + 60000 }),
    day
  )
  expect(await restart()).toBe(6)
  await expect(notice).toBeVisible()
  expect(await toolbar()).toEqual(available)
  expect(await nextDay({ tag_name: 'v1.0.0', assets: [{ name: 'cardinal.zip', state: 'uploaded' }] })).toBe(7)
  await expect(notice).toBeHidden()
  expect(await toolbar()).toEqual(normal)
})

test('update icons have a square badge and a white arrow at every toolbar scale', async () => {
  for (const size of [16, 20, 24, 32, 48, 128]) {
    const data = await settings.evaluate(async size => {
      const img = new Image()
      img.src = 'cardinal-update-' + size + '.png'
      await img.decode()
      const ctx = new OffscreenCanvas(img.width, img.height).getContext('2d')!
      ctx.drawImage(img, 0, 0)
      return [...ctx.getImageData(0, 0, img.width, img.height).data]
    }, size)
    expect(data.length).toBe(size * size * 4)
    const center = Math.floor((size * 12.5) / 16)
    const pixel = (x: number, y: number) => (y * size + x) * 4
    // Sum partial alpha at the edges, including half-pixel edges at 150% scaling.
    let width = 0,
      height = 0
    for (let i = size / 2; i < size; i++) {
      width += data[pixel(i, center) + 3] / 255
      height += data[pixel(center, i) + 3] / 255
    }
    expect(width).toBeCloseTo((size * 7) / 16, 1)
    expect(height).toBeCloseTo(width, 1)
    const arrow = pixel(center, center)
    expect(data.slice(arrow, arrow + 4)).toEqual([255, 255, 255, 255])
  }
})

test('speed menu shows six choices, supports keys and stays clear of the player', async ({}, info) => {
  const page = await context.newPage()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(app + 'settings.html')
  await page.waitForSelector('.stage > div')
  await click(page, 'Playback speed: 1.00×')
  expect((await locate(page, '1.00×')).focused).toBe(true)
  const panel = await locate(page, 'Cardinal audio player')
  const speeds = ['0.75×', '1.00×', '1.25×', '1.50×', '1.75×', '2.00×']
  const choices = await Promise.all(speeds.map(speed => locate(page, speed)))
  expect(choices.filter(c => c.checked === 'true')).toEqual([choices[1]])
  expect(choices[0].y).toBeGreaterThan(0)
  expect(choices.at(-1)!.y).toBeLessThan(panel.y - panel.height / 2)
  await page.screenshot({ path: info.outputPath('speeds.png') })
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await locate(page, 'Playback speed: 1.25×')
  await expect(locate(page, '0.75×')).rejects.toThrow('Missing')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Escape')
  await locate(page, 'Playback speed: 1.25×')
  await expect(locate(page, '0.75×')).rejects.toThrow('Missing')
  await click(page, 'Playback speed: 1.25×')
  await click(page, '1.75×')
  await locate(page, 'Playback speed: 1.75×')
  await click(page, 'Playback speed: 1.75×')
  await page.mouse.click(10, 10)
  await expect(locate(page, '1.00×')).rejects.toThrow('Missing')
  await click(page, 'Playback speed: 1.75×')
  await expect.poll(() => locate(page, '1.75×').then(c => c.checked)).toBe('true')
  await page.keyboard.press('Shift+Tab')
  await expect(locate(page, '1.00×')).rejects.toThrow('Missing')
  await page.route('https://article.test/**', route =>
    route.fulfill({ contentType: 'text/html', body: fixture })
  )
  await page.goto('https://article.test/rates')
  await page.setViewportSize({ width: 390, height: 490 })
  await inject(page)
  await page.waitForTimeout(250)
  await click(page, grip)
  await page.keyboard.press('ArrowUp')
  await page.waitForTimeout(200)
  await click(page, 'Playback speed: 1.00×')
  const top = await locate(page, 'Cardinal audio player')
  await expect.poll(async () => (await locate(page, '0.75×')).y).toBeGreaterThan(top.y + top.height / 2)
  await click(page, '2.00×')
  await expect
    .poll(() => worker.evaluate(async () => (await chrome.storage.local.get<any>('controls')).controls.rate))
    .toBe(2)
  await inject(page)
  await inject(page)
  await expect
    .poll(() =>
      locate(page, 'Playback speed: 2.00×').then(
        () => true,
        () => false
      )
    )
    .toBe(true)
  await page.setViewportSize({ width: 390, height: 250 })
  await click(page, 'Playback speed: 2.00×')
  await expect.poll(async () => (await locate(page, '2.00×')).y).toBeLessThan(240)
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await locate(page, 'Playback speed: 1.00×')
  await click(page, 'Close player')
  await worker.evaluate(() => chrome.storage.local.remove('position'))
  await page.close()
})

const muffin =
  'Morning muffin output met scheduled quality benchmarks across every batch. Uniform crumb density and moisture levels remained within target tolerances.'

test('editable preview plays only on request, tracks the new words and resets', async ({}, info) => {
  const page = await context.newPage()
  const requests: string[] = []
  await page.route('https://api.mistral.ai/v1/audio/speech', route => {
    requests.push(route.request().postDataJSON().input)
    return route.fulfill({ json: { audio_data: tone() } })
  })
  await page.goto(app + 'settings.html')
  await useCloud(page, 'mistral', 'mock-key')
  const sample = page.getByRole('textbox', { name: 'Preview text' })
  const marked = () =>
    page.evaluate(() => Array.from(CSS.highlights.get('cardinal-preview') ?? [])[0]?.toString())
  await expect(sample).toHaveJSProperty('textContent', muffin)
  await expect.poll(marked).toBe('muffin')
  for (const width of [390, 795, 1366]) {
    await page.setViewportSize({ width, height: 880 })
    await expect
      .poll(() =>
        sample.evaluate(
          el =>
            el.scrollHeight <= el.clientHeight + 1 &&
            el.getBoundingClientRect().bottom <
              document.querySelector('.stage > div')!.getBoundingClientRect().top
        )
      )
      .toBe(true)
  }
  await sample.click()
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Backspace')
  await expect(sample).toHaveAttribute('data-empty', '')
  await click(page, 'Play')
  expect(requests).toEqual([])
  await sample.click()
  await page.keyboard.type('Gold and green.')
  await expect(sample).toHaveText('Gold and green.')
  expect(await marked()).toBeUndefined()
  await page.locator('.stage').screenshot({ path: info.outputPath('editing.png') })
  expect(requests).toEqual([])
  await click(page, 'Play')
  await expect.poll(marked).toBe('and')
  expect(requests).toEqual(['Gold and green.'])
  await sample.fill('Fresh words.')
  await expect
    .poll(() =>
      locate(page, 'Play').then(
        () => true,
        () => false
      )
    )
    .toBe(true)
  await click(page, 'Play')
  await expect.poll(() => requests).toEqual(['Gold and green.', 'Fresh words.'])
  await click(page, 'Close player')
  await sample.fill('Closed player edits stay here.')
  await page.getByRole('button', { name: 'Reset preview' }).click()
  await expect(sample).toHaveJSProperty('textContent', muffin)
  await expect.poll(marked).toBe('muffin')
  await click(page, 'Play')
  await expect.poll(() => requests.at(-1)).toBe(muffin)
  await page.close()
})

test('custom voice IDs align with both voice pickers on desktop and narrow screens', async ({}, info) => {
  const page = await context.newPage()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(app + 'settings.html')
  for (const [provider, prefix] of [
    ['eleven', ''],
    ['mistral', 'mistral-'],
  ]) {
    await useCloud(page, provider, 'mock-key')
    const picker = page.locator('#' + prefix + 'voice')
    const id = page.locator('#' + prefix + 'custom')
    await picker.selectOption('')
    await expect(id).toBeFocused()
    await expect(id).toHaveCSS('border-radius', '9px')
    await expect(id).toHaveCSS('border-color', 'rgb(113, 88, 82)')
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: 880 })
      const [field, select] = await id.evaluate(el =>
        [el, el.closest('.field')!.querySelector('select')!].map(node =>
          node.getBoundingClientRect().toJSON()
        )
      )
      expect(field.width).toBe(select.width)
      expect(field.height).toBe(select.height)
      expect(field.x).toBe(select.x)
      expect(field.y - select.y - select.height).toBeCloseTo(10)
      await page
        .locator('#' + provider)
        .screenshot({ path: info.outputPath(provider + '-' + width + '.png') })
    }
    await id.fill('user-voice-123')
    await page.locator('#save').click()
    await expect(page.locator('#status')).toHaveText('Changes saved')
    await page.reload()
    await expect(id).toBeVisible()
    await expect(id).toHaveValue('user-voice-123')
    await picker.selectOption({ index: 0 })
    await expect(id).toBeHidden()
  }
  await page.close()
})

test('Mistral professional presets and paginated workspace voices use streaming Voxtral 3', async () => {
  const page = await context.newPage()
  const tokens: (string | null)[] = []
  const calls: object[] = []
  await page.route('https://api.mistral.ai/v2/audio/voices**', route => {
    const params = new URL(route.request().url()).searchParams
    expect(params.get('type')).toBe('custom')
    expect(route.request().headers().authorization).toBe('Bearer mock-workspace')
    const token = params.get('page_token')
    tokens.push(token)
    return route.fulfill({
      json: token
        ? { data: [{ id: 'workspace-pro', kind: 'pvc', name: 'Narrator' }], next_page_token: null }
        : { data: [{ id: 'workspace-instant', kind: 'ivc', name: 'Agent' }], next_page_token: 'next+page' },
    })
  })
  await page.route('https://api.mistral.ai/v1/audio/speech', route => {
    calls.push(route.request().postDataJSON())
    return route.fulfill({ json: { audio_data: tone() } })
  })
  await page.goto(app + 'settings.html')
  await useCloud(page, 'mistral', 'mock-workspace')
  const voice = page.locator('#mistral-voice')
  await expect(voice.locator('optgroup[label="Professional"] option')).toHaveCount(36)
  await voice.selectOption('voice_3150')
  await click(page, 'Play')
  await expect
    .poll(() => calls[0])
    .toMatchObject({ model: 'voxtral-mini-tts-3-0', stream: true, voice_id: 'voice_3150' })
  await page.locator('#mistral-load').click()
  await expect(voice.locator('optgroup[label="Workspace · Professional"] option')).toHaveText('Narrator')
  expect(tokens).toEqual([null, 'next+page'])
  await expect(voice).toHaveValue('voice_3150')
  await voice.selectOption('workspace-pro')
  await expect(page.locator('#mistral-custom')).toBeHidden()
  await page.locator('#save').click()
  await expect(page.locator('#status')).toHaveText('Changes saved')
  await page.reload()
  await expect(voice).toHaveValue('workspace-pro')
  await expect(voice.locator('option:checked')).toHaveText('Narrator')
  await click(page, 'Play')
  await expect
    .poll(() => calls[1])
    .toMatchObject({ model: 'voxtral-mini-tts-3-0', stream: true, voice_id: 'workspace-pro' })
  await page.close()
})

for (const model of [
  'eleven_v4',
  'eleven_v4_turbo',
  'eleven_v3',
  'eleven_multilingual_v2',
  'eleven_flash_v2_5',
  'voxtral-mini-tts-3-0',
]) {
  test('starts before the final packet for ' + model, async () => {
    const mp3 = (await readFile('tests/stream.mp3')).toString('base64')
    const mistral = model.startsWith('voxtral')
    await worker.evaluate(
      async ({ model, mp3, mistral }) => {
        const state = globalThis as any
        state.streamRequest = undefined
        await chrome.storage.local.set({
          key: 'fake-eleven',
          mistralKey: 'fake-mistral',
          verifiedRevision: model,
          prefs: {
            provider: mistral ? 'mistral' : 'eleven',
            model,
            voice: 'testVoice',
            mistralVoice: 'gb_jane_neutral',
            revision: model,
            follow: false,
          },
        })
        const packet = (text: string) => {
          const characters = Array.from(text)
          const starts = characters.map((_, i) => (2 * i) / characters.length)
          return {
            audio_base64: mp3,
            alignment: {
              characters,
              character_start_times_seconds: starts,
              character_end_times_seconds: starts.map(t => t + 2 / characters.length),
            },
          }
        }
        if (model === 'eleven_v4_turbo') {
          state.WebSocket = class {
            onopen?: () => void
            onmessage?: (e: { data: string }) => void
            constructor(url: string) {
              state.streamRequest = { url, messages: [] }
              setTimeout(() => this.onopen?.(), 0)
            }
            send(message: string) {
              const body = JSON.parse(message)
              state.streamRequest.messages.push(body)
              if (!body.inputs) return
              const input = body.inputs[0].text
              const half = Math.floor(input.length / 2)
              const emit = (data: object) => this.onmessage?.({ data: JSON.stringify(data) })
              emit({ audio: mp3, alignment: packet(input.slice(0, half)).alignment })
              state.releaseStream = () => {
                emit({ audio: mp3, alignment: packet(input.slice(half)).alignment })
                emit({ is_final: true })
              }
            }
            close() {}
          }
          return
        }
        state.fetch = async (url: string, init: RequestInit) => {
          const body = JSON.parse(init.body as string)
          state.streamRequest = { url, body }
          const text = body.text ?? body.inputs?.[0]?.text ?? body.input
          const split = Math.floor(text.length / 2)
          const data = (part: string) =>
            mistral
              ? 'event: speech.audio.delta\r\ndata: ' + JSON.stringify({ audio_data: mp3 }) + '\r\n\r\n'
              : JSON.stringify(packet(part)) + '\n'
          return new Response(
            new ReadableStream({
              start(controller) {
                const encoder = new TextEncoder()
                const first = encoder.encode(data(text.slice(0, split)))
                controller.enqueue(first.slice(0, 110))
                controller.enqueue(first.slice(110))
                state.releaseStream = () => {
                  controller.enqueue(encoder.encode(data(text.slice(split))))
                  if (mistral) controller.enqueue(encoder.encode('event: speech.audio.done\ndata: {}\n\n'))
                  controller.close()
                }
              },
            }),
            { headers: { 'Content-Type': mistral ? 'text/event-stream' : 'application/x-ndjson' } }
          )
        }
      },
      { model, mp3, mistral }
    )
    const page = await context.newPage()
    await page.route('https://article.test/**', route =>
      route.fulfill({ contentType: 'text/html', body: fixture })
    )
    await page.goto('https://article.test/stream')
    await inject(page)
    await page.waitForTimeout(300)
    await click(page, 'Play')
    await expect.poll(() => worker.evaluate(() => !!(globalThis as any).streamRequest)).toBe(true)
    const request = await worker.evaluate(() => (globalThis as any).streamRequest)
    if (model === 'eleven_v4_turbo') {
      expect(request.url).toContain('text-to-dialogue/stream-input')
      expect(request.url).not.toContain('fake-eleven')
      expect(request.messages[0].voices).toEqual(['testVoice'])
    } else if (model === 'eleven_v4' || model === 'eleven_v3') {
      expect(request.url).toContain('text-to-dialogue/stream/with-timestamps')
      expect(request.body.inputs[0].voice_id).toBe('testVoice')
    }
    const word = () =>
      page.evaluate(() =>
        Array.from(CSS.highlights.values())
          .flatMap(mark => Array.from(mark, range => range.toString()))
          .join('')
      )
    await expect.poll(word, { timeout: 3500 }).not.toBe('')
    const first = await word()
    await expect.poll(word, { timeout: 1500 }).not.toBe(first)
    await locate(page, 'Pause')
    await worker.evaluate(() => (globalThis as any).releaseStream())
    await page.waitForTimeout(240)
    await click(page, 'Pause')
    await click(page, 'Play')
    await expect
      .poll(() =>
        locate(page, 'Pause').then(
          () => true,
          () => false
        )
      )
      .toBe(true)
    await click(page, 'Close player')
    await page.close()
  })
}
const fixture = `<!doctype html><html lang="en"><body>
  <nav>Menu</nav><article><h1>Reading across a page</h1>
  <button>Subscribe now</button><div data-testid="ContextWidget"><ul><li>Widget</li></ul></div>
  <div data-testid="paragraph-0">Every <em>sen</em>tence matters. Keep links to <a href="#">the article</a> and omit controls.<span style="display:none">Hidden</span></div>
  <p>This story contains enough text to read. A second sentence finishes the article.</p>
  <div data-testid="follow-topics-section"><h2>Follow topics</h2></div></article>
  <footer>Read Next</footer></body></html>`

test('an in-flight ElevenLabs prefetch plays and seeks by word before its last packet', async () => {
  const mp3 = (await readFile('tests/stream.mp3')).toString('base64')
  const opening = 'Introduction ' + 'first '.repeat(47) + 'ends.'
  const later = 'Beginning ' + 'second '.repeat(38) + 'landing onward ' + 'third '.repeat(45) + 'done.'
  await worker.evaluate(async audio => {
    const state = globalThis as any
    state.calls = []
    await chrome.storage.local.set({
      key: 'mock',
      verifiedRevision: 'partial',
      controls: { rate: 1, volume: 0.2 },
      prefs: {
        provider: 'eleven',
        model: 'eleven_multilingual_v2',
        voice: 'testVoice',
        revision: 'partial',
        follow: false,
        highlight: true,
      },
    })
    state.fetch = async (_url: string, init: RequestInit) => {
      const text: string = JSON.parse(init.body as string).text
      state.calls.push(text)
      return new Response(
        new ReadableStream({
          start(controller) {
            const packet = (input: string) => {
              const characters = Array.from(input)
              const times = characters.map((_, i) => (2 * i) / characters.length)
              controller.enqueue(
                new TextEncoder().encode(
                  JSON.stringify({
                    audio_base64: audio,
                    alignment: {
                      characters,
                      character_start_times_seconds: times,
                      character_end_times_seconds: times.map(t => t + 2 / input.length),
                    },
                  }) + '\n'
                )
              )
            }
            const target = text.indexOf('landing')
            if (target < 0) {
              packet(text)
              controller.close()
              return
            }
            packet(text.slice(0, target))
            state.sendMiddle = () => packet(text.slice(target, target + 30))
            state.sendEnd = () => {
              packet(text.slice(target + 30))
              controller.close()
            }
          },
        })
      )
    }
  }, mp3)
  const page = await context.newPage()
  const body =
    '<html lang="en"><body><article><p>' +
    opening +
    '</p><p>' +
    later.replace('landing', '<em>landing</em>') +
    '</p></article></body></html>'
  await page.route('https://article.test/**', route => route.fulfill({ contentType: 'text/html', body }))
  await page.goto('https://article.test/prefetch')
  await inject(page)
  const word = () =>
    page.evaluate(() =>
      Array.from(CSS.highlights.values())
        .flatMap(mark => Array.from(mark, range => range.toString()))
        .join('')
    )
  const calls = () => worker.evaluate(() => (globalThis as any).calls)
  await click(page, 'Play')
  await expect.poll(calls).toEqual([opening, later])
  await expect.poll(word, { intervals: [40] }).toBe('second')
  await page.locator('em').click()
  await expect.poll(word, { intervals: [40] }).toBe('landing')
  await locate(page, 'Cancel loading')
  await worker.evaluate(() => (globalThis as any).sendMiddle())
  await expect.poll(word, { intervals: [35], timeout: 1600 }).toBe('onward')
  await locate(page, 'Pause')
  expect(await calls()).toEqual([opening, later])
  await worker.evaluate(() => (globalThis as any).sendEnd())
  await click(page, 'Close player')
  await page.close()
})

test('Ctrl-drag releases even when the page interrupts the pointer sequence', async () => {
  const page = await context.newPage()
  await page.route('https://article.test/**', route =>
    route.fulfill({ contentType: 'text/html', body: fixture })
  )
  await page.goto('https://article.test/drag')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await inject(page)
  await page.keyboard.down('Control')
  for (const [index, interrupt] of ['missed-up', 'capture', 'blur', 'no-buttons', 'ordinary'].entries()) {
    const gripAt = await locate(page, grip)
    const target = { x: 365 + 90 * index, y: 233 + 48 * index }
    await page.evaluate(mode => {
      window.addEventListener(
        'pointerdown',
        e => {
          if (mode === 'capture') {
            // A site can take capture even after the grip captured the pointer.
            window.addEventListener('pointermove', () => document.body.setPointerCapture(e.pointerId), {
              once: true,
            })
          }
        },
        { once: true }
      )
      if (mode === 'missed-up' || mode === 'no-buttons') {
        const root = mode === 'missed-up' ? document : window
        root.addEventListener('pointerup', e => e.stopImmediatePropagation(), { capture: true, once: true })
      }
      if (mode === 'no-buttons') {
        window.addEventListener('lostpointercapture', e => e.stopImmediatePropagation(), {
          capture: true,
          once: true,
        })
      }
    }, interrupt)
    await page.mouse.move(gripAt.x, gripAt.y)
    await page.mouse.down()
    await page.mouse.move(target.x, target.y)
    if (interrupt === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    if (interrupt === 'capture' || interrupt === 'blur') await page.mouse.move(target.x + 65, target.y + 60)
    await page.mouse.up()
    // Hover over where the grip was dropped, without another mouse press.
    await page.mouse.move(target.x + 15, target.y)
    await page.mouse.move(target.x + 47, target.y)
    const dropped = await locate(page, grip)
    expect(Math.abs(dropped.x - target.x), interrupt).toBeLessThan(2)
    expect(Math.abs(dropped.y - target.y), interrupt).toBeLessThan(2)
  }
  await page.keyboard.up('Control')
  await click(page, 'Close player')
  await page.close()
})

test('isolated reader uses timestamps, filters UI, seeks, remembers drag position and closes', async ({}, info) => {
  await worker.evaluate(async audio => {
    const state = globalThis as any
    state.calls = []
    const { prefs } = await chrome.storage.local.get<any>('prefs')
    await chrome.storage.local.set({
      key: 'test-key',
      verifiedRevision: 'test',
      prefs: {
        ...prefs,
        provider: 'eleven',
        model: 'eleven_multilingual_v2',
        voice: 'testVoice',
        revision: 'test',
      },
    })
    state.fetch = async (url: string, init: RequestInit) => {
      const { text } = JSON.parse(init.body as string)
      state.calls.push({ text, url, header: new Headers(init.headers).get('xi-api-key') })
      const characters = Array.from(text as string)
      const starts = characters.map((_, i) => (i * 3) / characters.length)
      return new Response(
        JSON.stringify({
          audio_base64: audio,
          alignment: {
            characters,
            character_start_times_seconds: starts,
            character_end_times_seconds: starts.map(n => n + 0.02),
          },
        })
      )
    }
  }, tone())
  const page = await context.newPage()
  await page.route('https://article.test/**', route =>
    route.fulfill({
      contentType: 'text/html',
      body: fixture,
      headers: {
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; media-src blob:",
      },
    })
  )
  await page.goto('https://article.test/story')
  await inject(page)
  await page.waitForTimeout(350)
  await page.screenshot({ path: info.outputPath('reader.png') })
  await click(page, 'Play')
  await page.waitForTimeout(450)
  await page.screenshot({ path: info.outputPath('playing.png') })
  const activeWord = () =>
    page.evaluate(() =>
      Array.from(CSS.highlights.values())
        .flatMap(mark => Array.from(mark, range => range.toString()))
        .join('')
    )
  const firstWord = await activeWord()
  expect(firstWord).toMatch(/\w/)
  const calls = await worker.evaluate(() => (globalThis as any).calls)
  expect(calls).toHaveLength(1)
  expect(calls[0].url).toContain('testVoice/stream/with-timestamps')
  expect(calls[0].header).toBe('test-key')
  expect(calls[0].text).toContain('Every sentence matters.')
  expect(calls[0].text).not.toMatch(/Hidden|Subscribe|Read Next|Follow topics|Widget|Menu/)
  expect(await page.content()).not.toContain('test-key')
  await click(page, 'Pause')
  await click(page, 'Seek')
  await click(page, 'Play')
  await page.waitForTimeout(250)
  expect(await activeWord()).not.toBe(firstWord)
  await click(page, 'Pause')
  expect(await worker.evaluate(() => (globalThis as any).calls.length)).toBe(1)
  await click(page, 'Mute')
  await click(page, 'Unmute')
  const point = await locate(page, grip)
  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  await page.mouse.move(350, 200, { steps: 5 })
  const positions = page.evaluate(
    () =>
      new Promise<number[]>(resolve => {
        const host = document.documentElement.lastElementChild!
        const values: number[] = []
        document.addEventListener(
          'pointerup',
          () => {
            const start = performance.now()
            function record() {
              values.push(host.getBoundingClientRect().left)
              if (performance.now() - start < 600) requestAnimationFrame(record)
              else resolve(values)
            }
            record()
          },
          { once: true, capture: true }
        )
      })
  )
  await page.waitForTimeout(35)
  await page.mouse.up()
  const frames = await positions
  expect(new Set(frames.filter(x => x > 25 && x < 198).map(Math.round)).size).toBeGreaterThan(3)
  expect(Math.min(...frames)).toBeLessThan(24)
  expect(Math.min(...frames)).toBeGreaterThanOrEqual(9)
  expect(frames.at(-1)).toBeCloseTo(24, 1)
  const corner = await locate(page, grip)
  expect(corner.x).toBeCloseTo(175, 0)
  expect(corner.y).toBeLessThan(45)
  await page.mouse.move(corner.x, corner.y)
  await page.keyboard.down('Control')
  await page.mouse.down()
  await page.mouse.move(552, 355, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.up('Control')
  await page.waitForTimeout(200)
  await click(page, 'Close player')
  expect(await activeWord()).toBe('')
  await inject(page)
  await page.waitForTimeout(240)
  const free = await locate(page, grip)
  expect(Math.abs(free.x - 552)).toBeLessThan(2)
  expect(Math.abs(free.y - 355)).toBeLessThan(2)
  await inject(page)
  await expect(locate(page, grip)).rejects.toThrow('Missing')
  await page.close()
})

test('Mistral uses a separate key and decodes the same selection audio when media URLs are blocked', async ({}, info) => {
  await worker.evaluate(
    async audio => {
      const state = globalThis as any
      state.calls = []
      const { prefs } = await chrome.storage.local.get<any>('prefs')
      await chrome.storage.local.set({
        key: 'test-key',
        mistralKey: 'mock-mistral',
        verifiedRevision: 'm-test',
        prefs: {
          ...prefs,
          provider: 'mistral',
          mistralVoice: 'gb_jane_neutral',
          expressiveness: 2,
          revision: 'm-test',
        },
      })
      state.fetch = async (url: string, init: RequestInit) => {
        state.calls.push({
          url,
          params: JSON.parse(init.body as string),
          token: new Headers(init.headers).get('authorization'),
        })
        return new Response(JSON.stringify({ audio_data: audio }))
      }
    },
    (await readFile('tests/stream.mp3')).toString('base64')
  )
  const page = await context.newPage()
  await page.route('https://article.test/**', route =>
    route.fulfill({
      contentType: 'text/html',
      body: fixture,
      headers: { 'Content-Security-Policy': "default-src 'none'; media-src 'none'" },
    })
  )
  await page.goto('https://article.test/strict')
  await page.evaluate(() => {
    const range = document.createRange()
    const node = document.querySelector('p')!.firstChild!
    range.setStart(node, 5)
    range.setEnd(node, 39)
    window.getSelection()!.addRange(range)
  })
  await inject(page)
  await page.waitForTimeout(280)
  await click(page, 'Play')
  await page.waitForTimeout(500)
  await page.screenshot({ path: info.outputPath('mistral.png') })
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('')
  const calls = await worker.evaluate(() => (globalThis as any).calls)
  expect(calls).toHaveLength(1)
  expect(calls[0].url).toBe('https://api.mistral.ai/v1/audio/speech')
  expect(calls[0].token).toBe('Bearer mock-mistral')
  expect(calls[0].params.input).toBe('This story contains enough text to read.'.slice(5, 39))
  expect(calls[0].params.voice_id).toBe('gb_jane_neutral')
  expect(calls[0].params.model).toBe('voxtral-mini-tts-3-0')
  expect(calls[0].params.stream).toBe(true)
  await click(page, 'Pause')
  await click(page, 'Close player')
  await page.close()
})

test('a late ElevenLabs save replaces cached speech in an already focused article', async () => {
  const first = 'OZ0L6eISlOejga3XjDFt',
    second = 'gOupLcAkjEnguROwi4oS'
  await worker.evaluate(
    async ({ first, audio }) => {
      const state = globalThis as any
      state.sentVoices = []
      await chrome.storage.local.set({
        key: 'mock',
        verifiedRevision: 'voice-a',
        prefs: {
          provider: 'eleven',
          model: 'eleven_v4_turbo',
          voice: first,
          revision: 'voice-a',
        },
      })
      state.WebSocket = class {
        onopen?: () => void
        onmessage?: (e: { data: string }) => void
        constructor() {
          setTimeout(() => this.onopen?.(), 0)
        }
        send(data: string) {
          const { voices, inputs } = JSON.parse(data)
          if (voices) state.sentVoices.push(voices[0])
          if (!inputs) return
          state.sentVoices.push(inputs[0].voice_id)
          const characters = Array.from(inputs[0].text)
          const times = characters.map((_, i) => (2 * i) / characters.length)
          this.onmessage?.({
            data: JSON.stringify({
              audio,
              is_final: true,
              alignment: {
                characters,
                character_start_times_seconds: times,
                character_end_times_seconds: times.map(t => t + 0.01),
              },
            }),
          })
        }
        close() {}
      }
    },
    { first, audio: (await readFile('tests/stream.mp3')).toString('base64') }
  )
  const sent = () => worker.evaluate(() => (globalThis as any).sentVoices)
  const options = await context.newPage()
  await options.goto(app + 'settings.html')
  const page = await context.newPage()
  await page.route('https://article.test/**', r => r.fulfill({ contentType: 'text/html', body: fixture }))
  await page.goto('https://article.test/voice')
  await inject(page)
  await expect
    .poll(() =>
      locate(page, 'Play').then(
        () => true,
        () => false
      )
    )
    .toBe(true)
  await click(page, 'Play')
  await expect
    .poll(() =>
      locate(page, 'Pause').then(
        () => true,
        () => false
      )
    )
    .toBe(true)
  await click(page, 'Pause')
  expect(await sent()).toEqual([first, first])
  const word = () =>
    page.evaluate(() =>
      Array.from(CSS.highlights.values())
        .flatMap(mark => Array.from(mark, range => range.toString()))
        .join('')
    )
  await page.locator('em').click()
  await expect.poll(word).toBe('sentence')

  // Return to the article while Save is still verifying the key.
  await options.route('https://api.elevenlabs.io/v2/voices?page_size=1', async route => {
    await page.bringToFront()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.waitForTimeout(100)
    await route.fulfill({ json: { voices: [] } })
  })
  await options.bringToFront()
  await options.locator('#voice').selectOption(second)
  await options.locator('#save').click()
  await expect(options.locator('#status')).toHaveText('Changes saved')
  expect(await word()).toBe('sentence')
  expect(await sent()).toEqual([first, first])
  await click(page, 'Play')
  await expect.poll(sent).toEqual([first, first, second, second])
  await click(page, 'Close player')
  await page.close()
  await options.close()
})

test('word navigation, focus preferences, and the selection-only menu action', async () => {
  const page = await context.newPage()
  await page.route('https://article.test/**', route =>
    route.fulfill({ contentType: 'text/html', body: fixture })
  )
  await page.goto('https://article.test/interaction')
  await worker.evaluate(async audio => {
    const state = globalThis as any
    // This ID must also match the menu restored by Chrome from version 1.3.2.
    await chrome.contextMenus.update('lamplight-narrate', { enabled: true })
    state.calls = []
    await chrome.storage.local.set({
      key: 'mock',
      verifiedRevision: 'interactions',
      prefs: {
        provider: 'eleven',
        model: 'eleven_multilingual_v2',
        voice: 'testVoice',
        revision: 'interactions',
        autoPause: 'off',
        follow: false,
        highlight: true,
      },
    })
    state.fetch = async (_url: string, init: RequestInit) => {
      const { text } = JSON.parse(init.body as string)
      state.calls.push(text)
      const characters = Array.from(text as string)
      const times = characters.map((_, i) => (i * 3) / characters.length)
      return new Response(
        JSON.stringify({
          audio_base64: audio,
          alignment: {
            characters,
            character_start_times_seconds: times,
            character_end_times_seconds: times.map(n => n + 0.01),
          },
        })
      )
    }
  }, tone())
  const word = () =>
    page.evaluate(() =>
      Array.from(CSS.highlights.values())
        .flatMap(mark => Array.from(mark, range => range.toString()))
        .join('')
    )
  const calls = () => worker.evaluate(() => (globalThis as any).calls as string[])
  await inject(page)
  await page.waitForTimeout(300)
  await page.locator('em').click()
  await expect.poll(word).toBe('sentence')
  expect(await calls()).toHaveLength(0)
  await page.getByRole('link').click()
  await page.waitForTimeout(260)
  expect(await word()).toBe('sentence')
  await click(page, 'Play')
  await expect.poll(calls).toHaveLength(1)
  await expect
    .poll(() =>
      locate(page, 'Pause').then(
        () => true,
        () => false
      )
    )
    .toBe(true)
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await page.waitForTimeout(100)
  await locate(page, 'Pause')
  await page.locator('h1').click({ position: { x: 12, y: 15 } })
  await expect.poll(word, { intervals: [30] }).toBe('Reading')
  await expect.poll(word, { intervals: [25] }).toBe('across')
  expect(await calls()).toHaveLength(1)
  await click(page, 'Pause')

  const configurePause = async (mode: string) => {
    await worker.evaluate(async mode => {
      const { prefs } = await chrome.storage.local.get<any>('prefs')
      await chrome.storage.local.set({ prefs: { ...prefs, autoPause: mode } })
    }, mode)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.waitForTimeout(150)
  }
  await configurePause('blur')
  await click(page, 'Play')
  await page.waitForTimeout(100)
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await locate(page, 'Play')
  await configurePause('hidden')
  await click(page, 'Play')
  await page.waitForTimeout(100)
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await locate(page, 'Pause')
  await settings.bringToFront()
  await page.waitForTimeout(200)
  const hidden = await page.evaluate(() => document.hidden)
  await page.bringToFront()
  if (!hidden) {
    // Headless tabs may all remain visible. Dispatch the browser state in
    // the same isolated world that owns the listener.
    await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'https://article.test/interaction*' })
      await chrome.scripting.executeScript({
        target: { tabId: tab.id! },
        func: () => {
          Object.defineProperty(document, 'hidden', { value: true, configurable: true })
          document.dispatchEvent(new Event('visibilitychange'))
          Reflect.deleteProperty(document, 'hidden')
        },
      })
    })
  }
  await locate(page, 'Play')

  const selected = await page.evaluate(() => {
    const r = document.createRange()
    r.selectNodeContents(document.querySelector('p')!)
    const s = window.getSelection()!
    s.removeAllRanges()
    s.addRange(r)
    return s.toString()
  })
  await worker.evaluate(async selectionText => {
    const [tab] = await chrome.tabs.query({ url: 'https://article.test/interaction*' })
    ;(globalThis as any).testMenuAction({ menuItemId: 'lamplight-narrate', selectionText }, tab)
  }, selected)
  await expect.poll(calls).toEqual([expect.any(String), selected])
  await expect.poll(word).not.toBe('')
  await click(page, 'Close player')
  await page.close()
})
