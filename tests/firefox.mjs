import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { Builder, By } from 'selenium-webdriver'
import firefox from 'selenium-webdriver/firefox.js'
import { Command } from 'selenium-webdriver/lib/command.js'

const fixture = `<!doctype html><html lang="en"><title>Cardinal fixture</title>
  <article><h1>Cardinal fixture</h1>
    <p>In winter a <b>redbird</b> stays close to the feeders that provide enough food for survival.</p>
    <p id="passage">At dawn the birds call to one another from the treetops.</p>
  </article></html>`

test('Firefox release package', { timeout: 120000 }, async t => {
  const server = createServer((_, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'none'" })
    res.end(fixture)
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())

  // Use native toolbar/menu actions to exercise activeTab without modifying
  // the manifest. Browser UI access is scoped to this disposable test profile.
  const service = new firefox.ServiceBuilder().setEnvironment({ ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' })
  const options = new firefox.Options().addArguments('-headless', '--allow-system-access')
    .setPreference('media.webspeech.synth.test', true)
    .setPreference('media.volume_scale', '0.0')
  if (process.env.FIREFOX_BINARY) options.setBinary(process.env.FIREFOX_BINARY)
  else options.setBrowserVersion('stable')
  const driver = await new Builder().forBrowser('firefox').setFirefoxService(service).setFirefoxOptions(options).build()
  t.after(() => driver.quit())
  t.diagnostic('Firefox ' + (await driver.getCapabilities()).get('browserVersion'))
  const run = (fn, ...args) => driver.executeScript(fn, ...args)
  const wait = (fn, message) => driver.wait(fn, 8000, message, 80)
  const find = css => driver.findElement(By.css(css))
  async function ui(fn, ...args) {
    await driver.setContext('chrome')
    try { return await run(fn, ...args) }
    finally { await driver.setContext('content') }
  }

  // Pass the path so lazy-loaded content scripts remain available after install.
  const signed = process.env.FIREFOX_XPI
  const id = await driver.execute(new Command('install addon')
    .setParameter('path', resolve(signed || 'cardinal-firefox.zip')).setParameter('temporary', !signed))
  assert.equal(id, 'cardinal@yunidev.uk')
  await wait(async () => {
    await driver.switchTo().window((await driver.getAllWindowHandles()).at(-1))
    return await driver.getTitle() === 'Settings · Cardinal' && await run(() => document.querySelector('.columns')?.inert === false)
  }, 'First install should open functional settings')
  const settings = await driver.getWindowHandle()
  const widget = id.replace(/[^a-z0-9]/g, '_') + '-browser-action'
  await ui(key => CustomizableUI.addWidgetToArea(key, CustomizableUI.AREA_NAVBAR), widget)
  const toggle = () => ui(key => document.getElementById(key).querySelector('.webextension-browser-action').click(), widget)

  await t.test('device defaults, preview highlight and persisted settings', async () => {
    assert.equal(await find('#device input').isSelected(), true)
    assert.deepEqual(await run(async () => (await browser.permissions.getAll()).data_collection), [])
    assert.equal(await run(() => CSS.highlights.get('cardinal-preview').size), 1)
    await find('#colors [title="Mint"]').click()
    await find('#save').click()
    await wait(async () => await find('#status').getText() === 'Changes saved', 'Save settings')
    await driver.navigate().refresh()
    await wait(async () => await find('#colors [title="Mint"]').getAttribute('aria-pressed') === 'true', 'Restore color')
    assert.ok(await run(() => browser.alarms.get('cardinal-release')))
  })

  await t.test('update alerts require an uploaded Firefox XPI', async () => {
    async function check(name, expectedTag) {
      await run(async name => {
        const bg = await browser.runtime.getBackgroundPage()
        bg.fetch = async () => bg.Response.json({tag_name: 'v9.10.0', assets: [{ name, state: 'uploaded' }]})
        await browser.storage.local.set({ releaseCheckedAt: 1 })
        browser.alarms.create('cardinal-release', { when: Date.now() + 100 })
      }, name)
      await wait(() => run(async tag => {
        const { releaseTag, releaseCheckedAt } = await browser.storage.local.get(['releaseTag', 'releaseCheckedAt'])
        return releaseCheckedAt > 1 && releaseTag === tag && document.getElementById('update').hidden === !tag
      }, expectedTag), 'Check release for ' + name)
    }
    await check('cardinal-firefox-9.10.0.xpi', 'v9.10.0')
    assert.equal(await find('#update').getAttribute('href'), 'https://github.com/yunidev-uk/cardinal/releases/tag/v9.10.0')
    await check('cardinal-9.10.0.zip', null)
  })

  await driver.switchTo().newWindow('tab')
  const article = await driver.getWindowHandle()
  const url = 'http://127.0.0.1:' + server.address().port + '/'
  await driver.get(url)
  const inSettings = async (fn, ...args) => {
    await driver.switchTo().window(settings)
    try { return await run(fn, ...args) }
    finally { await driver.switchTo().window(article) }
  }
  const highlighted = () => run(() => Array.from(CSS.highlights.values(), h => Array.from(h, r => r.toString())).flat())
  // Ask the extension world for bounds, then use a trusted WebDriver click.
  async function control(selector) {
    return inSettings(async (url, selector) => {
      const tab = (await browser.tabs.query({})).find(t => t.url === url)
      const [result] = await browser.scripting.executeScript({
        target: { tabId: tab.id }, args: [selector],
        func: selector => {
          const el = document.querySelector('html > div').openOrClosedShadowRoot.querySelector(selector)
          const {x, y, width, height} = el.getBoundingClientRect()
          return { title: el.title, text: el.textContent, x: Math.round(x+width/2), y: Math.round(y+height/2) }
        }
      })
      return result.result
    }, url, selector)
  }
  async function click(selector) {
    const {x, y} = await control(selector)
    await driver.actions().move({x, y}).click().perform()
  }

  await t.test('toolbar, click-to-seek, device playback and cleanup under a strict page policy', async () => {
    await toggle()
    await wait(() => run(() => !!document.querySelector('html > div')), 'Show player')
    await find('b').click()
    await wait(async () => (await highlighted())[0] === 'redbird', 'Seek to the clicked word')
    assert.equal(await run(() => document.adoptedStyleSheets[0].cssRules[0].style.backgroundColor), 'rgb(151, 235, 199)')
    await click('#play')
    await wait(async () => (await control('#play')).title === 'Replay', 'Test speech voice finishes')
    await click('#mute')
    assert.equal((await control('#mute')).title, 'Unmute')
    await toggle()
    await wait(() => run(() => !document.querySelector('html > div') && !CSS.highlights.size && !document.adoptedStyleSheets.length), 'Clean up player')
  })

  await t.test('cloud consent, selected text, audio and revocation', async () => {
    await driver.switchTo().window(settings)
    const mp3 = (await readFile('tests/stream.mp3')).toString('base64')
    await run(async audio => {
      window.checks = []
      window.fetch = async url => {
        window.checks.push(url)
        return Response.json({data: []})
      }
      const bg = await browser.runtime.getBackgroundPage()
      bg.passages = []
      bg.fetch = async (url, options) => {
        if (url !== 'https://api.mistral.ai/v1/audio/speech') throw new Error('Unexpected request')
        bg.passages.push(JSON.parse(options.body).input)
        return new bg.Response(JSON.stringify({ audio_data: audio }) + '\n')
      }
    }, mp3)
    await find('#mistral input').click()
    await find('#mistral-key').sendKeys('test-mistral')
    await find('#save').click()
    await wait(() => ui(() => {
      const prompt = document.getElementById('addon-webext-permissions-notification')
      return prompt && !prompt.hidden && !prompt.button.disabled
    }), 'Firefox should prompt for cloud consent')
    assert.deepEqual(await run(() => window.checks), [])
    await ui(() => document.getElementById('addon-webext-permissions-notification').button.click())
    await wait(async () => await find('#status').getText() === 'Changes saved', 'Save cloud settings')
    assert.deepEqual(await run(() => window.checks), ['https://api.mistral.ai/v1/models'])
    await driver.switchTo().window(article)
    const selection = await run(() => {
      getSelection().selectAllChildren(document.getElementById('passage'))
      return getSelection().toString()
    })
    await driver.actions().contextClick(find('#passage')).perform()
    await wait(() => ui(() => {
      const item = document.querySelector('menuitem[label="Narrate selection"]')
      if (!item) return false
      item.doCommand()
      document.getElementById('contentAreaContextMenu').hidePopup()
      return true
    }), 'Narrate selection menu')
    await wait(async () => (await highlighted()).length > 0, 'Highlight selected speech')
    const passages = () => inSettings(async () => (await browser.runtime.getBackgroundPage()).passages)
    assert.deepEqual(await passages(), [selection])
    await click('#close')
    await inSettings(() => browser.permissions.remove({data_collection: ['websiteContent']}))
    await toggle()
    await wait(() => run(() => !!document.querySelector('html > div')), 'Reopen player')
    await click('#play')
    await wait(async () => (await control('#error')).text.includes('Allow data sharing'), 'Block cloud speech after revocation')
    assert.deepEqual(await passages(), [selection])
  })
})
