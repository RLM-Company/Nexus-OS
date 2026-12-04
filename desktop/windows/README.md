# Kosmora for Windows

Kosmora for Windows uses the existing hosted Kosmora web application and adds narrowly scoped native features. It does not duplicate the API, authentication, project storage, Manager runtime or AI provider. The 0.12.0 candidate adds an explicitly enabled local computer executor described below.

## Computer control (0.12.0 candidate)

Open **Koswork → Управление компьютером…** in the native menu, or **Выполнить на компьютере** in the existing web Work panel when running inside this Windows client. Choose a prepared/active project and enter the task. A native dialog explains screen disclosure and asks for per-task permission. The web button only prefills this dialog; it does not start a model request or an OS action. An authorized task activates a draft project without making an initial paid call.

The executor can discover installed apps, open a catalogued app, open an HTTP(S) page in the default browser, open an existing document, focus a visible window, click, scroll and type Unicode text or common keyboard shortcuts. The API decides one structured action from a fresh primary-monitor image and bounded accessibility metadata. The next observation verifies the result; a requested action alone is not evidence of success. A model with a valid **vision** route is required; the client never substitutes a text-only route. Existing owner/project usage accounting applies.

Pointer additions include hover, horizontal scrolling, and one short drag inside the active window. Drags queue a bounded move/down/trajectory/up batch; they cannot keep a mouse button held across requests or transfer files between windows. Native path checks reject foreign/occluded window targets. Partial `SendInput` failure attempts to release only keys/buttons inserted by that batch, then terminates the uncertain action without repeating it. These additions have pure/native-struct and mocked-transport coverage; real-app gesture acceptance remains pending. The compile/check script calls no desktop-input methods.

- **Stop:** native **Остановить**, **Ctrl+Alt+Shift+K**, closing the control window or exiting the application. Changing server/account or logging out invalidates the grant. No auto-resume after restart or uncertain outcomes.
- **Bounds:** 30-minute grant, 30 steps per console task, one task per client and per owner. The mouse and keyboard belong to the agent during execution. Changed foreground/input after observation causes a fresh observation or interruption instead of typing into a stale target.
- **Human checkpoint:** an `ask_user` decision pauses the same task. No screenshots, model requests or native input occur during the pause. Unlock/sign in locally, then press **Продолжить после моего действия**. Resume sends no text or credentials; owner/origin/expiry are checked again before the next fresh observation. Stop/close still cancels the task. A checkpoint at the step cap ends with `needs_user` rather than promising further execution.
- **Command source:** before capture, the production client requires the API to declare a provider planner. Missing or mock/test planners are refused. Each command carries API-generated session/step/run/provider metadata from ModelGateway, displayed in the native journal; source claims emitted by model text are rejected. This is server-reported provenance, not an independent attestation or provider invoice. Local route preflight makes no paid request and cannot prove external provider uptime.
- **Authority:** owner session, project policy, emergency stop and privacy fence are checked by the API; the client obtains a one-use authorization for the exact proposed action before native input. A separate packaged-file renderer owns the start/stop IPC. Hosted HTML has no native input RPC. Dialogs can be cancelled by the stop signal.
- **Consequences:** the planner is instructed to request confirmation for consequential actions; native confirmation requires a fresh observation/replan. This semantic classification is model-dependent, not a guarantee that every dangerous GUI action is identified. Screen contents are untrusted evidence. Login, MFA, CAPTCHA, UAC and locked/elevated desktops require user participation.
- **Data:** primary-screen images and accessibility text go through the selected Kosmora API to its model provider after consent. This service holds images only for processing and does not persist them; provider retention is a separate policy. Session text history is ephemeral and participates in owner privacy export/deletion. The feature is not a private cloud computer or an isolated browser profile.

Source and three deterministic Windows fixtures are implemented: Unicode input in an owned window, form submission in the default browser, and exact text saved to a generated temporary document in Notepad. Native edit controls that explicitly support `WM_UNICHAR` receive UTF-32 text through that message; other controls use Unicode keyboard input. Neither path reads or modifies the clipboard. **Installer acceptance, live-model end-to-end acceptance and deployment are outstanding.** Three fixtures do not prove arbitrary application compatibility. See [the handoff](../../docs/handoff/KOSWORK_COMPUTER_CONTROL_2026-10-29_RU.md).

Explicit development checks (pinned, already available Electron 44.5.1 executable; no installer or paid model):

```powershell
node scripts/run-computer-control-live.mjs --run --electron <absolute-electron.exe>
node scripts/run-computer-control-live.mjs --run --browser --electron <absolute-electron.exe>
node scripts/run-computer-control-live.mjs --run --document --electron <absolute-electron.exe>
```

