import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'

const data = JSON.parse(execFileSync('cargo', [
  'metadata', '--format-version', '1', '--locked', ...(process.argv.includes('--offline')?['--offline']:[]), '--filter-platform', 'x86_64-pc-windows-msvc',
], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
const version = data.packages.find((p) => p.id === data.resolve.root).version
if (version !== JSON.parse(readFileSync('tauri.conf.json', 'utf8')).version)
  throw Error('Cargo.toml and tauri.conf.json must use the same version')
const parts = [
  'Soundweave for Windows ' + version,
  'Includes modified portions of RustMusic, copyright 2026 LingyunStudio (RustMusic).',
  'Source https://github.com/LingyunStudio/RustMusic/tree/94627ec362cae1f1912e72ccf9a597fad02f9da4',
  'See LICENSE-RustMusic.txt for the Apache License, Version 2.0.',
  'Changes include integration with a new app and storage layer, adding playlist editing,',
  'validating complete playlist data, rejecting preview streams and omitting unused modules.',
  'Third-party packages in the Windows build graph follow. Source links refer to the precise crate releases.',
]
const texts = new Map()
for (const pkg of data.packages.filter((p) => p.source)) {
  const dir = dirname(pkg.manifest_path)
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && /^(licen[cs]e|copying|copyright|notice|unlicense|authors)(\b|_)/i.test(f.name))
    .map((f) => f.name)
  if (pkg.license_file && !files.includes(pkg.license_file)) files.push(pkg.license_file)
  const refs = []
  for (const file of files) {
    const body = readFileSync(join(dir, file), 'utf8').trim().replace(/\r\n/g, '\n')
    if (!texts.has(body)) texts.set(body, texts.size + 1)
    refs.push(file + ' [' + texts.get(body) + ']')
  }
  parts.push('', pkg.name + ' ' + pkg.version + '   ' + (pkg.license || ''), pkg.authors.join(', '),
    'https://crates.io/crates/' + pkg.name + '/' + pkg.version, refs.join('   '))
}
for (const [body, ref] of texts) parts.push('', '------------------- [' + ref + '] -------------------', body)
writeFileSync('dist/THIRD-PARTY-NOTICES.txt', parts.join('\r\n'))
