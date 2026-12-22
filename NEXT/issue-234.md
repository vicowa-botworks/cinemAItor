# issue-234 — Reference label map: explicit "unresolved" marker for both-null chip entries

## What this branch shipped

- PR #235 for issue #234 — code head `becddb5` at push time; branch `issue-234` off `origin/main` @
  `6dfa9a9` (the #231 merge). Reviewer: requested via `abox pr-request-review`
  (`kind=team_reviewers`, `name=workers`) right after the code push — verified with
  `abox pr-review-requests`: `teams: [workers]`, `users: []` (the team-request shape).
- Delivered (issue #234, cosmetic — filed from the #220 closure measurements; the PR #227 approving
  reviewer ruled it non-blocking):
  - **The defect**: the read-only reference label-map chip rendered its label column as
    `entry.label ? <label> : <slot>`. A source-role entry (reference/video/audio — no role label by
    design) whose asset metadata could not be resolved (the fetch failed, or the asset was deleted
    after selection) compiles to `label = null` AND `slot = null`, so the ternary rendered an empty
    `<span class="tag">` inside the chip plus a stray 6px flex gap.
  - **The fix** (D-0028): a pure helper `chipTagFor(entry)` in `frontend/src/reference-manifest.js`
    returns `{ text, unresolved }` — role label first, then the media slot, then the "unresolved"
    marker — so the repo's unit-testable pure-module pattern covers the decision. The component
    (`frontend/src/components/reference-label-map.js`) renders the marker with a `.tag-unresolved`
    class (the `var(--color-warning, #d9a441)` convention ai-assist-dialog and asset-generate
    already use) plus an explanatory title; the valid-label and valid-slot branches render exactly
    what they rendered before, and the flex gap disappears with the empty span.
  - **Tests**: `frontend/tests/reference-manifest.test.js` pins all three helper branches plus a
    missing-entry guard; a new compiler test pins the precondition the marker keys on — both-null is
    emitted only for a source role with unresolved metadata (a content-role entry always carries a
    label; the picker only offers image/video/audio, so a resolved source asset always has a slot).
  - **Scope**: frontend display only. The compiler's entry shape (`label`/`slot` nullable) and the
    backend assist manifest are untouched — `entryLine` in `services/reference_compilation.ts`
    already handles the nulls without empty tokens. No retry of a failed fetch is added (the issue
    is cosmetic-only; a retry would change the resolve lifecycle for a display concern).
- Decisions: D-0028 — committed with the change it decides under a `Decision:` trailer; allocated
  through the harness allocator (re-verified after `git fetch`). Checkpoint: 5dbfa84.
- Gate: `deno task lint && deno task check && deno fmt --check && deno task test` — lint clean
  (backend 190 files + eslint), check backend+frontend clean, fmt 409 files clean, backend 124
  passed (923 steps) / frontend 99 passed (616 steps), 0 failed.

## State at hand-off

- Commits: 5dbfa84 (checkpoint), becddb5 (fix + tests + `DECISIONS/D-0028.md`, `Decision: D-0028`),
  plus this hand-off docs commit.
- CI: the 7 checks (Lint, Type Check, Format Check, Backend Tests, Frontend Tests, E2E Smoke, Docker
  Build) gate the merge on PR #235; mergeable against main at open time (no conflicts).
- No known open items on this branch. The compiler entry shape and the backend manifest are
  deliberately untouched (see Scope above).
