# Architecture & Technical Documentation

## Overview

CinemAItor is a full-stack web application for AI-assisted movie creation. Users can plan movies,
write scenes, and generate content using AI tools.

## Tech Stack

### Backend

| Component      | Technology                 | Justification                                                                       |
| -------------- | -------------------------- | ----------------------------------------------------------------------------------- |
| Runtime        | Deno 2.x                   | Secure by default, built-in TypeScript, excellent std library                       |
| Web Framework  | Oak (`@oak/oak`)           | Mature, Express-like middleware framework for Deno                                  |
| Router         | Oak Router (`@oak/router`) | Decorator-based routing                                                             |
| Database       | SQLite (via `@db/sqlite`)  | Lightweight, zero-config, file-based, perfect for startup                           |
| Authentication | Custom JWT with PBKDF2     | Self-implemented for full control; PBKDF2 with 100k iterations for password hashing |
| CORS           | `@oak/cors`                | Standard CORS middleware                                                            |

### Frontend

| Component    | Technology                                     | Justification                                              |
| ------------ | ---------------------------------------------- | ---------------------------------------------------------- |
| Runtime      | Deno (serve command)                           | Serves static files and proxies API requests               |
| UI Framework | Lit (ESM CDN via import map)                   | Lightweight web components library with reactive rendering |
| Styling      | CSS with Shadow DOM                            | Encapsulated styles per component                          |
| State        | Browser storage (localStorage) + custom events | Simple, no external state management                       |
| Routing      | Hash-based (`#/movies`, `#/login`)             | No server-side routing needed                              |

### Development

| Component  | Technology                                     |
| ---------- | ---------------------------------------------- |
| Linting    | `deno lint` (backend), ESLint (frontend)       |
| Type Check | `deno check` (backend and frontend)            |
| Formatting | Deno built-in `deno fmt`                       |
| Testing    | Deno built-in test runner (`@std/testing/bdd`) |
| CI/CD      | GitHub Actions                                 |

## Architecture

### High-Level Architecture

```
┌──────────────┐         ┌──────────────┐         ┌──────────────┐
│   Browser    │────────▶│   Frontend   │────────▶│    Backend   │
│  (Client)    │◀────────│  (Deno)      │◀────────│   (Deno)     │
│              │         │  :8124       │         │   :8123      │
└──────────────┘         └──────────────┘         └──────┬───────┘
                                                          │
                                                          ▼
                                                 ┌──────────────┐
                                                 │    SQLite    │
                                                 │   Database   │
                                                 └──────────────┘
```

### Frontend Architecture

The frontend is plain JavaScript (no build step). It uses a component-based architecture built on
Web Components with Lit, loaded from an ESM CDN via an import map. For production, a minifier is the
only planned processing step:

