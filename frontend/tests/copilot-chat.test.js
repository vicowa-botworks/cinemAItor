import { describe, it } from "jsr:@std/testing/bdd";
import { assertEquals } from "jsr:@std/assert";
import {
  chatKey,
  clearCopilotChat,
  loadCopilotChat,
  saveCopilotChat,
  turnsFromConversationLog,
} from "../src/copilot-chat.js";

/** Minimal in-memory Storage double. */
function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    _map: map,
  };
}

/** A storage whose writes always throw (quota exceeded / privacy mode). */
function throwingStorage() {
  return {
    getItem: () => null,
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
    removeItem: () => {},
  };
}

const TURNS = [
  { role: "user", content: "Which video models are installed?" },
  {
    role: "assistant",
    content: "Two are installed.",
    steps: [{ tool: "list_models", status: "ok", summary: "2 models" }],
    proposals: [],
  },
  { role: "user", content: "Install the second one", synthetic: true },
];

describe("chatKey", () => {
  it("namespaces the key per user", () => {
    assertEquals(chatKey(7), "cinemaitor:copilot:chat:7");
    assertEquals(chatKey("abc"), "cinemaitor:copilot:chat:abc");
  });
});

describe("saveCopilotChat / loadCopilotChat round trip", () => {
  it("restores the conversation id and the turns verbatim", () => {
    const storage = memoryStorage();
    assertEquals(saveCopilotChat(storage, 7, "conv-1", TURNS), true);
    assertEquals(loadCopilotChat(storage, 7), {
      conversationId: "conv-1",
      turns: TURNS,
    });
  });

  it("keeps each user's conversation separate", () => {
    const storage = memoryStorage();
    saveCopilotChat(storage, 1, "conv-a", [TURNS[0]]);
    saveCopilotChat(storage, 2, "conv-b", [TURNS[1]]);
    assertEquals(loadCopilotChat(storage, 1).conversationId, "conv-a");
    assertEquals(loadCopilotChat(storage, 2).conversationId, "conv-b");
    assertEquals(loadCopilotChat(storage, 3), null);
  });

  it("overwrites the previous record for the same user", () => {
    const storage = memoryStorage();
    saveCopilotChat(storage, 7, "conv-1", [TURNS[0]]);
    saveCopilotChat(storage, 7, "conv-2", [TURNS[0], TURNS[1]]);
    const loaded = loadCopilotChat(storage, 7);
    assertEquals(loaded.conversationId, "conv-2");
    assertEquals(loaded.turns.length, 2);
  });
});

describe("loadCopilotChat refusal cases", () => {
  it("returns null when nothing was saved", () => {
    assertEquals(loadCopilotChat(memoryStorage(), 7), null);
  });

  it("returns null for an unknown user instead of reading a shared key", () => {
    const storage = memoryStorage();
    saveCopilotChat(storage, 7, "conv-1", TURNS);
    assertEquals(loadCopilotChat(storage, null), null);
    assertEquals(loadCopilotChat(storage, undefined), null);
    assertEquals(loadCopilotChat(storage, ""), null);
  });

  it("refuses malformed records instead of crashing", () => {
    const storage = memoryStorage();
    for (
      const raw of [
        "not json",
        "null",
        "42",
        '"string"',
        "{}",
        JSON.stringify({ conversationId: "", turns: TURNS }),
        JSON.stringify({ conversationId: "conv-1", turns: "nope" }),
        JSON.stringify({ conversationId: "conv-1", turns: [] }),
        JSON.stringify({ conversationId: "conv-1", turns: [null, 5, {}] }),
      ]
    ) {
      storage.setItem(chatKey(7), raw);
      assertEquals(loadCopilotChat(storage, 7), null, `raw=${raw}`);
    }
  });

  it("drops invalid turns but keeps the valid ones", () => {
    const storage = memoryStorage();
    storage.setItem(
      chatKey(7),
      JSON.stringify({
        conversationId: "conv-1",
        turns: [TURNS[0], { role: "system", content: "x" }, null, TURNS[1]],
      }),
    );
    assertEquals(loadCopilotChat(storage, 7), {
      conversationId: "conv-1",
      turns: [TURNS[0], TURNS[1]],
    });
  });

  it("returns null when storage itself throws", () => {
    const storage = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {},
      removeItem: () => {},
    };
    assertEquals(loadCopilotChat(storage, 7), null);
  });
});

