# Private hosted alpha

This stack runs the actual Next interface and Node API on a single VPS. Caddy terminates HTTPS,
serves an ordinary owner login form and checks a revocable, HttpOnly cookie before
serving private routes. An internal gateway verifies the existing password with scrypt, bounds
login attempts and rejects cross-site form submissions. The checked-by-default “Remember me for
30 days” option retains sign-in across client and gateway restarts; unchecking it keeps the
eight-hour session. Session digests persist in the dedicated `owner_sessions` volume with a
private, atomically replaced file. Neither passwords nor raw cookies are stored there. Logout
revokes the device session, and a changed password hash or HTTPS origin invalidates saved
sessions. An invalid store fails closed. Caddy supplies the short-lived server-side bearer
session before proxying `/api/*`; that token never reaches the browser. Only ports 80 and 443 are
published; the API and web server share a private Docker network. SQLite and Caddy certificates
use persistent volumes. This is an owner-only alpha, not a multi-user deployment.

## Before starting

- Use a VPS with Docker Compose 2.30+ and a domain with an A/AAAA record pointing to that VPS. Open
  inbound 80/443. Keep SSH access private. Do not run this stack on a shared public computer.

  A public IP can also be used with the optional `compose.ip.yaml` overlay. Set
  `COSMORA_DEMO_DOMAIN` to that IP in both the shell and `private/site.env`, then use
  `docker compose -f compose.yaml -f compose.ip.yaml` for **every** command below. The IP Caddyfile
  requests a trusted Let's Encrypt `shortlived` certificate and supplies a default SNI for clients
  without SNI. Domain deployments use the base Compose file. The two Caddyfiles share the same
  owner authentication and API proxy rules. See the
  [IP certificate policy](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability).

- Review and integrate the live route and interface PRs. The source checkout must include both
  changes. No model key, session token or password belongs in Git or chat.
- From the repository root, work in `deploy/alpha`. Put private values in the ignored `private/`
  directory with mode `0700`. The files inside it must have mode `0600`.

Create `private/model.env` containing the reviewed `MODEL_PROVIDER`, `MODEL_PROVIDER_ID`,
`MODEL_NAME`, `MODEL_BASE_URL`, `MODEL_API_KEY`, `MODEL_REGISTRY_PATH`, and
`MODEL_FALLBACK_TO_MOCK=false`. Set `MODEL_MAX_ATTEMPTS_PER_ROUTE=1` for the first live trial.
Use the opt-in Manager route only after checking its still-current evidence, price and privacy
limitations. Never commit the file. `MODEL_API_KEY` must stay on the API service only.

Create `private/site.env` with the following line:

```dotenv
COSMORA_DEMO_DOMAIN=demo.example.com
```

Export `COSMORA_DEMO_DOMAIN` in the shell (same value) for Compose interpolation. Do not put the
password in shell history. Keep `private/site.env` mode `0600`. Save the owner password in
`private/owner-password` with mode `0600`, then prepare its scrypt hash without printing it.
Existing deployments reuse their existing owner password; no credential change is needed:

```sh
docker run --rm --network none -v "$PWD/private:/run/cosmora" -v "$PWD:/run/owner-login:ro" \
  node:24-bookworm-slim node /run/owner-login/prepare-owner-login.mjs
```

This creates `private/owner-login.env` with mode `0600` and refuses to overwrite an existing file.
Only the login service receives it. Browser Basic credentials are ignored; no Basic challenge
is sent, preventing `ERR_INVALID_AUTH_CREDENTIALS` in embedded browsers.

## Boot sequence

```sh
cd deploy/alpha
mkdir -m 700 -p private
docker compose -f compose.yaml build
docker compose -f compose.yaml up -d api web
```

After `api` is healthy, issue a seven-day session. This command writes the token to an ignored,
private file for Caddy; it does not print the token:

```sh
docker compose -f compose.yaml run --rm --no-deps \
  -e COSMORA_SESSION_FILE=/run/cosmora/owner-session.env \
  -v "$PWD/private:/run/cosmora" api node deploy/alpha/issue-owner-session.mjs
docker compose -f compose.yaml up -d owner-access edge
```

