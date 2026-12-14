// Append MP3 bytes serially. SourceBuffer can be busy when the next network
// chunk arrives, and the final append must finish before endOfStream().
export function mp3Stream(offset: number, onPlaying: () => void, onFailure: () => void) {
  const audio = new Audio()
  const media = new MediaSource()
  const queue: Uint8Array<ArrayBuffer>[] = []
  let buffer: SourceBuffer | undefined
  let complete = false, disposed = false, started = false

  // Seeking too early clamps currentTime to the available MP3 data. Never
  // start at zero while waiting for a requested word further into the stream.
  function playWhenReady() {
    if (disposed || started) return
    if (offset > 0) {
      const ranges = audio.buffered
      if (!ranges.length || ranges.end(ranges.length - 1) <= offset) {
        if (media.readyState === 'ended') onFailure()
        return
      }
      if (!audio.readyState) return
      audio.currentTime = offset
    }
    started = true
    audio.play().then(() => { if (!disposed) onPlaying() }, () => { if (!disposed) onFailure() })
  }

  function pump() {
    if (disposed || !buffer || buffer.updating || media.readyState !== 'open') return
    try {
      const next = queue.shift()
      if (next) buffer.appendBuffer(next)
      else if (complete) media.endOfStream()
    } catch { onFailure() }
  }
  media.onsourceopen = () => {
    if (disposed || buffer) return
    try {
      buffer = media.addSourceBuffer('audio/mpeg')
      buffer.onupdateend = () => { playWhenReady(); pump() }
      buffer.onerror = onFailure
      pump()
    } catch { onFailure() }
  }
  audio.onerror = onFailure
  audio.preload = 'auto'
  audio.onloadedmetadata = media.onsourceended = playWhenReady
  audio.src = URL.createObjectURL(media)
  if (!offset) playWhenReady()
  return {
    audio,
    push(bytes: Uint8Array<ArrayBuffer>) { queue.push(bytes); pump() },
    end() { complete = true; pump() },
    dispose() {
      disposed = true
      media.onsourceopen = media.onsourceended = null
      if (buffer) buffer.onupdateend = buffer.onerror = null
      queue.length = 0
    }
  }
}
