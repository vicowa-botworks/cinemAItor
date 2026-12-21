# issue-226 — Delete-time attachment cleanup for reference packs

## What this branch shipped

- PR #229 for issue #226 — code head `b830e7d` at push time; branch `issue-226` off `origin/main` @
  9eaaea4 (the #227 merge). Reviewer: requested via `abox pr-request-review` (`kind=team_reviewers`,
  `name=workers`) right after the code push — verified with `abox pr-review-requests`:
  `teams: [workers]`, `users: []` (the team-request shape).
- Delivered (issue #226, the follow-up filed from `NEXT/issue-219.md`):
  - **The defect**: `deletePack` removed the pack row but left `reference_pack_ids_json` dangling on
    every scene, shot, and storyboard panel that attached it. The dangling id failed every later
    generation hard (`backend/src/services/asset_generation.ts`: "if (!pack) throw
    notFound(`Reference pack not found: ${rawPackId}`);") and made the whole attachment list
    unsaveable while any stale id remained (`validatePackAttachments` 404s), freezing the creative
    object until a human manually detached the id.
  - **Measured first** (the failure mode had to be proven, not assumed): a probe script against the
    real driver showed `@db/sqlite` opens connections with `foreign_keys=1` and
    `ON DELETE
    CASCADE` fires, so pack _items_ do cascade — the pre-existing "SQLite FK
    enforcement is off in this app" comment on `deleteModel` (`backend/src/db/models.ts`) is wrong.
    What FKs cannot cover is the JSON text column; that is why the cleanup is explicit.
  - **The fix** (D-0023, delete-time cleanup — the issue's primary suggestion): `deletePack` strips
    the deleted pack's id from every scene, shot, and storyboard panel inside the same transaction
    as the delete (`backend/src/db/reference_packs.ts`: "db.exec(\"BEGIN\")" …
    "detachPackFromAttachments(db, id)" … "db.exec(\"COMMIT\")"). The `LIKE '%"${packId}"%'`
    prefilter matches the JSON-quoted id (pack ids are `crypto.randomUUID()` output — no LIKE
    wildcards) and each candidate is re-parsed with `parsePackIds`, so only lists actually carrying
    the id are rewritten and co-attached packs survive. `updated_at` is deliberately untouched
    (server-side referential cleanup, not a user edit). The audit row carries the detached counts.
    The OpenAPI op description and the frontend delete confirmation were updated to match
    (`frontend/src/components/reference-pack-manager.js`: "Scenes, shots and panels that attach it
    are detached automatically.").
  - **Rejected option** (D-0023): leaving the dangling id visible for manual repair — the D-0016
    detach path exists, but generation stays broken until someone walks to each object; that is
    exactly the defect #226 reports.
- Decisions: D-0023 — committed with the change it decides under a `Decision:` trailer; allocated
  through the harness allocator (re-verified after `git fetch`). Checkpoint: 3bf1099.
- Gate: `deno task lint && deno task check && deno fmt --check && deno task test` — lint clean
  (backend 190 files + eslint), check backend+frontend clean, fmt 402 files clean, backend 124
  passed (923 steps) / frontend 98 passed (611 steps), 0 failed.

## Regression tests (one per layer)

- Repo (`backend/tests/reference_packs.test.ts`): "deleting a pack strips its id from scene, shot
  and panel attachments" — strip across all three tables, co-attached keeper survives,
  untouched-scene control.
- API (`backend/tests/reference_pack_attachments.test.ts`): "deleting a pack detaches it from
  scenes, shots and panels (issue #226)" — delete → read-back of scene/shots/panels → clean re-save
  through the normal PATCH path (before the fix the stale id made every such save 404).
- Generation consequence (`backend/tests/refpacks_generation_api.test.ts`): "scene generation
  succeeds after its attached pack is deleted (issue #226)" — the exact failure #226 reports now
  succeeds with zero pack inputs instead of 404ing.

## State at hand-off

- Commits: 3bf1099 (checkpoint), b830e7d (fix + tests + `DECISIONS/D-0023.md`,
  `Decision:
  D-0023`), plus this hand-off docs commit.
- CI: the 7 checks (Lint, Type Check, Format Check, Backend Tests, Frontend Tests, E2E Smoke, Docker
  Build) gate the merge on PR #229; mergeable against main at open time (no conflicts).
- Out of scope, noted for reviewers: the FK-measurement finding contradicts `deleteModel`'s "FK
  enforcement is off" comment — correcting that comment is left out of this PR to keep it to the
  reported defect.

## 2026-12-21 second tick — review response on PR #229 (supersedes the head/gate claims above)

- Review (hermesvicowa, filed at `28b039b`): one blocker — CI Format Check red at head. The "fmt 402
  files clean" gate claim above was stale (fmt ran before the docs commit landed); reproduced with
  the CI-pinned deno 2.9.5: "Found 2 not formatted files in 404 files" — `DECISIONS/D-0023.md` +
  `NEXT/issue-226.md` (rewrap at lineWidth 100 + missing trailing newlines). Fixed in `b75cf86`.
- Non-blocking note 1 (post-commit error masking in `deletePack`) — verified by reading the code and
  measured through the real driver (scratch probes, deno 2.9.5 + @db/sqlite 0.13.0): a throwing
  statement after COMMIT inside the try makes the catch's ROLLBACK raise "cannot rollback - no
  transaction is active" over the real error, on an already-committed delete. Fixed per D-0024
  (tie-break 6 — every other transaction block ends the try with COMMIT and guards no ROLLBACK):
  `logAudit` moved outside the guarded block, commit `75387a0`. Correction to the review note: BEGIN
  sits outside the try, so a failing BEGIN propagates cleanly — no masking there.
- Non-blocking note 2 (stale "FK enforcement is off" comments) — filed as issue #230 with a
  re-measured probe (PRAGMA foreign_keys → 1, ON DELETE CASCADE fires) and the exhaustive grep of
  stale sites (5 live + 2 inside applied migrations); left out of this PR per its scope note.
- Gate re-run at `75387a0`: lint clean (backend 190 files + eslint), check backend+frontend clean,
  fmt --check clean (405 files), backend 124 passed (923 steps) / frontend 98 passed (611 steps), 0
  failed. CI at `75387a0` (run 50875518884): all 7 checks SUCCESS — the Format Check blocker is
  green on CI, not just locally.
- Review state after the push: the standing review still reads CHANGES_REQUESTED against `28b039b`
  (the push did not dismiss it); head is newer and the review's fix instruction is done. The
  re-check is the reviewer's own ("I'll re-check the new head"); the re-request belongs to the
  supervisor, not this unit.
- PR body could not be rewritten: `gh issue edit 229 --body-file` exits 2 ("the issue-edit verb adds
  one label: pass --add-label") and the shim's dispatch maps `issue edit` to `issue-add-label` only;
  `gh api` has no body-PATCH mapping either. The factory skill's `gh issue edit --body-file` route
  (recorded as verified on #269) no longer holds against the current broker shim — a harness-side
  defect, reported for a human here, not patched from the unit. The correction rides the
  review-response comment instead: pull/229#issuecomment-7923365902.
- Commits added this tick: 49a3e62 (checkpoint, pre-D-0024), b75cf86 (fmt), 75387a0 (fix +
  `DECISIONS/D-0024.md`, `Decision: D-0024`), plus this docs commit. Decision id allocated through
  the harness allocator with the worktree as cwd and re-read after `git fetch` (twice, no
  competitor).

## 2026-12-21 review-state correction (supersedes the "Review state" bullet above)

The bullet above was accurate when written; the state moved minutes later, measured on read-back:

- The reviewer re-reviewed at `75387a0` and **approved** (submitted 2026-12-21T19:07:19Z): blocker
  resolved (fmt 405 files rc 0 at head), D-0024 hardening accepted exactly as suggested — including
  the correction that a failing `BEGIN` propagates cleanly (the reviewer verified it at `28b039b`
  and withdrew that sentence of his note) — #230 confirmed as the right scope, decision paperwork
  clean, three regression files 3 passed (35 steps) locally, all 7 CI checks green.
- The docs-only push `93dd66b` (this page's addendum) then moved head past the reviewed commit and
  the approval line now reads DISMISSED — the mechanism recorded on #269 ("a docs-only push
  dismisses an APPROVED review"). Current measured state: `reviewDecision` empty, `mergeStateStatus`
  BLOCKED, `mergeable` MERGEABLE; CI at `93dd66b` (run 50876928746): all 7 checks SUCCESS.
- The dismissal note is posted on the PR: pull/229#issuecomment-7923527294 (who, which commit the
  approval was filed against, and that mergeStateStatus stays BLOCKED until the reviewer is asked
  again). The re-request is the supervisor's call, not this unit's. The approved tree's code is
  byte-identical at head — `93dd66b` changes only this hand-off page.
- Harness-side finding recorded for a human (not patched from the unit, #2147): the factory skill's
  "body rewritten with `gh issue edit --body-file`" route does not hold against the current broker
  shim — `gh issue edit` maps to `issue-add-label` only, `gh api` has no body-PATCH mapping,
  `gh pr edit` is not a verb. Body corrections ride `gh pr comment` (done:
  pull/229#issuecomment-7923365902). Pinned to project memory.

## 2026-12-21 final note — second approval and its dismissal (last push from this unit)

State moved again after the correction above; measured on read-back:

- The reviewer re-reviewed at `93dd66b` (submitted 2026-12-21T19:12:26Z) and **approved** again:
  verified this page's addendum against the patch (docs-only, accurate), confirmed all 7 checks
  green at that head, and explicitly retired the standing CHANGES_REQUESTED at `28b039b`.
- That approval now reads DISMISSED: the review-state correction above (`8448c0e`, this page +23/-0,
  no code) moved head past the reviewed commit — the same push-dismisses-review mechanism.
- Measured state at this writing: `reviewDecision` empty, `mergeStateStatus` BLOCKED, `mergeable`
  MERGEABLE; CI all-7 green at `8448c0e` (run 50877814011). The code delta between the last approved
  commit (`93dd66b`) and head is docs-only (this page).
- The second dismissal note is posted on the PR: pull/229#issuecomment-7923643872. This correction
  commit is the last push planned from this unit; the re-request is the supervisor's call. The final
  CI readback for this head is recorded in the tick's hand-off message — a page cannot cite its own
  head's CI result.
