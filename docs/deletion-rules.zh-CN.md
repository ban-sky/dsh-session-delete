# 删除规则与安全边界（DSH 0.4.0-rc.2）

本文描述 `dsh-session-delete` 在 DSH 0.4.0-rc.2 上的实际行为，对应 Host 入口 `index.js`（`deleteSession`、`locateSessionLog`、`jsonlRoot`、`isOwnedSessionDirectory`）与 Client 入口 `client.js`。

## 请求路径

- Host 通过 `ctx.connection.fetch.register({ path: '/api/session-delete', methods: ['POST'], requestBody: 'buffered', fetch })` 注册精确路由。该路由只对已认证的 owner 主体开放；未认证请求由 DSH 连接层返回 401/403。
- 请求体支持两种形态：
  1. **RPC 信封**（DSH 0.3 及本插件 Client）：`{ "type": "client-request", "rpcId": "<非空字符串>", "method": "session-delete", "payload": { "sessionId": "..." } }`，响应为 `{ "type": "server-response", "rpcId": "...", "result": { "ok": true, "value": ... } }`。
  2. **旧版裸露请求体**（插件 1.0/1.1 Client）：`{ "sessionId": "..." }`，响应为 `{ "ok": true, "value": ... }` 或 `{ "ok": false, "error": {...} }`。
- RPC 信封缺少 `rpcId` 或整体不是合法 JSON 时返回 HTTP 400 与 `bad-request`；`method` 不是 `session-delete` 时返回 HTTP 200 的 RPC 失败信封，错误码 `gateway/bad-request`。所有响应都带 `cache-control: no-store`。

## 删除流程（Host 端）

1. **参数校验**：`sessionId` 必须是非空字符串且长度 ≤ 200，否则返回 `bad-request`。
2. **归档**：如存在 `workspaceRegistry`，调用 `archiveSession(sessionId, { stopActivity: true })`，停止运行中的任务并从列表隐藏会话；未知或已被并发移除的会话会继续进入下一步检查。
3. **等待活动结束**：轮询 `agents.get(sessionId).status`，最多等待 3000 ms（每 100 ms 一次）。等待期间收到请求取消（AbortSignal）返回 `cancelled`；等待结束仍在运行则返回 `busy`，**不删除任何文件**。
4. **定位会话**：调用 `persistence.stat(sessionId)`；会话不存在返回 `{ ok: true, value: { deleted: false, reason: 'not-found' } }`。随后按以下顺序解析日志位置：
   - `snapshot.location`：DSH 0.3 JSONL 后端为 `{ kind: 'jsonl', path }`；若 `kind` 不是 `jsonl`（例如 SQLite），立即返回 `unsupported-backend`；
   - JSONL 后端的 `findLog(sessionId)`（读取 `sourcePath` 或 `path`）；
   - `locate(snapshot.header)`（`kind` 非 `jsonl` 时同样返回 `unsupported-backend`）。
5. **后端与目录校验**：
   - `jsonlRoot` 从 `persistence.config.root` 或 JSONL 后端的私有 `root` 字段读取会话根目录；构造函数名包含 `sqlite` 的后端直接判定为非 JSONL。
   - 若定位到日志文件，会话目录取 `dirname(path)`，并要求它恰好是 `<root>/<project>/<sessionDir>` 两级子目录（`isOwnedSessionDirectory` 使用 `path.relative` + `path.sep` 判断，拒绝根目录、项目目录、`..`、绝对路径与更深层级），否则返回 `refused`。
   - 若定位不到日志且会话并非 pending（未落盘的待写会话），返回 `refused`；若无法取得 JSONL 根目录，返回 `unsupported-backend`。
   - 对于尚未物化的 pending 会话（`tracker.pendingOf / pending / hasPending` 任一判定为真且没有磁盘位置），允许继续执行关闭与解绑，但没有目录可删，返回 `deleted: true`。
