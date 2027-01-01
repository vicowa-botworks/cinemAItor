import { describe, it } from "jsr:@std/testing/bdd";
import { assert, assertEquals } from "jsr:@std/assert";
import { resetDemoData } from "../src/components/demo-reset.js";
import { DEMO_FILM } from "../src/components/demo-content.js";

const DEMO_NAME = DEMO_FILM.project.name;

/**
 * A mock API mirroring the backend response shapes resetDemoData relies on.
 *
 * Project rows carry `name` ONLY — that is the shape the real GET /projects
 * returns (backend rowToProject). The reset originally matched on a
 * `display_name` field that does not exist on projects, so it never found the
 * demo project; `makeApi` deliberately builds rows without any display_name
 * property so that bug can never come back silently.
 *
 * Every mutating call is recorded on `api.deleted` (in call order) so tests
 * can assert both membership and the delete order.
 */
function makeApi(state = {}) {
  const s = {
    projects: [],
    assets: [],
    jobs: [],
    timelines: [],
    scenes: [],
    storyboards: [],
    panelsByBoard: new Map(),
    fail: new Set(), // "deleteAsset:<id>" etc. — throw when hit
    ...state,
  };
  const deleted = [];
  const api = {
    deleted,
    async listProjects() {
      return s.projects;
    },
    async listAssets(filter = {}) {
      let rows = s.assets;
      if (filter.project_id) {
        rows = rows.filter((a) => a.project_id === filter.project_id);
      }
      if (filter.q) {
        // The backend's `q` is a LIKE search over slug, display name and
        // description; the substring form covers what resetDemoData relies on.
        rows = rows.filter(
          (a) =>
            (a.unique_slug ?? "").includes(filter.q) ||
            (a.display_name ?? "").includes(filter.q) ||
            (a.description ?? "").includes(filter.q),
        );
      }
      return rows;
    },
    async listJobs(filter = {}) {
      if (filter.project_id) {
        return s.jobs.filter((j) => j.project_id === filter.project_id);
      }
      return s.jobs;
    },
    async listTimelines(filter = {}) {
      if (filter.project_id) {
        return s.timelines.filter((t) => t.project_id === filter.project_id);
      }
      return s.timelines;
    },
    async deleteTimeline(id) {
      maybeFail(s, api, "deleteTimeline", id);
      deleted.push(["deleteTimeline", id]);
    },
    async listScenes(filter = {}) {
      if (filter.project_id) {
        return s.scenes.filter((sc) => sc.project_id === filter.project_id);
      }
      return s.scenes;
    },
    async deleteScene(id) {
      maybeFail(s, api, "deleteScene", id);
      deleted.push(["deleteScene", id]);
    },
    async listStoryboards(filter = {}) {
      if (filter.project_id) {
        return s.storyboards.filter((b) => b.project_id === filter.project_id);
      }
      return s.storyboards;
    },
    async listPanels(boardId) {
      return s.panelsByBoard.get(boardId) ?? [];
    },
    async deletePanel(boardId, panelId) {
      maybeFail(s, api, "deletePanel", `${boardId}/${panelId}`);
      deleted.push(["deletePanel", `${boardId}/${panelId}`]);
    },
    async deleteStoryboard(id) {
      maybeFail(s, api, "deleteStoryboard", id);
      deleted.push(["deleteStoryboard", id]);
    },
    async deleteAsset(id) {
      maybeFail(s, api, "deleteAsset", id);
      deleted.push(["deleteAsset", id]);
    },
    async deleteProject(id) {
      maybeFail(s, api, "deleteProject", id);
      deleted.push(["deleteProject", id]);
    },
  };
  return api;
}

function maybeFail(s, _api, method, id) {
  if (s.fail.has(`${method}:${id}`)) {
    throw new Error(`boom: ${method} ${id}`);
  }
}

/** The demo project exactly as the real API returns it: `name`, no display_name. */
function demoProjectRow(id = "proj-demo") {
  return { id, name: DEMO_NAME, status: "active" };
}

