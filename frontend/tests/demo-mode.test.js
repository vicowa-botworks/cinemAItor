import { describe, it } from "jsr:@std/testing/bdd";
import { assert, assertEquals, assertThrows } from "jsr:@std/assert";
import { parseScript } from "../src/script-parse.js";
import { DemoRun } from "../src/components/demo-engine.js";
import { buildMovieDemoSteps } from "../src/components/demo-movie.js";
import {
  DEMO_FILM,
  DEMO_TASKS,
  demoFilmSummary,
  demoPreflight,
} from "../src/components/demo-content.js";

// ---- demo-content -----------------------------------------------------------

describe("DEMO_FILM", () => {
  it("script text parses into exactly three scenes (fountain-lite)", () => {
    const { scenes, warnings } = parseScript(DEMO_FILM.script.text);
    assertEquals(
      warnings.length,
      0,
      `unexpected parse warnings: ${JSON.stringify(warnings)}`,
    );
    assertEquals(scenes.length, 3);
    assert(
      scenes[0].heading.toUpperCase().startsWith("EXT."),
      "first scene should be an EXT heading",
    );
    assertEquals(
      scenes[0].dialogue.length,
      0,
      "scene 1 is pure action (no dialogue)",
    );
    assertEquals(
      scenes[1].dialogue.length,
      2,
      "scene 2 carries the keeper's dialogue",
    );
    assertEquals(scenes[1].dialogue[0].name, "EAMONN");
    assert(
      scenes[2].action.includes("beached"),
      "scene 3 action mentions the beached boat",
    );
  });

  it("panel @reference tokens resolve to declared demo assets", () => {
    const declared = new Set(DEMO_FILM.assets.map((a) => a.slug));
    const tokens = new Set();
    for (const panel of DEMO_FILM.panels) {
      for (const match of panel.prompt.matchAll(/@(\w+)/g)) {
        tokens.add(match[1]);
      }
    }
    for (const token of tokens) {
      assert(
        declared.has(token),
        `panel prompt references undeclared asset @${token}`,
      );
    }
    assert(
      tokens.size > 0,
      "expected at least one @reference in panel prompts",
    );
  });

  it("assets, panels and shots all carry the fields the page steps need", () => {
    for (const asset of DEMO_FILM.assets) {
      assert(typeof asset.slug === "string" && asset.slug.length > 0);
      assert(
        typeof asset.display_name === "string" && asset.display_name.length > 0,
      );
      assert(typeof asset.prompt === "string" && asset.prompt.length > 0);
    }
    for (const panel of DEMO_FILM.panels) {
      assert(typeof panel.name === "string" && panel.name.length > 0);
      assert(Number.isInteger(panel.scene_index) && panel.scene_index >= 1);
      assert(typeof panel.prompt === "string" && panel.prompt.length > 0);
    }
    for (const shot of DEMO_FILM.shots) {
      assert(Number.isInteger(shot.scene_index) && shot.scene_index >= 1);
      assert(typeof shot.name === "string" && shot.name.length > 0);
      assert(typeof shot.prompt === "string" && shot.prompt.length > 0);
    }
    assertEquals(
      DEMO_FILM.scenes.length,
      3,
      "one film scene per script scene",
    );
    for (const scene of DEMO_FILM.scenes) {
      assert(typeof scene.name === "string" && scene.name.length > 0);
      assert(
        typeof scene.description === "string" && scene.description.length > 0,
      );
      assert(
        Number.isInteger(scene.target_duration) && scene.target_duration > 0,
      );
      assert(typeof scene.prompt === "string" && scene.prompt.length > 0);
    }
    assertEquals(DEMO_FILM.panels.map((p) => p.scene_index).sort(), [
      1,
      1,
      2,
      3,
    ]);
    assertEquals(DEMO_FILM.shots.map((s) => s.scene_index).sort(), [1, 2, 3]);
    assert(
      typeof DEMO_FILM.music.prompt === "string" &&
        DEMO_FILM.music.prompt.length > 0,
    );
  });

  it("the reference pack carries the film's cast and locations with canonical roles", () => {
    const pack = DEMO_FILM.reference_pack;
    assert(typeof pack === "object" && pack !== null);
    // Same slug rules as assets and packs (the backend SLUG_RE).
    assert(/^[a-z0-9][a-z0-9_]{0,63}$/.test(pack.unique_slug));
    assert(typeof pack.display_name === "string" && pack.display_name.length > 0);
    // The canonical REFERENCE_ROLES vocabulary
    // (backend/src/db/reference_packs.ts), mirrored here so a drift fails
    // this test instead of the demo at run time.
    const ROLES = [
      "subject",
      "character",
      "item",
      "outfit",
      "location",
      "style",
      "reference",
      "motion",
      "video",
      "audio",
    ];
    const slugs = new Set(DEMO_FILM.assets.map((a) => a.slug));
    const aliases = new Set();
    const roles = new Set();
    for (const m of pack.members) {
      assert(slugs.has(m.slug), `member "${m.slug}" is a film asset`);
      assert(ROLES.includes(m.role), `role "${m.role}" is canonical`);
      assert(typeof m.alias === "string" && m.alias.length > 0);
      // Aliases are unique per pack, case-insensitive (D-0008 decision 6).
      const key = m.alias.toLowerCase();
      assert(!aliases.has(key), `alias "${m.alias}" is unique in the pack`);
      aliases.add(key);
      roles.add(m.role);
    }
    // The pack's shape: cast with a character role, locations with a
    // location role.
    assert(roles.has("character"), "the pack carries the cast");
    assert(roles.has("location"), "the pack carries the locations");
  });
});

