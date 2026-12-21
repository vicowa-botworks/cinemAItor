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
