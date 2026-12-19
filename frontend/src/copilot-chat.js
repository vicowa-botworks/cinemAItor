// Persistence for the Model Copilot's live conversation (issue #208).
//
// The copilot chat lives only inside the <model-manager> component's memory:
// hash routing destroys the element when the user leaves the Models page and
// recreates it on return, so the conversation used to vanish on every tab
// switch and on reload. This module keeps a working copy of the live turns
// and the server-side conversation id in localStorage, keyed per user, so a
// navigation or a reload restores the conversation exactly as it was.
//
// The server-side conversation log (llm_conversations / llm_messages, see
// docs/llm.md) stays the durable, uncapped record — this store is the UI's
// convenience copy: a quota failure or a malformed record degrades to the
// pre-fix behavior (an empty chat) instead of crashing the Models page.

const KEY_PREFIX = "cinemaitor:copilot:chat:";

/** The localStorage key holding one user's saved copilot conversation. */
export function chatKey(userId) {
  return `${KEY_PREFIX}${userId}`;
}

function isTurn(turn) {
  return Boolean(
    turn &&
      typeof turn === "object" &&
      (turn.role === "user" || turn.role === "assistant") &&
      typeof turn.content === "string",
  );
}

/**
 * Load the saved copilot conversation for a user, or null when there is none
 * / it is malformed / the user is unknown. Never throws.
 *
 * @param {Storage} storage localStorage-like object
 * @param {number|string|null|undefined} userId the user whose conversation to load
 * @returns {{conversationId: string, turns: Array<object>} | null}
 */
export function loadCopilotChat(storage, userId) {
  if (userId === null || userId === undefined || userId === "") return null;
  try {
    const raw = storage?.getItem(chatKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const conversationId = typeof parsed.conversationId === "string" && parsed.conversationId
      ? parsed.conversationId
      : null;
    const turns = Array.isArray(parsed.turns) ? parsed.turns.filter(isTurn) : [];
    if (!conversationId || turns.length === 0) return null;
    return { conversationId, turns };
  } catch {
    return null;
  }
}

/**
 * Persist the live copilot conversation for a user. Returns false when the
 * user is unknown or storage is unavailable (quota / privacy mode) — a failed
 * save only means the next navigation starts from an empty chat, which is the
 * pre-fix behavior. Never throws.
 *
 * @param {Storage} storage localStorage-like object
 * @param {number|string|null|undefined} userId the user the conversation belongs to
 * @param {string|null} conversationId the server-side conversation id
 * @param {Array<object>} turns the live chat turns
 * @returns {boolean} whether the record was written
 */
export function saveCopilotChat(storage, userId, conversationId, turns) {
  if (userId === null || userId === undefined || userId === "") return false;
  try {
    storage?.setItem(
      chatKey(userId),
      JSON.stringify({ conversationId, turns }),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Clear the saved copilot conversation for a user ("Clear conversation").
 * Never throws.
 */
export function clearCopilotChat(storage, userId) {
  if (userId === null || userId === undefined || userId === "") return;
  try {
    storage?.removeItem(chatKey(userId));
  } catch {
    // ignore
  }
}