// ---- demoPreflight ----------------------------------------------------------

function fakePreflight({ modelsByTask, llmStatus, listError } = {}) {
  return {
    listModels: async (params = {}) => {
      if (listError) throw listError;
      return modelsByTask[params.task_type] ?? [];
    },
    getLlmStatus: async () => {
      if (llmStatus instanceof Error) throw llmStatus;
      return llmStatus ?? { configured: true };
    },
  };
}

describe("demoPreflight", () => {
  it("reports ok when every part has a model", async () => {
    const api = fakePreflight({
      modelsByTask: {
        text_to_image: [{ id: "t2i" }],
        image_to_video: [{ id: "i2v" }],
        text_to_video: [{ id: "t2v" }],
        music: [{ id: "music" }],
      },
    });
    const rep = await demoPreflight(api);
    assertEquals(rep.ok, true);
    assertEquals(rep.llm_configured, true);
    assertEquals(rep.tasks.length, DEMO_TASKS.length);
    for (const row of rep.tasks) {
      assertEquals(row.ok, true);
      assertEquals(row.error, null);
      assert(
        typeof row.model_id === "string",
        `model_id expected for ${row.key}`,
      );
    }
  });

  it("skips the i2v clips variant when only the t2v fallback has a model", async () => {
    const api = fakePreflight({
      modelsByTask: {
        text_to_image: [{ id: "t2i" }],
        image_to_video: [],
        text_to_video: [{ id: "t2v" }],
        music: [{ id: "music" }],
      },
    });
    const rep = await demoPreflight(api);
    assertEquals(rep.ok, true);
    const clips = rep.tasks.find((t) => t.key === "clips");
    const clipsText = rep.tasks.find((t) => t.key === "clips_text");
    assertEquals(clips.ok, false, "no i2v model: the i2v variant is skipped");
    assertEquals(clipsText.ok, true, "the t2v fallback covers the clips");
  });

  it("reports not-ok when a required part has no model", async () => {
    const api = fakePreflight({
      modelsByTask: {
        text_to_image: [{ id: "t2i" }],
        image_to_video: [{ id: "i2v" }],
        text_to_video: [],
        music: [],
      },
    });
    const rep = await demoPreflight(api);
    assertEquals(rep.ok, false);
    const music = rep.tasks.find((t) => t.key === "music");
    assertEquals(music.ok, false);
    assertEquals(music.model_id, null);
  });

  it("treats LLM status as optional — a missing LLM never gates the demo", async () => {
    const api = fakePreflight({
      modelsByTask: {
        text_to_image: [{ id: "t2i" }],
        image_to_video: [{ id: "i2v" }],
        text_to_video: [],
        music: [{ id: "music" }],
      },
      llmStatus: new Error("no llm"),
    });
    const rep = await demoPreflight(api);
    assertEquals(rep.ok, true);
    assertEquals(rep.llm_configured, false);
  });

  it("surfaces a listModels failure on the affected task row", async () => {
    const api = fakePreflight({ listError: new Error("boom") });
    const rep = await demoPreflight(api);
    assertEquals(rep.ok, false);
    for (const row of rep.tasks) {
      assertEquals(row.ok, false);
      assertEquals(row.error, "boom");
    }
  });
});

