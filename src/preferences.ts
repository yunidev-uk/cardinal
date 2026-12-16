export const voices = [
  ['OZ0L6eISlOejga3XjDFt', 'Talia', 'Warm and soft'],
  ['gOupLcAkjEnguROwi4oS', 'Darian', 'Grounded storyteller'],
  ['WQP7cQUF5aAS6Axh5yaa', 'Elara', 'Crisp narration'],
  ['6WwXjDDEMyNmFG95zycZ', 'Eldrin', 'British baritone'],
  ['dvbL7qkNGZY1IqPGZAjM', 'Elowen', 'Upbeat narration'],
  ['8dEUmyPMdDdK91vboYih', 'Sawyer', 'Midnight storyteller'],
]
export const models = [
  ['eleven_v4', 'Eleven v4'],
  ['eleven_v4_turbo', 'Eleven v4 Turbo'],
  ['eleven_v3', 'Eleven v3'],
  ['eleven_multilingual_v2', 'Multilingual v2'],
  ['eleven_flash_v2_5', 'Flash v2.5'],
]
export function isDialogue(model: string) {
  return model === 'eleven_v4' || model === 'eleven_v4_turbo' || model === 'eleven_v3'
}
export const colors = {
  Yellow: '#ffe382',
  Mint: '#97ebc7',
  Sky: '#a2d8ff',
  Lavender: '#c9bdff',
  Rose: '#ffb9cf',
}
export type Color = keyof typeof colors
export type Preferences = {
  provider: 'eleven' | 'device' | 'mistral'
  mistralVoice: string
  expressiveness: number
  voice: string
  model: string
  stability: number
  similarity: number
  device: string
  color: Color
  follow: boolean
  highlight: boolean
  autoPause: 'off' | 'hidden' | 'blur'
  revision: string
}
export const defaults: Preferences = {
  provider: 'device',
  voice: voices[0][0],
  model: 'eleven_v4_turbo',
  mistralVoice: 'gb_jane_neutral',
  expressiveness: 2,
  stability: 0.5,
  similarity: 0.75,
  device: '',
  color: 'Yellow',
  follow: true,
  highlight: true,
  autoPause: 'off',
  revision: '',
}
export const clamp = (n: number, min = 0, max = 1) => Math.min(max, Math.max(min, n))
const initialControls = { rate: 1, volume: 0.85 }
export type Controls = typeof initialControls
export const speeds = [0.75, 1, 1.25, 1.5, 1.75, 2]

// Older installations may have a speed that's no longer in the menu.
export function readControls(saved?: Controls): Controls {
  const { rate, volume } = { ...initialControls, ...saved }
  const nearest = speeds.reduce((a, b) => (Math.abs(b - rate) < Math.abs(a - rate) ? b : a), 1)
  return { rate: nearest, volume }
}
export type Position = { x: number; y: number; free: boolean }
export type Setup = {
  prefs: Preferences
  controls: Controls
  position?: Position
  releaseTag?: string | null
}
export type WorkspaceVoice = { id: string; name: string; professional: boolean }
export type Saved = {
  prefs?: Preferences
  draft?: Preferences
  key?: string
  mistralKey?: string
  verifiedRevision?: string
  controls?: Controls
  position?: Position
  voiceName?: string
  mistralChoice?: WorkspaceVoice | null
  releaseTag?: string | null
}

export type ReaderRequest =
  | { type: 'setup' }
  | { type: 'controls'; controls: Controls }
  | { type: 'position'; position: Position }
  | { type: 'options' }

export async function request<T = void>(message: ReaderRequest): Promise<T> {
  const reply = await chrome.runtime.sendMessage(message)
  if (reply?.error) throw new Error(reply.error)
  if (!reply) throw new Error('Reload this tab to reconnect Cardinal.')
  return reply.result
}
