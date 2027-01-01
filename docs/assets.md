# Assets

Assets are the versioned, content-addressed media units of the studio. Every asset has a globally
unique `@name` (its slug) plus optional aliases, tags, and a list of immutable versions. The
"active" version is a pointer, not a copy: generating, uploading, or restoring only moves pointers
and audit logs.

## Naming

- Primary slugs and aliases live in one global namespace: `@person`, `@room`, `@table`, ...
- Slugs match `[a-z0-9][a-z0-9_]{0,63}` and are immutable after creation (aliases can change without
  breaking names).
- Uniqueness is enforced across **live** assets only (a partial
  `UNIQUE(unique_slug) WHERE status !=
  'deleted'` index): two active assets cannot share a slug
  and the duplicate is rejected with a `CONFLICT` error, but a deleted asset does not hold its slug,
  so a new asset may reuse the name of a deleted one.

## Scoping

- `global` - shared library, no project.
- `project` - tied to a project; the creator must have `write` permission on it.
- Access: the asset creator owns it, admin-role users always pass, project-scoped assets inherit the
  project's permission rank, and explicit rows in `asset_permissions` apply in addition (highest
  rank wins).

## Versions

- Each version stores `content_hash`, stored file path, format, MIME type, size, checksum algorithm,
  technical metadata, and notes.
- Uploading or registering a new version makes it active and preview by default.
- `restore` re-points the active/preview pointers at an older version; stored files are never
  mutated.
- Versions are immutable while they exist — `delete` (below) is the only removal path.

### Version deletion

`DELETE /api/v1/assets/:id/versions/:versionId` removes a single version (asset **write**
permission; 404 for an unknown version or a version belonging to another asset):

- **Active guard** — the asset's active version cannot be deleted (409); activate another version
  first. An asset may be left with zero versions.
- **In-use guard** — a version still pointed at by a timeline item, storyboard panel pointer, shot
  clip, or prompt `@reference` is rejected with 409 and a message listing what uses it. This is
  exactly the pointer set the "Used in" dependency view reports (AST-015). Job, review, and proxy
  rows are operational provenance and never block deletion — like the dependency view, they are
  history, not live usage.
- **Media lifecycle** — the version's content-store blobs (master and proxy) are content-addressed
  and deduplicated, so they are never unlinked directly; once the version row is gone they are
  simply unreferenced and the storage cleanup (STO-012) reclaims them along with any other orphans.
  The version's cached thumbnails (`appDataDir/assets/thumbnails/<versionId>-*.jpg`) are removed
  best-effort.
- The response reports the removed version number; the UI re-fetches the asset and its version list.

### Version generation info (UI)

Generated versions carry their full provenance in `technical_metadata_json` (written by the job
runner when it stores each candidate): `job_id`, `job_type`, `model_id`/`model_name`/
`model_version`/`backend`, `prompt_text`, `negative_prompt`, `seed_used`, `settings` (the merged
adapter settings), `input_asset_versions`, request ids, `candidate_index`/`candidate_count`, and
`generated_at`. The version list and detail endpoints return it verbatim; the UI parses it with the
pure helper `versionGenerationInfo` (`frontend/src/compare.js`, unit-tested — returns null for
uploads/proxies/exports or metadata without a `job_id`):

- **Version rows** — every generated version in the Asset Detail **Versions** section shows a
  **Details** toggle. Expanded, the row lists the prompt (full text, wrapped), negative prompt,
  model (name + version + backend), seed, candidate position ("1 of 2" when the job produced
  several), and the settings as formatted JSON. Non-generated versions show no toggle.
- **A/B comparison** — the compare table gains **Model / Seed / Prompt / Settings** rows built from
  each side's provenance ("—" for non-generated versions); `differs` highlighting makes
  settings-driven differences between two candidates stand out.

### Video playback duration

Video versions carry a playback duration in seconds in the version's `technical_metadata_json` under
`video.duration_seconds` — the same nested-block convention the audio analysis metadata uses
(`audio`). The contract (from `probeMediaDuration`, `backend/src/services/audio_info.ts`): `null`
means unknown — no ffprobe, probe failure — and is never zero.

- **Captured at write time** — raw uploads (`POST /assets/:id/upload`), version registration
  (`POST /assets/:id/versions`), and generated job candidates (the runner merges the duration into
  the generation provenance) all probe the stored file when the version's MIME is `video/*`. A
  successful probe is merged under `video.duration_seconds`, preserving every other metadata block
  (`X-Technical-Metadata`, generation provenance, `audio`).
