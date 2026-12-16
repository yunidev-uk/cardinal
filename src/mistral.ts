import type { WorkspaceVoice } from './preferences'

// Voxtral TTS 3 accepts both professional (pvc) and older instant (ivc)
// voices on the same streaming endpoint. Presets use their public slugs.
export const professionalVoices = [
  ['voice_3150', 'James · English (US)'],
  ['voice_447', 'Margaret · English (US)'],
  ['voice_485', 'Rob · English (US)'],
  ['voice_478', 'Sheila · English (US)'],
  ['voice_1788', 'David · English (UK)'],
  ['voice_591', 'Fred · English (UK)'],
  ['voice_590', 'Harriet · English (UK)'],
  ['voice_3147', 'Howard · English (UK)'],
  ['voice_3149', 'Hugo · English (UK)'],
  ['voice_1787', 'Mary · English (UK)'],
  ['voice_1786', 'Sky · English (UK)'],
  ['voice_479', 'Maryam · Arabic'],
  ['voice_3143', 'Jordi · Catalan'],
  ['voice_3142', 'Mei · Chinese'],
  ['voice_3145', 'Lotte · Dutch'],
  ['voice_3141', 'Camille · French'],
  ['voice_589', 'Lea · French'],
  ['voice_3137', 'Manon · French'],
  ['voice_592', 'Marie · French'],
  ['voice_481', 'Heidi · German'],
  ['voice_3139', 'Ananya · Hindi'],
  ['voice_3153', 'Himanshu · Hindi'],
  ['voice_3146', 'Olivia · Hungarian'],
  ['voice_482', 'Lorenzo · Italian'],
  ['voice_3133', 'Haruto · Japanese'],
  ['voice_3135', 'Jin · Korean'],
  ['voice_3136', 'Sung · Korean'],
  ['voice_3134', 'Lars · Norwegian'],
  ['voice_3154', 'Leon · Polish'],
  ['voice_480', 'Gabriela · Portuguese'],
  ['voice_3155', 'Irina · Romanian'],
  ['voice_3132', 'Tatiana · Russian'],
  ['voice_483', 'Elena · Spanish'],
  ['voice_3138', 'Oran · Turkish'],
  ['voice_3140', 'Taras · Ukrainian'],
  ['voice_3144', 'Huong · Vietnamese'],
]
export const classicVoices = [
  ['gb_jane_neutral', 'Jane · English (UK)'],
  ['gb_oliver_neutral', 'Oliver · English (UK)'],
  ['en_paul_neutral', 'Paul · English (US)'],
]

export async function listWorkspaceVoices(key: string) {
  const voices: WorkspaceVoice[] = []
  const params = new URLSearchParams({ type: 'custom', page_size: '100' })
  const signal = AbortSignal.timeout(20000)
  do {
    const response = await fetch('https://api.mistral.ai/v2/audio/voices?' + params, {
      headers: { Authorization: 'Bearer ' + key },
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal,
    }).catch(() => {
      throw new Error('Could not reach Mistral. Try again.')
    })
    if ([401, 403].includes(response.status)) throw new Error('Check your Mistral key and voice access.')
    if (!response.ok) throw new Error('Could not load Mistral voices (' + response.status + ').')
    const page = await response.json()
    for (const voice of page.data) {
      voices.push({ id: voice.id, name: voice.name, professional: voice.kind === 'pvc' })
    }
    if (!page.next_page_token) break
    params.set('page_token', page.next_page_token)
  } while (voices.length < 1000)
  return voices.sort((a, b) => a.name.localeCompare(b.name))
}
