import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { compareSemver, isSemver, nextMinor, nextPatch } from '../scripts/shared.mjs'
import {
  bumpPatch,
  fetchLatestDshVersion,
  rewriteDshRefs,
  rewriteVersionRefs,
  updateDshTarget,
} from '../scripts/version.mjs'
import { checkDshVersion, CONTRACTS } from '../scripts/check-dsh.mjs'

test('SemVer helpers follow standard precedence and bumps', () => {
  assert.equal(compareSemver('0.3.0-rc.5', '0.3.0-rc.10') < 0, true)
  assert.equal(compareSemver('0.3.0-rc.5', '0.3.0-rc.5') === 0, true)
  assert.equal(compareSemver('0.3.0-rc.5', '0.3.0') < 0, true)
  assert.equal(compareSemver('0.3.0', '0.4.0-rc.1') < 0, true)
  assert.equal(compareSemver('0.4.0-rc.1', '0.3.0') > 0, true)
  assert.equal(compareSemver('1.0.0+build.1', '1.0.0+build.2') === 0, true)
  assert.equal(isSemver('1.2.0'), true)
  assert.equal(isSemver('1.2'), false)
  assert.equal(nextMinor('1.2.3'), '1.3.0')
  assert.equal(nextPatch('1.2.3'), '1.2.4')
  assert.equal(nextPatch('0.3.0-rc.5'), '0.3.1')
})

test('version reference rewriting only touches plugin/dsh references', () => {
  const text = [
    'wget https://github.com/ban-sky/dsh-session-delete/releases/download/v1.2.0/dsh-session-delete-1.2.0.tgz',
    'sha256sum dsh-session-delete-1.2.0.tgz',
    'see releases/tag/v1.2.0',
    'install package dsh-session-delete@1.2.0',
  ].join('\n')
  const next = rewriteVersionRefs(text, '1.2.0', '1.3.0')
  assert.equal(
    next,
    [
      'wget https://github.com/ban-sky/dsh-session-delete/releases/download/v1.3.0/dsh-session-delete-1.3.0.tgz',
      'sha256sum dsh-session-delete-1.3.0.tgz',
      'see releases/tag/v1.3.0',
      'install package dsh-session-delete@1.2.0',
    ].join('\n'),
  )
  assert.equal(rewriteDshRefs('DSH 0.3.0-rc.5 兼容', '0.3.0-rc.5', '0.4.0-rc.1'), 'DSH 0.4.0-rc.1 兼容')
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsd-version-'))
  await mkdir(join(root, 'docs'), { recursive: true })
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify(
      {
        name: 'dsh-session-delete',
        version: '1.2.0',
        dshVersion: '0.3.0-rc.5',
        engines: { node: '>=20', dsh: '^0.3.0-rc.5' },
      },
      null,
      2,
    ) + '\n',
  )
  await writeFile(
    join(root, 'README.md'),
    'DSH 0.3.0-rc.5 support\nhttps://github.com/ban-sky/dsh-session-delete/releases/download/v1.2.0/dsh-session-delete-1.2.0.tgz\n',
  )
  await writeFile(join(root, 'README.zh-CN.md'), '适配 DSH 0.3.0-rc.5\nhttps://github.com/ban-sky/dsh-session-delete/releases/tag/v1.2.0\n')
  await writeFile(join(root, 'INSTALL.zh-CN.md'), 'DSH 0.3.0-rc.5\ndsh-session-delete-1.2.0.tgz\n')
  await writeFile(join(root, 'docs/deletion-rules.zh-CN.md'), 'DSH 0.3.0-rc.5 规则\n')
  await writeFile(join(root, 'CHANGELOG.md'), '# Changelog\n\n## 1.2.0 — 2026-12-27\n\n### Added\n\n- Initial.\n')
  return root
}