```
app-root (main router)
├── app-sidebar (left navigation panel: vertical tab list, collapses to zero width
│   │            (a shell hamburger button re-expands it), scrollable nav,
│   │            auto-collapses when the viewport is < 1024 px)
├── login-form (v1 auth: login / bootstrap / self-register tabs; forgot-password
│   │             link; unconfirmed-email login state with resend-confirmation button)
├── password-change-form (forced password change on first login for
│   │             admin-provisioned accounts with must_change_password)
├── forgot-password (request a password reset link, #/forgot-password)
├── reset-password (set a new password from the emailed token,
│   │               #/reset-password?token=…; a used/expired link reports the error)
├── email-confirmation (auto-confirms on load, #/confirm-email?token=…)
├── invitation (accept an admin invitation: choose display name + password,
│   │           #/invitation?token=…; creates the account + a session)
├── user-manager (admin-only user management: add/promote/demote/activate/
│   │             deactivate/reset-password/delete users + self-registration
│   │             toggle + SMTP email settings (host/port/TLS/auth/from/base URL,
│   │             test email — disabled with a tooltip until the settings are saved,
│   │             stored-password management) + invitations
│   │             (send/revoke, status chips; unconfirmed users flagged); the
│   │             "Make user" demotion button is disabled with an explanatory
│   │             tooltip on the only active admin (backend enforces the same
│   │             lockout), #/users)
├── project-list (project dashboard)
│   ├── project-card (individual project)
│   └── project-form (create; template picker pre-creates a starting timeline; per-project
│       default models per task type — docs/model_defaults.md)
├── project-detail (project settings, edit, delete; shows the project's template)
│   └── project-form (edit)
├── asset-list (global library + per-project via #/project/:id/assets; Generate panel)
│   ├── asset-card (tile with lazy blob-preview thumbnail; video cards route on
│   │              `preview_mime_type` to the cached thumbnail frame at rest, muted
│   │              hover-play (proxy preferred, master fallback), and an `m:ss`
│   │              duration badge — see docs/assets.md "Video playback duration")
│   ├── asset-form (create metadata-only asset)
│   ├── asset-upload (create + raw-bytes streaming file upload → first version)
 │   ├── asset-generate (prompt-based generation: new image/video asset OR new versions of an
 │   │   │               existing asset; text→image/video or reference→image/video task upgrade,
  │   │   │               model/seed/candidates pickers, aspect-ratio + resolution pickers (image
  │   │   │               kind, live W×H preview), quality-profile picker (draft/production,
 │   │   │               docs/generation_profiles.md), "use current version" toggle in edit mode +
 │   │   │               one-click "produce final from current version" (production profile)
  │   │   │               draft→production button, pre-generation VRAM check → vram-choice-dialog
  │   │   │               for local_cli models, inline "Enhance with AI" below the prompt input —
  │   │   │               the prompt box is the input; the run's result renders in place with
  │   │   │               Use as prompt / Copy / Dismiss + model & model-skill pickers (chosen
   │   │   │               generation model pre-selected), "auto-enhance prompt on generate" +
   │   │   │               "auto-apply model skills" checkboxes (persisted; enhance runs before
   │   │   │               queueing via the shared prompt-enhance runner; docs/llm.md))
  │   ├── asset-reference-picker (pick existing image/video/audio assets as generation
  │   │                           references, active version by default, max 15)
  │   ├── reference-pack-picker (lists project + global reference packs; "Use" expands a chosen
  │   │                           pack into role-tagged chips the host merges into its selection —
  │   │                           docs/reference_packs.md)
  │   ├── reference-pack-manager (Reference packs panel on the Assets page: create/edit packs,
  │   │                           add items with role + alias, reorder, remove, lazy thumbnails)
  │   ├── reference-pack-attach (attached-pack chips + toggle list, shared by scene-detail
  │   │                           (scenes + shots) and storyboard-detail (panels); controlled,
  │   │                           the host persists reference_pack_ids)
  │   └── reference-pack-select (one-shot pack_id selection for generation surfaces with no
  │                               picker to expand into — scene/shot generate + batch, panel
  │                               preview, audio dialog)
  ├── asset-detail (preview, master/proxy switch, metadata, versions/restore/delete,
  │   │              per-version generation Details (prompt/model/seed/settings parsed from the
  │   │              version's provenance metadata),
  │   │              version A/B compare (two versions side by side: synced play + metadata diff
  │   │              incl. generation provenance rows, see compare.js),
  │   │              prompt generation/edit section (asset-generate in edit mode → new versions),
  │   │              audio adjustments (waveform + trim/gain for audio assets),
  │   │              audio cleanup (denoise/normalize → new version, AUD-012),
  │   │              subtitle generation (transcribe → SRT candidates on a new subtitle asset, AUD-014),
  │   │              "Used in" dependency view + delete warnings (AST-015),
  │   │              3D model preview (model-viewer) + export derived views → image assets
  │   │              `@<model>_<view>` usable as @references (MS-8, see docs/3d.md),
  │   │              tags, aliases, delete)
├── model-viewer (three.js 3D preview for glb/gltf/obj asset versions: orbit/zoom, grid +
│   │            lights, model-fit framing; `exportViews()` renders front/side/top/perspective
│   │            1024px PNGs — dynamically imported, CDN/WebGL failure degrades only this preview)
├── model-views (shared pure camera-pose math for 3D view exports — unit-tested, DOM-free)
├── prompt-editor (Prompt Studio: versioned prompts per scope, live @slug reference
│   │              parsing with status badges, asset picker, broken-reference repair
│   │              (retarget a missing token to a live asset in the draft text),
│   │              history view/restore)
 ├── reference-repair (shared pure token-span rewrite for broken @reference repair —
 │   │                 unit-tested)
 ├── prompt-enhance (shared prompt-enhance support for every generation prompt input:
 │   │              @reference-token detection, deterministic model-skill auto-pick (scoped
 │   │              skills first; refs present → most specialized task-type scope, absent →
 │   │              broadest), localStorage prefs (autoEnhance/autoSkill/modelId per surface),
 │   │              and the enhance runner over POST /llm/assist enhance_prompt — unit-tested,
 │   │              DOM-free; consumed by scene-detail, storyboard-detail, asset-generate)
├── model-manager (registry list/filters, hardware report + warnings, per-model
│   │              health check + checksum verify, per-model benchmark run + results
│   │              table (WS 14) — the Benchmark button is disabled (with an explanatory
│   │              tooltip) when a model has no input-less task type to benchmark,
│   │              admin-gated registration form + install/enable/remove + inline task-type
│   │              editor (PATCH task_types on an existing model) + per-model
│   │              default_settings JSON editor (PATCH default_settings) + generation-profiles
│   │              editor (draft_settings/production_settings JSON overrides merged over the
│   │              defaults by the job's quality profile; docs/generation_profiles.md) +
│   │              Task defaults panel (one default model per task type, admin-set, with
│   │              `default · <task>` chips on the model cards; docs/model_defaults.md),
 │   │              LLM assistant settings panel + connection test (docs/llm.md),
  │   │              MCP Servers panel (admin: rows + status chips, add/edit form per
  │   │              transport, test connection, enable toggle, delete via confirm-dialog,
  │   │              "Ask Model Copilot" button (prefills a registration request for the
  │   │              add_mcp_server tool), expandable tool list; docs/mcp.md) + `MCP: <server>`
  │   │              badges on copilot steps/proposals for qualified mcp__ tools,
 │   │              HuggingFace browse/search → register panel (recursive file listing incl.
│   │              subdirs, repo tags + README, task prefill from pipeline tag, optional
 │   │              stored HF token with test, "Ask Model Copilot" handoff), Model Copilot chat
  │   │              with approve/reject proposal cards; every change that executes — an
  │   │              approved proposal, or a tool the copilot auto-ran inside its turn — refreshes
  │   │              the panels it touched (models, hardware warnings, task defaults, MCP servers,
  │   │              benchmarks) so the page reflects it without a reload, clearing a list filter
  │   │              that would hide a newly registered model;
   │   │              install/remove confirm through confirm-dialog — the modal stays open with a
   │   │              spinner ("Installing…") + live progress bar (bytes/total/%/speed polled from
   │   │              install-progress) while the multi-GB download runs; a reloaded page
   │   │              re-attaches to an in-progress install from another tab/visit)
├── confirm-dialog (reusable controlled confirmation modal: host-owned `open`,
│   │              `confirm`/`cancel` events, `tone` default|danger, `busy` mode that
│   │              suppresses dismissal (buttons/Escape/overlay) and shows a spinner +
│   │              `busyLabel` on the confirm button; `progress` object ({percent, label})
 │   │              renders a progress bar (indeterminate while percent is null) + caption;
 │   │              first consumer: model-manager install/remove)
  ├── vram-choice-dialog (pre-generation VRAM guard for local_cli generation: shown when free
   │   │   VRAM is below the model's `vram_requirement_mb` — the initial check probes live via
   │   │   /hardware?refresh=1 (never the 60s cache) so it matches the runner's own live
   │   │   auto-fallback and can't stay silent while the job drops to CPU; "start on CPU" sends
   │   │   device=cpu, or "free up VRAM" + a refresh button re-probes live and auto-starts on the
   │   │   GPU once enough VRAM is free. Shared across every interactive generation path —
  │   │   asset generate/edit, storyboard panel preview, scene/batch, audio, and timeline score —
   │   │   via the vram-guard mixin + pure helpers in asset-generation.js; the movie demo's
   │   │   generation steps reach it too — a blocked step (a model that still won't fit after
   │   │   freeing) parks the run and asks through `requestVramChoice` when the host can show the
   │   │   dialog, never queueing a silent CPU fallback (issue #246). When VRAM auto-unload
   │   │   is enabled, the guard first frees the detected local services (ComfyUI / llama — see
   │   │   the Model routes) and re-probes, starting on the GPU when the model then fits, before
   │   │   showing the dialog)
 ├── job-monitor (queue monitor: auto-refresh polling + live `/ws/v1/jobs` WebSocket
│   │            updates (see `job-events.js`), status/type/project filters, progress bars,
 │   │            per-job detail + event log, cancel/retry + cpu↔cuda device
 │   │            shift (re-queues a local_cli job on the other device, mid-run; the
 │   │            button is offered only for local_cli jobs — gated on the job's own
 │   │            model_backend, so remote-API jobs never see it))
├── job-events (shared WebSocket client: one socket multiplexed across consumers, token
│   │           handshake auth, reconnect with backoff, polling kept as fallback)
├── script-list (versioned Fountain-lite screenplays per project: create + project filter,
│   │           #/scripts; the creative-pipeline source document)
├── script-detail (script editor — paste/edit → Save version; Generate with AI via the shared
│   │             ai-assist-dialog (write_script / extend_script → review in editor); version
│   │             history + restore, name/status + delete, #/script/:id — see docs/scripts.md)
├── storyboard-list (board list + create; project filter via #/storyboards?project=)
 ├── storyboard-detail (panels: CRUD, versioned panel prompts, t2i preview → job queue,
 │   │                 live preview polling, per-panel Enhance with AI (shared ai-assist-dialog,
 │   │                 pre-selects the preview model), board-level "auto-enhance prompt on
 │   │                 generate" + "auto-apply model skills" checkboxes (persisted) that
 │   │                 enhance + save the panel prompt before previewing)
├── scene-list (scene list + create; project/storyboard filters; Import script — paste/load a
│   │             screenplay, preview the parsed Fountain-lite scenes, bulk-create them as
│   │             draft scenes with prompts (SCN-015, parser in script-parse.js); continuity
│   │             check panel (MS-8) — project continuity report with severity-chipped issues)
├── script-parse (shared pure Fountain-lite screenplay parser + scene-input mapping —
│   │              unit-tested, DOM-free; consumed by scene-list import UI)
 ├── scene-detail (shots: CRUD, scene/shot prompts, "Enhance prompt with AI" button on the
 │   │            scene prompt (shared ai-assist-dialog), "auto-enhance prompt on generate" +
 │   │            "auto-apply model skills" checkboxes (persisted) that enhance + save the
 │   │            scene/shot prompts before single/batch runs, i2v/t2v single + batch → job
 │   │            queue, clip playback, embedded audio generation)
├── review-board (job candidate comparison with two-candidate A/B mode — synced play/seek +
│   │             quick approve; approve / reject / shortlist + notes)
├── skills-list (v1 skill system: list, create/edit JSON definitions + markdown-aware
│    guidance/model-ids fields, version history,
│    enable/disable, delete; run form (project + inputs) with live WebSocket job events +
│    poll-to-terminal run history showing per-step job ids; per-skill View/Edit panel below the
│    run history — read-only definition + metadata view (inputs, steps, assistant block) with an
│    Edit ↔ View-only toggle that switches to the editable JSON/guidance/model-ids form)
├── timeline-list (timeline list + create; project filter via #/timelines?project=)
├── timeline-detail (tracks with lock/mute + mixer gain + ducking + swap reorder,
│   │               clip/text placement via
│   │               kind-filtered picker (audio tracks offer project + global generated audio,
│   │               duration prefilled from ffprobe metadata) + move/resize +
│   │               speed/volume/fades/transition/color-grade
│   │               fx panel, waveform strip on audio items, markers, snapshots/restore,
│   │               undo/redo (in-memory history replayed through the atomic full-state
│   │               restore endpoint),
│   │               render presets + queue + exports with job log, in-browser playback preview
│   │               above the canvas — see timeline-preview; ruler click + drag-scrub)
├── timeline-preview (browser-side timeline playback: play/pause/stop, 0.25×–2× rate, in/out
│   │             loop range; proxy-first media with master fallback, render-source track
│   │             selection, per-clip speed/fades, CSS-approximated color grade, audio mix from
│   │             track + version gain/trim + fades + dialogue ducking, text/subtitle overlays)
├── undo-history (bounded in-memory undo/redo stack + detail→state flatten, unit-tested;
│   │             consumed by timeline-detail)
├── audio-dialog (shareable audio generation: music/voiceover/SFX prompt → job queue;
│   │             embedded in scene-detail and timeline-detail, Enhance with AI button (shared
│   │             ai-assist-dialog, pre-selects the auto-picked model))
├── creative-assets (shared deterministic slug→asset-id map for panel_/scene_/shot_)
├── model-defaults (shared default-model-per-task-type support — pure, DOM-free, unit-tested:
│   │              autoModelFor (the model the server picks from a picker's own candidates), the
│   │              auto-option label + model-card default badges, the project preference map
│   │              read/write helpers, and one cached load of GET /models/defaults shared by every
│   │              picker; consumed by asset-generate, storyboard-detail, scene-detail, audio-dialog,
│   │              timeline-detail, prompt-enhance, demo-content, model-manager, project-form)
├── audio-adjustments (shared trim/gain parse/prefill/validation for the asset-detail
│   │                  adjustments UI)
├── install-progress (shared pure byte/percent/label formatting for the model install
│   │                 progress bar — unit-tested)
├── compare (shared A/B pair selection, row differ, and synced-media transport (CompareSync)
│   │        for review-board candidate compare and asset-detail version compare — unit-tested)
├── timeline-playback (shared pure playback math: active visual/audio/text at time, source time,
│   │                  fade factors, grade→CSS filter mapping, in/out range — unit-tested)
├── demo-engine (demo mode core — pure, DOM-free, unit-tested: DemoRun drives an ordered
│   │            step list in auto mode (prepare → dwell → execute → poll → next) or guided
│   │            mode (prepare → PAUSE for user edits → Continue → execute → poll → pause);
│   │            steps drive the host page's own handlers/forms, all state reported via
│   │            onEvent; an optional `seed` ({ doneIds }) pre-marks steps done and skips them so
│   │            a run resumes where an earlier (persisted) one left off — see docs/demo.md)
├── demo-content (the demo film "The Lighthouse" — Fountain script, image assets, a role-tagged
│   │             reference pack (cast + locations), storyboard panels with @references, i2v shots,
│   │             music score, timeline plan — plus demoPreflight (which enabled models cover the
│   │             film's task types; missing parts are announced and skipped) — unit-tested)
├── demo-runner (Lit control bar for demo runs: step checklist with progress + narration,
│   │            scrolling narration log, Continue/Skip/Stop — host-owned open flag following
│   │            the ai-assist-dialog convention; see docs/demo.md)
├── demo-host (DemoHost mixin — per-page demo entry point + the keep-alive
│   │          registry (liveDemoRuns) that lets the Projects-page auto movie run survive
│   │          navigation (issue #197), + the demo-reset stop mechanism: `demo-reset` window
│   │          event listeners, `stopAllLiveDemoRuns`, and the cross-tab `cinemaitor:demo-reset`
│   │          storage guard (issue #244) — see docs/demo.md)
├── demo-reset (resetDemoData — delete everything the full-movie demo created: demo project,
│   │           its assets/timelines/scenes/storyboards/panels, and the global assets its
│   │           generation jobs produced, in foreign-key-safe order; the Projects-page
│   │           "Reset demo data" action — see docs/demo.md)
├── demo-movie (the Projects-page full-movie demo — buildMovieDemoSteps runs the whole pipeline
│   │           against the API directly (create project → assets → reference pack → storyboard →
│   │           scenes/clips → timeline → score → render), fully idempotent by unique_slug;
│   │           movieDemoStepsForPage slices the step list into a guided page's contiguous stage
│   │           segment — unit-tested)
├── demo-movie-state (guided cross-page movie demo state — pure, DOM-free, unit-tested: the
│   │                 `cinemaitor:demo:movie` localStorage state (page/doneIds/scratch/startedAt +
│   │                 a run token — a run only persists while the stored record carries its own
│   │                 token, so a demo reset or another tab's fresh run makes stale runs refuse to
│   │                 re-save, issue #244) + the stage→page/route map; see docs/demo.md)
├── movie-demo-host (MovieDemoHost mixin — the guided cross-page movie demo across the five movie
│   │                pages: hosts only the current page's stage segment, auto-navigates to the next
│   │                page when the segment is exhausted, persists progress to localStorage after each
│   │                step (guarded by the run token), and re-hosts a stored (stopped) run when its
│   │                page is opened; a demo reset stops the hosted run, aborts an in-flight
│   │                start/re-host, and cross-tab `storage` events stop runs whose state was
│   │                cleared elsewhere (issue #244) — separate from the per-page DemoHost so a page
│   │                can offer both demos; see docs/demo.md)
└── diagnostics-panel (hardware/model/storage reports, diagnostics log browser,
    diagnostic bundle export, project backup/restore, storage management — per-project
    usage, `?verify=1` checksum integrity and admin cache cleanup)
```

