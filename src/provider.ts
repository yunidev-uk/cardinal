import { defaults, type Preferences, type Saved } from './preferences'

export type Cloud = Exclude<Preferences['provider'], 'device'>
export class AccessDenied extends Error {}

// Firefox only allows prompting in a user gesture. Recheck on each speech
// request because optional data permissions can be revoked in about:addons.
export async function cloudConsent(action: 'request' | 'contains', speech: boolean) {
  if (!FIREFOX) return
  const permissions = {
    permissions: [],
    data_collection: speech ? ['authenticationInfo', 'websiteContent'] : ['authenticationInfo'],
  }
  if (!(await chrome.permissions[action](permissions))) {
    throw new Error('Allow data sharing in Firefox to use cloud voices, or choose Device voices in Settings.')
  }
}

// A response from an old request must not disable a replacement key.
export async function forgetVerification(revision: string) {
  const { prefs } = await chrome.storage.local.get<Saved>('prefs')
  if (revision && revision === prefs?.revision) await chrome.storage.local.set({ verifiedRevision: '' })
}

// Both endpoints require authentication. No sample text, generation or account
// details are needed to check the key.
export async function verifyKey(provider: Cloud, key: string, cancel?: AbortSignal) {
  const eleven = provider === 'eleven'
  const name = eleven ? 'ElevenLabs' : 'Mistral'
  if (!key.trim()) throw new Error('Enter an API key to use ' + name + '.')
  const url = eleven ? 'https://api.elevenlabs.io/v2/voices?page_size=1' : 'https://api.mistral.ai/v1/models'
  const timeout = AbortSignal.timeout(10000)
  let response: Response
  try {
    response = await fetch(url, {
      headers: eleven ? { 'xi-api-key': key } : { Authorization: 'Bearer ' + key },
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: cancel ? AbortSignal.any([cancel, timeout]) : timeout,
    })
  } catch {
    throw new Error('Could not reach ' + name + '. Check your connection and try again.')
  }
  const body = await response.json().catch(() => null)
  if (response.status === 401 || response.status === 403) {
    if (eleven && body?.detail?.status === 'missing_permissions') {
      throw new AccessDenied('Enable Voices read access for this ElevenLabs key to verify it.')
    }
    throw new AccessDenied(name + ' rejected this key. Check the key and its permissions.')
  }
  if (!response.ok || !Array.isArray(eleven ? body?.voices : body?.data)) {
    throw new Error('Could not verify this key with ' + name + '. Try again later.')
  }
}

// Saving a new key or changing providers creates a new revision. A draft can
// retain voice choices but cannot activate a cloud provider.
export function readPreferences(saved: Saved): Preferences {
  const prefs = { ...defaults, ...(saved.prefs ?? saved.draft) }
  const provider = saved.prefs?.provider
  const device = { ...prefs, provider: 'device' as const }
  if (provider !== 'eleven' && provider !== 'mistral') return device
  const key = (provider === 'eleven' ? saved.key : saved.mistralKey)?.trim()
  if (!key || !prefs.revision) return device
  // Keep the existing selection on upgrade. Recheck it on the next explicit save.
  return saved.verifiedRevision === undefined || saved.verifiedRevision === prefs.revision ? prefs : device
}
