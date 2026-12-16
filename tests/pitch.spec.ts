import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import type { Playback, Progress } from '../src/playback'
import type { defaults } from '../src/preferences'
import type { selectionText } from '../src/article'
import type { playBuffer, stretchSpeech } from '../src/decoded'
import { speeds, readControls } from '../src/preferences'

declare global {
  interface Window {
    reader: {
      Playback: typeof Playback
      defaults: typeof defaults
      selectionText: typeof selectionText
      stretchSpeech: typeof stretchSpeech
      playBuffer: typeof playBuffer
    }
  }
}

let script: string, mp3: string
test.beforeAll(async () => {
  script = (
    await build({
      stdin: {
        contents: `
      export { Playback } from './src/playback'
      export { defaults } from './src/preferences'
      export { selectionText } from './src/article'
      export { stretchSpeech, playBuffer } from './src/decoded'
    `,
        resolveDir: process.cwd(),
      },
      bundle: true,
      write: false,
      format: 'iife',
      globalName: 'reader',
    })
  ).outputFiles[0].text
  mp3 = (await readFile('tests/stream.mp3')).toString('base64')
})

// Measure the actual output. The MP3 fixture is a quiet 440 Hz tone.
for (const blocked of [true, false]) {
  const mode = blocked ? 'Web Audio fallback' : 'streaming and buffered playback'
  test(mode + ' keeps pitch and timing when changing speed', async ({ page }) => {
    if (blocked)
      await page.setContent(`<meta http-equiv="Content-Security-Policy" content="media-src 'none'">`)
    await page.addScriptTag({ content: script })
    const result = await page.evaluate(async audio => {
      const { reader } = window
      let analyser: AnalyserNode | undefined
      function monitor(output: AudioNode) {
        analyser = output.context.createAnalyser()
        analyser.fftSize = 4096
        output.connect(analyser)
      }
      AudioNode.prototype.connect = new Proxy(AudioNode.prototype.connect, {
        apply(connect, node, args) {
          if (args[0] === node.context.destination) monitor(node)
          return Reflect.apply(connect, node, args)
        },
      })
      window.Audio = new Proxy(Audio, {
        construct(target) {
          const element = new target()
          element.preservesPitch = false
          return element
        },
      })
      let calls = 0,
        progress!: Progress,
        error = ''
      const playback = new reader.Playback(
        reader.selectionText('One two three four five six.'),
        { ...reader.defaults, provider: 'mistral' },
        { rate: 0.75, volume: 1 },
        async (_, emit) => {
          calls++
          emit({ audio_base64: audio })
        },
        p => {
          progress = p
        },
        () => {},
        message => {
          error = message
        }
      )
      const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
      async function play() {
        playback.toggle()
        for (let i = 0; i < 100 && progress.loading; i++) await wait(20)
        if (error || progress.loading || !analyser) throw new Error(error || 'No audio output')
      }
      async function measure() {
        if (!analyser) throw new Error('No audio output')
        const start = progress.current,
          at = analyser.context.currentTime
        await wait(300)
        const rate = (progress.current - start) / (analyser.context.currentTime - at)
        const data = new Float32Array(analyser.fftSize)
        analyser.getFloatTimeDomainData(data)
        const crossings = []
        for (let i = 1; i < data.length; i++) if (data[i - 1] < 0 && data[i] >= 0) crossings.push(i)
        const pitch =
          ((crossings.length - 1) * analyser.context.sampleRate) / (crossings.at(-1)! - crossings[0])
        return { rate, pitch }
      }
      try {
        await play()
        const slow = await measure()
        playback.setControls({ rate: 2, volume: 0.6 })
        const fast = await measure()
        playback.pause()
        const paused = progress.current
        await play()
        const resumed = progress.current
        const cached = await measure()
        return { slow, fast, cached, calls, paused, resumed, error }
      } finally {
        playback.destroy()
      }
    }, mp3)
    expect(result.error).toBe('')
    expect(result.calls).toBe(1)
    expect(Math.abs(result.slow.rate - 0.75)).toBeLessThan(0.2)
    expect(Math.abs(result.fast.rate - 2)).toBeLessThan(0.35)
    expect(Math.abs(result.resumed - result.paused)).toBeLessThan(0.12)
    for (const { pitch } of [result.slow, result.fast, result.cached]) {
      expect(Math.abs(pitch - 440)).toBeLessThan(5)
    }
  })
}

