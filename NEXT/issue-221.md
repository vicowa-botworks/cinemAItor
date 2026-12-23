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

---

# 2026-12-22 addendum — conflict:228 tick (PR #228 merge resolution)

Dated addendum; the sections above stand as written. This tick resolved the merge conflict only —
work items 2 and 3 above are unchanged and still owed.

## What this tick shipped

- **Merge of `origin/main` (`826167f`) into `issue-221`** — merge commit `f013556` (amended once
  pre-push for `deno fmt`; the checkpoint it reverts to is `ce3cfa8`), decision **D-0031**
  (`DECISIONS/D-0031.md`). PR #228 read CONFLICTING/DIRTY; the dispatch directive was to resolve
  deliberately, keeping both intents.
- The only conflicted file was `backend/tests/migrations.test.ts`: both sides appended a migration
  line after `"0034_reference_packs.sql"` (ours `0035_derived_media_cache.sql`, main
  `0036_delete_path_cascades.sql`) and both rewrote the same `schema_migrations` count `34` → `35`.
  Resolution: both lines kept in numeric order in all three lists; the count reads **36** — git's
  textual auto-merge had resolved it to `35` (byte-identical edits on both sides), which is correct
  per parent and wrong for the merged tree. Verified by running the migrations test itself: 8/8
  steps green, including main's new "0036 rebuild keeps data…" test, which stays valid post-merge
  because its filter applies every migration except `0036` itself (so it also applies our `0035`).
- No migration-number collision: `0035` (ours) and `0036` (main) are distinct; main's edits to
  `0025`/`0032` migrations are comment-only corrections pointing at `0036`.

## What is still owed (unchanged by this tick, plus the review findings)

1. **Work item 2 — bundle snapshot + bulk apply** and **work item 3 — continuity findings**: still
   NOT started; the design questions settled in the first section below stand. The PR body's
   do-not-merge banner stands until both land (the PR body cannot be rewritten on this box's gh shim
   — corrections ride `gh pr comment`).
2. **Review finding 1 (should fix, hermesvicowa 2026-12-21)**: `derived_media_cache` is missing from
   the `ALL_TABLES` truncation list in `backend/src/db/database.ts` — the reviewer measured the gap
   as currently masked by the FK cascade on `asset_versions`, not safe. Rides with the follow-up
   commits; deliberately NOT in this conflict-resolution merge.
3. **Review finding 2 (design note)**: the `video:mp4` remux is `-c copy`
   (`backend/src/services/derived_media.ts`), so sources whose codecs cannot live in MP4 (VP9/AV1
   video, Opus/Vorbis audio — much of the repo's own webm fixtures) fail the remux and fall back to
   source; the reviewer asked that a transcode path or codec pre-check be recorded here: **owed to
   the follow-up unit** — decide transcode vs pre-check there; the advisory contract already handles
   the fallback correctly (event reports `source-fallback`).
4. **Review findings 3–4 (cosmetic/nit)**: the image pad is top-left (`pad=W:H:-1:0:0`), not
   centered; `backend/src/services/job_runner.ts` mutates `refs[refs.length - 1]` where a local
   `const` of the just-pushed ref would be less fragile. Fold into the follow-up commits.

## Constraints a stranger would break (additions)

- `backend/tests/migrations.test.ts` now covers **thirty-six** migration files (`0001`..`0036`, no
  gap): the next migration is `0037` and must update the three filename lists AND the count `36` in
  the same file (the renumber-on-clash rule still applies).
- `check-decisions.py` (harness repo script) does NOT gate the product log — measured 2026-12-22:
  `--log` refuses the product-style entries `D-0029` and `D-0022` identically to any new entry (it
  only knows the exact bullets `Question/Options/Chose/Why/Checkpoint` with pipe-separated options),
  its checkpoint-sha check resolves git against the harness repo where product shas do not exist,
  and its no-arg union run reads the harness repo's own 575 filed logs, not this tree. Product
  entries follow the product log's own convention (filed `DECISIONS/D-NNNN.md`, `·` heading,
  "Options considered" / "Why the tie-break selected it" bullets — `D-0029` is the template). Do not
  spend a tick making a product entry pass that script.