6. **收尾**：
   - 关闭 JSONL 写入句柄：`persistence.tracker.writers.get(sessionId).close()`（先落盘再关闭，失败忽略），并删除 `tracker.pending` 中的该会话记录；
   - 解除会话在运行时的挂载：`sessions.store.get(sessionId)` 存在时优先调用 `entry.detach()`，否则回退 `sessions.detachEntered(entry)`；
   - 仅当存在已校验的会话目录时执行 `rm(dir, { recursive: true, force: true, maxRetries: 2 })`；
   - 返回 `{ ok: true, value: { deleted: true } }`。
7. 任何未捕获异常都会转为 `delete-failed`（附原始错误信息），不会以半成功返回。

## 安全边界

- **只删会话自己的目录**：目录必须是 `<DSH_HOME>/sessions/<projectKey>/<sessionDir>`。插件不删除项目目录、根目录、其他会话目录，也不触碰工作区（workspace）中的项目文件。
- **JSONL 优先**：只处理可通过上述方式确认的 JSONL 会话目录。SQLite 或任何无法确认类型/路径的后端一律拒绝（`unsupported-backend` 或 `refused`），不修改数据库文件。
- **先停止再删除**：归档 + 等待活动结束 + 写入句柄关闭都在 `rm` 之前完成，避免运行中的任务在删除后重新写回目录。
- **会话锁**：`rm` 会连同会话目录内的锁文件（如 `session.lock`）一起删除；Host 通过持久化句柄的 `close()` 释放占用，不直接操作锁文件内容。
- **传输兼容**：Client 优先使用 `ctx.connection.rpc.call('/api', 'session-delete', { sessionId }, signal)`，不可用时回退到同源相对地址 `fetch('api/session-delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId }), signal })`。因此 Web、桌面版（macOS/Windows）与 Docker / 反向代理下使用同一实现。

## 错误码

| 错误码 | 来源 | 含义 |
| --- | --- | --- |
| `bad-request` | Host | 请求体不是 JSON、`sessionId` 非法、或 RPC 信封缺少 `rpcId` |
| `gateway/bad-request` | Host | RPC 信封 `method` 与端点不匹配 |
| `not-found`（不是错误） | Host | 会话不存在，返回 `value: { deleted: false, reason: 'not-found' }` |
| `busy` | Host | 等待 3 秒后 Agent 仍在运行，未删除数据 |
| `cancelled` | Host | 请求在等待期间被取消 |
| `unsupported-backend` | Host | SQLite 或其他非 JSONL 后端，或无法取得 JSONL 根目录 |
| `refused` | Host | 无法定位会话目录，或路径不符合 `<root>/<project>/<session>` 归属规则 |
| `delete-failed` | Host | 删除过程中出现未预期异常 |
| `unauthorized` | Client | HTTP 401/403，当前访问主体不是 owner |
| `http` | Client | 其他非 2xx HTTP 响应（`transport failure ... HTTP <状态码>`） |
| `gateway/bad-request` | Client | RPC 信封响应格式错误、`rpcId` 不匹配或方法错误 |
| `bad-request` | Client | 请求体无法序列化为 JSON |

Client 会把上述错误码映射为中文 / 英文界面提示；确认后先调用 `workspaceRegistry.archiveSession(sessionId, { stopActivity: true })`，若随后 Host 删除失败则尝试 `unarchiveSession(sessionId)` 恢复可见性（运行中的任务不会恢复），然后显示错误。

## DSH 版本差异说明

- **0.4.0-rc.2**：JSONL 是内置默认持久化后端（`@deepseek-ai/dsh-session-persistence-jsonl`，根目录为 `dshHomePath('sessions')`）；`snapshot.location` 仅对已物化会话返回；`stat` 对 pending 会话只返回 header/revision。SQLite 后端是显式启用项，Plugin 检测后拒绝删除。
- 旧版 DSH（如 0.2.x）未在本版本上做回归验证，但 Client 的回退 fetch 请求体与旧版 Host 协议一致（`{ sessionId }`），会话菜单在缺少 `contextMenus` 服务时也会回退到旧插槽。