test('a stream running dry and the next passage both fade without clicks', async ({ page }) => {
  // AudioWorklet needs a secure origin. Capture every sample on the audio thread
  // so a main-thread scheduling delay can't itself look like a discontinuity.
  await page.route('https://audio.test/', route =>
    route.fulfill({ contentType: 'text/html', body: '<body/>' })
  )
  await page.goto('https://audio.test/')
  await page.addScriptTag({ content: script })
  const result = await page.evaluate(async audio => {
    const { reader } = window
    const context = new AudioContext()
    await context.resume()
    const module = URL.createObjectURL(
      new Blob(
        [
          `
      registerProcessor('samples', class extends AudioWorkletProcessor {
        process(inputs) {
          this.port.postMessage(inputs[0][0] || new Float32Array(128))
          return true
        }
      })
    `,
        ],
        { type: 'text/javascript' }
      )
    )
    await context.audioWorklet.addModule(module)
    URL.revokeObjectURL(module)
    const capture = new AudioWorkletNode(context, 'samples')
    const samples: number[] = []
    capture.port.onmessage = e => samples.push(...e.data)
    capture.connect(context.destination)
    window.AudioContext = new Proxy(AudioContext, { construct: () => context })
    AudioNode.prototype.connect = new Proxy(AudioNode.prototype.connect, {
      apply(connect, node, args) {
        if (args[0] === context.destination) args[0] = capture
        return Reflect.apply(connect, node, args)
      },
    })
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
    const text = 'First ' + 'one '.repeat(68) + 'ends. Second ' + 'two '.repeat(53) + 'ends.'
    let calls = 0,
      progress!: Progress,
      error = ''
    const playback = new reader.Playback(
      reader.selectionText(text),
      { ...reader.defaults, provider: 'eleven' },
      { rate: 1, volume: 1 },
      async (input, emit) => {
        calls++
        const characters = Array.from(input),
          times = characters.map((_, i) => i / characters.length)
        // Frame 39 of the fixture ends near the peak of the tone. Split the
        // MP3 mid-frame and delay the next packet beyond the buffered audio.
        const bytes = atob(audio).slice(0, 8150)
        emit({
          audio_base64: btoa(bytes.slice(0, 3202)),
          alignment: {
            characters,
            character_start_times_seconds: times,
            character_end_times_seconds: times.map(t => t + 0.001),
          },
        })
        if (calls === 1) await wait(650)
        emit({ audio_base64: btoa(bytes.slice(3202)) })
      },
      p => {
        progress = p
      },
      () => {},
      m => {
        error = m
      }
    )
    playback.toggle()
    while (progress.playing) await wait(20)
    await wait(80)
    playback.destroy()
    const peak = samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
    const step = samples.reduce((m, v, i) => Math.max(m, Math.abs(v - (samples[i - 1] ?? 0))), 0)
    const active = samples.filter(v => Math.abs(v) > 0.2 * peak).length / context.sampleRate
    return { calls, error, active, jump: step / peak }
  }, mp3)
  expect(result.error).toBe('')
  expect(result.calls).toBe(2)
  expect(result.active).toBeGreaterThan(1.45)
  expect(result.jump).toBeLessThan(0.15)
})

test('a blocked stream starts one recording at the selected word and reuses it on seek', async ({ page }) => {
  await page.setContent(`<meta http-equiv="Content-Security-Policy" content="media-src 'none'">`)
  await page.addScriptTag({ content: script })
  const result = await page.evaluate(async audio => {
    const { reader } = window
    const offsets: number[] = []
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (when, offset) {
      offsets.push(offset ?? 0)
      start.call(this, when, offset)
    }
    let calls = 0,
      progress!: Progress,
      error = ''
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
    const playback = new reader.Playback(
      reader.selectionText('One two three.'),
      { ...reader.defaults, provider: 'eleven' },
      { rate: 1, volume: 1 },
      async (input, emit) => {
        calls++
        const characters = Array.from(input),
          times = characters.map((_, i) => i / 10)
        emit({
          audio_base64: audio,
          alignment: {
            characters,
            character_start_times_seconds: times,
            character_end_times_seconds: times.map(t => t + 0.01),
          },
        })
        // The site's media policy rejects the live stream before it finishes.
        await wait(100)
      },
      p => {
        progress = p
      },
      () => {},
      m => {
        error = m
      }
    )
    playback.seekWord(2)
    playback.toggle()
    while (progress.loading) await wait(10)
    await wait(50)
    playback.pause()
    playback.seek(0.25)
    playback.toggle()
    while (progress.loading) await wait(10)
    playback.destroy()
    return { offsets, calls, error, duration: progress.duration }
  }, mp3)
  expect(result.error).toBe('')
  expect(result.calls).toBe(1)
  expect(result.offsets).toHaveLength(2)
  expect(result.offsets[0]).toBeCloseTo(0.8, 4)
  expect(result.offsets[1]).toBeCloseTo(result.duration * 0.25, 4)
})

