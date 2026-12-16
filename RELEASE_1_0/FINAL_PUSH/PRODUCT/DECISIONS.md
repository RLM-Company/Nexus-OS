# Product and implementation decisions

## Baseline

- Work starts from the exact unified candidate `bfb276618ff72f3cdfcc8cc6a95b48e20b64bc94`, not stale `main`.
- Product branch: `final/stars-studio-product`; integration target: `integration/kosmora-1.0-unified-review`.
- Global shell, sidebar, chat layout and brand remain outside this branch's redesign scope. Preserve Orbit tokens and the current Stars structure. Final decorative/visual polish belongs to the separately appointed design executor.

## Agent duplication

- A duplicate receives fresh principal and assignment identities.
- It copies the profile, communication preferences and active structural positions.
- It starts paused so duplication does not silently make another executor available.
- A copied chief becomes an executor to preserve the single-chief invariant.
- Conversation history, task history, memory and per-agent resource limits are not copied.
- The original agent and its assignments are unchanged.

## Lifecycle and history

- Existing retired principals/assignments are immutable tombstones. Never physically delete them or silently revive their identifiers.
- Reversible archive must be a distinct state from retirement and pause. It must block future execution and be explicitly restorable without changing historical task identities.
- Task transfer must be a server-side versioned operation with an audit record. Do not rewire historical assignment IDs in the browser.
- A running task must not be duplicated. Transfer only after the old execution is quiescent and the system can prove no untracked external side effect; otherwise require owner intervention.

## Permissions and execution

- Autonomy levels are ceilings, not permissions.
- Skills/integration labels in an agent profile do not grant tools, scopes, computer access or external service permissions.
- Runtime status and handoff UI must reflect actual server registration, not assumptions or local visual state.
- No real payments, provider charges, production data changes, deployment or public publication are performed in this branch.

## Tooling and verification

- Repository design instructions require skills such as frontend-design, web-design-guidelines, apple-design, design-systems, motion-design, better-typography and ui-ux-pro-max for relevant UI work. Those design skills are not present in the installed skill catalog in this session; disclose this and avoid claiming skill-based visual review.
- CI is the verification source for this branch because no local repository checkout or test runner is available in this session.
