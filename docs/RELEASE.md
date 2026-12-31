# Release guide

How maintainers ship **AI Shelf** desktop builds and how users install them on Windows, macOS, and Linux.

---

## For maintainers

### Prerequisites

- Node.js ≥ 22, pnpm ≥ 10.12.1
- Prefer GitHub Actions for packaged builds (`release-windows` / `release-mac` / `release-linux`). Local packaging needs the matching OS (`pnpm dist:win` on Windows, `pnpm dist:mac` on macOS, `pnpm dist:linux` on Linux).
- **ffmpeg** on `PATH` when running `pnpm gen:docs-assets` locally (GIF step; Windows: `choco install ffmpeg` or [ffmpeg builds](https://www.gyan.dev/ffmpeg/builds/))
- Git tag `vX.Y.Z` must match the release version (e.g. tag `v2.0.0` ↔ `2.0.0`). CI runs [scripts/sync-version-from-tag.mjs](../scripts/sync-version-from-tag.mjs) so root and `packages/cli` `version` fields align with the tag before build/publish.
- **npm (preferred):** [Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) on the `ai-shelf` package — GitHub user `MomentaryChen`, repo `ai-shelf`, workflow filename `release.yml` (no path). Allows CI to publish via OIDC (`id-token: write`); no long-lived token required.
- **npm (fallback):** GitHub repo secret **`NPM_TOKEN`** — [npm access token](https://docs.npmjs.com/creating-and-viewing-access-tokens) with **Publish** (Automation / granular with publish on `ai-shelf`). Without Trusted Publishing **or** a valid token, `publish-npm` fails; desktop installer jobs still run.

### Branch flow

Normal releases: **`develop` → `release/vX.Y.Z` → `main` → tag `vX.Y.Z`**, then sync **`develop` ← `main`**. Do not tag from `develop`. Agent workflow: [.cursor/skills/ai-shelf-release/SKILL.md](../.cursor/skills/ai-shelf-release/SKILL.md).

### Pre-release checklist

1. [ ] Release prep committed on `develop`, `release/vX.Y.Z` created and merged into `main`
2. [ ] Root and `packages/cli` `version` fields match the intended release
3. [ ] `pnpm lint`
4. [ ] **Docs visuals** — if this release changes the desktop UI, refresh README / pages screenshots **locally on Windows before** tagging:

   ```powershell
   pnpm gen:docs-assets
   ```

   - Regenerates `tests/screenshots/{en,zh}/*.png` and `docs/assets/{en,zh}/terminal-demo.gif`
   - Requires a **Windows desktop** (Electron display) and **ffmpeg** on `PATH`
   - Terminal screenshots use an isolated **Demo** profile group (`tests/e2e/helpers/docs-demo-workspace.ts`), not your real workspace
   - Runs **both** locales (`en` + `zh`) so English README/`pages.md` and Chinese README/`pages.zh-TW.md` each get matching UI screenshots
   - Inventory tabs still reflect CLIs installed on your machine — review before committing
   - Individual targets: `pnpm test:e2e` with `AISHELF_DOCS_LOCALE=en|zh` (PNGs only), `pnpm gen:terminal-demo-gif` (GIFs for both locales; set `AISHELF_DOCS_LOCALE` for one)
   - Skip only when the release has **no** UI/visual changes
   - Commit the updated image files with the release

5. [ ] Local smoke test when you can: `pnpm dist:win` (Windows), or rely on CI for macOS/Linux packages
6. [ ] [CHANGELOG.md](../CHANGELOG.md) updated for user-facing changes
7. [ ] README version badge (`**vX.Y.Z**`) matches the release
8. [ ] Windows job reports **Authenticode signature present** (self-signed; SmartScreen may still warn — see [WINDOWS_CODE_SIGNING.md](WINDOWS_CODE_SIGNING.md)). macOS/Linux builds are **unsigned** for now.

### Publish via GitHub Actions (recommended)

After `release/vX.Y.Z` is merged into `main`, push an annotated tag **on `main`**. That triggers [.github/workflows/release.yml](../.github/workflows/release.yml):

```powershell
git switch main
git pull --ff-only origin main
git tag -a v1.0.0 -m "AI Shelf 1.0.0"
git push origin v1.0.0
```

1. Open **Actions** → **Release** workflow on the tag commit (`publish-npm`, `create-release`, then `release-windows` / `release-mac` / `release-linux`, then `publish-release`)
2. The release stays a **draft** until all three desktop jobs succeed, then `publish-release` makes it public. If a desktop job fails, re-run the failed jobs; until then users keep seeing the previous version. When `publish-release` is green, open **Releases** on GitHub
3. Confirm release assets include:
   - Windows: **`AI-Shelf-Setup-<version>.exe`**, **`latest.yml`**, **`*.blockmap`**
   - macOS: **`AI-Shelf-<version>-arm64.dmg`**, **`AI-Shelf-<version>-x64.dmg`**, matching **`.zip`**, **`latest-mac.yml`**
   - Linux: **`AI-Shelf-<version>.AppImage`**, **`latest-linux.yml`**
4. Confirm **`ai-shelf@<version>`** on [npm](https://www.npmjs.com/package/ai-shelf): `npm view ai-shelf version`
5. Confirm the **release description** matches **[CHANGELOG.md](../CHANGELOG.md)** for that version (CI builds it via [scripts/release-notes.mjs](../scripts/release-notes.mjs))
6. Optionally tweak wording on GitHub only for hotfixes — then mirror edits back into `CHANGELOG.md` so they stay aligned

#### Preferred: npm Trusted Publishing (OIDC)

Avoids expired/revoked tokens. On [npmjs.com/package/ai-shelf](https://www.npmjs.com/package/ai-shelf) → **Settings** → **Trusted Publisher**:

| Field                | Value                                                    |
| -------------------- | -------------------------------------------------------- |
| Provider             | GitHub Actions                                           |
| Organization or user | `MomentaryChen`                                          |
| Repository           | `ai-shelf`                                               |
| Workflow filename    | `release.yml` (filename only, not `.github/workflows/…`) |
| Allowed actions      | allow **`npm publish`**                                  |

Save, then complete a successful publish within **2 days** so npm binds the config. Workflow already has `permissions.id-token: write`. After Trusted Publishing works, you may remove `NPM_TOKEN` and optionally restrict token-based publishing in package settings.

#### Fallback: GitHub secret `NPM_TOKEN`

1. npm → **Access Tokens** → **Generate Token** → **Automation** (or granular with publish on `ai-shelf`)
2. GitHub repo → **Settings** → **Secrets and variables** → **Actions** → create/update **`NPM_TOKEN`**
3. Re-run the failed **publish-npm** job (or push a new tag)

Granular tokens expire; Automation tokens do not. Prefer Trusted Publishing for CI.

First publish: ensure the package name `ai-shelf` is available on npm (or change `packages/cli/package.json` `name` / scope before tagging).

#### Troubleshooting: `E404` on `PUT https://registry.npmjs.org/ai-shelf`

npm often returns **404 Not Found** for unauthorized publishes (missing, expired, or wrong-scope token) — even when the package already exists. Check:

1. `npm view ai-shelf version` — if this works, the package exists; the failure is auth, not “name not found”
2. Rotate or restore **`NPM_TOKEN`**, **or** configure Trusted Publishing as above
3. Re-run **Actions → Release → publish-npm** for that tag (desktop assets can already be on the GitHub Release)

Do **not** retag the same version solely for npm. After fixing auth:

1. **Re-run** the failed **publish-npm** job on the existing Release workflow run, **or**
2. **Actions → Release → Run workflow** with `npm_version` set (e.g. `4.3.1`) to publish CLI only from the latest workflow on the default branch, **or**
3. Locally: `npm publish --access public` from `packages/cli` after `npm login`

### Release page vs changelog

| Source                          | Role                                                                        |
| ------------------------------- | --------------------------------------------------------------------------- |
| [CHANGELOG.md](../CHANGELOG.md) | **Canonical** user-facing notes per version                                 |
| GitHub Release body             | Generated from the matching `## [x.y.z]` section when you push tag `vx.y.z` |
| Commit-only auto-notes          | **Disabled** — avoids diverging from the changelog                          |

Before tagging: ensure `CHANGELOG.md` has a `## [<version>]` section with the bullets you want users to see on the Release page.

### Publish manually (fallback)

Package on the matching OS, then upload the artifacts listed below to a GitHub Release. Do **not** attach unpacked folders (`*-unpacked`) for end users.

**Windows:**

```powershell
pnpm install
pnpm dist:win
```

Upload `release/AI-Shelf-Setup-<version>.exe`, `release/latest.yml`, and `release/*.blockmap`.

**macOS** (must run on a Mac; unsigned):

```bash
pnpm install
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm dist:mac
```

Upload `release/AI-Shelf-<version>-*.dmg`, matching `.zip`, `release/latest-mac.yml`, and `release/*.blockmap`.

**Linux:**

```bash
pnpm install
pnpm dist:linux
```

Upload `release/AI-Shelf-<version>.AppImage` and `release/latest-linux.yml`.

**CLI (npm):**

```powershell
node scripts/sync-version-from-tag.mjs 2.0.0   # or rely on tag in CI
pnpm install
pnpm --filter ai-shelf run build
cd packages/cli
npm publish --access public
```

Requires `npm login` locally and publish rights on the `ai-shelf` package.

### Desktop package targets

| Script                   | Output                                                | Ship to users? |
| ------------------------ | ----------------------------------------------------- | -------------- |
| `pnpm dist:win`          | `release/AI-Shelf-Setup-<version>.exe` (NSIS)         | Yes            |
| `pnpm dist:mac`          | `release/AI-Shelf-<version>-{arm64,x64}.dmg` + `.zip` | Yes (unsigned) |
| `pnpm dist:linux`        | `release/AI-Shelf-<version>.AppImage`                 | Yes (unsigned) |
| `pnpm dist:win:portable` | portable `.exe` in `release/`                         | No             |
| `pnpm package:win`       | `dist/ai-shelf.exe` (CLI only, pkg)                   | No             |

### Code signing

| Platform | Current policy                                                                                                                                      |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows  | **Self-signed** Authenticode in CI (SmartScreen may warn). See [WINDOWS_CODE_SIGNING.md](WINDOWS_CODE_SIGNING.md).                                  |
| macOS    | **Unsigned** (`CSC_IDENTITY_AUTO_DISCOVERY=false`). Gatekeeper will block until the user allows the app (right-click → Open, or remove quarantine). |
| Linux    | **Unsigned** AppImage — mark executable (`chmod +x`) and run.                                                                                       |

---

## For users

### Windows

1. Go to [GitHub Releases](https://github.com/MomentaryChen/ai-shelf/releases)
2. Download **`AI-Shelf-Setup-<version>.exe`**
3. Run the installer and follow the wizard
4. Launch **AI Shelf** from the Start menu or desktop

If Windows shows **“Windows protected your PC”**: **More info** → **Run anyway**. Expected for self-signed builds; see [WINDOWS_CODE_SIGNING.md](WINDOWS_CODE_SIGNING.md).

**Requirements:** Windows 10 or 11 (64-bit). AI CLIs must be installed separately on `PATH`. Node.js is not required for the installed app.

**Uninstall:** **Settings → Apps → Installed apps → AI Shelf → Uninstall**.

### macOS (unsigned)

1. Download **`AI-Shelf-<version>-arm64.dmg`** (Apple Silicon) or **`AI-Shelf-<version>-x64.dmg`** (Intel)
2. Open the DMG and drag **AI Shelf** to Applications
3. First launch: if macOS says the app can’t be opened, **right-click the app → Open**, or clear quarantine:

   ```bash
   xattr -dr com.apple.quarantine "/Applications/AI Shelf.app"
   ```

### Linux (unsigned)

1. Download **`AI-Shelf-<version>.AppImage`**
2. Make it executable and run:

   ```bash
   chmod +x AI-Shelf-<version>.AppImage
   ./AI-Shelf-<version>.AppImage
   ```

   Packages use electron-builder’s static AppImage runtime (`toolsets.appimage: "1.0.3"`), so **libfuse2 is not required** on modern distros.

### In-app updates

Packaged desktop builds check [GitHub Releases](https://github.com/MomentaryChen/ai-shelf/releases) on startup (after a short delay). When a newer version exists, a dialog asks to download; progress shows 0–100%, then you confirm **Restart** to finish installing.

- **First time** this feature ships: install that release manually once; later upgrades can stay in-app.
- Windows self-signed builds may still hit SmartScreen on update installers.
- **Dev / `electron .`**: no update checks (not packaged).

Maintainers: `package.json` → `build.publish` must point at this repo; CI must upload `latest.yml` / `latest-mac.yml` / `latest-linux.yml`.

---

## Version alignment

| Item                        | Example                    |
| --------------------------- | -------------------------- |
| Git tag                     | `v1.0.0`                   |
| `package.json` version      | `1.0.0`                    |
| Windows installer           | `AI-Shelf-Setup-1.0.0.exe` |
| macOS DMG                   | `AI-Shelf-1.0.0-arm64.dmg` |
| Linux AppImage              | `AI-Shelf-1.0.0.AppImage`  |
| Electron `app.getVersion()` | `1.0.0`                    |
| npm package `ai-shelf`      | `1.0.0`                    |