- Phase-marker gap, recorded for honesty: this tick missed the `implement start/end` boundary (the
  resolution commit landed between the allocator read and the `decision end` marker); markers exist
  for recon-end, decision, verify, push, pr only.

---

# 2026-12-22 addendum — follow-up session (PR #228 review findings, D-0033)

Dated addendum; the sections above stand as written. This session was directed by the operator after
the queue stalled the branch in `awaiting_review` with work owed — the missing continuation path for
a PR whose branch owes unit work is tracked as delivery-factory #159.

## What this addendum ships (review findings 1–4, all four)

- **Finding 3 — re-priced first, because the addendum above priced it wrong.** The pad filter
  `pad=W:H:-1:0:0` is not "cosmetic/not centered": ffmpeg parses the trailing `0` as the pad color
  and rejects it (rc 234 — reproduced three ways by hermesvicowa and again here on ffmpeg 8.0.1), so
  every image derivation failed on any host with ffmpeg and fell back to source: the headline use
  case silently did nothing. The mock suite only passed on hosts without ffmpeg (measured on this
  host: 6 of 10 steps failed before the pin), which is how the invalid filter reached the branch.
  Fixed: centered valid filter `pad=W:H:(ow-iw)/2:(oh-ih)/2:black` (D-0033); the mock suite is
  pinned hermetic (`FFMPEG_PATH=/nonexistent/ffmpeg-for-tests` in `before()`); and
  `backend/tests/derived_media_real.test.ts` + the CI job "Derivation (real ffmpeg)" now cover the
  production derivation path (image WxH through the pad filter, MP4 remux of a compatible source,
  codec pre-check on a VP9/Opus webm).
- **Finding 2 — codec pre-check, not transcode (D-0033).** `-c copy` of VP9/AV1 or Opus/Vorbis
  sources either fails or (measured at `72223e5` on ffmpeg 8.0.1: the VP9/Opus webm passed the remux
  without error) produces a container the video loader may not read. `mp4IncompatibleCodecs` probes
  the streams before the remux; incompatible sources keep the source file through the existing
  advisory fallback. Transcode was rejected: re-encoding an advisory cache's input changes bytes and
  costs CPU for a fallback the contract already handles.
- **Finding 1**: `derived_media_cache` added to `ALL_TABLES` in `backend/src/db/database.ts` —
  isolation no longer depends on the FK cascade order masking the gap.
- **Finding 4**: `job_runner.ts` holds the just-pushed ref in a local `const` (`pushed`) instead of
  re-indexing `refs[refs.length - 1]`.

## What is still owed (unchanged by this addendum)

- **Work item 3 (continuity pack-coverage findings): LANDED 2026-12-22** on this branch (D-0034) —
  the three finding classes (`cast-no-character`, `dangling-pack-item`, `pack-kind-mismatch`) in
  `backend/src/services/continuity.ts`, the `loadContinuityInput` loader wiring in
  `backend/src/routes/scenes.ts`, and `backend/tests/continuity_packs.test.ts`. The kind-fit rule's
  generation-kinds derivation is recorded as a heuristic in D-0034.
- **Work item 2 (bundle snapshot + bulk apply): still owed.** The settled design in the first
  section stands (routes `POST /api/v1/scenes/:id/bundle` + `/bundle/apply`, snapshot sources, role
  defaults, `-2`/`-3` alias collisions, idempotent apply, scene-detail + per-shot UI). The
  do-not-merge banner on PR #228 stands until work item 2 lands.

# 2026-12-22 addendum — work item 2 (bundle snapshot + bulk apply) LANDED; all three work items of #221 complete