API, Next and the owner login service have container health checks. Caddy starts only after all become healthy.
`docker compose -f compose.yaml ps` reports this state; a running container alone is insufficient.
The API check verifies SQLite, and the checks follow no redirects. These checks establish service
availability, not live-model readiness.

If `owner-session.env` already exists, the issuer refuses to overwrite it. To rotate, stop `edge`,
rerun the issuer with `-e COSMORA_ROTATE_SESSION=1`, then start `edge`. The old active session is
revoked and the new token replaces it atomically on disk. Session expiry is seven days; plan a
rotation before it expires. Caddy credentials and the bearer session are separate; losing one
does not silently grant access to the other.

Keep the separate Basic owner password in `private/owner-password`, mode `0600`, as one line.
Use a private editor; never put it into a shell command, command-line argument, Git or logs.
The access verifier reads this file without printing it and checks the actual HTTPS edge:

```sh
docker compose -f compose.yaml run --rm --no-deps \
  -e COSMORA_ACCESS_ORIGIN="https://$COSMORA_DEMO_DOMAIN" \
  -v "$PWD/private:/run/cosmora:ro" \
  api node deploy/alpha/verify-access.mjs
```

Run it after deployment, credential/session rotation and during manual maintenance checks. It
requires unauthenticated interface requests to redirect to `/login` and health requests to return
401 without a Basic challenge, then verifies a form login and authenticated
interface access, concurrent same-origin script/style loading with correct MIME types,
healthy SQLite, exactly one current hosted owner session and global stop status. Unauthenticated
navigation and API boundaries are checked again while assets are fetched. This catches the
wrong-upstream authentication race that simple sequential checks missed; Caddy is pinned to
the patched 2.11.7 release. Asset redirects and off-origin asset credentials are rejected.
A session with 24 hours or less remaining fails with a rotation reminder. This catches an expired
bearer session even when the public API health check still returns 200. Redirects are never
followed, TLS certificate validation stays enabled, and failure output excludes response bodies
and credentials. The command sends only GET requests and never calls a model, rotates credentials
or clears stops. A PASS establishes owner access; it does not establish live AI readiness.
This is a manual command; no timer or automatic renewal is installed.

Check `https://<domain>/api/v1/health` and the Work screen after logging in. The health endpoint
must also be password-protected at the edge. Before a paid trial, run the no-cost hosted preflight
inside the API container:

```sh
docker compose -f compose.yaml exec api node deploy/alpha/preflight.mjs
```

It checks the configured live route, Manager stages, SQLite and emergency stops without a provider
call. Check project limits separately in Control Center. If the route has no verified price, a
monetary cap cannot be proven; keep the first task short and review provider billing before use.
The existing `manager:smoke` command checks two chat responses, **not** the full Manager work
loop. A real Manager task must be observed separately and capped. Never treat mock output as proof
that a model answered.

Run `node scripts/manager-compatible-fixture-smoke.mjs` after building the monorepo to exercise
the external adapter with a local streaming fixture, without contacting the real provider. Creating
a **new** project also starts one chat request. The first full Manager task therefore uses up to
four model requests in this flow: the project chat, plan, draft and Critic. The task's three-request
limit does not include the earlier project chat. Create a short project brief and check its usage
before starting the task.

This deployment is intentionally single-instance: SQLite is not shared across replicas. Back up
`cosmora_data` securely before updates. Do not publish the current static Sites preview as a live
AI demo; it does not include this API or its database.

## Database backup and recovery

The backup command uses SQLite's online backup API, including committed WAL records. It opens
the source read-only, verifies the copied database with `PRAGMA integrity_check`, and publishes
a private snapshot plus a byte count and SHA-256 manifest. It never copies a live database file
with `cp`. Backups contain private chats, projects and identity data; keep them outside Git and
public web directories.

```sh
mkdir -m 700 -p private/backups
docker compose -f compose.yaml run --rm --no-deps \
  -v "$PWD/private/backups:/run/cosmora-backups" \
  api node deploy/alpha/sqlite-backup.mjs create
```

