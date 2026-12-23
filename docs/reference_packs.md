# Reference Packs

A reference pack is a named, role-tagged set of assets — the film's cast, locations, props — that
any scene, shot, or storyboard panel can attach once and reuse. When a generation runs with the pack
attached, every reference carries its role onto the job, the inputs are ordered deterministically by
role group, and models with a reference-guide skill see a stable label manifest (`<Character 1>`,
`<Location 1>`, …) instead of improvising subject definitions. Packs are the app-native answer to
reusable reference sets: they live in CinemAItor's database and expand into the existing
`references → job inputs → adapter` pipeline, so they work for `local_cli`, `comfyui`, and `mock`
backends alike.

The design record is `DECISIONS/D-0008.md` (app-native chosen over driving third-party ComfyUI
nodes; six open questions answered); the research that produced it is `NEXT/refpacks-plan.md`.

## Quick start

1. **Create a pack.** Assets page → _Reference packs_ panel → _New pack_ (or
   `POST /api/v1/reference-packs` with `{unique_slug, display_name, description?, project_id?}`).
   Leave `project_id` unset for a global pack; set it to make the pack project-scoped.
2. **Add members.** Inside the pack, add assets through the picker with a **role** (dropdown of the
   vocabulary below) and an optional **alias** — the name the subjects go by in prompts, e.g.
   `Eamonn` for the keeper image. Aliases are unique per pack (case-insensitive).
3. **Attach it to a scene.** Open the scene (or shot, or storyboard panel) and use the attached-pack
   chips to toggle the pack on. Shots inherit their scene's packs automatically — a shot with no
   packs of its own generates with the scene's.
4. **Generate.** Run the scene's generate (single or batch): the job's inputs now carry the pack's
   references with their roles, ordered images → videos → audio. The job card and job detail show
   the role map.

That is the whole loop: create → attach → generate. Everything below is the machinery behind it.

## Data model

Two tables (migration `0034_reference_packs.sql`, `backend/src/db/reference_packs.ts`):

- `reference_packs` — `id`, `project_id` (NULL = global), `unique_slug` (same `[a-z0-9_]` rules as
  asset slugs, UNIQUE), `display_name`, `description`, `created_by_user_id`, timestamps.
- `reference_pack_items` — `pack_id` (cascade), `asset_id`, `role`, `alias`, `position` (stable
  order). An item is one asset in the pack, tagged with what it plays.

Two tables rather than a JSON column: foreign-key integrity, and the asset dependency machinery
(AST-015, "Used in") then cover packs for free — deleting an asset that a pack references warns the
same way timeline and panel usage do.

**Scope and permissions** (D-0008 decision 1): global packs are readable by any authenticated user;
mutations are admin-or-creator. Project packs are project-permission gated like other project
resources. `GET /api/v1/reference-packs?project=<id>` lists the project's packs plus all global
ones.

## Role vocabulary

The canonical vocabulary (`REFERENCE_ROLES`, `backend/src/db/reference_packs.ts`) is adopted from
the RefPacks ecosystem for interop, and is what the seeded MiniMax H3 reference guide's labels are
built from:

| Role        | For                      | Manifest label  |
| ----------- | ------------------------ | --------------- |
| `subject`   | a generic subject        | `<Subject n>`   |
| `character` | a person                 | `<Character n>` |
| `item`      | a prop / object          | `<Item n>`      |
| `outfit`    | clothing / costume       | `<Outfit n>`    |
| `location`  | a place                  | `<Location n>`  |
| `style`     | a look / style reference | `<Style n>`     |
| `motion`    | a movement reference     | `<Motion n>`    |
| `reference` | untagged reference       | — (slot only)   |
| `video`     | a video reference        | — (slot only)   |
| `audio`     | an audio reference       | — (slot only)   |

Content roles get a `<Role n>` label in the manifest (`ROLE_LABELS`,
`backend/src/services/reference_compilation.ts`); `reference`/`video`/`audio` are source roles —
their expression is the media slot (`<Picture n>`, `<Video n>`, `<Audio n>`). Roles are validated at
write time: `normalizeReferenceRole` trims, lowercases, and 400s on anything outside this list —
pack roles are exactly these ten, no aliases.

## Aliases

An alias is the human name for a member (`Mai`, `The Coffeeshop`). Aliases are unique **per pack**
(case-insensitive — D-0008 decision 6; RefPacks keeps aliases workflow-local, ours persist, so the
pack is the namespace). They matter in two places:

