const paths = {
  play: '<path fill="currentColor" stroke="none" d="M6 4.8c0-1.6 1.6-2.4 3-1.6l11.3 7.2c1.2.7 1.2 2.5 0 3.2L9 20.8c-1.4.8-3 0-3-1.6Z"/>',
  pause:
    '<g fill="currentColor" stroke="none"><rect x="5.5" y="4" width="4.8" height="16" rx="1.5"/><rect x="14" y="4" width="4.8" height="16" rx="1.5"/></g>',
  autoPause: '<circle cx="12" cy="12" r="9.5"/><path d="M10 9v6m4-6v6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  volume: '<path d="M11 4 5.5 8.5H2.6v7h2.9L11 20zM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  mute: '<path d="M11 4 5.5 8.5H2.6v7h2.9L11 20zM16 9l6 6m-6 0 6-6"/>',
  down: '<path d="m6.5 9.5 5.5 5.4 5.5-5.4"/>',
  settings:
    '<path d="m9.5 3 .6-1h3.8l1 2.7 1.8 1.1 2.8-.5 2 3.4-1.9 2.2V13l1.9 2.3-2 3.4-2.8-.5-1.8 1.1-1 2.7h-3.8l-1-2.7-1.8-1.1-2.8.5-2-3.4L4.4 13v-2.1L2.5 8.7l2-3.4 2.8.5 1.8-1.1z"/><circle cx="12" cy="12" r="3.3"/>',
  loading: '<path d="M21 12a9 9 0 1 1-9-9"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  hidden:
    '<path d="m3 3 18 18m-11.3-16A10 10 0 0 1 12 5c6.5 0 10 7 10 7a23 23 0 0 1-3.1 4M6.5 6.5A19 19 0 0 0 2 12s3.5 7 10 7c1.9 0 3.5-.6 5-1.5M10 10a3 3 0 0 0 4 4"/>',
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
export type Icon = keyof typeof paths
export const icon = (name: Icon, size = 18) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`
