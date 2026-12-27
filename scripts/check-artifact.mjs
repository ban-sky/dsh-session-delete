// Verify the packed tarball: checksum, file list, and embedded manifest.
//
// This runs after `npm run pack` in CI and before any Release upload, so a
// broken or mislabeled artifact never reaches a published tag.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT, log, readPackage } from './shared.mjs'

const REQUIRED_ENTRIES = [
  'package/package.json',
  'package/index.js',
  'package/client.js',
  'package/cordis.patch.yml',
  'package/locale/zh.json',
  'package/locale/en.json',
  'package/icon.svg',
  'package/README.md',
  'package/README.zh-CN.md',
  'package/INSTALL.zh-CN.md',
  'package/CHANGELOG.md',
  'package/docs/deletion-rules.zh-CN.md',
]

const FORBIDDEN_PREFIXES = ['package/scripts/', 'package/tests/', 'package/.github/', 'package/.git/', 'package/node_modules/']

/**
 * @param {{rootDir?: string, version?: string}} [options]
 */
export async function checkArtifact({ rootDir = ROOT, version } = {}) {
  const manifest = await readPackage(rootDir)
  const targetVersion = version ?? manifest.version
  const name = `dsh-session-delete-${targetVersion}.tgz`
  const distDir = resolve(rootDir, 'dist')
  const tarball = resolve(distDir, name)
  const sha256File = `${tarball}.sha256`

  let checksumText
  try {
    checksumText = await readFile(sha256File, 'utf8')
  } catch {
    throw new Error(`missing checksum file: dist/${name}.sha256 (run npm run pack first)`)
  }
  const expected = /^([0-9a-f]{64})\s+\*?(.+?)\s*$/m.exec(checksumText.trim())
  if (expected === null) throw new Error(`malformed checksum file: dist/${name}.sha256`)
  if (expected[2] !== name) throw new Error(`checksum file names ${expected[2]}, expected ${name}`)
  const buffer = await readFile(tarball)
  const actual = createHash('sha256').update(buffer).digest('hex')
  if (actual !== expected[1]) throw new Error(`SHA-256 mismatch for ${name}: file ${actual}, manifest ${expected[1]}`)

  const listing = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 })
  const entries = listing
    .split(/\r?\n/)
    .map((line) => line.replace(/^\.\//, '').replace(/\/$/, ''))
    .filter((line) => line.length > 0 && line !== 'package')
  if (entries.length === 0) throw new Error(`${name} is empty`)
  for (const required of REQUIRED_ENTRIES) {
    if (!entries.includes(required)) throw new Error(`${name} is missing ${required}`)
  }
  for (const entry of entries) {
    for (const prefix of FORBIDDEN_PREFIXES) {
      if (entry.startsWith(prefix)) throw new Error(`${name} must not contain ${entry}`)
    }
  }

  const embeddedText = execFileSync('tar', ['-xzf', tarball, '-O', 'package/package.json'], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  })
  const embedded = JSON.parse(embeddedText)
  if (embedded.name !== 'dsh-session-delete') throw new Error(`embedded name is ${embedded.name}`)
  if (embedded.version !== targetVersion) {
    throw new Error(`embedded version is ${embedded.version}, expected ${targetVersion}`)
  }
  if (embedded.dshVersion !== manifest.dshVersion) {
    throw new Error(`embedded dshVersion is ${embedded.dshVersion}, expected ${manifest.dshVersion}`)
  }
  for (const key of ['bundle', 'client', 'manifestVersion']) {
    if (JSON.stringify(embedded.dsh?.[key]) !== JSON.stringify(manifest.dsh?.[key])) {
      throw new Error(`embedded dsh.${key} does not match package.json`)
    }
  }

  log(`artifact ok: ${name} (${buffer.length} bytes, sha256 ${actual})`)
  return { tarball: `dist/${name}`, sha256File: `dist/${name}.sha256`, sha256: actual, entries }
}

async function main() {
  const argv = process.argv.slice(2)
  const index = argv.indexOf('--version')
  const version = index === -1 ? undefined : argv[index + 1]
  await checkArtifact(version === undefined ? {} : { version })
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
