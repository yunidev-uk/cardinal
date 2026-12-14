import type { Article } from './article'
import type { Alignment, Generate } from './chunks'
import { mp3Stream } from './media'
import { clamp, type Preferences, type Controls } from './preferences'
import { splitArticle, wordTimes, indexAt, estimateTimes, appendAlignment, provisionalTimes, type Part } from './timing'

type Sound = { blob: Blob, times: number[] }
export type Progress = {
  current: number, duration: number, playing: boolean, loading: boolean, estimated: boolean
}

export function deviceVoices() {
  return speechSynthesis.getVoices().filter(v => v.localService)
}

export class Playback {
  private parts: Part[]
  private partIndex = 0
  private seconds = 0
  private playing = false
  private loading = false
  private version = 0
  private cache = new Map<number, Promise<Sound>>()
  private measured = new Set<number>()
  private audio?: HTMLAudioElement
  private stream?: ReturnType<typeof mp3Stream>
  private lifetime = new AbortController()
  private decoded?: { context: AudioContext, source: AudioBufferSourceNode, gain: GainNode, at: number, offset: number }
  private utterance?: SpeechSynthesisUtterance
  private timer?: number
  private lastWord = -1
  private cue?: number
  private ended = false

  constructor(
    private article: Article,
    private prefs: Preferences,
    private controls: Controls,
    private generate: Generate,
    private update: (progress: Progress) => void,
    private highlight: (word: number) => void,
    private showError: (message: string) => void
  ) {
    this.parts = splitArticle(article.text, article.words, article.language, prefs.provider !== 'eleven')
    this.report()
  }

  private get part() { return this.parts[this.partIndex] }
  private get duration() { return this.parts.reduce((n, p) => n + p.duration, 0) }

  private report() {
    const elapsed = this.parts.slice(0, this.partIndex).reduce((n, p) => n + p.duration, this.seconds)
    this.update({
      current: elapsed, duration: this.duration, playing: this.playing, loading: this.loading,
      estimated: this.measured.size < this.parts.length
    })
  }
  private word(index: number) {
    if (this.lastWord !== index) {
      this.lastWord = index
      this.highlight(index)
    }
  }

  private detachAudio() {
    clearInterval(this.timer)
    this.stream?.dispose()
    this.stream = undefined
    if (this.audio) {
      this.audio.onended = this.audio.onerror = this.audio.onloadedmetadata = this.audio.ondurationchange = null
      this.audio.pause()
      URL.revokeObjectURL(this.audio.src)
      this.audio.removeAttribute('src')
      this.audio.load()
      this.audio = undefined
    }
  }

  private release() {
    this.version++
    this.loading = this.playing = false
    this.detachAudio()
    if (this.decoded) {
      const { source, context } = this.decoded
      source.onended = null
      source.stop()
      void context.close()
      this.decoded = undefined
    }
    if (this.utterance) {
      this.utterance.onend = this.utterance.onerror = this.utterance.onboundary = this.utterance.onstart = null
      this.utterance = undefined
      speechSynthesis.cancel()
    }
  }

  destroy() {
    this.release()
    this.lifetime.abort()
    this.cache.clear()
    this.word(-1)
  }

  rewind() {
    this.pause()
    this.seek(0)
  }

  pause() {
    if (!this.playing) return
    if (this.audio && !this.loading) this.seconds = this.audio.currentTime
    if (this.decoded) this.seconds = this.decodedTime()
    this.release()
    this.report()
  }

  toggle() {
    if (!this.part) return
    if (this.playing) return this.pause()
    if (this.ended) this.seek(0)
    void this.start()
  }

  setControls(next: Controls) {
    this.controls = next
    if (this.decoded) {
      const state = this.decoded
      state.gain.gain.value = next.volume
      state.offset = this.decodedTime()
      state.at = state.context.currentTime
      state.source.playbackRate.value = next.rate
    } else if (this.audio) {
      this.audio.volume = next.volume
      this.audio.playbackRate = next.rate
    } else if (this.utterance) {
      // System voices only accept speed and volume at utterance start.
      this.release()
      void this.start()
    }
  }

  seek(fraction: number) {
    if (!this.part) return
    const resume = this.playing
    this.release()
    this.cue = undefined
    let target = this.duration * clamp(fraction)
    this.partIndex = 0
    while (this.partIndex < this.parts.length - 1 && target >= this.part.duration) {
      target -= this.part.duration
      this.partIndex++
    }
    this.seconds = target
    this.ended = fraction >= 1
    this.word(this.ended ? -1 : this.part.first + Math.min(this.part.count - 1,
      Math.floor(target / this.part.duration * this.part.count)))
    if (resume && !this.ended) void this.start()
    else this.report()
  }