- **Lazy backfill on read** — `GET /api/v1/assets` and `GET /api/v1/assets/:id` resolve the duration
  of the preview version (`preview_version_id ?? active_version_id`): the persisted value when there
  is one, otherwise a single probe of the stored file whose result is persisted on the version, so
  later reads need no probe. This backfills versions created before the capture existed. Only
  successful probes are persisted — a host without ffmpeg retries on the next read instead of
  freezing an "unknown" marker. Probes run sequentially within a list request: the backfill is a
  one-time cost per version and a list load never spawns concurrent ffprobe processes.
- **Payload fields** — list and detail responses carry two extra fields per asset:
  `preview_mime_type` (the preview version's MIME type; null when the asset has no version) and
  `duration_seconds` (null = unknown). The card-side routing and badge format live in the pure,
  unit-tested helpers `frontend/src/asset-preview.js` (`previewMediaKind`, `previewVersionId`,
  `formatDurationBadge`).
- **UI** — an asset library video card shows the thumbnail endpoint's frame at rest (disk-cached
  JPEG, no per-card master download), muted looping hover playback (the version's proxy stream when
  one exists, the master preview as fallback; blob URLs revoked on leave and on disconnect), and an
  `m:ss` (`h:mm:ss` past one hour) duration badge that stays hidden when the duration is unknown —
  never a wrong value. Image card behavior is unchanged.

### Version comparison (UI)

The Asset Detail **Versions** section supports picking two versions for an A/B comparison:

- Each version row has an **A/B** toggle selecting up to two versions (a third pick replaces the
  oldest selection — `toggleComparePair` in `frontend/src/compare.js`).
- With two selected, an **A/B versions** pane appears below the list: a side-by-side preview of both
  versions (per-version preview endpoint; images/video/audio, lazy blob URLs revoked on
  change/disconnect), a metadata diff table (format, size, proxy, created, generation provenance,
  notes — differing rows highlighted), and, for video/audio assets, synced transport: **Play both /
  Pause both / Stop both** plus seek mirroring (`CompareSync`, drift threshold 0.25 s) so the two
  timelines stay locked together while scrubbing.
- The shared compare utilities (pair selection, pair resolution, row differ, provenance parsing,
  `CompareSync`, time media check) live in `frontend/src/compare.js` and are unit-tested in
  `frontend/tests/compare.test.js`; the review board's candidate A/B mode reuses the same module.

## Proxies

- Every version of a video, image, or audio asset can carry a **proxy**: a small, fast-transcoded
  copy used by draft renders and quick previews. `asset_versions.proxy_path` stores it.
- Proxies are generated asynchronously as `proxy` generation jobs (model-less jobs dispatched by the
  normal job runner): uploading or registering a version queues one automatically.
- Generation uses ffmpeg when available (`FFMPEG_PATH`), transcoding to a compact container (720p
  H.264 + AAC for video, 320px JPEG for images, 128 kbps MP3 for audio). The scratch output carries
  the target extension — ffmpeg infers the output format from the file name — and a failed transcode
  surfaces ffmpeg's stderr in the job error. Without ffmpeg a deterministic mock proxy is written
  instead, so the workflow degrades gracefully.
- `POST .../proxy` regenerates a version's proxy (a fresh job, re-linking `proxy_path` on success);
  `GET .../proxy` streams the proxy file (404 until the job has produced one).

## Thumbnails

- `GET .../thumbnail` generates a small JPEG of a version for quick visual previews (the timeline
  editor's film strips and the asset library's video cards):
  - **Video**: one frame at `?at=<seconds>` (default `0`), input-seeked (`-ss` before `-i`) so any
    seek point costs the same sub-second extraction; the request time is quantized to 100 ms.
  - **Image**: scaled down to `?w=<width>` px (clamped 64..1280, default 320, height kept
    proportional via `force_original_aspect_ratio=decrease` plus the `-2` even-dimension rule).
- Output is cached at `appDataDir/assets/thumbnails/<version>-<at>-<w>.jpg` (same root as the
  content store, `APP_DATA_DIR`), so a repeated request for the same frame and width is a `stat`
  plus a file read — no ffmpeg re-run; responses carry `cache-control: private, max-age=86400`.
- Errors: `404` for audio versions (no image to show) and versions without a stored file, `400` for
  a negative/non-numeric `at`, `503` when ffmpeg is unavailable (`FFMPEG_PATH`/PATH probe), `502`
  when the extraction itself fails (ffmpeg stderr in the error details; generation is force-killed
  after 30 s). Generated thumbnails carry no provenance row — they are derived, not uploaded, files.

