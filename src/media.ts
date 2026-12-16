import type { Controls } from './preferences'

// Six time constants bring a gain change to within 0.25% of its target.
// Audio-clock automation also works when a background tab throttles timers.
export const fadeSeconds = 0.008

// Firefox's audio thread can be several render blocks ahead of currentTime.
// Give it time to receive the fade before it renders the cut.
export const fadeLead = 0.02

export function smoothGain(gain: AudioParam, value: number, at: number) {
  gain.setTargetAtTime(value, at, fadeSeconds / 6)
}

export function mediaOutput(context: AudioContext, audio: HTMLAudioElement, startAt = 0) {
  const source = context.createMediaElementSource(audio)
  const output = context.createGain()
  output.gain.value = 0
  source.connect(output).connect(context.destination)
  audio.preservesPitch = true
  let started = false
  let volume = 0
  let fadeInAt = 0
  let rateTimer: number | undefined
  function fadeOut(when = context.currentTime) {
    output.gain.cancelScheduledValues(when)
    smoothGain(output.gain, 0, when)
  }
  // Fade at the end of the available audio, not at every packet. More
  // buffered data moves the fade forward before it can affect the signal.
  function schedule() {
    if (!started || audio.ended || rateTimer !== undefined) return
    const now = context.currentTime
    const ranges = audio.buffered
    const end = ranges.length ? ranges.end(ranges.length - 1) : audio.duration
    // The media clock can trail the samples reaching Web Audio by a
    // render buffer, particularly with pitch preservation at higher speeds.
    const fadeOutAt = now + (end - audio.currentTime) / audio.playbackRate - 0.018 - fadeSeconds
    const from = Math.max(now, fadeInAt)
    output.gain.cancelScheduledValues(now)
    if (fadeOutAt > from || !Number.isFinite(fadeOutAt)) smoothGain(output.gain, volume, from)
    if (Number.isFinite(fadeOutAt)) smoothGain(output.gain, 0, Math.max(now, fadeOutAt))
  }
  audio.onplaying = () => {
    started = true
    // On a seek or rebuffer, "playing" can precede the first nonzero sample.
    fadeInAt = Math.max(startAt, context.currentTime + (audio.currentTime > 0 ? 0.012 : 0))
    schedule()
  }
  audio.onwaiting = () => {
    started = false
    fadeOut()
  }
  audio.ontimeupdate = audio.onratechange = schedule
  return {
    schedule,
    setControls(controls: Controls) {
      volume = controls.volume
      clearTimeout(rateTimer)
      rateTimer = undefined
      if (!started) {
        audio.defaultPlaybackRate = audio.playbackRate = controls.rate
      } else if (controls.rate !== audio.playbackRate) {
        // A live rate switch can splice unrelated samples in the browser's
        // pitch-correcting decoder. Change speed while the gain is down.
        fadeOut()
        rateTimer = window.setTimeout(() => {
          rateTimer = undefined
          audio.playbackRate = controls.rate
          fadeInAt = context.currentTime + 0.016
          schedule()
        }, 20)
      } else schedule()
    },
    stop() {
      clearTimeout(rateTimer)
      audio.onplaying = audio.onwaiting = audio.ontimeupdate = audio.onratechange = null
      const detach = () => {
        audio.pause()
        source.disconnect()
        output.disconnect()
        URL.revokeObjectURL(audio.src)
        audio.removeAttribute('src')
        audio.load()
      }
      if (!started || audio.ended || audio.error) {
        detach()
        return
      }
      const when = context.currentTime + fadeLead
      fadeOut(when)
      // Allow the audio thread to fade to silence before detaching the element.
      window.setTimeout(detach, fadeLead * 1000 + 20)
      return when
    },
  }
}

// Append MP3 bytes serially. SourceBuffer can be busy when the next network
// chunk arrives, and the final append must finish before endOfStream().
export function mp3Stream(
  audio: HTMLAudioElement,
  offset: number,
  onPlaying: () => void,
  onFailure: () => void,
  onBuffered: () => void
) {
  const media = new MediaSource()
  const queue: Uint8Array<ArrayBuffer>[] = []
  let buffer: SourceBuffer | undefined
  let complete = false,
    disposed = false,
    started = false

  // Seeking too early clamps currentTime to the available MP3 data. Never
  // start at zero while waiting for a requested word further into the stream.
  function playWhenReady() {
    if (disposed || started) return
    if (offset > 0) {
      const ranges = audio.buffered
      if (!ranges.length || ranges.end(ranges.length - 1) <= offset) {
        if (media.readyState === 'ended') onFailure()
        return
      }
      if (!audio.readyState) return
      audio.currentTime = offset
    }
    started = true
    audio.play().then(
      () => {
        if (!disposed) onPlaying()
      },
      () => {
        if (!disposed) onFailure()
      }
    )
  }

  function pump() {
    if (disposed || !buffer || buffer.updating || media.readyState !== 'open') return
    try {
      const next = queue.shift()
      if (next) buffer.appendBuffer(next)
      else if (complete) media.endOfStream()
    } catch {
      onFailure()
    }
  }
  media.onsourceopen = () => {
    if (disposed || buffer) return
    try {
      buffer = media.addSourceBuffer('audio/mpeg')
      buffer.onupdateend = () => {
        onBuffered()
        playWhenReady()
        pump()
      }
      buffer.onerror = onFailure
      pump()
    } catch {
      onFailure()
    }
  }
  audio.onerror = onFailure
  audio.preload = 'auto'
  audio.onloadedmetadata = media.onsourceended = playWhenReady
  audio.src = URL.createObjectURL(media)
  if (!offset) playWhenReady()
  return {
    push(bytes: Uint8Array<ArrayBuffer>) {
      queue.push(bytes)
      pump()
    },
    end() {
      complete = true
      pump()
    },
    dispose() {
      disposed = true
      media.onsourceopen = media.onsourceended = null
      if (buffer) buffer.onupdateend = buffer.onerror = null
      queue.length = 0
    },
  }
}
