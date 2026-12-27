/**
 * Host half of `dsh-session-delete`.
 *
 * DSH itself only archives Sessions ("archive" keeps the log file and hides
 * the row). This plugin adds a real deletion: the Client invokes the
 * authenticated `/api/session-delete` endpoint, the Host stops the Session,
 * drops it from the live registry, and removes its session directory from the
 * JSONL persistence root.
 *
 * The route is registered through `ctx.connection.fetch`, the same
 * authenticated exact-route registry that shipped feature packages (Session
 * log export, file upload) use. The handler accepts two request shapes:
 *
 * - the RPC envelope `application/json` used by the Client's
 *   `connection.rpc.call('/api', 'session-delete', payload, signal)`
 *   (`{type: 'client-request', rpcId, method, payload}`), and
 * - the legacy bare JSON body `{sessionId}` from plugin 1.0/1.1 Clients.
 *
 * Responding with the matching envelope keeps the Client transport-neutral:
 * Web, the macOS/Windows Desktop app, and Docker front doors all route the
 * same document-relative `api/session-delete` path through their own carrier.
 *
 * The Client half lives in `client.js`; this file only registers the route.
 *
 * @module dsh-session-delete
 */

import { rm } from 'node:fs/promises'
import { dirname, isAbsolute, relative, sep } from 'node:path'

/** Exact route below the shared `/api` channel; must match the Client half. */
const ROUTE_PATH = '/api/session-delete'
/** RPC channel and endpoint used by the Client half when RPC is available. */
const RPC_CHANNEL = '/api'
const RPC_ENDPOINT = 'session-delete'

/** Wait budget for a running Agent to settle after `stopActivity` (ms). */
const SETTLE_LIMIT_MS = 3000
const SETTLE_STEP_MS = 100

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Register the Host side of the plugin.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 */
export function apply(ctx) {
  ctx.inject(['connection', 'sessionPersistence'], (child) => {
    child.effect(
      () =>
        child.connection.fetch.register({
          path: ROUTE_PATH,
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            let payload
            try {
              payload = await request.json()
            } catch {
              return jsonResponse(400, failure('bad-request', 'request body is not JSON'))
            }

            const rpc = readRpcRequest(payload)
            if (rpc === undefined) {
              // Legacy 1.0/1.1 Client: bare `{sessionId}` body, bare result.
              const result = await runDelete(child, payload, request.signal)
              return jsonResponse(200, result)
            }
            if (rpc.rpcId === undefined) {
              return jsonResponse(400, failure('bad-request', 'invalid RPC request: missing rpcId'))
            }
            if (rpc.method !== RPC_ENDPOINT) {
              return jsonResponse(200, {
                type: 'server-response',
                rpcId: rpc.rpcId,
                result: failure(
                  'gateway/bad-request',
                  `method ${JSON.stringify(String(rpc.method))} does not match endpoint ${JSON.stringify(RPC_ENDPOINT)}`,
                  { issues: [] },
                ),
              })
            }
            const result = await runDelete(child, rpc.payload, request.signal)
            return jsonResponse(200, { type: 'server-response', rpcId: rpc.rpcId, result })
          },
        }),
      'session-delete: fetch route',
    )
  })
}

/**
 * Run one delete request and convert an unexpected throw into a failure result.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {unknown} payload
 * @param {AbortSignal | undefined} signal
 */
async function runDelete(ctx, payload, signal) {
  return deleteSession(ctx, payload, signal).catch((error) =>
    failure('delete-failed', error instanceof Error ? error.message : String(error)),
  )
}

/**
 * Recognize a Client RPC envelope. Returns `undefined` for a legacy bare body.
 *
 * @param {unknown} payload - Parsed request body.
 * @returns {{rpcId: string | undefined, method: unknown, payload: unknown} | undefined}
 */
export function readRpcRequest(payload) {
  if (!isRecord(payload) || payload.type !== 'client-request') return undefined
  const rpcId = typeof payload.rpcId === 'string' && payload.rpcId.length > 0 ? payload.rpcId : undefined
  return { rpcId, method: payload.method, payload: payload.payload }
}

/**
 * Permanently delete one Session.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context carrying
 *   `sessionPersistence` and (optionally) `workspaceRegistry`, `sessions`, `agents`.
 * @param {unknown} payload - `{ sessionId: string }`.
 * @param {AbortSignal | undefined} signal - Request cancellation.
 * @param {{settleLimitMs?: number, settleStepMs?: number}} [options] - Test hooks.
 * @returns {Promise<{ok: true, value: unknown} | {ok: false, error: object}>}
 */
