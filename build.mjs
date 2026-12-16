import { build } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import sharp from 'sharp'
import { zipSync } from 'fflate'

const files = {}
for (const name of ['settings.html', 'settings.css', 'logo.svg']) {
  files[name] = await readFile('src/' + name)
}
// The toolbar bird has a larger eye and simpler wing at 16 and 20 pixels.
const small = await readFile('src/logo-small.svg')
const update = await readFile('src/logo-update.svg')
const manifest = JSON.parse(await readFile('src/manifest.json', 'utf8'))
if (manifest.version !== JSON.parse(await readFile('package.json', 'utf8')).version) {
  throw new Error('Package and extension versions must match')
}
for (const [width, filename] of Object.entries({ ...manifest.icons, ...manifest.action.default_icon })) {
  const size = Number(width)
  const artwork = size <= 20 ? small : files['logo.svg']
  files[filename] = await sharp(artwork, { density: 288 }).resize(size).png().toBuffer()
  // Rasterize directly on the target pixel grid to keep the tiny arrow sharp.
  files['cardinal-update-' + size + '.png'] = await sharp(update, { density: (72 * size) / 16 })
    .png()
    .toBuffer()
}
const font = 'node_modules/@fontsource-variable/noto-sans/'
const faces = (await readFile(font + 'wght.css', 'utf8')).replaceAll('Noto Sans Variable', 'Noto Sans')
for (const [, name] of faces.matchAll(/url\(\.\/files\/([\w-]+\.woff2)\)/g)) {
  files[name] = await readFile(font + 'files/' + name)
}
files['settings.css'] = Buffer.concat([
  Buffer.from(faces.replaceAll('./files/', '') + '\n'),
  files['settings.css'],
])
files['LICENSE.txt'] = await readFile('LICENSE')
files['Noto-Sans-license.txt'] = await readFile(font + 'LICENSE')
files['Readability-license.txt'] = await readFile('node_modules/@mozilla/readability/LICENSE.md')

function firefoxManifest() {
  const { minimum_chrome_version: _chromeVersion, options_page, background, ...shared } = manifest
  return {
    ...shared,
    // Firefox handles scheduled checks and installs signed updates itself.
    permissions: manifest.permissions.filter(permission => permission !== 'alarms'),
    background: { scripts: [background.service_worker] },
    options_ui: { page: options_page, open_in_tab: true },
    browser_specific_settings: {
      gecko: {
        id: 'cardinal@yunidev.uk',
        update_url: 'https://github.com/yunidev-uk/cardinal/releases/latest/download/firefox-updates.json',
        // Firefox 153 added adoptedStyleSheets support in content scripts.
        strict_min_version: '153.0',
        data_collection_permissions: {
          required: ['none'],
          optional: ['authenticationInfo', 'websiteContent'],
        },
      },
    },
  }
}

for (const firefox of [false, true]) {
  const suffix = firefox ? '-firefox' : ''
  const outdir = 'extension' + suffix
  const bundle = await build({
    entryPoints: ['src/background.ts', 'src/settings.ts', 'src/content.ts'],
    bundle: true,
    outdir,
    format: 'iife',
    target: firefox ? 'firefox153' : 'chrome120',
    write: false,
    // Firefox exposes the promise-based WebExtension APIs under browser.*.
    define: { FIREFOX: String(firefox), chrome: firefox ? 'browser' : 'chrome' },
    loader: { '.css': 'text' },
    legalComments: 'inline',
  })
  const output = { ...files }
  for (const file of bundle.outputFiles) output[basename(file.path)] = file.contents
  output['manifest.json'] = Buffer.from(
    JSON.stringify(firefox ? firefoxManifest() : manifest, null, 2) + '\n'
  )
  await mkdir(outdir, { recursive: true })
  for (const [name, data] of Object.entries(output)) await writeFile(outdir + '/' + name, data)
  const archive = 'cardinal' + suffix + '.zip'
  await writeFile(archive, zipSync(output, { level: 9 }))
  console.log('Built ' + outdir + '/ and ' + archive)
}
