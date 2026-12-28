# dsh-session-delete

[English](README.md) | **简体中文（权威文档）**

在 DeepSeek Harness（DSH）会话列表的「`...`」菜单中增加一个**永久删除会话**的入口：确认后先归档会话（停止运行中的任务、清除当前选中），再删除该会话在 JSONL 持久化后端中的日志目录，并让会话从列表中消失。

适用于 **DSH Web**、**macOS / Windows 桌面版** 以及 **Docker** 部署。

- 适配基线：**DSH 0.4.0-rc.1**（`package.json` 中 `dshVersion` / `engines.dsh` 记录已验证版本）
- 插件自身版本独立按 SemVer 递增，当前产物见 [Releases](https://github.com/ban-sky/dsh-session-delete/releases)
- 其他文档：[安装指南](INSTALL.zh-CN.md) · [删除规则与安全边界](docs/deletion-rules.zh-CN.md) · [变更日志](CHANGELOG.md)

## 功能

- **会话菜单入口**：DSH 0.3.x 通过 `contextMenus` 注册原生菜单项（图标、排序、危险样式）；旧版本回退到 `sidebar.workspaces.session.menu.item` 插槽。
- **二次确认**：独立的确认对话框，支持中文 / English 文案（`locale/zh.json`、`locale/en.json`、客户端内置翻译）。
- **安全删除**：只删除位于 `DSH_HOME/sessions/<project>/<sessionId>` 的会话目录；删除前校验目录归属，先关闭 JSONL 写入句柄并解除 `sessionStore` 挂载；不会删除项目目录，也不会删除整个 sessions 根目录。
- **后端保护**：仅支持默认 JSONL 会话存储。检测到 SQLite（`@deepseek-ai/dsh-session-persistence-sqlite`）或其他非 JSONL 后端时返回 `unsupported-backend`（中文提示「当前会话存储后端不支持删除」），不修改数据库文件。
- **跨平台**：Host 端使用 `node:path`，兼容 macOS、Linux、Windows 路径；Client 端使用同源相对请求，兼容桌面版与反向代理 / 子路径部署。
- **协议兼容**：Host 的精确 Fetch 路由 `/api/session-delete` 同时接受旧版 `{ "sessionId": "..." }` 请求体和 DSH 0.3 的 RPC 请求信封；Client 优先通过 `connection.rpc.call('/api', 'session-delete', { sessionId })` 调用，在旧版 DSH 上回退到 `fetch('api/session-delete')`。

## 平台支持

| 平台 | 运行方式 | 说明 |
| --- | --- | --- |
| macOS | DSH Desktop / `dsh web` | 使用 `desktop` profile 或 `web` profile；数据默认在 `~/.dsh`（可用 `DSH_HOME` 覆盖） |
| Windows | DSH Desktop / `dsh web` | 数据默认在 `%USERPROFILE%\.dsh`；路径由 `node:path` 处理 |
| Linux | `dsh web` | 与 Web 相同 |
| Docker | `dsh web` | 插件与 `DSH_HOME` 在同一容器内；通过挂载卷持久化 |

> 桌面版与 `dsh web` 共用同一套 Web 前端和 Host 精确 Fetch 路由，因此无需单独构建桌面版产物；同一个 `.tgz` 同时适用于桌面版、Web 和 Docker。

## 安装

### 1. 从 Release 下载并校验

从 [Releases](https://github.com/ban-sky/dsh-session-delete/releases) 下载对应版本的 `.tgz` 与 `.tgz.sha256`（文件名形如 `dsh-session-delete-<版本>.tgz`）。

macOS / Linux：

```sh
shasum -a 256 -c dsh-session-delete-1.3.0.tgz.sha256
# 或
sha256sum -c dsh-session-delete-1.3.0.tgz.sha256
```

Windows PowerShell：

```powershell
Get-FileHash .\dsh-session-delete-1.3.0.tgz -Algorithm SHA256
# 与 .sha256 文件中的哈希比对
```

### 2. 安装到对应 profile

DSH CLI 的 `plugin` 命令会把参数转发给 profile 目录中的 pnpm：

```sh
# Web / Docker（profile 名按实际使用调整，常见为 web）
dsh plugin --profile web add /absolute/path/dsh-session-delete-1.3.0.tgz

# macOS 桌面版（桌面应用使用 desktop profile）
dsh plugin --profile desktop add /absolute/path/dsh-session-delete-1.3.0.tgz
```

Windows 使用 `file:` 形式：

```powershell
dsh plugin --profile desktop add file:C:/path/dsh-session-delete-1.3.0.tgz
```

也可以在当前 DSH 会话中让 Agent 使用 `plugin_manager` 的 `install_bundle` 动作，文件指向 tarball 的绝对路径，插件会安装到当前会话所属 profile（在桌面版中即 `desktop`）。

安装后**重启桌面应用 / 重启 `dsh web`**（或按插件管理结果提示重新加载窗口）。详细步骤、验证方法与卸载方式见 [INSTALL.zh-CN.md](INSTALL.zh-CN.md)。

### 3. Docker

1. 使用官方 DSH 镜像启动容器时，把镜像内 `$DSH_HOME` 指向的数据目录挂载为持久化卷（profile 位于 `$DSH_HOME/profiles/web`，随该卷一起持久化）；
2. 将 `.tgz` 挂载进容器（例如 `-v /host/dsh-session-delete-1.3.0.tgz:/tmp/dsh-session-delete-1.3.0.tgz:ro`）；
3. 在容器内执行 `dsh plugin --profile web add /tmp/dsh-session-delete-1.3.0.tgz`，然后正常启动 `dsh web`。

插件在容器内删除的是容器 `DSH_HOME/sessions` 下对应的会话目录，不依赖宿主机路径。升级 DSH 镜像后，重新安装新版 `.tgz` 即可；profile 挂载卷会持久化插件依赖。

## 使用

1. 在会话列表中把鼠标移到某个会话上，点击「`...`」菜单；
2. 选择「删除会话 / Delete session」，在确认框中点击确认；
3. 插件会先归档该会话（停止运行中的任务），等待其活动结束，再删除会话日志目录并刷新会话列表；
4. 删除不可恢复。若会话仍在运行或被其他进程占用，操作会以 `busy` 失败并保留数据；可稍后重试。

完整规则、错误码与安全边界见 [删除规则与安全边界](docs/deletion-rules.zh-CN.md)。

## 自动适配最新 DSH 版本

仓库通过 GitHub Actions 每日自动检测官方 DSH 版本，无需人工盯着升级：

- **`update-dsh.yml`**：每天 02:23 UTC（北京时间 10:23）以及手动触发时运行。查询 npm 上 `@deepseek-ai/dsh` 的 `dist-tags.latest`；用 `scripts/check-dsh.mjs` 下载该版本发布包并校验插件依赖的 10 个 DSH 包 API 契约；全部通过后由 `scripts/version.mjs update-dsh` 自动更新：
  - `package.json` 的 `version`（新功能适配 → 次版本号 +1）、`dshVersion`、`engines.dsh = ^<最新版本>`；
  - README、安装文档与删除规则文档中的 DSH 版本引用和 tarball 文件名；
  - `CHANGELOG.md` 新版本条目（Adapted 类）；
  - 提交并推送到 `main`，创建并推送标签 `v<插件版本>`；
  - 由 `release.yml` 使用 Actions 构建 tarball、生成 SHA-256 并创建 GitHub Release。
- 如果契约校验失败，不会提交或发布改动，而是创建（或更新）一个标题为 `DSH <版本> compatibility check failed` 的 Issue，附上失败详情，等待人工修复。
- 手动触发时可以在 `target` 输入框指定版本（例如 `0.4.0-rc.1`），便于提前验证。

本地等价命令：

```sh
npm run verify          # 静态检查（package.json、文档、语法）
npm test                # 单元测试
npm run check:dsh       # 用 dshVersion 对应版本做契约检查（需联网）
node scripts/check-dsh.mjs --version 0.4.0-rc.1
npm run pack            # 生成 dist/dsh-session-delete-<版本>.tgz 与 .sha256
npm run check:artifact  # 校验 tarball 内容、哈希与嵌入的 package.json
npm run version:detect  # 查询 npm 上最新的官方 DSH 版本
npm run version:update-dsh -- --target 0.4.0-rc.1
npm run release:notes   # 输出当前版本的 CHANGELOG 段落（Release 说明）
```

> 版本策略：插件版本与 DSH 版本解耦，不再复用 `0.4.0-rc.1-3` 这类镜像版本号；`dshVersion` 字段表示最近一次通过契约校验的 DSH 基线，DSH 更新时插件次版本号 +1。构建与发布统一由 GitHub Actions 完成，本地 `npm run pack` 仅用于验证。

## 开发与测试

- 运行环境：Node.js ≥ 20（CI 使用 Node 24；DSH 自身要求 Node `^24.22.3 || >=26.13.1`，与插件声明兼容）。
- 测试：`tests/plugin.test.mjs`（Host 删除流程、路由双协议、JSONL/SQLite 判定）与 `tests/version.test.mjs`（SemVer、版本引用重写、自动适配逻辑、契约表）。
- 修改 `index.js` / `client.js` 后请运行 `npm run verify && npm test`，涉及 Host API 时再运行 `npm run check:dsh`。

## 文档

- [安装指南（中文）](INSTALL.zh-CN.md)
- [删除规则与安全边界](docs/deletion-rules.zh-CN.md)
- [English README](README.md)
- [变更日志](CHANGELOG.md)

## 许可证

[MIT](LICENSE)