- the job's `reference_roles` map keys each reference by **alias-when-present else slug** (D-0008
  decision 3 — the shape `POST /references/parse` already accepts);
- the label manifest names entries by alias when present, so `<Character 1>` can resolve to "Mai".

## Endpoints

`backend/src/routes/reference-packs.ts` (auth middleware; mutations gated as above):

- `GET /api/v1/reference-packs` (`?project=` includes project + global)
- `POST /api/v1/reference-packs` — create (409 on slug clash)
- `GET /api/v1/reference-packs/:id` — the pack plus its item details (asset slug/name/type, active
  version number)
- `PATCH /api/v1/reference-packs/:id`, `DELETE /api/v1/reference-packs/:id`
- `POST /api/v1/reference-packs/:id/items`, `PATCH .../items/:itemId` (role/alias/position),
  `DELETE .../items/:itemId`

Bundle routes live on the scene router (below).

## Attaching to creative objects

Scenes, shots, and storyboard panels carry `reference_pack_ids` (JSON column; validated against
packs readable in the project's scope). The inheritance rule mirrors `@references`: **a shot without
its own packs generates with its scene's** (`backend/src/services/creative_generation.ts`). The UI
(`backend`-driven, issue #219):

- `reference-pack-attach` — attached-pack chips + toggle list, shared by scene-detail (scenes and
  shots) and storyboard-detail (panels);
- `reference-pack-picker` — expands a chosen pack into role-tagged chips on generation surfaces;
- `reference-pack-select` — one-shot `pack_id` selection where there is no picker to expand into
  (scene/shot generate + batch, panel preview, audio dialog); the server expands it.

The reference cap (`MAX_REFERENCES = 15`, `frontend/src/components/asset-reference-picker.js`) is
warn-and-allow: the UI warns above 15, never truncates (D-0008 decision 5).

## What a generation carries

Every generation path that accepts references now populates `generation_jobs.reference_roles_json`
(the column that sat dormant since migration 0006): the composition (`composeGenerationReferences`,
`backend/src/services/asset_generation.ts`) dedupes by asset id (existing references win), applies
alias-priority role keys, and orders inputs deterministically — images, then videos, then audio — so
`{{input:<i>}}` slot numbering is predictable and a video reference can never land in an image slot.
The i2v first-frame input keeps index 0 (the adapter's contract). Pack membership flows through the
same composition, so an attached pack and an ad-hoc role-tagged pick produce the same job shape.

## Label manifest (LLM assist)

`backend/src/services/reference_compilation.ts` (pure, DOM-free, unit-tested) compiles an ordered
role-tagged reference set into a deterministic label manifest: entries present in media-kind order
(images, then videos, then audio; stable input order within a kind), each content role gets a
`<Role n>` label with a per-role counter, each media kind a `<Picture n>`/`<Video n>`/`<Audio n>`
slot with its own counter, and the entry key is the alias when present else the slug — exactly the
taxonomy the seeded H3 guide (`sys-minimax-h3-reference`,
`backend/src/db/skill_guides/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md`) defines.

The manifest is **injected into the LLM assist request only** (`POST /api/v1/llm/assist`,
`backend/src/routes/llm.ts`), and only when the request carries role-tagged references _and_ the
target model has the seeded reference-guide skill scoped to it. The guide teaches the model the
six-section rewrite format; the manifest gives it stable labels, so the rewrite references
`<Character 1>` instead of inventing a subject definition. There is **no server-side prompt text
rewriting** — `@token → <Character n>` substitution in v1 is out (D-0008 decision 4); models without
a reference guide see zero behavior change.

## Bundles: snapshot and bulk-apply

A bundle **is** a pack (`backend/src/services/reference_bundles.ts`, issue #221):

- `POST /api/v1/scenes/:id/bundle` — snapshots the scene's resolved reference set (attached packs +
  the latest prompt's `@references`, deduped, role-defaulted to `reference` for untagged prompt
  refs) into a new named pack. `POST .../shots/:shotId/bundle` does the same for a shot (the URL's
  scene id is enforced — a shot outside it 404s).
- `POST /api/v1/scenes/:id/bundle/apply` — attaches a pack across the scene's shots in one
  transaction (idempotent: re-applying the same pack adds nothing).
- Scope: a bundle saved from a project scene is project-scoped unless the body asks for global;
  `unique_slug` is derived from the display name when absent (underscore suffixes on collision,
  D-0035).

## Derived-media cache (media preparation, not latents)

`backend/src/services/derived_media.ts` (migration `0035_derived_media_cache.sql`) caches the _media
preparation_ step a generation does today — uploading original reference media:

- `image:<width>x<height>` — an image reference resized (fit + pad) to the exact output size the job
  carries;
- `video:mp4` — a video reference remuxed to a canonical MP4 container (lossless `-c copy`), with a
  codec pre-check keeping sources whose codecs cannot live in MP4 on the source file (D-0033).

**Honest scope note** (the plan's own, `NEXT/refpacks-plan.md` §4.5): this is the analog of
RefPacks' "load without rerunning the source VAE encoding" — it caches derived _files_, not model
latents. True cached latents would require model-family-specific VAE encoding inside ComfyUI (the
Mode B question below).

The cache is **advisory**: a cache problem never fails a generation. A miss derives; a hit whose
blob vanished drops the row and re-derives; a derivation failure falls back to the source file.
Every path reports a `derived_media` job event
(`cache: hit | derived | derived-mock |
source-fallback`) so the job card shows cache hits mid-run.
Derivation runs through the configured ffmpeg when available, otherwise a deterministic mock keyed
on the source hash (the media_proxy precedent), so behavior is identical on hosts without ffmpeg.

## Continuity coverage

The continuity report (`GET /api/v1/projects/:id/continuity`, `backend/src/services/continuity.ts`)
is pack-aware (issue #221): `cast-no-character` (warning — a shot's packs carry no character-role
reference), `dangling-pack-item` (error — a pack item's asset was deleted), `pack-kind-mismatch`
(warning — the pack's media kinds do not fit the scene's generation task kinds). Every pack rule is
gated on the project actually having packs, so a pack-less project produces a byte-identical report.

## The demo film

"The Lighthouse" demo carries the pack path end-to-end: `DEMO_FILM.reference_pack`
(`frontend/src/components/demo-content.js`) declares the cast & locations pack (characters with
script aliases, locations, one item), the movie demo assembles it on the Assets page (`movie-pack`),
attaches it to the scenes (`movie-pack-attach`), and the clip jobs carry the role-tagged references
— the clip step's log even names the job's role map. See `docs/demo.md`.

## Mode B interop (considered, not built)

The packs were designed against BExplains' RefPacks node ecosystem for ComfyUI. Driving those nodes
directly (workflow templates whose slots are `Load RefPack Bundles`, app-managed pack files) was
rejected as the primary route: it couples CinemAItor to a third-party file format that is already
version-drifting, and their cached latents are model-family-specific (rejected cross-family), while
this registry's backends are heterogeneous. App-native packs are the system of record.

A future "export this pack as a RefPacks bundle file" remains a legitimate _interop feature_ —
exporting the role/alias/position set into their container format for users who already run those
nodes — without making their format the record. That is a separate decision when it is made.

## Where things live

| Piece                        | File                                                                       |
| ---------------------------- | -------------------------------------------------------------------------- |
| Tables + repository          | `backend/src/db/reference_packs.ts`, migration `0034`                      |
| REST API                     | `backend/src/routes/reference-packs.ts`                                    |
| Composition + ordering       | `backend/src/services/asset_generation.ts` (`composeGenerationReferences`) |
| Role-tagged generation       | `backend/src/services/creative_generation.ts`                              |
| Label manifest               | `backend/src/services/reference_compilation.ts`                            |
| Assist injection             | `backend/src/routes/llm.ts`                                                |
| Bundles                      | `backend/src/services/reference_bundles.ts`, scene bundle routes           |
| Derived-media cache          | `backend/src/services/derived_media.ts`, migration `0035`                  |
| Continuity findings          | `backend/src/services/continuity.ts`                                       |
| Picker / manager / attach UI | `frontend/src/components/reference-pack-*.js`                              |
| Demo pack                    | `frontend/src/components/demo-content.js` (`DEMO_FILM.reference_pack`)     |
| Design decisions             | `DECISIONS/D-0008.md` (system), `DECISIONS/D-0038.md` (demo)               |
| Research record              | `NEXT/refpacks-plan.md`                                                    |
