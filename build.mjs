import { build } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import sharp from 'sharp'
import { zipSync } from 'fflate'

const outdir = 'extension'
const files = {}
const bundle = await build({
  entryPoints: ['src/background.ts', 'src/settings.ts', 'src/content.ts'],
  bundle: true, outdir, format: 'iife', target: 'chrome120', write: false,
  loader: { '.css': 'text' }, legalComments: 'inline'
})
for (const file of bundle.outputFiles) files[file.path.split(/[\\/]/).pop()] = file.contents
for (const name of ['manifest.json', 'settings.html', 'settings.css', 'logo.svg']) {
  files[name] = await readFile('src/' + name)
}
// The tiny toolbar mark has a wider stem and omits the pull chain.
const small = await readFile('src/logo-small.svg')
const manifest = JSON.parse(files['manifest.json'])
for (const [width, filename] of Object.entries({ ...manifest.icons, ...manifest.action.default_icon })) {
  const size = Number(width)
  const artwork = size <= 20 ? small : files['logo.svg']
  files[filename] = await sharp(artwork, { density: 288 }).resize(size).png().toBuffer()
}
const font = 'node_modules/@fontsource-variable/noto-sans/'
const faces = (await readFile(font + 'wght.css', 'utf8')).replaceAll('Noto Sans Variable', 'Noto Sans')
for (const [, name] of faces.matchAll(/url\(\.\/files\/([\w-]+\.woff2)\)/g)) {
  files[name] = await readFile(font + 'files/' + name)
}
files['settings.css'] = Buffer.concat([Buffer.from(faces.replaceAll('./files/', '') + '\n'), files['settings.css']])
files['Noto-Sans-license.txt'] = await readFile(font + 'LICENSE')
files['Readability-license.txt'] = await readFile('node_modules/@mozilla/readability/LICENSE.md')
files['Lucide-license.txt'] = await readFile('node_modules/lucide/LICENSE')
await mkdir(outdir, { recursive: true })
for (const [name, data] of Object.entries(files)) await writeFile(outdir + '/' + name, data)
await writeFile('lamplight.zip', zipSync(files, { level: 9 }))
console.log('Built unpacked extension/ and lamplight.zip')