  seekWord(index: number) {
    const partIndex = this.parts.findIndex(p => index >= p.first && index < p.first + p.count)
    if (partIndex < 0) return
    const resume = this.playing
    this.release()
    this.ended = false
    this.partIndex = partIndex
    // Keep an exact word cue until we have this passage's audio timestamps.
    // A paused click can show an estimate without generating paid audio.
    this.cue = index - this.part.first
    this.seconds = this.part.duration * this.cue / this.part.count
    this.word(index)
    if (resume) void this.start()
    else this.report()
  }

  private next() {
    this.release()
    this.cue = undefined
    if (this.partIndex === this.parts.length - 1) {
      this.seconds = this.part.duration
      this.ended = true
      this.word(-1)
      this.report()
    } else {
      this.seconds = 0
      this.partIndex++
      void this.start()
    }
  }

  private fail(error: unknown) {
    this.release()
    this.report()
    this.showError(error instanceof Error ? error.message : 'Playback failed. Try again.')
  }

  private async start() {
    const id = ++this.version
    this.playing = this.loading = true
    this.showError('')
    this.report()
    try {
      if (this.prefs.provider === 'device') {
        await this.startLocal(id)
      } else {
        // A seek needs the final offsets. A new passage can play immediately
        // where Chromium supports MP3 MediaSource and the page permits it.
        let live = this.seconds === 0 && this.cue === undefined &&
          typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported('audio/mpeg')
        const ready = this.prepare(this.partIndex, (bytes, times) => {
          if (!live || id !== this.version) return
          if (!this.stream) {
            // Buffered JSON responses and non-MP3 codecs can still use the
            // regular media element or the memory decoder.
            if (bytes[0] !== 0xff && bytes[0] !== 0x49) { live = false; return }
            this.startStream(times, id, () => {
              if (!live || id !== this.version) return
              live = false
              if (this.audio && !this.loading) this.seconds = this.audio.currentTime
              this.detachAudio()
              this.loading = true
              this.report()
              // If the failure occurs after generation, the awaiting code
              // below has already returned. Reuse the same cached passage.
              void ready.then(sound => {
                if (id === this.version && !this.audio && !this.decoded) this.playSound(sound, id)
              }, () => {})
            })
          }
          this.stream?.push(bytes)
        })
        const sound = await ready
        if (id !== this.version) return
        if (this.stream) this.stream.end()
        else this.playSound(sound, id)
      }
    } catch (error) {
      if (id === this.version) {
        this.cache.delete(this.partIndex)
        this.fail(error)
      }
    }
  }

  // Keep compressed audio only for the life of this player. Seeking or replaying
  // a generated passage never makes another paid request.
  private prepare(index: number, push?: (bytes: Uint8Array<ArrayBuffer>, times: number[]) => void) {
    const cached = this.cache.get(index)
    if (cached) return cached
    const part = this.parts[index]
    const audio: Uint8Array<ArrayBuffer>[] = []
    const words = this.article.words
    const timed = this.prefs.provider === 'eleven'
    const times = timed ? [] : provisionalTimes(part, words)
    const alignment: Alignment = { characters: [], character_start_times_seconds: [], character_end_times_seconds: [] }
    const task = this.generate(part.text, clip => {
      if (clip.alignment) {
        appendAlignment(alignment, clip.alignment)
        times.splice(0, times.length, ...wordTimes(part, words, alignment, true))
      }
      if (!clip.audio_base64) return
      const bytes = Uint8Array.from(atob(clip.audio_base64), c => c.charCodeAt(0))
      audio.push(bytes)
      push?.(bytes, times)
    }, this.lifetime.signal).then(async () => {
      if (!audio.length) throw new Error('The provider returned no audio.')
      const blob = new Blob(audio, { type: 'audio/mpeg' })
      const final = timed ? wordTimes(part, words, alignment)
        : estimateTimes(part, words, await new OfflineAudioContext(1, 1, 24000).decodeAudioData(await blob.arrayBuffer()))
      times.splice(0, times.length, ...final)
      return { times, blob }
    })
    this.cache.set(index, task)
    return task
  }

