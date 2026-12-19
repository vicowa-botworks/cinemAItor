// Smoke test run persistence (issue #211): the copilot's readback store —
// record, newest-first listing, and the bounded per-model retention.
import { beforeEach, describe, it } from "@std/testing/bdd";
import { assertEquals } from "@std/assert";
import { freshMemoryDb } from "./helpers/http.ts";
import { createSmokeRun, listSmokeRuns, SMOKE_RUNS_KEEP_PER_MODEL } from "../src/db/smoke_runs.ts";

describe("smoke test run persistence", () => {
  beforeEach(() => {
    freshMemoryDb();
  });

  function run(modelId: string, status = "failed"): ReturnType<typeof createSmokeRun> {
    return createSmokeRun({
      model_id: modelId,
      status,
      exit_code: status === "failed" ? 3 : 0,
      duration_ms: 100,
      timeout_seconds: 60,
      output_written: false,
      error_tail: status === "failed" ? `err-${modelId}` : null,
      note: null,
    });
  }

  it("records a run and lists it newest first", () => {
    const first = run("m-1");
    const second = run("m-1", "ok");
    const runs = listSmokeRuns("m-1", 10);
    assertEquals(runs.length, 2);
    assertEquals(runs[0].id, second.id);
    assertEquals(runs[1].id, first.id);
    assertEquals(runs[0].status, "ok");
    assertEquals(runs[0].error_tail, null);
    assertEquals(runs[1].error_tail, "err-m-1");
    assertEquals(runs[1].exit_code, 3);
  });

  it("keeps only the newest runs per model", () => {
    const ids: string[] = [];
    for (let i = 0; i < SMOKE_RUNS_KEEP_PER_MODEL + 2; i++) {
      ids.push(run("m-2").id);
    }
    const runs = listSmokeRuns("m-2", 100);
    assertEquals(runs.length, SMOKE_RUNS_KEEP_PER_MODEL);
    // The two oldest rows were pruned; the rest survive newest-first.
    assertEquals(runs.map((r) => r.id), ids.slice(2).reverse());
  });

  it("scopes pruning to one model", () => {
    for (let i = 0; i < SMOKE_RUNS_KEEP_PER_MODEL + 1; i++) run("m-3");
    run("m-4");
    assertEquals(listSmokeRuns("m-3", 100).length, SMOKE_RUNS_KEEP_PER_MODEL);
    assertEquals(listSmokeRuns("m-4", 100).length, 1);
  });
});
