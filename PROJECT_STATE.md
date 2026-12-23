# Project State - CinemAItor

## Current Status: Milestone 8 complete — Advanced Studio Features (every exit criterion shipped)

Milestone 7's full scope is in: audio generation + waveforms (music/voiceover/SFX), batch shot
generation, transitions + color grading, subtitles + text overlays, proxy workflow polish, basic
mixer + ducking, audio cleanup (denoise/normalize), subtitle generation (voiceover/dialogue → SRT),
the model benchmark and A/B + version comparison, skill system v1, project templates, advanced
storage management, production hardening (auth rate limiting, chunked upload streaming), asset
dependency tracking (AST-015, "Used in" + real delete warnings), and broken reference repair (Prompt
Studio repair flow), and the real model adapters (`local_cli` + `comfyui`, GEN-009/010 —
`docs/models.md`). Remaining deferred item: the render farm (explicitly out of MVP scope). Milestone
8 (Advanced Studio Features) is complete: 3D support (model import, in-browser three.js preview, and
derived view export as `@`-references; see `docs/3d.md`), the script importer (SCN-015: paste a
screenplay, preview the parsed Fountain-lite scenes, bulk-create them as draft scenes with prompts),
the continuity analyzer (MS-8: `GET /projects/:id/continuity`, a deterministic read-only report over
panels/scenes/shots with a scene-list UI panel), the score suggestion (MS-8:
`GET /timelines/:id/score-suggestion` + `POST /timelines/:id/score` — deterministic cut + storyboard
analysis synthesized into a music prompt, then a normal `music` job whose candidates land on a score
asset; see `docs/timelines.md`) and advanced exports (MS-8: preset-driven video encoding with seeded
archival `preset-master` and HDR `preset-hdr` presets, fx-pass re-encode routing for non-default
encode profiles, an `ffmpeg -encoders` availability probe, and preset definition validation; see
`docs/renders.md`). Since then the email system shipped: admin-configured SMTP
(host/port/TLS/auth/From + base URL, test email), password reset by emailed single-use link,
self-registration email confirmation (login gated with 403 `EMAIL_NOT_CONFIRMED`), and admin
invitations with acceptance links — all degrading gracefully when no SMTP host is configured (see
`docs/email.md`). And the API documentation is now generated, not hand-written: an OpenAPI 3.1
document derived from the mounted routes and merged with per-endpoint `openApiOps` metadata, served
at `GET /api/v1/openapi.json` with a Swagger UI at `GET /api/v1/docs`, kept in lockstep by a
bidirectional coverage test (see `docs/openapi.md`). Every Milestone 8 exit criterion is now
shipped; the only remaining deferred item is the render farm (explicitly out of MVP scope).

The product track follows `MASTER-PLAN.md`.

### Completed

- [x] Foundations: Deno + Oak backend, SQLite migrations, config, logging, errors, CI
- [x] Storage base: `app_data` layout, SHA-256 checksums, content-addressed store, atomic writes,
      dedupe
- [x] Auth v1: bootstrap (first user = admin), login/logout, session revocation, JWT sessions
- [x] Projects: CRUD, defaults, settings, ownership + `project_permissions`, soft delete, audit
- [x] Asset library: CRUD with global/project scope, unique `@name` slugs, aliases, tags, immutable
      versions, active/preview pointers, restore, upload pipeline, stored-hash version registration,
      preview streaming, search/filters, soft delete with broken-reference warnings, audit log
- [x] Authorization model: admin role bypass, creator ownership, project-permission inheritance,
      explicit `asset_permissions` (highest rank wins)
- [x] Reference engine: `@slug` / `@slug:vN` parsing, resolution against live assets, roles,
      persisted references per source, audit with broken flags, reference replacement
- [x] Prompt versioning: versioned prompt history per scope, SHA-256 duplicate detection, parent
      links, restore, per-version reference persistence
- [x] Model manager: model registry + metadata, local/URL install with SHA-256 verify, remove,
      enable/disable, backend health checks (mock/cli/http), task mapping, hardware detection,
      requirement warnings, model presets, license metadata
- [x] Generation pipeline: job queue (durable, leased), in-process runner with concurrency, adapter
      interface + mock adapter (deterministic, seeded), progress/ events, cancel + retry, job
      recovery, candidates -> asset versions with full provenance
      (prompt/model/seed/settings/inputs)
- [x] Storyboards, scenes & shots (Milestone 4 part 1): ordered panels/scenes/shots, prompt
      versioning + reference resolution on creative objects, panel generate-preview (t2i) and scene
      generate (i2v from linked panel preview / t2v), runner links outputs back to panels/shots
- [x] Review workflow (Milestone 4 part 2): candidate comparison per job, approve (promotes to
      active version) / reject / shortlist (toggle) with per-candidate notes, asset write-permission
      gated, audited
- [x] Timeline editor core (Milestone 5): project-scoped timelines, typed tracks (swap reorder,
      lock/mute), items placed on asset versions (move/trim/speed/transform/fades/effects), item
      duplicate, duration recompute, markers, full-state snapshots with restore
- [x] Audio import + versioning (Milestone 6 part 1): audio asset upload (wav/mp3/flac/ogg/
      m4a/aac), version by upload or stored hash, ffprobe/ffmpeg analysis (duration, sample rate,
      channels, 200-bucket waveform) with graceful no-ffmpeg fallback, non-destructive trim/gain
      adjustments applied at render time, waveform endpoint (503 when unanalyzable). Also: logger
      stdio writes are now failure-safe (a logging failure can no longer turn a 5xx into a
      plain 500)
- [x] Render / Export (Milestone 6 part 2): render presets (seeded draft/final/audio defaults,
      admin-manageable), durable render queue with leases + stale recovery, in-process render
      runner, pluggable engines (ffmpeg concat `-c copy` when available, deterministic mock engine
      otherwise; `RENDER_ENGINE=auto|ffmpeg|mock`), cancellation (queued or running), structured log
      endpoint, output validation report, exports table with full provenance (render job, timeline,
      preset, engine, media hash) as asset + immutable asset version
- [x] Diagnostics / Ops (Milestone 6 part 3): DIA-001 hardware report (CPU/RAM/GPU/OS); DIA-002
      model health batch report; DIA-003 durable `diagnostics` table mirrored from the backend
      logger (warn/error sink; logging failures can never break a request); DIA-004 storage report
      (per-directory usage, content-store dedup, orphan files, missing version media); DIA-005
      redacted diagnostics export (no `*_secret` config keys); DIA-006 project backup (JSON bundle
      under `backups/` + `backups` table record, media manifest with presence/size, sibling media
      bundle dir for transferability; schema 2 adds storyboards/panels, scenes/shots, prompt-version
      history, and resolved references; schema 3 adds full timeline snapshots); DIA-007 restore
      (fresh ids, slug-collision-safe, FK-remapped assets/versions/aliases/tags/
      timelines/tracks/items/markers plus all creative objects and their prompt/reference links,
      SHA-256-verified media-bundle import, per-file missing-media and dangling-link reports);
      DIA-008 crash recovery (already covered by the lease + stale-recovery of the job/render
      runners, tested)
- [x] Audio generation (Milestone 7 part 1, AUD-009/010/011): `POST /api/v1/audio/generate`
      generates music / voiceover (text to speech) / SFX from a prompt via the generation pipeline
      (kind → task type `music` / `voice` / `audio`), each call targeting a fresh `audio` asset;
      candidates are stored as asset versions with full provenance and picked in the review
      workflow; scoped by `scene_id` (scene write) or `project_id` (project write)
