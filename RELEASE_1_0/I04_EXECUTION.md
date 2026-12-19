# I04 — Execution acceptance

## Koscode

The existing live runner is operator-only. Do not execute it against the
product repository. Configure a separate disposable GitHub repository
containing the two scoped fixture files and their required test dependencies.
Bind staging's GitHub connection to that repository only.

Before generation, collection or publication, set:

- `COSMORA_CODE_TEST_REPOSITORY`: exact disposable owner/repository.
- `COSMORA_CODE_DISPOSABLE_CONFIRMED=DISPOSABLE_REPOSITORY_ONLY`.
- `COSMORA_CANDIDATE_SHA`: exact source SHA, independently checked against
  the deployed build (the runner records an operator assertion).
- The existing explicit action, opt-in, owner session and private receipt
  directory parameters.

Publication requires independent review and testing of the exact proposal
bytes. The runner compares the saved proposal and receipt with fresh server
evidence and sends only the freshly verified bytes. Never merge the resulting
draft PR. Independently confirm the PR is draft, scoped to the intended file
and in the disposable repository. Reconcile actual usage and any uncertain
external operation before another attempt. The operator confirmation alone
does not prove a repository is disposable.

## Computer Use and Windows

The existing local fixtures cover capability negotiation, session ownership,
one-action grants, privacy, interruption and policy revocation. The Windows
native fixture runner is not evidence of physical installation or reconnect.

Required physical staging checks, in a disposable Windows profile:

1. Verify signed build identity, install and launch; record exact version.
2. Connect an authenticated disposable owner and scoped project.
3. Exercise only an explicitly approved benign action in a disposable fixture.
4. Disconnect, reconnect, revoke access and verify an old grant cannot act.
5. Interrupt a task and verify recovery without replaying a native action.
6. Verify installer upgrade/uninstall and record sanitized results.

Do not run a real model, publish a PR, or control a real device without the
appropriate explicit approval. I04 remains blocked until observed staging
evidence is independently checked.