describe("demoFilmSummary", () => {
  it("tallies the film in one line", () => {
    const line = demoFilmSummary();
    assert(line.includes("3 image assets"));
    assert(line.includes("4 storyboard panels"));
    assert(line.includes("3 scene clips"));
    assert(line.includes("1 music score"));
    assert(line.includes("1 timeline render"));
  });
});

// ---- demo-engine ------------------------------------------------------------

describe("DemoRun", () => {
  const nowait = async () => {};
  const tick = () => new Promise((r) => setTimeout(r, 0));

  function makeStep(overrides = {}) {
    return {
      id: overrides.id ?? "step",
      title: overrides.title ?? "Step",
      stage: overrides.stage,
      prepare: overrides.prepare ?? (async () => {}),
      execute: overrides.execute ?? (async () => null),
      poll: overrides.poll,
      ...overrides,
    };
  }

  it("rejects empty or invalid step lists", () => {
    assertThrows(() => new DemoRun({ steps: [] }), Error, "empty");
    assertThrows(
      () => new DemoRun({ steps: [{ title: "no id" }] }),
      Error,
      "id",
    );
    assertThrows(
      () =>
        new DemoRun({
          steps: [{ id: "a", title: "A" }, { id: "a", title: "A2" }],
        }),
      Error,
      "duplicate",
    );
  });

  it("auto mode runs every step start to finish and reports per-step results", async () => {
    const events = [];
    const executed = [];
    const run = new DemoRun({
      steps: [
        makeStep({
          id: "a",
          title: "A",
          execute: async () => {
            executed.push("a");
            return { kind: "asset", asset_id: "a1" };
          },
        }),
        makeStep({
          id: "b",
          title: "B",
          execute: async () => {
            executed.push("b");
            return { kind: "jobs", job_ids: ["j1"] };
          },
          poll: async (ctx, work) => {
            assertEquals(work, { kind: "jobs", job_ids: ["j1"] });
            return { done: true, progress: 100, note: "finished" };
          },
        }),
      ],
      mode: "auto",
      dwellMs: 0,
      pollMs: 0,
      sleep: nowait,
      onEvent: (e) => events.push(e.type),
    });

    await run.start();

    assertEquals(executed, ["a", "b"]);
    assertEquals(run.results, {
      a: { kind: "asset", asset_id: "a1" },
      b: { kind: "jobs", job_ids: ["j1"] },
    });
    assertEquals(run.states.map((s) => s.status), ["done", "done"]);
    assertEquals(events, [
      "start",
      "step-start",
      "step-ready",
      "step-running",
      "step-done",
      "step-start",
      "step-ready",
      "step-running",
      "step-progress",
      "step-done",
      "done",
    ]);
    // start() once finished is a no-op.
    await run.start();
    assertEquals(executed, ["a", "b"]);
  });

  it("seed.doneIds marks those steps done and skips them on start", async () => {
    const executed = [];
    const run = new DemoRun({
      steps: [
        makeStep({
          id: "a",
          title: "A",
          execute: async () => {
            executed.push("a");
            return { kind: "asset", asset_id: "a1" };
          },
        }),
        makeStep({
          id: "b",
          title: "B",
          execute: async () => {
            executed.push("b");
            return { kind: "asset", asset_id: "b1" };
          },
        }),
      ],
      mode: "auto",
      dwellMs: 0,
      pollMs: 0,
      sleep: nowait,
      seed: { doneIds: ["a"] },
    });

    await run.start();

    assertEquals(executed, ["b"], "the seeded step must not execute");
    assertEquals(run.states[0].status, "done");
    assertEquals(run.states[1].status, "done");
    assertEquals(run.results, { b: { kind: "asset", asset_id: "b1" } });
  });

  it("seed.doneIds covering every step finishes immediately without executing", async () => {
    const executed = [];
    const run = new DemoRun({
      steps: [
        makeStep({
          id: "a",
          title: "A",
          execute: async () => {
            executed.push("a");
            return { kind: "asset", asset_id: "a1" };
          },
        }),
        makeStep({
          id: "b",
          title: "B",
          execute: async () => ({ kind: "none" }),
        }),
      ],
      mode: "auto",
      dwellMs: 0,
      pollMs: 0,
      sleep: nowait,
      seed: { doneIds: ["a", "b"] },
    });

    await run.start();

    assertEquals(executed, [], "nothing may execute when every step is seeded");
    assertEquals(run.finished, true);
    assertEquals(run.states.map((s) => s.status), ["done", "done"]);
  });

  it("a resumed movie run skips the pack steps with the new ids present", async () => {
    // The pack steps are part of the real pipeline now; a stored run that
    // already completed them must resume past them (the seed/doneIds
    // contract the guided movie relies on across page navigations).
    const steps = buildMovieDemoSteps({}, {
      ok: true,
      llm_configured: true,
      tasks: [],
    });
    const packIds = steps.map((s) => s.id).filter((id) => id.startsWith("movie-pack"));
    assertEquals(packIds, ["movie-pack", "movie-pack-attach"]);
    // Everything but the final no-op step is seeded done.
    const doneIds = steps.map((s) => s.id).filter((id) => id !== "movie-done");
    const run = new DemoRun({
      steps,
      mode: "auto",
      dwellMs: 0,
      pollMs: 0,
      sleep: nowait,
      ctx: { api: {}, host: {}, scratch: {} },
      seed: { doneIds },
    });
    await run.start();
    for (const id of packIds) {
      const state = run.states.find((s) => s.id === id);
      assertEquals(state.status, "done", `${id} is resumed as done`);
      assertEquals(state.note, "Resumed — already completed");
    }
    assertEquals(run.finished, true);
    // Only the unseeded step executed — the pack steps created nothing.
    assertEquals(Object.keys(run.results), ["movie-done"]);
  });

  it("stops the run when a poll reports a failure, keeping later steps pending", async () => {
    const events = [];
    let polls = 0;
    const run = new DemoRun({
      steps: [
        makeStep({
          id: "bad",
          title: "Bad",
          execute: async () => ({ kind: "jobs", job_ids: ["j"] }),
          poll: async () => {
            polls += 1;
            return polls < 2
              ? { done: false, progress: 50 }
              : { done: false, failed: true, error: "out of VRAM" };
          },
        }),
        makeStep({
          id: "never",
          title: "Never",
          execute: async () => ({ kind: "asset", asset_id: "n" }),
        }),
      ],
      mode: "auto",
      dwellMs: 0,
      pollMs: 0,
      sleep: nowait,
      onEvent: (e) => events.push(e.type),
    });

    await run.start();

    assertEquals(polls, 2);
    assertEquals(run.failed, true);
    assertEquals(run.error, "out of VRAM");
    assertEquals(run.results, {});
    assertEquals(run.states[0].status, "failed");
    assertEquals(run.states[1].status, "pending");
    assert(events.includes("failed"), "expected a failed event");
  });

  it("stop() ends a running poll loop and reports what completed", async () => {
    let polls = 0;
    const gates = [];
    const sleep = () => new Promise((r) => gates.push(r));
    const run = new DemoRun({
      steps: [
        makeStep({
          id: "long",
          title: "Long",
          execute: async () => ({ kind: "jobs", job_ids: ["j"] }),
          poll: async () => {
            polls += 1;
            return { done: false, progress: 10 };
          },
        }),
        makeStep({
          id: "after",
          title: "After",
          execute: async () => ({ kind: "asset", asset_id: "a" }),
        }),
      ],
      mode: "auto",
      dwellMs: 0,
      pollMs: 0,
      sleep,
    });

    const started = run.start();
    await tick(); // parked in the dwell gate
    assert(gates.length === 1, "expected to be parked in the dwell gate");
    gates.shift()(); // dwell -> execute -> poll #1 -> parked in the poll gate
    await tick();
    assertEquals(polls, 1);
    run.stop();
    gates.shift()(); // the loop's next iteration notices _stopped
    await started;

    assertEquals(run.results, {});
    assertEquals(
      run.states[0].status,
      "running",
      "the interrupted step keeps its running state",
    );
    assertEquals(run.states[1].status, "pending");
  });

  it("skip() in auto mode skips the current step's execute and continues", async () => {
    const executed = [];
    let release;
    let sleepCalls = 0;
    const sleep = async () => {
      sleepCalls += 1;
      if (sleepCalls > 1) return; // only gate the first dwell (step a's)
      await new Promise((r) => (release = r));
    };
    const run = new DemoRun({
      steps: [
        makeStep({
          id: "a",
          title: "A",
          execute: async () => {
            executed.push("a");
            return { kind: "asset", asset_id: "a1" };
          },
        }),
        makeStep({
          id: "b",
          title: "B",
          execute: async () => {
            executed.push("b");
            return { kind: "asset", asset_id: "b1" };
          },
        }),
      ],
      mode: "auto",
      dwellMs: 0,
      pollMs: 0,
      sleep,
    });

    const started = run.start();
    await tick(); // now parked in a's dwell gate
    assertEquals(executed, []);
    await run.skip();
    assertEquals(run.states[0].status, "skipped");
    release(); // the loop then skips a and runs b
    await started;

    assertEquals(executed, ["b"]);
    assertEquals(run.results, { b: { kind: "asset", asset_id: "b1" } });
  });

  it("guided mode pauses at each prepared step until continue() runs it", async () => {
    const events = [];
    const executed = [];
    const run = new DemoRun({
      steps: [
        makeStep({
          id: "a",
          title: "A",
          execute: async () => {
            executed.push("a");
            return { kind: "asset", asset_id: "a1" };
          },
        }),
        makeStep({
          id: "b",
          title: "B",
          execute: async () => {
            executed.push("b");
            return { kind: "asset", asset_id: "b1" };
          },
        }),
      ],
      mode: "guided",
      dwellMs: 0,
      pollMs: 0,
      sleep: nowait,
      onEvent: (e) => events.push(e.type),
    });

    await run.start();
    assertEquals(run.states[0].status, "ready");
    assertEquals(run.paused, true);
    assertEquals(executed, []);

    await run.continue();
    assertEquals(executed, ["a"]);
    assertEquals(run.states[0].status, "done");
    assertEquals(run.states[1].status, "ready");

    await run.continue();
    assertEquals(executed, ["a", "b"]);
    assertEquals(run.paused, false);
    assertEquals(events.at(-1), "done");
  });

  it("continue() does not re-prepare the step the user was editing", async () => {
    const preps = {};
    const run = new DemoRun({
      steps: [
        makeStep({
          id: "a",
          title: "A",
          prepare: async () => {
            preps.a = (preps.a ?? 0) + 1;
          },
          execute: async () => ({ kind: "asset", asset_id: "a1" }),
        }),
        makeStep({
          id: "b",
          title: "B",
          prepare: async () => {
            preps.b = (preps.b ?? 0) + 1;
          },
          execute: async () => ({ kind: "asset", asset_id: "b1" }),
        }),
      ],
      mode: "guided",
      dwellMs: 0,
      pollMs: 0,
      sleep: nowait,
    });

    await run.start();
    assertEquals(preps.a, 1);
    await run.continue();
    assertEquals(
      preps.a,
      1,
      "step a must not be prepared again when the user continues",
    );
    assertEquals(preps.b, 1);
    await run.continue();
    assertEquals(preps.a, 1);
    assertEquals(preps.b, 1);
  });

  it("guided mode: skip() advances without executing the prepared step", async () => {
    const executed = [];
    const run = new DemoRun({
      steps: [
        makeStep({
          id: "a",
          title: "A",
          execute: async () => {
            executed.push("a");
            return { kind: "asset", asset_id: "a1" };
          },
        }),
        makeStep({
          id: "b",
          title: "B",
          execute: async () => {
            executed.push("b");
            return { kind: "asset", asset_id: "b1" };
          },
        }),
      ],
      mode: "guided",
      dwellMs: 0,
      pollMs: 0,
      sleep: nowait,
    });

    await run.start();
    await run.skip();
    assertEquals(executed, []);
    assertEquals(run.states[0].status, "skipped");
    assertEquals(run.states[1].status, "ready");
    await run.skip();
    assertEquals(executed, []);
    assertEquals(run.results, {});
    // The run finished by skipping everything — continue() is now a no-op.
    await run.continue();
    assertEquals(executed, []);
  });

  it("exposes per-step state rows (status, progress, note, stage) while polling", async () => {
    let polls = 0;
    const gates = [];
    const sleep = async () => {
      await new Promise((r) => gates.push(r));
    };
    const run = new DemoRun({
      steps: [
        makeStep({
          id: "job",
          title: "Job step",
          stage: "Assemble",
          execute: async () => ({ kind: "jobs", job_ids: ["j"] }),
          poll: async () => {
            polls += 1;
            return polls < 2
              ? { done: false, progress: 40, note: "concat" }
              : { done: true, progress: 100 };
          },
        }),
      ],
      mode: "auto",
      dwellMs: 0,
      pollMs: 0,
      sleep,
    });

    const started = run.start();
    await tick(); // parked in the dwell gate
    gates.shift()(); // dwell -> execute -> poll #1 -> parked in poll gate
    await tick();
    assertEquals(run.states[0].status, "running");
    assertEquals(run.states[0].progress, 40);
    assertEquals(run.states[0].note, "concat");
    assertEquals(run.states[0].stage, "Assemble");
    gates.shift()(); // poll #2 -> done
    await started;
    assertEquals(run.states[0].status, "done");
    assertEquals(run.states[0].progress, 100);
  });

  // ---- blocked-step parks (issue #246) --------------------------------------

  it("parks on a blocked work result and continue() re-runs the step (auto)", async () => {
    const events = [];
    let calls = 0;
    const run = new DemoRun({
      steps: [
        makeStep({
          id: "gen",
          title: "Generate",
          execute: async () => {
            calls += 1;
            return calls === 1
              ? { kind: "blocked", note: "Not enough free VRAM" }
              : { kind: "jobs", job_ids: ["j1"] };
          },
          poll: async () => ({ done: true, progress: 100 }),
        }),
      ],
      mode: "auto",
      dwellMs: 0,
      pollMs: 0,
      sleep: nowait,
      onEvent: (e) => events.push(e),
    });

    const started = run.start();
    for (let i = 0; i < 20 && !run.awaitingDecision; i += 1) await tick();
    assert(run.awaitingDecision, "the run parks on the blocked step");
    assertEquals(calls, 1);
    assertEquals(run.finished, false);
    // The park narrates the step's note, then pauses.
    const parkNote = events.find((e) => e.type === "step-progress");
    assert(parkNote && parkNote.note === "Not enough free VRAM");
    assert(
      events.some((e) => e.type === "pause"),
      "the park pauses the run for an explicit continue/skip/stop",
    );

    run.continue(); // settles the park -> execute re-runs and succeeds
    await started;
    assertEquals(calls, 2);
    assertEquals(run.awaitingDecision, false);
    assertEquals(run.finished, true);
    assertEquals(run.states[0].status, "done");
  });

  it("skip() settles a parked step as skipped and the run moves on", async () => {
    const executed = [];
    const run = new DemoRun({
      steps: [
        makeStep({
          id: "gen",
          execute: async () => ({ kind: "blocked", note: "n" }),
        }),
        makeStep({
          id: "next",
          execute: async () => {
            executed.push("next");
            return { kind: "none" };
          },
        }),
      ],
      mode: "auto",
      dwellMs: 0,
      pollMs: 0,
      sleep: nowait,
    });

    const started = run.start();
    for (let i = 0; i < 20 && !run.awaitingDecision; i += 1) await tick();
    assert(run.awaitingDecision);
    run.skip();
    await started;
    assertEquals(executed, ["next"]);
    assertEquals(run.states.map((s) => s.status), ["skipped", "done"]);
    assertEquals(run.finished, true);
  });

  it("stop() winds down a parked run", async () => {
    const run = new DemoRun({
      steps: [
        makeStep({
          id: "gen",
          execute: async () => ({ kind: "blocked", note: "n" }),
        }),
        makeStep({ id: "after", execute: async () => ({ kind: "none" }) }),
      ],
      mode: "auto",
      dwellMs: 0,
      pollMs: 0,
      sleep: nowait,
    });

    const started = run.start();
    for (let i = 0; i < 20 && !run.awaitingDecision; i += 1) await tick();
    run.stop();
    await started;
    assertEquals(run.finished, true);
    assertEquals(run.stopped, true);
    assertEquals(
      run.states[0].status,
      "running",
      "the interrupted step keeps its running state (same as a stopped poll)",
    );
    assertEquals(run.states[1].status, "pending");
  });

  it("a skipped work result settles the step without polling", async () => {
    let polls = 0;
    const events = [];
    const run = new DemoRun({
      steps: [
        makeStep({
          id: "gen",
          execute: async () => ({
            kind: "skipped",
            note: "cancelled at the VRAM dialog",
          }),
          poll: async () => {
            polls += 1;
            return { done: true };
          },
        }),
        makeStep({ id: "after", execute: async () => ({ kind: "none" }) }),
      ],
      mode: "auto",
      dwellMs: 0,
      pollMs: 0,
      sleep: nowait,
      onEvent: (e) => events.push(e.type),
    });

    await run.start();
    assertEquals(polls, 0, "a skipped step never polls");
    assertEquals(run.states.map((s) => s.status), ["skipped", "done"]);
    assertEquals(run.states[0].note, "cancelled at the VRAM dialog");
    assert(events.includes("step-skipped"));
  });

  it("guided: a blocked execute parks the run; continue() retries it", async () => {
    let calls = 0;
    const run = new DemoRun({
      steps: [
        makeStep({
          id: "gen",
          execute: async () => {
            calls += 1;
            return calls === 1 ? { kind: "blocked", note: "n" } : { kind: "asset", asset_id: "a1" };
          },
        }),
      ],
      mode: "guided",
      dwellMs: 0,
      pollMs: 0,
      sleep: nowait,
    });

    await run.start(); // prepares step 1 and pauses
    assertEquals(run.states[0].status, "ready");
    run.continue(); // starts the execute -> parks on the blocked result
    for (let i = 0; i < 20 && !run.awaitingDecision; i += 1) await tick();
    assert(run.awaitingDecision);
    assertEquals(calls, 1);
    assertEquals(run.states[0].status, "running");

    run.continue(); // settles the park -> execute re-runs and succeeds
    for (let i = 0; i < 20 && !run.finished; i += 1) await tick();
    assertEquals(calls, 2);
    assertEquals(run.states[0].status, "done");
    assertEquals(run.finished, true);
  });

  it("continue() is a no-op when nothing is paused", async () => {
    const executed = [];
    const run = new DemoRun({
      steps: [
        makeStep({
          id: "a",
          title: "A",
          execute: async () => {
            executed.push("a");
            return { kind: "asset", asset_id: "a1" };
          },
        }),
        makeStep({
          id: "b",
          title: "B",
          execute: async () => {
            executed.push("b");
            return { kind: "asset", asset_id: "b1" };
          },
        }),
      ],
      mode: "auto",
      dwellMs: 0,
      pollMs: 0,
      sleep: nowait,
    });
    // In auto mode nothing is ever "ready", so continue() must not run anything.
    await run.start();
    assertEquals(executed, ["a", "b"]);
    await run.continue();
    assertEquals(executed, ["a", "b"]);
  });

  it("stopped is false until stop(), which settles a not-yet-started run", () => {
    const run = new DemoRun({
      steps: [makeStep({ id: "a", title: "A" })],
      mode: "auto",
      dwellMs: 0,
    });
    assertEquals(run.stopped, false);
    run.stop();
    assertEquals(run.stopped, true);
    assertEquals(run.finished, true);
  });

  it("started is false before start and true once the run advances", async () => {
    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    const run = new DemoRun({
      steps: [
        makeStep({ id: "a", title: "A", prepare: () => gate }),
      ],
      mode: "auto",
      dwellMs: 0,
      pollMs: 0,
    });
    assertEquals(run.started, false);
    const started = run.start();
    await tick();
    await tick();
    assertEquals(run.started, true); // advanced into step 1, blocked in prepare
    release();
    await started;
    assertEquals(run.finished, true);
  });
});