**Key design decisions:**

- **Shadow DOM**: Each component encapsulates its styles and markup, preventing CSS leakage
- **Hash-based routing**: Simple client-side routing without server configuration
- **Custom events**: Components communicate via `CustomEvent` dispatching
- **API client**: Singleton `ApiClient` class handles all HTTP communication with automatic token
  injection. Every request is guarded by an AbortController timeout (120 s default) so a dead or
  restarting server fails with a clear `TIMEOUT` ApiError instead of hanging the UI forever;
  legitimately long endpoints override it (`timeoutMs` — raw uploads 30 min, media streams 5 min,
  LLM calls 60 min (matching the 3600 s `llm_timeout_seconds` cap) + backups 15 min, synchronous
  model installs, copilot proposal approval, and model verify/health-check unlimited — approval
  executes the mutating tool, which may be the same multi-GB install, and verify/health-check may
  run a full-file SHA-256 over multi-GB models; see `api.js`)

### Backend Architecture

```
server.ts (entry point)
├── CORS middleware
├── Error handling middleware
├── Health routes (/api/v1/health)
├── Auth routes (/api/v1/auth/*)
│   ├── POST /bootstrap (first user, becomes admin)
│   ├── POST /login (403 EMAIL_NOT_CONFIRMED while the address is unconfirmed)
│   ├── POST /logout
│   ├── GET /me
│   ├── GET /setup-status (public; `{registered, registration_enabled}`)
│   ├── PUT /password (auth; change own password, clears must_change_password)
│   ├── POST /password-reset/request (public; always 202 — no account enumeration;
│   │   503 when mail delivery is disabled)
│   ├── POST /password-reset/confirm (public; single-use 1h token; sets the password,
│   │   confirms the email, revokes all sessions of the account)
│   ├── POST /email-confirmation/confirm (public; single-use 24h token)
│   └── POST /email-confirmation/resend (public; always 202; new link invalidates the old)
├── Invitation routes (/api/v1/invitations/*)
│   ├── GET / + POST / + DELETE /:id (admin; 7-day links, re-invite reissues,
│   │   409 for existing accounts, 503 when mail delivery is disabled)
│   └── POST /accept (public; single-use token → confirmed account + session)
├── User routes (/api/v1/users/*, auth middleware, admin-only)
│   ├── GET / (list), POST / (create with default password, optional
│   │   must_change_password flag + role),
│   │   PATCH /:id (role / is_active / must_change_password / password reset /
│   │   display_name; last-active-admin lockout guard, no self-deactivate/delete),
│   │   DELETE /:id (soft — is_active=0, sessions die in auth middleware)
│   ├── GET/PATCH /settings (self-registration toggle; enforced on register)
│   └── GET/PATCH /settings/email + POST /settings/email/test (SMTP configuration;
│       see docs/email.md)
├── Project routes (/api/v1/projects/*, auth middleware)
│   ├── GET / (list accessible)
│   ├── POST / (create; optional template_id materializes a starting timeline)
│   ├── GET /:id
│   ├── PATCH /:id
│   └── DELETE /:id (soft delete)
├── Template routes (/api/v1/templates, auth middleware)
│   ├── GET / (system-seeded starting structures; read-only)
│   └── (see docs/projects.md "Project templates")
├── Asset routes (/api/v1/assets/*, auth middleware)
 │   ├── CRUD + upload (raw bytes; optional `X-Technical-Metadata` JSON header) + versions
 │   │   + restore + delete (409 for the active version or versions in use by
 │   │   timeline items / panel pointers / shot clips / prompt references; blobs
 │   │   left for storage cleanup) + aliases + tags + preview
 │   │   + per-version preview (GET /:id/versions/:versionId/preview, A/B compare)
 │   │   + thumbnails (video frame / image scale, cached JPEG, 503 w/o ffmpeg)
  │   │   + dependencies (GET /:id/dependencies — timeline items, panel/shot
  │   │     pointers, prompt references, AST-015; feeds the UI "Used in" view)
    │   │   + prompt-based generation: POST /generate (new image/video asset) and
     │   │     POST /:id/generate (new versions; reference inputs, include_current, optional
     │   │     device cpu|cuda → job settings → RUNNER_DEVICE env, optional aspect_ratio +
     │   │     resolution (image kind) → computed job width/height, optional quality
     │   │     profile draft|production → job settings.profile → the runner merges the
    │   │     model's matching profile over default_settings; docs/generation_profiles.md) —
    │   │     t2i/t2v or i2i/i2v by presence of references (see docs/assets.md)
│   ├── Media proxies: GET/POST /:id/versions/:versionId/proxy (transcode + serve)
│   └── (see docs/assets.md)
├── Prompt routes (/api/v1/prompts/*, auth middleware)
│   ├── Versioned prompt history per scope + restore
│   └── (see docs/references.md)
├── Reference routes (/api/v1/references/*, auth middleware)
│   ├── POST /parse (resolve @tokens), GET /audit, GET /:id, POST /:id/replace
│   └── (see docs/references.md)
├── Model routes (/api/v1/models/*, auth middleware, admin for mutations)
  │   ├── Registry (register/update validate per-backend default_settings — local_cli
  │   │   needs 'command', comfyui needs 'endpoint' + 'workflow' — so
  │   │   misconfigured models are
    │   │   rejected at registration instead of failing at run time; optional draft_settings /
    │   │   production_settings quality profiles — JSON overrides merged over the defaults by
    │   │   the job's profile, docs/generation_profiles.md), install/verify
   │   │   (SHA-256; URL installs stream to a temp file, resumable via HTTP Range with
   │   │   backoff-retry; GET /:id/install-progress + /install-progress expose live
   │   │   received/total/speed of in-flight downloads for the UI progress bar +
   │   │   cross-tab re-attach), remove, enable/disable, /:id/health-check
  │   │   (health check re-hashes only when the `model.bin.verified` sidecar — size+mtime+hash of
  │   │   the last successful full verify — is stale, so unchanged multi-GB models check instantly)
   │   ├── Model benchmark (WS 14): /:id/benchmark (POST, any auth — measurement only)
   │   │   + /:id/benchmarks (GET); deterministic per-task prompts, 2 candidates each,
   │   │   `model_benchmark` job records duration_ms / candidate_count / output_bytes rows
   │   ├── Task-type defaults (db/model_defaults.ts; migration 0032): GET /defaults (any auth —
   │   │   `{defaults, models, task_types}`) + PUT /defaults/:taskType (admin; `model_id` or null)
   │   │   — one default model per task type, so an omitted `model_id` resolves
   │   │   project override > global default > first enabled (alphabetical). A default whose model
   │   │   is missing/disabled/task-incompatible is skipped, never an error; `deleteModel` clears
   │   │   its rows. Both routes mount before /:id. Project overrides reuse the (previously
   │   │   dormant) `projects.default_model_preferences_json`, now validated by
   │   │   `normalizeModelPreferences` on POST/PATCH /projects; see docs/model_defaults.md
   │   ├── Hardware detection + requirement warnings (/hardware; 60s cache, ?refresh=1
   │   │   re-probes live for the pre-generation VRAM re-check; NVML-dead fallback:
   │   │   procfs/device-node presence + bounded torch CUDA probe, telemetry
   │   │   nvml|cuda|device — docs/models.md)
   │   ├── HuggingFace catalog: /huggingface/search, /huggingface/:repoId (recursive file
   │   │   listing + README, `main`→`master` branch fallback, entries keyed by `path`),
   │   │   /huggingface/settings (+/test) optional token (stored > env),
     │   │   POST /from-huggingface registers a url-sourced model row (admin; `resolve/<branch>`
     │   │   URL); installs forward the HF token on HF-origin downloads (gated repos)
     │   ├── VRAM auto-unload (services/vram_free.ts): /vram-unload/services detects LOCAL GPU
     │   │   services holding VRAM (nvidia-smi compute-apps → per-PID cmdline via `ps` — `/proc`
     │   │   is gated behind `--allow-all`; ComfyUI main.py → /free, a llama-server child is traced
     │   │   up to its `--models-preset` router → /models/unload; remote endpoints never appear).
     │   │   The report also carries a `holders` breakdown (services/runner_registry.ts names this
     │   │   app's own generation-runner PIDs, registered by the local_cli adapter) — named
     │   │   cinemaitor / other rows with summed used_mb; GET /vram-held projects it as
     │   │   {cinemaitor_mb, other_mb}, which the vram-guard uses to suppress the OOM dialog
     │   │   when the deficit is held entirely by this app's own in-flight/queued GPU job (the
     │   │   runner serializes GPU jobs anyway). Both reports carry `gpu_telemetry` (mirror of
     │   │   the hardware probe's telemetry, D-0048): attribution needs NVML, so on a cuda/device
     │   │   host an empty holder list means "unmeasurable", not "nothing holds VRAM" — the guard
     │   │   keeps the dialog and the panel says "unmeasurable" (issue #253, D-0049).
     │   │   /vram-unload (GET settings / PATCH admin),
     │   │   /vram-unload/free (POST, free one or all);
     │   │   vram_unload.* settings rows (master enabled default OFF + per-target toggles)
     │   ├── Task-type normalization: the canonical task types use underscores, but every
    │   │   validation boundary (model register/update, skill `model_task_types`, job
    │   │   `job_type`) also accepts the dashed HF pipeline-tag aliases
    │   │   (`text-to-image`, `image-to-image`, `image-to-video`, `text-to-video`) and
    │   │   normalizes to canonical before storage (HF tags the Model Copilot sees use dashes)
    │   └── (see docs/models.md)
  ├── Job routes (/api/v1/jobs/*, auth middleware)
  │   ├── Queue + events, cancel/retry + device shift (POST /:id/device moves a
  │   │   local_cli job cpu↔cuda: cancels an in-flight run, re-queues on the new
  │   │   device, all other settings intact); list/detail jobs carry `model_backend`
  │   │   (the registry joined per job; null for model-less jobs and deleted models)
  │   │   so the UI offers the shift only for local_cli jobs; in-process runner with
  │   │   leases + recovery
   │   ├── Adapters (services/adapters.ts): mock (deterministic), local_cli (user command per
     │   │   candidate, {prompt}/{seed}/{input:<i>}/{width}/{height}/{output} placeholders), comfyui (workflow graph
     │   │   → /upload/image + /prompt + /history poll + /view; {{input:<i>}} reference slots typed by the
     │   │   loader class (image/video/audio) — references routed to slots of their own kind, optional:
     │   │   missing-reference placeholder nodes dropped and consumers unwired via object_info defaults
     │   │   (autogrow-group members incl.), kind mismatch / overflow rejected up front); runner resolves
     │   │   inputs, merges
      │   │   model default_settings (then the job's quality profile over them,
      │   │   docs/generation_profiles.md), passes per-job workDir; HF-origin models (repository_url on
      │   │   the HF base) get the effective HF token injected into the CLI env (HF_TOKEN) so
      │   │   runners can fetch gated-repo files; a user-chosen device (job settings) is injected
       │   │   as RUNNER_DEVICE and the model's vram_requirement_mb as RUNNER_MIN_FREE_VRAM_MB so
       │   │   the runner's CPU/GPU auto-fallback matches the UI's pre-generation VRAM check;
       │   │   a computed image size is passed as RUNNER_WIDTH/RUNNER_HEIGHT (plus the {width}/{height}
       │   │   placeholders / ComfyUI {{width}}/{{height}}) when the job carries width/height;
      │   │   provenance on produced asset versions; local_cli
     │   │   streams stdout and forwards `RUNNER_STATUS {json}` lines live as `runner.log` job
     │   │   events (runners report e.g. device=cuda/cpu so the job card shows it mid-run);
     │   │   {seed} renders the seed string verbatim (benchmarks use `bench-<model-id>`)
  │   ├── Model-less `proxy` jobs (ffmpeg or mock transcode of media proxies); list filter
  │   │   `?job_type=`
  │   ├── WebSocket `/ws/v1/jobs` (?token= auth): pushes job + render progress/status
  │   │   frames from the store write paths (in-process broadcast, read-only clients)
  │   └── (see docs/jobs.md)
  ├── Script routes (/api/v1/scripts/*, auth middleware, project-permission gated)
  │   ├── CRUD (soft delete) + text versions: save / list / restore — the versioned
  │   │   Fountain-lite screenplay (prompt_versions scope movie_script; @reference
  │   │   resolution + duplicate detection, see docs/scripts.md)
  │   └── Generation reuses POST /llm/assist (write_script / extend_script purposes)
  ├── Storyboard/scene/shot routes (auth middleware, project-permission gated)
 │   ├── Storyboards + ordered panels; scenes + ordered shots
 │   ├── Prompt versioning + reference resolution on creative objects
  │   ├── generate-preview (t2i) and scene generate (i2v/t2v) -> job queue; the effective
  │   │   prompt's resolved @references become job input asset versions (after any
  │   │   panel-preview input, deduplicated; batch shots use the shot prompt's refs,
  │   │   falling back to the scene prompt's); runner links preview/clip outputs back
  │   │   to panels and shots
│   ├── POST /projects/:id/scenes/from-script — bulk-create draft scenes from a parsed
│   │   script (SCN-015; validated, max 200 entries, prompts attached)
│   ├── GET /projects/:id/continuity (MS-8) — deterministic read-only continuity report over
│   │   the project's panels/scenes/shots (services/continuity.ts): link mismatches,
│   │   time-of-day/lighting jumps, stale clips, duration mismatch, unlinked panels
 │   └── (see docs/storyboards.md)
  ├── Review routes (/api/v1/review/*, auth middleware, asset write permission)
  │   ├── Job candidate comparison; approve (promote active) / reject / shortlist + notes
  │   └── (see docs/review.md)
  ├── Skill routes (/api/v1/skills/*, auth middleware, project write gate on runs)
  │   ├── CRUD + enable/disable toggle + immutable version history (WS 14 v1, JSON definitions)
  │   ├── POST /:id/run — resolves typed inputs, expands the placeholders, enqueues one
  │   │   generation job per step (all-or-nothing pre-flight); runs settle lazily on read.
  │   │   (running → succeeded/failed from step job states)
  │   └── (see docs/skills.md)
   ├── Audio routes (/api/v1/audio/*, auth middleware, asset write permission)
  │   ├── Generation (AUD-009/010/011): POST /generate — music/voiceover/sfx from prompt
  │   │   (kind → task type music/voice/audio), fresh audio asset per call, job queue + review
  │   ├── Upload + versioning for audio assets (wav/mp3/flac/ogg/m4a/aac)
 │   ├── Optional ffprobe/ffmpeg analysis: duration, sample rate, channels,
 │   │   200-bucket waveform (no-ffmpeg fallback keeps uploads working)
  │   ├── Non-destructive trim/gain adjustments (applied at render time); waveform endpoint
  │   ├── Cleanup (AUD-012): POST /:id/versions/:versionId/cleanup — model-less
  │   │   `audio_cleanup` job (ffmpeg denoise + EBU R128 normalize, mock fallback) producing
  │   │   a new non-active version with cleanup provenance
  │   ├── Subtitles (AUD-014): POST /:id/versions/:versionId/subtitles — `transcribe` model job
  │   │   storing SRT candidates on a fresh global `subtitle` asset (review-board workflow);
  │   │   mock adapter synthesizes a deterministic seeded SRT
  │   └── (see docs/audio.md)
 ├── Timeline routes (/api/v1/timelines/*, auth middleware, project-permission gated)
  │   ├── Timelines + typed tracks (swap reorder, lock/mute, mixer gain_db, duck_db) + placed items (move/trim/
  │   │   speed/transform/fades/transitions/color grade), text overlays (text/subtitle
  │   │   tracks), item duplicate, duration recompute, markers; media-kind matching on item
  │   │   create/update/restore (video tracks need video assets, audio tracks need audio assets)
   │   ├── Full-state snapshots with restore
    │   ├── Atomic full-state restore `POST /:id/state` (duration/settings/tracks/items/markers in
    │   │   one transaction; per-row validation like the item routes; duplicate ids rejected) —
    │   │   backs the editor's undo/redo
    │   ├── Score suggestion (MS-8): `GET /:id/score-suggestion` — deterministic cut + storyboard-panel
    │   │   analysis (duration in 5s steps, dominant time-of-day/lighting/mood, music cues, dialogue
    │   │   /existing-music presence) synthesized into a music prompt (services/score_suggestion.ts,
    │   │   pure, unit-tested); `POST /:id/score` accepts `{prompt?, model_id?}` and enqueues a normal
    │   │   `music` job (candidates on a fresh score asset; 400 without video items)
    │   └── (see docs/timelines.md)
  ├── Render routes (/api/v1/render-presets, /api/v1/renders/*, /api/v1/exports,
  │   auth middleware, project-permission gated; preset writes admin-only)
  │   ├── Durable render queue (leases, stale recovery) + in-process render runner
  │   ├── Engines: ffmpeg concat (`-c copy`; only when every item consumes its whole
  │   │   source — the plan builder ffprobes each item's file and routes tail-trimmed
  │   │   clips to the fx pass for a frame-accurate cut), ffmpeg fx pass (source trim/speed,
  │   │   transitions/fades/grade, `drawtext` text overlays, audio-track mix via
  │   │   `atrim`/`atempo`/`volume`/`adelay`/`amix` → AAC, with ducking: music items drop by the
  │   │   track's `duck_db` under audible dialogue via a frame-evaluated `volume` stage; video
  │   │   re-encode is preset-driven (`videoEncodeArgs`: legacy default libx264 veryfast CRF 20,
  │   │   advanced presets raise quality or switch to 10-bit wide-gamut HEVC + BT.2020 metadata —
  │   │   an `ffmpeg -encoders` probe up front fails the job if the build lacks e.g. `libx265`),
  │   │   ffmpeg
  │   │   audio-only export for `wav`
  │   │   presets (`amix=duration=longest` → `pcm_s16le`, no video), or deterministic mock (auto
  │   │   by availability, `RENDER_ENGINE=auto|ffmpeg|mock`, fingerprint includes the preset
  │   │   encode profile); cancel (queued/running, polled during
  │   │   ffmpeg runs); progress from ffmpeg `-progress pipe:1` out_time; structured logs
    │   ├── Draft/final source selection (video + audio items): draft presets render proxies
    │   │   (master fallback), final presets render masters only; per-source tallies in the
    │   │   validation report; audio items apply the version's trim/gain_db adjustments
   │   ├── Output validation report; exports with provenance as asset + immutable version
   │   └── (see docs/renders.md)
  ├── Diagnostics routes (/api/v1/diagnostics/*, auth middleware)
  │   ├── GET /hardware (CPU/RAM/GPU/OS), GET /models (health batch),
  │   │   GET /storage (usage/orphans/missing media + per-project `projects[]` +
  │   │   top-asset `top_assets[]`; `?verify=1` adds a content-store checksum `integrity`
  │   │   block) (STO-010/011)
  │   ├── POST /storage/cleanup (admin; removes regenerable preview/proxy/thumbnail caches and,
  │   │   optionally, orphaned media — referenced media untouched) (STO-012)
  │   ├── GET /logs (filtered `diagnostics` rows), POST /export (admin; redacted JSON on disk)
   │   ├── Project backup/restore (DIA-006/007): POST /backups, GET /backups,
   │   │   POST /backups/:id/restore, DELETE /backups/:id — schema-3 bundles cover assets,
   │   │   timelines (tracks/items/markers/snapshots), and creative objects (storyboards/panels,
   │   │   scenes/shots, prompt versions, references); export also writes a media bundle
   │   │   (`backup-<id>/media/`, content-store layout) for transferability; restore remaps every
   │   │   creative FK, rewrites snapshot-embedded ids, and imports the bundle media (SHA-256
   │   │   verified), reporting dangling links and missing/corrupt media
  │   ├── Logger sink mirrors warn/error into the durable `diagnostics` table (DIA-003)
  │   └── (see docs/diagnostics.md)
  ├── LLM routes (/api/v1/llm/*, auth middleware; settings mutations admin-only)
  │   ├── Settings (stored in the settings table, key masked in GET), status,
  │   │   test connection, one-shot chat
  │   ├── Assist: purpose-driven content generation (script write/extend, scene, prompt) with
  │   │   optional skill guidance — see the `assistant` skill block; when the request carries
  │   │   role-tagged references and the model has a seeded reference-guide skill, the request
  │   │   also carries the deterministic label manifest (services/reference_compilation.ts —
  │   │   `<Character 1>`/`<Location 1>` taxonomy, docs/reference_packs.md)
  │   ├── Model Copilot (agent): bounded tool-calling loop against the configured
  │   │   LLM (services/llm_agent.ts) — the system prompt carries live context
  │   │   (model/skill registry + detected hardware: RAM/CPU/GPU model, total & free
  │   │   VRAM, from the 60s-cached detectHardware) so it judges model fit from real
   │   │   numbers; read-only tools auto-execute, mutating tools (admin-only) create
   │   │   in-memory proposals executed only after explicit approval
   │   │   (POST /api/v1/llm/proposals/:id/approve) — except under a model's per-model
   │   │   `agent_auto_approve` flag (migration 0026, admin toggle), where the model-scoped
   │   │   tools (update_model, write_model_file, install_model_deps, run_smoke_test,
   │   │   run_benchmark) auto-execute in-loop so the copilot can drive a broken model to a
   │   │   working state (register/install/remove always stay manual). New tools:
    │   │   run_smoke_test (local_cli command once, bounded 60–180 s, returns exit code +
    │   │   stderr tail — services/model_smoke.ts), run_benchmark (enqueues the async
    │   │   deterministic benchmark job), benchmark_results (read its rows + job status),
    │   │   job_errors (read a failed job's error text + event log by job_id, or its model's
    │   │   recent jobs by model_id — readback for queued-run runner errors), smoke_test_results
    │   │   (read back the persisted smoke_test_runs log — migration 0033),
    │   │   add_mcp_server (registers a new MCP tool server — the copilot's way to "install"
    │   │   a server installed purely by registration; same createMcpServer path as the REST
    │   │   route, docs/mcp.md)
   │   │   proposal is in_flight while the tool executes (duplicate approve/reject
   │   │   409s), and GET /api/v1/llm/proposals lists live status (in_flight +
   │   │   started_at) so the UI re-syncs cards after a dropped long-running approval.
   │   │   A turn ends when it creates its proposals, so the UI auto-continues: after each
    │   │   approval/rejection it sends a follow-up turn (synthetic `auto-continue` message
     │   │   with outcome + still-pending steps) so multi-step setups chain to completion —
     │   │   each next action still requires explicit approval (see docs/llm.md).
    │   │   Guard rails: proposals dedupe per conversation (same tool + identical args while
    │   │   pending → the existing proposal is returned, `duplicate` step), and a reply that
    │   │   asks for approval ("please approve…", "ready for your approval") or claims a
    │   │   proposal ("I've proposed…") while creating none triggers in-loop verification
    │   │   nudges so the tool call actually happens — layered, cheapest first: a
    │   │   deterministic fabricated-proposal-id check (an id cited in a zero-proposal turn
    │   │   that matches no real proposal is proof of fabrication, no classifier needed),
    │   │   then a cheap claim-pattern check, then a broad lexical gate + one small LLM
    │   │   classification (verifyApprovalClaim) for approval-mentioning phrasing (#212;
    │   │   D-0039). Verified claims are refuted with escalating nudges (up to 3 per turn,
    │   │   naming the fabricated ids); a reply that still fabricates after the final nudge
    │   │   ends the turn with `approval_dead_end` — the UI renders a terminal "no approval
    │   │   card exists" warning instead of the "Request the proposal" button, breaking the
    │   │   button→fabricate loop (docs/llm.md; the frontend's "Request the proposal"
    │   │   button with its broader phrase list is the second safety net for non-dead-ended
    │   │   replies).
    │   │   Conversation logging: `conversation_id` on the agent request (or on a proposal
   │   │   via its origin turn) persists the exchange to the llm_conversations/llm_messages
   │   │   tables (db/llm_conversations.ts, migration 0025) — user/assistant rows with
   │   │   tool-step + proposal JSON, plus an event row per approve/reject; GET/DELETE
   │   │   /api/v1/llm/conversations[/:id] are ownership-gated (admins see all); the UI's
   │   │   History view in the copilot panel browses + deletes logs and can resume the
   │   │   viewer's own conversation as the live chat (the live chat itself persists to
   │   │   localStorage per user across navigation); logs are never fed back to the LLM
   │   │   automatically.
   │   │   Local-cli runtime setup tools:
  │   │   model_files (read-only listing), write_model_file (runner scripts into the
  │   │   model dir), install_model_deps (.venv + pip install, returns the venv
  │   │   python path), update_model (fix settings/task types on an existing row) —
  │   │   the system prompt carries a setup playbook (script → venv → settings with
  │   │   venv python + absolute script path + hardware-matched device); everything
   │   │   written lives in the model's own storage dir and dies with it
   │   │   (services/model_runtime.ts)
   │   └── (see docs/llm.md)
  ├── MCP routes (/api/v1/mcp/*, auth middleware, admin-only)
  │   ├── Registry CRUD (mcp_servers: stdio = spawned command/args/env, no shell;
  │   │   http = Streamable HTTP endpoint + optional headers) — header/env secrets are
  │   │   never returned by views (names + set flags only)
  │   ├── POST /:id/test (connection test → discovered tools), GET /:id/tools
  │   │   (current catalog; 502 MCP_UNREACHABLE / 504 MCP_TIMEOUT when the server
  │   │   is down or silent)
  │   └── (see docs/mcp.md)
  ├── OpenAPI routes (public; generated API documentation — see docs/openapi.md)
  │   ├── GET /api/v1/openapi.json (the generated OpenAPI 3.1 document)
  │   └── GET /api/v1/docs (Swagger UI)
  └── Legacy auth routes (/api/auth/register, /api/auth/login, /api/auth/me —
        multi-user test helper; the /api/movies demo routes were removed in phase 7)
```

