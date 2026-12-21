# issue-221 — Reference packs Phase 3 (derived-media cache, bundles, continuity)

Partial delivery, work item 1 of 3 shipped on this branch. Budget ran out mid-tick; exact state
below so the next unit resumes without recon.

## What this branch shipped (commit: derived-media cache)

- **D-0022** (DECISIONS/D-0022.md): the prepare-once derived-media cache.
  - Migration `0035_derived_media_cache.sql`: `derived_media_cache` index table, PK
    `(asset_version_id, purpose)`, FK cascade on `asset_versions` delete. Derived bytes live in the
    existing content store (dedup by SHA-256 free).
  - `backend/src/db/derived_media.ts`: index repository (get/set/delete, cleanup listing,
    master-hash check).
  - `backend/src/services/derived_media.ts`: purpose vocabulary (`image:<w>x<h>` when the job
    carries `settings.width`+`settings.height`; `video:mp4` lossless remux for video refs; audio NOT
    prepared in v1 — the plan's `<fps>:<window>`/`<trim>` examples need job parameters no enqueue
    path carries today), ffmpeg derivation with the `media_proxy` mock-fallback precedent
    (deterministic mock keyed on source content hash when ffmpeg is absent — this host and CI have
    no ffmpeg), and the advisory `prepareDerivedMedia` (miss → derive; corrupt hit → drop row +
    diagnostic + re-derive; derivation failure → source file + diagnostic; never fails a job). Every
    path emits a `derived_media` job event with `data.cache` ∈ {hit, derived, derived-mock,
    source-fallback}.
  - Hook: `resolveInputFiles` in `services/job_runner.ts` — backend-agnostic, every generation job
    passes through it; the derived file is what adapters upload/consume.
  - Cleanup: `cleanupStorageCache` sweeps the whole index; a derived blob is deleted only when no
    `asset_versions` row shares its hash (reused master media survives). `CleanupReport` gains
    `derived_media: {entries, files,
    bytes}`.
  - Tests: `backend/tests/derived_media.test.ts` (10 steps: pure helpers, miss/hit, corruption,
    fallback, skip rules, mock determinism, cleanup incl. shared-hash, event wiring);
    `migrations.test.ts` extended (table list, filename lists ×3, count 35).
  - Gate: lint + check + fmt + full test suite green at the commit below.

## What is still owed (work items 2 and 3 — NOT started)

1. **Bundle snapshot + bulk apply** (ticket work item 2):
   - Design questions already settled enough to start, recorded here so the next unit does not
     re-derive them:
     - Shot pack inheritance in `creative_generation.ts` (~line 444) is REPLACEMENT, not union: a
       shot with non-empty `reference_pack_ids` uses its own and ignores the scene's. Bulk-apply
       must respect this: apply = ensure the bundle on the scene, then append the bundle id to each
       shot that HAS explicit packs; shots with empty packs inherit via the scene. Response
       distinguishes appended / already / inherits.
     - Snapshot source: reuse `composeGenerationReferences` (`services/asset_generation.ts`) over
       the object's effective packs + the latest prompt's @references — it already dedupes, picks
       the registry alias, and role-group orders.
     - `ComposedReference.role` can be null; pack items require a role — default null-role snapshot
       entries to the generic `reference` role.
     - Pack aliases are unique per pack (case-insensitive): on alias collision in a snapshot, suffix
       deterministically (`-2`, `-3`).
     - Routes: scene + shot "save current references as bundle" (new pack row, project-scoped unless
       explicitly global — D-0008 decision 1 gating), and bulk apply to all shots, idempotent.
   - UI (next to the #219 pack-attach controls in scene/shot detail; snapshot preview reuses #220's
     `frontend/src/reference-manifest.js`).
2. **Continuity findings** (ticket work item 3): three pack-aware findings in
   `services/continuity.ts` + loader in `routes/scenes.ts` (`loadContinuityInput`):
   - shot whose scene's cast has no character-role reference (warning);
   - dangling pack item (asset deleted/missing) (error);
   - pack media mismatch vs the object's generation task (warning).
   - Keep `ContinuityInput` fields OPTIONAL so pack-less projects produce a byte-identical report
     (control acceptance criterion); existing `continuity.test.ts` must stay green untouched.

## Constraints a stranger would break

- The cache is ADVISORY: never let a cache error fail a generation job.
- `image:<w>x<h>` reads `job.settings` PRE-profile-merge (job-level width/height are the
  enqueue-time computation).
- Cleanup must keep a derived blob whose hash is also master media (content-store `reused` case) —
  the shared-hash test pins this.
- No ffmpeg on this host or CI: derivation tests run the mock engine; the event's `cache` value is
  `derived-mock` there. Assertions must accept both engine values.
- Migration 0035 is claimed; if a sibling PR takes the number first, renumber (git mv) and update
  `migrations.test.ts` filename lists + count (memory #17).
- Frontend untouched by this commit; the `derived_media` event type renders through the generic
  job-event log (no UI change needed for item 1).
