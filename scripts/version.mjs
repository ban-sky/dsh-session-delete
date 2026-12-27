// Version maintenance for dsh-session-delete.
//
// The plugin uses its own SemVer. `dshVersion` records the DSH release the
// current source was checked against; a newer official `latest` release bumps
// the plugin minor version and refreshes every version reference in docs so
// the repository never advertises a stale compatibility target.

import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  DSH_PACKAGE,
  ROOT,
  compareSemver,
  dateStamp,
  emitOutputs,
  getLatestTag,
  isSemver,
  log,
  nextMinor,
  nextPatch,
  readPackage,
  writeJson,
} from './shared.mjs'

export const DOC_FILES = ['README.md', 'README.zh-CN.md', 'INSTALL.zh-CN.md', 'docs/deletion-rules.zh-CN.md']

export function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Fetch the official `latest` dist-tag of `@deepseek-ai/dsh`. */
export async function fetchLatestDshVersion() {
  const latest = await getLatestTag()
  if (!isSemver(latest)) {
    throw new Error(`${DSH_PACKAGE} has no valid latest dist-tag: ${JSON.stringify(latest)}`)
  }
  return latest
}

/** Rewrite tarball names and release URLs that carry the plugin version. */
export function rewriteVersionRefs(text, oldVersion, newVersion) {
  if (oldVersion === newVersion) return text
  return text
    .split(`dsh-session-delete-${oldVersion}.tgz`)
    .join(`dsh-session-delete-${newVersion}.tgz`)
    .replace(
      new RegExp(`(releases/(?:download|tag)/v)${escapeRegExp(oldVersion)}(?=[/"'\\s)])`, 'g'),
      `$1${newVersion}`,
    )
}

/** Rewrite every plain mention of the DSH compatibility target. */
export function rewriteDshRefs(text, oldDshVersion, newDshVersion) {
  if (oldDshVersion === newDshVersion) return text
  return text.split(oldDshVersion).join(newDshVersion)
}

/** Extract the CHANGELOG section for one version (used for Release notes). */
export function changelogSection(text, version) {
  const header = `## ${version}`
  const start = text.indexOf(header)
  if (start === -1) throw new Error(`CHANGELOG.md has no "${header}" entry`)
  const next = text.indexOf('\n## ', start + header.length)
  const end = next === -1 ? text.length : next
  return `${text.slice(start, end).trim()}\n`
}

function insertChangelogEntry(text, section) {
  if (!text.startsWith('# Changelog')) {
    throw new Error('CHANGELOG.md must start with "# Changelog"')
  }
  const index = text.indexOf('\n\n')
  if (index === -1) return `${text}\n\n${section}\n`
  return `${text.slice(0, index + 2)}${section}\n\n${text.slice(index + 2)}`
}

async function updateDocs(rootDir, { oldVersion, newVersion, oldDshVersion, newDshVersion, changelogSection }) {
  const changedFiles = []
  for (const relative of DOC_FILES) {
    const file = resolve(rootDir, relative)
    let text
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      throw error
    }
    const next = rewriteDshRefs(rewriteVersionRefs(text, oldVersion, newVersion), oldDshVersion, newDshVersion)
    if (next !== text) {
      await writeFile(file, next)
      changedFiles.push(relative)
    }
  }
  const changelogFile = resolve(rootDir, 'CHANGELOG.md')
  const changelog = await readFile(changelogFile, 'utf8')
  const nextChangelog = insertChangelogEntry(changelog, changelogSection)
  await writeFile(changelogFile, nextChangelog)
  changedFiles.push('CHANGELOG.md')
  return changedFiles
}

/**
 * Adopt a newer DSH release as the compatibility target.
 *
 * @param {{rootDir?: string, target: string, date?: Date}} options
 * @returns {Promise<{changed: boolean, version: string, previousVersion: string, dshVersion: string, previousDshVersion: string, changedFiles: string[]}>}
 */