- [x] Batch shot generation (Milestone 7 part 2): `POST /api/v1/scenes/:id/batch-generate` queues
      one generation job per shot (shared scene input: i2v from a linked panel preview, else t2v);
      each shot uses its own prompt when present, otherwise the scene prompt; shots without any
      prompt are skipped with a reason; on success the runner links each shot's
      `generated_asset_version_id` + status
- [x] Transitions + color grading (Milestone 7 part 3): per-item transition type/duration, fade
      in/out, and color grade (brightness/contrast/saturation/temperature) with strict validation;
      null clears a field on updates; render plans carry the fx — ffmpeg engine uses a filter graph
      (xfade/eq/colortemperature/fade, H.264 re-encode, video-only fx pass) when any item has fx and
      keeps the lossless concat path otherwise; mock engine fingerprints fx into its deterministic
      output
- [x] Subtitles + text overlays (Milestone 7 part 4): `text`/`subtitle` track items can carry an
      inline `text` payload (max 512 chars) with an optional `text_style` (`font_size`,
      `font_color`, `position` top/middle/bottom, `margin`) — strict validation, 400 on media
      tracks, `null` clears on updates, versionless items allowed on text tracks (media tracks still
      require a version); render plans carry the overlays — the ffmpeg engine draws them in a final
      `drawtext` stage (`enable=between(t, start, end)`, quoted/escaped text, per-overlay position)
      and the mock engine fingerprints them into its deterministic output
- [x] Proxy workflow polish (Milestone 7 part 5): every video/image/audio asset version can carry a
      `proxy` (a small fast-transcoded copy, `asset_versions.proxy_path`) — uploads and version
      registration queue a model-less `proxy` job through the normal job runner (ffmpeg when
      available: 720p H.264/AAC, 320px JPEG, 128 kbps MP3; deterministic mock proxy otherwise);
      `GET/POST /api/v1/assets/:id/versions/:versionId/proxy` serve/regenerate; jobs are listable
      via `?job_type=proxy`
- [x] Render draft/final source selection: `draft` presets render proxies (falling back to the
      master if no proxy exists), `final` presets render masters only and fail on missing media;
      per-item `source` is part of the mock engine fingerprint and the validation report carries a
      `sources` tally (`{proxy, master}`)
- [x] Audio + source edits in renders (Workstream 12 follow-ups): the ffmpeg fx pass now handles
      per-item video source trimming + speed (`trim`/`setpts`) and mixes audio-track items
      (`dialogue`/`voiceover`/`music`/`sfx`/`ambience`) into the output — per-item `atrim` (with the
      version's trim window clamping the source window), `atempo` chain for speed, `volume` from the
      version's `gain_db`, item fades, `adelay` into the timeline slot, `amix` (no normalization,
      tail cut to video length) mapped as AAC; plans with audio or source edits always take the fx
      pass; mock engine fingerprints audio + source edits (bytes are content-addressed, so unchanged
      re-renders dedupe in the content store); validation report gains an `audio`
      (`{items, proxy, master}`) tally
- [x] Frontend phase 1 (MASTER-PLAN §15.3): frontend auth on `/api/v1/auth` (bootstrap for the first
      user, login, logout with server-side session revocation, `me`), project dashboard (list
      accessible projects, create, edit settings, soft delete) on `/api/v1/projects`, `#/projects`
      becomes the default route; legacy movie demo views remain until the phase 7 cleanup
- [x] Frontend phase 2 (asset library UI, MASTER-PLAN §15.3): `#/assets` global library plus
      per-project `#/project/:id/assets` (linked from project detail); asset cards with lazy
      blob-preview thumbnails; create (metadata-only asset) and upload (raw-bytes streaming
      `POST /upload` producing the first version) flows with auto-slugification, type/scope/project
      selection and version notes; list filters (search, scope, type, status, tag) mapped to the v1
      query params; asset detail with image/video/audio blob preview, master/proxy switch + proxy
      regeneration, metadata editing, new-version upload, version history with restore, tag and
      alias management, soft delete
- [x] Frontend phase 3 (MASTER-PLAN §15.3): prompt studio (`#/prompts`) with versioned editing per
      scope (history view + restore, duplicate detection notice), live `@slug` / `@slug:vN`
      reference parsing with per-token status badges, asset picker that inserts references at the
      caret; model manager (`#/models`) with registry list/filters, hardware report + requirement
      warnings, per-model health check + checksum verification, admin-gated install (with network
      consent), enable/disable, and remove
- [x] Frontend phase 4 (MASTER-PLAN §15.3): job queue monitor (`#/jobs`) with auto-refresh polling
      (WebSocket fallback until `/ws/v1/jobs` exists), status/type/project filters, live progress
      bars, per-job detail (prompt, seed, settings, inputs, errors, event log), and cancel/retry
      actions; creative jobs (t2i / i2v / t2v) link through to the review board
- [x] Frontend phase 5 (MASTER-PLAN §15.3): creative screens — storyboard board (`#/storyboards`,
      `#/storyboard/:id`) with panel CRUD, versioned panel prompts, and t2i preview generation into
      the job queue; scene inspector (`#/scenes`, `#/scene/:id`) with shot CRUD, scene/shot prompts,
      single + batch generation (i2v/t2v), model/seed selection, and clip playback; review board
      (`#/review/:jobId`) with candidate comparison and approve / reject / shortlist decisions;
      project-detail entry points into both boards
- [x] Frontend phase 6 (MASTER-PLAN §15.3): timeline editor + render/export UI — timeline list
      (`#/timelines`, also `?project=` filter from project detail) with project filtering, card
      grid, and create; timeline editor (`#/timeline/:id`) with ruler + click-to-set playhead, typed
      tracks (add, lock/mute, swap reorder, delete), clip + text placement via asset version picker,
      pointer-drag item moving, per-item fx panel (trim, speed, fades, transitions, color grade,
      text style), duplicate/delete, markers, full-state snapshots + restore, and a render / export
      panel (preset select, queue draft/final renders with polling status/progress, cancel,
      resulting export linked to its asset, recent-exports list)
- [x] Frontend phase 7 (MASTER-PLAN §15.3): audio generation dialog (music / voiceover / SFX prompt
      → job queue, scene-scoped in scene detail and project-scoped in timeline detail), waveform
      strips (200-bucket peaks) on audio-track timeline items, and the diagnostics & settings panel
      (`#/diagnostics`: hardware / model health / storage reports, diagnostics log browser with
      filters, redacted export, project backup / restore); legacy `movies` demo surface removed
      (frontend components/routes/API + `/api/movies` backend routes + legacy CRUD)
- [x] Audio adjustments UI (asset detail, Workstream 11 follow-up): audio assets show an "Audio
      adjustments" section in their detail view — the active version's 200-bucket waveform with the
      stored trim window highlighted, plus trim start/end (s) and gain (dB) inputs validated against
      the version duration and saved per-version via the adjustments endpoint (applied at render
      time by the fx pass); reset restores the full window and 0 dB; the parse/prefill/validation
      logic lives in shared `frontend/src/audio-adjustments.js` with unit tests
- [x] Render progress from ffmpeg stats (Workstream 12 follow-up): the ffmpeg render engine runs
      with `-nostats -progress pipe:1` and maps the reported `out_time` onto job progress (concat
      path 20 → 90, fx path 10 → 90; 100 after the output is stat-verified), so the job queue and
      render panel show live percent while a render executes; the progress read loop races against
      process exit, and a 250 ms poller kills ffmpeg on cancellation so it never waits on ffmpeg
      output. Enabling `--allow-run` for the engine tests also surfaced two latent ffmpeg-path bugs,
      fixed here: proxy scratch output now carries the target extension (ffmpeg infers the output
      format from the file name) and failed transcodes include ffmpeg's stderr in the job error, and
      audio analysis probes with ffprobe (`FFPROBE_PATH`, default `ffprobe`) instead of passing
      ffprobe-only flags to ffmpeg
