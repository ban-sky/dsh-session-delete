import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  apply,
  deleteSession,
  isOwnedSessionDirectory,
  jsonlRoot,
  locateSessionLog,
  readRpcRequest,
} from '../index.js'

async function tempRoot() {
  return await mkdtemp(join(tmpdir(), 'dsd-test-'))
}

async function exists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

test('readRpcRequest recognizes envelopes and legacy bodies', () => {
  assert.equal(readRpcRequest({ sessionId: 's1' }), undefined)
  assert.equal(readRpcRequest(null), undefined)
  assert.equal(readRpcRequest({ type: 'other' }), undefined)
  const envelope = readRpcRequest({
    type: 'client-request',
    rpcId: 'rq-1',
    method: 'session-delete',
    payload: { sessionId: 's1' },
  })
  assert.deepEqual(envelope, { rpcId: 'rq-1', method: 'session-delete', payload: { sessionId: 's1' } })
  assert.deepEqual(readRpcRequest({ type: 'client-request', method: 'x' }), {
    rpcId: undefined,
    method: 'x',
    payload: undefined,
  })
})

test('isOwnedSessionDirectory only accepts <root>/<project>/<session>', () => {
  const root = join(tmpdir(), 'dsd-root')
  assert.equal(isOwnedSessionDirectory(root, join(root, 'proj', 'sess')), true)
  assert.equal(isOwnedSessionDirectory(root, root), false)
  assert.equal(isOwnedSessionDirectory(root, join(root, 'proj')), false)
  assert.equal(isOwnedSessionDirectory(root, join(root, 'proj', 'sess', 'nested')), false)
  assert.equal(isOwnedSessionDirectory(root, join(root, '..', 'outside')), false)
  assert.equal(isOwnedSessionDirectory('', join(root, 'proj', 'sess')), false)
  assert.equal(isOwnedSessionDirectory(undefined, join(root, 'proj', 'sess')), false)
})

test('jsonlRoot reads JSONL root and refuses SQLite', () => {
  assert.equal(jsonlRoot({ config: { root: '/data/sessions' } }), '/data/sessions')
  assert.equal(jsonlRoot({ root: '/data/sessions' }), '/data/sessions')
  assert.equal(jsonlRoot({}), undefined)
  class SqliteSessionPersistence {
    constructor() {
      this.config = { root: '/should/not/use' }
      this.rootPath = '/data/db'
    }
  }
  assert.equal(jsonlRoot(new SqliteSessionPersistence()), undefined)
})

test('locateSessionLog prefers snapshot.location and rejects non-JSONL', async () => {
  const persistence = {
    async findLog() {
      return { sourcePath: '/found/proj/sess/log.jsonl' }
    },
    locate() {
      return { kind: 'jsonl', path: '/located/proj/sess/log.jsonl' }
    },
  }
  assert.deepEqual(
    await locateSessionLog(persistence, { location: { kind: 'jsonl', path: '/loc/proj/sess/file.jsonl' } }, 'sess'),
    { path: '/loc/proj/sess/file.jsonl' },
  )
  assert.deepEqual(
    await locateSessionLog(persistence, { location: { kind: 'sqlite', path: '/db' } }, 'sess'),
    { unsupported: true, kind: 'sqlite' },
  )
  assert.deepEqual(await locateSessionLog(persistence, { header: { id: 'sess' } }, 'sess'), {
    path: '/found/proj/sess/log.jsonl',
  })
  assert.deepEqual(
    await locateSessionLog({ locate: () => ({ kind: 'jsonl', path: '/located/p/s/file' }) }, { header: {} }, 's'),
    { path: '/located/p/s/file' },
  )
  assert.deepEqual(await locateSessionLog({}, { header: {} }, 's'), {})
})

