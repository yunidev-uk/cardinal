import { synthesize } from './eleven'
import { AccessDenied, cloudConsent } from './provider'
import { jsonEvents, type Emit } from './chunks'
import type { Preferences, Saved } from './preferences'

export async function generateSpeech(
  text: string,
  prefs: Preferences,
  secrets: Pick<Saved, 'key' | 'mistralKey'>,
  emit: Emit,
  cancel: AbortSignal
) {
  await cloudConsent('contains', true)
  cancel.throwIfAborted()
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(60000)])
  if (prefs.provider === 'eleven') return synthesize(text, prefs, secrets.key ?? '', emit, signal)
  if (prefs.provider !== 'mistral' || !secrets.mistralKey)
    throw new Error('Enter your Mistral API key in Settings.')
  if (!/^[\w-]{3,100}$/.test(prefs.mistralVoice)) throw new Error('Enter a valid Mistral voice ID.')
  let response: Response
  try {
    response = await fetch('https://api.mistral.ai/v1/audio/speech', {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + secrets.mistralKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'voxtral-mini-tts-3-0',
        voice_id: prefs.mistralVoice,
        input: text,
        response_format: 'mp3',
        stream: true,
        expressiveness: prefs.expressiveness,
      }),
      signal,
    })
  } catch {
    throw new Error('Could not reach Mistral. Check your connection and try again.')
  }
  if ([401, 403].includes(response.status))
    throw new AccessDenied('Check your Mistral API key and speech access.')
  if (response.status === 429) throw new Error('Mistral rate limit reached. Wait a moment and try again.')
  if (!response.ok)
    throw new Error('Mistral could not generate speech (' + response.status + '). Check the voice ID.')
  let audio = false,
    done = false
  for await (const { event, data } of jsonEvents(response)) {
    if (event === 'speech.audio.done') {
      done = true
      break
    }
    if (data.error || event === 'error') throw new Error('Mistral interrupted the speech stream.')
    const chunk = data.audio_data ?? data.data?.audio_data
    if (!chunk) continue
    audio = true
    emit({ audio_base64: chunk })
  }
  if (!audio) throw new Error('Mistral returned no audio. Try another voice.')
  if (!done && response.headers.get('content-type')?.includes('text/event-stream')) {
    throw new Error('Mistral stopped sending audio before the passage finished.')
  }
}
