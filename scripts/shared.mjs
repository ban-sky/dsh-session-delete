// Shared helpers for the repository maintenance scripts (no dependencies).

import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const REGISTRY = 'https://registry.npmjs.org'
export const DSH_PACKAGE = '@deepseek-ai/dsh'

export async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'))
}

export async function writeJson(file, value) {
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`)
}

export async function readPackage(root = ROOT) {
  return readJson(resolve(root, 'package.json'))
}

/** npm registry package path: `@scope/name` → `@scope%2Fname`. */
export function registryPackagePath(name) {
  return name.replace('/', '%2F')
}

export function fetchWithTimeout(url, options = {}, timeoutMs = 30000) {
  return fetch(url, {
    ...options,
    headers: { 'user-agent': 'dsh-session-delete-maintenance', ...(options.headers ?? {}) },
    signal: AbortSignal.timeout(timeoutMs),
  })
}

export async function getPackageVersionMetadata(name, version) {
  const url = `${REGISTRY}/${registryPackagePath(name)}/${encodeURIComponent(version)}`
  const response = await fetchWithTimeout(url, { headers: { accept: 'application/json' } })
  if (!response.ok) {
    throw new Error(`npm registry: ${name}@${version} returned HTTP ${response.status}`)
  }
  return await response.json()
}

export async function getLatestTag() {
  const url = `${REGISTRY}/${registryPackagePath(DSH_PACKAGE)}`
  const response = await fetchWithTimeout(url, {
    headers: { accept: 'application/vnd.npm.install-v1+json' },
  })
  if (!response.ok) {
    throw new Error(`npm registry: ${DSH_PACKAGE} returned HTTP ${response.status}`)
  }
  const packument = await response.json()
  return packument?.['dist-tags']?.latest
}

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

export function isSemver(value) {
  return typeof value === 'string' && SEMVER_RE.test(value)
}

export function parseSemver(value) {
  const match = SEMVER_RE.exec(value)
  if (match === null) throw new Error(`not a SemVer version: ${JSON.stringify(value)}`)
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  }
}

/** Standard SemVer precedence comparison (build metadata is ignored). */
export function compareSemver(a, b) {
  const left = parseSemver(a)
  const right = parseSemver(b)
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1
  }
  const l = left.prerelease
  const r = right.prerelease
  if (l.length === 0 && r.length === 0) return 0
  if (l.length === 0) return 1
  if (r.length === 0) return -1
  const length = Math.max(l.length, r.length)
  for (let i = 0; i < length; i += 1) {
    const li = l[i]
    const ri = r[i]
    if (li === undefined) return -1
    if (ri === undefined) return 1
    const ln = /^\d+$/.test(li)
    const rn = /^\d+$/.test(ri)
    if (ln && rn) {
      const diff = Number(li) - Number(ri)
      if (diff !== 0) return diff < 0 ? -1 : 1
    } else if (ln !== rn) {
      return ln ? -1 : 1
    } else if (li !== ri) {
      return li < ri ? -1 : 1
    }
  }
  return 0
}

export function nextMinor(version) {
  const { major, minor } = parseSemver(version)
  return `${major}.${minor + 1}.0`
}

export function nextPatch(version) {
  const { major, minor, patch } = parseSemver(version)
  return `${major}.${minor}.${patch + 1}`
}

export function dateStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function log(message) {
  process.stdout.write(`${message}\n`)
}

/** Append `key=value` lines for the GitHub Actions step output. */
export async function emitOutputs(records) {
  const file = process.env.GITHUB_OUTPUT
  if (file === undefined || file.length === 0) return
  const lines = Object.entries(records)
    .map(([key, value]) => `${key}=${String(value).replace(/[\r\n]+/g, ' ')}`)
    .join('\n')
  await writeFile(file, `${lines}\n`, { flag: 'a' })
}