The command prints only the new manifest path. To check an existing snapshot, pass that exact
path to `node deploy/alpha/sqlite-backup.mjs verify <manifest.json>` with the same mount.
Verification checks both hash and SQLite integrity and rejects paths outside the manifest
directory. Each run creates a new snapshot; there is no automatic deletion or retention policy.
Keep a protected copy on another machine as well, because a backup on this VPS cannot survive
loss of the VPS. Transfer the matching `.sqlite` and `.sqlite.json` files together.

For a recovery rehearsal, copy the verified snapshot into a **new** Docker volume or private
directory. Start only an API container against that copy on an unpublished network with
`RUNTIME_EMERGENCY_STOP=true`, no live provider credential and no mock fallback. Verify SQLite
health, saved records and owner identity. The source backup must stay unchanged. Never point the
rehearsal at the active `cosmora_data` volume or expose its routes.

For an automated **SQLite-backed results** rehearsal with an explicitly selected mock provider,
see [RESTORE_REHEARSAL_RU.md](RESTORE_REHEARSAL_RU.md). It checks real API reads, owner isolation,
interrupted work and SIGKILL/graceful restarts on a separate copy. External files, keys and actual
production cutover require their own recovery procedure; passing this drill does not restore them.

Actual recovery requires a maintenance window: stop edge, API and Next, preserve the current
volume, restore into a new volume, and explicitly select it. Start the API with the environment
emergency stop still enabled. Issue a **new** owner session for the restored database and recreate
edge so it receives the new token. A token/session from after the backup may not exist in the
restored database. Complete authenticated checks before reopening access or resuming model calls.
Application rollback and database recovery are separate operations; an older image must be
compatible with the selected database schema.

Run `pnpm test:deploy` to check WAL snapshot recovery, tampering, missing databases, private Linux
permissions, directory boundaries, container health and owner access verification. It is included
in `pnpm check`.

## Private MVP integrations

### First funded start from the environment pause

The environment pause cannot be cleared by the browser or ordinary clearance API. Offline
operator recovery uses `recover-environment-stop.mjs` after a fresh verified SQLite backup,
confirmed absence of active/queued work, stopping the API, and setting
`RUNTIME_EMERGENCY_STOP=false` in the protected runtime file. The CLI requires
`COSMORA_API_STOPPED=1`, `COSMORA_RECOVERY_ACK="CLEAR ENVIRONMENT STOP OFFLINE"`, the exact
`COSMORA_RECOVERY_ACTIVATION`, registered active `COSMORA_RECOVERY_OWNER`, a nonblank
`COSMORA_RECOVERY_REASON`, and `COSMORA_RECOVERY_BACKUP` under `/run/cosmora-backups/` less than
one hour old. It clears only that environment-triggered process activation and atomically
appends its original activation facts and operator reason to the immutable clearance audit.
Owner-triggered stops still use their existing bound step-up recovery. Restart the API and
verify authenticated health, clear execution status, disabled mock fallback and one route
attempt before a short live request. Keep the old protected environment file for rollback.

For a public repository without account delegation, set `GITHUB_PUBLIC_READ=true`,
`GITHUB_OWNER_ID` and an explicit `GITHUB_REPOSITORY=owner/repo` in the private
API environment. Do not supply a token in this mode. This switch suppresses
token use and all draft publication. On /github the owner can browse branches,
open text blobs and import into a chat. GitHub status returns `read_only: true`,
`configured: false`, with no authenticated workspace scope. Anonymous limits
apply per outbound IP. Disable the flag and recreate the API to disconnect.
This does not enable scheduled jobs or grant account access.

For private Koscode access, mount a dedicated read-only file in the API container
at `/run/secrets/kosmora_github_token`. Set `GITHUB_TOKEN_FILE` to that exact path,
`GITHUB_PUBLIC_READ=false`, `GITHUB_REPOSITORY=owner/repo` and `GITHUB_OWNER_ID` in
the private API environment. Use a single regular file, owned by root or the API user,
readable by the API user, mode 0400 or 0600. A trailing LF or CRLF is optional.
Do not mount the file in Web, the executor or the model runner. The legacy direct
`GITHUB_TOKEN` setting remains available only without a file. Ambiguous or invalid
file settings fail startup. Public read mode ignores both sources.
Recreate the API after rotation. Verify the owner sees the intended repository
at `/api/v1/github/status` before requesting any changes. Revoke at GitHub and
remove the mount and file variable to disconnect. Restore the original public
read settings and recreate the API if needed.
The configured owner ID must match the authenticated hosted owner. Missing owner binding disables
GitHub in production. Use a fine-grained, expiring token scoped to one repository with Contents and
Pull requests read/write and Metadata read. No GitHub key reaches the web container or JSON status API.
Keep process emergency stop enabled until the owner resumes the live trial; GitHub publication
also respects this stop, while repository reads and preparing review remain available.

