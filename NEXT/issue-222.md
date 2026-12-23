# issue-222 — Reference packs Phase 4: Lighthouse demo pack + shipped docs

## What this branch shipped

- PR for issue #222 — the last phase of the refpacks chain (#218–#222):
  - `frontend/src/components/demo-content.js` — `DEMO_FILM.reference_pack`: the film's cast &
    locations as one role-tagged pack declaration (members map slug → role + script alias:
    `Eamonn`/character, `The Lighthouse`/location, `The Boat`/item; canonical role vocabulary
    mirrored from `backend/src/db/reference_packs.ts` so drift fails the test).
  - `frontend/src/components/demo-movie.js` — two new steps in the full-movie pipeline:
    - `movie-pack` (Assets stage): assembles the pack from the generated images via the refpacks API
      — creates a GLOBAL pack (no `project_id`, D-0008 decision 1) or reuses an existing one found
      by `unique_slug`, adds only genuinely missing members (idempotent by `asset_id`), and swallows
      403/409 as announce-and-skip per the preflight contract. Narration names the stable-label
      taxonomy (`<Character 1>`, `<Location 1>`) once.
    - `movie-pack-attach` (Scenes stage): attaches the pack to every scene via
      `PATCH /scenes/:id {reference_pack_ids}` (shots inherit server-side); safe no-op on re-runs.
    - `movie-clip-*` poll now reads the job's `reference_roles` and narrates the alias-keyed role
      map the attachment put on the job (D-0008 decision 3).
  - Tests: pack seeding structure + canonical roles + unique case-insensitive aliases
    (`demo-mode.test.js`); assemble/reuse/skip/attach/poll-narration + step-order +
    page-segmentation (`demo-movie.test.js`); resumed-run seed/doneIds skips the pack steps
    (`demo-mode.test.js`); `demo-movie-host.test.js` page map updated.
  - Docs: `docs/reference_packs.md` (shipped doc, quick-start-first), `ARCHITECTURE.md` tree entries
    (picker/manager/attach/select components + demo lines + LLM-assist manifest line),
    `PROJECT_STATE.md` shipped entry, `NEXT/refpacks-plan.md` pointer to the shipped doc.
- Decision: D-0038 (`DECISIONS/D-0038.md`) — the demo reference-pack design; effect commit carries
  the `Decision: D-0038` trailer.

## Recovery note (how this work got here)

- The tree held a local checkpoint `33ee95d` from a tick that died right after allocating the
  decision id; the real prior-unit work was quarantined at 15:06:54Z (supervisor log
  `supervisor quarantine unclaimed:222`) and restored from `refs/stash` per the
  quarantine-restoration convention — this unit continued from the restored diff rather than
  reimplementing.

## What this branch did not deliver

- `trail build` (issue item 4): no `trail` tool exists in this repo — no binary on the box, no
  `.trail/` directory, no AGENTS.md convention, no CI step. The issue's evidence section cites a
  trail graph that this repository does not have; treated as a stale premise, not a gap. The
  ARCHITECTURE/PROJECT_STATE/docs updates that item also named are all present.

## Verification evidence

- Gate (final tree, after every file incl. this page and D-0038):
  `deno task lint && deno task check && deno fmt --check && deno task test` — lint 197 backend
  files + frontend ESLint clean, check backend+frontend clean, fmt 432 files clean, backend 130
  passed (956 steps) / frontend 99 passed (623 steps), 0 failed; frontend parse check
  (`node --input-type=module --check`, 112 files) clean.
- Unit tests: demo-mode / demo-movie / demo-movie-host suites pass (frontend gate).
- Live probe (2026-12-23, throwaway backend on :8299, mock models, real frontend `ApiClient` code
  path — scratch `/tmp/plock-unclaimed-222-RD2i2y/probe/probe.ts`): 21/21 checks — three t2i assets
  with active versions; global pack created (project_id null) with 3 role/alias items; unfiltered
  `listReferencePacks()` finds it on re-run and adds 0 items (idempotency);
  `updateScene {reference_pack_ids}` persists and reads back; `generateScene` job succeeds carrying
  `reference_roles` with alias keys (`Eamonn → character`, `The Lighthouse → location`) and the
  pack's image inputs.

## Constraints a stranger would break

- The pack step must keep creating the pack WITHOUT `project_id`: a project-scoped pack would die
  with the demo project and break the cross-account re-run reuse the step narrates (D-0008 decision
  1 — global packs are readable by any authenticated user).
- Idempotency keys on `asset_id`, not alias: aliases are per-pack labels, asset ids are the
  membership identity; re-running must never duplicate members.
- The attach step sends the whole `reference_pack_ids` array (replace semantics on the server) — a
  partial merge would silently drop previously attached packs.
- `movie-pack` sits in the Assets stage segment and `movie-pack-attach` in the Scenes segment;
  moving either breaks `movieDemoStepsForPage`'s contiguous-segment invariant (the guided cross-page
  demo hosts one contiguous stage run per page).
