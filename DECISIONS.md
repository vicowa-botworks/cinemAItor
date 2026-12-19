# Decisions

Product and design decisions for CinemAItor, one entry per decision, newest last. Each entry is
committed together with the change it decides, and the deciding commit carries the entry's id as its
`Decision:` trailer. Entries cite code by path and quoted text (line numbers drift across merges).

## D-0001 — Persist the live Model Copilot conversation in localStorage, keyed per user

**Question.** Issue #208 (first half): the Model Copilot chat is lost when the user switches to
another navigation tab and comes back, and on reload. The chat lives only in `<model-manager>`'s
memory — `this.copilot` plus the private `#copilotConversationId` — and hash routing destroys the
element when the user leaves `#/models` and recreates it on return (`app.js` `_renderView` swaps the
view element per route). How should the live conversation survive navigation?

**Options considered.**

1. Persist the live turns and the conversation id to localStorage on every settle point and restore
   them when the component connects; key the record per user id from `GET /auth/me`.
2. Server-side restore: on page load, fetch the most recently logged conversation and rebuild the
   chat from the server log.
3. Both.

**Chose.** Option 1.

**Why the tie-break selected it.** (6) The surrounding code already takes this option: the guided
movie demo persists its run across page navigation the same way —
`frontend/src/components/demo-movie-state.js` "persists the run's progress (done step ids + the
scratch object ids) in localStorage so a navigation or refresh resumes exactly where it left off" —
and the enhance prefs use the same Storage-like injection, so the pattern and its defensive shape
(malformed record degrades to "nothing saved", never throws) are established. (4) Fewest files: one
new pure module plus the component; no backend change, no migration. (5) Fully reversible with
`git revert`. Option 2 was rejected because it contradicts "Clear conversation" (the server log
would resurrect a cleared chat on the next visit), needs a "which conversation" rule that is wrong
for admins (the list endpoint shows everyone's conversations), and adds two fetches to every page
load.

**Detail.**

- Record: `{conversationId, turns}` under `cinemaitor:copilot:chat:<userId>` (new module
  `frontend/src/copilot-chat.js`). The user id comes from `GET /auth/me`, which the component
  already calls for `isAdmin`; when it is unknown (the call failed) nothing is saved or restored —
  refuse rather than mix conversations across accounts sharing a browser.
- Save points are settle points only: after each turn settles (success or error — the typed message
  survives a failed request so a reload does not eat it), after a proposal status update, and after
  a resumed conversation. Mid-turn state (the in-flight assistant placeholder, busy flags) is never
  saved; the server log still holds the finished turn.
- "Clear conversation" removes the record, so the next visit starts fresh instead of restoring what
  was cleared.
- No size cap: a quota failure degrades to the pre-fix behavior (an empty chat) via the try/catch in
  `saveCopilotChat`; deep history stays recoverable from the uncapped server log.
- Restoring reuses the stored conversation id, so the next turn appends to the same server-side
  conversation instead of forking the log.

Checkpoint: f560b87 (`chore(checkpoint): pre-D-0001 copilot conversation
persistence design`).

## D-0002 — Make the History view resumable: "Resume conversation" replays a logged conversation as the live chat

**Question.** Issue #208 (second half): "there is also no way of recovering a previous
conversation." The backend already logs every turn (`llm_conversations`/`llm_messages`;
`GET /api/v1/llm/conversations[/:id]`) and the History view opens any conversation — but read-only
(docs/llm.md: "Logs are never sent back to the LLM"). How should a past conversation be recoverable
as a continuing one?

**Options considered.**

1. "Resume conversation" in the History detail view: map the logged messages back into live turns
   (`user`/`assistant` rows; `event` rows dropped — the proposal cards carry their own status),
   reuse the conversation id so the next turn appends to the same server-side log, close the History
   view.
2. Auto-resume the newest conversation on load — rejected under D-0001: contradicts "Clear
   conversation" (the server log would resurrect a cleared chat) and needs a "which conversation"
   rule that is wrong for admins.
3. Export/import of logs — heavier, no existing endpoint support, and it does not make the
   conversation continuable in place.

**Chose.** Option 1.

**Why the tie-break selected it.** (6) It reuses the existing endpoints and the existing re-sync
path (`GET /llm/proposals` + `_setProposal`, already used to converge a dropped long-running
approval), so no backend change and no new data shape; (4) one button plus one pure mapping function
(`turnsFromConversationLog` in `frontend/src/copilot-chat.js`, unit-tested); (3) it refuses when the
log carries no resumable messages and confirms before replacing a non-empty live chat; (5)
`git revert`-able.

**Detail.**

- Owner-only: the button renders only when `detail.user_id` equals the viewer's id from
  `GET /auth/me`. `llm_messages` rows carry no per-message author (the conversation's `user_id` is
  its owner), so appending another user's turns under this id would mix authors in the log. Admins
  browsing others' logs keep the existing read-only + delete behaviour.
- The button is disabled while a turn is in flight — the in-flight response would otherwise land in
  the replaced turn list.
- Restoring or resuming re-syncs pending proposal cards once against the live proposal list:
  proposals live in server memory for 1 h, so stored states can be stale (approved elsewhere, or
  expired). Best-effort — on error the stored states stand, and a stale approve click still
  converges through the existing `_syncProposalError` path.
- Doc contract change: docs/llm.md's "Logs are never sent back to the LLM" becomes "not
  automatically — the only path back into a conversation is the user's explicit action", and the
  ARCHITECTURE.md History-view line is updated to match.

Checkpoint: a6d251a (`chore(checkpoint): pre-D-0002 copilot history resume
design`).
