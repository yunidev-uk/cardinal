import type { Controls } from './preferences'
import { fadeLead, fadeSeconds, smoothGain } from './media'

// Waveform similarity overlap-add (WSOLA). Move the source window faster
// or slower, but copy each short section at its original sample rate.
export function stretchSpeech(input: AudioBuffer, rate: number) {
  if (rate === 1) return input
  const { sampleRate, numberOfChannels, length } = input
  const output = new AudioBuffer({
    numberOfChannels,
    sampleRate,
    length: Math.max(1, Math.round(length / rate)),
  })
  const hop = Math.max(1, Math.min(Math.round(sampleRate * 0.012), Math.floor(length / 2)))
  const radius = Math.round(sampleRate * 0.008)
  const stride = Math.max(1, Math.round(sampleRate / 6000))
  const fade = Float32Array.from({ length: hop }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * i) / hop))
  const channels = Array.from({ length: numberOfChannels }, (_, i) => ({
    src: input.getChannelData(i),
    dst: output.getChannelData(i),
  }))

  // Match the preceding window's tail, first coarsely, then to the nearest
  // sample. All channels use the same splice to keep stereo in phase.
  function match(out: number, size: number) {
    const target = Math.min(Math.round(out * rate), length - size)
    const left = Math.max(0, target - radius),
      right = Math.min(length - size, target + radius)
    const overlap = Math.min(hop, size)
    let active = channels[0],
      energy = 0
    for (const channel of channels) {
      let sum = 0
      for (let i = 0; i < overlap; i += stride) sum += channel.dst[out + i] ** 2
      if (sum > energy) {
        active = channel
        energy = sum
      }
    }
    if (energy < 1e-12) return target
    const { src, dst } = active
    let best = target,
      score = -Infinity
    function search(from: number, to: number, step: number) {
      for (let pos = from; pos <= to; pos += step) {
        let dot = 0,
          power = energy
        for (let i = 0; i < overlap; i += stride) {
          const a = dst[out + i],
            b = src[pos + i]
          dot += a * b
          power += b * b
        }
        // Prefer a nearby splice for repeating waveforms.
        const similarity = (2 * dot) / power - (0.01 * Math.abs(pos - target)) / radius
        if (similarity > score) {
          score = similarity
          best = pos
        }
      }
    }
    search(left, right, stride)
    search(Math.max(left, best - stride), Math.min(right, best + stride), 1)
    return best
  }

  for (let out = 0; out < output.length; out += hop) {
    const size = Math.min(2 * hop, length, output.length - out)
    const pos = out ? match(out, size) : 0
    const overlap = out ? Math.min(hop, size) : 0
    for (const { src, dst } of channels) {
      for (let i = 0; i < overlap; i++) {
        dst[out + i] += fade[i] * (src[pos + i] - dst[out + i])
      }
      dst.set(src.subarray(pos + overlap, pos + size), out + overlap)
    }
  }
  return output
}

// This buffer belongs to a single playback. Only the compressed recording is
// cached. Window the samples themselves so a late audio thread cannot skip
// the start ramp, even when a seek lands at the peak of a waveform.
function fadeStart(buffer: AudioBuffer, offset: number) {
  const first = Math.floor(offset * buffer.sampleRate)
  const count = Math.min(buffer.length - first, Math.round(fadeSeconds * buffer.sampleRate))
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel)
    for (let i = 0; i < count; i++) {
      samples[first + i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / count)
    }
  }
}

// AudioBufferSourceNode.playbackRate resamples the waveform. Instead, play
// the stretched buffer at 1x and report time in the original recording.
export function playBuffer(
  context: BaseAudioContext,
  original: AudioBuffer,
  offset: number,
  controls: Controls,
  ended: () => void,
  startAt = 0
) {
  const volume = context.createGain()
  volume.gain.value = controls.volume
  volume.connect(context.destination)
  let at: number, rate: number, source: AudioBufferSourceNode, fade: GainNode
  let previousRate = controls.rate

  function time() {
    const elapsed = Math.max(context.currentTime, startAt) - at
    // Until the scheduled crossfade, progress still follows the old source.
    return Math.min(original.duration, offset + elapsed * (elapsed < 0 ? previousRate : rate))
  }
  function stop(when: number) {
    source.onended = null
    // Cancel a pending end fade while preserving an in-progress fade-in.
    // Firefox doesn't implement AudioParam.cancelAndHoldAtTime.
    fade.gain.cancelScheduledValues(when)
    smoothGain(fade.gain, 0, when)
    source.stop(when + fadeSeconds)
    return when
  }
  function start(nextRate: number) {
    const buffer = stretchSpeech(original, nextRate)
    const now = context.currentTime
    const when = source ? now + fadeLead : Math.max(now, startAt)
    const nextFade = context.createGain()
    if (source) {
      // Capture the position after rendering, while the old audio still plays.
      previousRate = rate
      offset = Math.min(original.duration, offset + (when - at) * rate)
      stop(when)
      nextFade.gain.value = 0
      smoothGain(nextFade.gain, 1, when)
    } else {
      // Firefox can take its snapshot as soon as source.buffer is assigned.
      fadeStart(buffer, offset / nextRate)
    }
    at = when
    rate = nextRate
    source = context.createBufferSource()
    source.buffer = buffer
    fade = nextFade
    const remaining = Math.max(0, buffer.duration - offset / rate)
    smoothGain(fade.gain, 0, when + Math.max(remaining / 2, remaining - fadeSeconds))
    source.connect(fade).connect(volume)
    source.onended = ended
    source.start(when, offset / rate)
  }
  start(controls.rate)
  return {
    time,
    setControls(next: Controls) {
      smoothGain(volume.gain, next.volume, context.currentTime)
      if (next.rate !== rate) start(next.rate)
    },
    stop: () => stop(context.currentTime + fadeLead),
  }
}
