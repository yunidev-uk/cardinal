import { ChevronDown, LoaderCircle, Pause, Play, SquareArrowDownLeftEnter, Volume2, VolumeX, X, createElement } from 'lucide'

const icons = {
  play: Play,
  pause: Pause,
  loading: LoaderCircle,
  volume: Volume2,
  mute: VolumeX,
  down: ChevronDown,
  settings: SquareArrowDownLeftEnter,
  close: X,
  autoPause: '<circle cx="12" cy="12" r="9.5"/><path d="M10 9v6m4-6v6"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  hidden: '<path d="m3 3 18 18m-11.3-16A10 10 0 0 1 12 5c6.5 0 10 7 10 7a23 23 0 0 1-3.1 4M6.5 6.5A19 19 0 0 0 2 12s3.5 7 10 7c1.9 0 3.5-.6 5-1.5M10 10a3 3 0 0 0 4 4"/>',
  refresh: '<path d="M20 6v5h-5M4 18v-5h5m-4.9-3a8 8 0 0 1 14.2-3L20 10M4 14l1.7 3a8 8 0 0 0 14.2-3"/>',
  check: '<path d="m5 12 4.5 4.5L19 7" stroke-width="2.6"/>',
  arrow: '<path d="M5 19 19 5M6 5h13v13" stroke-width="2.1"/>',
  monitor: '<rect x="2" y="3.5" width="20" height="14" rx="2.5"/><path d="M12 17.5V21m-4 0h8"/>',
  eleven: '<path stroke="none" fill="currentColor" d="M4 2h5v20H4zm10 0h5v20h-5z"/>',
  mistral: '<path stroke="none" fill="currentColor" d="M2 3h4v4h4v4h4V7h4V3h4v18h-4V11h-4v5h-4v-5H6v10H2z"/>',
  highlight: '<path d="m12 15 7-9-3-3-9 7 5 5Zm-4-4-4 4 3 3 4-4M3 21h18"/>',
  scroll: '<rect x="5" y="2" width="14" height="20" rx="6.8"/><path d="M12 6v4"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v1"/>',
  undo: '<path d="M3 4v6h6M3.3 10a9 9 0 1 1 .8 6"/>',
}
export type Icon = keyof typeof icons
export function icon(name: Icon, size = 18) {
  const shape = icons[name]
  if (typeof shape !== 'string') {
    return createElement(shape, { width: size, height: size, 'aria-hidden': 'true' }).outerHTML
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shape}</svg>`
}
