# refpacks-plan — Reference packs for cinemAItor (research + proposal)

**Shipped** — the system this plan proposed is implemented and documented in
`docs/reference_packs.md` (issues #218–#222, design record `DECISIONS/D-0008.md`, demo wiring
`DECISIONS/D-0038.md`). This plan stays as the research record: its §2 evidence map and §6 Mode B
analysis are the durable research.

Status: **decided, ticketed, and shipped** (2026-12-23). Research done 2026-12-20 against the live
BExplains RefPacks ecosystem and this repo's current `main` (00abb99). Every app-side claim below
carries a `file:line` citation so it can be re-verified line by line. The six open questions (§7)
were decided 2026-12-20 — see `DECISIONS/D-0008.md` — and the work was filed as issues #218–#222
(§9). It shipped 2026-12-23: `docs/reference_packs.md` is the shipped doc, `ARCHITECTURE.md` carries
the tree entries, and `PROJECT_STATE.md` has the shipped entry (issue #222).

---

## 1. What "RefPacks" is (research)

RefPacks is a two-package ComfyUI ecosystem by BExplains for **reusable reference assets** —
"prepare references once, save them as reusable assets, and reuse a complete scene setup across
shots." It is the current successor to the RefMod approach for MiniMax H3 character/scene
consistency.

Sources:

- Shared package: <https://github.com/BExplains/ComfyUI-RefPacks> (registry `bexplains-refpacks`,
  v1.4.3, 42 stars / 2.4K downloads at research time)
- H3 collection: <https://github.com/BExplains/ComfyUI-MiniMax-H3-RefPacks> (registry
  `bexplains-h3-refpacks`, v1.4.0)
