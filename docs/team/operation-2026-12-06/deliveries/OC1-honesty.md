# OC1 — critical judgment and honesty (Dec 8, 2026)

Leaf module `packages/core/src/critical-honesty.ts` injected into both default system prompts (chat and manager).

Invariants: evaluate ideas by consequences, not by author; argue before agreeing; no invented deadlines/statuses; distinguish code/fixture/deployed/accepted; direct refusal with risk, consequence and safe alternative for red lines; owner decides after honest analysis unless a red line applies.

Verified: chat.test.ts + manager.test.ts 13/13, tsc 0, eslint 0, prettier clean.
Honest limit: this verifies the prompt contract text, not live model behaviour. The full local core suite was unstable due to ENOSPC in a shared node_modules tree; CI will provide the full check.
