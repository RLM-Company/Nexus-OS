# OC1 — claim (2026-12-06)

- **ID:** OC1
- **Branch:** `team/oc1-core-work-20261206`
- **Base:** `main` `6e0b9255039b0dc0df55b1def3e871ae7021faf6`
- **Worktree:** `C:/Users/Александр/.local/share/opencode/worktree/9ff80c/oc1-core-work-20261206`
- **Area:** ordinary chat, profile, projects, Koswork work cycle, plan/timers,
  clarifications, result acceptance.
- **Files claimed (edit only here):** `apps/web/src/app/personal-settings/page.tsx`,
  new leaf modules/tests under `apps/web/src/app/personal-settings/`,
  `docs/team/operation-2026-12-06/claims/OC1.md`,
  `docs/team/operation-2026-12-06/deliveries/OC1.md`.
- **Not touching:** Stars (OC3), documents/memory (DS1), PC driver (DS2),
  common sidebar/layout, status.json, other executors' PRs/branches.

## Map (verified on base)

Most of the full Koswork loop already exists and is tested: manager-work
stages/control/result acceptance, work-runtime progress and timers, chat plan,
clarifications (server supplier + client card), verified artifact download,
result revision, recovery, owner/project isolation. Baseline
`manager-work.test.ts` 97/97 pass.

## First selected gap

Profile settings save (`personal-settings/page.tsx`) sends
`expected_version` but treats HTTP 409 (server-side version conflict) as a
generic failure with a "refresh and repeat" notice. Concurrent edits from
another tab or after login/restart lose the user's just-entered name/gender/
communication settings with no recovery path. Fix: surface conflict distinctly,
reload the authoritative settings, keep one retry with the fresh version, and
never silently overwrite newer server state.
