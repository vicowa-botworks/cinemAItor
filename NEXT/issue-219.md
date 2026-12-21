# issue-219 — Reference packs, phase 1b (frontend: role/alias chips, pack picker, pack manager, attach UI)

## What this branch shipped

- PR for issue #219 — head e7cc7c3 at push time; branch `issue-219` off `origin/main` @ 2616409 (PR
  #224, the #218 backend). Reviewer: requested at push time via `abox pr-request-review`
  (`kind=team_reviewers`, `name=workers`) — verified `requested_teams: [workers]` (id 19038850) via
  `abox pr-review-requests`.
- Delivered (issue #219, frontend only — the backend contract is #218, already merged):
  - **Pure module** `frontend/src/reference-packs.js` (work item 6): the single source for
    `MAX_REFERENCES` (15), the role vocabulary constant, `expandPackIntoSelection` (dedupe by asset
    id, first-wins — existing entries beat pack items, no cap enforcement), and
    `overflowWarning(count)` (warn-and-allow text). Unit-tested DOM-free in
    `frontend/tests/reference-packs.test.js` (dedupe, overflow threshold warn-not-truncate, role
    vocabulary).
  - **API client** `frontend/src/api.js`: reference-pack section — list/create/get/update/delete
    packs, add/remove/reorder items.
  - **Role chips + alias in the picker** (work item 1, D-0012): every selected reference carries an
    optional role dropdown (canonical vocabulary) + alias input; the `change` payload is now
    `[{ asset_id, version_number?, role?, alias? }]` and consumers forward it unchanged. The
    picker's client-side hard cap at 15 came out: warn-and-allow per D-0008 decision 5 (locked) — a
    persistent warning line above 15, never truncating, never disabling Generate.
  - **`reference-pack-picker`** (work item 2): lists the packs readable in the host scope
    (`?project=` → project + global, D-0008 decision 1) on the asset generate/edit surface; "Use"
    fetches the pack's items and expands them into the selection through the pure module (dedupe, no
    cap). Hosted by `asset-generate.js` with an over-cap warning line.
  - **Pack manager** (work item 3, D-0013): a "Reference packs" panel on the Assets page
    (`reference-pack-manager.js`, toggled from the toolbar beside Generate/Upload/New Asset): list
    every readable pack with a scope chip, create (name/slug/description/scope, pre-selected to the
    host project), edit, delete via confirm-dialog (danger), and per-pack item management — add with
    role + alias through the shared picker (the add refuses until every draft entry carries a role,
    the one local pre-validation; alias uniqueness stays server-enforced and the 409 surfaces
    inline, including inside the item section where the action happened), reorder (up/down via the
    neighbour's position), remove, and lazy blob-preview thumbnails per item (the picker's
    `_ensureThumb` precedent — image kinds only, cached Map, revoked on disconnect).
  - **Attach/detach on creative objects** (work item 4): `reference-pack-attach.js` — attached-pack
    chips with detach + an add-pack picker (project + global), hosted on scene detail, shot detail
    (per expanded shot) and storyboard panel detail. Saves go through the existing
    `reference_pack_ids` PATCH fields immediately; on failure the chips revert (the host's state is
    untouched). Shot inheritance display: a shot with no packs of its own shows the explicit
    inherited state ("runs inherit the scene's: @slug…", names resolved from a lazy pack-list load);
    a shot with its own packs shows only its own, with the attach label noting the override —
    mirroring the backend rule in `services/creative_generation.ts`.
  - **One-shot pack select** (work item 5, D-0014): the ticket named four surfaces, but measured
    only `asset-generate.js` hosts the picker — panel preview, scene/shot generate and the audio
    dialog have no selection UI. They get `reference-pack-select.js` instead: a one-shot pack choice
    riding the generate call as `pack_id` (accepted + server-expanded on all four routes since
    #218). Empty select = no `pack_id` key = today's request byte-for-byte. Wired into scene-detail
    (feeds single + batch), storyboard-detail (per panel) and audio-dialog (scene-detail now passes
    `projectId` so the select can scope; submit still prefers `scene_id`). Audio references stay
    video-kind-only (gating untouched).
  - **E2E** (ticket's "extension if cheap"): `e2e/tests/smoke.spec.ts` — boot list extended with the
    four new components; a new stub test (the `model-refresh.spec.ts` api-singleton pattern) renders
    the pack picker on the Generate panel and the manager panel on stubbed pack data.
- Decisions: D-0012 (warn-and-allow picker cap, effect commit 67be504), D-0013 (manager placement on
  the Assets page, effect commit 94270c8), D-0014 (one-shot `pack_id` select on picker-less
  surfaces, effect commit 0d6fc6e). D-0008 stays the governing design decision; none of its six
  sub-decisions were reopened.
- Work-item numbering note: the commit subjects of 67be504 ("work item 3") and bcb6ef9 ("work item
  5") carry the ticket's numbering shifted by the manager's placement; the mapping is picker chips =
  item 1, pack picker = item 2, manager = item 3, attach/detach = item 4, generation-surface
  coverage = item 5, pure module = item 6.
- Gate: `deno task lint && deno task check && deno fmt --check && deno task test` — lint 188 files
  clean, check backend+frontend clean, fmt 388 files clean, backend 123 passed (905 steps) / 0
  failed, frontend 96 passed (594 steps) / 0 failed. CI's 7 checks (incl. E2E Smoke, which runs the
  new stub test) gate the merge.

## Review response (2026-12-21 — two CHANGES_REQUESTED reviews at e7079d7)

Answered with ten commits `30d46e0..d966152` (branch head at time of writing); every review claim
was re-verified against live code before fixing. Full write-up in the PR comment
(`issuecomment-7917244502`).

- Role vocabulary fixed to the backend contract (`30d46e0`): `REFERENCE_ROLES` now mirrors
  `normalizeReferenceRole` verbatim
  (`subject, character, item, outfit, location, style, reference,
  motion, video, audio`); the unit
  test's vocabulary assertion and its fixtures moved with it. No decision entry — mandated by the
  ticket's work item 1.
- **D-0015** (`d99afde`): reorder reloads the pack detail through `_loadDetail` — the reorder PATCH
  returns bare rows without the asset join, and assigning them stripped every open item row of its
  thumbnail, slug and display name. API contract untouched.
- **D-0016** (`31890ca`): a chip whose pack id is missing from a settled readable list renders as a
  detachable "unavailable" chip; detaching clears every unavailable id in one packs-change event —
  the only guaranteed exit, since `validatePackAttachments` 404s the whole id list while any stale
  id remains. Manager delete confirmation warns about attached objects. Backend cleanup-on-delete
  filed as follow-up **#226**.
- **D-0017** (`5a9df32`): a failed `_addItems` batch intersects the draft with the refreshed pack
  detail, so a retry re-POSTs only what failed or never landed; a failed refresh keeps the draft.
- **D-0018** (`bba7de1`): the picker alias is documented as deliberate #220 forward-compat at the
  input site and at `parseReferenceInputs`' discard point. No behaviour change.
- `d966152` (style): the review fixes' per-file `deno fmt` runs formatted at the default width 80
  instead of the repo's `lineWidth: 100`; repaired with the bare root-level fmt (the command CI's
  Format Check mirrors) and `asset_generation.ts` restored to base plus its single comment.
- Gate re-run green at `d966152`: lint + check + fmt clean (393 files), backend 123 passed (905
  steps), frontend 96 passed (594 steps), 0 failed.
- State at time of writing: pushed via the broker (audit `29487ff6b30d`, read-back `d966152` ==
  local HEAD), review response posted as a PR comment and read back, both reviews still
  `CHANGES_REQUESTED` at `e7079d7` pending re-review — re-asking is the supervisor's path, not the
  unit's. Merge stays with the supervisor.

## What this branch did not deliver / what is still owed

- Label-manifest compilation + LLM assist integration (#220); derived-media cache, bundle
  snapshot/bulk-apply, continuity pack-coverage findings (#221); demo pack + shipped docs (#222 —
  when that lands, `NEXT/refpacks-plan.md` becomes `docs/reference_packs.md` + an ARCHITECTURE.md
  tree update).
- No server-side prompt-text rewriting (D-0008 decision 4) — the prompt input stays raw; pack
  expansion only touches the reference selection.
- The picker-less surfaces carry packs as one-shot selects, not pickers (D-0014): if a later ticket
  wants full selection on those surfaces, that is new scope, not a gap here.

## Constraints a stranger would break

- The reference cap is warn-and-allow everywhere (D-0012): no client component may re-introduce a
  hard block at `MAX_REFERENCES`; the warning text comes from `overflowWarning()` in
  `frontend/src/reference-packs.js`, the only source of the constant.
- Pack expansion dedupes client-side by asset id, first-wins (existing entries beat pack items), and
  never truncates; the server dedupe in #218 remains the authority.
- `pack_id` and `references` are the two intake paths and they stay separate: `references` is
  client-composed (role/alias per entry), `pack_id` is server-expanded. Do not merge them into a
  client-side expansion on the picker-less surfaces — that would duplicate the server rule and break
  the byte-for-byte empty-state contract.
- Attachment validation stays centralized in the backend pack repository (`getPackItem`); the
  frontend attach UI sends ids and surfaces backend refusals — it must not grow its own validation
  beyond the role-required pre-check on manager item adds.
- Shot inheritance is display-only mirroring: the backend keys inheritance on the shot's own packs
  (never mixing); the UI note must not imply the scene's packs are attached to the shot.
- Frontend state that must survive navigation lives outside the component instance (hash routing
  destroys views); the pack UI keeps all state in server round-trips or the pure module.
