# dsh-session-delete 安装指南

本指南覆盖 DSH Web、macOS / Windows 桌面版与 Docker 部署。插件版本与适配基线见 `package.json`：当前适配 **DSH 0.3.0-rc.5**（`engines.dsh: ^0.3.0-rc.5`，`engines.node: >=20`）。发布产物（`.tgz` 与 `.sha256`）由 GitHub Actions 构建并上传到 [Releases](https://github.com/ban-sky/dsh-session-delete/releases)，请始终从 Release 下载，不要使用本地构建产物。

## 前置条件

- DSH 0.3.0-rc.5 或兼容版本（`engines.dsh` 范围内）。
- Node.js ≥ 20（DSH 自身要求 Node `^24.22.3 || >=26.13.1`）。
- 已确认 DSH 数据目录：默认 `$DSH_HOME` 为 `~/.dsh`（Windows 为 `%USERPROFILE%\.dsh`）；如自定义了 `DSH_HOME`，以下路径以实际值为准。
- 会话使用默认 **JSONL** 会话存储后端。若 profile 改用 `@deepseek-ai/dsh-session-persistence-sqlite`，插件会拒绝删除并提示不支持。

## 1. 获取并校验安装包

从 [Releases](https://github.com/ban-sky/dsh-session-delete/releases) 下载 `dsh-session-delete-1.2.0.tgz` 与 `dsh-session-delete-1.2.0.tgz.sha256`。

macOS / Linux：

```sh
shasum -a 256 -c dsh-session-delete-1.2.0.tgz.sha256
# 或
sha256sum -c dsh-session-delete-1.2.0.tgz.sha256
```

Windows PowerShell：

```powershell
(Get-FileHash .\dsh-session-delete-1.2.0.tgz -Algorithm SHA256).Hash.ToLower()
Get-Content .\dsh-session-delete-1.2.0.tgz.sha256
```

两者一致后再安装。

## 2. 选择 profile 并安装

DSH 的 profile 位于 `$DSH_HOME/profiles/<profile>`。常见 profile：

- `web`：`dsh web` 与 Docker 常用；
- `desktop`：DSH 桌面版（macOS / Windows）使用，包含 `@deepseek-ai/dsh-desktop-host` bundle。

`dsh plugin` 会把参数转发给 profile 目录中的 pnpm：

```sh
# Web / Docker
dsh plugin --profile web add /absolute/path/dsh-session-delete-1.2.0.tgz

# macOS 桌面版
dsh plugin --profile desktop add /absolute/path/dsh-session-delete-1.2.0.tgz
```

Windows（注意使用 `file:` 路径）：

```powershell
dsh plugin --profile desktop add file:C:/path/dsh-session-delete-1.2.0.tgz
```

如果不方便在终端执行 CLI，也可以在 DSH 会话中让 Agent 使用 `plugin_manager` 的 `install_bundle`，`target` 填写 `.tgz` 的绝对路径。该工具会把插件安装到当前会话所属的 profile（桌面版会话即 `desktop`）。

安装完成后按结果提示**重启桌面应用 / 重启 `dsh web`**（或重新加载窗口），让新 bundle 生效。

### 2.1 桌面版（macOS / Windows）说明

- 桌面版与 Web 共用同一套 Web 前端和 Host 精确 Fetch 路由（`/api/session-delete`），Client 通过 `connection.rpc.call('/api', 'session-delete', { sessionId })` 调用 Host，不依赖固定主机名或端口。
- 确认安装进了正确的 profile：查看 `$DSH_HOME/profiles/desktop/package.json`，`dependencies` 中应出现 `dsh-session-delete`，`dsh.profile.bundles` 会包含该插件。
- macOS 与 Windows 的会话目录位置由 DSH 的 `dshHomePath('sessions')` 决定，插件只删除 `<sessionDir>`，路径拼接使用 `node:path`，兼容两个平台的路径分隔符。
- 如果桌面版未把 `dsh` 加入终端 PATH，可从桌面应用内让 Agent 调用 `plugin_manager` 安装，或在应用自带的终端 / 命令行工具中执行上述命令。

### 2.2 Docker 说明

- 镜像内 `$DSH_HOME`（含 `profiles/web` 与会话数据 `sessions/`）建议挂载为持久化卷；容器重建后 profile 与已安装插件仍然保留。
- 将 tarball 挂载进容器，例如 `-v /host/path/dsh-session-delete-1.2.0.tgz:/tmp/dsh-session-delete-1.2.0.tgz:ro`，然后在容器内执行：

  ```sh
  dsh plugin --profile web add /tmp/dsh-session-delete-1.2.0.tgz
  ```

- 也可以在 `Dockerfile` 构建阶段 `COPY` tarball 并执行同一条安装命令（以官方 DSH 镜像的入口与 PATH 为准）；升级镜像后需要重新安装新版本 tarball。
- 插件与 Host 在同一容器内运行，删除的是容器内 `$DSH_HOME/sessions` 下的会话目录，不需要共享宿主机路径；Client 请求为同源相对地址，支持放在反向代理或子路径之后。

## 3. 验证安装

1. 重启 DSH 后打开会话列表。
2. 把鼠标移到任意会话上，点击「`...`」菜单，应看到新增的「删除会话」项（中文）或 “Delete session”（英文）。
3. 点击后出现确认框；取消不产生任何改动。
4. 可在测试会话上确认删除：删除后该会话从列表消失，`$DSH_HOME/sessions/<project>/<sessionId>` 目录被移除，同项目其他会话目录保留。

查看 profile 中已安装的插件：

```sh
dsh plugin --profile web list
```

（`desktop` 同理；该命令转发给 pnpm，会列出 profile 的依赖。）

## 4. 升级与卸载

- 升级 DSH 或插件：下载新 Release 的 `.tgz` → `dsh plugin --profile <name> add <新 tgz>`（pnpm 会更新依赖）→ 重启 DSH。若新 DSH 版本更新了插件所用的 API，自动更新工作流会检测并发布新插件版本；失败时会创建 Issue 提示人工适配。
- 卸载：

  ```sh
  dsh plugin --profile web remove dsh-session-delete
  # 桌面版
  dsh plugin --profile desktop remove dsh-session-delete
  ```

  然后重启 DSH。卸载不会影响会话数据。

## 5. 常见问题

- **菜单里没有删除项**：确认查询的是安装插件的 profile（Web 通常是 `web`，桌面版是 `desktop`），并已重启或重新加载窗口；检查浏览器/应用控制台是否有插件加载错误，确认 DSH 版本满足 `engines.dsh`。
- **提示「当前会话存储后端不支持删除」**：该 profile 使用了 SQLite 会话存储（如 `@deepseek-ai/dsh-session-persistence-sqlite`）。插件不会修改数据库文件；请切回默认 JSONL 后端，或等待后续版本支持。
- **提示会话繁忙**：会话仍在运行或活动未结束。稍后重试；数据已保留。
- **提示无权操作**：Host 路由只接受 owner 主体；请通过已登录的 DSH Web / 桌面版访问，反向代理需保留 DSH 的认证主体信息。
- **Windows 下安装命令失败**：路径需使用 `file:C:/...` 形式（正斜杠）；`dsh plugin` 需要 Node/pnpm 可用。
- **文件路径说明**：DSH 0.3.0-rc.5 的 JSONL 会话目录布局为 `$DSH_HOME/sessions/<projectKey>/<sessionDir>/`，会话目录内含日志文件与锁文件；插件删除的是整个 `<sessionDir>`，且要求它恰好位于 `<sessionsRoot>/<project>/<session>` 层级，否则拒绝并返回 `refused`。
