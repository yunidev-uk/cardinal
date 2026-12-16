import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { Builder } from 'selenium-webdriver'
import firefox from 'selenium-webdriver/firefox.js'

const id = 'cardinal@yunidev.uk'
const releases = 'https://github.com/yunidev-uk/cardinal/releases'
const feedURL = releases + '/latest/download/firefox-updates.json'

test(
  'Firefox downloads and installs the signed update and retains settings',
  { timeout: 120000 },
  async t => {
    const { version } = JSON.parse(await readFile('package.json', 'utf8'))
    const name = 'cardinal-firefox-' + version + '.xpi'
    const xpi = await readFile(name)
    const feed = JSON.parse(await readFile('firefox-updates.json', 'utf8'))
    const [update] = feed.addons[id].updates
    assert.equal(update.version, version)
    assert.equal(update.update_link, releases + '/download/v' + version + '/' + name)
    assert.equal(update.update_hash, 'sha256:' + createHash('sha256').update(xpi).digest('hex'))

    let url = feedURL
    if (process.env.FIREFOX_LIVE_UPDATE !== '1') {
      // Serve the same bytes and hash locally before the release is public.
      const server = createServer((req, res) => {
        if (req.url === '/firefox-updates.json') {
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(feed))
        } else if (req.url === '/' + name) {
          res.writeHead(200, { 'Content-Type': 'application/x-xpinstall' }).end(xpi)
        } else res.writeHead(404).end()
      })
      await new Promise(done => server.listen(0, '127.0.0.1', done))
      t.after(() => server.close())
      const base = 'http://127.0.0.1:' + server.address().port
      update.update_link = base + '/' + name
      url = base + '/firefox-updates.json'
    }

    // The signed 1.5.0 baseline predates update_url. Point only this disposable
    // profile's fallback check at the feed. Keep Firefox signature checks on.
    const service = new firefox.ServiceBuilder().setEnvironment({
      ...process.env,
      MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1',
    })
    const options = new firefox.Options()
      .addArguments('-headless', '--allow-system-access')
      .setPreference('extensions.update.enabled', true)
      .setPreference('extensions.update.autoUpdateDefault', true)
      .setPreference('extensions.update.background.url', url)
    if (process.env.FIREFOX_BINARY) options.setBinary(process.env.FIREFOX_BINARY)
    else options.setBrowserVersion('stable')
    const driver = await new Builder()
      .forBrowser('firefox')
      .setFirefoxService(service)
      .setFirefoxOptions(options)
      .build()
    t.after(() => driver.quit())
    t.diagnostic('Firefox ' + (await driver.getCapabilities()).get('browserVersion') + ' using ' + url)
    const run = (fn, ...args) => driver.executeScript(fn, ...args)
    assert.equal(await driver.installAddon(resolve('cardinal-firefox-1.5.0.xpi'), false), id)
    await driver.wait(async () => {
      await driver.switchTo().window((await driver.getAllWindowHandles()).at(-1))
      return (await driver.getTitle()) === 'Settings · Cardinal'
    }, 10000)
    const settings = await driver.getCurrentUrl()
    assert.equal(await run(() => browser.runtime.getManifest().version), '1.5.0')
    await run(() =>
      browser.storage.local.set({ prefs: { color: 'Mint' }, controls: { rate: 1.5, volume: 0.6 } })
    )

    // Trigger Firefox's scheduled job, without directly installing the candidate.
    await driver.switchTo().newWindow('tab')
    await driver.setContext('chrome')
    await run(async () => {
      const { AddonManagerPrivate } = ChromeUtils.importESModule(
        'resource://gre/modules/AddonManager.sys.mjs'
      )
      await AddonManagerPrivate.backgroundUpdateCheck()
    })
    await driver.wait(
      () =>
        run(
          async (id, version) => {
            const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs')
            const addon = await AddonManager.getAddonByID(id)
            return addon?.isActive && addon.version === version
          },
          id,
          version
        ),
      30000,
      'Firefox should install the new version without prompting'
    )
    if (process.env.FIREFOX_LIVE_UPDATE === '1') {
      // Check once more using only the installed add-on's own production URL.
      const result = await run(async id => {
        Services.prefs.clearUserPref('extensions.update.background.url')
        const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs')
        const addon = await AddonManager.getAddonByID(id)
        return new Promise(resolve => {
          let newer = false
          addon.findUpdates(
            {
              onUpdateAvailable() {
                newer = true
              },
              onUpdateFinished(_, status) {
                resolve({ ok: status === AddonManager.UPDATE_STATUS_NO_ERROR, newer })
              },
            },
            AddonManager.UPDATE_WHEN_PERIODIC_UPDATE
          )
        })
      }, id)
      assert.deepEqual(result, { ok: true, newer: false })
    }
    await driver.setContext('content')
    await driver.get(settings)
    const manifest = await run(() => browser.runtime.getManifest())
    assert.equal(manifest.version, version)
    assert.equal(manifest.browser_specific_settings.gecko.update_url, feedURL)
    assert.deepEqual(
      await run(() => browser.storage.local.get(['prefs', 'controls', 'releaseTag', 'releaseCheckedAt'])),
      {
        prefs: { color: 'Mint' },
        controls: { rate: 1.5, volume: 0.6 },
      }
    )
  }
)
