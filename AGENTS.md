# Product work rules

## Required skill workflow — 2026-12-14

Use relevant skills for every Kosmora task. Before implementation, identify the
applicable skills, read their SKILL.md instructions unless already reviewed in
this session, and apply them during both design and verification.

For UI work, check applicability of frontend-design, web-design-guidelines,
apple-design, design-systems, motion-design, better-typography and ui-ux-pro-max.
Audit the existing screen, define the intended changes within the approved scope,
then implement. Inspect rendered screenshots at desktop and mobile sizes, exercise
affected interactions and states, fix issues and repeat the visual review.
Run relevant technical checks before delivery. Report what was actually verified
and disclose unavailable skills or checks that could not be completed.

## Requested scope and completion — 2026-12-06

Finish the scope the owner actually requested. If asked to complete a task fully,
do not submit a plan, prototype or completed substep as the finished task.
Continue authorized independent work through applicable verification without
asking whether to continue after every step. A brief requested answer can be
complete; do not expand scope merely to appear thorough. Delegates finish their
assigned scope, not unrelated work. Cancellation, missing access/input, errors
and enforced limits must be reported honestly with what remains; they never
justify a false success, bypassing permissions or an infinite retry loop.

## Current release scope — 2026-12-03

Read [the release completion scope](docs/product/RELEASE_COMPLETION_SCOPE_2026-12-03_RU.md).
The owner's target is a public release, not a beta. Complete and validate the
previously agreed functionality. Our UI responsibility is a coherent, usable
baseline with the full interaction logic; final visual design belongs to a
separate executor appointed by the owner. Deferring visual design does not defer
functional controls, errors, recovery, accessibility or real acceptance.
Preserve the approved visual direction and existing layout boundaries while
fixing functional defects. Do not add new product scope or lower release criteria
to make the remaining work appear smaller. Historical stage-order/deferred-work
notes below do not undo later owner-authorized implementation or live checks.

## Historical stage-two rules

The owner started the second product stage on 2026-10-28. Read
[the stage-two workflow](docs/product/STAGE_TWO_WORKFLOW_RU.md) before planning or
changing product functionality.

- Start with Kosmora and Koswork. Do not choose another section autonomously.
- The owner directs each section, including visible features and internal behavior.
  Agree its purpose, scenarios, differentiation and implementation scope with the
  owner before implementing or expanding it. Generic earlier permission to work
  autonomously does not authorize a new feature scope in this stage.
- Within an agreed scope, handle routine implementation and necessary fixes without
  asking the owner to approve every file or technical detail. Bring substantive
  product tradeoffs back to the owner.
- Before significant new functionality, inspect existing implementations and
  reusable solutions. Compare them with Kosmora's actual code; adapt compatible
  units, retain license notices and pin the upstream source. Verify improvements
  with project scenarios instead of repeating author benchmarks.
- On 2026-11-03 the owner approved adopting and upgrading useful missing mechanisms
  from the reviewed Ruflo plan. Read docs/product/RUFLO_ADOPTION_SCOPE_RU.md for
  that scope and progress. This does not expand device permissions or UI scope;
  Multi-Agent remains last. Routine fixes do not restart the research process.
- The owner also approved adapting useful remaining parts of the Gemini November
  delivery. Scope/dispositions are in docs/product/GEMINI_NOVEMBER_ADOPTION_RU.md.
  Preserve current stronger implementations; archived prototypes are not active
  functions. This permission does not expand device/data grants or design scope.
- Leave Multi-Agent implementation and redesign until the final section.
- Preserve existing UI boundaries in `apps/web/UI_RULES.md`. Do not change the chat,
  sidebar, logo or styling without a targeted request or agreed design scope.
- Research actual competitor behavior before making comparisons. Distinguish
  verified current features, observations and proposed Kosmora improvements.
- Stage-one live acceptance remains outstanding; do not claim it complete. VPS
  work, owner-laptop Windows acceptance and Jarvis remain deferred as instructed.