test('a late start in the middle of a passage still fades from the first sample', async ({ page }) => {
  await page.addScriptTag({ content: script })
  const starts = await page.evaluate(rates => {
    const sampleRate = 48000
    return Promise.all(
      rates.map(async rate => {
        const context = new OfflineAudioContext(2, 4800, sampleRate)
        const input = context.createBuffer(2, 24000, sampleRate)
        input.getChannelData(0).fill(1)
        input.getChannelData(1).fill(-1)
        // Simulate samples arriving after the 8 ms gain automation would have
        // finished. A constant signal makes any initial jump easy to measure.
        const createSource = context.createBufferSource.bind(context)
        context.createBufferSource = () => {
          const source = createSource()
          const start = source.start.bind(source)
          source.start = (when = 0, offset) => start(when + 0.02, offset)
          return source
        }
        window.reader.playBuffer(context, input, 0.21357, { rate, volume: 1 }, () => {})
        const output = await context.startRendering()
        const left = output.getChannelData(0),
          right = output.getChannelData(1)
        const step = left.reduce((m, x, i) => Math.max(m, Math.abs(x - (left[i - 1] ?? 0))), 0)
        return {
          rate,
          step,
          first: left[960],
          full: left[1440],
          aligned: left.every((v, i) => v === -right[i]),
        }
      })
    )
  }, speeds)
  for (const { rate, step, first, full, aligned } of starts) {
    expect(first).toBeCloseTo(0, 4)
    expect(step, 'rate ' + rate).toBeLessThan(0.01)
    expect(full).toBeCloseTo(1, 4)
    expect(aligned).toBe(true)
  }
})

test('pause and seek fade a tone even when the audio thread is four blocks ahead', async ({ page }) => {
  await page.addScriptTag({ content: script })
  const results = await page.evaluate(async rates => {
    const sampleRate = 48000
    const results = []
    for (const rate of rates)
      for (const seek of [false, true]) {
        const context = new OfflineAudioContext(1, 9600, sampleRate)
        const tone = () => {
          const buffer = context.createBuffer(1, sampleRate, sampleRate)
          const samples = buffer.getChannelData(0)
          for (let i = 0; i < samples.length; i++) samples[i] = Math.cos((2 * Math.PI * 125 * i) / sampleRate)
          return buffer
        }
        const controls = { rate, volume: 1 }
        const player = window.reader.playBuffer(context, tone(), 0, controls, () => {})
        const cut = context.suspend(4608 / sampleRate)
        const done = context.startRendering()
        await cut
        // Firefox can report a time 512 frames behind the next block to render.
        // An immediate 8 ms fade would already be over at this tone's peak.
        Object.defineProperty(context, 'currentTime', { value: (4608 - 512) / sampleRate })
        const when = player.stop()
        const next = seek && window.reader.playBuffer(context, tone(), 0.16, controls, () => {}, when)
        const position = next && next.time()
        await context.resume()
        const samples = (await done).getChannelData(0)
        const peak = samples.reduce((m, x) => Math.max(m, Math.abs(x)), 0)
        const jump = samples.reduce((m, x, i) => Math.max(m, Math.abs(x - (samples[i - 1] ?? 0))), 0)
        const after = samples.slice(6100).reduce((m, x) => Math.max(m, Math.abs(x)), 0)
        results.push({ rate, seek, position, peak, jump, after })
      }
    return results
  }, speeds)
  for (const { rate, seek, position, peak, jump, after } of results) {
    const label = (seek ? 'seek' : 'pause') + ' at ' + rate
    expect(peak, label).toBeGreaterThan(0.99)
    expect(peak, label).toBeLessThan(1.01)
    expect(jump, label).toBeLessThan(0.035)
    if (seek) {
      expect(position, label).toBeCloseTo(0.16, 6)
      expect(after, label).toBeGreaterThan(0.99)
    } else expect(after, label).toBe(0)
  }
})

