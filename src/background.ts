import { defaults, readControls, type ReaderRequest, type Setup, type Saved } from './preferences'
import { generateSpeech } from './speech'
import { watchForUpdates } from './updates'
import { AccessDenied, forgetVerification, readPreferences } from './provider'

// Chrome can restore the existing menu across an unpacked upgrade without
// firing onInstalled. Keep its original ID so saved entries still work.
const narrateMenuId = 'lamplight-narrate'

// The page-side script only receives public reader preferences and audio.
const storageReady = FIREFOX
  ? Promise.resolve()
  : chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
if (!FIREFOX) watchForUpdates(storageReady)

// Save may finish after the reader has regained focus. Notify granted tabs
// without forwarding storage changes (which can include API keys).
chrome.storage.local.onChanged.addListener(async changes => {
  if (!changes.prefs) return
  for (const tab of await chrome.tabs.query({})) {
    if (tab.id === undefined || !tab.url) continue
    // The player may already be closed or the tab navigated away.
    void chrome.tabs.sendMessage(tab.id, { type: 'preferencesChanged' }, { frameId: 0 }).catch(() => {})
  }
})

chrome.runtime.onInstalled.addListener(async ({ reason, previousVersion }) => {
  chrome.contextMenus.create({
    id: narrateMenuId,
    title: 'Narrate selection',
    contexts: ['selection'],
    documentUrlPatterns: ['http://*/*', 'https://*/*', 'file:///*'],
  })
  await storageReady
  if (FIREFOX && reason === 'update') {
    // Remove the manual release check cached by Firefox 1.5.0 installs.
    await chrome.storage.local.remove(['releaseTag', 'releaseCheckedAt'])
  }
  // Earlier versions also saved the old ElevenLabs default when setting up Mistral.
  if (reason === 'update' && /^1\.[01]\./.test(previousVersion ?? '')) {
    const { prefs, key } = await chrome.storage.local.get<Saved>(['prefs', 'key'])
    if (!key?.trim() && prefs?.model === 'eleven_multilingual_v2') {
      await chrome.storage.local.set({ prefs: { ...prefs, model: defaults.model } })
    }
  }
  if (reason !== 'install') return
  await chrome.runtime.openOptionsPage()
})

async function launch(tab: chrome.tabs.Tab, selection?: string) {
  if (tab.id === undefined) return
  try {
    const target = { tabId: tab.id }
    if (selection) {
      // Isolated-world handoff. Never place selected text in a page attribute.
      await chrome.scripting.executeScript({
        target,
        args: [selection],
        func: (text: string) => {
          const isolated = globalThis as typeof globalThis & { cardinalSelection?: string }
          isolated.cardinalSelection = text
        },
      })
    }
    await chrome.scripting.executeScript({ target, files: ['content.js'] })
  } catch {
    // Browser settings, add-on stores and some document viewers disallow injection.
    await chrome.tabs.create({ url: chrome.runtime.getURL('settings.html#restricted') })
  }
}
chrome.action.onClicked.addListener(tab => {
  void launch(tab)
})
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (tab && info.menuItemId === narrateMenuId && info.selectionText?.trim()) {
    void launch(tab, info.selectionText)
  }
})

async function handle(message: ReaderRequest) {
  await storageReady
  const storage = chrome.storage.local
  switch (message.type) {
    case 'setup': {
      const saved = await storage.get<Saved>([
        'prefs',
        'draft',
        'key',
        'mistralKey',
        'verifiedRevision',
        'controls',
        'position',
        'releaseTag',
      ])
      return {
        prefs: readPreferences(saved),
        controls: readControls(saved.controls),
        position: saved.position,
        releaseTag: saved.releaseTag,
      } satisfies Setup
    }
    case 'controls':
      return storage.set({ controls: message.controls })
    case 'position':
      return storage.set({ position: message.position })
    case 'options':
      return chrome.runtime.openOptionsPage()
    default:
      throw new Error('Unknown reader request.')
  }
}

chrome.runtime.onConnect.addListener(port => {
  const sender = port.sender
  if (
    port.name !== 'cardinal-speech' ||
    sender?.id !== chrome.runtime.id ||
    !sender.tab ||
    sender.frameId !== 0
  ) {
    port.disconnect()
    return
  }
  const cancel = new AbortController()
  port.onDisconnect.addListener(() => cancel.abort())
  const post = (message: object) => {
    if (!cancel.signal.aborted) port.postMessage(message)
  }
  async function speak(message: { text: string; revision: string }) {
    port.onMessage.removeListener(speak)
    try {
      await storageReady
      const saved = await chrome.storage.local.get<Saved>(['key', 'prefs', 'mistralKey', 'verifiedRevision'])
      const prefs = readPreferences(saved)
      if (prefs.revision !== message.revision || prefs.provider === 'device') {
        throw new Error('Voice settings changed. Reopen the player.')
      }
      if (typeof message.text !== 'string' || !message.text.trim() || message.text.length > 1500) {
        throw new Error('Unable to read this passage.')
      }
      if (cancel.signal.aborted) return
      await generateSpeech(message.text, prefs, saved, clip => post({ clip }), cancel.signal)
      post({ done: true })
    } catch (error) {
      if (error instanceof AccessDenied) {
        await forgetVerification(message.revision)
        post({ error: 'Voice access changed. Open Settings to verify this provider.' })
      } else post({ error: error instanceof Error ? error.message : 'Speech generation failed.' })
    }
  }
  port.onMessage.addListener(speak)
})

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0) return
  handle(message).then(
    result => respond({ result }),
    error => respond({ error: error.message })
  )
  return true
})
