export interface Alignment {
  characters: string[]
  character_start_times_seconds: number[]
  character_end_times_seconds: number[]
}
interface Clip {
  audio_base64: string
  alignment?: Alignment
}
export type Emit = (clip: Clip) => void
export type Generate = (text: string, emit: Emit, signal: AbortSignal) => Promise<void>

// The providers stream JSON lines or SSE events. A network read can end
// anywhere, including in the middle of a character or a base64 payload.
export async function* jsonEvents(response: Response) {
  if (!response.body) throw new Error('Empty speech response.')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let remainder = '',
    event = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      const lines = (remainder + (value ?? '')).split('\n')
      remainder = done ? '' : lines.pop()!
      for (const raw of lines) {
        const line = raw.trim()
        if (!line || line.startsWith(':') || /^(id|retry):/.test(line)) continue
        if (line.startsWith('event:')) {
          event = line.slice(6).trim()
          continue
        }
        const payload = line.startsWith('data:') ? line.slice(5).trim() : line
        if (payload === '[DONE]') return
        let parsed
        try {
          parsed = JSON.parse(payload)
        } catch {
          throw new Error('The speech stream was interrupted. Try again.')
        }
        yield { event: event || parsed.type, data: parsed }
        event = ''
      }
      if (done) return
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export function requestSpeech(revision: string): Generate {
  return (text, emit, signal) =>
    new Promise<void>((resolve, reject) => {
      const port = chrome.runtime.connect({ name: 'cardinal-speech' })
      function finish(error?: Error) {
        signal.removeEventListener('abort', stop)
        port.disconnect()
        if (error) reject(error)
        else resolve()
      }
      function stop() {
        finish(new Error('Playback closed.'))
      }
      signal.addEventListener('abort', stop, { once: true })
      port.onMessage.addListener(message => {
        if (message.error) return finish(new Error(message.error))
        if (message.done) return finish()
        try {
          emit(message.clip)
        } catch {
          finish(new Error('Invalid audio or timing data.'))
        }
      })
      port.onDisconnect.addListener(() => {
        signal.removeEventListener('abort', stop)
        reject(new Error(chrome.runtime.lastError?.message || 'Connection to the reader interrupted.'))
      })
      port.postMessage({ text, revision })
    })
}
