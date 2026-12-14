import css from './player.css'
import { icon, type Icon } from './icons'
import { clamp, type Controls, type Position } from './preferences'
import type { Progress } from './playback'

interface PlayerOptions {
  container?: HTMLElement
  position?: Position
  controls: Controls
  onMove: (position: Position) => void
  onControls: (controls: Controls, commit: boolean) => void
  onToggle: () => void
  onSeek: (fraction: number) => void
  onClose: () => void
  onSettings: () => void
}

function clock(seconds: number) {
  const t = Math.floor(seconds)
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0')
}
const speed = (n: number) => n.toFixed(2) + '×'

export function createPlayer(o: PlayerOptions) {
  const host = document.createElement('div')
  const preview = !!o.container
  const container = o.container ?? document.documentElement
  const style = (property: string, value: string) => host.style.setProperty(property, value, 'important')
  style('all', 'initial')
  style('display', 'block')
  style('position', preview ? 'absolute' : 'fixed')
  style('left', '0')
  style('top', '0')
  style('z-index', preview ? '1' : '2147483647')
  style('width', preview ? 'min(285px, 100% - 24px)' : 'min(285px, 100vw - 16px)')
  const shadow = host.attachShadow({ mode: 'closed' })
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(css)
  shadow.adoptedStyleSheets = [sheet]
  const rates = [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]
  shadow.innerHTML = `
    <div class="panel" role="region" aria-label="Lamplight audio player">
      <div class="top">
        <div class="grip" role="button" tabindex="0" aria-label="Move player with arrow keys. Hold Control for free placement." title="Drag to a corner · Hold Ctrl to place freely"></div>
        <button id="close" aria-label="Close player" title="Close player">${icon('close',15)}</button>
      </div>
      <div class="row">
        <button id="play" aria-label="Play" title="Play">${icon('play',22)}</button>
        <input aria-label="Seek" id="seek" type="range" min="0" max="10000" value="0">
        <span class="time"><span id="current">0:00</span>/<span id="total">0:00</span></span>
      </div>
      <div class="row bottom">
        <label class="speed" title="Playback speed"><span></span>${icon('down',16)}
          <select aria-label="Playback speed">${rates.map(n => '<option value="' + n + '">' + speed(n) + '</option>').join('')}</select>
        </label>
        <button id="mute"></button>
        <input aria-label="Volume" id="volume" title="Volume" type="range" min="0" max="100">
        <button id="settings" title="Reader settings" aria-label="Reader settings">${icon('settings',22)}</button>
      </div>
      <p role="status" id="error"></p>
    </div>`
  container.append(host)
  const get = <T extends HTMLElement = HTMLElement>(q: string) => shadow.querySelector<T>(q)!
  const play = get<HTMLButtonElement>('#play'), mute = get('#mute'), grip = get('.grip')
  const seek = get<HTMLInputElement>('#seek'), volume = get<HTMLInputElement>('#volume')
  const select = get<HTMLSelectElement>('select')
  const time = get('#current'), total = get('#total')
  function button(el: HTMLElement, label: string, name: Icon) {
    if (el.title === label) return
    el.title = label
    el.setAttribute('aria-label', label)
    el.innerHTML = icon(name, el === play ? 22 : 20)
  }

  let state = { ...o.controls }
  let remembered = state.volume || 0.85
  let duration = 0, seeking = false
  function fill(input: HTMLInputElement) {
    input.style.setProperty('--fill', input.valueAsNumber / Number(input.max) * 100 + '%')
  }
  function drawControls() {
    select.value = String(state.rate)
    get('.speed span').textContent = speed(state.rate)
    volume.value = String(Math.round(state.volume * 100))
    fill(volume)
    if (state.volume) remembered = state.volume
    button(mute, state.volume ? 'Mute' : 'Unmute', state.volume ? 'volume' : 'mute')
  }
  function update(p: Progress) {
    duration = p.duration
    play.classList.toggle('busy', p.loading)
    if (p.loading) button(play, 'Cancel loading', 'loading')
    else if (p.playing) button(play, 'Pause', 'pause')
    else button(play, p.current >= p.duration && p.duration ? 'Replay' : 'Play', 'play')
    total.textContent = clock(duration)
    get('.time').title = p.estimated ? 'Estimated reading time' : 'Reading time'
    if (!seeking) {
      time.textContent = clock(p.current)
      seek.value = String(duration ? Math.round(p.current / duration * 10000) : 0)
      seek.setAttribute('aria-valuetext', clock(p.current) + ' of ' + clock(duration))
      fill(seek)
    }
  }

  drawControls()
  play.onclick = e => { if (e.isTrusted) o.onToggle() }
  mute.onclick = () => {
    state = { ...state, volume: state.volume ? 0 : remembered }
    drawControls()
    o.onControls(state, true)
  }
  volume.oninput = () => {
    state = { ...state, volume: volume.valueAsNumber / 100 }
    drawControls()
    o.onControls(state, false)
  }
  volume.onchange = () => o.onControls(state, true)
  select.onchange = () => {
    state = { ...state, rate: Number(select.value) }
    drawControls()
    o.onControls(state, true)
  }
  seek.oninput = () => {
    seeking = true
    time.textContent = clock(duration * seek.valueAsNumber / 10000)
    fill(seek)
  }
  seek.onchange = () => {
    seeking = false
    o.onSeek(seek.valueAsNumber / 10000)
  }
  seek.onpointercancel = () => { seeking = false }
  get('#close').onclick = o.onClose
  get('#settings').onclick = o.onSettings
  shadow.addEventListener('keydown', e => {
    const event = e as KeyboardEvent
    if (event.key === 'Escape') o.onClose()
    event.stopPropagation()
  })
  shadow.addEventListener('keyup', e => e.stopPropagation())
  shadow.addEventListener('click', e => e.stopPropagation())

  let pos: Position = o.position ?? { x: 1, y: 1, free: false }
  let drag: { id: number, x: number, y: number, free: boolean, events: AbortController } | null = null
  let frame = 0
  let left = 0, top = 0
  function bounds() {
    const x = Math.max(0, (preview ? container.clientWidth : innerWidth) - host.offsetWidth)
    const y = Math.max(0, (preview ? container.clientHeight : innerHeight) - host.offsetHeight)
    return { x, y }
  }
  function move(x: number, y: number) {
    left = x
    top = y
    // The host's all:initial !important reset wins over Web Animations.
    // Keep the transform at the same priority, including during the spring.
    style('transform', 'translate3d(' + x + 'px,' + y + 'px,0)')
  }
  function place(animate = false) {
    if (drag) return
    const { x, y } = bounds()
    const margin = pos.free ? 0 : preview ? 12 : 24
    const tx = clamp(pos.x * x, Math.min(margin, x/2), Math.max(x-margin, x/2))
    const ty = clamp(pos.y * y, Math.min(margin, y/2), Math.max(y-margin, y/2))
    const dx = left - tx, dy = top - ty
    const distance = Math.max(Math.abs(dx), Math.abs(dy))
    cancelAnimationFrame(frame)
    if (!animate || distance < 1) return move(tx, ty)
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    const overshoot = reduced ? 0 : Math.min(.09, (preview ? 6 : 14) / distance)
    const duration = reduced ? 135 : 540
    const start = performance.now()
    function tick(now: number) {
      const t = clamp((now - start) / duration)
      if (t >= 1) return move(tx, ty)
      const approach = clamp(t / (reduced ? 1 : .6))
      const settle = clamp((t - .6) / .4)
      const remaining = (1 + 3 * approach) * (1 - approach) ** 3
      const bounce = overshoot * (1 - settle) ** 2 * (1 + 2 * settle)
      const progress = (1 + overshoot) * remaining - bounce
      move(tx + dx * progress, ty + dy * progress)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
  }
  function savePosition(free: boolean) {
    const { x, y } = bounds()
    pos = {
      x: free ? clamp(left / (x || 1)) : Number(left > x/2),
      y: free ? clamp(top / (y || 1)) : Number(top > y/2), free
    }
    place(!free)
    o.onMove(pos)
  }
  function clearDrag() {
    if (!drag) return
    const { id, events } = drag
    drag = null
    events.abort()
    if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id)
  }
  function drop(free?: boolean) {
    if (!drag) return
    const keepPosition = free ?? drag.free
    clearDrag()
    savePosition(keepPosition)
  }
  grip.onpointerdown = e => {
    if (e.button || !e.isPrimary) return
    if (drag && drag.id !== e.pointerId) return
    clearDrag()
    cancelAnimationFrame(frame)
    grip.setPointerCapture(e.pointerId)
    const events = new AbortController()
    drag = { id: e.pointerId, x: e.clientX - left, y: e.clientY - top, free: e.ctrlKey || e.metaKey, events }
    // A site can intercept pointerup or steal capture. Only listen globally
    // for the duration of this drag and finish it at most once.
    const options = { signal: events.signal, capture: true }
    window.addEventListener('pointerup', up => {
      if (up.pointerId === drag?.id) drop(up.ctrlKey || up.metaKey)
    }, options)
    window.addEventListener('blur', () => drop(), { signal: events.signal })
    document.addEventListener('visibilitychange', () => { if (document.hidden) drop() }, options)
  }
  grip.onpointermove = e => {
    if (drag?.id !== e.pointerId) return
    if (!(e.buttons & 1)) return drop()
    drag.free = e.ctrlKey || e.metaKey
    const { x, y } = bounds()
    move(clamp(e.clientX - drag.x, 0, x), clamp(e.clientY - drag.y, 0, y))
  }
  grip.onlostpointercapture = grip.onpointercancel = e => { if (e.pointerId === drag?.id) drop() }
  grip.onkeydown = e => {
    if (drag || !e.key.startsWith('Arrow')) return
    e.preventDefault()
    const { x, y } = bounds()
    const free = e.ctrlKey || e.metaKey
    const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')
    const dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')
    if (free) {
      move(clamp(left + dx * 12, 0, x), clamp(top + dy * 12, 0, y))
      savePosition(true)
    } else {
      pos = { x: dx ? Number(dx > 0) : Number(left > x/2), y: dy ? Number(dy > 0) : Number(top > y/2), free }
      place(true)
      o.onMove(pos)
    }
  }
  const resize = () => place()
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  if (preview) observer.observe(container)
  else window.addEventListener('resize', resize)
  place()
  return {
    host, update,
    block: (message: string) => {
      play.disabled = Boolean(message)
      play.title = message || play.getAttribute('aria-label') || 'Play'
      get('#error').textContent = preview ? '' : message
    },
    error: (message: string) => { get('#error').textContent = message },
    reset: () => { pos = o.position ?? { x:1, y:1, free:false }; place(true) },
    remove() {
      clearDrag()
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', resize)
      host.remove()
    }
  }
}