**OpenAPI layer (generated API documentation):**

- `src/openapi/spec.ts`: introspects the mounted `@oak/router` routes (paths, methods, path
  parameters, auth/rate-limit middleware) and merges them with the per-endpoint `openApiOps`
  metadata declared in each route file; throws when the two sides drift
- `src/openapi/registry.ts`: every mounted router + its `openApiOps` (single source of truth for the
  route set)
- `src/openapi/schemas.ts`: the shared `SCHEMAS` component schemas (entities, request/ response
  shapes, the `Error` envelope) — every schema must be referenced by an op
- `src/openapi/types.ts`: `OperationMeta` + helpers (`ref()`, `errorResponses()`)
- `src/routes/openapi.ts`: serves the cached spec (JSON) + Swagger UI
- `backend/tests/openapi.test.ts`: bidirectional route↔ops coverage, $ref resolution,
  unreachable-schema, operationId-uniqueness and endpoint tests

**Database layer:**

- `database.ts`: Singleton `Database` instance, schema initialization
- `migrations/`: Ordered, idempotent SQL migrations tracked in `schema_migrations`, applied by
  `migrate.ts`. The `@db/sqlite` driver opens connections with `foreign_keys=ON`, so the runner
  wraps the whole migration loop in `PRAGMA foreign_keys=OFF` … `ON` (outside each file's
  transaction, since the pragma is a no-op inside one) — this is what lets table-rebuild migrations
  (e.g. `0031` rebuilding `assets`) run without cascading `ON DELETE CASCADE` wipes