## Endpoints

| Method | Endpoint                                           | Description                                                              |
| ------ | -------------------------------------------------- | ------------------------------------------------------------------------ |
| GET    | `/api/v1/assets`                                   | List assets (filter + search)                                            |
| POST   | `/api/v1/assets`                                   | Create an asset                                                          |
| POST   | `/api/v1/assets/generate`                          | Create an image/video asset and queue prompt-based generation (202)      |
| POST   | `/api/v1/assets/:id/generate`                      | Queue prompt-based generation of new versions on an existing asset (202) |
| GET    | `/api/v1/assets/:id`                               | Asset detail (aliases, tags, active v.)                                  |
| PATCH  | `/api/v1/assets/:id`                               | Update metadata or status                                                |
| DELETE | `/api/v1/assets/:id`                               | Soft-delete (with reference warnings)                                    |
| POST   | `/api/v1/assets/:id/upload`                        | Raw-bytes streaming upload, creates a version                            |
| GET    | `/api/v1/assets/:id/versions`                      | List versions (newest first)                                             |
| POST   | `/api/v1/assets/:id/versions`                      | Register a version from a stored hash                                    |
| GET    | `/api/v1/assets/:id/versions/:versionId`           | Get one version                                                          |
| POST   | `/api/v1/assets/:id/versions/:versionId/restore`   | Restore an older version                                                 |
| DELETE | `/api/v1/assets/:id/versions/:versionId`           | Delete a version (active/in-use versions are rejected, 409)              |
| GET    | `/api/v1/assets/:id/versions/:versionId/proxy`     | Stream the version's proxy file                                          |
| GET    | `/api/v1/assets/:id/versions/:versionId/thumbnail` | Cached JPEG thumbnail (`?at=`, `?w=`) for video frames / images          |
| POST   | `/api/v1/assets/:id/versions/:versionId/proxy`     | Regenerate the version's proxy (fresh job)                               |
| POST   | `/api/v1/assets/:id/aliases`                       | Add an alias `@name`                                                     |
| DELETE | `/api/v1/assets/:id/aliases/:aliasSlug`            | Remove an alias                                                          |
| POST   | `/api/v1/assets/:id/tags`                          | Add a tag                                                                |
| DELETE | `/api/v1/assets/:id/tags/:tag`                     | Remove a tag                                                             |
| GET    | `/api/v1/assets/:id/preview`                       | Stream the active version's file                                         |
| GET    | `/api/v1/assets/:id/versions/:versionId/preview`   | Stream one specific version's stored file (version A/B compare)          |
| GET    | `/api/v1/assets/:id/dependencies`                  | Dependency map (timeline items, panel/shot pointers, prompt references)  |

List filters (query params): `project_id`, `library_scope`, `asset_type`, `status`, `tag`, and `q`
(case-insensitive match on slug, display name, and description).

### Generation (prompt-based)

`POST /api/v1/assets/generate` (new asset) and `POST /api/v1/assets/:id/generate` (edit an existing
asset) queue a model-backed generation job for image or video content (202, job created — the asset
itself is created synchronously in the new-asset case, with no versions yet):

- `kind`: `image` or `video`. The task type is derived from the inputs: no references →
  `text_to_image` / `text_to_video`; with references → `image_to_image` / `image_to_video`.
- `references` (optional): `{ asset_id, version_number?, role? }` — existing image/video/audio
  assets (the active version by default) attached as job inputs, in the given order. `role` is the
  canonical reference-role vocabulary (subject/character/item/outfit/location/style/reference/
  motion/video/audio) and lands in the job's `reference_roles_json` keyed by the asset's alias (slug
  fallback). No count cap (D-0008 decision 5: warn-and-allow — the cap was a UI nicety). Each
  reference requires read permission; the target asset requires write permission.
- `pack_id` (optional): an ad-hoc reference pack — its items expand into the job inputs after the
  explicit references, each resolved through its current active version (D-0011); items whose asset
  is deleted or unreadable are skipped with a warning (an unreadable asset a user cannot see at all
  is a 404, matching explicit references).
- `include_current` (edit endpoint only): attach the asset's active version as a reference.
- `prompt` (required), `model_id` (optional — first enabled model for the task otherwise), `seed`
  (optional integer string), `candidates` (1–8, default 2).