- [x] Audio export (Workstream 12 goal): `wav` presets (e.g. the seeded `preset-audio`) now produce
      real audio-only renders. The plan builder builds an audio-only plan for `wav` formats — no
      video items, no text overlays, `total_duration` = the audio items' end extent, and a "no
      audio-track items" render failure when there is nothing to mix; the ffmpeg engine gained an
      audio path (`buildAudioArgs`) that runs each audio item through the same
      `atrim`/`atempo`/`volume`/`afade` chain as the fx pass, delays it into its timeline slot and
      sums the mix with `amix=duration=longest:normalize=0` into a PCM 16-bit wav with no video
      (`-vn`); the mix runs to the longest item instead of a video length, and exports land as audio
      assets with an `audio/wav` version (mock engine already wrote valid wavs). Verified against
      real ffmpeg 8.0 in a live smoke (exact 5.000 s output from two sine inputs with
      speed/gain/fade); tests cover the arg builder, wav routing, mock e2e export and the no-audio
      failure
- [x] WebSocket `/ws/v1/jobs` live updates (Milestone 3 follow-up): authenticated WebSocket
      (`?token=` query param verified through the auth-middleware path — JWT + session) that pushes
      job and render updates to every connected client. Frames are
      `{kind: "progress"|"status", jobId|renderId, progress?|status?}` and are emitted from the
      store write paths (create/claim/updateProgress/finish/retry/recover for both generation jobs
      and render jobs), so every transition is pushed exactly once regardless of code path
      (in-process broadcast; single-instance assumption documented). Frontend: shared
      `job-events.js` client (one socket multiplexed across consumers, reconnect with 1s→30s
      backoff, closes when the last consumer unmounts); job-monitor patches progress in place and
      refreshes on status, timeline render panel does the same for the active render; 2-3s polling
      is kept as a fallback so the UI degrades to the previous behavior when the socket cannot
      connect
- [x] Timeline playback preview (TIM-010 / Workstream 10 follow-up): browser-side preview of a
      timeline in the editor — `<timeline-preview>` above the canvas with play/pause/stop, 0.25×–2×
      rate, and in/out loop range. Video comes from the same source selection as the render runner
      (unlocked video/overlay tracks, top track wins): proxy-first media resolution with master
      fallback for the active/preview version, per-clip speed/fade-in-fade-out (applied to
      playbackRate, opacity, and audio volume), and CSS-filter approximations of the stored color
      grade + temperature. Audio-track items are mixed from a small pool of `<audio>` elements: the
      served stream is the unadjusted stored file, so the item's version `gain_db` (plus its track's
      mixer `gain_db`) and the version's trim window are applied client-side (only the active
      version carries adjustments — the adjustments UI targets that version); audio plays for the
      asset's active/preview version only, since the media endpoint streams that version's file.
      Item fades apply on top; text/subtitle items render as positioned overlays. The pure geometry
      (active-visual/audio/text selection, source time at timeline time, fade factors, grade →
      filter mapping, in/out range) lives in `frontend/src/timeline-playback.js` with unit tests;
      the component drives it from a requestAnimationFrame loop and emits `playheadchange` (~10 Hz)
      which the ruler playhead follows. The ruler now also drag-scrubs (pointer capture) in addition
      to click-to-set. Grades/mixes are preview approximations — the render pipeline remains the
      source of truth
- [x] Basic mixer (AUD-007 / Workstream 11 follow-up): audio tracks (dialogue, voiceover, music,
      SFX, ambience) gain a per-track `gain_db` mixer slider (−24..+24 dB in the UI; the API allows
      −60..+24) on the track row. The render plan now skips muted audio tracks and applies the
      track's `gain_db` on top of each clip's version `gain_db` (dB values summed, then a single
      linear factor — the preview uses the same 10^(dB/20) scale after fixing the playback module's
      2^(dB/20) scale mismatch), so the preview and the render match. Migrations
      `0016_track_gain.sql`
- [x] Timeline undo/redo (Workstream 10 follow-up): `POST /api/v1/timelines/:id/state` atomically
      replaces a timeline's full state in one transaction (duration/settings, tracks, items,
      markers) — each row re-validated like the single-item create/update routes (ranges, speed,
      fades, text overlay placement, gain), with duplicate ids and dangling `track_id`s rejected up
      front (400, nothing applied); row ids in the body are kept, so undo restores the same row
      identity, not just the data. The editor stores an in-memory, per-visit history
      (`frontend/src/undo-history.js`, bounded to the last 50 changes, unit-tested, lost on refresh
      — durable checkpoints remain snapshots): every track/item/marker mutation pushes the
      pre-change state, and the header Undo/Redo buttons plus `Ctrl+Z` / `Ctrl+Shift+Z` (outside
      text fields) replay stored states through the endpoint; a failed restore rolls the step back
      onto the stack it came from
- [x] Basic audio track (Workstream 10 follow-up): media-kind matching enforced on item create, item
      update, and full-state restore (400 on mismatch) — `video`/`overlay` tracks accept only video
      assets, `dialogue`/`voiceover`/`music`/`sfx`/`ambience` tracks only audio assets, the reserved
      `effect`/`transition` types stay open — so a misplaced clip can no longer silently vanish from
      the render output. The editor's placement picker offers only matching assets for the selected
      track (audio tracks additionally list globally generated audio, fetched once per load and
      shared with the waveform + preview paths), clears a stale selection when the track changes,
      and prefills the placement duration from the selected version's ffprobe audio metadata (also
      fixed the picker's blank option labels, which read `a.name` instead of `display_name`)
- [x] Timeline video thumbnails (STO-007..008 / Workstream 12):
      `GET
      /api/v1/assets/:id/versions/:versionId/thumbnail` generates a cached JPEG per
      version and geometry: video = one frame at `?at=<sec>` (input seek, quantized to 100 ms),
      images scaled down to `?w=<px>` (clamped 64..1280, default 320), via ffmpeg. Files land in
      `appDataDir/assets/thumbnails/` under a deterministic `version-at-width` name, so repeated
      requests are a `stat`; 404 for audio versions or missing files, 400 for a bad `at`, 503 when
      ffmpeg is unavailable, 502 when extraction fails (stderr in the error details, 30 s spawn
      timeout). The timeline editor now draws a film strip inside video/overlay items: the
      unit-tested pure `filmstripFramesFor` (one frame per ~2 s of span, at most 4, in source time
      at 100 ms — the same speed/offset math as the preview) feeds `api.getAssetThumbnailUrl`, whose
      blob URLs are cached per version+seek and revoked on unmount; failed fetches leave the item as
      a plain color block
- [x] Frame-accurate cuts (Workstream 12 follow-up): the lossless concat fast path can only splice
      whole files, so a tail-trimmed clip (shorter than its source — the editor's default shrink)
      was previously concatenated in full and rendered longer than the timeline. `buildPlan` now
      ffprobes each video item's file (the proxy in draft renders, the master in final renders) and
      sets `consumes_full_source`; a `false` flag forces the re-encoding fx pass, whose `trim`
      filter cuts frame-accurately. A 0.1 s tolerance absorbs the editor's 0.01 s rounding (plus
      float-approximate probed durations) so untouched clips stay lossless; when ffprobe is
      unavailable or fails, the duration is unknown and the legacy concat behavior is kept