- `schema.ts`: Legacy CRUD functions with parameterized queries (SQL injection safe)
- `projects.ts`: Project repository + project permission checks
- `assets.ts`: Asset/alias/tag/version repository + asset permission checks
- `templates.ts`: Global project templates — structure parsing/validation, list/get, and
  `applyTemplateStructure` (creates the starting timeline + tracks with compensation)
- `skills.ts`: Skill system v1 repository — definition parse/validation (assistant block:
  model_task_types / `model_ids` model-scoping / guidance ≤32k), CRUD, version snapshots, runs, and
  idempotent `seedSystemSkills` + `seedModelGuideSkills` (vendors the MiniMax-H3 prompt guides into
  model-scoped skills from `src/db/skill_guides/`); `skill_engine.ts` (services) resolves typed
  inputs, expands placeholders and enqueues one generation job per step (see `docs/skills.md`)
- `email_tokens.ts` + `invitations.ts`: single-use email tokens (SHA-256-stored, per-kind
  revocation) and admin invitation links (see `docs/email.md`)
- `mcp.ts`: MCP tool server registry (Workstream 17) — create/patch/list/delete with per-transport
  field validation + secret masking (see `docs/mcp.md`)

### Storage layer:

- `storage/paths.ts`: `app_data` layout and content-addressed paths
- `storage/checksums.ts`: incremental SHA-256 file hashing
- `storage/content_store.ts`: atomic, deduplicated media file storage
- `storage/media_types.ts`: extension → MIME/type inference