test('deleteSession removes a JSONL session directory and detaches it', async () => {
  const root = await tempRoot()
  const sessionId = 'session-1'
  const dir = join(root, 'project-a', sessionId)
  const logPath = join(dir, '00000001.jsonl')
  const sibling = join(root, 'project-a', 'session-keep')
  await mkdir(dir, { recursive: true })
  await mkdir(sibling, { recursive: true })
  await writeFile(logPath, '{}\n')
  await writeFile(join(sibling, '00000001.jsonl'), '{}\n')

  let closed = false
  let detached = false
  const archived = []
  const persistence = {
    config: { root },
    tracker: {
      writers: new Map([[sessionId, { close: async () => { closed = true } }]]),
      pending: new Map([[sessionId, {}]]),
      pendingOf: (id) => (id === sessionId ? { id } : undefined),
    },
    async stat() {
      return { header: { id: sessionId }, location: { kind: 'jsonl', path: logPath } }
    },
  }
  const entry = { detach: () => { detached = true } }
  const ctx = {
    sessionPersistence: persistence,
    get(name) {
      if (name === 'workspaceRegistry') return { archiveSession: async (id, options) => archived.push([id, options]) }
      if (name === 'sessions') return { store: new Map([[sessionId, entry]]) }
      if (name === 'agents') return { get: () => undefined }
      return undefined
    },
  }

  const result = await deleteSession(ctx, { sessionId }, undefined, { settleLimitMs: 1, settleStepMs: 1 })
  assert.deepEqual(result, { ok: true, value: { deleted: true } })
  assert.deepEqual(archived, [[sessionId, { stopActivity: true }]])
  assert.equal(closed, true)
  assert.equal(detached, true)
  assert.equal(await exists(dir), false)
  assert.equal(await exists(sibling), true)
  assert.equal(persistence.tracker.pending.has(sessionId), false)
  await rm(root, { recursive: true, force: true })
})

test('deleteSession falls back to detachEntered when an entry has no detach', async () => {
  const root = await tempRoot()
  const sessionId = 'session-2'
  const dir = join(root, 'p', sessionId)
  await mkdir(dir, { recursive: true })
  let detachedEntry
  const ctx = {
    sessionPersistence: {
      root,
      async stat() {
        return { header: { id: sessionId }, location: { kind: 'jsonl', path: join(dir, 'log.jsonl') } }
      },
      locate() {
        return { kind: 'jsonl', path: join(dir, 'log.jsonl') }
      },
    },
    get(name) {
      if (name === 'sessions') {
        const entry = { id: sessionId }
        return { store: new Map([[sessionId, entry]]), detachEntered: (e) => { detachedEntry = e } }
      }
      return undefined
    },
  }
  const result = await deleteSession(ctx, { sessionId }, undefined, { settleLimitMs: 1, settleStepMs: 1 })
  assert.equal(result.ok, true)
  assert.equal(detachedEntry?.id, sessionId)
  await rm(root, { recursive: true, force: true })
})

test('deleteSession refuses SQLite and non-JSONL backends without touching disk', async () => {
  class SqliteSessionPersistence {
    constructor() {
      this.rootPath = '/data/db'
    }
    async stat() {
      return { header: { id: 's1' } }
    }
  }
  const ctx = {
    sessionPersistence: new SqliteSessionPersistence(),
    get() {
      return undefined
    },
  }
  const result = await deleteSession(ctx, { sessionId: 's1' }, undefined, { settleLimitMs: 1, settleStepMs: 1 })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'unsupported-backend')

  const ctx2 = {
    sessionPersistence: {
      config: { root: '/tmp/root' },
      async stat() {
        return { header: { id: 's1' }, location: { kind: 'sqlite', path: '/data/db/sessions.db' } }
      },
    },
    get() {
      return undefined
    },
  }
  const result2 = await deleteSession(ctx2, { sessionId: 's1' }, undefined, { settleLimitMs: 1, settleStepMs: 1 })
  assert.equal(result2.ok, false)
  assert.equal(result2.error.code, 'unsupported-backend')
})

test('deleteSession returns not-found, bad-request, busy, cancelled, and refused cases', async () => {
  const root = await tempRoot()
  const sessionId = 'session-3'
  const insideDir = join(root, 'p', sessionId)
  await mkdir(insideDir, { recursive: true })
  await writeFile(join(insideDir, 'log'), 'x')

  const base = (overrides = {}) => ({
    sessionPersistence: {
      config: { root },
      async stat() {
        return { header: { id: sessionId }, location: { kind: 'jsonl', path: join(insideDir, 'log') } }
      },
      ...overrides,
    },
    get(name) {
      if (name === 'agents') return { get: () => overrides.running ? { status: 'running' } : undefined }
      return undefined
    },
  })

  assert.equal((await deleteSession(base(), { sessionId: '' })).error.code, 'bad-request')
  assert.deepEqual(
    await deleteSession({ sessionPersistence: { stat: async () => undefined }, get: () => undefined }, { sessionId: 'x' }),
    { ok: true, value: { deleted: false, reason: 'not-found' } },
  )

  const busy = await deleteSession(base({ running: true }), { sessionId }, undefined, {
    settleLimitMs: 1,
    settleStepMs: 1,
  })
  assert.equal(busy.error.code, 'busy')
  assert.equal(await exists(insideDir), true)

  const cancelled = await deleteSession(base(), { sessionId }, AbortSignal.abort(), { settleLimitMs: 1, settleStepMs: 1 })
  assert.equal(cancelled.error.code, 'cancelled')
  assert.equal(await exists(insideDir), true)

  const outside = join(await tempRoot(), 'p', sessionId)
  await mkdir(outside, { recursive: true })
  await writeFile(join(outside, 'log'), 'x')
  const refused = await deleteSession(
    {
      sessionPersistence: {
        config: { root },
        async stat() {
          return { header: { id: sessionId }, location: { kind: 'jsonl', path: join(outside, 'log') } }
        },
      },
      get: () => undefined,
    },
    { sessionId },
    undefined,
    { settleLimitMs: 1, settleStepMs: 1 },
  )
  assert.equal(refused.error.code, 'refused')
  assert.equal(await exists(outside), true)

  await rm(root, { recursive: true, force: true })
  await rm(join(outside, '..', '..'), { recursive: true, force: true })
})