- [x] Creative-objects backup (Workstream 13 follow-up): the backup document is now `schema: 2` and
      includes storyboards + panels, scenes + shots, the full `prompt_versions` history per creative
      object, and their resolved `asset_references` (references keep global asset ids). Restore
      re-creates all of it under fresh UUIDs with every creative link remapped (panel/ scene/shot
      `prompt_version_id`, preview/clip/generated version ids, scene/shot links,
      `scene.storyboard_id`, reference source/asset/version ids); links to objects missing from the
      backup are nulled and reported in `issues`. Schema-1 backups remain restorable (empty creative
      sections)
- [x] Timeline-snapshot backup (Workstream 13 follow-up): the backup document is now `schema: 3` and
      includes each timeline's snapshots with their full serialized state. Restore re-creates them
      under fresh timeline rows and rewrites every embedded id (`track_id`, `item_id`, `marker_id`,
      `asset_version_id`) to the restored objects, so the app's own `restoreSnapshot` path replays
      them on the restored timeline. Snapshot entries whose targets were not part of the backup are
      dropped and reported; snapshots in pre-schema-3 backups (count-only) are skipped and reported.
      Backup `counts.snapshots` now counts the snapshots carried by the document (the earlier
      `snapshots_skipped` field is gone)
- [x] Media-bundle backup (Workstream 13 follow-up): the backup export now also writes a media
      bundle next to the JSON — `backups/backup-<id>/media/<h0:2>/<h2:4>/<hash>.<ext>` (the
      content-store layout, one copy per referenced file still in the store) — so a backup + bundle
      is transferable between hosts. Restore imports the bundle first (each file re-verified by
      SHA-256; corrupt copies skipped + reported, present files deduplicated) and then resolves
      media against the content store as before; the response gains a
      `media: { restored, reused, corrupted }` summary. Pre-bundle single-file backups remain
      restorable; deleting a backup removes the bundle too
- [x] MVP acceptance flow test (Milestone 6 exit criterion): `backend/tests/mvp_acceptance.test.ts`
      exercises the entire studio journey over live HTTP with the mock render engine — bootstrap +
      multi-user (admin/collaborator/viewer), model register + enable, project, media uploads
      (image/video/audio) with versions, versioned prompt with @alias reference audit, storyboard
      panel t2i preview job, scene + shots with panel-link and i2v batch clip job, review approval,
      multi-track timeline (video + music + text overlay) with marker/snapshot, snapshot restore via
      the atomic state endpoint, wav render + export, diagnostics endpoints, project backup with
      media bundle → restore → delete, and non-admin isolation (404s over the HTTP surface). Also
      fixed the gap it exposed: text overlay items (null `asset_version_id`) were silently dropped
      on backup restore and `item_text`/`text_style` were never captured — the backup payload now
      carries both and restore keeps versionless items (media items with a missing version are still
      dropped + reported, including inside restored snapshots)
- [x] Ducking (AUD-013 / Workstream 14): music lowers under dialogue. `tracks` gain a `duck_db`
      (0..60 dB, default 0 = off; migration `0017_track_ducking.sql`; settable via PATCH track and
      the full-state restore, unit-tested). The render plan computes duck windows per music item —
      the rendered dialogue items' timeline spans, clipped to the music item's lifetime and merged
      when they overlap or touch (locked/muted dialogue is outside the plan and never ducks; only
      `dialogue` drives, and only `music` ducks) — and the engine applies each window as a
      frame-evaluated `volume` stage (`1-(1-G)*…`, `G = 10^(-duck_db/20)`) on the item's audio
      chain, so a render with ducking differs byte-for-byte from the unducked plan (mock
      fingerprint + fake-ffmpeg `volume=`-stage assertions cover this). The editor gets a
      per-music-track duck slider on the track row, and the browser preview attenuates music clips
      by the same factor while audible dialogue plays (`duckGainAt` in `timeline-playback.js`,
      unit-tested) — preview and render match
- [x] Project templates (Workstream 14): global, read-only starting structures. Migration
      `0018_project_templates.sql` seeds the `templates` table with `tpl-blank`, `tpl-short-film`
      and `tpl-podcast` (each a `{ timeline_name, tracks: [{ name, track_type }] }` JSON structure).
      `GET /api/v1/templates` lists them; `POST /api/v1/projects` accepts an optional `template_id`
      (unknown ids 400 before the row is written), records it on the project, and materializes the
      structure — the named timeline is created with its tracks in order, with compensation that
      removes the half-built timeline (and the project) if materialization fails. The create form
      offers a template picker (create-mode only) and the project detail page shows the project's
      template name; 9 new backend test steps
- [x] Skill System v1 (Workstream 14, SKL-001/002/003/005/006/007/008): named, versioned JSON
      workflows that chain media-generation jobs — definition is JSON, never code. Migration
      `0019_skill_system.sql` adds `skills` (stable slug id, JSON definition, enabled, soft delete,
      `sys-` id prefix reserved), `skill_versions` (immutable snapshot per defining edit with a new
      `version` string) and `skill_runs` (resolved inputs + one job link per step). Definitions
      parse strictly (400 with a precise message): typed inputs (`string | number | boolean`) with
      `required`/`default`, ≤16 steps of type `music | voiceover | sfx`, `{{ input }}` prompt
      placeholders that must reference declared inputs, optional per-step `model_id` / `seed` pins.
      `POST /api/v1/skills/:id/run` is all-or-nothing — it resolves + validates every input and
      resolves each step's model (pin or first enabled model of the step's task type) before queuing
      — then enqueues one generation job per step through the shared audio-generation path (fresh
      per-step audio asset, so outputs are reviewable in the job monitor and review board). Runs
      start `running` and settle lazily on read (`succeeded` only when every step job succeeded,
      else `failed` with the first error text), so no background watcher is needed; live per-step
      status rides the existing `/ws/v1/jobs` feed. System skills (`sys-tense-score`,
      `sys-foley-pass`) are seeded idempotently by `seedSystemSkills()` at bootstrap (definitions in
      `src/db/skills.ts`, not in the migration) and are visible to everyone, updatable/toggleable by
      admins only, and undeletable (admins included). Frontend `#/skills` (skills-list): list,
      create (id + JSON definition textarea, server errors verbatim), edit (JSON definition
      textarea), enable/disable toggle, delete (user skills only) and a run form (project picker +
      one field per declared input seeded from defaults) whose run history updates on live WebSocket
      job events plus a 2.5 s poll to terminal state, showing per-step job ids; 23 new backend test
      steps, 12 new frontend API client test steps
- [x] Advanced storage management (STO-010/011/012, Workstream 14): the storage report
      (`services/diagnostics.ts`) gains `projects[]` — per-project media usage over every
      content-addressed file referenced by that project's asset versions, with a global
      `project_id: null` row and shared (deduped) files counted once per owner — plus
      `top_assets[]`, the heaviest assets by summed version bytes (capped at 10).
      `GET /api/v1/diagnostics/storage?verify=1` additionally re-hashes the entire content store and
      returns `integrity: { verified, corrupted: [{ file_path }] }` flagging any file whose content
      drifted from its content-addressed SHA-256 name (without the flag integrity is `null` and the
      walk stays cheap). `POST /api/v1/diagnostics/storage/cleanup` (admin-only, `storage`
      diagnostic entry per run) removes regenerable caches — the previews, proxies and thumbnails
      directories — and, only with `include_orphaned_media: true`, content files no version
      references; referenced media is never touched. The diagnostics panel storage card shows the
      per-project table, an integrity chip, a Verify button, an orphaned-media checkbox and a Clean
      cache button; 5 new backend test steps (service + route), 0 new frontend steps