export async function updateDshTarget({ rootDir = ROOT, target, date = new Date() }) {
  if (!isSemver(target)) throw new Error(`target DSH version is not SemVer: ${JSON.stringify(target)}`)
  const manifest = await readPackage(rootDir)
  if (!isSemver(manifest.version)) throw new Error(`package.json version is not SemVer: ${JSON.stringify(manifest.version)}`)
  if (!isSemver(manifest.dshVersion)) {
    throw new Error(`package.json has no valid dshVersion field: ${JSON.stringify(manifest.dshVersion)}`)
  }
  const previousDshVersion = manifest.dshVersion
  if (compareSemver(target, previousDshVersion) <= 0) {
    return {
      changed: false,
      version: manifest.version,
      previousVersion: manifest.version,
      dshVersion: previousDshVersion,
      previousDshVersion,
      changedFiles: [],
    }
  }

  const previousVersion = manifest.version
  const version = nextMinor(previousVersion)
  const stamp = dateStamp(date)
  const changedFiles = await updateDocs(rootDir, {
    oldVersion: previousVersion,
    newVersion: version,
    oldDshVersion: previousDshVersion,
    newDshVersion: target,
    changelogSection: [
      `## ${version} — ${stamp}`,
      '',
      '### Changed',
      '',
      `- Automatically adapted to DSH ${target} after the plugin contract checks passed: bumped \`dshVersion\`, \`engines.dsh\`, release links, and install examples.`,
    ].join('\n'),
  })

  manifest.version = version
  manifest.dshVersion = target
  manifest.engines = { ...(manifest.engines ?? {}), dsh: `^${target}` }
  await writeJson(resolve(rootDir, 'package.json'), manifest)
  changedFiles.unshift('package.json')

  return {
    changed: true,
    version,
    previousVersion,
    dshVersion: target,
    previousDshVersion,
    changedFiles,
  }
}

/**
 * Bump the plugin patch version for a manual bug/documentation fix.
 *
 * @param {{rootDir?: string, note?: string, date?: Date}} options
 */
export async function bumpPatch({ rootDir = ROOT, note = 'Maintenance release.', date = new Date() }) {
  const manifest = await readPackage(rootDir)
  if (!isSemver(manifest.version)) throw new Error(`package.json version is not SemVer: ${JSON.stringify(manifest.version)}`)
  const previousVersion = manifest.version
  const version = nextPatch(previousVersion)
  const changedFiles = await updateDocs(rootDir, {
    oldVersion: previousVersion,
    newVersion: version,
    oldDshVersion: manifest.dshVersion ?? '',
    newDshVersion: manifest.dshVersion ?? '',
    changelogSection: [`## ${version} — ${dateStamp(date)}`, '', '### Fixed', '', `- ${note}`].join('\n'),
  })
  manifest.version = version
  await writeJson(resolve(rootDir, 'package.json'), manifest)
  changedFiles.unshift('package.json')
  return { changed: true, version, previousVersion, changedFiles }
}

function optionValue(argv, name) {
  const index = argv.indexOf(name)
  if (index === -1) return undefined
  return argv[index + 1]
}

async function main() {
  const [command = 'help', ...argv] = process.argv.slice(2)
  if (command === 'detect') {
    log(await fetchLatestDshVersion())
    return
  }
  if (command === 'update-dsh') {
    const target = optionValue(argv, '--target') ?? (argv[0]?.startsWith('--') ? undefined : argv[0]) ?? (await fetchLatestDshVersion())
    const result = await updateDshTarget({ target })
    const outputs = {
      changed: result.changed,
      version: result.version,
      previous_version: result.previousVersion,
      dsh_version: result.dshVersion,
      previous_dsh_version: result.previousDshVersion,
    }
    await emitOutputs(outputs)
    if (result.changed) {
      log(`Adapted ${result.previousVersion} -> ${result.version} for DSH ${result.previousDshVersion} -> ${result.dshVersion}`)
      log(`Updated: ${result.changedFiles.join(', ')}`)
    } else {
      log(`DSH ${result.dshVersion} is already the current target; nothing to do.`)
    }
    return
  }
  if (command === 'notes') {
    const version = optionValue(argv, '--version') ?? (await readPackage()).version
    const changelog = await readFile(resolve(ROOT, 'CHANGELOG.md'), 'utf8')
    process.stdout.write(changelogSection(changelog, version))
    return
  }
  if (command === 'bump-patch') {
    const note = optionValue(argv, '--note')
    const result = await bumpPatch(note === undefined ? {} : { note })
    await emitOutputs({ changed: result.changed, version: result.version, previous_version: result.previousVersion })
    log(`Bumped ${result.previousVersion} -> ${result.version}`)
    log(`Updated: ${result.changedFiles.join(', ')}`)
    return
  }
  log('Usage: node scripts/version.mjs <detect|update-dsh [--target X]|bump-patch [--note text]|notes [--version X]>')
  if (command === 'help') return
  process.exitCode = 2
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
