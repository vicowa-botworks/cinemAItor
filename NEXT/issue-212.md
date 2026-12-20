# issue-212 — auto-verify the copilot's approval dead ends

## What this branch shipped

- **D-0005** (`d5c8cbb`): two-stage dead-end detection in the copilot loop
  (`backend/src/services/llm_agent.ts`). A zero-proposal reply that ends a turn is checked against
  the cheap `CLAIM_PROPOSAL_PATTERNS` first; when it merely _mentions_ approval language, the broad
  `APPROVAL_LANGUAGE_PATTERN` gate decides whether to run one small tool-less LLM classification
  (`verifyApprovalClaim`, temperature 0). A verified dead end gets the existing one-shot in-loop
  nudge; verifier failures (no LLM configured, unreachable, unparseable answer) skip the nudge and
  leave the frontend button as the last net. The frontend `needsProposalNudge` phrase list widens 25
  → 59 so the `Request the proposal` button covers most approval-asking shapes.
- **D-0006** (`10967e3`): the copilot system prompt's approval rule now states the mechanism ("The
  proposal card IS the approval request — there is no separate 'ask for approval' step") and names
  the phrases that betray the dead end ("please approve", "ready for your approval", "should I
  proceed") without a tool call in the same turn.
- Tests: backend gate unit tests + verifier YES / NO / unparseable-answer integration tests over the
  fake OpenAI server (asserting the verifier call carries no tools and its own system prompt);
  frontend phrase tests. Gate green: backend 119 passed (866 steps), frontend 92 passed (583 steps),
  0 failed.

## What is still owed / not measured

- The verifier's YES/NO accuracy on real copilot replies is **not** measured against a live LLM —
  the tests script the classifier's answer. A live run could reveal the gate over- or under-fires;
  that is a tuning question for a follow-up, not a blocker for this fix.
- The frontend phrase list is lexical (the browser has no verifier), so it is deliberately narrower
  than the backend detector; a reply using phrasing outside all 59 phrases still reaches the user
  without the button. The backend in-loop nudge is the primary catch.

## Constraints a stranger would break

- The verifier call must stay **tool-less and temperature 0** — it is a classification, not an agent
  turn; giving it tools would let it try to create the proposal itself and re-enter the loop.
- `needsProposalNudge` is consulted only for **zero-proposal** turns; do not widen it to turns that
  carry proposal cards (the caption "asks for approval but created no proposal" would lie).
- The gate errs toward inclusion on purpose (a false positive costs one small classification call);
  do not tighten `APPROVAL_LANGUAGE_PATTERN` to chase precision without also tightening the
  verifier, or the dead end slips through again.

## Review response (2026-12-19)

- PR #215's single red check was Format Check on this very page: no trailing newline at EOF plus
  deno's markdown reflow of the list items. Fixed with the repo-root tree-walk `deno fmt` — the only
  form that honors deno.json's fmt config; explicit-path `deno fmt <file>` applies the default
  80-column width and diverges from it. Gate re-run green at the new head; no code changes were
  needed.