- [x] Audio cleanup (AUD-012, Workstream 14): denoise/normalize an existing audio version into a new
      (non-active) version of the same asset.
      `POST /api/v1/audio/assets/:id/versions/:versionId/cleanup` accepts `{denoise?, normalize?}`
      (at least one required; unknown keys and empty bodies → 400) and enqueues a model-less
      `audio_cleanup` job (write-authorized; the source version is never touched). The job runner
      drives ffmpeg: `afftdn` spectral denoise (first) and EBU R128 single-pass normalize
      (`loudnorm=I=-16:TP=-1.5:LRA=11`), keeping the source format (mp3/aac/m4a/flac/ogg, else wav);
      without ffmpeg a deterministic mock output keeps the pipeline testable (CI-safe). The cleaned
      file is re-analyzed, stored in the content store with cleanup provenance in
      `technical_metadata_json` (operations, engine, source version, job id), noted
      `Cleanup of vN (…)`, and queued for proxy generation. Asset Detail gains an "Audio cleanup"
      section (denoise/normalize checkboxes → job, polled to terminal, versions refreshed on
      success); 18 new backend test steps (service units + fake-ffmpeg runner e2e + API
      authz/errors), 1 new frontend API client test step
- [x] Subtitle generation (AUD-014, Workstream 14): transcribe an audio (dialogue/voiceover) version
      into SRT candidates. `POST /api/v1/audio/assets/:id/versions/:versionId/subtitles`
      (write-authorized; audio assets only; optional `model_id` defaults to any enabled `transcribe`
      model, 404 when none) enqueues a `transcribe` model job that stores each candidate as an SRT
      (`.srt`, `application/x-subrip`) version of a fresh global `subtitle` asset — candidates flow
      through the normal review board (approve/reject/shortlist). The mock adapter synthesizes a
      deterministic seeded SRT (2–5 cues of 1.5–3.5 s spanning the source duration, cue text
      references the seed so candidates differ). Job settings carry the source asset/version
      pointer + duration. Asset Detail gains a "Subtitle generation" section (button → job, polled
      to terminal, link to the new subtitle asset); 8 new backend test steps (SRT unit + API
      authz/errors/e2e), 1 new frontend API client test step
- [x] Model benchmark (Workstream 14): deterministic performance measurement per model.
      `POST /api/v1/models/:id/benchmark` (any authenticated user — a measurement like the health
      check, no assets are stored; 400 for uninstalled/disabled models or models without a
      benchmarkable task) enqueues a `model_benchmark` job that generates `BENCHMARK_CANDIDATES = 2`
      candidates per input-less task type the model supports (`text_to_image`, `text_to_video`,
      `audio`, `music`, `voice`; image inputs + transcribe excluded in v1) using a fixed prompt per
      task under job seed `bench-<model_id>`, and records one `model_benchmarks` row per task
      (migration 0020) with `duration_ms` / `candidate_count` / `output_bytes` + seed + job id.
      `GET /api/v1/models/:id/benchmarks` returns the latest 20, newest first. Removing a model
      deletes its benchmark rows (explicit cleanup — a double safety: `model_benchmarks.model_id`
      declares ON DELETE CASCADE, which the enforced FK fires). Model Manager gains a per-model
      Benchmark button + per-task results table (job polled to terminal, then refreshed); 6 new
      backend test steps (units + API authz/errors/e2e), 1 new frontend API client test step
