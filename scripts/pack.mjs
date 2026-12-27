// Build the installable npm tarball and its SHA-256 checksum.
//
// Output: dist/dsh-session-delete-<version>.tgz and
// dist/dsh-session-delete-<version>.tgz.sha256. This script is intentionally
// dependency-free so it runs identically on Linux, macOS, and Windows runners.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT, emitOutputs, log, readPackage } from './shared.mjs'

async function exists(file) {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

async function expandFiles(rootDir, pattern) {
  if (!pattern.includes('*')) return (await exists(resolve(rootDir, pattern))) ? [pattern] : []
  const slash = pattern.lastIndexOf('/')
  const dir = resolve(rootDir, pattern.slice(0, slash))
  const re = new RegExp(
    `^${pattern
      .slice(slash + 1)
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '[^/]*')}$`,
  )
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter((entry) => entry.isFile() && re.test(entry.name))
    .map((entry) => `${pattern.slice(0, slash + 1)}${entry.name}`)
}

export function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

/**
 * Pack the package into `dist/` and write its checksum file.
 *
 * @param {{rootDir?: string}} [options]
 * @returns {Promise<{version: string, tarball: string, sha256: string, sha256File: string}>}
 */
export async function pack({ rootDir = ROOT } = {}) {
  const manifest = await readPackage(rootDir)
  if (typeof manifest.version !== 'string' || manifest.version.length === 0) {
    throw new Error('package.json has no version')
  }

  const files = new Set(['package.json'])
  for (const pattern of manifest.files ?? []) {
    const matched = await expandFiles(rootDir, pattern)
    if (matched.length === 0) throw new Error(`package.json files entry matches nothing: ${pattern}`)
    for (const file of matched) files.add(file)
  }
  if (await exists(resolve(rootDir, 'LICENSE'))) files.add('LICENSE')
  for (const file of files) {
    if (!(await exists(resolve(rootDir, file)))) throw new Error(`cannot pack missing file: ${file}`)
  }

  const staging = await mkdtemp(resolve(tmpdir(), 'dsh-session-delete-pack-'))
  try {
    const packageDir = resolve(staging, 'package')
    for (const file of [...files].sort()) {
      const target = resolve(packageDir, file)
      await mkdir(dirname(target), { recursive: true })
      await copyFile(resolve(rootDir, file), target)
    }

    const distDir = resolve(rootDir, 'dist')
    await mkdir(distDir, { recursive: true })
    const name = `dsh-session-delete-${manifest.version}.tgz`
    const tarball = resolve(distDir, name)
    const temporary = resolve(distDir, `.${name}.tmp-${process.pid}`)
    execFileSync('tar', ['-czf', temporary, '-C', staging, 'package'], { stdio: 'pipe' })
    await rename(temporary, tarball)

    const buffer = await readFile(tarball)
    const hash = sha256(buffer)
    const sha256File = `${tarball}.sha256`
    await writeFile(sha256File, `${hash}  ${name}\n`)

    return {
      version: manifest.version,
      tarball: relative(rootDir, tarball).split('\\').join('/'),
      sha256: hash,
      sha256File: relative(rootDir, sha256File).split('\\').join('/'),
    }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

async function main() {
  const result = await pack()
  await emitOutputs({
    version: result.version,
    tarball: result.tarball,
    sha256: result.sha256,
    sha256_file: result.sha256File,
  })
  log(`packed ${result.tarball}`)
  log(`sha256 ${result.sha256} (${result.sha256File})`)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