  private startStream(times: number[], id: number, fallback: () => void) {
    const stream = this.stream = mp3Stream(fallback)
    const audio = this.audio = stream.audio
    audio.volume = this.controls.volume
    audio.playbackRate = this.controls.rate
    audio.onended = () => this.next()
    audio.ondurationchange = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        this.part.duration = audio.duration
        this.measured.add(this.partIndex)
      }
    }
    audio.play().then(() => {
      if (id === this.version && this.stream === stream) this.track(times, () => audio.currentTime)
    }).catch(() => { if (this.stream === stream) fallback() })
  }

  private playSound(sound: Sound, id: number) {
    const part = this.part
    const audio = this.audio = new Audio()
    audio.volume = this.controls.volume
    audio.onended = () => this.next()
    audio.onerror = () => {
      if (id !== this.version) return
      URL.revokeObjectURL(audio.src)
      this.audio = undefined
      void this.playDecoded(sound, id)
    }
    audio.onloadedmetadata = () => {
      if (id !== this.version) return
      const ratio = clamp(this.seconds / part.duration)
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        part.duration = audio.duration
        this.measured.add(this.partIndex)
      }
      audio.currentTime = this.seconds = this.cue === undefined ? ratio * part.duration : sound.times[this.cue]
      audio.playbackRate = this.controls.rate
      audio.play().then(() => {
        if (id !== this.version) return
        this.track(sound.times, () => audio.currentTime)
      }).catch(() => {
        if (id === this.version) this.fail(new Error('Press Play to resume audio.'))
      })
    }
    audio.src = URL.createObjectURL(sound.blob)
  }

  private track(times: number[], elapsed: () => number) {
    this.cue = undefined
    this.loading = false
    const tick = () => {
      this.seconds = elapsed()
      if (times.length) this.word(this.part.first + indexAt(times, this.seconds))
      this.report()
      const next = this.partIndex + 1
      if (this.measured.has(this.partIndex) && this.seconds > 0.3 && next < this.parts.length && !this.cache.has(next) &&
          (this.part.duration - this.seconds) / this.controls.rate < 12) {
        // Surface a failed prefetch only when reaching that passage.
        this.prepare(next).catch(() => {})
      }
    }
    tick()
    this.timer = window.setInterval(tick, 35)
  }

  // Some pages prohibit blob media elements. Decode this same response in
  // memory instead, without changing the site's policy or re-requesting speech.
  private async playDecoded(sound: Sound, id: number) {
    const context = new AudioContext()
    try {
      const buffer = await context.decodeAudioData(await sound.blob.arrayBuffer())
      if (context.state === 'suspended') await context.resume()
      if (id !== this.version) { await context.close(); return }
      const source = context.createBufferSource(), gain = context.createGain()
      gain.gain.value = this.controls.volume
      source.buffer = buffer
      source.playbackRate.value = this.controls.rate
      source.connect(gain).connect(context.destination)
      const offset = this.cue === undefined ? clamp(this.seconds / this.part.duration) * buffer.duration : sound.times[this.cue]
      this.part.duration = buffer.duration
      this.measured.add(this.partIndex)
      this.decoded = { context, source, gain, at: context.currentTime, offset }
      source.onended = () => this.next()
      source.start(0, offset)
      this.track(sound.times, () => this.decodedTime())
    } catch {
      if (id === this.version) this.fail(new Error('Could not decode audio. Try another voice.'))
      if (context.state !== 'closed') void context.close()
    }
  }

  private decodedTime() {
    const { context, source, at, offset } = this.decoded!
    return Math.min(this.part.duration, offset + (context.currentTime - at) * source.playbackRate.value)
  }

  private async startLocal(id: number) {
    if (!deviceVoices().length) {
      await new Promise<void>(resolve => {
        speechSynthesis.addEventListener('voiceschanged', () => resolve(), { once: true })
        setTimeout(resolve, 750)
      })
    }
    if (id !== this.version) return
    const local = deviceVoices()
    const language = this.article.language.toLowerCase().split('-')[0]
    const voice = this.prefs.device
      ? local.find(v => v.voiceURI === this.prefs.device)
      : local.find(v => v.lang.toLowerCase().split('-')[0] === language) ?? local.find(v => v.default) ?? local[0]
    if (!voice && this.prefs.device) throw new Error('The selected device voice is unavailable. Choose a voice in Settings.')
    if (!voice) throw new Error('No local voice found. Install a system voice or use ElevenLabs.')
    const part = this.part
    const first = this.cue ?? Math.min(part.count - 1, Math.floor(this.seconds * part.count / part.duration))
    const offsets = this.article.words.slice(part.first, part.first + part.count).map(w => w.start - part.offset)
    const offset = first === 0 ? 0 : offsets[first]
    const utterance = this.utterance = new SpeechSynthesisUtterance(part.text.slice(offset))
    utterance.voice = voice
    utterance.lang = voice.lang
    utterance.volume = this.controls.volume
    utterance.rate = this.controls.rate
    let hasWords = false
    let base = first
    let since = 0
    const step = part.duration / part.count
    const tick = () => {
      const passed = (performance.now() - since) / 1000 * utterance.rate
      const elapsed = Math.min(part.duration, base * step + (hasWords ? Math.min(step, passed) : passed))
      this.seconds = elapsed
      if (!hasWords) this.word(part.first + Math.min(part.count - 1, Math.floor(elapsed / step)))
      this.report()
    }
    utterance.onstart = () => {
      this.cue = undefined
      this.loading = false
      since = performance.now()
      tick()
      this.timer = window.setInterval(tick, 60)
    }
    utterance.onboundary = event => {
      if (event.name !== 'word') return
      hasWords = true
      base = indexAt(offsets, offset + event.charIndex)
      since = performance.now()
      this.word(part.first + base)
      tick()
    }
    utterance.onend = () => this.next()
    utterance.onerror = () => this.fail(new Error('Device speech stopped. Try another voice.'))
    speechSynthesis.speak(utterance)
  }
}