See `docs/storage.md` and `docs/assets.md` for the storage and asset contracts.

### Authorization

- `admin` role users bypass all checks.
- Creators hold implicit `admin` over their projects and assets.
- Otherwise the highest permission rank wins: `project_permissions` (inherited by project-scoped
  assets) and `asset_permissions` rows (`read` < `write` < `admin`).

### Authentication Flow

```
Bootstrap (once):
  1. Client sends email + password + display_name
  2. Server hashes password with PBKDF2 (salt + 100k iterations)
  3. First user is created with role 'admin'
  4. Session row + JWT generated; token returned to client

Login:
  1. Client sends email + password
  2. Server verifies password with PBKDF2
  3. Session row + fresh JWT issued

Logout:
  1. Session row is revoked (jti)

Forced password change (admin-provisioned accounts):
  1. Admin creates a user with a default password + must_change_password
  2. Login succeeds as usual; the API response carries must_change_password
  3. The frontend routes to #/change-password (current + new password)
  4. PUT /api/v1/auth/password verifies the old password, stores the new hash,
     and clears the flag

Password reset (see docs/email.md):
  1. POST /api/v1/auth/password-reset/request {email} — answers 202 for every
     address; a single-use 1-hour token is issued and mailed only if the account exists
  2. POST /api/v1/auth/password-reset/confirm {token, new_password} — sets the
     password, confirms the email, revokes all of the account's sessions

Email confirmation (self-registration, when SMTP is configured):
  1. POST /api/auth/register creates the account unconfirmed, mails a 24-hour
     single-use link, and returns 201 without a token
  2. Login attempts fail with 403 EMAIL_NOT_CONFIRMED until the link is opened
     (or a password reset, which proves mailbox ownership)

Invitations (admin):
  1. POST /api/v1/invitations {email, display_name?} — 7-day single-use link
  2. POST /api/v1/invitations/accept {token, password, display_name?} — creates a
     confirmed account and a session in one step

Authenticated Request:
  1. Client sends Bearer token in Authorization header
  2. Auth middleware verifies JWT signature and expiry
  3. Session looked up by jti; revoked/expired sessions are rejected
  4. Request proceeds with user context
```

