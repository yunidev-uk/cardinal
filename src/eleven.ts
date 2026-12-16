import { isDialogue, type Preferences } from './preferences'
import { AccessDenied } from './provider'
import { jsonEvents, type Alignment, type Emit } from './chunks'

const base = 'https://api.elevenlabs.io'
async function api(path: string, key: string, body?: object, signal = AbortSignal.timeout(28000)) {
  if (!key) throw new Error('Enter your ElevenLabs API key in Settings.')
  let response: Response
  try {
    response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'xi-api-key': key, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal,
    })
  } catch {
    throw new Error('Could not reach ElevenLabs. Check your connection and try again.')
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    const status = data?.detail?.status
    if (status === 'quota_exceeded') throw new Error('You’re out of ElevenLabs credits.')
    if (status === 'voice_not_found' || response.status === 404)
      throw new Error('Voice unavailable. Choose a different voice in Settings.')
    if (response.status === 401 || response.status === 403)
      throw new AccessDenied('Check your ElevenLabs key and its permissions.')
    if (response.status === 429) throw new Error('ElevenLabs is busy. Wait a moment and try again.')
    if (status === 'model_not_found' || response.status === 422)
      throw new Error('ElevenLabs rejected this voice or model. Check Settings.')
    throw new Error('ElevenLabs could not process the request (' + response.status + ').')
  }
  return response
}

export async function synthesize(
  text: string,
  prefs: Preferences,
  key: string,
  emit: Emit,
  signal: AbortSignal
) {
  if (!key) throw new Error('Enter your ElevenLabs API key in Settings.')
  if (!/^[\w-]{4,80}$/.test(prefs.voice)) throw new Error('Enter a valid voice ID in Settings.')
  if (prefs.model === 'eleven_v4_turbo') return turbo(text, prefs, key, emit, signal)
  const dialogue = isDialogue(prefs.model)
  const path = dialogue ? '/v1/text-to-dialogue' : '/v1/text-to-speech/' + prefs.voice
  const body = dialogue
    ? { inputs: [{ text, voice_id: prefs.voice }], model_id: prefs.model }
    : {
        text,
        model_id: prefs.model,
        voice_settings: { stability: prefs.stability, similarity_boost: prefs.similarity },
      }
  const response = await api(path + '/stream/with-timestamps?output_format=mp3_44100_128', key, body, signal)
  for await (const { data } of jsonEvents(response)) {
    if (data.error || data.detail) throw new Error('ElevenLabs interrupted the speech stream.')
    if (data.audio_base64 || data.alignment) {
      emit({ audio_base64: data.audio_base64 || '', alignment: data.alignment })
    }
  }
}

// v4 Turbo uses the dialogue WebSocket. The credential stays in the first
// encrypted message and never appears in the handshake URL or page script.
function turbo(text: string, prefs: Preferences, key: string, emit: Emit, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const params = new URLSearchParams({
      model_id: prefs.model,
      output_format: 'mp3_44100_128',
      sync_alignment: 'true',
    })
    const socket = new WebSocket('wss://api.elevenlabs.io/v1/text-to-dialogue/stream-input?' + params)
    const fail = () => finish('Eleven v4 Turbo failed. Check your key, model access and connection.')
    function finish(error?: string | Error) {
      signal.removeEventListener('abort', fail)
      socket.onclose = socket.onmessage = socket.onerror = socket.onopen = null
      socket.close()
      if (error) reject(typeof error === 'string' ? new Error(error) : error)
      else resolve()
    }
    signal.addEventListener('abort', fail, { once: true })
    socket.onopen = () => {
      socket.send(JSON.stringify({ voices: [prefs.voice], xi_api_key: key }))
      socket.send(JSON.stringify({ inputs: [{ text, voice_id: prefs.voice }] }))
      socket.send(JSON.stringify({ close_socket: true }))
    }
    socket.onerror = socket.onclose = fail
    socket.onmessage = e => {
      try {
        const data = JSON.parse(e.data)
        if (['invalid_api_key', 'missing_permissions'].includes(data.detail?.status ?? data.error?.code)) {
          return finish(new AccessDenied('Check your ElevenLabs key and its permissions.'))
        }
        if (data.error || data.detail) return fail()
        if (data.audio || data.alignment) {
          const a = data.alignment
          let alignment: Alignment | undefined
          if (a?.character_start_times_seconds) alignment = a
          else if (a?.chars) {
            const starts: number[] = a.char_start_times_ms ?? a.charStartTimesMs
            const lengths = a.char_durations_ms ?? a.charDurationsMs
            alignment = {
              characters: a.chars,
              character_start_times_seconds: starts.map(v => v / 1000),
              character_end_times_seconds: starts.map((v, i) => (v + lengths[i]) / 1000),
            }
          }
          emit({ audio_base64: data.audio || '', alignment })
        }
        if (data.is_final || data.isFinal) finish()
      } catch {
        fail()
      }
    }
  })
}

export async function listVoices(key: string) {
  const available: [string, string, string][] = []
  let token = ''
  do {
    const params = new URLSearchParams({ page_size: '100' })
    if (token) params.set('next_page_token', token)
    const page = await (await api('/v2/voices?' + params, key)).json()
    for (const voice of page.voices) {
      available.push([voice.voice_id, voice.name, voice.labels?.accent || ''])
    }
    token = page.has_more ? page.next_page_token : ''
  } while (token && available.length < 1000)
  return available
}
