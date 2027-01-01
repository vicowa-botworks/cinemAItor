# issue-241 — Video asset previews: frame thumbnail at rest, muted hover-play, duration badge

## What this branch shipped

- PR #248 for issue #241 — code head `6b452e0` at push time; branch `issue-241` off `origin/main` @
  `11e89ab` (the #240 merge; merge-base measured at hand-off, main has not moved). Reviewer:
  requested via `abox pr-request-review` (`kind=team_reviewers`, `name=workers`) right after the
  code push — verified with `abox pr-review-requests`: `teams: [workers]`, `users: []`.
- Delivered (issue #241 — video assets rendered the placeholder because `asset-card` dropped every
  non-`image/*` blob, and no duration data source existed anywhere):
  - **Backend (D-0040)** — durations live in the version's `technical_metadata_json` under
    `video.duration_seconds` (mirroring the audio analysis block), captured at write time by the
    raw-upload and version-register routes and merged into the job runner's generation provenance;
    `GET /api/v1/assets` + `GET /api/v1/assets/:id` lazily backfill: the preview version's
    (`preview_version_id ?? active_version_id`) duration is probed once and persisted on the
    version. Only successful probes persist (no-ffmpeg hosts retry on the next read instead of
    freezing an "unknown" marker); probes run sequentially so a list load never spawns concurrent
    ffprobes; the lazy probe is gated to video (MIME or asset type) so images/audio are never
    probed. New module `backend/src/services/media_duration.ts`; list/detail payloads now carry
    `preview_mime_type` + `duration_seconds` (null = unknown, never zero), published through the
    OpenAPI asset schemas.
  - **Frontend (D-0041)** — cards route on `preview_mime_type` with an `asset_type` fallback (the
    same precedence the backend thumbnail service uses). Video cards rest on the disk-cached
    thumbnail endpoint's frame (no per-card master downloads), hover-play muted and looping with the
    proxy stream preferred and the master preview as fallback, and show an `m:ss` (`h:mm:ss` past
    one hour) badge hidden when the duration is unknown. Blob URLs are revoked on leave and on
    disconnect; a generation counter revokes any hover load that settles after the pointer left or
    the card was recycled. The image path is unchanged. Pure, DOM-free, unit-tested helpers in
    `frontend/src/asset-preview.js` (`previewMediaKind`, `previewVersionId`, `formatDurationBadge`).
  - **Tests** — `backend/tests/media_duration.test.ts` (pure merge/parse/gate helpers),
    `backend/tests/asset_duration_api.test.ts` (upload capture, register capture, lazy backfill,
    list/detail payload), `frontend/tests/asset-preview.test.js`. The real-ffmpeg legs skip with
    `{ ignore: !ffmpegAvailable }` and both backend files were added to the dedicated real-ffmpeg
    leg of `.github/workflows/ci.yml` — the only place those legs execute.
  - **Live verification** — throwaway backend + frontend pair with a real ffmpeg-generated 4-second
    clip: upload captured `{"video":{"duration_seconds":4}}`; list/detail payloads carried
    `preview_mime_type: "video/mp4"` + `duration_seconds: 4`; the thumbnail endpoint returned a
    320×240 JPEG. Headless Chromium against the same pair: frame `<img>` (blob URL from the
    thumbnail endpoint) at rest, badge `0:04`, hover produced a muted looping `<video>` whose
    `currentTime` advanced, pointer leave removed it and the frame remained.
- Decisions: D-0040 (duration storage/capture/backfill contract) and D-0041 (card routing/preview
  design) — each committed with the change it decides under a `Decision:` trailer; D-0040 allocated
  through the harness allocator and re-verified after `git fetch --prune origin` (the allocator's
  REFRESH-BLIND warning), D-0041 allocated after the D-0040 commit landed. Checkpoint: `4ded61a`.
- Gate: `deno task lint && deno task check && deno fmt --check && deno task test` — green on the
  final tree before the first push: lint clean (backend + eslint), check 441 files clean, fmt clean,
  backend 134 passed (983 steps, 0 failed, 1 pre-existing GGUF ignore), frontend 103 passed (638
  steps), 0 failed.

## State at hand-off

- Commits: `4ded61a` (checkpoint), `9c20609` (backend duration pipeline + D-0040 + tests + CI leg +
  docs/assets.md), `6b452e0` (frontend card + D-0041 + ARCHITECTURE.md), plus this hand-off docs
  commit.
- CI: the 8 checks (Lint, Type Check, Format Check, Backend Tests, Derivation real-ffmpeg, Frontend
  Tests, E2E Smoke, Docker Build) gate the merge on PR #248; `mergeable: MERGEABLE`,
  `mergeStateStatus: BLOCKED` (review pending, as expected for a fresh PR).
- Process gap, recorded not reconstructed: phase markers — only `recon start` was emitted live
  during this tick; the decision/implement/verify/push/pr boundaries were missed as they passed, so
  `phase-report.sh` has no spans past recon for this unit. Emitting them now would stamp the current
  clock on elapsed boundaries, which is the reconstruction the marker system exists to prevent — the
  gap is documented here instead.
- No other open items on this branch. Nothing was delivered that the issue did not ask for: the
  asset-detail video branch, timeline film strips, and review-board previews were deliberately left
  untouched (the issue scopes the fix to the library card + the duration data source).

## Constraints a stranger might break

- The lazy duration backfill must stay video-only gated (MIME or asset type): ffprobing images or
  audio on the asset read path would regress every list load.
- The duration contract is null = unknown, never zero: the badge hides on null and the backend never
  persists a failed probe as a value. A "helpful" zero would put a wrong badge on every pre-ffmpeg
  version.
- Any new test that needs real ffmpeg must guard its ffmpeg legs with `{ ignore }` and be added to
  the real-ffmpeg leg of `.github/workflows/ci.yml` — the default CI jobs have no ffmpeg.
- `docs/assets.md` "Video playback duration" is the contract section for this feature; UI changes to
  the card must keep the null-means-unknown behavior.