test('deleteSession handles a pending session with no materialized location', async () => {
  const root = await tempRoot()
  const sessionId = 'pending-1'
  const ctx = {
    sessionPersistence: {
      config: { root },
      tracker: {
        pendingOf: (id) => (id === sessionId ? { id } : undefined),
        pending: new Map([[sessionId, {}]]),
      },
      async stat() {
        return { header: { id: sessionId } }
      },
    },
    get: () => undefined,
  }
  const result = await deleteSession(ctx, { sessionId }, undefined, { settleLimitMs: 1, settleStepMs: 1 })
  assert.deepEqual(result, { ok: true, value: { deleted: true } })
  await rm(root, { recursive: true, force: true })
})

test('route registers and answers legacy and RPC-envelope requests', async () => {
  let route
  const child = {
    effect(fn) {
      fn()
    },
    connection: {
      fetch: {
        register(value) {
          route = value
          return () => {}
        },
      },
    },
    sessionPersistence: {
      async stat() {
        return undefined
      },
    },
    get() {
      return undefined
    },
  }
  apply({ inject(deps, callback) { callback(child) } })
  assert.equal(route.path, '/api/session-delete')
  assert.deepEqual(route.methods, ['POST'])

  const post = async (body) =>
    route.fetch(
      new Request('http://host/api/session-delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    )

  const legacy = await post({ sessionId: 'missing' })
  assert.equal(legacy.status, 200)
  assert.deepEqual(await legacy.json(), { ok: true, value: { deleted: false, reason: 'not-found' }, })

  const rpc = await post({ type: 'client-request', rpcId: 'rq-9', method: 'session-delete', payload: { sessionId: 'missing' } })
  assert.equal(rpc.status, 200)
  assert.deepEqual(await rpc.json(), {
    type: 'server-response',
    rpcId: 'rq-9',
    result: { ok: true, value: { deleted: false, reason: 'not-found' } },
  })

  const mismatch = await post({ type: 'client-request', rpcId: 'rq-10', method: 'other', payload: {} })
  const mismatchBody = await mismatch.json()
  assert.equal(mismatchBody.type, 'server-response')
  assert.equal(mismatchBody.rpcId, 'rq-10')
  assert.equal(mismatchBody.result.ok, false)
  assert.equal(mismatchBody.result.error.code, 'gateway/bad-request')

  const badJson = await post('{not json')
  assert.equal(badJson.status, 400)
  assert.equal((await badJson.json()).error.code, 'bad-request')

  const noRpcId = await post({ type: 'client-request', method: 'session-delete', payload: {} })
  assert.equal(noRpcId.status, 400)
  assert.equal((await noRpcId.json()).error.code, 'bad-request')
})

test('deleteSession closes the writer before removing the directory', async () => {
  const root = await tempRoot()
  const sessionId = 'order-1'
  const dir = join(root, 'p', sessionId)
  await mkdir(dir, { recursive: true })
  const logPath = join(dir, 'log')
  await writeFile(logPath, 'x')
  const events = []
  const ctx = {
    sessionPersistence: {
      config: { root },
      tracker: {
        writers: new Map([
          [
            sessionId,
            {
              close: async () => {
                events.push('close')
                // A flush during close must still find the directory.
                assert.equal(await exists(dir), true)
              },
            },
          ],
        ]),
        pending: new Map(),
      },
      async stat() {
        return { header: { id: sessionId }, location: { kind: 'jsonl', path: logPath } }
      },
    },
    get() {
      return undefined
    },
  }
  const result = await deleteSession(ctx, { sessionId }, undefined, { settleLimitMs: 1, settleStepMs: 1 })
  assert.equal(result.ok, true)
  assert.deepEqual(events, ['close'])
  await rm(root, { recursive: true, force: true })
})
