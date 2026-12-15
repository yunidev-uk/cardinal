import { colors, defaults, readControls, isDialogue, keyWarning, models, voices, type Color, type Preferences, type Saved, type WorkspaceVoice } from './preferences'
import { icon, type Icon } from './icons'
import { showUpdate } from './updates'
import { listVoices } from './eleven'
import { classicVoices, professionalVoices, listWorkspaceVoices } from './mistral'
import { generateSpeech } from './speech'
import { extractArticle } from './article'
import { createPlayer } from './player'
import { listenToReading } from './interaction'
import { deviceVoices, Playback } from './playback'

const get = <T extends HTMLElement = HTMLElement>(q: string) => document.querySelector<T>(q)!
const input = (id: string) => get<HTMLInputElement>('#' + id)
const key = input('key'), custom = input('custom')
const mistralKey = input('mistral-key'), mistralCustom = input('mistral-custom')
const mistralVoice = get<HTMLSelectElement>('#mistral-voice')
const voice = get<HTMLSelectElement>('#voice'), model = get<HTMLSelectElement>('#model')
const local = get<HTMLSelectElement>('#local')
const follow = input('follow'), highlight = input('highlight')
const autoPause = get<HTMLSelectElement>('#auto-pause')
const status = get('#status')
const save = get<HTMLButtonElement>('#save')
const sample = get('#sample')
const defaultSample = sample.textContent
const provider = () => get<HTMLInputElement>('input[name=provider]:checked').value as Preferences['provider']
const sliders = ['stability', 'similarity', 'expressiveness'] as const
let palette: Color
let saved: Saved
let available = [...voices]
let workspace: WorkspaceVoice[] = []
let player: ReturnType<typeof createPlayer>
let playback: Playback
let controls = readControls()
let current = -1
let dirty = false
let localChoice = ''
let article = extractArticle(undefined, sample)

document.querySelectorAll<HTMLElement>('[data-icon]').forEach(el => {
  const name = el.dataset.icon as Icon
  el.innerHTML = icon(name, ['arrow', 'refresh'].includes(name) ? 14 : el.closest('.note') ? 15 : 18)
})
get('#restricted').hidden = location.hash !== '#restricted'
function message(text: string, error = false) {
  status.textContent = text
  status.classList.toggle('error', error)
}
function change() {
  dirty = true
  message('Unsaved changes')
}
function validateKeys() {
  const active = provider()
  let valid = true
  for (const [id, field] of [['eleven', key], ['mistral', mistralKey]] as const) {
    field.required = active === id
    const invalid = field.required && !field.value.trim()
    field.setAttribute('aria-invalid', String(invalid))
    const warning = get('#' + field.id + '-warning')
    field.setCustomValidity(invalid ? warning.textContent : '')
    warning.hidden = !invalid
    if (invalid) valid = false
  }
  save.disabled = !valid
  return valid
}

function showKey(field: HTMLInputElement, show: boolean) {
  const eye = get(field === key ? '#eye' : '#mistral-eye')
  field.type = show ? 'text' : 'password'
  eye.innerHTML = icon(show ? 'hidden' : 'eye')
  eye.title = (show ? 'Hide ' : 'Show ') + (field === key ? 'ElevenLabs' : 'Mistral') + ' API key'
  eye.setAttribute('aria-label', eye.title)
}
function maskKeys() {
  showKey(key, false)
  showKey(mistralKey, false)
}
get('#eye').onclick = () => showKey(key, key.type === 'password')
get('#mistral-eye').onclick = () => showKey(mistralKey, mistralKey.type === 'password')
window.addEventListener('blur', maskKeys)

