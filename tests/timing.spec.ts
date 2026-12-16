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

test('a short opening stays separate when the next sentence needs a fresh passage', () => {
  for (const short of [true, false]) {
    const limit = short ? 235 : 360
    const opening = 'Look. Listen!'
    const sentence = 'This ' + 'word '.repeat(limit / 5 - 2) + 'ends.'
    const text = opening + ' ' + sentence + '\n\nNext.'
    const parts = splitArticle(text, segmentWords(text, 'en'), 'en', short)
    expect(parts.map(p => p.text)).toEqual(
      short ? [opening, sentence, 'Next.'] : [opening, sentence + '\n\nNext.']
    )
  }
})

test('an oversized sentence breaks at an early space before a long word', () => {
  const word = 'a'.repeat(235)
  const text = 'Read ' + word + ' aloud.'
  const parts = splitArticle(text, segmentWords(text, 'en'), 'en', true)
  expect(parts.map(p => p.text)).toEqual(['Read', word, 'aloud.'])
})

test('a decorative heading does not use up the shorter opening request', () => {
  const text = '🌊!\n\n' + 'word '.repeat(90) + 'ends.'
  const parts = splitArticle(text, segmentWords(text, 'en'), 'en', false)
  expect(parts[0].text.length).toBeLessThanOrEqual(360)
  expect(parts.map(p => p.count)).toEqual([72, 19])
})

test('a sentence without spaces splits between segmented words', () => {
  const text = '東京'.repeat(140) + '。'
  const words = segmentWords(text, 'ja')
  const parts = splitArticle(text, words, 'ja', true)
  expect(parts.map(p => p.text).join('')).toBe(text)
  expect(parts[0].text.length).toBe(234)
  expect(parts[1].offset).toBe(words[parts[1].first].start)
})

function characterAlignment(text: string) {
  const characters = Array.from(text)
  return {
    characters,
    character_start_times_seconds: characters.map((_, i) => i),
    character_end_times_seconds: characters.map((_, i) => i + 1),
  }
}

test('forced splits preserve every fragment and its timing for a long final word', () => {
  const text = '𐐀'.repeat(320)
  const words = segmentWords(text, 'en')
  const parts = splitArticle(text, words, 'en', true)
  expect(parts.map(p => p.text.length)).toEqual([234, 234, 172])
  expect(parts.map(p => p.text).join('')).toBe(text)
  for (const part of parts) {
    expect(part.first).toBe(0)
    expect(part.count).toBe(1)
    expect(wordTimes(part, words, characterAlignment(part.text))).toEqual([0])
  }
})

test('a continued word shares its last passage with the following words', () => {
  const text = 'x'.repeat(300) + ' and more.'
  const words = segmentWords(text, 'en')
  const parts = splitArticle(text, words, 'en', true)
  expect(parts.map(p => p.text)).toEqual(['x'.repeat(235), 'x'.repeat(65) + ' and more.'])
  expect(parts[1]).toMatchObject({ first: 0, count: 3, offset: 235 })
  expect(wordTimes(parts[1], words, characterAlignment(parts[1].text))).toEqual([0, 66, 70])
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
