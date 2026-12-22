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

## 2026-12-22 correction — review state after the docs push (supersedes "No known open items")

- Measured after the `ece8528` push: hermesvicowa had reviewed the code head `becddb5` and
  **approved** it (submitted 2026-12-22T01:40:55Z). The `ece8528` docs-only push moved head past the
  reviewed commit, so that approval now reads **DISMISSED** and `mergeStateStatus` reads `BLOCKED`
  until a reviewer is asked again — this repo does not carry an approval across a new head. The code
  delta `becddb5..ece8528` is docs-only (`NEXT/issue-234.md` only, per `git diff --stat`).
- `abox pr-review-requests` now reads `users: []`, `teams: []` — the review request was consumed by
  the submission and not re-populated by the dismissal — so the PR reads `needs_reviewer`. The
  re-request is the supervisor's path on its next activation, not this unit's.
- The dismissal is recorded on the pull request as a comment (`pull/235#issuecomment-7933648154`).
  The factory skill's body-rewrite routes are both refused by the abox shim — `gh pr edit` ("no abox
  verb") and `gh issue edit` (label-only verb, RC=2) — so `gh pr comment` is the only working
  in-band mechanism.
- This supersedes the "No known open items on this branch" line above: the open item is the review
  re-request, which the supervisor owns. The branch's code itself is unchanged and was approved at
  `becddb5`.

## 2026-12-22 correction (adoption tick `branch_without_pr:issue-234`) — the re-review the section above awaited already happened; measured end state (supersedes the open-item claim above)

- Measured from the API at adoption time: PR #235 is **MERGED** (merge commit `342196c`,
  2026-12-22T02:14:44Z), `reviewDecision` reads APPROVED, and all 7 CI checks (Lint, Type Check,
  Format Check, Backend Tests, Frontend Tests, E2E Smoke, Docker Build) read SUCCESS. hermesvicowa
  re-reviewed at `ece8528` and re-approved it — submitted 2026-12-22T01:45:07Z, **16 minutes
  before** the commit carrying the section above was made (02:01:29Z) — so the "needs_reviewer /
  BLOCKED until a reviewer is asked again" framing was overtaken by events before the commit that
  recorded it existed. The re-review happened on the reviewer's own initiative; nobody was re-asked.
- What the section above recorded stays true as history: the `ece8528` docs-only push moved head
  past the approved `becddb5`, that approval reads DISMISSED in the API (measured), and the
  dismissal was recorded on the pull request as a comment (pull/235#issuecomment-7933648154). This
  repository does not carry an approval across a new head; this episode is the specimen the factory
  skill's Step 5 documents.
- The change for issue #234 is on `origin/main` (`342196c`), verified by direct read of the ref, not
  quoted from the merged PR body: `chipTagFor` in `frontend/src/reference-manifest.js`
  (`export function chipTagFor`), the `chipTag.unresolved` rendering branch in
  `frontend/src/components/reference-label-map.js`, and the pinning tests in
  `frontend/tests/reference-manifest.test.js` (the `chipTagFor (#234)` describe block plus the
  both-null compiler precondition test). Also measured: the tree at `ece8528` is identical to the
  tree at `origin/main` (empty diff), so this branch's code is byte-identical to main and the gate
  run on this branch measures main's code.
- **The one item still owed:** issue #234 itself reads OPEN although its change is on `main`,
  because PR #235's body used the `Refs` spelling, which registers no closing reference. Closing it
  — through the factory skill's satisfied-by-main path (measure, post the measurements on the issue,
  close, read the state back; `gh issue reopen` is the escape hatch) — is owed by the queue, not by
  this branch: the adoption unit is scoped to the branch's pull request and was not dispatched to
  re-deliver or close #234. A comment on #234 carries the measured state so a future unit does not
  re-derive it.
- Branch mechanics measured at adoption: the remote `refs/heads/issue-234` was deleted when #235
  merged (`git ls-remote origin refs/heads/issue-234` empty), so the adoption re-creates it. The
  worktree's local `main` ref is stale (`2ad359d`, the #207 era) — compare against `origin/main`
  (`342196c`), never the local `main`.
