# issue-208 — Model Copilot conversation loss (persistence + resume)

## What this branch shipped

- D-0001: the live Model Copilot conversation persists to localStorage per user
  (`frontend/src/copilot-chat.js`, key `cinemaitor:copilot:chat:<userId>`) and is restored when
  `<model-manager>` is recreated by hash navigation or a reload; the conversation id is reused so
  the next turn appends to the same server-side log; "Clear conversation" drops the record.
- D-0002: the History view's "Resume conversation" button replays the viewer's own logged
  conversation as the live chat, reusing the conversation id; pending proposal cards re-sync once
  against the live proposal list.
- Docs: `docs/llm.md` conversation-logging section + the `ARCHITECTURE.md` History-view line;
  `DECISIONS.md` created with both entries.
- Not delivered: no backend change (the server log was already complete); no e2e spec for the
  copilot chat (the Playwright suite has no copilot coverage today — one would need an LLM stub like
  `e2e/model-refresh.spec.ts`); no cap or pruning on the localStorage record (a quota failure
  degrades to the pre-fix empty chat; the server log is the uncapped record).

## What is still owed

- Nothing blocking. Optional follow-ups a later unit may take:
  - an e2e spec covering tab-switch persistence and resume (stub the LLM endpoint like
    `e2e/model-refresh.spec.ts` does);
  - multi-slot history in localStorage if users ever need more than the live conversation kept
    offline (today the server log is the history, and D-0001 deliberately keeps a single per-user
    slot).

## Constraints a stranger would break

- The localStorage record shape `{conversationId, turns}` under `cinemaitor:copilot:chat:<userId>`
  is written by `frontend/src/copilot-chat.js` and read by the same module's `loadCopilotChat`;
  change both sides together, and keep malformed-record degradation (empty chat, never a throw) —
  the tests pin it.
- `_persistCopilotChat` stays guarded on `#copilotConversationId`: a record without an id can never
  resume into the same server-side conversation, so saving one would be dead weight.
- Resume is owner-only on purpose: `llm_messages` rows carry no per-message author (the
  conversation's `user_id` is its owner), so widening the button would mix authors under the owner's
  conversation id.
- The gate's fmt leg only passes in its tree-walk form (`deno fmt --check` from the repo root);
  explicit file paths apply the default 80-col width and falsely flag gate-clean files.