- Ecosystem context: "MiniMax H3 RefMods vs RefPacks" comparison
  (<https://www.youtube.com/watch?v=NPybUs9cX5o>); the OBVPM long-film timeline workflow that wires
  packs into 8 slots (<https://github.com/TheBeast-Spec/minimax-h3-refpacks-obvpm-comfyui>)

### 1.1 The shared package (`ComfyUI-RefPacks`)

- **Individual packs.** A "RefPack" is one prepared asset: cached VAE-encoded image/video/audio
  reference tensors plus metadata (`target`, `source_target`, `encoder_class`), saved as a
  self-contained `.safetensors` file under `ComfyUI/models/refpacks/` (metadata key
  `bexplains_refpack`, format `bexplains.refpack` v1). Loading a pack skips re-running its **source
  VAE encoding** — that is the core speed win. Nodes: `Save RefPack` / `Load RefPack` (overwrite
  refused by default, atomic replacement when enabled, extension automatic).
- **Roles.** `Add RefPack` nodes group packs into an ordered reference set, each group tagged with a
  role. The role vocabulary: `subject`, `character`, `item`, `outfit`, `location`, `style`,
  `reference`, `video`, `motion`, `audio`. Roles _describe_ the set; interpretation is up to the
  receiving integration.
- **Bundles (scene reuse).** The whole assembled set saves as one self-contained file
  `models/refpacks/references/<name>.references.safetensors` (key `bexplains_references`, v1):
  ordered groups, entries, roles, stable subject IDs, encoder provenance — no sidecars, no links to
  the individual packs. Tensors are keyed `groups.<i>.entries.<j>.latent`, saved losslessly on CPU
  without pickle. `Merge RefPack Bundles` combines up to 64 bundles (role/subject IDs reassigned on
  collision; identical inputs are included twice, never deduped). `Inspect RefPack Metadata` shows
  the exact slot map before sampling.
- **Aliases.** `Add RefPack` takes an `alias` (e.g. `Mai`, `The Coffeeshop`) so shot prompts can say
  `<Mai>` instead of `<Character 1>`. Aliases are case-insensitive, live only in the workflow, and
  are deliberately **not** written into saved bundle files.
- **Hard compatibility rule.** Container compatibility is not latent-space compatibility: a pack
  encoded with one model family's VAE is **rejected** by another family's receiver; it must be
  recreated. Preparation is explicitly _not_ LoRA training — no weights change, no trigger word.

### 1.2 The H3 collection (`ComfyUI-MiniMax-H3-RefPacks`)

Model-specific preparation + prompting on top of the shared format:

- Encode nodes per media type (image / video / audio) using native H3 VAEs.
- A **receiver/compiler** node (`RefPack to H3 Encoder`) that: resolves group roles and native slot
  assignment, applies the video-reference window policy, **compiles the plain shot instruction into
  H3's prompt format**, sends cached visual inputs + prompt through the native H3 text encoder, and
  attaches cached VAE reference data to conditioning.
- Role-aware prompt tags: `<Character n>`, `<Item n>`, `<Motion n>`, `<Outfit n>`, `<Location n>`,
  `<Style n>`, plus native `<Subject m>`, `<Picture n>`, `<Video n>`, `<Audio n>` slots.
  Character/Item alias counters are independent but Subject IDs share one stable namespace.
  Presentation order is images first, then videos, then audio. A shot prompt like "`<Character 1>`
  performs the movement shown in `<Motion 1>`…" compiles automatically; structured/raw prompts can
  pass through unchanged.
- Per-shot text/vision encoding still runs (the cache saves the _source_ VAE encode, not the prompt
  encode), and role labels do not guarantee identity fidelity across seeds.

### 1.3 Why it matters for a film app

The community pattern (OBVPM workflow, RefMod-vs-RefPack tests) is exactly our use case: one long
film, same characters/locations/voices across clips, short prompts (the pack carries the subject
definition), and cheap re-use — pick saved packs per shot instead of re-attaching and re-encoding
references every time. The two durable ideas to steal:

1. **Named, role-tagged reference sets that are first-class reusable entities** (not ad-hoc per-job
   picklists), with a stable role taxonomy and aliases.
2. **Prepare once, reuse many** — derived reference data is cached and carried with the job, and
   role tags give the prompt side a deterministic vocabulary (`<Character 1>`) instead of free-form
   subject descriptions.

---

## 2. What cinemAItor already has (evidence map)

| RefPacks concept                            | cinemAItor equivalent today                                                                                                                                                                                                                                                                                                    | Evidence                                                                                                                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Individual reference asset                  | Assets + immutable versions + provenance + "Used in" dependency view                                                                                                                                                                                                                                                           | `backend/src/db/assets.ts`, `docs/assets.md`, AST-015                                                                                                                                                                   |
| Prompt-level reference tokens               | `@slug` / `@slug:v<N>` tokens, parse/resolve/audit/repair engine                                                                                                                                                                                                                                                               | `docs/references.md`, `backend/src/services/reference_parser.ts`, `backend/src/db/references.ts`                                                                                                                        |
| **Roles**                                   | Accepted end-to-end on the _prompt_ side: `POST /references/parse` and `POST /prompts` take `roles: {slug: role}`; persisted on reference rows                                                                                                                                                                                 | `backend/src/routes/references.ts:41-54,95`, `backend/src/db/references.ts:125-190` (`role` param), `backend/src/db/migrations/0004_reference_engine.sql:32` (`role TEXT`), `ReferenceRow.role` (`references.ts:29-43`) |
| **Roles on jobs**                           | Column exists, fully dormant: `generation_jobs.reference_roles_json`; `createJob` accepts `reference_roles`; jobs list/detail expose it                                                                                                                                                                                        | `backend/src/db/migrations/0006_generation.sql:23`, `backend/src/db/jobs.ts:46,96,135-137,262,284`, `backend/src/openapi/schemas.ts:2192`                                                                               |
| Reference → job inputs                      | `AssetReferenceInput { asset_id, version_number? }` — **no role field**; `enqueueGeneration` never sets `reference_roles`; `appendReferenceInputs` drops the row's `role` when converting to job inputs                                                                                                                        | `backend/src/services/asset_generation.ts:129-132,306-355`, `backend/src/services/creative_generation.ts:117-131`                                                                                                       |
| Role-tagged picker                          | None. The picker emits `references = [{ asset_id }]`, active version, max 15; audio only offered for video-kind generation (H3 `ref_audios`)                                                                                                                                                                                   | `frontend/src/components/asset-reference-picker.js:10,14-18,341`                                                                                                                                                        |
| Receiver/compiler (`<Character 1>` binding) | **Half-built, LLM side only**: the MiniMax H3 "full-reference mode" guide is vendored and seeded as a model-scoped system skill (`sys-minimax-h3-reference`, `image_to_video`, model `minimax_h3`); it defines the six-section rewrite format and the `<Subject N>` / `<Picture N>` / `<Video N>` / `<Audio N>` label taxonomy | `backend/src/db/skill_guides/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md`, `backend/src/db/skills.ts:527-551,554+` (`MODEL_GUIDE_SKILLS`, `seedModelGuideSkills`)                                                              |
| Scene bundle reuse (partial)                | Shot generation inherits the scene prompt's `@references` when the shot has none                                                                                                                                                                                                                                               | `backend/src/services/creative_generation.ts:271-274,365-366`                                                                                                                                                           |
| Wire references into ComfyUI graphs         | `{{input:<i>}}` placeholders typed by loader class (`refSlotKindForClass`), per-job upload via `/upload/image`, kind-matched routing (picker order kept within a kind), optional slots dropped when a reference is absent, `object_info`-driven consumer defaults                                                              | `backend/src/services/adapters.ts:736-744,829-857,859-889,973-1018,1050,1073-1114`                                                                                                                                      |
| Deterministic-analysis precedent            | Pure, DOM-free, unit-tested services: `score_suggestion.ts`, `continuity.ts`, `script-parse.js`, `reference-repair.js`, `timeline-playback.js`                                                                                                                                                                                 | `backend/src/services/`, `frontend/src/`                                                                                                                                                                                |
| Content-addressed storage for caches        | Atomic, deduplicated media store                                                                                                                                                                                                                                                                                               | `backend/src/storage/content_store.ts`, `docs/storage.md`                                                                                                                                                               |

**The headline finding:** the role plumbing is already half-wired and then stops. Roles can be
attached to prompt tokens and are persisted per reference row, the jobs table has a dedicated column
for them, the API exposes it — but no code path ever populates `reference_roles_json` (grep for
`reference_roles` under `backend/src/services` and `backend/src/routes` returns nothing outside the
DB layer), and the role is dropped again at the `ReferenceRow → job input` boundary. Meanwhile the
H3 reference-prompt guide already teaches the LLM the exact label taxonomy RefPacks' compiler emits.
What is missing is the pack entity, the role assignment UX, and the consumer side of roles.

---

## 3. Gap analysis (what a RefPacks-like system adds)

1. **No named reference sets.** References are picked ad-hoc per generate call (≤15, active
   versions). There is no "the Lighthouse cast" pack that a scene, a shot, or a whole project can
   attach once and reuse. RefPacks' central entity — the reusable, role-tagged set — does not exist
   here.
2. **Roles are stored, never consumed.** Nothing reads `reference_roles_json`; nothing assigns roles
   in the UI. The H3 guide's label taxonomy is therefore applied by the LLM improvising, not by a
   deterministic role→label mapping.
3. **No stable label/alias vocabulary in prompts.** RefPacks lets a prompt say `<Mai>` or
   `<Character 1>` with a guaranteed slot mapping. Our prompts only have `@slug`, whose role (when
   present) dies before the job.
4. **No prepare-once caching.** Every ComfyUI job re-uploads original reference media
   (`adapters.ts:1050`); there is no derived-media cache (normalized images, extracted video
   keyframes, trimmed audio) reused across jobs — the analog of "load the pack without rerunning its
   source VAE encoding."
5. **No bundle-level continuity tooling.** Scene→shot reference inheritance exists for `@` tokens,
   but there is no way to snapshot "the references this scene uses" as a named bundle, apply it
   across shots, or audit pack coverage in the continuity report.
6. **No compatibility guardrails at the pack level.** The adapter fails loud on kind mismatches at
   run time (`adapters.ts:1009-1018`), but nothing warns _earlier_ (at pick time) that a pack's
   media kinds/task types don't fit the selected model — RefPacks' equivalent is rejecting
   cross-family latent reuse.

---

## 4. Proposed design — app-native reference packs (Mode A, primary)

Model-agnostic: packs live in our DB and expand into the existing `references` → job-input → adapter
pipeline, so they work for `local_cli`, `comfyui`, and any future backend alike. Nothing requires
BExplains nodes to be installed anywhere.

### 4.1 Data model (migration `0034_reference_packs.sql`)

```sql
CREATE TABLE reference_packs (
  id TEXT PRIMARY KEY,
  project_id TEXT,                -- NULL = global (mirrors assets' library_scope)
  unique_slug TEXT NOT NULL,      -- [a-z0-9_], same rules as asset slugs
  display_name TEXT NOT NULL,
  description TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE reference_pack_items (
  id TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL REFERENCES reference_packs(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  role TEXT NOT NULL,             -- canonical role vocabulary, validated in app code
  alias TEXT,                     -- human name (RefPacks' `alias`), workflow-level only
  position INTEGER NOT NULL       -- stable group/entry order
);
```

- Two tables, not a `items_json` column: FK integrity and the existing dependency/"Used in"
  machinery (AST-015) then cover packs for free — an asset referenced by a pack shows the same
  delete warnings as timeline/panel usage.
- **Role vocabulary** — adopt BExplains' set verbatim for interop and because the vendored H3 guide
  already speaks its labels: `subject`, `character`, `item`, `outfit`, `location`, `style`,
  `reference`, `motion`, `video`, `audio`. Validated at write time (the app already normalizes
  dashed HF pipeline-tag aliases at every boundary — same pattern).
- Creative-object attachment: `storyboards/panels`, `scenes`, `shots` get a
  `reference_pack_ids_json` column (the app's established JSON-column pattern for small lists, e.g.
  `default_model_preferences_json`). Inheritance mirrors the existing `@reference` rule
  (`creative_generation.ts:365-366`): a shot without its own packs inherits its scene's.

### 4.2 API

- `/api/v1/reference-packs` — CRUD, project-permission gated like other project resources (global
  packs: any authenticated user reads; mutations admin or creator, matching the assets pattern).
  List filter `?project=` includes project + global.
- Generation routes (`POST /assets`, `POST /assets/:id/generate`, panel preview, scene/shot
  generate, audio) accept either:
  - `references: [{ asset_id, version_number?, role?, alias? }]` — role/alias added to
    `AssetReferenceInput` (`asset_generation.ts:129-132`), or
  - `pack_id` — server-side expansion into role-tagged references (deduped against explicit
    references by asset id, existing dedupe at `creative_generation.ts:117-131` extended).
- Every generation path finally populates `generation_jobs.reference_roles_json` (keyed by
  alias-when-present else slug, position as tiebreaker — the shape `POST /references/parse` already
  accepts, `routes/references.ts:41-54`), so the dormant column and the OpenAPI schema
  (`schemas.ts:2192`) become live with no schema change.

### 4.3 Role consumption (the part RefPacks' receiver does for us)

Two consumers, in order of build:

1. **Deterministic ordering at the adapter boundary.** Job inputs are ordered by role group before
   slot assignment — images first, then videos, then audio (H3's presentation order), stable within
   group by pack position — so `{{input:<i>}}` slot numbering is predictable and a video reference
   can never land in an image slot (kind routing already enforces this, `adapters.ts:973-1018`;
   ordering just makes it deterministic).
2. **Label manifest for prompt compilation (Phase 2).** A pure service
   `backend/src/services/reference_compilation.ts` (DOM-free, unit-tested, in the
   `score_suggestion.ts` / `continuity.ts` lineage) takes the ordered role-tagged references +
   aliases and emits a deterministic **label manifest**: `<Character 1>` = asset `mai` (alias
   "Mai"), `<Location 1>` = asset `lighthouse`, … — numbered in role-group order, exactly the
   taxonomy the seeded H3 guide (`VIDEO_PROMPT_WRITING_GUIDE_ref_en.md`) defines. When a job/prompt
   carries role-tagged references and the selected model has a reference-guide skill, the LLM assist
   request includes the manifest, so the rewrite uses stable labels instead of inventing subject
   definitions. Prompt text is **not** rewritten server-side in v1 (see open questions).

### 4.4 Frontend

- New `reference-pack-picker` component: lists project + global packs, expands a chosen pack into
  role-tagged chips in the existing picker; overflow beyond `MAX_REFERENCES = 15`
  (`asset-reference-picker.js:10`) warns rather than silently truncating.
- Per-reference **role chip** (dropdown of the vocabulary) + optional alias input on every selected
  reference in `asset-reference-picker`; the picker's `change` event payload gains `role`/`alias`
  (today: `[{ asset_id }]`, `asset-reference-picker.js:18`).
- Pack manager UI: a "Reference packs" panel (project settings or the assets page) — create/edit
  packs, add assets with role + alias, reorder, preview thumbnails via the existing lazy
  blob-preview thumbnails.
- Surface in every generation path that has the picker today: asset generate/edit, storyboard panel
  preview, scene/shot generate, audio dialog (audio refs already gated to video-kind generation,
  `asset-reference-picker.js:14-16`).
- Scene/shot detail: attach/detach packs, showing the inherited-from-scene state explicitly.

### 4.5 Prepare-once caching (Phase 3)

- Derived-media cache in the content store keyed by `(asset_version_id, purpose)`: e.g. a video
  reference normalized to the target fps/trim window, an image reference resized to the model's
  expected input size, audio trimmed to a voice-pack window. Jobs reuse the derived file instead of
  re-deriving per run; the adapter uploads the derived file. Honest scope note: this caches the
  _media-preparation_ step our adapters do today (uploads of original media, `adapters.ts:1050`) —
  it is our analog of RefPacks' "load without rerunning source VAE encoding," **not** a latent
  cache. True cached latents would require model-family-specific VAE encoding inside ComfyUI = Mode
  B (§6).
- Scene bundle snapshot: "save current references as bundle" on a scene/shot → a named
  `reference_packs` row (the bundle _is_ a pack); bulk-apply a bundle across a scene's shots; the
  continuity report (`services/continuity.ts`) gains pack-coverage findings (a shot whose scene cast
  has no `character` role, a pack item whose asset was deleted, etc.).

---

## 5. Phasing and acceptance criteria

**Phase 1 — packs + roles (structure & UX).** Migration 0034, CRUD API, picker role chips, pack
attach on creative objects with scene→shot inheritance, `reference_roles_json` populated on every
generation path, deterministic role-group input ordering. Acceptance: create a pack → attach to a
scene → every shot in the scene carries the pack's references with roles on the job; asset delete
warns about pack usage; `deno task test` green incl. new repository/route tests; OpenAPI test
coverage for the new routes.

**Phase 2 — label manifest + assist integration.** `reference_compilation.ts` pure service; manifest
injected into LLM assist when the model has a reference guide; UI shows the compiled label map next
to the prompt (the picker's chip list becomes the "Picture map" analog from the OBVPM workflow).
Acceptance: unit tests pin label numbering (role-group order, independent per-role counters, alias
resolution); assist output for an H3 job references the same labels as the manifest; zero behavior
change for models without a reference guide.

**Phase 3 — prepare-once cache + bundles + continuity.** Derived-media cache in the content store
with cache-hit reporting in job events; bundle snapshot / bulk-apply; continuity pack-coverage
findings. Acceptance: a repeated shot generation reuses the derived file (job event shows cache
hit); bundle apply is idempotent; continuity report includes pack findings with severity chips like
the existing report.

**Phase 4 (optional) — demo + docs.** The Lighthouse demo film gets a reference pack (cast +
locations) wired through `demo-content`, and the docs land (`docs/reference_packs.md`,
ARCHITECTURE.md tree, trail build).

---

## 6. Mode B — ComfyUI-native RefPacks (considered, not primary)

If a user's ComfyUI already has the BExplains nodes, we could register ComfyUI workflow templates
whose `{{input:<i>}}` slots are `Load RefPack Bundles` nodes, and have the app manage pack files
under the ComfyUI workspace's `models/refpacks/`. Rejected as the primary route because:

- It couples us to a third-party node pack's file format and its version drift (their format is
  already at v1 with a "legacy RefMod importer" — the format _will_ move).
- Their latents are model-family-specific and rejected cross-family — our registry's model backends
  are heterogeneous (`local_cli`, `comfyui`, `mock`), so a latent-caching layer only ever works
  inside one ComfyUI install for one model family.
- Our app-native packs (§4) are model-agnostic and reuse every existing mechanism (assets,
  permissions, dependency tracking, the adapter's typed slots, the seeded H3 guide).

Mode B remains a legitimate _template option_ later: a registered workflow template that consumes a
bundle file path is just another ComfyUI graph, and the app could offer "export this pack as a
RefPacks bundle file" as an interoperability feature without making it the system of record.

---

## 7. Open questions — DECIDED 2026-12-20 (`DECISIONS/D-0008.md`)

All six questions were answered on 2026-12-20 following the recommendations below; the full
reasoning lives in `DECISIONS/D-0008.md`. Summary:

1. **Pack scope** — **global + project** (`project_id IS NULL` = global, mirroring `library_scope`).
   Global packs: any authenticated user reads; mutations admin-or-creator. Project packs:
   project-permission gated.
2. **Storage** — **two tables** (`reference_packs` + `reference_pack_items`); FK integrity and the
   AST-015 dependency/"Used in" machinery cover packs for free.
3. **Role key in `reference_roles_json`** — **alias-when-present else slug**, position as tiebreaker
   (the shape `POST /references/parse` already accepts).
4. **Prompt compilation v1 scope** — **manifest injection into LLM assist only**; no server-side
   `@token → <Character n>` text rewriting in v1.
5. **Pack overflow vs `MAX_REFERENCES = 15`** — **warn-and-allow**; the cap is a UI nicety, the
   adapter has no hard cap.
6. **Alias uniqueness** — **per pack** (case-insensitive); RefPacks keeps aliases workflow-local and
   unsaved, ours persist, so the pack is the namespace.

## 8. Explicitly out of scope

- LoRA training or any weight modification (RefPacks itself is explicit that preparation is not
  training).
- Cross-model-family latent conversion (impossible by construction — RefPacks rejects it too).
- Changing the ComfyUI adapter's upload/wiring contract beyond deterministic ordering; the
  `{{input:<i>}}` mechanism stays as-is.
- Audio-reference gating changes (audio stays video-kind-only, as today).

## 9. Ticket map (delivery-factory queue)

Filed 2026-12-20 as GitHub issues on `vicowa-botworks/cinemAItor`, in dependency order — each ticket
is self-contained (its body carries the full spec) and states its start condition (prior tickets
merged to `main`); a unit that finds the condition unmet stops and comments rather than branching
from a base that lacks the dependency:

| Issue | Phase        | Scope                                                                                                                                                                                                          | Depends on       |
| ----- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| #218  | 1a           | Pack entity, migration 0034, CRUD API, creative-object attach + inheritance, `reference_roles_json` populated on every generation path, deterministic role-group input ordering, AST-015 integration (backend) | —                |
| #219  | 1b           | Role/alias chips in the picker, `reference-pack-picker`, pack manager UI, scene/shot attach UI with inherited-state display (frontend)                                                                         | #218             |
| #220  | 2            | `reference_compilation.ts` label manifest + LLM assist integration + label-map UI (manifest injection only — no text rewriting)                                                                                | #218, #219       |
| #221  | 3            | Prepare-once derived-media cache (advisory, cache-hit job events), bundle snapshot/bulk-apply, continuity pack-coverage findings                                                                               | #218, #219, #220 |
| #222  | 4 (optional) | Lighthouse demo pack wired through `demo-content` + `docs/reference_packs.md` + ARCHITECTURE/PROJECT_STATE/trail updates                                                                                       | #218–#221        |
