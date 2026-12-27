// Pre-flight compatibility check for a target DSH release.
//
// This is the guard for the automatic adapter workflow: before the plugin
// adopts a newer DSH version, download the published packages that make up
// that release from npm and verify that the surfaces dsh-session-delete relies
// on still exist in their published source. A breaking upstream change makes
// the check fail with a concrete list, so the workflow opens an issue instead
// of tagging a broken "adapted" release.

import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  DSH_PACKAGE,
  ROOT,
  emitOutputs,
  getPackageVersionMetadata,
  isSemver,
  log,
  readPackage,
} from './shared.mjs'

/**
 * Surfaces the plugin depends on, checked against the published `src/` of
 * each @deepseek-ai package. Patterns target stable API facts (class names,
 * method names, field names, protocol literals) rather than implementation
 * details, so ordinary refactors pass and real contract breaks fail.
 */
export const CONTRACTS = [
  {
    pkg: '@deepseek-ai/dsh-session-persistence',
    checks: [
      ['abstract SessionPersistence service', /abstract class SessionPersistence\b/],
      ['stat() lookup', /abstract stat\(/],
      ['snapshot location field', /location\?: SessionLocation/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-session-persistence-jsonl',
    checks: [
      ['JsonlSessionPersistence class', /class JsonlSessionPersistence\b/],
      ['config.root string option', /root:\s*string/],
      ['locate() returns a SessionLocation', /locate\(\s*meta[^)]*\)\s*:\s*SessionLocation/],
      ["jsonl location kind literal", /kind:\s*'jsonl'/],
      ['tracker writers map', /writers\s*=\s*new Map/],
      ['tracker pendingOf()', /pendingOf\(/],
      ['pending map delete', /pending\.delete\(/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-session-persistence-sqlite',
    checks: [
      ['SqliteSessionPersistence class', /class SqliteSessionPersistence\b/],
      ['private config root field', /rootPath\b/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-session-store',
    checks: [
      ['SessionStore class', /class SessionStore\b/],
      ['entry detach capability', /detachEntered\(entry/],
      ['store map lookup', /this\.store\.get\(/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-workspace',
    checks: [
      ['WorkspaceRegistry class', /class WorkspaceRegistry\b/],
      ['archiveSession(sessionId)', /archiveSession\(sessionId: SessionId/],
      ['unarchiveSession(sessionId)', /unarchiveSession\(sessionId: SessionId/],
      ['stopActivity option', /stopActivity\?: boolean/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-client-ui-workspace',
    checks: [
      ['client archiveSession(sessionId)', /archiveSession\(sessionId: SessionId/],
      ['client unarchiveSession(sessionId)', /unarchiveSession\(sessionId: SessionId/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-client-connection',
    checks: [
      ['HostConnectionService class', /class HostConnectionService\b/],
      ['exact Fetch route registration', /registerFetchRoute\(/],
      ['client createWebConnectionRpc()', /function createWebConnectionRpc/],
      ['client rpc.call()', /async call\(channel, endpoint, payload, signal\)/],
      ["client-request envelope", /type:\s*'client-request'/],
      ["server-response envelope", /server-response/],
      ["'connection' client service", /ctx\.provide\('connection'/],
      ['host fetch route register hook', /register:\s*route\s*=>\s*this\.registerFetchRoute/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-client-ui-context-menu',
    checks: [
      ['contextMenus.register()', /register<K extends keyof ContextMenuTargetMap>/],
      ['MenuContribution type', /MenuContribution<K>/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-client-locale',
    checks: [
      ['locale.register()', /register\(ns: string/],
      ['locale.bind()', /bind\(ns: string\)/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-client-ui-slots',
    checks: [
      ['SlotCore class', /class SlotCore\b/],
      ['slots.register()', /register\(options: ErasedOptions/],
    ],
  },
]

async function collectSource(dir) {
  let output = ''
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) output += await collectSource(full)
    else if (entry.isFile() && /\.(?:ts|tsx|js|mjs|cjs)$/.test(entry.name)) output += `\n${await readFile(full, 'utf8')}`
  }
  return output
}

async function fetchTarball(url, file) {
  const response = await fetch(url, {
    headers: { 'user-agent': 'dsh-session-delete-maintenance' },
    signal: AbortSignal.timeout(60000),
  })
  if (!response.ok) throw new Error(`tarball download failed (HTTP ${response.status}): ${url}`)
  await writeFile(file, Buffer.from(await response.arrayBuffer()))
}

/**
 * Check every contract package for one DSH release.
 *
 * @param {string} target
 * @param {{registryRoot?: string, workDir?: string}} [options]
 * @returns {Promise<{target: string, packages: Array<{pkg: string, version: string, passed: number, failed: string[]}>}>}
 */
export async function checkDshVersion(target, options = {}) {
  if (!isSemver(target)) throw new Error(`target DSH version is not SemVer: ${JSON.stringify(target)}`)
  const workDir = options.workDir ?? (await mkdtemp(join(tmpdir(), 'dsh-session-delete-check-')))
  const cleanup = options.workDir === undefined
  const packages = []
  try {
    const meta = await getPackageVersionMetadata(DSH_PACKAGE, target)
    const releaseDeps = { ...(meta.dependencies ?? {}), ...(meta.peerDependencies ?? {}) }
    for (const contract of CONTRACTS) {
      const version = releaseDeps[contract.pkg] ?? target
      const metadata = await getPackageVersionMetadata(contract.pkg, version)
      const tarball = metadata?.dist?.tarball
      if (typeof tarball !== 'string') {
        throw new Error(`${contract.pkg}@${version} has no dist.tarball in registry metadata`)
      }
      const slug = contract.pkg.replace(/^@/, '').replace(/[\\/]/g, '-')
      const dir = join(workDir, slug)
      const tgz = join(workDir, `${slug}.tgz`)
      await fetchTarball(tarball, tgz)
      await mkdir(dir, { recursive: true })
      execFileSync('tar', ['-xzf', tgz, '-C', dir], { stdio: 'pipe' })
      const source = await collectSource(join(dir, 'package', 'src'))
      const failed = []
      let passed = 0
      for (const [name, pattern] of contract.checks) {
        if (pattern.test(source)) passed += 1
        else failed.push(name)
      }
      packages.push({ pkg: contract.pkg, version, passed, failed })
    }
    return { target, packages }
  } finally {
    if (cleanup) await rm(workDir, { recursive: true, force: true })
  }
}

async function main() {
  const argv = process.argv.slice(2)
  const index = argv.indexOf('--version')
  const rootDir = ROOT
  let target = index === -1 ? undefined : argv[index + 1]
  if (target === undefined) {
    const manifest = await readPackage(rootDir)
    target = manifest.dshVersion
  }
  target = String(target).replace(/^v/, '')
  const result = await checkDshVersion(target)
  let failed = 0
  for (const row of result.packages) {
    if (row.failed.length === 0) {
      log(`ok   ${row.pkg}@${row.version} (${row.passed} contract points)`)
    } else {
      failed += row.failed.length
      log(`FAIL ${row.pkg}@${row.version}`)
      for (const name of row.failed) log(`     - missing: ${name}`)
    }
  }
  await emitOutputs({ target, checked: result.packages.length, failed })
  if (failed > 0) {
    throw new Error(`DSH ${target} no longer satisfies ${failed} plugin contract point(s); see the list above`)
  }
  log(`Checked @deepseek-ai/dsh@${target}: all ${result.packages.length} packages satisfy the plugin contract.`)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