- `device` (optional, `cpu` | `cuda`): run the generation on this device. Without it a `local_cli`
  runner decides for itself (GPU when enough VRAM is free, CPU otherwise). The UI sends `cpu` when
  the user accepts the slow path after the pre-generation VRAM check (free VRAM below the model's
  `vram_requirement_mb`), and re-checks — sending no `device` — once enough VRAM is free. The value
  reaches the runner as the `RUNNER_DEVICE` env var; the model's `vram_requirement_mb` is passed as
  `RUNNER_MIN_FREE_VRAM_MB` so the runner's own fallback threshold matches the UI check.
- `aspect_ratio` (optional, `w:h` string, e.g. `16:9`) + `resolution` (optional, base-edge pixels,
  64–8192): image-kind output sizing. When either is set the server computes a target `width` ×
  `height` (short edge = the chosen base, long edge = base × ratio rounded to 8 px; both left on
  Auto → the model decides) and stores it in the job settings as `width` / `height` plus an
  `aspect_ratio` hint. The values reach the runner as `RUNNER_WIDTH` / `RUNNER_HEIGHT` env vars and
  the `{width}` / `{height}` `local_cli` placeholders (or `{{width}}` / `{{height}}` in a ComfyUI
  workflow) — whether a specific model honors them depends on its runner script / workflow, like the
  quality-profile knobs. Image kind only; video requests ignore both (400 for malformed values).
- New-asset only: `unique_slug`, `display_name`, `asset_type` (image kind: `image` / `character` /
  `location` / `prop`; video kind: `video`), `library_scope` + `project_id` (same rules as
  `POST /api/v1/assets`).

Candidates produced by the runner are stored as new versions of the target asset with generation
provenance (the last candidate becomes active), exactly like other generation jobs — review them on
the review board or restore a version from the asset detail page. Audio/other asset types are
rejected with 400 on the edit endpoint.

### Dependency tracking

`GET /api/v1/assets/:id/dependencies` returns every creative pointer at the asset (any of its
versions), read-permission gated:

- `timeline_items`: placed items (`timeline_name`, `track_name`, `track_type`, `version_id`)
- `panels`: storyboard panel `preview` / `clip` pointers (one entry per pointer)
- `shots`: shot generated-clip pointers (`scene_name`, `shot_order`, `version_id`)
- `prompt_references`: `asset_references` rows for the asset (incl. a `broken` flag), sourced from
  prompt versions (prompt / scene / shot / panel)
- `reference_packs`: `reference_pack_items` rows whose `asset_id` is the asset (`pack_name`,
  `pack_slug`, `role`, `alias`, `position`) — pack membership points at the asset itself, since
  packs resolve the current active version at generation time

Plus per-kind and total counts. Jobs/renders/review rows are operational provenance and
intentionally excluded. The asset-detail UI renders the result as the "Used in" section and feeds
the delete confirmation warning.

## Behavior

- Uploaded files are streamed through the content store: hashed, deduplicated, and atomically placed
  under `app_data/media` (see `docs/storage.md`).
- Uploads are bounded by `UPLOAD_MAX_SIZE` (default 2 GiB); the declared `Content-Length` is
  rejected up front, and the streamed size is re-checked chunk-by-chunk while hashing.

### Upload protocol (raw bytes)

Upload endpoints send the file **as the request body** — no multipart envelope, so the server never
buffers the whole file in memory (chunked streaming, constant memory while hashing to disk):

- `Content-Type: application/octet-stream`
- `X-File-Name`: percent-encoded filename (the body's extension drives MIME/format detection)
- `X-Upload-Notes` (optional): percent-encoded version notes
- `X-Technical-Metadata` (optional, percent-encoded JSON, `/assets/:id/upload` only): merged under
  the version's `technical_metadata_json`. The 3D view-export flow uses it for `provenance` metadata
  on derived image versions (see `docs/3d.md`). Video uploads additionally have their playback
  duration captured automatically and merged under `video.duration_seconds` (see
  [Video playback duration](#video-playback-duration)).

The same protocol is used by `POST /api/v1/audio/upload` and the raw path of
`POST /api/v1/audio/assets/:id/versions` (which additionally accepts `X-Asset-Type`,
`X-Display-Name`, and `X-Project-Id`, all percent-encoded, plus a JSON `content_hash` body to
register an already-stored file instead of re-uploading). JSON/other body types are rejected with
400.

- `DELETE` marks the asset `deleted` (soft delete) and reports how many references now dangle; rows
  are kept for audit history.
- Create, update, delete, version, alias, and tag actions are written to `audit_logs`.
- Preview responses stream the stored file with the version's MIME type.
- Proxy jobs run on the CPU lane; `GET /api/v1/jobs?job_type=proxy` lists them.