test('updateDshTarget bumps the plugin minor version and refreshes docs', async () => {
  const root = await fixture()
  try {
    const result = await updateDshTarget({ rootDir: root, target: '0.4.0-rc.1', date: new Date(2026, 0, 2) })
    assert.equal(result.changed, true)
    assert.equal(result.previousVersion, '1.2.0')
    assert.equal(result.version, '1.3.0')
    assert.equal(result.dshVersion, '0.4.0-rc.1')
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    assert.equal(manifest.version, '1.3.0')
    assert.equal(manifest.dshVersion, '0.4.0-rc.1')
    assert.equal(manifest.engines.dsh, '^0.4.0-rc.1')
    assert.equal(manifest.engines.node, '>=20')
    const readme = await readFile(join(root, 'README.md'), 'utf8')
    assert.match(readme, /DSH 0\.4\.0-rc\.1 support/)
    assert.match(readme, /releases\/download\/v1\.3\.0\/dsh-session-delete-1\.3\.0\.tgz/)
    const zh = await readFile(join(root, 'README.zh-CN.md'), 'utf8')
    assert.match(zh, /适配 DSH 0\.4\.0-rc\.1/)
    assert.match(zh, /releases\/tag\/v1\.3\.0/)
    const install = await readFile(join(root, 'INSTALL.zh-CN.md'), 'utf8')
    assert.match(install, /dsh-session-delete-1\.3\.0\.tgz/)
    const changelog = await readFile(join(root, 'CHANGELOG.md'), 'utf8')
    assert.match(changelog, /## 1\.3\.0 — 2026-01-02/)
    assert.match(changelog, /Automatically adapted to DSH 0\.4\.0-rc\.1/)
    assert.ok(changelog.indexOf('## 1.3.0') < changelog.indexOf('## 1.2.0'))
    assert.ok(result.changedFiles.includes('package.json'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('updateDshTarget is idempotent and ignores older or equal targets', async () => {
  const root = await fixture()
  try {
    const same = await updateDshTarget({ rootDir: root, target: '0.3.0-rc.5' })
    assert.equal(same.changed, false)
    const older = await updateDshTarget({ rootDir: root, target: '0.3.0-rc.4' })
    assert.equal(older.changed, false)
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    assert.equal(manifest.version, '1.2.0')
    const changelog = await readFile(join(root, 'CHANGELOG.md'), 'utf8')
    assert.equal(changelog.match(/## 1\.2\.0/g)?.length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('bumpPatch bumps patch and records a Fixed entry', async () => {
  const root = await fixture()
  try {
    const result = await bumpPatch({ rootDir: root, note: 'Fix a typo.', date: new Date(2026, 1, 3) })
    assert.equal(result.version, '1.2.1')
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    assert.equal(manifest.version, '1.2.1')
    const changelog = await readFile(join(root, 'CHANGELOG.md'), 'utf8')
    assert.match(changelog, /## 1\.2\.1 — 2026-02-03/)
    assert.match(changelog, /### Fixed\n\n- Fix a typo\./)
    const readme = await readFile(join(root, 'README.md'), 'utf8')
    assert.match(readme, /dsh-session-delete-1\.2\.1\.tgz/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('check-dsh contract table covers every package the plugin relies on', () => {
  const packages = CONTRACTS.map((contract) => contract.pkg)
  for (const expected of [
    '@deepseek-ai/dsh-session-persistence',
    '@deepseek-ai/dsh-session-persistence-jsonl',
    '@deepseek-ai/dsh-client-connection',
    '@deepseek-ai/dsh-workspace',
    '@deepseek-ai/dsh-client-ui-workspace',
    '@deepseek-ai/dsh-session-store',
    '@deepseek-ai/dsh-client-ui-context-menu',
  ]) {
    assert.ok(packages.includes(expected), `missing contract package ${expected}`)
  }
  assert.equal(typeof fetchLatestDshVersion, 'function')
  assert.equal(typeof checkDshVersion, 'function')
})