function showFields(id: string, open: boolean) {
  if (!open) maskKeys()
  get('#' + id + '-fields').hidden = !open
  get('#' + id + ' .fold').setAttribute('aria-expanded', String(open))
}
function chooseProvider(id: string) {
  for (const value of ['eleven', 'mistral', 'device']) {
    get<HTMLInputElement>('#' + value + ' input[type=radio]').checked = value === id
    showFields(value, value === id)
  }
}
for (const id of ['eleven', 'mistral', 'device']) {
  const button = get('#' + id + ' .fold')
  button.onclick = () => showFields(id, button.getAttribute('aria-expanded') !== 'true')
  get('#' + id + ' input[type=radio]').onchange = () => chooseProvider(id)
}
function updateVoices(selected: string) {
  voice.replaceChildren()
  for (const [id, name, description] of available) {
    voice.add(new Option(name + (description ? ' — ' + description : ''), id))
  }
  voice.add(new Option('Custom voice ID…', ''))
  voice.value = available.some(([id]) => id === selected) ? selected : ''
  custom.hidden = !!voice.value
  if (!voice.value) custom.value = selected
}
function updateMistralVoices(selected: string) {
  mistralVoice.replaceChildren()
  function group(label: string, choices: string[][]) {
    if (!choices.length) return
    const section = document.createElement('optgroup')
    section.label = label
    for (const [id, name] of choices) section.append(new Option(name, id))
    mistralVoice.append(section)
  }
  group('Workspace · Professional', workspace.filter(v => v.professional).map(v => [v.id, v.name]))
  group('Workspace', workspace.filter(v => !v.professional).map(v => [v.id, v.name]))
  group('Professional', professionalVoices)
  group('Classic', classicVoices)
  mistralVoice.add(new Option('Custom voice ID…', ''))
  mistralVoice.value = selected
  if (!mistralVoice.value) {
    mistralVoice.value = ''
    mistralCustom.value = selected
  }
  mistralCustom.hidden = !!mistralVoice.value
}
mistralKey.oninput = () => {
  if (!workspace.length) return
  workspace = []
  updateMistralVoices(mistralVoice.value || mistralCustom.value)
}
voice.onchange = () => {
  custom.hidden = !!voice.value
  if (!voice.value) custom.focus()
}
mistralVoice.onchange = () => {
  mistralCustom.hidden = !!mistralVoice.value
  if (!mistralVoice.value) mistralCustom.focus()
}
async function loadVoices(id: 'mistral' | 'eleven') {
  const field = id === 'mistral' ? mistralKey : key
  const secret = field.value.trim()
  if (!secret) {
    field.focus()
    message('Enter your API key to load voices.', true)
    return
  }
  const load = get<HTMLButtonElement>(id === 'mistral' ? '#mistral-load' : '#load')
  load.disabled = true
  message('Loading voices…')
  try {
    if (id === 'mistral') {
      const list = await listWorkspaceVoices(secret)
      if (field.value.trim() !== secret) return
      workspace = list
      updateMistralVoices(mistralVoice.value || mistralCustom.value.trim())
      message(list.length ? list.length + ' workspace voices loaded' : 'No saved workspace voices')
      mistralVoice.focus()
    } else {
      const list = await listVoices(secret)
      if (field.value.trim() !== secret) return
      const choices = new Map(voices.map(v => [v[0], v]))
      for (const v of list) choices.set(v[0], v)
      available = Array.from(choices.values())
      updateVoices(voice.value || custom.value)
      message(list.length + ' account voices loaded')
      voice.focus()
    }
  } catch (error) {
    if (field.value.trim() === secret) message((error as Error).message, true)
  } finally { load.disabled = false }
}
get('#load').onclick = () => loadVoices('eleven')
get('#mistral-load').onclick = () => loadVoices('mistral')
function refreshLocal() {
  local.replaceChildren(new Option('Automatic · Match page language', ''))
  for (const v of deviceVoices()) local.add(new Option(v.name + ' · ' + v.lang, v.voiceURI))
  if (localChoice && !Array.from(local.options).some(o => o.value === localChoice)) {
    local.add(new Option('Selected voice unavailable', localChoice))
  }
  local.value = localChoice
}
local.onchange = () => { localChoice = local.value }
speechSynthesis.addEventListener('voiceschanged', refreshLocal)

