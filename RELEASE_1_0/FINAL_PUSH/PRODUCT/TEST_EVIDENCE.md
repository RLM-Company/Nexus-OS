# Test evidence

## Current candidate

- Base candidate: `bfb276618ff72f3cdfcc8cc6a95b48e20b64bc94`.
- Product branch: `final/stars-studio-product`.
- Draft PR: #1080.
- The evidence below is tied to exact SHAs; results from older SHAs are not inherited.

## Agent duplication implementation

- Unit coverage added in `apps/web/src/app/stars/organizations/team-graph.test.ts`:
  - profile and communication preferences are preserved;
  - multiple active positions receive new IDs;
  - the copy starts paused;
  - copied chief role becomes executor;
  - per-agent resource limits are not copied;
  - repeated copies receive unique names;
  - human and retired principals are rejected.
- Browser coverage added in `apps/web/e2e/organization-team-console.spec.ts`:
  - creates a synthetic organization;
  - duplicates the selected agent through the real UI;
  - reads back the saved configuration;
  - checks paused availability and map visibility.

## CI history

- At SHA `7a755ec21f7a90c9b226049a8049145e7b75f19a`, the monorepo Verify job failed at `prettier --check .` for three changed files. No test/build stage ran in that job.
- Formatting changes were then committed. Current branch head is newer; check the current PR head and workflow runs before making any pass/fail claim.
- Dialogue communication checks passed at SHA `7a755ec21f7a90c9b226049a8049145e7b75f19a`; this is not a test of agent duplication.
- Browser scenarios and specialized image/sandbox checks were still running at the time of the last review.
- No local test runner is available in this session. No screenshot of the newly added copy action has been visually reviewed yet.

## Not demonstrated

- No live model call, paid provider call, real device execution, cloud runner, two-account live collaboration or production deployment was performed.
- Existing synthetic fixture tests must not be reported as live acceptance.
