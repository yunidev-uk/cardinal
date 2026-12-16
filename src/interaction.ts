import type { Article } from './article'
import type { Preferences } from './preferences'
import type { Playback } from './playback'

// Use the same focus policy and word hit-testing in the preview and on pages.
export function listenToReading(
  root: Document | HTMLElement,
  article: () => Article,
  player: () => Playback,
  mode: () => Preferences['autoPause']
) {
  const events = new AbortController()
  const { signal } = events
  let pending = 0
  function leave() {
    clearTimeout(pending)
    if (mode() === 'blur' || (mode() === 'hidden' && document.hidden)) player().pause()
  }
  window.addEventListener('blur', leave, { signal })
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) leave()
    },
    { signal }
  )
  const click = (event: Event) => {
    if (!(event instanceof MouseEvent) || !event.isTrusted) return
    clearTimeout(pending)
    if (
      event.defaultPrevented ||
      event.button ||
      event.detail !== 1 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey
    )
      return
    if (
      !(event.target instanceof Element) ||
      event.target.closest(
        'a,button,summary,form,label,[contenteditable],[onclick],[role=link],[role=button],[role=tab],[role=menuitem]'
      )
    )
      return
    if (!document.getSelection()?.isCollapsed) return
    const source = article()
    const index = source.wordAt(event.clientX, event.clientY)
    if (index < 0) return
    // Native double-click selects text and should not spend speech credits.
    pending = window.setTimeout(() => {
      if (source === article() && document.getSelection()?.isCollapsed) player().seekWord(index)
    }, 215)
  }
  root.addEventListener('click', click, { signal })
  return () => {
    clearTimeout(pending)
    events.abort()
  }
}
