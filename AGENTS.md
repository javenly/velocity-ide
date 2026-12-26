# Javenly Velocity — Agent Instructions

This repository is **Javenly Velocity** (`https://github.com/javenly/velocity-ide`), a MIT-licensed fork of VS Code (Code - OSS).

For upstream VS Code architecture, coding guidelines, and validation steps, see [Copilot Instructions](.github/copilot-instructions.md).

Prefer `CancellationToken`/`CancellationTokenSource` internally and adapt `AbortSignal` only at native or third-party API boundaries; see the [cancellation guidance](.github/copilot-instructions.md#cancellation).

---

## Branding & Identity

- **Product names:** `nameShort`: `Velocity`, `nameLong`: `Javenly Velocity`, `quality`: `stable`, `applicationName`: `velocity`, `urlProtocol`: `velocity`
- **Repository / links:** Always point to `https://github.com/javenly/velocity-ide` (never `javenly/velocity`).
- **Extension marketplace:** Configured to **Open VSX** in `product.json` (`extensionsGallery`).
- **App IDs & mutexes:** **Never change** `win32x64UserAppId`, `win32arm64UserAppId`, `win32x64AppId`, `win32arm64AppId`, or `win32MutexName` (`velocity`) — required for in-place updates.
- **No Copilot / default chat agent:**
  - `extensions/copilot/` is removed.
  - `defaultChatAgent` is removed from `product.json` and neutralized via `ARCHIVED_DEFAULT_CHAT_AGENT` in `src/vs/platform/product/common/product.ts`.
  - `chat.disableAIFeatures` defaults to `true` and `chat.copilotCliCommand.enabled` defaults to `false`.
- **License:** MIT (`LICENSE.txt`, Javenly Innovations / Dylan Sharma + upstream Microsoft copyright).
- **Upstream docs attribution:** Do not claim Microsoft's upstream docs/tutorials (`code.visualstudio.com`, `aka.ms/vscode-*`) as Velocity's own.
- **UI branding rule:** Rebrand user-facing strings (`localize`/`localize2`, `package.nls.json`), never internal `vscode.*` APIs, CSS variables (`--vscode-*`), or extension identifiers.

---

## Visual Assets & UI Style

- **Official source logos in repo root:**
  - `VELOCITY LOGO.png` (transparent PNG for raster `.png`/`.ico`/`.bmp` resizes)
  - `VELOCITY-LOGO.svg` (full-color vector SVG)
  - `VELOCITY-LOGO-MONO.svg` (monochrome vector SVG)
- **Never hand-draw or invent logo approximations** — ask the user for official assets.
- **Required Windows packaging icons:** Keep all 26 file-type `.ico` files in `resources/win32/` (required by `build/gulpfile.vscode.ts` and `build/win32/code.iss`) and `resources/win32/code_150x150.png` (must be PNG, not ICO).
- **UI polish layer:** `src/vs/workbench/browser/media/velocity.css` (imported in `src/vs/workbench/browser/style.ts`) provides rounded corners, subtle blue→red Velocity active-tab accent, and custom Activity Bar stroke icons.
- **Default file icon theme:** `vscode-modern-color-icons` (`workbenchThemeService.ts`).
- **Layout defaults:**
  - Right sidebar (`workbench.secondarySideBar.defaultVisibility`) defaults to `'hidden'` and starts closed on launch.
  - **Extensions** Activity Bar tab order is `10` so it stays after all default tabs.
- **Sidebar aesthetic:** Match native **Source Control** density (full-width thin-bordered inputs, full-width primary buttons, circular blue count badges, compact single-line rows).

---

## Custom Built-In Features

Registered in `src/vs/workbench/workbench.common.main.ts`:

- **Package Manager** (`src/vs/workbench/contrib/packageManager/`) — Activity Bar `order: 3.5` (above Extensions). Auto-detects **npm, pnpm, Yarn, pip, Composer, and Conan**; includes scripts runner, live registry search, expandable metadata inspector, update/update-all, and audit actions.
- **Media Browser / Pixabay** (`src/vs/workbench/contrib/mediaBrowser/`) — Activity Bar `order: 4.2`. Searches Pixabay through the Cloudflare Worker proxy **`https://velocity-pixabay.javenly-617.workers.dev/`** (never embed API keys in client code). Includes Pixabay Content License attribution footer.

**Removed / archived features (do not re-enable without asking):**
- `velocityNews` (deleted; `archive/news.json` kept in `archive/`).
- `velocityAI` (deleted).
- `devEnvironments` (deleted).
- `javenlyAuth` (commented out in `workbench.common.main.ts`).

**Built-in features to rely on:**
- Markdown Preview (`extensions/markdown-language-features/`).
- WSL integration (`wsl.exe` terminal profiles + `wslFeatureInstalled` remote detection).

---

## Auto-Updates (Cloudflare Worker + GitHub Releases)

- **Worker project:** `cloudflare-updates/` (free `workers.dev` only, no custom domain).
- **Worker URL (`product.json#updateUrl`):** `https://velocity-updates.javenly-617.workers.dev`
- **Route:** `GET /api/update/{platform}/{quality}/{commit}?bg=true&u=none`
- **Supported platforms:** `win32-arm64-user`, `win32-x64-user` (`quality`: `stable`).
- **Response schema (`IUpdate`):** `{ version: "<40-char commit SHA>", productVersion, url, sha256hash, timestamp }` (`204` when up to date or unavailable).
- **Release assets per GitHub Release (`v<package.json version>`):**
  - `VelocitySetup.exe` (`OutputBaseFilename=VelocitySetup` in `build/win32/code.iss`)
  - `update-win32-arm64-user.json` (or `update-win32-x64-user.json`)
- **Critical setting:** `"win32VersionedUpdate": true` **must** remain in `product.json` — required so Inno Setup extracts `new_Velocity.exe` for `inno_updater.exe v0.26.0`.
- **Do not modify** VS Code's native updater in `src/vs/platform/update/` without explicit approval.
- **Deploy Worker after edits:** `cd cloudflare-updates; npx wrangler deploy`
- **Generate manifest:** `node cloudflare-updates/scripts/generate-update-manifest.mjs` (auto-detects `process.arch`; pass `--arch x64` for x64).

---

## Windows ARM64 Build & Packaging

- **Toolchain:** Node `24.23.0` (`.nvmrc`), pnpm `12.26.0` (`packageManager`), Python 3.x, Visual Studio 2026 Community with **ARM64 Spectre-mitigated MSVC libs** for the `v145` (`14.52.37025`) toolset.
- **Dev run:** `.\scripts\code.bat` (needs `pnpm.cmd` on `PATH`; set `VSCODE_SKIP_PRELAUNCH=1` to skip `preLaunch.ts`).
- **Build installer pipeline:**
  ```powershell
  npx pnpm run gulp vscode-win32-arm64-min
  npx pnpm run gulp vscode-win32-arm64-inno-updater
  npx pnpm run gulp vscode-win32-arm64-user-setup
  node cloudflare-updates/scripts/generate-update-manifest.mjs
  ```
- **Known build details:**
  - `vscode-win32-arm64-min` completes `package-win32-arm64` cleanly and may fail at the final optional `signtool.exe` step when no code-signing tool is installed — proceed to `inno-updater` and `user-setup`.
  - Both `build/gulpfile.vscode.ts` and `build/gulpfile.vscode.win32.ts` guard `win32ContextMenu?.[arch]` because Velocity does not define AppX context menu metadata in `product.json`.
  - `cloudflare-updates/.gitignore` excludes `node_modules/` and `.wrangler/`.