- [x] A/B + version comparison (Workstream 14, completing its exit criterion "compare versions and
      references more effectively"). Two compare surfaces over one shared module
      (`frontend/src/compare.js`): - **Review board candidate A/B**: each candidate card gets an A/B
      toggle (max two; a third pick replaces the oldest). With two selected an A/B pane appears
      above the list: both media previews side by side, each candidate's current decision chip,
      one-click Approve/Unapprove (approve promotes per the review model), the existing notes
      preview, and — for video/audio — synced transport (Play/Pause/Stop both + seek mirroring via
      `CompareSync`, 0.25 s drift threshold). Selections are per job view. - **Asset detail version
      A/B**: version rows get an A/B toggle; the pane below the version list shows both versions
      side by side (new per-version preview endpoint
      `GET /api/v1/assets/:id/versions/:versionId/preview` — 404 for unknown id or a stored-file
      version), a metadata diff table (differs rows highlighted), and synced transport for
      video/audio assets. Blob URLs are revoked on pair change / asset change / disconnect. - Shared
      utilities: `toggleComparePair` / `resolveComparePair` (pair selection), `versionCompareRows`
      (field differ), `CompareSync` (multi-player transport with seek mirroring), `isTimeMedia`;
      unit-tested in `frontend/tests/compare.test.js` (25 steps). +1 backend test step (per-version
      preview route), +1 frontend API client test step
- [x] Docker packaging (FND-013, completing the Milestone 0 exit criterion "Docker or a local
      install script must work"): single `cinemaitor` image (denoland/deno 2.9.5 + ffmpeg, non-root,
      cached JSR dependencies + pre-warmed sqlite native lib, so no runtime network needed) running
      backend + frontend under `docker/entrypoint.ts` — the supervisor auto-generates a `JWT_SECRET`
      on first start (persisted under `/data`, reusable across container recreation), forwards
      SIGTERM/SIGINT, and exits non-zero if a child dies on its own. State lives in the `/data`
      volume (DB, media, proxies, secret); ports 8124 (UI + /api proxy) and 8123 (direct backend,
      WebSocket `/ws/v1/jobs`) are the public surface; `CORS_ORIGINS` is now a comma-separated env
      list (default `http://localhost:8124`). `docker compose up -d --build` with a named
      `cinemaitor-data` volume; root `.env.example` documents `JWT_SECRET` / `CORS_ORIGINS`. CI
      gained a `docker build` job. Verified by a container smoke: health, bootstrap, login, and a
      token surviving both `docker restart` and container recreation on the same volume; `docker`
      healthcheck reports healthy.
- [x] Production hardening (closing both tracked Known Issues): auth rate limiting — a fixed-window
      in-memory limiter (`services/rate_limit.ts` + `middleware/rate_limit.ts`) guards
      bootstrap/login/register (v1 + legacy paths), keyed by client IP (`x-forwarded-for` first hop,
      `remoteAddr` fallback) + endpoint, `AUTH_RATE_LIMIT_MAX` (default 20) per
      `AUTH_RATE_LIMIT_WINDOW_SECONDS` (default 60s), excess attempts get `429` + `Retry-After`; and
      chunked upload streaming — upload bodies are no longer buffered by the runtime parser: the
      file bytes are the request body (`Content-Type: application/octet-stream` + percent-encoded
      `X-File-Name` / `X-Upload-Notes` metadata headers; JSON and other body types are 400),
      streamed chunk-by-chunk to a temp file in the media root while an incremental SHA-256 runs
      (constant memory), with the `UPLOAD_MAX_SIZE` cap enforced on the declared `Content-Length`
      **and** on the streamed size; `ContentStore.putStream` replaces the full-file buffer on all
      three upload routes (`assets/:id/upload`, `audio/upload`, `audio/assets/:id/versions` raw path
      — the stored-hash JSON path is unchanged). +10 frontend test steps (218), backend suite covers
      the limiter (unit + route, 6 steps) and streaming (2 steps); all 357 backend + 218 frontend
      test steps green
- [x] Asset dependency tracking (AST-015, closing the Milestone 7 scope gap): new
      `GET /api/v1/assets/:id/dependencies` (read-permission gated) returns every creative pointer
      at an asset across all its versions — `timeline_items` (timeline/track names + type, version),
      storyboard `panels` (`preview` / `clip` pointers per pointer), shot generated-clip pointers,
      and `asset_references` rows (with the audit `broken` flag; dangling refs to other assets don't
      count) — plus per-kind and total counts. Jobs/renders/review rows are operational provenance
      and stay out of the view. Helper lives in `db/asset_dependencies.ts` (standalone module —
      avoids an assets↔references circular import). Asset Detail renders a "Used in" section
      (grouped lists with deep links to timelines/storyboards/scenes) and the Delete button now
      surfaces a real impact warning listing the depending pointers before confirming. +8 backend
      test steps (units + route authz/errors), +1 frontend API client test step; all 365 backend +
      219 frontend test steps green
- [x] Broken reference repair (closing the last Milestone 7 scope item): missing `@`-reference
      tokens in Prompt Studio now carry a **Repair** button in the References panel; choosing a
      replacement asset rewrites that exact token span in the draft text (`@dead:v3` → `@newslug`,
      targeting the replacement's active version) and re-parses immediately so the resolved status
      is visible before saving; saving a version persists it with re-resolved rows. Each occurrence
      gets its own repair, and the row-level `POST /api/v1/references/:id/replace` remains the
      audited path for re-pointing rows on saved versions. Pure span-rewrite helper
      `replaceReferenceToken` in `frontend/src/reference-repair.js` (unit-tested, +9 frontend
      steps); all 365 backend + 228 frontend test steps green
- [x] User management (admin provisioning): `/api/v1/users/*` (admin-only) — create users with a
      default password + optional `must_change_password`, role promote/demote, activate/deactivate,
      password reset, soft delete (last-active-admin lockout guard, no self-deactivate/delete);
      `PUT /api/v1/auth/password` for the forced change flow (`password-change-form` routes
      `#/change-password` right after login for flagged accounts) and the self-registration toggle
      (`GET/PATCH /users/settings`, enforced on register) with the admin `user-manager` component
      (`#/users`). +12 backend + 8 frontend test steps
- [x] 3D support (first Milestone 8 item): `model` asset type with registered media types
      (glb/gltf/obj + fbx/usd/usdz/stl stored without preview), raw-bytes upload now accepts an
      optional percent-encoded `X-Technical-Metadata` JSON header, a `model-viewer` web component
      (three.js via import map, dynamically imported so a CDN/WebGL failure only degrades the 3D
      preview) renders glb/gltf/obj versions with orbit/zoom + grid + lights, and **Export derived
      views** renders front/side/top/perspective 1024px PNGs stored as image assets
      `@<model>_<view>` (re-exports become new versions of the view asset) usable as `@`-references
      in prompts, panels and shots. Pure camera-pose math in `frontend/src/model-views.js`
      (unit-tested); backend 367 + frontend 245 test steps green — see `docs/3d.md`
- [x] Script import (SCN-015, second Milestone 8 item):
      `POST
      /api/v1/projects/:id/scenes/from-script` bulk-creates draft scenes (validated, max
      200, project write permission) each with a deterministic "Film scene draft" prompt; pure
      Fountain-lite parser in `frontend/src/script-parse.js` (INT./EXT. scene headings, action,
      character dialogue with parentheticals, `FADE IN` boilerplate, synthetic `Scene N` fallback) +
      `scene-list.js` import panel (paste or load `.fountain`/`.txt`, preview with warnings,
      one-click bulk create). Parser unit-tested (+19 frontend steps); backend 378 + frontend 266
      test steps green — see `docs/storyboards.md`
- [x] Continuity analyzer (MS-8, third Milestone 8 item): `GET /api/v1/projects/:id/continuity`
      (read permission) runs `analyzeContinuity` (`backend/src/services/continuity.ts`,
      deterministic + unit-tested, +13 backend steps) over the project's panels/scenes/shots and
      flags: `panel-link-mismatch` (error — links to missing/foreign shot/scene), `time-of-day-jump`
      / `lighting-conflict` (warning — panels linked to one scene declare different values),
      `stale-clip` (warning — clip predates the latest prompt version), `duration-mismatch` (warning
      — target vs shot-sum beyond max(0.5s, 10%) tolerance), `unlinked-panel` (info).
      `scene-list.js` gains a Continuity panel (project picker + Run check + severity-chipped issue
      rows or a clean confirmation) and `api.checkContinuity`; backend 391 + frontend 267 test steps
      green — see `docs/storyboards.md`
- [x] Score suggestion (MS-8, fourth Milestone 8 item — "suggest or generate matching score after a
      cut is assembled"): `GET /api/v1/timelines/:id/score-suggestion` (read permission) runs
      `suggestScore` (`backend/src/services/score_suggestion.ts`, pure + unit-tested, +17 backend
      steps) — deterministic cut + storyboard-panel analysis (timeline length rounded to 5-second
      steps 5–1800s, dominant time-of-day/lighting/mood with alphabetical tie-break, up to four
      stated panel music cues, dialogue + existing-music presence) synthesized into a music prompt
      with a human-readable `sources` list; `POST /api/v1/timelines/:id/score` (write permission,
      400 without video items) accepts `{prompt?, model_id?}` and enqueues a normal `music`
      generation job (candidates land on a fresh score asset for review + placement on the
      timeline's music track). `timeline-detail.js` gains a **Suggest score** card (chips, cues,
      editable prompt, Analyze cut / Generate score, job + asset links) and `api.getScoreSuggestion`
      / `api.generateScore` (+2 frontend steps); backend 408 + frontend 269 test steps green — see
      `docs/timelines.md`
- [x] Advanced exports (MS-8, fifth Milestone 8 item — "advanced exports work reliably"):
      preset-driven video encoding in the render engine. `videoEncodeArgs(preset)` replaces the
      legacy hardcoded libx264 `veryfast` CRF 20 (still the default when a preset matches it); two
      advanced presets are seeded (migration 0022): `preset-master` (archival h264, CRF 17, `slow`,
      yuv420p) and `preset-hdr` (HEVC HLG 10-bit wide-gamut, CRF 20, `slow`, yuv420p10le + `hvc1`
      tag + BT.2020 primaries/transfer/matrix). A preset whose encode profile differs from the
      default forces the re-encoding fx pass even on fx-free timelines (`presetRequiresReencode` in
      `planNeedsFxPass`), and a one-time `ffmpeg -encoders` probe (cached per engine) fails the job
      with a readable error when the build lacks the preset's encoder (e.g. `libx265` for HDR)
      instead of crashing mid-render. Preset definitions are validated on create (format
      `mp4|mov|wav`, codec `h264|hevc`, resolution `WxH`, frame rate 0–240). The mock engine's
      fingerprint includes the preset encode profile, so the same timeline renders to different
      deterministic bytes per preset. +5 backend steps; backend 413 + frontend 269 test steps green
      — see `docs/renders.md`
- [x] GPU info fix (issue #73): the diagnostics panel rendered `gpu.name` / `gpu.vram_bytes` /
      `gpu.driver` — keys that don't exist on the shared `GpuInfo` (`{ vendor, model, vram_mb }`) —
      so Diagnostics always showed "GPU none detected / driver unknown" even when the models
      hardware endpoint detected the GPU correctly. The panel now uses the real keys. The models
      panel showed "0 MB" VRAM because `detectHardware` divided nvidia-smi's already-MiB
      `memory.total` by 1048576 (bytes/MB). GPU detection now queries
      `name,memory.total,memory.used,driver_version,cuda_version` and parses memory fields
      unit-aware (`parseNvidiaSmiMemory`: `MiB` default, `B`/`K`/`M`/`G`/`T` + binary variants), so
      `GpuInfo` gains `vram_used_mb`, `driver_version`, `cuda_version` (null when undetectable). The
      diagnostics panel shows `VRAM used / total · driver · CUDA x.y`; the models panel is unchanged
      in shape (its `_fmtMb(gpu.vram_mb)` now yields the correct number). +2 backend steps (unit
      parser + fake-`nvidia-smi`-on-PATH pipeline test, green without a GPU); backend 427 + frontend
      277 test steps green — see `docs/models.md` + `docs/diagnostics.md`
- [x] Real model adapters (GEN-009/010, Milestone 3 follow-up): the `local_cli` and `comfyui`
      backends in `services/adapters.ts` now run real generation — the job runner resolves the job's
      input asset files, merges the model's `default_settings` into the job settings, and passes a
      scratch working directory to the adapter (content-store cache area; adapters write UUID-named
      temp files there). `local_cli` runs a user-configured `command` once per candidate with
      `{prompt}` / `{seed}` / `{candidate}` / `{count}` / `{output}` / `{input:<i>}` placeholders
      plus optional `env`, `timeout_seconds`, and `output_extension`; a non-zero exit fails the job
      with the stderr tail, and a timeout SIGKILLs the child with a 2-second drain grace (orphaned
      grandchildren can hold the pipes open, so `output()` is bounded instead of waiting for EOF).
      `comfyui` uploads `{{input:<i>}}` references via `/upload/image`, submits the `workflow` graph
      to `/prompt` with `{{prompt}}` / `{{seed}}` substitution, polls `/history/<prompt_id>` (1s
      cadence, `execution_error` details surfaced), and collects every `images` / `gifs` / `videos`
      output via `/view`; an unreachable endpoint, rejected prompt, or zero outputs fails the job,
      and cancellation issues `POST /interrupt`. The model card UI renders the model's
      `default_settings`; +17 backend steps (`backend/tests/real_adapters.test.ts`: fake CLI
      scripts + a mock ComfyUI HTTP server, no real model needed); backend 444 + frontend 277 test
      steps green — see `docs/models.md`
- [x] Email system (SMTP outbox): the instance can now send email. `settings` rows under `smtp_*`
      (host/port/TLS mode/auth/From + `app_base_url`) are managed by an admin **Email** card in
      `#/users` (password stored but never returned, test-email button); `services/smtp.ts` is a
      minimal in-process SMTP client (plain / STARTTLS / implicit TLS, `AUTH LOGIN` with
      `AUTH PLAIN` fallback, MIME text with dot-stuffing — no external mail dependency) and
      `services/mail.ts` selects the transport (SMTP when `smtp_host` is set, in-memory mock
      otherwise, `EMAIL_TRANSPORT` env override). Three flows ride on it, all with SHA-256-stored,
      single-use, TTL-bounded tokens in the new `email_tokens` table (1 h reset / 24 h confirmation)
      and the new `invitations` table (7 d): (1) **password reset** — public request/confirm
      endpoints answer identically for unknown addresses (no enumeration), confirming the link sets
      the password, confirms the email, and revokes all of the account's sessions (recovering an
      account that never opened its confirmation email); (2) **email confirmation** — with mail
      available, self-registration creates the account unconfirmed, mails a 24-h link, and returns
      no token; login is refused with 403 `EMAIL_NOT_CONFIRMED` until the link is opened (resend
      reissues and invalidates the old link); without mail configured registration behaves exactly
      as before (immediate token); (3) **admin invitations** — 7-day links, re-invite reissues, 409
      for existing accounts, accept creates a confirmed account + session in one step; unconfirmed
      users are flagged in the user list with a manual "confirm email" action. Frontend: register
      tab + forgot-password link + unconfirmed-login state in the login form, new `forgot-password`,
      `reset-password`, `email-confirmation`, and `invitation` components, and the Email +
      Invitations cards in user-manager. All new token endpoints are rate-limited like login; a
      fresh token of a kind revokes the previous one; failed sends roll the token/invitation back.
      `docs/email.md` covers the configuration and flows; +19 backend steps; backend 464 + frontend
      277 test steps green
- [x] OpenAPI API documentation (generated, not hand-written): the OpenAPI 3.1 document is derived
      from the mounted `@oak/router` routes at startup — paths, methods, path parameters, bearer
      `security` (derived from the `authMiddleware` presence) and `x-rate-limited` /
      `x-transport: websocket` flags — merged with per-endpoint `openApiOps` metadata declared next
      to each route in `src/routes/` (summaries, request bodies, response schemas, query params,
      `x-admin-only`, `deprecated`). Shared entity/request/response schemas live in
      `src/openapi/schemas.ts` (104 schemas, all referenced); `buildOpenApiSpec()` throws when
      routes and `openApiOps` drift apart in either direction. Served public at
      `GET /api/v1/openapi.json` + Swagger UI at `GET /api/v1/docs` (pinned swagger-ui-dist 5.17.14
      CDN, built once per process and cached). `backend/tests/openapi.test.ts` enforces the
      invariants: bidirectional route↔ops lockstep, all `$ref`s resolve, no unreachable schemas,
      unique operationIds (legacy `/api/*` routes carry a `Legacy` infix so they never collide with
      their v1 twins), secured ops document 401; +10 backend steps; backend 474 + frontend 277 test
      steps green. `docs/openapi.md` covers the conventions
- [x] GPU detection on nvidia-smi 590+ (driver ≥ 590, e.g. 595 on Blackwell): `nvidia-smi` rejects
      the _entire_ `--query-gpu` when any field is invalid, and drivers ≥ 590 removed `cuda_version`
      from the queryable fields — so the single 5-field query in `detectHardware` failed with exit
      code 2 and both the models hardware and diagnostics endpoints reported "no GPU detected" on
      machines whose only problem was a new driver. The core fields
      (`name,memory.total,memory.used,driver_version`) are now queried separately and the CUDA
      version is best-effort: `--query-gpu=cuda_version` on older drivers, falling back to the
      `CUDA Version` line of `nvidia-smi -q` on the new ones (null when both fail). The
      `dev:backend` / `start` tasks also gained `--allow-run` — without it `nvidia-smi` (and ffmpeg)
      cannot be spawned at all, so GPU detection and real renders were impossible on those entry
      points. +1 backend step (fake-`nvidia-smi`-on-PATH regression test emulating the 590+ field
      rejection, green without a GPU); backend 475 + frontend 277 test steps green — see
      `docs/models.md`
- [x] Model registration UI: the models page had the `POST /api/v1/models` endpoint and the
      `api.registerModel` client but no way to call them — even as admin there was no form to add a
      model. `model-manager` now shows an admin-only **Register model** button (next to Refresh)
      that toggles a registration panel: required `name` / `version` / `backend` (mock, local_cli,
      comfyui, local_http), task-type multi-select (now including `transcribe`, which was also
      missing from the task filter dropdown), optional source (`local` + path, `url` + repository
      URL, or `mock`), license, VRAM/RAM requirements, and an Advanced section with `dependencies`,
      `default_settings` (JSON object, parsed + validated client-side before submit), and the
      enabled flag. The server's allowlist validation is unchanged; the task-type list in the
      component now matches `MODEL_TASK_TYPES` exactly. Frontend-only — no new backend code;
      `api.registerModel` already had API test coverage
- [x] ComfyUI backend usability for hosted servers: the model health check unconditionally required
      a local model file for every non-mock backend — a `comfyui` model pointed at a remote ComfyUI
      (e.g. a hosted server with the checkpoints living there) always failed with "Model is not
      installed (file missing)" and could never report its endpoint state. Remote backends
      (`comfyui`, `local_http`) no longer require a local file: the endpoint probe is the runtime
      check, and a local file is still checksum-verified when one is present. `docs/models.md`
      gained a "Using a hosted ComfyUI" section (endpoint = base URL, workflow = API-format prompt
      graph from "Save (API Format)" or `GET /history/<prompt_id>` — the URL fragment is the prompt
      id — `{{prompt}}`/`{{seed}}`/`{{input:0}}` wiring, output-node requirement, no local install
      needed, and why the ComfyUI "Save as Python script" export is the wrong artifact); +1 backend
      test step
- [x] Generation profiles — draft/production (issue #155, Workstream 18): models can carry two
      optional settings profiles — `draft_settings` (speed-first) and `production_settings`
      (quality-first), free-form JSON overrides of the same shape as `default_settings` (migration
      `0030`). A generation request (`POST /api/v1/assets/generate` and `/:id/generate`) accepts
      `profile: "draft" | "production"`; the profile lands in the job's `settings.profile` and the
      runner merges `default_settings` ← profile ← job settings (pure, unit-tested
      `mergeProfileSettings` — job-level keys always win, so a profile can tune quality but never
      break the invocation; models without the profile behave exactly as before). Draft→production
      workflow: generate draft → approve the candidate → re-run with `profile: "production"` +
      `include_current` (the approved draft becomes a reference for reference-to-video models). UI:
      "Quality profile" picker on the asset generate form + a one-click "Produce final from current
      version" button in edit mode; per-model Profiles editor (two JSON textareas, admin) on the
      model cards. See `docs/generation_profiles.md`; +4 backend test steps (pure helper, model
      round-trip, generate threading + 400)
- [x] App-native reference packs (issues #218–#222): named, role-tagged reference sets — the film's
      cast, locations, and props — as first-class entities (`reference_packs` +
      `reference_pack_items`, migration 0034; global or project-scoped, D-0008), attachable to
      scenes, shots, and storyboard panels with scene→shot inheritance; every generation path now
      populates the job's `reference_roles_json` (alias-when-present else slug keys) with
      deterministic image→video→audio input ordering; a pure label-manifest service
      (`reference_compilation.ts`) injects the stable `<Character 1>`/`<Location 1>` taxonomy into
      LLM assist for models carrying a seeded reference guide (manifest injection only — no
      server-side text rewriting); bundles snapshot a scene's/shot's resolved references into a new
      pack and bulk-apply a pack across a scene's shots; an advisory derived-media cache
      (migration 0035) prepares image/video references once — media preparation, honestly not a
      latent cache — with `derived_media` cache-hit/miss/fallback job events; the continuity report
      gained pack-coverage findings (cast-no-character, dangling-pack-item, pack-kind-mismatch); and
      the Lighthouse demo assembles, attaches, and exercises the pack path end-to-end (D-0038).
      Shipped doc: `docs/reference_packs.md`; design record: `DECISIONS/D-0008.md`

### Planned (next work packages per MASTER-PLAN.md)

- [ ] Workstream 12 follow-up: render farm / multiple render runners

### Known Issues

(none tracked)

### Version

- Generation pipeline: Wed Aug 19 2026
- Storyboards, scenes & shots: Wed Aug 19 2026
- Review workflow: Wed Aug 19 2026
- Timeline editor core: Wed Aug 19 2026
- Audio import + versioning: Wed Aug 19 2026
- Render / Export: Wed Aug 19 2026
- Diagnostics / Ops (hardware, model health, storage, logs, export, project backup/restore): Thu Aug
  20 2026
- Audio generation (music / voiceover / SFX): Thu Aug 20 2026
- Batch shot generation: Thu Aug 20 2026
- Transitions + color grading: Thu Aug 20 2026
- Production hardening (auth rate limiting + chunked upload streaming): Sun Aug 23 2026
- Subtitles + text overlays: Thu Aug 20 2026
- Proxy workflow polish: Thu Aug 20 2026
- Render draft/final source selection: Thu Aug 20 2026
- Frontend phase 1 (v1 auth + project dashboard, MASTER-PLAN §15.3): Thu Aug 20 2026
- Frontend phase 2 (asset library UI, MASTER-PLAN §15.3): Thu Aug 20 2026
- Frontend phase 3 (prompt studio + model manager, MASTER-PLAN §15.3): Thu Aug 20 2026
- Frontend phase 4 (job queue monitor, MASTER-PLAN §15.3): Thu Aug 20 2026
- Frontend phase 5 (creative screens, MASTER-PLAN §15.3): Fri Aug 21 2026
- Frontend phase 6 (timeline editor + render/export UI, MASTER-PLAN §15.3): Fri Aug 21 2026
- Frontend phase 7 (audio generation dialog + waveforms, diagnostics panel, legacy movies removal,
  MASTER-PLAN §15.3): Fri Aug 21 2026
- Timeline playback preview (TIM-010): Fri Aug 21 2026
- Basic mixer (AUD-007, track gain in preview + renders): Fri Aug 21 2026
- MVP acceptance flow (E2E over HTTP) + backup text-overlay restore fix: Sat Aug 22 2026
- Ducking (AUD-013, music lowers under dialogue in preview + renders): Sat Aug 22 2026
- Project templates (global starting structures applied at project creation): Sat Aug 22 2026
- Skill System v1 (named, versioned JSON workflows chaining generation jobs): Sun Aug 23 2026
- Advanced storage management (per-project + top-asset usage, `?verify=1` checksum integrity, cache
  cleanup): Sun Aug 23 2026
- Audio cleanup (AUD-012, denoise/normalize → new non-active version): Sun Aug 23 2026
- Subtitle generation (AUD-014, transcribe voiceover/dialogue → SRT candidates on a subtitle asset):
  Sun Aug 23 2026
- Model benchmark (deterministic per-task benchmarks, `model_benchmarks` rows + Model Manager UI):
  Sun Aug 23 2026
- Docker packaging (single-image deployment, `docker/entrypoint.ts`, `CORS_ORIGINS` env): Sun Aug 23
  2026
- Broken reference repair (Prompt Studio repair flow + `replaceReferenceToken` helper): Sun Aug 23
  2026
- Asset dependency tracking (AST-015, `/assets/:id/dependencies` + "Used in" view + delete
  warnings): Sun Aug 23 2026
- 3D support (MS-8: model import, three.js preview, derived view export as `@`-references): Sun Aug
  23 2026
- Script import (SCN-015, MS-8: fountain-lite parser + scene-list import UI + bulk scene-create
  route): Sun Aug 23 2026
- Continuity analyzer (MS-8: deterministic continuity report endpoint + scene-list check panel): Sun
  Aug 23 2026
- Score suggestion (MS-8: cut-aware music prompt synthesis + one-click score generation from the
  timeline editor): Sun Aug 23 2026
- User management (admin provisioning, forced password change, self-registration toggle): Sun Aug 23
  2026
- Advanced exports (MS-8, final item: preset-driven encoding, `preset-master`/`preset-hdr` seeds,
  encoder probe, preset validation): Sun Aug 23 2026
- Email system (SMTP configuration, password reset, email confirmation, admin invitations): Mon Aug
  24 2026
- GPU detection on nvidia-smi 590+ (split query + `-q` CUDA fallback; `--allow-run` on
  `dev:backend`/`start`): Tue Aug 25 2026
- OpenAPI API documentation (generated spec + Swagger UI + coverage tests): Mon Aug 24 2026
- Model registration UI (admin-only form on the models page; `transcribe` added to task types): Tue
  Aug 25 2026
- ComfyUI hosted-server support (health check no longer requires a local file for remote backends
  - hosted-ComfyUI docs): Tue Aug 25 2026
- Generation profiles (draft/production settings per model + quality-profile picker +
  draft→production one-click): Thu Sep 3 2026
- App-native reference packs (role-tagged reusable sets, label manifest, bundles, derived-media
  cache, Lighthouse demo pack; `docs/reference_packs.md`): Wed Dec 23 2026
