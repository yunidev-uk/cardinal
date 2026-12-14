// Append MP3 bytes serially. SourceBuffer can be busy when the next network
// chunk arrives, and the final append must finish before endOfStream().
export function mp3Stream(onFailure: () => void) {
  const audio = new Audio()
  const media = new MediaSource()
  const queue: Uint8Array<ArrayBuffer>[] = []
  let buffer: SourceBuffer | undefined
  let complete = false, disposed = false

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
      buffer.onupdateend = pump
      buffer.onerror = onFailure
      pump()
    } catch { onFailure() }
  }
  audio.onerror = onFailure
  audio.src = URL.createObjectURL(media)
  return {
    audio,
    push(bytes: Uint8Array<ArrayBuffer>) { queue.push(bytes); pump() },
    end() { complete = true; pump() },
    dispose() {
      disposed = true
      media.onsourceopen = null
      if (buffer) buffer.onupdateend = buffer.onerror = null
      queue.length = 0
    }
  }
}