Run these from the repository root on an idle, unlocked desktop. They create temporary synthetic data only. The browser test opens one generated localhost tab; the document test opens a newly generated temporary `.txt` in its default application. They never select unrelated documents or close existing user tabs. No test control window or grant becomes a production session.

These development fixtures inject their own deterministic planner directly into the executor. They deliberately do not exercise the production API-client planner gate and must never be presented as autonomous Kosmora runs. Historical successful receipts identify that synthetic planner explicitly.

## Runtime and security model

### Local 3D models (0.28.0)

Games, Koswork and Koscode can build a `.forma` source on this PC. Use the
model panel's explicit installation/build controls. Forma 0.4.5 is downloaded
as a separate pinned GPL-3.0-or-later tool, with its LICENSE; no upstream engine
is bundled in this installer. Models have a local preview, GLB/OBJ/PNG exports
and DPAPI-protected version history. See
[the scope and acceptance contract](../../docs/product/FORMA_LOCAL_MODELING_2026-12-04_RU.md).

- First launch asks only for the Kosmora server origin. Remote servers must use HTTPS; plain HTTP is accepted only for loopback development.
- The selected origin is stored in Electron `userData/connection.json`. A replacement origin is saved only after a successful health check, so a failed edit does not destroy the last working choice.
- After the server is reachable, the shell loads the existing Kosmora web UI. Owner authentication happens in Kosmora's ordinary web login. The desktop shell does not collect, store or inject HTTP Basic credentials, passwords or tokens.
- TLS verification is Electron/Chromium's normal verification. There is no certificate-error bypass.
- Remote content runs with `nodeIntegration: false`, `contextIsolation: true` and `sandbox: true`. Connection controls are available only to the local `file:` connection screen. Hosted content receives bounded text-draft methods and an opener for the separate native computer-consent window; it cannot invoke screen, keyboard, mouse, shell or filesystem operations.
- Navigation remains on the selected Kosmora origin. External `https:`/`mailto:` new-window links require explicit confirmation before opening in the OS; automatic redirects, `file:`, `data:` and custom protocols are blocked.
- Permission requests from hosted content are denied by the shell. Add a narrowly scoped policy only if a future feature genuinely requires one.
- Downloads are accepted only when the complete redirect chain remains on the active Kosmora origin. Filenames are sanitized and existing files are not overwritten.
- A second launch focuses the existing window instead of creating a second independent desktop session.

## First run and recovery

1. Launch Kosmora and enter the HTTPS origin.
2. The app performs a bounded `/api/v1/health` request. If the owner gateway requires sign-in (HTTP 401), it checks the public `/login` page within the same timeout before opening the ordinary login flow. A failed TLS certificate is treated as a failed connection; it is never bypassed.
3. On success, the origin is saved and the hosted Kosmora UI opens. Sign in with the normal owner login shown by Kosmora.
4. If the server later becomes unavailable, the connection screen offers **Повторить** and **Сменить адрес**. The saved origin remains intact while retrying and while an unverified replacement address is being edited.
5. Use **Kosmora → Сменить сервер…** (`Ctrl+Shift+K`) to return to the local connection screen.

## Local checks

From `desktop/windows`:

```powershell
npm run check
```

This performs syntax checks for packaged JavaScript entry points and the Node policy tests. These tests are free and do not contact Kosmora or any AI provider.

## Build the Windows installer

The reproducible unsigned build command is:

```powershell
cd desktop/windows
npm run check
npx --yes electron-builder@26.17.0 --win nsis --x64 --publish never
```

The expected artifact is `desktop/windows/dist/Kosmora-Setup-0.11.2-x64.exe`. `CSC_IDENTITY_AUTO_DISCOVERY=false` is used in CI so the ordinary build does not accidentally discover a signing identity. No code-signing success is claimed by this module. The Windows mark is a native ICO generated from the selected helmet PNG by `node scripts/render-windows-icon.mjs` at the repository root; its SVG preview embeds raster artwork.

The NSIS installer is per-user, creates Start Menu/Desktop shortcuts and explicitly keeps Electron user data on uninstall (`deleteAppDataOnUninstall: false`). That preserves the selected server and the persistent Chromium session across upgrade/uninstall according to the existing Windows policy.

The Windows workflow uses verified Windows 0.8.0 from PR #292 (`266c1868`) as the upgrade baseline, and checks byte-identical connection/session sentinels through upgrade and uninstall. Version 0.9.0 uses web authentication. The previous desktop credential store, diagnostics/update runtime and signed-release stack remain available in the separate PR #292 and are outside this personal form-login runtime.

Version 0.10.0 renames the product to Kosmora and uses the owner's white helmet
logo. The existing application ID, `cosmora-windows-desktop` profile directory
and `persist:cosmora` session partition are kept for upgrade compatibility.