**GitHub connection check before Koscode jobs**

The optional `compose.github-file.yaml` overlay sets the private mode only
for the API. Provide `KOSMORA_GITHUB_OWNER_ID` and `KOSMORA_GITHUB_REPOSITORY`
to Compose and mount the dedicated file from
`/opt/kosmora/connector-secrets/github.token`. The source must already exist.
Remove any direct `GITHUB_TOKEN` from the API environment before using the overlay.
Inspect the resolved service mounts privately. Apply this overlay last, after
checking that the installed API includes `apps/api/dist/github-preflight.js`.

Use an independently verified default-branch SHA for the connected repository,
which may differ from the Kosmora deployment revision. For example, inside a
disposable container with the intended API settings and credentials, run:

```sh
node /app/apps/api/dist/github-preflight.js private "<owner-id>" "<owner/repo>" "<40-hex-sha>"
```

Use `public` with public read mode and no secret. A nonzero exit blocks acceptance.
The command checks the configured owner binding, repository visibility and the
default branch tree using GET requests only. It never submits a job, writes a
branch, or verifies a signed-in user's session. A successful check reports
`publication: "untested"`. Validate the session separately. Any live write
requires review and explicit approval of the patch in a disposable repository.

### Optional private web search and Deep Research

The API uses the internal SearXNG origin. No search port is published. Only queries
meant for public search should be submitted. Query text is sent to external engines.
The private overlay disables the SearXNG container log driver and access log, limits
the worker count and checks the local health endpoint.

On a **fresh** Linux host with Python 3, from `deploy/alpha`, run the following
as the operator. Run the initializer as root. The private directory must be
owned by root with mode 0700. It is excluded from Git and Docker build contexts.

```sh
python3 test/search_settings_test.py
python3 init-search.py
```

The initializer creates a new random server secret, pins the settings file to
UID/GID 977 and mode 0400 and refuses to replace an existing file. Check the
SearXNG account and healthcheck path when updating the image digest. On upgrades
or restore, retain the original private file. Do not initialize a replacement.
Back up the active Compose files, service wrapper, private settings and data
before switching. Test the restore separately.

Append `-f compose.search.yaml -f compose.search-private.yaml` **after the existing
files in every Compose invocation**, including maintenance. Keep the existing
project name, working directory and environment. Inspect the resolved config
privately. Only the search service and API `WEB_SEARCH_ORIGIN` should change.
Start search first, wait for healthy, then recreate the API during an idle window.
Check API and web revisions and keep authorization settings unchanged.

Verify unauthenticated access is denied. After login check
`GET /api/v1/web-search/status` and `GET /api/v1/research/status`, a text query and
an image query via `POST /api/v1/web-search`. Use a disposable project for research.
Check A0 denial, A1 success with `synthesize: false`, real excerpts and both
downloads. Empty or throttled engines are not proof of success. Keep paid
synthesis and any external write separate. For rollback restore the previous
wrapper and API settings, recreate and verify the API, then stop only the
newly introduced search service. Never remove the data volume.

Back up before applying migrations 0021–0024. Rollback to the previous image remains compatible
because these migrations only add tables/columns and retain all existing records.

### Optional scoped DeepWiki preview

Set `KOSMORA_MCP_PUBLIC_OUTLINE=1` only for an anonymous DeepWiki endpoint
with one pinned `KOSMORA_MCP_DEEPWIKI_REPO`, a document name, an owner,
and a project. With this opt-in, discovery and the outline preview can satisfy
a bare SCOPED integration grant. Project read for preview must be autonomous
or full. Extra conditions, object scopes, arbitrary tools, and save operations
are outside this validator. Disable the flag and restart the API to revert.
