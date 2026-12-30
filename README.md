# dsh-session-delete

**English** | [简体中文（权威文档）](README.zh-CN.md)

Adds a **permanent delete** action to a Session's "`...`" menu in the DeepSeek Harness (DSH) Web UI. After confirmation it archives the Session (stopping running work and clearing the selection), deletes the Session's log directory from the JSONL persistence backend, detaches it from the Session store, and refreshes the Session list.

Works with **DSH Web**, **DSH Desktop (macOS / Windows)** and **Docker** deployments.

- Compatibility baseline: **DSH 0.4.0-rc.2** (`dshVersion` / `engines.dsh` in `package.json`)
- The plugin has its own SemVer version; current artifacts are on [Releases](https://github.com/ban-sky/dsh-session-delete/releases)
- More: [Install guide (zh-CN)](INSTALL.zh-CN.md) · [Deletion rules (zh-CN)](docs/deletion-rules.zh-CN.md) · [Changelog](CHANGELOG.md)

## Features

- **Session menu entry**: native `contextMenus` registration on DSH 0.3.x (icon, order, danger styling) with fallback to the legacy `sidebar.workspaces.session.menu.item` slot.
- **Confirmation dialog** with Chinese and English strings.
- **Safe deletion**: only removes `<DSH_HOME>/sessions/<project>/<sessionId>` after path ownership checks; closes JSONL writer handles and detaches the session from the Session store first. Project directories and the sessions root are never deleted.
- **Backend guard**: JSONL only. SQLite (`@deepseek-ai/dsh-session-persistence-sqlite`) or any other non-JSONL backend returns `unsupported-backend` and is left untouched.
- **Cross-platform**: Host uses `node:path` (macOS / Linux / Windows). The Client uses same-origin relative requests, so Desktop and reverse-proxy / sub-path deployments work.
- **Protocol compatibility**: the Host's exact Fetch route `/api/session-delete` accepts both the legacy `{ "sessionId": "..." }` body and the DSH 0.3 RPC request envelope. The Client prefers `connection.rpc.call('/api', 'session-delete', { sessionId })` and falls back to `fetch('api/session-delete')` on older DSH versions.

## Platforms

| Platform | How it runs | Notes |
| --- | --- | --- |
| macOS | DSH Desktop / `dsh web` | `desktop` or `web` profile; data defaults to `~/.dsh` (`DSH_HOME` overrides it) |
| Windows | DSH Desktop / `dsh web` | data defaults to `%USERPROFILE%\.dsh`; paths handled by `node:path` |
| Linux | `dsh web` | same as Web |
| Docker | `dsh web` | plugin and `DSH_HOME` live in the same container; persist via volumes |

> DSH Desktop and `dsh web` share the Web frontend and Host Fetch routes, so the same `.tgz` works for both. No desktop-specific build is required.

## Install

1. Download the `.tgz` and its `.tgz.sha256` from [Releases](https://github.com/ban-sky/dsh-session-delete/releases), then verify (for example, the current artifact `dsh-session-delete-1.4.0.tgz`):

   ```sh
   shasum -a 256 -c dsh-session-delete-1.4.0.tgz.sha256   # macOS / Linux
   # or: sha256sum -c dsh-session-delete-1.4.0.tgz.sha256
   ```

   ```powershell
   Get-FileHash .\dsh-session-delete-1.4.0.tgz -Algorithm SHA256
   ```

2. Install into the profile:

   ```sh
   # Web / Docker
   dsh plugin --profile web add /absolute/path/dsh-session-delete-1.4.0.tgz

   # macOS Desktop (uses the desktop profile)
   dsh plugin --profile desktop add /absolute/path/dsh-session-delete-1.4.0.tgz
   ```

   Windows:

   ```powershell
   dsh plugin --profile desktop add file:C:/path/dsh-session-delete-1.4.0.tgz
   ```

   Alternatively, in a DSH session ask the agent to run `plugin_manager` with `install_bundle` pointing at the tarball; it installs into the current session's profile (`desktop` for Desktop).

3. Restart DSH Desktop / `dsh web` (or reload the window when prompted).

For Docker, mount the image's `$DSH_HOME` (including `profiles/web`) as a volume, mount the tarball into the container, run `dsh plugin --profile web add /tmp/dsh-session-delete-1.4.0.tgz` inside the container, then start `dsh web` normally. Deletion happens inside the container under `$DSH_HOME/sessions` and needs no host paths. Re-install the new `.tgz` after upgrading the DSH image; the profile volume keeps the plugin installed.

See [INSTALL.zh-CN.md](INSTALL.zh-CN.md) for detailed verification, upgrade and troubleshooting steps.

## Usage

1. Open the "`...`" menu on a Session in the sidebar.
2. Choose **Delete session / 删除会话** and confirm.
3. The plugin archives the Session (stopping work), waits for it to settle, deletes its log directory, detaches it from the store, and refreshes the list.
4. Deletion is permanent. If the Session is still busy, the request fails with `busy` and the data is kept for a later retry.

See [deletion rules and safety boundaries](docs/deletion-rules.zh-CN.md) for details and error codes.

## Automatic DSH version adaptation

- **`update-dsh.yml`** runs daily at 02:23 UTC and on manual dispatch. It reads `dist-tags.latest` for `@deepseek-ai/dsh` on npm, downloads that release, and runs `scripts/check-dsh.mjs` against the API contracts of the 10 DSH packages the plugin depends on.
- When all contracts pass, `scripts/version.mjs update-dsh` bumps the plugin minor version, updates `dshVersion`, `engines.dsh`, the README / install / rules documents and adds a `CHANGELOG.md` entry, commits to `main`, and pushes a `v<plugin-version>` tag. `release.yml` then builds the tarball, generates SHA-256 checksums, and publishes the GitHub Release from Actions output.
- When a contract fails, no code or tag is pushed; instead an issue titled `DSH <version> compatibility check failed` is created or updated with details.
- Manual dispatch accepts an optional `target` version (e.g. `0.4.0-rc.2`).

Local equivalents:

```sh
npm run verify
npm test
npm run check:dsh
node scripts/check-dsh.mjs --version 0.4.0-rc.2
npm run pack
npm run check:artifact
npm run version:detect
npm run version:update-dsh -- --target 0.4.0-rc.2
npm run release:notes
```

The plugin version is independent of the DSH version (unlike mirror-style `0.4.0-rc.2-3` versions); `dshVersion` records the validated DSH baseline. All release builds are produced by GitHub Actions; local `npm run pack` is for verification only.

## Development

- Node.js ≥ 20 (CI uses Node 24; DSH itself requires Node `^24.22.3 || >=26.13.1`).
- `tests/plugin.test.mjs` covers the Host deletion flow, dual-protocol route, and JSONL/SQLite detection; `tests/version.test.mjs` covers SemVer, version-reference rewriting, automatic adaptation and the contract table.
- Run `npm run verify && npm test` after editing `index.js` / `client.js`, and `npm run check:dsh` after touching Host APIs.

## License

[MIT](LICENSE)
