# Device and browser · checkpoint

**BASE_SHA** `8ab1c57a6c4b2fc8be739d125846a5f8c652067f` (main after #751). **CODE_SHA** `6f9bffeac5855651831ff1a4255321309f9a684b`. Branch `final/device-browser`.

## Browser observation and recovery

- A DOM observation and optional screenshot now stay bound to the selected tab, activation generation, view and document generation through asynchronous capture. A switch away and back also invalidates the pending observation. An isolated CDP world is saved only while its original renderer and document remain current.
- A failed background renderer releases its view without taking over a healthy active tab or invalidating its observation. A failed active renderer hands control to the user, drops stale renderer state and exposes an explicit reload. Reload keeps the logical tab ID and does not replay a previous click or input. Form state held only by the crashed renderer can be lost.
- Reproduced on the base and then reran the engine with a simulated Electron/CDP surface and the real device and tab lease modules. Base 0/5, fixed 5/5. Cases: A→B, A→B→A, screenshot while switching, background renderer crash, foreground crash and reload. Node/Electron coverage is checked separately.

## Packaged live diagnostics

- A successful report requires ordered evidence from the same connection attempt: successful health or protected health (401) with successful login probe, navigation, and a 2xx main-frame login document. Missing evidence, HTTP failure and UI bridge failure stay distinct. Existing DNS/TLS/network codes and origin validation remain in the diagnostic path.
- Pure report validator against synthetic event sequences: base 2/10, fixed 10/10. Cases include missing/reordered probes or documents, missing HTTP status, HTTP 503, an attempt mixed with a later attempt, TLS and DNS. This does not establish access to a live origin or authentication of an account.

```sh
node --test desktop/windows/test/browser.test.cjs desktop/windows/test/gui-acceptance-live.test.cjs
```

## Remaining acceptance and interfaces

- The selected local executor became unavailable. The patch was prepared over exact GitHub blobs. The Draft PR activates the existing Windows lifecycle and fixture workflows. Real Electron, the installer and update for this branch are pending workflow evidence. #751 establishes the previous candidate's installer and extracted Office fixture. The Office fixture is preserved.
- Desktop starts with a single-instance lock and owner/origin gates. The project ComputerSession is temporary, tied to owner/project and a session token. The service blocks a second unfinished session for the owner. This branch does not yet add a durable device identity or invalidate an orphaned process generation on reconnect after abrupt termination. Next isolated check: terminate the process with a server grant outstanding, reconnect with the same verified device, assert that old authorization is rejected and a new task starts without waiting for expiry.
- Stars resource ownership at the cross-runner boundary is pending. Existing engine tab ownership and exclusive native focus enforce local ordering. The contract with №3 needs a resource handle with generation and holder, and a fresh observation after transfer. №2 and №7 need to consume mode-specific authorization before dispatch. Ordinary chat must stay outside that dispatch. No additional production grants are introduced by these changes.
- Live acceptance requires an assigned HTTPS origin, a disposable approved Windows device or runner and an authorized test identity. After transport checks, sign in, open the designated synthetic document, independently compare it, interrupt/reconnect, transfer control, then update and verify the saved connection. No action was run on the owner's device.