describe("resetDemoData", () => {
  it("finds the demo project by its name field (regression: display_name never matches)", async () => {
    const api = makeApi({ projects: [demoProjectRow()] });
    const result = await resetDemoData(api);
    assert(result.found, "project row with only `name` must be found");
    assertEquals(result.project_id, "proj-demo");
    assertEquals(api.deleted.at(-1), ["deleteProject", "proj-demo"]);
  });

  it("returns found:false and deletes nothing when no demo project exists", async () => {
    const api = makeApi({
      projects: [
        { id: "p1", name: "My real film" },
        { id: "p2", name: "The Lighthouse" }, // near-miss, not the demo name
      ],
    });
    const result = await resetDemoData(api);
    assertEquals(result.found, false);
    assertEquals(result.project_id, null);
    assertEquals(api.deleted.length, 0);
  });

  it("deletes project rows, global job assets, and the project itself, project last", async () => {
    const pid = "proj-demo";
    const api = makeApi({
      projects: [demoProjectRow(pid)],
      // Project-scoped asset (image) …
      assets: [
        { id: "asset-img", project_id: pid },
        // … and a GLOBAL asset (no project_id) that only the job reveals.
        { id: "asset-clip", project_id: null },
      ],
      // The global clip is reachable through the project's generation job.
      jobs: [
        { id: "job-1", project_id: pid, asset_id: "asset-clip" },
        { id: "job-2", project_id: pid, asset_id: "asset-clip" }, // dedupe
        { id: "job-3", project_id: pid, asset_id: null },
      ],
      timelines: [{ id: "tl-1", project_id: pid }],
      scenes: [{ id: "scene-1", project_id: pid }],
      storyboards: [{ id: "board-1", project_id: pid }],
      panelsByBoard: new Map([["board-1", [{ id: "panel-1" }]]]),
    });
    const result = await resetDemoData(api);
    assertEquals(result.found, true);
    assertEquals(result.deleted.assets, 2); // project-scoped + global, deduped
    assertEquals(result.deleted.timelines, 1);
    assertEquals(result.deleted.scenes, 1);
    assertEquals(result.deleted.storyboards, 1);
    assertEquals(result.deleted.panels, 1);
    assertEquals(result.deleted.project, true);
    assertEquals(result.errors, []);

    // The project must be the LAST delete — everything referencing it goes first.
    assertEquals(api.deleted.at(-1), ["deleteProject", pid]);
    // The duplicated job asset_id is deleted exactly once.
    const assetDeletes = api.deleted.filter((d) => d[0] === "deleteAsset");
    assertEquals(assetDeletes.length, 2);
    assertEquals(assetDeletes.map((d) => d[1]).sort(), [
      "asset-clip",
      "asset-img",
    ]);
    // Panels go before their storyboard.
    const panelIdx = api.deleted.findIndex((d) => d[0] === "deletePanel");
    const boardIdx = api.deleted.findIndex((d) => d[0] === "deleteStoryboard");
    assert(panelIdx >= 0 && boardIdx > panelIdx);
  });

  it("does not touch assets or jobs of other projects", async () => {
    const api = makeApi({
      projects: [demoProjectRow("proj-demo")],
      assets: [
        { id: "asset-mine", project_id: "proj-demo" },
        { id: "asset-other", project_id: "proj-other" },
      ],
      jobs: [
        { id: "job-mine", project_id: "proj-demo", asset_id: "asset-from-job" },
        {
          id: "job-other",
          project_id: "proj-other",
          asset_id: "asset-other-job",
        },
      ],
    });
    await resetDemoData(api);
    const deletedIds = api.deleted
      .filter((d) => d[0] === "deleteAsset")
      .map((d) => d[1]);
    assert(!deletedIds.includes("asset-other"));
    assert(!deletedIds.includes("asset-other-job"));
    assert(deletedIds.includes("asset-mine"));
    assert(deletedIds.includes("asset-from-job"));
  });

  it("deletes panel-preview assets by slug even when their jobs carry no project_id (#245)", async () => {
    const pid = "proj-demo";
    const panelId = "3a498301-2b6c-4d5e-8f70-112233445566";
    const previewId = "asset-panel-preview";
    const api = makeApi({
      projects: [demoProjectRow(pid)],
      // A GLOBAL preview asset: reachable only through the slug leg.
      assets: [
        {
          id: previewId,
          project_id: null,
          unique_slug: `panel_${panelId.slice(0, 8)}`,
        },
      ],
      // A legacy panel-preview job (created before the project_id stamp):
      // invisible to the project's job filter — what the slug leg catches.
      jobs: [
        {
          id: "job-legacy",
          project_id: null,
          asset_id: previewId,
          storyboard_panel_id: panelId,
        },
      ],
      storyboards: [{ id: "board-1", project_id: pid }],
      panelsByBoard: new Map([["board-1", [{ id: panelId }]]]),
    });
    const result = await resetDemoData(api);
    assertEquals(result.errors, []);
    const assetDeletes = api.deleted.filter((d) => d[0] === "deleteAsset");
    assertEquals(assetDeletes.map((d) => d[1]), [previewId]);
  });

  it("matches panel-preview slugs exactly — other panels' previews stay (#245)", async () => {
    const pid = "proj-demo";
    const demoPanelId = "aaaaaaaa-1111-2222-3333-444444444444";
    const otherPanelId = "bbbbbbbb-1111-2222-3333-444444444444";
    const api = makeApi({
      projects: [demoProjectRow(pid)],
      assets: [
        {
          id: "asset-demo",
          project_id: null,
          unique_slug: `panel_${demoPanelId.slice(0, 8)}`,
        },
        {
          id: "asset-other",
          project_id: null,
          unique_slug: `panel_${otherPanelId.slice(0, 8)}`,
        },
      ],
      storyboards: [{ id: "board-1", project_id: pid }],
      panelsByBoard: new Map([["board-1", [{ id: demoPanelId }]]]),
    });
    await resetDemoData(api);
    const deletedIds = api.deleted
      .filter((d) => d[0] === "deleteAsset")
      .map((d) => d[1]);
    assert(deletedIds.includes("asset-demo"));
    assert(!deletedIds.includes("asset-other"));
  });

  it("collects per-row errors without abandoning the rest of the teardown", async () => {
    const api = makeApi({
      projects: [demoProjectRow("proj-demo")],
      scenes: [{ id: "scene-1", project_id: "proj-demo" }, {
        id: "scene-2",
        project_id: "proj-demo",
      }],
      fail: new Set(["deleteScene:scene-1"]),
    });
    const result = await resetDemoData(api);
    assertEquals(result.found, true);
    assertEquals(result.deleted.scenes, 1); // scene-2 still deleted
    assertEquals(result.errors.length, 1);
    assert(result.errors[0].includes("scenes[scene-1]"));
    assert(result.errors[0].includes("boom"));
    // The project delete still happens despite the scene failure.
    assertEquals(api.deleted.at(-1), ["deleteProject", "proj-demo"]);
  });

  it("reports a failed project delete in errors instead of claiming success", async () => {
    const api = makeApi({
      projects: [demoProjectRow("proj-demo")],
      fail: new Set(["deleteProject:proj-demo"]),
    });
    const result = await resetDemoData(api);
    assertEquals(result.found, true);
    assertEquals(result.deleted.project, false);
    assertEquals(result.errors.length, 1);
    assert(result.errors[0].startsWith("deleteProject:"));
  });
});
