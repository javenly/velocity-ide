# Javenly Velocity Auto-Updates (Windows x64 User Setup)

Deployable Cloudflare Worker that connects **Javenly Velocity's native Windows updater** to **GitHub Releases** on `javenly/velocity-ide`, using only free `workers.dev` hosting (no custom domain required).

- **Worker URL:** `https://velocity-updates.javenly-617.workers.dev`
- **Route:** `GET /api/update/{platform}/{quality}/{commit}` (supports `win32-x64-user` and `stable`)
- **Manifest asset:** `update-win32-x64-user.json`
- **Response schema (`IUpdate`):**
  ```json
  {
    "version": "<40-char git commit SHA>",
    "productVersion": "<package.json version>",
    "url": "https://github.com/javenly/velocity-ide/releases/download/v<version>/<installer.exe>",
    "sha256hash": "<lowercase 64-char SHA-256 hex>",
    "timestamp": 1766760000000
  }
  ```
- Returns **HTTP `204 No Content`** when no update is available, the platform/quality isn't supported, the release/asset is missing, JSON is invalid, or GitHub API fails.

---

## 1. Install Dependencies

```powershell
cd cloudflare-updates
npm install
```

## 2. Deploy the Worker

```powershell
npx wrangler login
npx wrangler deploy
```

Confirm the deployed URL is `https://velocity-updates.javenly-617.workers.dev` (matching `updateUrl` in the root `product.json`).

## 3. Build the Windows ARM64 (or x64) User Setup Installer

From the repository root (`C:\Users\dylan\Projects\velocity-ide`):

```powershell
# ARM64 (current machine):
pnpm run gulp vscode-win32-arm64-min
pnpm run gulp vscode-win32-arm64-inno-updater
pnpm run gulp vscode-win32-arm64-user-setup

# x64:
pnpm run gulp vscode-win32-x64-min
pnpm run gulp vscode-win32-x64-inno-updater
pnpm run gulp vscode-win32-x64-user-setup
```

The installer is created at `.build\win32-arm64\user-setup\VelocitySetup.exe` (or `win32-x64`).

> Make sure your release commit is clean and matches the commit passed into the manifest generator (`git rev-parse HEAD` or `$env:BUILD_SOURCEVERSION`).

## 4. Generate the Release Manifest

From the repository root:

```powershell
# Auto-detects host arch (arm64 on ARM64 PC), writes update-win32-arm64-user.json:
node cloudflare-updates/scripts/generate-update-manifest.mjs

# Or specify arch explicitly:
node cloudflare-updates/scripts/generate-update-manifest.mjs --arch x64
```

This writes `.build\win32-x64\user-setup\update-win32-x64-user.json` using:
- Actual 40-char commit SHA (`BUILD_SOURCEVERSION` or `git rev-parse HEAD`)
- Actual `version` from root `package.json`
- Actual installer filename (`VelocitySetup.exe`) and GitHub Release download URL (`v<version>`)
- Real lowercase SHA-256 hash computed from the installer file
- Current millisecond Unix timestamp (`Date.now()`)

Optional flags:
```powershell
node cloudflare-updates/scripts/generate-update-manifest.mjs `
  --installer ".build\win32-x64\user-setup\VelocitySetup.exe" `
  --tag "v1.152.0" `
  --asset-name "VelocitySetup.exe" `
  --out ".build\win32-x64\user-setup\update-win32-x64-user.json"
```

## 5. Create a GitHub Release & Upload Assets

1. Go to `https://github.com/javenly/velocity-ide/releases/new`.
2. Set **Tag** to `v<package.json version>` (e.g. `v1.152.0`).
3. Upload **both** files from `.build\win32-x64\user-setup\`:
   - `VelocitySetup.exe` (must match the filename in `url`)
   - `update-win32-x64-user.json` (**exact name required**)
4. Publish the release.

## 6. Test Automatic Updates

> Note: VS Code's updater is **always disabled in dev mode** (`scripts/code.bat`). You must test using an **installed packaged build**.

1. Install build **A** using its `VelocitySetup.exe`.
2. Check the Worker directly in PowerShell:
   ```powershell
   # Should return HTTP 204 when up to date (replace with build B's commit SHA):
   curl.exe -i "https://velocity-updates.javenly-617.workers.dev/api/update/win32-x64-user/stable/<BUILD_B_COMMIT_SHA>?bg=true&u=none"

   # Should return HTTP 200 with JSON when outdated (replace with build A's commit SHA):
   curl.exe -i "https://velocity-updates.javenly-617.workers.dev/api/update/win32-x64-user/stable/<BUILD_A_COMMIT_SHA>?bg=true&u=none"
   ```
3. Publish build **B** (higher commit SHA, updated `update-win32-x64-user.json` + `VelocitySetup.exe`) as the latest GitHub Release.
4. Open the installed build **A** (or run **Help → Check for Updates...**). It downloads in the background, verifies SHA-256, runs Inno Setup silently with `/verysilent`, and prompts **Restart to Update** to relaunch into build **B**.
