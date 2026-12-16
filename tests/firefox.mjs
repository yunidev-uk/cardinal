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
  const service = new firefox.ServiceBuilder().setEnvironment({
    ...process.env,
    MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1',
  })
  const options = new firefox.Options()
    .addArguments('-headless', '--allow-system-access')
    .setPreference('media.webspeech.synth.test', true)
    .setPreference('media.volume_scale', '0.0')
  if (process.env.FIREFOX_BINARY) options.setBinary(process.env.FIREFOX_BINARY)
  else options.setBrowserVersion('stable')
  const driver = await new Builder()
    .forBrowser('firefox')
    .setFirefoxService(service)
    .setFirefoxOptions(options)
    .build()
  t.after(() => driver.quit())
  t.diagnostic('Firefox ' + (await driver.getCapabilities()).get('browserVersion'))
  const run = (fn, ...args) => driver.executeScript(fn, ...args)
  const wait = (fn, message) => driver.wait(fn, 8000, message, 80)
  const find = css => driver.findElement(By.css(css))
  async function ui(fn, ...args) {
    await driver.setContext('chrome')
    try {
      return await run(fn, ...args)
    } finally {
      await driver.setContext('content')
    }
  }

  // Pass the path so lazy-loaded content scripts remain available after install.
  const signed = process.env.FIREFOX_XPI
  const id = await driver.execute(
    new Command('install addon')
      .setParameter('path', resolve(signed || 'cardinal-firefox.zip'))
      .setParameter('temporary', !signed)
  )
  assert.equal(id, 'cardinal@yunidev.uk')
  await wait(async () => {
    await driver.switchTo().window((await driver.getAllWindowHandles()).at(-1))
    return (
      (await driver.getTitle()) === 'Settings · Cardinal' &&
      (await run(() => document.querySelector('.columns')?.inert === false))
    )
  }, 'First install should open functional settings')
  const settings = await driver.getWindowHandle()
  const widget = id.replace(/[^a-z0-9]/g, '_') + '-browser-action'
  await ui(key => CustomizableUI.addWidgetToArea(key, CustomizableUI.AREA_NAVBAR), widget)
  const toggle = () =>
    ui(key => document.getElementById(key).querySelector('.webextension-browser-action').click(), widget)

  await t.test('device defaults, preview highlight and persisted settings', async () => {
    assert.equal(await find('#device input').isSelected(), true)
    assert.deepEqual(await run(async () => (await browser.permissions.getAll()).data_collection), [])
    assert.equal(await run(() => CSS.highlights.get('cardinal-preview').size), 1)
    await find('#colors [title="Mint"]').click()
    await find('#save').click()
    await wait(async () => (await find('#status').getText()) === 'Changes saved', 'Save settings')
    await driver.navigate().refresh()
    await wait(
      async () => (await find('#colors [title="Mint"]').getAttribute('aria-pressed')) === 'true',
      'Restore color'
    )
  })

  await t.test('Firefox manages updates without a second check or manual download prompt', async () => {
    const manifest = await run(() => browser.runtime.getManifest())
    assert.equal(
      manifest.browser_specific_settings.gecko.update_url,
      'https://github.com/yunidev-uk/cardinal/releases/latest/download/firefox-updates.json'
    )
    assert.ok(!manifest.permissions.includes('alarms'))
    assert.deepEqual(await run(() => browser.storage.local.get(['releaseCheckedAt', 'releaseTag'])), {})
    await run(() => browser.storage.local.set({ releaseTag: 'v9.10.0' }))
    await driver.navigate().refresh()
    await wait(() => run(() => !document.querySelector('.columns').inert), 'Reload settings')
    assert.equal(await find('#update').isDisplayed(), false)
  })

  await driver.switchTo().newWindow('tab')
  const article = await driver.getWindowHandle()
  const url = 'http://127.0.0.1:' + server.address().port + '/'
  await driver.get(url)
  const inSettings = async (fn, ...args) => {
    await driver.switchTo().window(settings)
    try {
      return await run(fn, ...args)
    } finally {
      await driver.switchTo().window(article)
    }
  }
  const highlighted = () =>
    run(() => Array.from(CSS.highlights.values(), h => Array.from(h, r => r.toString())).flat())
  // Ask the extension world for bounds, then use a trusted WebDriver click.
  async function control(selector, execute = inSettings) {
    return execute(
      async (url, selector) => {
        const tab = (await browser.tabs.query({})).find(t => t.url === url)
        const [result] = await browser.scripting.executeScript({
          target: { tabId: tab.id },
          args: [selector],
          func: selector => {
            const el = document.querySelector('html > div').openOrClosedShadowRoot.querySelector(selector)
            const { x, y, width, height } = el.getBoundingClientRect()
            return {
              title: el.title,
              text: el.textContent,
              x: Math.round(x + width / 2),
              y: Math.round(y + height / 2),
            }
          },
        })
        return result.result
      },
      url,
      selector
    )
  }
  async function click(selector) {
    const { x, y } = await control(selector)
    await driver.actions().move({ x, y }).click().perform()
  }

  await t.test('toolbar, click-to-seek, device playback and cleanup under a strict page policy', async () => {
    await toggle()
    await wait(() => run(() => !!document.querySelector('html > div')), 'Show player')
    await find('b').click()
    await wait(async () => (await highlighted())[0] === 'redbird', 'Seek to the clicked word')
    assert.equal(
      await run(() => document.adoptedStyleSheets[0].cssRules[0].style.backgroundColor),
      'rgb(151, 235, 199)'
    )
    await click('#play')
    await wait(async () => (await control('#play')).title === 'Replay', 'Test speech voice finishes')
    await click('#mute')
    assert.equal((await control('#mute')).title, 'Unmute')
    await click('#mute')
    assert.equal((await control('#mute')).title, 'Mute')
    await toggle()
    await wait(
      () =>
        run(
          () =>
            !document.querySelector('html > div') &&
            !CSS.highlights.size &&
            !document.adoptedStyleSheets.length
        ),
      'Clean up player'
    )
  })

  const mp3 = (await readFile('tests/stream.mp3')).toString('base64')
  const voices = () => inSettings(async () => (await browser.runtime.getBackgroundPage()).voices)
  await t.test('cloud consent, selected text and audio', async () => {
    await driver.switchTo().window(settings)
    await run(async audio => {
      window.checks = []
      window.fetch = async url => {
        window.checks.push(url)
        return Response.json({ data: [] })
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
    await wait(
      () =>
        ui(() => {
          const prompt = document.getElementById('addon-webext-permissions-notification')
          return prompt && !prompt.hidden && !prompt.button.disabled
        }),
      'Firefox should prompt for cloud consent'
    )
    assert.deepEqual(await run(() => window.checks), [])
    await ui(() => document.getElementById('addon-webext-permissions-notification').button.click())
    await wait(async () => (await find('#status').getText()) === 'Changes saved', 'Save cloud settings')
    assert.deepEqual(await run(() => window.checks), ['https://api.mistral.ai/v1/models'])
    await driver.switchTo().window(article)
    const selection = await run(() => {
      getSelection().selectAllChildren(document.getElementById('passage'))
      return getSelection().toString()
    })
    await driver.actions().contextClick(find('#passage')).perform()
    await wait(
      () =>
        ui(() => {
          const item = document.querySelector('menuitem[label="Narrate selection"]')
          if (!item) return false
          item.doCommand()
          document.getElementById('contentAreaContextMenu').hidePopup()
          return true
        }),
      'Narrate selection menu'
    )
    await wait(async () => (await highlighted()).length > 0, 'Highlight selected speech')
    assert.deepEqual(await inSettings(async () => (await browser.runtime.getBackgroundPage()).passages), [
      selection,
    ])
    await click('#close')
  })

  await t.test(
    'an unfocused player picks up a new ElevenLabs voice and fades on seek and pause',
    async () => {
      await driver.switchTo().window(settings)
      await run(async audio => {
        window.fetch = async () => Response.json({ voices: [] })
        const bg = await browser.runtime.getBackgroundPage()
        bg.voices = []
        bg.fetch = async (url, options) => {
          if (!url.startsWith('https://api.elevenlabs.io/v1/text-to-dialogue/'))
            throw new Error('Unexpected request')
          const [input] = JSON.parse(options.body).inputs
          bg.voices.push(input.voice_id)
          const characters = Array.from(input.text)
          const times = characters.map((_, i) => (2 * i) / characters.length)
          return new bg.Response(
            JSON.stringify({
              audio_base64: audio,
              alignment: {
                characters,
                character_start_times_seconds: times,
                character_end_times_seconds: times.map(t => t + 0.01),
              },
            })
          )
        }
      }, mp3)
      await find('#eleven input').click()
      await find('#key').sendKeys('test-eleven')
      await find('#model option[value="eleven_v4"]').click()
      const saveVoice = async n => {
        await find('#voice option:nth-child(' + n + ')').click()
        const voice = await find('#voice').getAttribute('value')
        await find('#save').click()
        await wait(async () => (await find('#status').getText()) === 'Changes saved', 'Save ElevenLabs voice')
        assert.equal(await run(async () => (await browser.storage.local.get('prefs')).prefs.voice), voice)
        return voice
      }
      const first = await saveVoice(1)
      await driver.switchTo().window(article)
      await toggle()
      await wait(() => run(() => !!document.querySelector('html > div')), 'Show player')
      await click('#play')
      await wait(async () => (await control('#play')).title === 'Replay', 'Finish cached audio')
      await driver.switchTo().window(settings)
      const second = await saveVoice(2)
      assert.notEqual(first, second)
      await wait(
        async () => (await control('#play', run)).title === 'Play',
        'Reset the player before returning to the article'
      )
      await driver.switchTo().window(article)
      // Measure the signal inside the extension before the test profile mutes
      // the speakers. A moving highlight alone can't detect silent playback.
      const signal = index =>
        inSettings(
          async (url, index) => {
            const tab = (await browser.tabs.query({})).find(t => t.url === url)
            const [result] = await browser.scripting.executeScript({
              target: { tabId: tab.id },
              args: [index],
              func: index => {
                if (!globalThis.probes) {
                  globalThis.probes = []
                  const connect = AudioNode.prototype.connect
                  AudioNode.prototype.connect = function (target, ...args) {
                    if (target === this.context.destination) {
                      const analyser = this.context.createAnalyser()
                      // Include the onset even if the driver samples a few blocks late.
                      analyser.fftSize = 32768
                      globalThis.probes.push(analyser)
                      connect.call(this, analyser)
                    }
                    return connect.call(this, target, ...args)
                  }
                }
                const probe = globalThis.probes[index]
                if (!probe) return null
                const samples = new Float32Array(probe.fftSize)
                probe.getFloatTimeDomainData(samples)
                const peak = samples.reduce((m, x) => Math.max(m, Math.abs(x)), 0)
                if (peak < 0.0008) return null
                const step = samples.reduce(
                  (m, x, i) => (i ? Math.max(m, Math.abs(x - samples[i - 1])) : m),
                  0
                )
                return {
                  jump: step / peak,
                  silent: samples.slice(-128).every(x => Math.abs(x) < 0.001 * peak),
                }
              },
            })
            return result.result
          },
          url,
          index
        )
      assert.equal(await signal(0), null)
      // Select a time before pressing Play, while the new voice has no cached audio.
      await click('#seek')
      await click('#play')
      await wait(async () => (await highlighted()).length > 0, 'Play with the saved voice')
      const output = await wait(() => signal(0), 'The article player should output the test tone')
      assert.ok(output.jump < 0.15, 'Unexpected sample jump after seeking: ' + output.jump)
      // Measure the outgoing tone as well. A clean fade-in on the replacement
      // can otherwise hide a hard cut on the previous playback.
      async function checkFade(index, action) {
        const tail = await wait(async () => {
          const signalAtStop = await signal(index)
          return signalAtStop?.silent && signalAtStop
        }, 'Reach silence on ' + action)
        assert.ok(tail.jump < 0.15, 'Unexpected sample jump on ' + action + ': ' + tail.jump)
      }
      await click('#seek')
      await checkFade(0, 'seek')
      await wait(() => signal(1), 'Play the replacement tone')
      await click('#play')
      await checkFade(1, 'pause')
      assert.equal((await control('#play')).title, 'Play')
      await click('#play')
      const resumed = await wait(() => signal(2), 'Resume the cached tone')
      assert.ok(resumed.jump < 0.15, 'Unexpected sample jump on resume: ' + resumed.jump)
      assert.deepEqual(await voices(), [first, second])
      await click('#close')
    }
  )

  await t.test('revocation blocks the next speech request', async () => {
    const previous = await voices()
    await inSettings(() => browser.permissions.remove({ data_collection: ['websiteContent'] }))
    await toggle()
    await wait(() => run(() => !!document.querySelector('html > div')), 'Reopen player')
    await click('#play')
    await wait(
      async () => (await control('#error')).text.includes('Allow data sharing'),
      'Block cloud speech after revocation'
    )
    assert.deepEqual(await voices(), previous)
  })
})