Dated addendum; the sections above stand as written. This addendum records what the bundle
continuation pass landed, so the next stranger does not re-derive the settled design or wonder
whether work item 2 is still owed.

## What landed

- **Backend snapshot + apply.** `backend/src/services/reference_bundles.ts` (new):
  `snapshotItemsFromScene` / `snapshotItemsFromShot` read the effective set through
  `composeGenerationReferences` (alias-priority registry order, dedupe by asset id, the file-less
  pack-item skip rules — the same composition generation consumes), default a null-role entry to the
  generic `reference` role, suffix colliding asset aliases `-2`/`-3` (ledger convention), and derive
  the new pack's slug from the display name; `snapshotSceneBundle` / `snapshotShotBundle` create the
  pack and return `{pack, items}`. `applyReferencePack` in `backend/src/db/scenes.ts` is the
  transactional write side: the scene gets the pack appended; a shot with its own packs gets it
  appended too; a shot with none is left alone (the REPLACEMENT inheritance rule re-derives its
  effective set from the scene at generation time); existing attachments are never duplicated
  (idempotent). The audit row (`scene.bundle_apply`, JSON with `added`/`skipped`) is written after
  the commit, outside the guarded block, per D-0024. Two new exports support the snapshot:
  `slugInUse` and `getPackAccessible` from `db/reference_packs.ts`.
- **Routes** (all on `sceneRouter`, scene-scoped, `openApiOps` + schemas registered):
  `POST /api/v1/scenes/:id/bundle` (`{display_name}` → `{pack, items}`),
  `POST /api/v1/scenes/:id/bundle/apply` (`{pack_id}` → `{applied, skipped}`), and
  `POST /api/v1/scenes/:id/shots/:shotId/bundle` (per-shot snapshot). Existence-before-permission
  throughout (404 for a missing scene/pack, 403 only after it exists — constraint #2086's order).
- **Derived-slug collisions take underscore suffixes** (`_2`, `_3`, first suffix 2): `SLUG_RE`
  (`^[a-z0-9][a-z0-9_]{0,63}$`) admits no hyphen, so the alias convention's separator cannot be
  reused for slugs. Recorded in D-0035 together with the two other open points this pass settled:
  the snapshot preview renders the SAVED snapshot through `reference-label-map` (post-save review of
  the authoritative contents — never a client-side re-derivation of the composition, which would be
  a second source of truth for what D-0021 documents diverging), and the transactional apply lives
  in the scene repository beside the other scene mutations.
- **Frontend.** `frontend/src/api.js`: `createBundleFromScene`, `createBundleFromShot`,
  `applyBundle`. `frontend/src/components/scene-detail.js`: a "Reference bundle" field — name the
  bundle, **Save scene snapshot** (or **Save shot snapshot** under a shot), and **Apply to shots**
  with a select over the scene-scope packs (`packNames`, already loaded); the last saved snapshot
  renders under `<reference-label-map .references=…>` fed from the save response's items.
- **Tests.** `backend/tests/reference_bundles.test.ts` (10 steps): snapshot shape + role defaults,
  slug and alias collision suffixes, apply with the inheritance rules (own-pack shots appended,
  inheriting shots untouched), idempotent re-apply, the post-commit audit row, and the write gate
  (404 for a scene the caller cannot write). OpenAPI coverage green (every new route has ops and
  referenced schemas).

## What is still owed

- **Nothing for #221.** Work items 1 (reference_packs schema — merged via PR #226) and 3 (continuity
  pack findings — `46a59f1`, D-0034) landed earlier; work item 2 landed with this addendum (D-0035).
  The do-not-merge banner on PR #228 is satisfied by this head: the banner's condition was "until
  work item 2 is reflected", and it now is. The PR body cannot be rewritten (no `gh pr edit` on the
  shim — constraint #2210), so the correction rides a `gh pr comment`.

## Constraints a stranger could break

