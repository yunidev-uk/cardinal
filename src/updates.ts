const repo = 'yunidev-uk/cardinal'
const day = 24 * 60 * 60 * 1000
const alarmName = 'cardinal-release'

// Use the numeric manifest version even when version_name includes "(personal)".
// Build links from a validated tag, never from a URL supplied by the response.
export function availableUpdate(tag: unknown, installed = chrome.runtime.getManifest().version) {
  if (typeof tag !== 'string' || !/^v?\d{1,5}(?:\.\d{1,5}){2,3}$/.test(tag)) return
  const version = tag.replace(/^v/, '')
  const remote = version.split('.').map(Number),
    local = installed.split('.').map(Number)
  for (let i = 0; i < 4; i++) {
    const difference = (remote[i] ?? 0) - (local[i] ?? 0)
    if (difference < 0) return
    if (difference > 0) return { version, url: 'https://github.com/' + repo + '/releases/tag/' + tag }
  }
}

export function showUpdate(link: HTMLAnchorElement, tag: unknown) {
  if (FIREFOX) return
  const release = availableUpdate(tag)
  link.hidden = !release
  if (!release) return
  link.href = release.url
  link.querySelector('span')!.textContent = 'Cardinal ' + release.version + ' available'
}

async function updateToolbar(tag: unknown) {
  const release = availableUpdate(tag)
  const action = chrome.runtime.getManifest().action!
  const icons = action.default_icon!
  // The browser controls text badge geometry. Our update icon includes its own square.
  const path = release
    ? Object.fromEntries(Object.keys(icons).map(size => [size, 'cardinal-update-' + size + '.png']))
    : icons
  await chrome.action.setBadgeText({ text: '' })
  await chrome.action.setIcon({ path })
  await chrome.action.setTitle({
    title: release
      ? 'Cardinal ' + release.version + ' available · Open the player for the download link'
      : action.default_title!,
  })
}

async function checkRelease() {
  const storage = chrome.storage.local
  const { releaseTag, releaseCheckedAt = 0 } = await storage.get<{
    releaseTag?: string | null
    releaseCheckedAt?: number
  }>(['releaseTag', 'releaseCheckedAt'])
  const now = Date.now()
  const due = now >= releaseCheckedAt + day
  // Recreate the alarm at the original deadline after a restart or unpacked reload.
  await chrome.alarms.create(alarmName, { when: (due ? now : releaseCheckedAt) + day })
  await updateToolbar(releaseTag)
  if (!due) return

  // Reserve this check before the request. Offline and failed attempts count too.
  await storage.set({ releaseCheckedAt: now })
  const response = await fetch('https://api.github.com/repos/' + repo + '/releases/latest', {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) return
  const { tag_name: tag, draft, prerelease, assets } = await response.json()
  const update = availableUpdate(tag)
  // Only Chromium installs use the manual ZIP download.
  const ready =
    update &&
    !draft &&
    !prerelease &&
    Array.isArray(assets) &&
    assets.some(
      asset =>
        asset?.state === 'uploaded' &&
        (asset.name === 'cardinal-' + update.version + '.zip' || asset.name === 'cardinal.zip')
    )
  const next = ready ? tag : null
  await storage.set({ releaseTag: next })
  if (next !== releaseTag) await updateToolbar(next)
}

export function watchForUpdates(storageReady: Promise<void>) {
  let running: Promise<void> | undefined
  function check() {
    // Startup, installation and the alarm may wake the same worker together.
    running ??= storageReady
      .then(checkRelease)
      .catch(() => {
        /* Keep the last known release if GitHub is unreachable. */
      })
      .finally(() => {
        running = undefined
      })
    return running
  }
  chrome.runtime.onStartup.addListener(check)
  chrome.runtime.onInstalled.addListener(check)
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === alarmName) check()
  })
  void chrome.alarms.get(alarmName).then(alarm => {
    if (!alarm) check()
  })
}