export async function deleteSession(ctx, payload, signal, options = {}) {
  const sessionId =
    payload !== null && typeof payload === 'object' ? /** @type {{sessionId?: unknown}} */ (payload).sessionId : undefined

  if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 200) {
    return failure('bad-request', 'sessionId must be a non-empty string')
  }

  const settleLimitMs = options.settleLimitMs ?? SETTLE_LIMIT_MS
  const settleStepMs = options.settleStepMs ?? SETTLE_STEP_MS

  const persistence = ctx.sessionPersistence
  const registry = ctx.get('workspaceRegistry')
  const sessions = ctx.get('sessions')
  const agents = ctx.get('agents')

  // 1. Archive as a safety net: this stops running work and (when the Client
  //    call did not already do it) hides the Session from every list. An
  //    already-archived Session resolves immediately.
  if (registry !== undefined) {
    try {
      await registry.archiveSession(sessionId, { stopActivity: true })
    } catch {
      // Unknown or concurrently removed Session: fall through to the stat check.
    }
  }

  // 2. Let a cancelled turn unwind before the log writer is closed.
  for (let elapsed = 0; elapsed < settleLimitMs; elapsed += settleStepMs) {
    const agent = agents?.get?.(sessionId)
    if (agent === undefined || agent.status !== 'running') break
    await sleep(settleStepMs)
  }
  if (signal?.aborted === true) {
    return failure('cancelled', 'the delete request was cancelled')
  }
  if (agents?.get?.(sessionId)?.status === 'running') {
    // A still-running turn can write into the directory again after the rm.
    // Refuse instead of leaving a half-deleted Session behind.
    return failure('busy', 'the Session is still running; try again once it stops')
  }

  // 3. Resolve the Session's on-disk JSONL directory. DSH 0.3 exposes the
  //    materialized file through `snapshot.location`; `findLog` (0.3 JSONL) and
  //    `locate` are additional lookups. A SQLite/other backend never yields a
  //    verified JSONL directory, so it is refused rather than guessed at.
  const snapshot = await persistence.stat(sessionId)
  if (snapshot === undefined) {
    return { ok: true, value: { deleted: false, reason: 'not-found' } }
  }

  const pending = isPendingSession(persistence, sessionId)
  const located = await locateSessionLog(persistence, snapshot, sessionId)
  if (located.unsupported === true) {
    return failure(
      'unsupported-backend',
      `refusing to delete: the Session is stored by the ${JSON.stringify(located.kind ?? 'non-JSONL')} persistence backend, not JSONL`,
    )
  }

  const root = jsonlRoot(persistence)
  let dir
  if (located.path !== undefined) {
    if (root === undefined) {
      return failure(
        'unsupported-backend',
        'refusing to delete: this persistence backend does not expose a JSONL root directory',
      )
    }
    dir = dirname(located.path)
    if (!isOwnedSessionDirectory(root, dir)) {
      return failure('refused', 'refusing to delete a path that is not a Session directory')
    }
  } else if (!pending) {
    if (root === undefined) {
      return failure(
        'unsupported-backend',
        'refusing to delete: this persistence backend does not expose a JSONL root directory',
      )
    }
    return failure('refused', 'could not resolve the Session directory; nothing was deleted')
  }

  // 4. Close the write handle first: closing drains buffered events and
  //    releases the handle, so the directory cannot reappear afterwards.
  const tracker = persistence.tracker
  const writer = tracker?.writers?.get?.(sessionId)
  if (writer !== null && writer !== undefined && typeof writer.close === 'function') {
    try {
      await writer.close()
    } catch {
      // Closing is best-effort; the rm below is still the user's request.
    }
  }
  tracker?.pending?.delete?.(sessionId)

  // 5. Drop the Session from the live registry so `sessionController.list`
  //    (persistence + live Sessions) no longer returns it.
  const entry = sessions?.store?.get?.(sessionId)
  if (entry !== undefined) {
    try {
      if (typeof entry.detach === 'function') entry.detach()
      else if (typeof sessions.detachEntered === 'function') sessions.detachEntered(entry)
    } catch {
      // A concurrent disposal is fine.
    }
  }

  // 6. Remove the directory that the session alone owns (only when one exists:
  //    a never-materialized pending Session has no directory yet).
  if (dir !== undefined) {
    await rm(dir, { recursive: true, force: true, maxRetries: 2 })
  }

  return { ok: true, value: { deleted: true } }
}