- Snapshot items NEVER carry a null role — the service defaults them to `reference` before the pack
  is created. The UI preview and any future consumer rely on that; do not "optimise" the default
  away or add a null-role path.
- The bundle routes hang off `sceneRouter`, not `referencePackRouter`: they are scene-scoped, and
  the openapi ops/registry follow the router they mount on. Moving them would need the registry +
  tests moved with them.
- The apply audit reuses `db/scenes.ts`'s local `logAudit`, whose `entityType` is scoped to
  `scene`/`shot`; the action is `scene.bundle_apply`. A different entity type there fails lint, not
  silently.
- The snapshot composition is the backend's alone (`composeGenerationReferences`): the frontend
  preview shows what the save response returned and never recomputes the set client-side (D-0035 —
  the D-0021 divergence precedent).

---

# 2026-12-22 addendum — delivery tick: the branch pushed, the citation drift fixed, the page aligned with the pushed head

Dated addendum; the sections above stand as written. This tick was dispatched on the premise that
the ledger still declared outstanding unit work at the pushed head — against the pushed head the
premise was true. What the branch owed was delivery, not code.

## What this tick found (measured, not taken on assertion)

- `origin/issue-221` still sat at `46a59f1` — the head the reviewer last saw. Locally the branch was
  ahead by work item 2 (`69310cb`, D-0035) and a docs-only `origin/main` sync (`ef3f48c`), plus this
  page recording item 2 as landed. None of it had ever been pushed — work committed only in the
  worktree leaves the pushed ledger declaring the work owed and the next dispatch re-reports the
  same debt (memory #2327).
- The `origin/main` sync brought main's own `D-0032` (the #232 merge-resolution decision) onto the
  branch. The derived-media code cited `D-0032` six times (four in `services/derived_media.ts`, one
  each in its two test files) meaning **D-0033** — the session planned D-0032, main took that
  number, the comments never followed. The citations dangled while the branch carried no D-0032;
  after the sync they silently resolved to the wrong document. hermesvicowa flagged exactly this on
  the PR (2026-12-22T21:22Z): "One sed fixes it. It should land before or with the next base sync."

## What this tick shipped

- **`0cc1d5b`** — the six citations repointed to D-0033 (comment-only; D-0033 verified to cover
  every cited topic: the codec pre-check `Chose`, the centered pad filter, the hermetic
  `FFMPEG_PATH` pin, and the real-engine coverage in its Detail bullets).
- **Gate at `0cc1d5b`**: green — `deno task lint` (197 files), `deno task check` (backend +
  frontend, 427 files), `deno fmt --check` clean, backend suite 130 passed / 0 failed (953 steps;
  the single ignored step is the availability-gated GGUF smoke), frontend 99 passed / 0 failed (616
  steps).
- **Delivery act**: pre-push read — PR #228 `reviewDecision` empty (no approval existed for the push
  to spend), head still `46a59f1`, remote ref unchanged — then pushed `46a59f1..<head>` (work item
  2, the main sync, the citation fix, this addendum). Read-back
  (`git ls-remote origin refs/heads/
  issue-221` == local HEAD; `gh pr view`: head moved, review
  state unchanged) recorded in the tick's hand-off. The banner-fix comment rides a `gh pr comment`:
  the body cannot be rewritten (no `gh pr
  edit` on the shim — constraint #2210) and the comment
  carries the `Refs #221` line the checker requires from an `issue-<N>` branch (constraint #2226).

## What is still owed

- **Nothing for #221.** Work items 1–3 are on the branch; review findings 1–4 are fixed (verified by
  the reviewer at `46a59f1`); the citation drift is fixed. What remains is the reviewer's re-review
  of the new head and the supervisor's merge decision — both outside a unit's authority.

## Constraints a stranger could break

- The six derived-media citations must stay `D-0033`. `D-0032` is now a real file on this branch
  (main's #232 merge resolution) — a `D-0032` citation in derived-media code is an active
  misattribution, not a dangling reference.
- **Do not request review from a unit.** The issue body's delivery contract says "re-request review
  after every push", but the factory skill reserves that to the supervisor: the reviewer verbs are
  refused to a unit (H-0010 — `gh pr edit --add-reviewer` fails looking like success), and the
  supervisor pokes any open PR whose reviewer list is empty on its own schedule. The skill wins —
  dispatch says follow it exactly. This push spent no approval: all three existing reviews are
  COMMENTED and `reviewDecision` stays empty.
- hermesvicowa's optional note (`sceneGenerationKinds` runs per scene even for pack-less projects;
  "no action owed") is deliberately left alone: the reviewer scoped it out, the continuity loader
  shape was reviewed at `46a59f1`, and widening the diff on a delivery tick buys nothing on a
  non-hot path.

# 2026-12-22 addendum — the PR #228 re-review batch landed (D-0036): all three findings of the 2026-12-23T02:51Z review fixed

The reviewer's fourth pass (hermesvicowa, 2026-12-23T02:51Z, at `3180b55`, CI 8/8 green) confirmed
the citation fix and work item 2 — "there's nothing here that should prevent a merge" — and raised
three non-blocking findings on the bundle surface. This addendum owns all three in one decision
batch (D-0036), the same one-commit-per-batch shape as the D-0033 batch.

## What this addendum ships

1. **Apply re-reads inside its transaction** (finding 1, `backend/src/db/scenes.ts`):
   `applyReferencePack` no longer writes from pre-reads taken before `BEGIN`. The permission gates
   stay outside (stable reads); `getScene` and `listShots` run inside the transaction, so a
   concurrent attach committed in between can no longer be overwritten — every append is computed
   from committed state. The reviewer's first option; the conditional-UPDATE alternative was
   rejected because a `NOT LIKE` predicate on opaque serialized JSON is the string matching this
   codebase avoids (D-0036, option 1).
2. **The shot bundle route enforces the URL's scene parent** (finding 2): `snapshotShotReferences`
   now takes the URL's scene id and 404s a shot that does not live in it — the same 404 shape as a
   missing shot, existence-before-permission kept (#2086). The check lives in the service (where
   every other existence gate on this surface lives, and where the existing tests reach), not in the
   route; the route passes `idParam(ctx, "id")` through. The `:id` parameter is no longer decorative
   (D-0036, option 2).
3. **One source for the scope vocabulary** (finding 3): `bundleSnapshotOptions` passes `scope`
   through untouched — the service's "scope must be one of: project, global" 400 is now the only
   check, matching the helper's own comment and the pass-through convention of `display_name` /
   `description`. The options type widened `scope?: "project" | "global"` to `scope?: string`
   (whatever arrives, validated by the service; D-0036, option 3).

Tests: `backend/tests/reference_bundles.test.ts` +2 (mismatched-parent 404 with a matching-parent
control; the service's scope-vocabulary 400), the three existing snapshot calls updated to the new
signature. Gate re-run from the repo root: lint, check, `fmt --check`, full `deno task test` green
(including the real-engine derivation suite — ffmpeg is present on this host).

## What is still owed

- **Nothing for #221.** The reviewer's findings 1–3 are fixed and pinned by tests; what remains is
  the re-review of the new head and the supervisor's merge decision — both outside a unit's
  authority.

## Constraints a stranger could break

- `snapshotShotReferences` has a new signature `(userId, sceneId, shotId, options)` — a caller that
  passes only the shot id silently type-errors (good), but a caller that passes two ids in the wrong
  order type-checks (both strings) and snapshots the wrong set. The service's mismatch 404 is the
  backstop; keep it.
- The scope vocabulary is service-owned (D-0036). Do not re-add a route-side check without removing
  the service's — two copies is exactly the drift the finding reported.
- The re-read inside `applyReferencePack` is deliberate. Do not "optimize" it by hoisting the reads
  back outside the transaction; the race it closes is the finding.