function updateSlider(id: typeof sliders[number]) {
  const range = input(id)
  const value = (range.valueAsNumber - Number(range.min)) * 100 / (Number(range.max) - Number(range.min)) + '%'
  input(id).style.setProperty('--fill', value)
  get('output[for=' + id + ']').textContent = id === 'expressiveness' ? range.valueAsNumber.toFixed(1) : value
}
function paint(index: number) {
  current = index
  CSS.highlights.delete('cardinal-preview')
  if (document.activeElement === sample) return
  const idleWord = article.text === defaultSample ? 1 : 0
  const range = article.range(index < 0 ? idleWord : index)
  if (highlight.checked && range) {
    sample.style.setProperty('--marker', colors[palette])
    CSS.highlights.set('cardinal-preview', new Highlight(range))
    if (index >= 0 && follow.checked && sample.scrollHeight > sample.clientHeight) {
      const box = sample.getBoundingClientRect(), word = range.getBoundingClientRect()
      if (word.top < box.top || word.bottom > box.bottom) {
        sample.scrollTop += word.top - box.top - box.height / 3
      }
    }
  }
}
function setColor(name: Color) {
  palette = name
  for (const b of document.querySelectorAll<HTMLButtonElement>('#colors button')) {
    b.setAttribute('aria-pressed', String(b.title === name))
  }
  get('#colors').hidden = !highlight.checked
  paint(current)
}
for (const [name, hex] of Object.entries(colors)) {
  const button = document.createElement('button')
  button.title = name
  button.setAttribute('aria-label', name)
  button.style.setProperty('--tone', hex)
  button.innerHTML = icon('check', 15)
  button.onclick = () => { setColor(name as Color); change() }
  get('#colors').append(button)
}
function preferences(): Preferences {
  return {
    provider: provider(), voice: voice.value || custom.value.trim(), model: model.value,
    mistralVoice: mistralVoice.value || mistralCustom.value.trim(), expressiveness: input('expressiveness').valueAsNumber,
    stability: input('stability').valueAsNumber / 100, similarity: input('similarity').valueAsNumber / 100,
    device: local.value, color: palette, follow: follow.checked, highlight: highlight.checked,
    autoPause: autoPause.value as Preferences['autoPause'],
    revision: saved?.prefs?.revision ?? ''
  }
}

function preview() {
  playback?.destroy()
  const prefs = preferences()
  const secrets = { key: key.value.trim(), mistralKey: mistralKey.value.trim() }
  get('.tuning').hidden = isDialogue(prefs.model)
  const hasKey = validateKeys()
  paint(-1)
  if (!player.host.isConnected) return
  playback = new Playback(article, prefs, controls, (text, emit, signal) => generateSpeech(text, prefs, secrets, emit, signal),
    player.update, paint, player.error)
  player.block(keyWarning(prefs.provider, hasKey) || (article.words.length ? '' : 'Enter text to preview.'))
}
function editSample() {
  article = extractArticle(undefined, sample)
  sample.toggleAttribute('data-empty', !article.text)
  preview()
}
function showPlayer() {
  get('#reopen').hidden = true
  const stage = get('.stage')
  const size = new ResizeObserver(() => stage.style.setProperty('--player-height', player.host.offsetHeight + 'px'))
  player = createPlayer({
    controls, container: stage, position: { x: .5, y: .84, free: true },
    onMove: () => {},
    onControls: (next, commit) => {
      controls = next
      if (commit || provider() !== 'device') playback.setControls(next)
    },
    onToggle: () => playback.toggle(),
    onSeek: value => playback.seek(value),
    onClose: () => {
      playback.destroy()
      size.disconnect()
      stage.style.removeProperty('--player-height')
      player.remove()
      get('#reopen').hidden = false
    },
    onSettings: () => {
      showFields(provider(), true)
      if (provider() === 'device') local.focus()
      else if (provider() === 'mistral') (mistralKey.value ? mistralVoice : mistralKey).focus()
      else if (!key.value) key.focus()
      else voice.focus()
    }
  })
  size.observe(player.host)
  preview()
}
get('#reopen').onclick = showPlayer
get('.reset').onclick = () => {
  if (sample.innerText !== defaultSample) {
    sample.textContent = defaultSample
    editSample()
  } else {
    playback.rewind()
    paint(-1)
  }
  sample.scrollTop = 0
  if (player.host.isConnected) player.reset()
  else showPlayer()
}

