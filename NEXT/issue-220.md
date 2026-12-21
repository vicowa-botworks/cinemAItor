# issue-220 — Reference packs, phase 2 (label-manifest compilation + assist injection + label-map UI)

## What this branch shipped

- PR #227 for issue #220 — code head `7c8e0bd` at push time; branch `issue-220` off `origin/main` @
  a0b5e62 (the #219 merge, PR #225). Reviewer: requested via `abox pr-request-review`
  (`kind=team_reviewers`, `name=workers`) right after the code push — verified with
  `abox pr-review-requests`: `teams: [workers]`, `users: []` (the team-request shape).
- Delivered (issue #220, phase 2 of `NEXT/refpacks-plan.md`):
  - **Compilation service** (work item 1, D-0019): `backend/src/services/reference_compilation.ts` —
    pure, DOM-free, unit-tested (the `continuity.ts` / `score_suggestion.ts` lineage). The seven
    content roles carry `<Role n>` labels with independent per-role counters; the three source roles
    (reference/video/audio) carry media-kind slots only (image → `<Picture n>`, video → `<Video n>`,
    audio → `<Audio n>`); presentation order images → videos → audio (#218's job-input ordering),
    stable within a kind; identity alias-when-present else slug (D-0008 decision 3); same inputs →
    byte-identical manifest text; empty input → empty text (the zero-behavior-change contract).
    Tests: `backend/tests/reference_compilation.test.ts`.
  - **Assist injection** (work item 2, D-0020): `POST /api/v1/llm/assist` gains an optional
    `references` field (enhance_prompt only, route-local parser) — the picker's role-tagged
    selection. Resolution reuses #218's `composeGenerationReferences`, so the manifest's ordering
    and dedupe are identical to the job-input ordering and unreadable assets/versions fail exactly
    like the generation routes; the request's per-entry alias (the D-0018 forward-compat carry)
    names the manifest entry, taking precedence over the registry alias. The compiled manifest rides
    in the assist system context only when the target model carries a seeded reference-guide skill
    (`sys-minimax-h3-reference`, via the route-local `REFERENCE_GUIDE_SKILL_IDS` registry) — models
    without a guide: zero behavior change, byte-identical requests. Decision-4 test: the user
    message stays byte-identical while the manifest rides in the system context. Client execution
    (commit `7c8e0bd`, `Decision: D-0020`): `buildAssistRequest` attaches the selection on
    enhance_prompt only (non-empty), `runEnhance` passes it through, and asset-generate's
    auto-enhance + manual assist send the same array the generate payload carries.
  - **Label-map UI** (work item 3, D-0021): `frontend/src/reference-manifest.js` — a pure
    client-side mirror of the D-0019 taxonomy over the picker selection (DOM-free unit tests;
    taxonomy literals pinned against the backend's so drift fails loudly) — plus the
    `reference-label-map` component: read-only chips beside the prompt on asset-generate, the only
    #219 surface that hosts the role-chip picker (measured; the picker-less surfaces got one-shot
    `pack_id` selects in #219, which produce no client-side role-tagged selection). Hidden while no
    reference carries a role; a "Compiling labels…" hint shows until every tagged asset's metadata
    resolves. Registered in the e2e smoke boot list (`e2e/tests/smoke.spec.ts`).
  - **No prompt-text rewriting** (work item 4, D-0008 decision 4): enforced by test; no
    `@token → <Role n>` substitution exists anywhere.
- Decisions: D-0019 (label taxonomy), D-0020 (assist-injection contract), D-0021 (client-side label
  map) — each committed with the change it decides under a `Decision:` trailer; D-0021 allocated
  through the harness allocator (re-verified after `git fetch`). Checkpoints: 6a57204,
  b019ca4, 3690925.
- Gate: `deno task lint && deno task check && deno fmt --check && deno task test` — lint clean
  (backend 190 files + eslint), check backend+frontend clean, fmt 401 files clean, backend 124
  passed (920 steps) / frontend 98 passed (611 steps), 0 failed.

## State at hand-off

- Commits: 6a57204 + 7ac4527 (D-0019), b019ca4 + 17c3465 (D-0020), 3690925 + c4f2c5b (D-0021),
  7c8e0bd (D-0020 client execution), plus this hand-off docs commit.
- CI: the 7 checks (Lint, Type Check, Format Check, Backend Tests, Frontend Tests, E2E Smoke, Docker
  Build) gate the merge on PR #227.
- No known open items on this branch. Follow-ups outside this ticket's scope: prepare-once
  cache/bundles/continuity (#221), demo + docs (#222).
