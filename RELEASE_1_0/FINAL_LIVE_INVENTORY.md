# Read-only final candidate inventory

Isolated operator harness for exact source 8a9208495b90790548758f1ff2266f1d1a8f5012 (PR #1034). This branch is not for merge or deployment. The existing provider workflow is replaced here only so the operator can select this branch in the Actions UI. The default-branch workflow and final candidate remain unchanged.

Push triggers credential-free guard tests. A manual dispatch with confirm_read_only=true runs the same tests and, only on the first attempt, queries the already approved model catalog and balance via GET. No generation request. The JSON artifact contains booleans for known repository settings and a coarse provider status. It never includes API keys or balance amount. GitHub runner presence is not VPS configuration, proof of provider functionality, OAuth grant, or merchant readiness. Missing values may be stored elsewhere. Nothing is enabled or provisioned.

No production data, no server access, no payment or external write. Other providers and integration accounts require their own approved test credentials and scope. No automatic retries. Design work remains independent.