describe("saveCopilotChat failure modes", () => {
  it("returns false when the user is unknown", () => {
    const storage = memoryStorage();
    assertEquals(saveCopilotChat(storage, null, "conv-1", TURNS), false);
    assertEquals(saveCopilotChat(storage, undefined, "conv-1", TURNS), false);
    assertEquals(saveCopilotChat(storage, "", "conv-1", TURNS), false);
    assertEquals(storage._map.size, 0);
  });

  it("returns false and does not throw when storage is full", () => {
    assertEquals(saveCopilotChat(throwingStorage(), 7, "conv-1", TURNS), false);
  });
});

describe("clearCopilotChat", () => {
  it("removes the user's record", () => {
    const storage = memoryStorage();
    saveCopilotChat(storage, 7, "conv-1", TURNS);
    clearCopilotChat(storage, 7);
    assertEquals(loadCopilotChat(storage, 7), null);
  });

  it("leaves other users' records alone", () => {
    const storage = memoryStorage();
    saveCopilotChat(storage, 1, "conv-a", [TURNS[0]]);
    saveCopilotChat(storage, 2, "conv-b", [TURNS[0]]);
    clearCopilotChat(storage, 1);
    assertEquals(loadCopilotChat(storage, 2).conversationId, "conv-b");
  });

  it("is a no-op for an unknown user and never throws", () => {
    clearCopilotChat(memoryStorage(), null);
    clearCopilotChat(throwingStorage(), 7);
  });
});

describe("turnsFromConversationLog", () => {
  it("maps user and assistant rows to live turns in order", () => {
    const steps = [{ tool: "list_models", status: "ok", summary: "2 models" }];
    const proposals = [{ id: "p1", tool: "install_model", status: "pending" }];
    const turns = turnsFromConversationLog([
      { role: "user", content: "Which models are installed?", synthetic: false },
      { role: "assistant", content: "Two are.", steps, proposals },
      { role: "user", content: "Install the second", synthetic: true },
    ]);
    assertEquals(turns, [
      { role: "user", content: "Which models are installed?", synthetic: false },
      { role: "assistant", content: "Two are.", steps, proposals },
      { role: "user", content: "Install the second", synthetic: true },
    ]);
  });

  it("drops event rows, non-object rows and rows without string content", () => {
    const turns = turnsFromConversationLog([
      null,
      "a string row",
      { role: "event", name: "approve", summary: "approved" },
      { role: "user" },
      { role: "assistant", content: 42 },
      { role: "assistant", content: "kept" },
    ]);
    assertEquals(turns, [
      { role: "assistant", content: "kept", steps: [], proposals: [] },
    ]);
  });

  it("defaults missing steps/proposals to empty arrays", () => {
    const turns = turnsFromConversationLog([
      { role: "assistant", content: "hello" },
    ]);
    assertEquals(turns, [
      { role: "assistant", content: "hello", steps: [], proposals: [] },
    ]);
  });

  it("returns [] for a non-array", () => {
    assertEquals(turnsFromConversationLog(undefined), []);
    assertEquals(turnsFromConversationLog(null), []);
    assertEquals(turnsFromConversationLog("nope"), []);
  });

  it("round-trips through the live turn shape", () => {
    // the mapped turns must survive saveCopilotChat/loadCopilotChat unchanged
    const storage = memoryStorage();
    const turns = turnsFromConversationLog([
      { role: "user", content: "hi", synthetic: false },
      { role: "assistant", content: "hey", steps: [], proposals: [] },
    ]);
    saveCopilotChat(storage, 7, "conv-9", turns);
    assertEquals(loadCopilotChat(storage, 7).turns, turns);
  });
});