### Data Models

**User:**

- `id` (INTEGER, PK, AUTOINCREMENT)
- `email` (TEXT, UNIQUE)
- `password_hash` (TEXT) - format: `base64url(salt):base64url(hash)`
- `display_name` (TEXT)
- `role` (TEXT, default: 'user')
- `must_change_password` (INTEGER, default: 0) - set on admin-provisioned accounts when the admin
  wants the password changed at first login
- `email_confirmed` (INTEGER, default: 1) - 0 while a self-registered account awaits its
  confirmation link; login is refused with 403 `EMAIL_NOT_CONFIRMED`
- `created_at`, `updated_at` (TEXT, datetime)

**Legacy demo tables (unused):** The `movies`, `scenes` (movie scenes), and v0 `prompts` tables were
created by migration `0001_init.sql`. After frontend phase 7 their routes and CRUD functions are
gone; the tables remain for backward compatibility of existing databases. v1 prompt data lives in
`prompt_versions` / creative objects (storyboard panels, scenes, shots), and v1 creative
`scenes`/`shots` are defined in `0007_storyboard.sql`.

### Security

- **Password hashing**: PBKDF2 with SHA-256, 100,000 iterations, 16-byte random salt
- **JWT**: HMAC-SHA256, 7-day expiry, stored in localStorage
- **Auth rate limiting**: fixed-window limiter (`services/rate_limit.ts`, in-memory buckets keyed by
  client IP + endpoint; `AUTH_RATE_LIMIT_MAX` default 20/`AUTH_RATE_LIMIT_WINDOW_SECONDS` default
  60s) guards bootstrap/login/register (v1 + legacy) and rejects excess attempts with `429` +
  `Retry-After`
