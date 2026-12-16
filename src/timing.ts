import type { Alignment } from './chunks'

export type Word = { start: number; end: number }
export type Part = {
  text: string
  offset: number
  first: number
  count: number
  duration: number
}

function segmenter(lang: string, granularity: 'sentence' | 'word') {
  try {
    return new Intl.Segmenter(lang, { granularity })
  } catch {
    return new Intl.Segmenter(undefined, { granularity })
  }
}
export function segmentWords(text: string, lang: string): Word[] {
  const words: Word[] = []
  for (const s of segmenter(lang, 'word').segment(text)) {
    if (s.isWordLike) words.push({ start: s.index, end: s.index + s.segment.length })
  }
  return words
}

// Smaller opening request reduces the delay before playback. Prefer sentence
// boundaries, then word boundaries, without breaking a surrogate pair.
export function splitArticle(text: string, words: Word[], lang: string, short: boolean): Part[] {
  const sentences = Array.from(
    segmenter(lang, 'sentence').segment(text),
    s => s.index + s.segment.trimEnd().length
  )
  const parts: Part[] = []
  let start = 0,
    first = 0,
    boundary = 0
  while (start < text.length && first < words.length) {
    const limit = short ? 235 : parts.length ? 600 : 360
    const stop = Math.min(start + limit, text.length)
    let end = start
    while (boundary < sentences.length && sentences[boundary] <= stop) end = sentences[boundary++]
    if (end <= start) {
      end = stop
      if (stop < text.length && !/\s/u.test(text[stop])) {
        const space = text.slice(start, stop).search(/\s+\S*$/u)
        if (space > 0) end = start + space
      }
    }
    let next = first
    while (next < words.length && words[next].end <= end) next++
    let count = next - first
    const crossing = words[next]
    if (crossing && crossing.start < end) {
      if (crossing.start > start) end = crossing.start
      else count++
    }
    if (/[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) end--
    if (count) {
      parts.push({
        text: text.slice(start, end).trimEnd(),
        offset: start,
        first,
        count,
        duration: count / 2.65,
      })
    }
    first = next
    start = end
    while (start < text.length && /\s/.test(text[start])) start++
  }
  return parts
}

// Raw ElevenLabs alignment corresponds to the input, unlike normalized_alignment
// where e.g. a number may become several spoken words. Expand code points to DOM
// offsets and tolerate collapsed whitespace between paragraphs.
export function wordTimes(part: Part, words: Word[], alignment: Alignment, partial = false): number[] {
  const times: number[] = []
  const chars = alignment.characters
  let i = 0
  for (let j = 0; j < chars.length; j++) {
    for (const char of chars[j]) {
      if (/\s/u.test(char)) continue
      while (i < part.text.length && /\s/u.test(part.text[i])) i++
      if (i >= part.text.length) break
      const width = part.text.codePointAt(i)! > 0xffff ? 2 : 1
      for (let k = 0; k < width; k++) times[i++] = alignment.character_start_times_seconds[j]
    }
  }
  const starts: number[] = []
  for (let j = part.first; j < part.first + part.count; j++) {
    const time = times[Math.max(0, words[j].start - part.offset)]
    if (!Number.isFinite(time)) {
      if (partial) break
      throw new Error('ElevenLabs returned incomplete word timings.')
    }
    starts.push(time)
  }
  return starts
}

export function appendAlignment(target: Alignment, chunk: Alignment) {
  const starts = chunk.character_start_times_seconds
  const ends = chunk.character_end_times_seconds
  if (!chunk.characters.length) return
  if (starts?.length !== chunk.characters.length || ends?.length !== chunk.characters.length) {
    throw new Error('Incomplete ElevenLabs timing data.')
  }
  // Some transports restart each chunk at zero, others continue the clock.
  const previous = target.character_end_times_seconds.at(-1) ?? 0
  const offset = starts[0] + 0.001 < (target.character_start_times_seconds.at(-1) ?? 0) ? previous : 0
  target.characters.push(...chunk.characters)
  target.character_start_times_seconds.push(...starts.map(t => t + offset))
  target.character_end_times_seconds.push(...ends.map(t => t + offset))
}

export function indexAt(values: number[], time: number) {
  let lo = 0,
    hi = values.length
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (values[mid] <= time) lo = mid
    else hi = mid
  }
  return lo
}

// Before the complete recording arrives, use the passage's estimated duration.
function distribute(part: Part, words: Word[], at: (fraction: number) => number) {
  const weights = words.slice(part.first, part.first + part.count).map(w => {
    const length = Math.min(w.end, part.offset + part.text.length) - Math.max(w.start, part.offset)
    return 1.8 + Math.pow(length, 0.85)
  })
  const total = weights.reduce((n, weight) => n + weight, 0)
  let cursor = 0
  return weights.map(weight => {
    const time = at(cursor / total)
    cursor += weight
    return time
  })
}

export function provisionalTimes(part: Part, words: Word[]) {
  return distribute(part, words, fraction => part.duration * fraction)
}

// Voxtral supplies audio without alignment. Distribute word weights over the
// voiced portions of short clips so that pauses do not advance the highlighter.
export function estimateTimes(part: Part, words: Word[], audio: AudioBuffer): number[] {
  const samples = audio.getChannelData(0)
  const frame = Math.round(audio.sampleRate * 0.015)
  const energy: number[] = []
  let peak = 0
  for (let i = 0; i < samples.length; i += frame) {
    let power = 0
    for (let j = i; j < Math.min(samples.length, i + frame); j++) power += samples[j] ** 2
    energy.push(power)
    peak = Math.max(peak, power)
  }
  const voiced: number[] = []
  for (let i = 0; i < energy.length; i++) {
    if (energy[i] >= peak * 0.0007) voiced.push((i * frame) / audio.sampleRate)
  }
  return distribute(
    part,
    words,
    fraction => voiced[Math.floor(voiced.length * fraction)] ?? audio.duration * fraction
  )
}
