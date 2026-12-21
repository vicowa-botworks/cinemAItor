# issue-218 — Reference packs, phase 1a (pack entity, CRUD API, generation wiring)

## What this branch shipped

- PR #224 — head 29273af at push time; CI checks: Lint, Type Check, Format Check, Backend Tests,
  Frontend Tests, E2E Smoke, Docker Build. Reviewer: requested at push time via
  `abox pr-request-review` (`kind=team_reviewers`, `name=workers`) — verified
  `requested_teams: [workers]` (id 19038850) via `abox pr-review-requests`.
- Delivered (issue #218, backend only — frontend is #219):
  - Migration `0034_reference_packs.sql`: `reference_packs` (global + project scope via
    `project_id IS NULL`, `unique_slug`) + `reference_pack_items` (asset_id, role, alias, position).
    Registered in `backend/tests/migrations.test.ts` (ALL_TABLES + filename lists + count
    assertion).
  - Repository `backend/src/db/reference_packs.ts`: CRUD + item add/remove/reorder, permission
    gating mirroring `db/assets.ts` (D-0008 decision 1: global packs readable by any authenticated
    user, mutations admin-or-creator; project packs project-permission gated), per-pack alias
    uniqueness (case-insensitive, 409 on duplicate), role vocabulary validation (the BExplains set
    verbatim; 400 on unknown role, canonical lowercase storage). Attachment validation is
    centralized here (via `getPackItem`) — every creative-object writer checks attached pack ids
    against real pack items through this one rule.
  - REST `/api/v1/reference-packs` (`backend/src/routes/reference-packs.ts`) mounted in `server.ts`,
    registered in `backend/src/openapi/registry.ts` with `openApiOps` per endpoint + schemas in
    `backend/src/openapi/schemas.ts`; the bidirectional coverage test stays green.
  - Creative-object attachment + inheritance: `reference_pack_ids_json` on scenes, shots, and
    storyboard panels, exposed through the existing scene/shot/panel routes. At generation time a
    shot without its own packs inherits its scene's packs (mirroring the `@reference` inheritance
    rule); a shot carrying its own packs never receives the scene's packs twice.
  - Generation wiring: every generation surface that accepts references passes role/alias through,
    and the enqueuing code sets `reference_roles_json` on `createJob` — asset generate + edit,
    storyboard panel preview, scene/shot generate + batch, audio generate, timeline score.
    `reference_roles_json` keys follow the alias priority pack-item alias → registry alias → slug
    (D-0008 decision 3, the shape `POST /references/parse` accepts). A request accepts explicit
    `references` (with optional `role`/`alias`) or `pack_id`; packs expand server-side into
    role-tagged references resolved through current active versions (never a stored snapshot),
    deduped against explicit references by asset id, first occurrence wins (D-0008 decision 5: no
    hard count cap).
  - Deterministic role-group ordering (work item 7): composed job inputs are stably sorted images →
    videos → audio (`ROLE_GROUP_RANK` in `backend/src/services/asset_generation.ts`, the H3
    presentation order) at job creation, before slot assignment — so `{{input:<i>}}` slot numbering
    is predictable and verifiable via `GET /api/v1/jobs/:id`. Stable within a group; non-media
    references sort last. The adapters' kind routing + upload contract is untouched, and the i2v
    first-frame slot (index 0) is prepended by callers around the composition, so it is never
    reordered.
  - AST-015 dependency integration: `GET /assets/:id/dependencies` gains `reference_packs[]` (pack
    id/name/slug, item role/alias/position); the asset delete path blocks with 409 on pack usage
    like the existing in-use classes.
- Decisions: D-0009 (pack entity + CRUD semantics, effect commit d570942), D-0010 (attachment +
  inheritance, effect commit 6cf40ce), D-0011 (generation wiring, ordering, AST-015, effect commit
  f536117, corrected in the adoption commit below). No decision beyond the ticket was needed — the
  role-group ordering is work item 7 itself.
- Quarantine adoption (work item 7): the supervisor quarantine stash of 12:56 UTC (uncommitted
  partial work item 7 + the corrected D-0011 text) was adopted verbatim as commit c5e28ca. Measured
  before adopting: HEAD (f536117) carried neither the role-group sort nor the ordering test — it
  stored job inputs in position order and delegated the role-group presentation order to the
  adapters' runtime kind grouping, which does not satisfy the ticket's acceptance criterion (job
  inputs ordered images → videos → audio, verifiable via `GET /jobs/:id`; the local_cli adapter
  consumes references positionally) and the project's recorded contract (role-group ordering applied
  when the job's input versions are created, not inside the adapter). The stash added the sort in
  `composeGenerationReferences`, the pinning test ("orders job inputs images → videos → audio,
  stable within a group"), and the D-0011 correction; it applied cleanly on checkpoint 9811fc0 and
  `deno fmt --check` was clean on it.
- Gate: `deno task lint && deno task check && deno fmt --check && deno task test` — lint 188 files
  clean, check backend+frontend clean, fmt 378 files clean, backend 123 passed (905 steps) /
  frontend 92 passed (583 steps), 0 failed.

## What this branch did not deliver / what is still owed

- Frontend (issue #219): role/alias chips in the picker, `reference-pack-picker`, pack manager UI,
  scene/shot attach UI with inherited-state display. The API here is its contract.
- Label-manifest compilation + LLM assist integration (#220); derived-media cache, bundle
  snapshot/bulk-apply, continuity pack-coverage findings (#221); demo pack + shipped docs (#222 —
  when that lands, `NEXT/refpacks-plan.md` becomes `docs/reference_packs.md` + an ARCHITECTURE.md
  tree update).
- No e2e coverage for packs: the Playwright suite has no reference-pack specs; the backend tests pin
  the API, inheritance, roles keying, ordering, and the AST-015 delete block. UI tests belong with
  #219's surfaces.
- Adapter changes are out per the plan §8 rule (kind routing + upload contract stay as-is; this
  branch adds ordering only). Audio-reference gating is unchanged (audio stays video-kind-only, per
  the ticket's out-of-scope rule).

## Constraints a stranger would break

- The i2v first-frame contract: index 0 of `generation_jobs.input_asset_versions` is the panel
  preview / included current version. The role-group sort applies only inside
  `composeGenerationReferences`; callers prepend the first-frame slot around its output. Never sort
  a caller's assembled input array.
- `reference_roles_json` keys are alias-priority (pack-item alias → registry alias → slug), the
  roles-map shape `POST /references/parse` accepts. Keying on slug alone made pack aliases inert.
- Pack items resolve through the asset's current active version at generation time — no stored
  snapshot; a queued job replays the versions that existed at enqueue. Do not add snapshot
  re-resolution.
- Attachment validation stays centralized in the pack repository (`getPackItem`); scene/shot/ panel
  writers must not grow independent validation.
- Migration renumbering (if 0034 is ever taken): update the `schema_migrations` record, the expected
  filename lists AND ALL_TABLES + the count assertion in `backend/tests/migrations.test.ts` — a
  stale row fails later `deno task test` runs with "duplicate column name" in unrelated API test
  files.
- The adapters preserve order only within a kind; the role-group sort is what makes the cross-kind
  sequence deterministic. Do not remove it expecting the adapters to re-derive it.