- **Self-registration**: the legacy `POST /api/auth/register` endpoint is gated by the
  `registration_enabled` app setting (admin toggle under `#/users`; on by default)
- **Email tokens**: reset/confirmation/invitation links are random 32-byte tokens stored only as
  SHA-256 digests, single-use, TTL-bounded (1 h / 24 h / 7 d); reset + confirmation + invitation
  endpoints are rate-limited like login (see `docs/email.md`)
- **SQL**: All queries use parameterized statements (no string concatenation)
- **CORS**: Restricted to `http://localhost:8124` in development
- **Data isolation**: All v1 queries are permission-gated (see Authorization above), enforced in the
  repository layer (`projects.ts`, `assets.ts`, creative repos)

### Dependencies

#### Backend

- `jsr:@oak/oak` - Web framework
- `jsr:@oak/router` - Decorator-based routing
- `jsr:@oak/cors` - CORS middleware
- `jsr:@db/sqlite` - SQLite driver
- `jsr:@std/testing/bdd` - Test framework
- `jsr:@oslo-jwt/jwt` - JWT utilities

#### Frontend

- Lit (loaded from ESM CDN via import map in the browser) - Web components library
- No other dependencies

## Future Considerations

### Database Migration

SQLite is the initial database. The data access layer is abstracted via `schema.ts`, making it
feasible to swap in PostgreSQL or another database later.

### Authentication Options

Current JWT implementation provides full control but may be replaced with:

- **Auth.js / NextAuth-style** for Deno (if available)
- **Supabase Auth** for managed auth
- **Custom OAuth** providers (Google, GitHub)

### AI Integration

The `prompts` table is structured to support:

- Conversation history per movie/scene
- Role-based messages (system/user/assistant)
- Associating AI outputs with specific scenes

### Testing Strategy

- **Backend**: Unit tests for schema layer, integration tests for routes
- **Frontend**: Unit tests for API client, component tests with mock DOM; a CI parse-check runs
  `node --input-type=module --check` over every frontend `.js` module (Deno skips `.js` files, so
  browser-only syntax errors like an `await` in a non-async method would otherwise ship uncaught)
- **E2E**: HTTP-level MVP acceptance flow (`backend/tests/mvp_acceptance.test.ts`) drives the full
  studio journey over live routes (auth → media → jobs → timeline → render/export → backup/restore).
  Minimal in-browser smoke test (`e2e/`, Playwright, `e2e-smoke` CI job): boots a throwaway
  backend + frontend pair on dedicated ports, bootstraps an admin, then verifies the ES module graph
  loads (all boot components registered — catches any module that fails to parse in the browser), UI
  login works, and the assets page renders. A second spec (`model-refresh.spec.ts`) checks that the
  Models page reflects what the Model Copilot did without a reload, with the copilot's LLM call
  stubbed in the page. Chromium headless.

### Deployment

**Docker (primary packaging, FND-013):** the `Dockerfile` at the repo root builds a single
`cinemaitor` image (Deno 2.9.5 + ffmpeg, non-root user, JSR dependencies cached at build time,
sqlite native lib pre-warmed — no runtime network needed). `docker/entrypoint.ts` is the supervisor:
it bootstraps a `JWT_SECRET` into the data dir when none is provided (stable across container
recreation), spawns `backend/src/server.ts` + `frontend/src/server.js`, forwards SIGTERM/SIGINT, and
exits non-zero if a child dies. State lives in `/data` (mounted as a named volume by
`docker-compose.yml`): SQLite DB, media, proxies, and the generated secret. Public surface: **8124**
(UI + `/api` proxy) and **8123** (direct backend — the browser's job-feed WebSocket connects here).
`CORS_ORIGINS` (comma-separated env) replaces the hardcoded dev origin (see `server.ts`); default
remains `http://localhost:8124`. `docker compose up -d --build` is the one-command start; CI
verifies the image builds (`docker-build` job).

- Backend: Deploy to Deno Deploy, Fly.io, or self-hosted Deno runtime
- Frontend: Same host as backend (proxied) or separate static hosting
- Database: SQLite file on persistent storage; migrate to managed PostgreSQL for production scale
