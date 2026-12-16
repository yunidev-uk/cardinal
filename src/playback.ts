import type { Article } from './article'
import type { Alignment, Generate } from './chunks'
import { mediaOutput, mp3Stream } from './media'
import { playBuffer } from './decoded'
import { clamp, type Preferences, type Controls } from './preferences'
import {
  splitArticle,
  wordTimes,
  indexAt,
  estimateTimes,
  appendAlignment,
  provisionalTimes,
  type Part,
} from './timing'

type Sound = { blob: Blob; times: number[] }
type PendingSound = { audio: Uint8Array<ArrayBuffer>[]; times: number[]; notify?: () => void }
export type Progress = {
  current: number
  duration: number
  playing: boolean
  loading: boolean
  estimated: boolean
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
  private pending = new Map<number, PendingSound>()
  private measured = new Set<number>()
  private audio?: HTMLAudioElement
  private output?: ReturnType<typeof mediaOutput>
  private context?: AudioContext
  // A fast seek can finish decoding before the outgoing audio starts fading.
  private fadeAt = 0
  private closeTimer?: number
  private stream?: ReturnType<typeof mp3Stream>
  private lifetime = new AbortController()
  private decoded?: ReturnType<typeof playBuffer>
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

  private get part() {
    return this.parts[this.partIndex]
  }
  private get duration() {
    return this.parts.reduce((n, p) => n + p.duration, 0)
  }

  private report() {
    const elapsed = this.parts.slice(0, this.partIndex).reduce((n, p) => n + p.duration, this.seconds)
    this.update({
      current: elapsed,
      duration: this.duration,
      playing: this.playing,
      loading: this.loading,
      estimated: this.measured.size < this.parts.length,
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
    const pending = this.pending.get(this.partIndex)
    if (pending) pending.notify = undefined
    this.stream?.dispose()
    this.stream = undefined
    if (this.audio) {
      this.audio.onended =
        this.audio.onerror =
        this.audio.onloadedmetadata =
        this.audio.ondurationchange =
          null
      this.fadeAt = this.output?.stop() ?? this.fadeAt
      this.output = undefined
      this.audio = undefined
    }
  }

  private release() {
    this.version++
    this.loading = this.playing = false
    this.detachAudio()
    if (this.decoded) this.fadeAt = this.decoded.stop()
    this.decoded = undefined
    // Keep the output device open across adjacent passages and seeks.
    if (this.context) {
      clearTimeout(this.closeTimer)
      this.closeTimer = window.setTimeout(() => {
        if (this.playing) return
        void this.context?.close()
        this.context = undefined
        this.fadeAt = 0
      }, 50)
    }
    if (this.utterance) {
      this.utterance.onend =
        this.utterance.onerror =
        this.utterance.onboundary =
        this.utterance.onstart =
          null
      this.utterance = undefined
      speechSynthesis.cancel()
    }
  }

  destroy() {
    this.release()
    this.lifetime.abort()
    this.pending.clear()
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
    if (this.decoded) this.seconds = this.decoded.time()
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
      this.decoded.setControls(next)
    } else if (this.output) {
      this.output.setControls(next)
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
    this.word(
      this.ended
        ? -1
        : this.part.first +
            Math.min(this.part.count - 1, Math.floor((target / this.part.duration) * this.part.count))
    )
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
    this.seconds = (this.part.duration * this.cue) / this.part.count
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
        const ready = this.prepare(this.partIndex)
        const pending = this.pending.get(this.partIndex)
        let sound: Sound | undefined
        if (pending)
          this.listenToStream(pending, id, () => {
            // A late stream failure needs the finished recording. For an
            // earlier failure, the await below already starts it exactly once.
            if (sound) this.playSound(sound, id)
          })
        sound = await ready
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

  // Attach to a new request or a prefetch already in progress. Each listener
  // replays the available bytes once, then follows the same request live.
  private listenToStream(pending: PendingSound, id: number, onFallback: () => void) {
    if (typeof MediaSource === 'undefined' || !MediaSource.isTypeSupported('audio/mpeg')) return
    const cue = this.cue
    // Slider offsets need the final duration. Only ElevenLabs sends exact
    // word offsets before the complete audio has arrived.
    if (cue === undefined ? this.seconds !== 0 : this.prefs.provider !== 'eleven') return
    const { audio, times } = pending
    let sent = 0
    const fallback = () => {
      if (id !== this.version || !this.stream) return
      if (this.audio && !this.loading) this.seconds = this.audio.currentTime
      this.detachAudio()
      this.loading = true
      this.report()
      onFallback()
    }
    pending.notify = () => {
      if (id !== this.version || !audio.length) return
      if (!this.stream) {
        if (audio[0][0] !== 0xff && audio[0][0] !== 0x49) return
        const offset = cue === undefined ? 0 : times[cue]
        if (!Number.isFinite(offset)) return
        this.startStream(times, offset, fallback)
      }
      while (this.stream && sent < audio.length) this.stream.push(audio[sent++])
    }
    pending.notify()
  }

  // Keep compressed audio only for the life of this player. Seeking or replaying
  // a generated passage never makes another paid request.
  private prepare(index: number) {
    const cached = this.cache.get(index)
    if (cached) return cached
    const part = this.parts[index]
    const audio: Uint8Array<ArrayBuffer>[] = []
    const words = this.article.words
    const timed = this.prefs.provider === 'eleven'
    const times = timed ? [] : provisionalTimes(part, words)
    const pending: PendingSound = { audio, times }
    this.pending.set(index, pending)
    const alignment: Alignment = {
      characters: [],
      character_start_times_seconds: [],
      character_end_times_seconds: [],
    }
    const task = this.generate(
      part.text,
      clip => {
        if (clip.alignment) {
          appendAlignment(alignment, clip.alignment)
          times.splice(0, times.length, ...wordTimes(part, words, alignment, true))
        }
        if (clip.audio_base64) audio.push(Uint8Array.from(atob(clip.audio_base64), c => c.charCodeAt(0)))
        pending.notify?.()
      },
      this.lifetime.signal
    )
      .then(async () => {
        if (!audio.length) throw new Error('The provider returned no audio.')
        const blob = new Blob(audio, { type: 'audio/mpeg' })
        const final = timed
          ? wordTimes(part, words, alignment)
          : estimateTimes(
              part,
              words,
              await new OfflineAudioContext(1, 1, 24000).decodeAudioData(await blob.arrayBuffer())
            )
        times.splice(0, times.length, ...final)
        return { times, blob }
      })
      .finally(() => this.pending.delete(index))
    this.cache.set(index, task)
    return task
  }

  private createAudio() {
    const audio = (this.audio = new Audio())
    const context = (this.context ??= new AudioContext())
    if (context.state === 'suspended') void context.resume()
    this.output = mediaOutput(context, audio, this.fadeAt)
    this.output.setControls(this.controls)
    return audio
  }

  private startStream(times: number[], offset: number, fallback: () => void) {
    const audio = this.createAudio()
    this.stream = mp3Stream(
      audio,
      offset,
      () => this.track(times, () => audio.currentTime),
      fallback,
      () => this.output?.schedule()
    )
    audio.onended = () => this.next()
    audio.ondurationchange = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        this.part.duration = audio.duration
        this.measured.add(this.partIndex)
      }
    }
  }

  private playSound(sound: Sound, id: number) {
    // At a seek position the very first sample may be loud. The media
    // element's "playing" event can precede that sample by an entire fade.
    // Decode the completed passage so the ramp starts at the exact sample.
    const position = this.cue === undefined ? this.seconds : sound.times[this.cue]
    if (position > 0) {
      void this.playDecoded(sound, id)
      return
    }
    const part = this.part
    const audio = this.createAudio()
    audio.onended = () => this.next()
    audio.onerror = () => {
      if (id !== this.version) return
      this.detachAudio()
      void this.playDecoded(sound, id)
    }
    audio.onloadedmetadata = () => {
      if (id !== this.version) return
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        part.duration = audio.duration
        this.measured.add(this.partIndex)
      }
      this.seconds = 0
      audio
        .play()
        .then(() => {
          if (id !== this.version) return
          this.track(sound.times, () => audio.currentTime)
        })
        .catch(() => {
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
      if (
        this.measured.has(this.partIndex) &&
        this.seconds > 0.3 &&
        next < this.parts.length &&
        !this.cache.has(next) &&
        (this.part.duration - this.seconds) / this.controls.rate < 12
      ) {
        // Surface a failed prefetch only when reaching that passage.
        this.prepare(next).catch(() => {})
      }
    }
    tick()
    this.timer = window.setInterval(tick, 35)
  }

  // Seeks and pages that block blob media both use the same cached response.
  private async playDecoded(sound: Sound, id: number) {
    const context = (this.context ??= new AudioContext())
    try {
      const buffer = await context.decodeAudioData(await sound.blob.arrayBuffer())
      if (context.state === 'suspended') await context.resume()
      if (id !== this.version) return
      const offset =
        this.cue === undefined
          ? clamp(this.seconds / this.part.duration) * buffer.duration
          : sound.times[this.cue]
      this.part.duration = buffer.duration
      this.measured.add(this.partIndex)
      const decoded = (this.decoded = playBuffer(
        context,
        buffer,
        offset,
        this.controls,
        () => {
          this.decoded = undefined
          this.next()
        },
        this.fadeAt
      ))
      this.track(sound.times, decoded.time)
    } catch {
      if (id === this.version) this.fail(new Error('Could not decode audio. Try another voice.'))
    }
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
      : (local.find(v => v.lang.toLowerCase().split('-')[0] === language) ??
        local.find(v => v.default) ??
        local[0])
    if (!voice && this.prefs.device)
      throw new Error('The selected device voice is unavailable. Choose a voice in Settings.')
    if (!voice)
      throw new Error('No device voice found. Install a system voice or choose a provider in Settings.')
    const part = this.part
    const first =
      this.cue ?? Math.min(part.count - 1, Math.floor((this.seconds * part.count) / part.duration))
    const offsets = this.article.words
      .slice(part.first, part.first + part.count)
      .map(w => w.start - part.offset)
    const offset = first === 0 ? 0 : offsets[first]
    const utterance = (this.utterance = new SpeechSynthesisUtterance(part.text.slice(offset)))
    utterance.voice = voice
    utterance.lang = voice.lang
    utterance.volume = this.controls.volume
    utterance.pitch = 1
    utterance.rate = this.controls.rate
    let hasWords = false
    let base = first
    let since = 0
    const step = part.duration / part.count
    const tick = () => {
      const passed = ((performance.now() - since) / 1000) * utterance.rate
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
