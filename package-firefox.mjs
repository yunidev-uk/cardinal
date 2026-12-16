import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'

const input = process.argv[2]
if (!input) throw new Error('Pass the signed XPI returned by Mozilla.')
const bytes = await readFile(input)
const signed = unzipSync(bytes)
const built = unzipSync(await readFile('cardinal-firefox.zip'))
const manifest = JSON.parse(Buffer.from(built['manifest.json']))
const { id, update_url, strict_min_version } = manifest.browser_specific_settings.gecko
const { version } = manifest
const releases = 'https://github.com/yunidev-uk/cardinal/releases'
assert.equal(update_url, releases + '/latest/download/firefox-updates.json')
assert.equal(version, JSON.parse(await readFile('package.json', 'utf8')).version)
assert.match(version, /^\d+\.\d+\.\d+(?:\.\d+)?$/)

// Catch unsigned, stale or mismatched inputs. Firefox verifies the actual
// signature on install. web-ext may reformat the manifest when submitting it.
assert.ok(signed['META-INF/mozilla.rsa']?.length, 'Expected a Mozilla-signed XPI')
assert.deepEqual(JSON.parse(Buffer.from(signed['manifest.json'])), manifest)
assert.deepEqual(
  Object.keys(signed)
    .filter(name => !name.startsWith('META-INF/'))
    .sort(),
  Object.keys(built).sort()
)
for (const [name, data] of Object.entries(built)) {
  if (name !== 'manifest.json')
    assert.ok(Buffer.from(data).equals(signed[name]), 'Unexpected XPI contents in ' + name)
}

// Pin the download to a tag so a cached feed always resolves to its exact XPI.
const filename = 'cardinal-firefox-' + version + '.xpi'
const update = {
  version,
  update_link: releases + '/download/v' + version + '/' + filename,
  update_hash: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
  applications: { gecko: { strict_min_version } },
}
const feed = { addons: { [id]: { updates: [update] } } }
await writeFile(filename, bytes)
await writeFile('firefox-updates.json', JSON.stringify(feed, null, 2) + '\n')
console.log('Packaged ' + filename + ' and firefox-updates.json')