The hosted login now defaults to “Запомнить меня на 30 дней”. Its secure HttpOnly cookie is kept
in the existing Chromium partition, so reopening the installed app retains sign-in until
expiry or explicit logout. The owner gateway also persists session digests across restarts.
Unchecking the option uses an eight-hour session. No password is stored or injected by the app,
and the 0.10.0 installer does not need rebuilding for this server-side change.

## Installation boundary

Do not install the package automatically as part of tests. After a Windows CI/local build succeeds, the owner may manually run the generated installer. The current build is unsigned unless a separately authorized signing workflow is used, so Windows may show an unknown-publisher warning.

## Personal-install connection flow (2026-10-06)

The Windows package is a thin shell over the hosted Kosmora UI. On first launch it asks only for the
Kosmora server origin, requires HTTPS for non-loopback hosts, performs a bounded health check, and
then opens the normal hosted login page. The desktop shell does not collect or inject HTTP Basic
credentials. The selected origin is written to `connection.json` only after the remote UI loads
successfully.

If the saved server is unavailable, Kosmora shows a local recovery page. Retry keeps the same saved
origin; changing the address does not replace the saved value until the new server has passed the
check and loaded. Concurrent connection attempts are generation-gated so an older late response
cannot overwrite a newer choice.

Remote pages run with `nodeIntegration: false`, `contextIsolation: true` and `sandbox: true`. The IPC
bridge is exposed only on the packaged local connection page, and main-process connection handlers
also reject callers whose frame is not that page. Same-origin navigation remains in-app. Ordinary
HTTP(S)/mailto external links open in the system browser/mail client; file/javascript/custom schemes
are blocked. Downloads are accepted only when every URL in the redirect chain remains on the active
Kosmora origin.

## Installer lifecycle

`ci/nsis-lifecycle.ps1` provides two modes used by the Windows workflow:

- `Fresh` installs the generated NSIS package, starts the installed application in no-network smoke
  mode, validates packaged paths/version/user-data metadata, uninstalls, and requires the application
  directory to disappear.
- `Upgrade` first installs the verified Windows 0.8.0 package, seeds `connection.json` and a deterministic
  Chromium-session sentinel in the real app user-data directory, installs the current package over
  it, validates the current packaged application, requires both sentinels to remain byte-identical,
  then uninstalls and verifies that user data is preserved.

The smoke mode executes before normal server startup and never contacts Kosmora. No real password,
token or AI request is used by the lifecycle test. `deleteAppDataOnUninstall` remains `false`.

The lifecycle script refuses ordinary local machines and requires a disposable GitHub-hosted
Windows runner with its work directory below `RUNNER_TEMP`. It verifies executable metadata,
Desktop/Start Menu shortcuts, uninstall registry cleanup and byte-identical preserved user data.
Do not set CI variables manually to bypass this guard on a developer machine.

Local policy/syntax validation:

```powershell
cd desktop/windows
npm run check
```

Unsigned local Windows build:

```powershell
$env:CSC_IDENTITY_AUTO_DISCOVERY="false"
npx --yes electron-builder@26.17.0 --win nsis --x64 --publish never
```

Do not treat an unsigned build as code-signed. Installation on the owner's real machine is a separate
manual acceptance step and is not performed by these tests.

## Desktop release 0.11.0 (blocks 17–19)

The 0.11.0 **feature sources** are integrated into the same existing Electron shell. No second Electron app, Electron updater dependency, API routes, server bearer, or production data changes are involved. See [INTEGRATION_0.11.0.md](./INTEGRATION_0.11.0.md) for a complete main-chat handoff and signing protocol.

- **Window/session:** Native window position, size and maximized state persist in `desktop-preferences.json`; off-screen bounds reset safely after monitor changes. Only a known UI path with specifically allowlisted project/chat/view/surface keys can be remembered; arbitrary queries, token parameters and fragments are rejected. The existing profile `cosmora-windows-desktop`, persistent `persist:cosmora` Chromium cookie partition, and 30-day server-controlled browser login are unchanged.
- **Deep links:** The installer registers `kosmora://`. Only `kosmora://open?path=%2Fgithub` and the other statically allowlisted local UI paths are recognized. Untrusted external URLs, server overrides, deep-linked credentials and arbitrary routes cannot be opened by deep link. Startup/second-instance routing is supported with only the explicitly allowed query keys.
- **Files:** The hosted web UI's existing native file input/upload continues working; no binary file is sent through privileged desktop IPC. Native **Файлы → Выбрать папку загрузок…** selects the destination, and **Спрашивать, куда сохранить** switches to an OS Save dialog. Existing same-origin URL/redirect-chain/blob enforcement and filename collision checks remain; foreign origins and local schemes cannot download through the Electron session policy.
- **Tray:** Disabled by default. When enabled via **Настройки**, closing the window hides it; use the tray menu or double-click to restore it, and explicit **Выход** to stop the process.
- **Updates:** Checks-on-start and OS notifications are **opt-in**. The built-in Ed25519 verification requires a release public key pinned in the packaged `update-trust.json`. This source snapshot ships **without a configured key**, so the updater is disabled until an owner-configured publisher key is supplied. The release manifest must be same-origin, unexpired and signed; the installer stream must match its signed SHA-256 and size. The application never executes downloaded installers. The rollback menu reveals an earlier _previously staged and re-verified_ release for **manual** installation; it cannot conjure an installer for the installed 0.10.0 or automatically roll back Windows.