async function init() {
  const update = get<HTMLAnchorElement>('#update')
  chrome.storage.local.onChanged.addListener(changes => {
    if (changes.releaseTag) showUpdate(update, changes.releaseTag.newValue)
  })
  saved = await chrome.storage.local.get<Saved>(['prefs','draft','key','mistralKey','voiceName','mistralChoice','controls','releaseTag'])
  showUpdate(update, saved.releaseTag)
  const prefs = { ...defaults, ...(saved.prefs ?? saved.draft) }
  controls = readControls(saved.controls)
  chooseProvider(prefs.provider)
  key.value = saved.key ?? ''
  mistralKey.value = saved.mistralKey ?? ''
  if (saved.mistralChoice?.id === prefs.mistralVoice) workspace = [saved.mistralChoice]
  updateMistralVoices(prefs.mistralVoice)
  if (saved.voiceName && !available.some(([id]) => id === prefs.voice)) {
    available.push([prefs.voice, saved.voiceName, ''])
  }
  updateVoices(prefs.voice)
  for (const [id, name] of models) model.add(new Option(name, id))
  model.value = prefs.model
  for (const id of sliders) {
    input(id).value = String(id === 'expressiveness' ? prefs[id] : Math.round(prefs[id] * 100))
    updateSlider(id)
  }
  localChoice = prefs.device
  refreshLocal()
  follow.checked = prefs.follow
  highlight.checked = prefs.highlight
  autoPause.value = prefs.autoPause
  setColor(prefs.color)
  showPlayer()
  sample.onfocus = () => CSS.highlights.delete('cardinal-preview')
  sample.onblur = () => paint(current)
  sample.oninput = editSample
  listenToReading(sample, () => article, () => playback, () => autoPause.value as Preferences['autoPause'])
  get('.columns').addEventListener('input', e => {
    if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) return
    change()
    for (const id of sliders) updateSlider(id)
    setColor(palette)
    if (e.target !== highlight && e.target !== follow && e.target !== autoPause) preview()
  })
}

save.onclick = async () => {
  if (!validateKeys()) return
  const prefs = preferences()
  if (prefs.provider === 'eleven' && !/^[\w-]{4,80}$/.test(prefs.voice)) {
    message('Enter a valid voice ID.', true)
    showFields('eleven', true)
    custom.focus()
    return
  }
  const secret = key.value.trim()
  if (prefs.provider === 'mistral' && !/^[\w-]{3,100}$/.test(prefs.mistralVoice)) {
    message('Enter a valid Mistral voice ID.', true)
    showFields('mistral', true)
    mistralCustom.focus()
    return
  }
  const old = saved.prefs ?? defaults
  if (!old.revision || saved.key !== secret || saved.mistralKey !== mistralKey.value.trim() ||
      old.mistralVoice !== prefs.mistralVoice || old.expressiveness !== prefs.expressiveness || prefs.provider !== old.provider ||
      prefs.voice !== old.voice || prefs.model !== old.model || prefs.stability !== old.stability ||
      prefs.similarity !== old.similarity || prefs.device !== old.device) prefs.revision = crypto.randomUUID()
  const next = {
    prefs, key: secret, mistralKey: mistralKey.value.trim(),
    voiceName: voice.value ? voice.selectedOptions[0].textContent : '',
    mistralChoice: workspace.find(v => v.id === mistralVoice.value) ?? null
  }
  try {
    await chrome.storage.local.set(next)
    if (saved.draft) await chrome.storage.local.remove('draft')
    saved = next
    maskKeys()
    dirty = false
    message('Changes saved')
  } catch { message('Could not save your settings.', true) }
}
window.addEventListener('beforeunload', e => { if (dirty) e.preventDefault() })
window.addEventListener('pagehide', () => playback?.destroy())
void init()