/**
 * Resolve the JSONL persistence root, refusing non-JSONL backends.
 *
 * DSH 0.3's JSONL provider keeps its resolved root in a private `root` field
 * and its configured root in `config.root`; SQLite exposes neither (only a
 * private `rootPath`).
 *
 * @param {unknown} persistence - Session persistence service.
 * @returns {string | undefined}
 */
export function jsonlRoot(persistence) {
  if (!isRecord(persistence)) return undefined
  const ctorName = persistence.constructor?.name
  if (typeof ctorName === 'string' && /sqlite/i.test(ctorName)) return undefined
  const config = persistence.config
  if (isRecord(config) && typeof config.root === 'string' && config.root.length > 0) return config.root
  if (typeof persistence.root === 'string' && persistence.root.length > 0) return persistence.root
  return undefined
}

/**
 * Resolve the materialized log path for a Session snapshot, if any.
 *
 * @param {unknown} persistence - Session persistence service.
 * @param {any} snapshot - Result of `persistence.stat`.
 * @param {string} sessionId
 * @returns {Promise<{path?: string, unsupported?: boolean, kind?: string}>}
 */
export async function locateSessionLog(persistence, snapshot, sessionId) {
  const p = /** @type {any} */ (persistence)
  const location = snapshot?.location
  if (location !== undefined && location !== null) {
    if (location.kind !== 'jsonl') return { unsupported: true, kind: location.kind }
    if (typeof location.path === 'string' && location.path.length > 0) return { path: location.path }
  }
  if (typeof p?.findLog === 'function') {
    const found = await p.findLog(sessionId)
    const path = found?.sourcePath ?? found?.path
    if (typeof path === 'string' && path.length > 0) return { path }
  }
  if (typeof p?.locate === 'function' && snapshot?.header !== undefined) {
    const located = await p.locate(snapshot.header)
    if (located !== undefined && located !== null) {
      if (located.kind !== undefined && located.kind !== 'jsonl') {
        return { unsupported: true, kind: located.kind }
      }
      if (typeof located.path === 'string' && located.path.length > 0) return { path: located.path }
    }
  }
  return {}
}

/**
 * Whether the Session is a pending (never materialized) write.
 *
 * @param {unknown} persistence
 * @param {string} sessionId
 * @returns {boolean}
 */
function isPendingSession(persistence, sessionId) {
  const tracker = isRecord(persistence) ? persistence.tracker : undefined
  if (!isRecord(tracker)) return false
  try {
    if (typeof tracker.pendingOf === 'function' && tracker.pendingOf(sessionId) !== undefined) return true
  } catch {
    // Ignore a tracker lookup failure; fall through to the map check.
  }
  try {
    if (tracker.pending instanceof Map && tracker.pending.has(sessionId)) return true
  } catch {
    // Ignore.
  }
  try {
    if (typeof tracker.hasPending === 'function' && tracker.hasPending(sessionId) === true) return true
  } catch {
    // Ignore.
  }
  return false
}

/**
 * True when `dir` is exactly `<root>/<project>/<encoded-session-id>`.
 * Never accept the root, a project directory, or anything outside the root.
 *
 * @param {string | undefined} root - Configured persistence root.
 * @param {string} dir - Candidate Session directory.
 * @returns {boolean}
 */
export function isOwnedSessionDirectory(root, dir) {
  if (typeof root !== 'string' || root.length === 0) return false
  const rel = relative(root, dir)
  if (rel.length === 0 || isAbsolute(rel)) return false
  const parts = rel.split(sep)
  return parts.length === 2 && parts.every((part) => part.length > 0 && part !== '.' && part !== '..')
}

/**
 * Build a JSON response for the exact Fetch route.
 *
 * @param {number} status - HTTP status code.
 * @param {unknown} body - JSON-serializable result.
 * @returns {Response}
 */
function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

/**
 * Build an RPC failure payload.
 *
 * @param {string} code - Machine-readable error code.
 * @param {string} message - Human-readable message.
 * @param {Record<string, unknown>} [details] - Extra structured data.
 * @returns {{ok: false, error: {code: string, message: string, details: Record<string, unknown>}}}
 */
export function failure(code, message, details = {}) {
  return { ok: false, error: { code, message, details } }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