test('decoded speech fades at mute, stop, speed changes and the end of a passage', async ({ page }) => {
  await page.addScriptTag({ content: script })
  const steps = await page.evaluate(async () => {
    const sampleRate = 48000
    // Cut a 125 Hz tone at its peak. A hard cut jumps by 1.0 in one
    // sample, while the largest step in the original tone is under 0.017.
    const jumps = []
    for (const action of ['mute', 'stop', 'speed', 'end']) {
      const input = new AudioBuffer({ sampleRate, length: 9600, numberOfChannels: 1 })
      const samples = input.getChannelData(0)
      for (let i = 0; i < samples.length; i++) samples[i] = Math.cos((2 * Math.PI * 125 * i) / sampleRate)
      const context = new OfflineAudioContext(1, 12000, sampleRate)
      const player = window.reader.playBuffer(context, input, 0, { rate: 1, volume: 1 }, () => {})
      const pause = context.suspend(4608 / sampleRate)
      const done = context.startRendering()
      await pause
      const before = player.time()
      if (action === 'mute') player.setControls({ rate: 1, volume: 0 })
      if (action === 'stop') player.stop()
      if (action === 'speed') player.setControls({ rate: 1.5, volume: 1 })
      const shift = player.time() - before
      await context.resume()
      const output = (await done).getChannelData(0)
      const maxStep = output.reduce((m, x, i) => Math.max(m, Math.abs(x - (output[i - 1] ?? 0))), 0)
      jumps.push({
        action,
        shift,
        maxStep,
        peak: Math.max(...output),
        after: Math.max(...output.slice(6000, 8000)),
      })
    }
    return jumps
  })
  for (const { action, shift, maxStep, peak, after } of steps) {
    expect(shift).toBeCloseTo(0, 6)
    expect(peak).toBeGreaterThan(0.99)
    if (action === 'mute' || action === 'stop') expect(after).toBeCloseTo(0, 3)
    else expect(after).toBeGreaterThan(0.95)
    expect(maxStep, action).toBeLessThan(0.025)
  }
})

test('all player speeds preserve a speech-range tone and stereo alignment', async ({ page }) => {
  await page.addScriptTag({ content: script })
  const measurements = await page.evaluate(rates => {
    const sampleRate = 24000
    const input = new AudioBuffer({ sampleRate, length: sampleRate, numberOfChannels: 2 })
    const left = input.getChannelData(0),
      right = input.getChannelData(1)
    for (let i = 0; i < input.length; i++) {
      left[i] = Math.sin((i * 2 * Math.PI * 157) / sampleRate)
      right[i] = -left[i]
    }
    return rates.map(rate => {
      const output = window.reader.stretchSpeech(input, rate)
      const a = output.getChannelData(0),
        b = output.getChannelData(1)
      let cycles = 0
      for (let i = 1; i < a.length; i++) if (a[i - 1] < 0 && a[i] >= 0) cycles++
      return {
        rate,
        duration: output.duration,
        pitch: cycles / output.duration,
        aligned: a.every((v, i) => v === -b[i]),
        original: input === output,
      }
    })
  }, speeds)
  for (const item of measurements) {
    expect(item.duration).toBeCloseTo(1 / item.rate, 4)
    expect(Math.abs(item.pitch - 157)).toBeLessThan(3.1)
    expect(item.aligned).toBe(true)
    expect(item.original).toBe(item.rate === 1)
  }
})

test('old saved speeds use the nearest menu option without changing volume', () => {
  expect(speeds).toEqual([0.75, 1, 1.25, 1.5, 1.75, 2])
  for (const [rate, nearest] of [
    [0.5, 0.75],
    [0.9, 1],
    [1.1, 1],
    [2.5, 2],
    [3, 2],
  ]) {
    expect(readControls({ rate, volume: 0 })).toEqual({ rate: nearest, volume: 0 })
  }
})
