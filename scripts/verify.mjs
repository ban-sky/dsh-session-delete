// Static repository checks (no network, no dependencies).

import { execFileSync } from 'node:child_process'
import { access, readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { ROOT, isSemver, readPackage } from './shared.mjs'

const REQUIRED_SOURCE_FILES = [
  'index.js',
  'client.js',
  'cordis.patch.yml',
  'locale/zh.json',
  'locale/en.json',
  'icon.svg',
  'README.md',
  'README.zh-CN.md',
  'INSTALL.zh-CN.md',
  'CHANGELOG.md',
  'docs/deletion-rules.zh-CN.md',
  'scripts/version.mjs',
  'scripts/check-dsh.mjs',
  'scripts/verify.mjs',
  'scripts/pack.mjs',
  'scripts/check-artifact.mjs',
  'scripts/shared.mjs',
]

async function exists(file) {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

function fail(message, failures) {
  failures.push(message)
}

async function expandFiles(rootDir, pattern) {
  if (!pattern.includes('*')) return (await exists(resolve(rootDir, pattern))) ? [pattern] : []
  const dir = resolve(rootDir, pattern.slice(0, pattern.lastIndexOf('/')))
  const re = new RegExp(`^${pattern.slice(pattern.lastIndexOf('/') + 1).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`)
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter((entry) => entry.isFile() && re.test(entry.name))
    .map((entry) => `${pattern.slice(0, pattern.lastIndexOf('/') + 1)}${entry.name}`)
}

async function main() {
  const failures = []
  const manifest = await readPackage(ROOT)

  // 1. Manifest identity and SemVer.
  if (manifest.name !== 'dsh-session-delete') fail('package.json name must be dsh-session-delete', failures)
  if (!isSemver(manifest.version)) fail(`package.json version is not SemVer: ${manifest.version}`, failures)
  if (!isSemver(manifest.dshVersion)) fail(`package.json dshVersion is not SemVer: ${manifest.dshVersion}`, failures)
  if (manifest.engines?.dsh !== `^${manifest.dshVersion}`) {
    fail(`engines.dsh must be "^${manifest.dshVersion}", got ${JSON.stringify(manifest.engines?.dsh)}`, failures)
  }
  if (typeof manifest.engines?.node !== 'string' || manifest.engines.node.length === 0) {
    fail('package.json engines.node is missing', failures)
  }

  // 2. Plugin manifest surfaces still used by client.js / index.js.
  if (manifest.dsh?.manifestVersion !== 1) fail('dsh.manifestVersion must stay 1', failures)
  if (manifest.dsh?.bundle?.patch !== './cordis.patch.yml') fail('dsh.bundle.patch must point at ./cordis.patch.yml', failures)
  if (manifest.dsh?.client?.platform !== 'web') fail('dsh.client.platform must be web (shared by Web/Desktop)', failures)
  if (manifest.dsh?.client?.immediately !== true) fail('dsh.client.immediately must stay true', failures)
  for (const dep of [
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-ui-slots',
    '@deepseek-ai/dsh-client-ui-workspace',
  ]) {
    if (!manifest.dsh?.client?.inject?.includes(dep)) fail(`dsh.client.inject must include ${dep}`, failures)
  }

  // 3. Required files and export/file whitelists.
  for (const relative of REQUIRED_SOURCE_FILES) {
    if (!(await exists(resolve(ROOT, relative)))) fail(`required file is missing: ${relative}`, failures)
  }
  for (const [key, target] of Object.entries(manifest.exports ?? {})) {
    for (const file of await expandFiles(ROOT, target)) {
      if (!(await exists(resolve(ROOT, file)))) fail(`export ${key} points at a missing file: ${file}`, failures)
    }
  }
  for (const target of Object.values(manifest.exports ?? {})) {
    if ((await expandFiles(ROOT, target)).length === 0) fail(`export target matches no files: ${target}`, failures)
  }
  const shipped = new Set()
  for (const pattern of manifest.files ?? []) {
    const matched = await expandFiles(ROOT, pattern)
    if (matched.length === 0) fail(`package.json files entry matches nothing: ${pattern}`, failures)
    for (const file of matched) shipped.add(file)
  }
  for (const required of [
    'index.js',
    'client.js',
    'cordis.patch.yml',
    'locale/zh.json',
    'locale/en.json',
    'icon.svg',
    'README.md',
    'README.zh-CN.md',
    'INSTALL.zh-CN.md',
    'CHANGELOG.md',
    'docs/deletion-rules.zh-CN.md',
  ]) {
    if (!shipped.has(required)) fail(`package.json files must ship ${required}`, failures)
  }

  // 4. Config and locale files.
  const patch = await readFile(resolve(ROOT, 'cordis.patch.yml'), 'utf8')
  if (!/name:\s*['"]?dsh-session-delete['"]?/.test(patch)) fail('cordis.patch.yml must insert dsh-session-delete', failures)
  for (const locale of ['zh', 'en']) {
    const parsed = JSON.parse(await readFile(resolve(ROOT, `locale/${locale}.json`), 'utf8'))
    if (typeof parsed?.meta?.title !== 'string' || typeof parsed?.meta?.description !== 'string') {
      fail(`locale/${locale}.json must define meta.title and meta.description`, failures)
    }
  }

  // 5. Source markers for both transports and the 0.3 persistence behavior.
  const host = await readFile(resolve(ROOT, 'index.js'), 'utf8')
  for (const [name, pattern] of [
    ['exact fetch route registration', /connection\.fetch\.register\(/],
    ['legacy payload support', /readRpcRequest\(/],
    ['RPC response envelope', /type:\s*'server-response'/],
    ['snapshot.location handling', /location\.kind !== 'jsonl'/],
    ['SQLite backend refusal', /unsupported-backend/],
    ['detach via entry.detach', /entry\.detach\(\)/],
  ]) {
    if (!pattern.test(host)) fail(`index.js is missing: ${name}`, failures)
  }
  const client = await readFile(resolve(ROOT, 'client.js'), 'utf8')
  for (const [name, pattern] of [
    ['connection.rpc.call transport', /rpc\.call\('\/api', 'session-delete'/],
    ['relative fetch fallback', /fetch\(ROUTE,/],
    ['unsupported-backend message', /error\.unsupported-backend/],
  ]) {
    if (!pattern.test(client)) fail(`client.js is missing: ${name}`, failures)
  }

  // 6. JS syntax.
  const jsFiles = ['index.js', 'client.js']
  for (const dir of ['scripts', 'tests']) {
    try {
      for (const entry of await readdir(resolve(ROOT, dir))) {
        if (/\.(?:mjs|js)$/.test(entry)) jsFiles.push(`${dir}/${entry}`)
      }
    } catch {
      // Optional directory.
    }
  }
  for (const file of jsFiles) {
    try {
      execFileSync(process.execPath, ['--check', resolve(ROOT, file)], { stdio: 'pipe' })
    } catch (error) {
      fail(`syntax check failed for ${file}: ${error.stderr?.toString().trim() ?? error.message}`, failures)
    }
  }

  // 7. Documentation keeps the same version and compatibility target.
  const version = manifest.version
  const dshVersion = manifest.dshVersion
  const tarball = `dsh-session-delete-${version}.tgz`
  const english = await readFile(resolve(ROOT, 'README.md'), 'utf8')
  const chinese = await readFile(resolve(ROOT, 'README.zh-CN.md'), 'utf8')
  const install = await readFile(resolve(ROOT, 'INSTALL.zh-CN.md'), 'utf8')
  const rules = await readFile(resolve(ROOT, 'docs/deletion-rules.zh-CN.md'), 'utf8')
  const changelog = await readFile(resolve(ROOT, 'CHANGELOG.md'), 'utf8')
  if (!english.includes(tarball)) fail(`README.md does not reference ${tarball}`, failures)
  if (!chinese.includes(tarball)) fail(`README.zh-CN.md does not reference ${tarball}`, failures)
  if (!install.includes(tarball)) fail(`INSTALL.zh-CN.md does not reference ${tarball}`, failures)
  if (!english.includes('README.zh-CN.md')) fail('README.md must link README.zh-CN.md', failures)
  if (!chinese.includes('README.md')) fail('README.zh-CN.md must link README.md', failures)
  for (const [name, text] of [['README.md', english], ['README.zh-CN.md', chinese], ['INSTALL.zh-CN.md', install], ['docs/deletion-rules.zh-CN.md', rules]]) {
    if (!text.includes(dshVersion)) fail(`${name} does not mention DSH ${dshVersion}`, failures)
  }
  if (!changelog.includes(`## ${version}`)) fail(`CHANGELOG.md has no "## ${version}" entry`, failures)

  if (failures.length > 0) {
    for (const message of failures) console.error(`FAIL ${message}`)
    throw new Error(`${failures.length} verification check(s) failed`)
  }
  console.log(`verify: ok (version ${version}, DSH ${dshVersion}, ${jsFiles.length} JS files)`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
