import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import type { Playback, Progress } from '../src/playback'
import type { defaults } from '../src/preferences'
import type { selectionText } from '../src/article'
import type { stretchSpeech } from '../src/decoded'
import { speeds, readControls } from '../src/preferences'

declare global {
  interface Window {
    reader: { Playback:typeof Playback, defaults:typeof defaults, selectionText:typeof selectionText,
      stretchSpeech:typeof stretchSpeech }
  }
}

let script: string, mp3: string
test.beforeAll(async () => {
  script = (await build({
    stdin: { contents: `
      export { Playback } from './src/playback'
      export { defaults } from './src/preferences'
      export { selectionText } from './src/article'
      export { stretchSpeech } from './src/decoded'
    `, resolveDir: process.cwd() },
    bundle:true, write:false, format:'iife', globalName:'reader'
  })).outputFiles[0].text
  mp3 = (await readFile('tests/stream.mp3')).toString('base64')
})

// Measure the actual output. The MP3 fixture is a quiet 440 Hz tone.
for (const blocked of [true,false]) {
  const mode = blocked ? 'Web Audio fallback' : 'streaming and buffered playback'
  test(mode + ' keeps pitch and timing when changing speed', async ({page}) => {
    if (blocked) await page.setContent(`<meta http-equiv="Content-Security-Policy" content="media-src 'none'">`)
    await page.addScriptTag({content:script})
    const result = await page.evaluate(async ({audio,blocked}) => {
      const {reader} = window
      let analyser: AnalyserNode | undefined
      function monitor(output: AudioNode) {
        analyser = output.context.createAnalyser()
        analyser.fftSize = 4096
        output.connect(analyser)
      }
      if (blocked) {
        const createGain = AudioContext.prototype.createGain
        AudioContext.prototype.createGain = function() {
          const gain = createGain.call(this)
          if (analyser?.context !== this) monitor(gain)
          return gain
        }
      } else {
        const context = new AudioContext()
        await context.resume()
        window.Audio = new Proxy(Audio, {
          construct(target) {
            const element = new target()
            element.preservesPitch = false
            const output = context.createMediaElementSource(element)
            monitor(output)
            output.connect(context.destination)
            return element
          }
        })
      }
      let calls = 0, progress!: Progress, error = ''
      const playback = new reader.Playback(reader.selectionText('One two three four five six.'),
        {...reader.defaults, provider:'mistral'}, {rate:0.75,volume:1},
        async (_,emit) => { calls++; emit({audio_base64:audio}) },
        p => { progress = p }, () => {}, message => { error = message })
      const wait = (ms:number) => new Promise(resolve => setTimeout(resolve,ms))
      async function play() {
        playback.toggle()
        for (let i=0;i<100 && progress.loading;i++) await wait(20)
        if (error || progress.loading || !analyser) throw new Error(error || 'No audio output')
      }
      async function measure() {
        if (!analyser) throw new Error('No audio output')
        const start = progress.current, at = analyser.context.currentTime
        await wait(300)
        const rate = (progress.current-start)/(analyser.context.currentTime-at)
        const data = new Float32Array(analyser.fftSize)
        analyser.getFloatTimeDomainData(data)
        const crossings = []
        for (let i=1;i<data.length;i++) if (data[i-1]<0 && data[i]>=0) crossings.push(i)
        const pitch = (crossings.length-1)*analyser.context.sampleRate/(crossings.at(-1)!-crossings[0])
        return {rate, pitch}
      }
      try {
        await play()
        const slow = await measure()
        playback.setControls({rate:2, volume:0.6})
        const fast = await measure()
        playback.pause()
        const paused = progress.current
        await play()
        const resumed = progress.current
        const cached = await measure()
        return {slow,fast,cached,calls,paused,resumed,error}
      } finally { playback.destroy() }
    },{audio:mp3,blocked})
    expect(result.error).toBe('')
    expect(result.calls).toBe(1)
    expect(Math.abs(result.slow.rate-0.75)).toBeLessThan(0.2)
    expect(Math.abs(result.fast.rate-2)).toBeLessThan(0.35)
    expect(Math.abs(result.resumed-result.paused)).toBeLessThan(0.12)
    for (const {pitch} of [result.slow,result.fast,result.cached]) {
      expect(Math.abs(pitch-440)).toBeLessThan(5)
    }
  })
}

test('all player speeds preserve a speech-range tone and stereo alignment', async ({page}) => {
  await page.addScriptTag({content:script})
  const measurements = await page.evaluate(rates => {
    const sampleRate = 24000
    const input = new AudioBuffer({sampleRate, length:sampleRate, numberOfChannels:2})
    const left = input.getChannelData(0), right = input.getChannelData(1)
    for (let i=0;i<input.length;i++) {
      left[i] = Math.sin(i*2*Math.PI*157/sampleRate)
      right[i] = -left[i]
    }
    return rates.map(rate => {
      const output = window.reader.stretchSpeech(input,rate)
      const a = output.getChannelData(0), b = output.getChannelData(1)
      let cycles = 0
      for (let i=1;i<a.length;i++) if (a[i-1]<0 && a[i]>=0) cycles++
      return { rate, duration:output.duration, pitch:cycles/output.duration,
        aligned:a.every((v,i)=>v===-b[i]), original:input===output }
    })
  }, speeds)
  for (const item of measurements) {
    expect(item.duration).toBeCloseTo(1/item.rate,4)
    expect(Math.abs(item.pitch-157)).toBeLessThan(3.1)
    expect(item.aligned).toBe(true)
    expect(item.original).toBe(item.rate === 1)
  }
})

test('old saved speeds use the nearest menu option without changing volume', () => {
  expect(speeds).toEqual([0.75,1,1.25,1.5,1.75,2])
  for (const [rate,nearest] of [[0.5,0.75],[0.9,1],[1.1,1],[2.5,2],[3,2]]) {
    expect(readControls({rate,volume:0})).toEqual({rate:nearest,volume:0})
  }
})