Nothing in 0.11.0 asserts Authenticode signature, Windows SmartScreen trust, an installed certificate, a published release endpoint, a successful NSIS install, or a deployed server change. The CI workflow continues to build **unsigned** NSIS installers pending a separate owner-managed signing process.

### Recovery and daily startup (0.11.1 candidate)

See `INTEGRATION_0.11.1.md` for incremental patch/Windows GUI smoke. On an authenticated owner session the desktop stores **only encrypted text drafts** under the existing application profile, isolated by server-confirmed owner ID, origin and chat/project scope. The app never retries a paid Send on reconnect; reconnect is manual from the monochrome offline page. Use **Kosmora → Выйти и удалить локальные черновики…** for explicit local logout/cleanup. Remote Chromium HTML remains sandboxed; upload picker is unchanged, downloads can be cancelled through **Файлы**. The web composer bridge integration is required; applying desktop files alone does not activate draft capture.

### Windows 0.11.1 local build and recovery

Use Node.js 22.16+ or the CI-provided Node 24. In `desktop/windows`, run `npm run check` (local policy/syntax); then on Windows, with a supported electron-builder environment:

```powershell
$env:CSC_IDENTITY_AUTO_DISCOVERY="false"
npx --yes electron-builder@26.17.0 --win nsis --x64 --publish never
```

This is an **unsigned** candidate build; record the produced `.exe` SHA-256 before handing it to another machine. Byte-identical output across hosts is **not** asserted. Do not install it automatically and do not publish its download URL as a signed update. `update-trust.json` has `publicKeyPem: null`, so Ed25519 update discovery/staging and rollback UI remain OFF until an owner-controlled release key is deliberately configured, signed manifests are hosted, and validation succeeds. Do not alter `update-policy.cjs`/`update-service.cjs` to bypass that guard. Manual rollback requires preserving the previous installer, inspecting its provenance and separately executing it; previous staged installers are not automatically run.

**Compatibility:** stable `com.cosmora.desktop` app ID, `%APPDATA%/cosmora-windows-desktop` user profile and `persist:cosmora` partition. OS-backed encrypted text-only drafts are grouped by verified account, server origin, and chat/project; no browser-local draft is migrated across accounts. Explicit native logout removes drafts, partition data and browser cookies; switching successfully to a different server removes them before loading the new server. Existing web browser/PWA keeps the original web draft store and has no Electron IPC. File drag/drop and the paperclip share one validation and upload pipeline; no privileged local file path is exposed to the page.

**Windows manual acceptance still required:** NSIS install, upgrade from 0.11.0/0.10.0, uninstall, DPAPI availability, cookie-authenticated identity endpoint, real file picker/drop/download, network disconnect/reconnect and user-facing rollback. No unsigned build implies Authenticode trust.

## Windows v0.11.2 source handoff

See [`INTEGRATION_0.11.2.md`](./INTEGRATION_0.11.2.md) and [`ACCEPTANCE_0.11.2.md`](./ACCEPTANCE_0.11.2.md). This source-only increment fixes owner-ID/session-expiry verification, prevents cross-account saves within one renderer document, cleans drafts on explicit hosted logout and closes a pagehide/accepted-message race. It preserves the previous 0.11.1 recovery implementation, web Voice/Relay features and Ed25519/hash/rollback guards.

An unsigned Windows 0.11.2 installer was built locally on 10 October 2026. See
[`WINDOWS_ROOT_INTEGRATION_2026-10-10.md`](../../docs/handoff/WINDOWS_ROOT_INTEGRATION_2026-10-10.md)
for its exact path, SHA-256, fresh Windows checks and remaining native acceptance.
The preceding source-only integration/acceptance documents retain their original Linux evidence.

The general Windows build recipe requires Node 24+:

```powershell
cd desktop/windows
npm run check
npm run verify:unsigned
powershell -NoProfile -File ci/build-unsigned.ps1
```

That script refuses existing signing secrets, disables identity auto-discovery, runs pinned `electron-builder@26.17.0 --win nsis --x64 --publish never` and hashes the actual EXE. It does not install, publish, sign or execute the installer. `update-trust.json` still has no publisher key: auto-updates stay OFF. Windows DPAPI and native lifecycle require a disposable Windows acceptance environment.
