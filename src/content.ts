import { extractArticle, selectionText } from './article'
import { listenToReading } from './interaction'
import { Playback } from './playback'
import { requestSpeech } from './chunks'
import { createPlayer } from './player'
import { colors, request, type Setup } from './preferences'

const scope = globalThis as typeof globalThis & { closeCardinal?: () => void; cardinalSelection?: string }

async function open(narrate?: string) {
  const selection = document.getSelection()
  const normalize = (s: string) => s.replace(/\s+/gu, ' ').trim()
  const selected =
    selection &&
    !selection.isCollapsed &&
    selection.toString().trim() &&
    (!narrate || normalize(selection.toString()) === normalize(narrate))
      ? selection.getRangeAt(0).cloneRange()
      : undefined
  let article = narrate && !selected ? selectionText(narrate) : extractArticle(selected)
  if (narrate && !article.words.length) article = selectionText(narrate)
  let setup = await request<Setup>({ type: 'setup' })
  let playback: Playback
  let controls = setup.controls
  const sheet = new CSSStyleSheet()
  // randomUUID is unavailable on plain HTTP articles.
  const name = 'cardinal-' + crypto.getRandomValues(new Uint32Array(4)).join('-')
  const mark = new Highlight()
  CSS.highlights.set(name, mark)
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
  let closed = false
  let refreshId = 0
  let current = -1
  let lastScroll = 0

  const paint = (index: number) => {
    current = index
    mark.clear()
    const { highlight, follow } = setup.prefs
    if (index < 0 || (!follow && !highlight)) return
    const range = article.range(index)
    if (!range) return
    if (highlight) mark.add(range)
    if (follow && performance.now() - lastScroll > 600) {
      const r = range.getBoundingClientRect()
      const box = player.host.getBoundingClientRect()
      const obscured = r.bottom > box.top && r.top < box.bottom && r.left < box.right && r.right > box.left
      if (r.top < 70 || r.bottom > innerHeight - 55 || obscured) {
        lastScroll = performance.now()
        window.scrollBy({
          top: r.top - innerHeight * 0.4,
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        })
      }
    }
  }

  const player = createPlayer({
    controls,
    position: setup.position,
    onMove: position => {
      void request({ type: 'position', position })
    },
    onClose: close,
    onSettings: () => {
      void request({ type: 'options' })
    },
    onControls: (next, commit) => {
      controls = next
      if (setup.prefs.provider !== 'device' || commit) playback.setControls(next)
      if (commit) void request({ type: 'controls', controls })
    },
    onToggle: toggle,
    onSeek: fraction => playback.seek(fraction),
  })
  player.setRelease(setup.releaseTag)

  function toggle() {
    if (!narrate && !selected && (!article.words.length || !article.range(0))) {
      article = extractArticle()
      configure()
    }
    if (!article.words.length) return
    // The browser's selection paint otherwise covers the current-word color.
    if (selected && selection?.rangeCount && selection.toString() === selected.toString()) {
      selection.removeAllRanges()
    }
    playback.toggle()
  }

  function configure() {
    playback?.destroy()
    sheet.replaceSync(
      '::highlight(' + name + ') {background-color:' + colors[setup.prefs.color] + '; color:#181824;}'
    )
    const { prefs } = setup
    playback = new Playback(
      article,
      prefs,
      controls,
      requestSpeech(prefs.revision),
      player.update,
      paint,
      player.error
    )
    player.error(article.words.length ? '' : 'No article found. Select text and reopen Cardinal.')
  }
  async function refresh() {
    const id = ++refreshId
    const next = await request<Setup>({ type: 'setup' })
    if (closed || id !== refreshId) return
    const changedVoice =
      setup.prefs.revision !== next.prefs.revision || setup.prefs.provider !== next.prefs.provider
    setup = next
    player.setRelease(next.releaseTag)
    if (changedVoice) {
      const word = current
      configure()
      // Discard the old recording and keep the reader's place. Wait for
      // Play before generating any speech with the new voice.
      if (word >= 0) playback.seekWord(word)
    } else {
      sheet.replaceSync(
        '::highlight(' + name + ') {background-color:' + colors[setup.prefs.color] + '; color:#181824;}'
      )
      paint(current)
    }
  }
  function preferencesChanged(message: { type?: string }, sender: chrome.runtime.MessageSender) {
    if (sender.id === chrome.runtime.id && message.type === 'preferencesChanged') void refresh()
  }
  function close() {
    closed = true
    unlisten()
    playback.destroy()
    player.remove()
    CSS.highlights.delete(name)
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== sheet)
    chrome.runtime.onMessage.removeListener(preferencesChanged)
    window.removeEventListener('focus', refresh)
    window.removeEventListener('pagehide', close)
    delete scope.closeCardinal
  }
  configure()
  const unlisten = listenToReading(
    document,
    () => article,
    () => playback,
    () => setup.prefs.autoPause
  )
  scope.closeCardinal = close
  chrome.runtime.onMessage.addListener(preferencesChanged)
  window.addEventListener('focus', refresh)
  window.addEventListener('pagehide', close)
  if (narrate) toggle()
}

const intent = scope.cardinalSelection
delete scope.cardinalSelection
if (intent) {
  scope.closeCardinal?.()
  void open(intent)
} else if (scope.closeCardinal) scope.closeCardinal()
else void open()
