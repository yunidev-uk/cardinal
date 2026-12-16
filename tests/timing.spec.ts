import { test, expect } from '@playwright/test'
import { segmentWords, splitArticle, wordTimes, indexAt, estimateTimes, appendAlignment } from '../src/timing'

test('streamed word timestamps stay on one clock for relative and continuous packets', () => {
  const alignment = {
    characters: ['a', ' '],
    character_start_times_seconds: [0, 0.2],
    character_end_times_seconds: [0.2, 0.3],
  }
  appendAlignment(alignment, {
    characters: ['b', ' '],
    character_start_times_seconds: [0, 0.2],
    character_end_times_seconds: [0.2, 0.3],
  })
  appendAlignment(alignment, {
    characters: ['c'],
    character_start_times_seconds: [0.65],
    character_end_times_seconds: [1],
  })
  const words = segmentWords('a b c', 'en')
  const [part] = splitArticle('a b c', words, 'en', false)
  expect(wordTimes(part, words, alignment)).toEqual([0, 0.3, 0.65])
})

test('both chunk sizes cover a long article in order and preserve word offsets', () => {
  const text = (
    'More than one sentence. Another paragraph begins here.\n\n' +
    'Read this long sentence without losing any words or punctuation '.repeat(34) +
    '🌊 near the end. Żółte światło padało przez okno.\n\n'
  )
    .repeat(6)
    .trim()
  const words = segmentWords(text, 'en')
  for (const short of [true, false]) {
    const parts = splitArticle(text, words, 'en', short)
    let offset = 0
    for (const part of parts) {
      expect(part.first).toBe(offset)
      expect(part.text.length).toBeLessThanOrEqual(short ? 235 : part.first ? 600 : 360)
      expect(part.text).toBe(text.slice(part.offset, part.offset + part.text.length))
      const last = words[part.first + part.count - 1]
      expect(last.end).toBeLessThanOrEqual(part.offset + part.text.length)
      offset += part.count
    }
    expect(offset).toBe(words.length)
    expect(
      parts
        .map(p => p.text)
        .join(' ')
        .replace(/\s+/gu, ' ')
    ).toBe(text.replace(/\s+/gu, ' '))
  }
})

test('raw alignments map Unicode scalar values and repeated whitespace into DOM offsets', () => {
  const text = '🌊 Blue\n\nwater flows.'
  const words = segmentWords(text, 'en')
  const [part] = splitArticle(text, words, 'en', false)
  const characters = Array.from(text.replace('\n\n', ' '))
  const times = wordTimes(part, words, {
    characters,
    character_start_times_seconds: characters.map((_, i) => i / 10),
    character_end_times_seconds: characters.map((_, i) => (i + 1) / 10),
  })
  expect(times).toEqual([0.2, 0.7, 1.3])
  expect(indexAt(times, 0.69)).toBe(0)
  expect(indexAt(times, 0.7)).toBe(1)
  expect(indexAt(times, 2)).toBe(2)
})

test('Voxtral estimates avoid silent pauses', () => {
  const text = 'One two.'
  const words = segmentWords(text, 'en')
  const [part] = splitArticle(text, words, 'en', true)
  const samples = new Float32Array(3000)
  samples.fill(0.5, 0, 750)
  samples.fill(0.5, 2250, 3000)
  const buffer = { sampleRate: 1000, duration: 3, getChannelData: () => samples } as unknown as AudioBuffer
  expect(estimateTimes(part, words, buffer)).toEqual([0, 2.25])
})
