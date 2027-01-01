import { describe, it } from "jsr:@std/testing/bdd";
import { assert, assertEquals } from "jsr:@std/assert";
import { api } from "../src/api.js";
import {
  buildMovieDemoSteps,
  movieDemoSegments,
  movieDemoStepsForPage,
} from "../src/components/demo-movie.js";
import { DEMO_FILM } from "../src/components/demo-content.js";
import { MOVIE_PAGES } from "../src/components/demo-movie-state.js";

// ---- buildMovieDemoSteps --------------------------------------------------

function makePreflight(overrides = {}) {
  const row = (key, model_id) => ({
    key,
    task_type: key,
    label: key,
    ok: true,
    model_id: model_id ?? `${key}-model`,
    error: null,
  });
  const base = {
    assets: row("assets", "t2i-model"),
    clips: row("clips", "i2v-model"),
    clips_text: row("clips_text", "t2v-model"),
    music: row("music", "music-model"),
  };
  const tasks = Object.entries(base).map(([k, r]) => overrides[k] ?? r);
  return { ok: tasks.every((t) => t.ok), llm_configured: true, tasks };
}

/**
 * A mock API mirroring the backend response shapes the builder relies on.
 * `listAssets` honours the project_id filter so the global-scoped scene clips
 * (created by generateScene with project_id null) are only visible to an
 * unfiltered lookup — which is exactly what the clip step's reuse check does.
 * Created objects are recorded on `api.created` for assertions.
 */
function makeApi(overrides = {}) {
  const created = {
    projects: [],
    assets: [],
    storyboards: [],
    panels: [],
    scenes: [],
    shots: [],
    timelines: [],
    tracks: [],
    items: [],
    panelUpdates: [],
    assetGenerations: [],
    clipGenerations: [],
    scoreJobs: [],
    renders: [],
    packs: [],
    packItems: [],
    sceneUpdates: [],
  };
  let seq = 0;
  const id = (p) => `${p}-${++seq}`;
  const api = {
    created,
    // Non-local_cli model so demoVramDevice returns early (device: null)
    // without touching the real module-level api / hardware probes.
    async getModel() {
      return { id: 10, backend: "mock", vram_requirement_mb: null };
    },
    async listProjects() {
      return created.projects;
    },
    async createProject(p) {
      const proj = { id: id("proj"), name: p.name, ...p };
      created.projects.push(proj);
      return proj;
    },
    async listAssets(filter = {}) {
      if (filter.project_id) {
        return created.assets.filter((a) => a.project_id === filter.project_id);
      }
      return created.assets;
    },
    async generateAsset(p) {
      created.assetGenerations.push(p);
      const asset = {
        id: id("asset"),
        unique_slug: p.unique_slug,
        active_version_id: id("ver"),
        project_id: p.project_id ?? null,
      };
      created.assets.push(asset);
      return { job_id: id("job"), asset_id: asset.id, model_id: "t2i-model" };
    },
    async getAsset(assetId) {
      return created.assets.find((a) => a.id === assetId) ?? null;
    },
    async listStoryboards() {
      return created.storyboards;
    },
    async createStoryboard(p) {
      const b = { id: id("board"), name: p.name, ...p };
      created.storyboards.push(b);
      return b;
    },
    async listPanels(boardId) {
      return created.panels.filter((p) => p.board_id === boardId);
    },
    async createPanel(boardId, p) {
      const panel = {
        id: id("panel"),
        board_id: boardId,
        description: p.description,
        preview_asset_version_id: null,
        ...p,
      };
      created.panels.push(panel);
      return panel;
    },
    async updatePanel(boardId, panelId, p) {
      const panel = created.panels.find((x) => x.id === panelId) ?? null;
      if (panel) Object.assign(panel, p);
      created.panelUpdates.push({ boardId, panelId, ...p });
      return panel;
    },
    async generatePanelPreview(boardId, panelId) {
      const panel = created.panels.find((x) => x.id === panelId);
      if (panel) panel.preview_asset_version_id = id("prev");
      return { job_id: id("pjob") };
    },
    async listScenes() {
      return created.scenes;
    },
    async getScene(sceneId) {
      return {
        id: sceneId,
        shots: created.shots.filter((sh) => sh.scene_id === sceneId),
      };
    },
    async createScene(p) {
      const sc = { id: id("scene"), name: p.name, ...p };
      created.scenes.push(sc);
      return sc;
    },
    async createShot(sceneId, p) {
      const shot = { id: id("shot"), scene_id: sceneId, ...p };
      created.shots.push(shot);
      return shot;
    },
    async generateScene(sceneId) {
      const slug = `scene_${sceneId.slice(0, 8)}`;
      // The scene-generate path creates the clip as a GLOBAL asset.
      const asset = {
        id: id("clipasset"),
        unique_slug: slug,
        active_version_id: id("clipver"),
        project_id: null,
      };
      created.assets.push(asset);
      created.clipGenerations.push({ sceneId, slug, asset_id: asset.id });
      return { job_id: id("sjob"), asset_id: asset.id };
    },
    async updateScene(sceneId, p) {
      const scene = created.scenes.find((s) => s.id === sceneId) ?? null;
      if (scene) Object.assign(scene, p);
      created.sceneUpdates.push({ sceneId, ...p });
      return scene;
    },
    async listReferencePacks() {
      return created.packs;
    },
    async createReferencePack(p) {
      const pack = { id: id("pack"), ...p };
      created.packs.push(pack);
      return pack;
    },
    async getReferencePack(packId) {
      const pack = created.packs.find((p) => p.id === packId) ?? null;
      return pack
        ? { ...pack, items: created.packItems.filter((i) => i.pack_id === packId) }
        : null;
    },
    async addReferencePackItem(packId, p) {
      const item = { id: id("pkitem"), pack_id: packId, ...p };
      created.packItems.push(item);
      return item;
    },
    async listTimelines() {
      return created.timelines;
    },
    async createTimeline(p) {
      const tl = { id: id("tl"), name: p.name, ...p };
      created.timelines.push(tl);
      return tl;
    },
    async getTimeline(tlId) {
      const tl = created.timelines.find((t) => t.id === tlId);
      const tracks = created.tracks
        .filter((t) => t.timeline_id === tlId)
        .map((t) => ({
          ...t,
          items: created.items.filter((it) => it.track_id === t.id),
        }));
      return { id: tlId, name: tl?.name, tracks };
    },
    async createTimelineTrack(tlId, p) {
      const track = { id: id("trk"), timeline_id: tlId, items: [], ...p };
      created.tracks.push(track);
      return track;
    },
    async createTimelineItem(tlId, p) {
      const item = { id: id("item"), timeline_id: tlId, ...p };
      created.items.push(item);
      return item;
    },
    async generateScore() {
      const job = {
        job_id: id("scorejob"),
        asset_id: id("scoreasset"),
        status: "succeeded",
        output_asset_version_id: id("scorever"),
      };
      created.scoreJobs.push(job);
      return { job };
    },
    async queueRender(p) {
      const render = { id: id("render"), ...p };
      created.renders.push(render);
      return render;
    },
    async getRenderJob(renderId) {
      return { id: renderId, status: "succeeded", progress: 100 };
    },
    async getJob(jobId) {
      const score = created.scoreJobs.find((j) => j.job_id === jobId);
      return {
        id: jobId,
        status: "succeeded",
        progress: 100,
        output_asset_version_id: score?.output_asset_version_id ?? id("ver"),
      };
    },
    ...overrides,
  };
  return api;
}

const step = (steps, id) => steps.find((s) => s.id === id);

describe("buildMovieDemoSteps", () => {
  it("returns the full pipeline in order with unique ids and titles", () => {
    const steps = buildMovieDemoSteps({}, makePreflight());
    const expected = [
      "movie-intro",
      "movie-project",
      ...DEMO_FILM.assets.map((a) => `assets-${a.slug}`),
      "movie-pack",
      "movie-storyboard",
      "movie-panels",
      "movie-panels-preview",
      "movie-scenes",
      "movie-pack-attach",
      "movie-clips-link",
      ...DEMO_FILM.scenes.map((_, i) => `movie-clip-${i + 1}`),
      "movie-timeline",
      "movie-tracks",
      "movie-clips-place",
      "movie-score",
      "movie-score-place",
      "movie-render",
      "movie-done",
    ];
    assertEquals(steps.map((s) => s.id), expected);
    const ids = steps.map((s) => s.id);
    assertEquals(new Set(ids).size, ids.length, "ids must be unique");
    for (const s of steps) {
      assert(typeof s.id === "string" && s.id.length > 0);
      assert(typeof s.title === "string" && s.title.length > 0);
      assert(typeof s.describe === "function");
    }
    // Every step that queues work carries an execute + poll pair.
    const pollers = [
      ...DEMO_FILM.assets.map((a) => `assets-${a.slug}`),
      "movie-panels-preview",
      ...DEMO_FILM.scenes.map((_, i) => `movie-clip-${i + 1}`),
      "movie-score",
      "movie-render",
    ];
    for (const id of pollers) {
      const s = step(steps, id);
      assert(typeof s.execute === "function", `${id} needs execute`);
      assert(typeof s.poll === "function", `${id} needs poll`);
    }
  });

  it("the project step reuses an existing project and creates one only when absent", async () => {
    // Existing → no create, scratch.project set from the match.
    let api = makeApi();
    api.created.projects.push({
      id: "p-existing",
      name: DEMO_FILM.project.name,
    });
    let steps = buildMovieDemoSteps({}, makePreflight());
    let ctx = { host: {}, api, scratch: {} };
    let s = step(steps, "movie-project");
    await s.prepare(ctx);
    const kept = await s.execute(ctx);
    assertEquals(kept.kind, "none");
    assertEquals(api.created.projects.length, 1, "no new project created");
    assertEquals(ctx.scratch.project.id, "p-existing");

    // Absent → a project is created.
    api = makeApi();
    steps = buildMovieDemoSteps({}, makePreflight());
    ctx = { host: {}, api, scratch: {} };
    s = step(steps, "movie-project");
    await s.prepare(ctx);
    const made = await s.execute(ctx);
    assertEquals(made.kind, "none");
    assertEquals(api.created.projects.length, 1);
    assertEquals(ctx.scratch.project.id, api.created.projects[0].id);
  });

  it("an asset step reuses an existing project-scoped image, else generates one", async () => {
    const slug = DEMO_FILM.assets[0].slug;
    const assetStepId = `assets-${slug}`;

    // Existing project-scoped asset with a version → reused, no generation.
    let api = makeApi();
    api.created.assets.push({
      id: "a-existing",
      unique_slug: slug,
      active_version_id: "v-existing",
      project_id: "p1",
    });
    let steps = buildMovieDemoSteps({}, makePreflight());
    let ctx = {
      host: {},
      api,
      scratch: { project: { id: "p1", name: "x" } },
    };
    let s = step(steps, assetStepId);
    await s.prepare(ctx);
    const kept = await s.execute(ctx);
    assertEquals(kept.kind, "none");
    assertEquals(api.created.assetGenerations.length, 0, "no regeneration");
    assertEquals(ctx.scratch.assets[slug].version_id, "v-existing");

    // Absent → a project-scoped generation is queued.
    api = makeApi();
    steps = buildMovieDemoSteps({}, makePreflight());
    ctx = { host: {}, api, scratch: { project: { id: "p1", name: "x" } } };
    s = step(steps, assetStepId);
    await s.prepare(ctx);
    const made = await s.execute(ctx);
    assertEquals(made.kind, "jobs");
    assertEquals(made.job_ids.length, 1);
    const payload = api.created.assetGenerations[0];
    assertEquals(payload.unique_slug, slug);
    assertEquals(payload.library_scope, "project");
    assertEquals(payload.project_id, "p1");
  });

  it("an asset step is skipped when no text-to-image model is enabled", async () => {
    const slug = DEMO_FILM.assets[0].slug;
    const api = makeApi();
    const steps = buildMovieDemoSteps(
      {},
      makePreflight({
        assets: { key: "assets", ok: false, model_id: null, error: "none" },
      }),
    );
    const ctx = {
      host: {},
      api,
      scratch: { project: { id: "p1", name: "x" } },
    };
    const s = step(steps, `assets-${slug}`);
    await s.prepare(ctx);
    const work = await s.execute(ctx);
    assertEquals(work.kind, "none");
    assert(work.skipped === true);
    assertEquals(api.created.assetGenerations.length, 0);
  });

  it("a clip step reuses an existing GLOBAL clip (no project filter), else generates", async () => {
    // The scene-generate path creates clips as global assets (project_id null),
    // so the reuse lookup must NOT pass a project_id or it would never match.
    const sceneId = "f47ac10b58cc4372a5670e02b2c3d479";
    const clipSlug = `scene_${sceneId.slice(0, 8)}`;

    // Existing global clip with a version → reused, no new generation.
    let api = makeApi();
    api.created.assets.push({
      id: "clip-existing",
      unique_slug: clipSlug,
      active_version_id: "cv-existing",
      project_id: null,
    });
    let steps = buildMovieDemoSteps({}, makePreflight());
    let ctx = {
      host: {},
      api,
      scratch: {
        project: { id: "p1", name: "x" },
        scenes: [
          {
            film: { name: "S1", target_duration: 12 },
            index: 0,
            scene: { id: sceneId },
            shot: null,
          },
        ],
      },
    };
    let s = step(steps, "movie-clip-1");
    await s.prepare(ctx);
    const kept = await s.execute(ctx);
    assertEquals(kept.kind, "none");
    assertEquals(api.created.clipGenerations.length, 0, "no regeneration");
    assertEquals(ctx.scratch.clips[0].version_id, "cv-existing");
    assertEquals(ctx.scratch.clips[0].asset_id, "clip-existing");

    // Absent → generateScene queues a job (and the clip starts unversioned).
    api = makeApi();
    steps = buildMovieDemoSteps({}, makePreflight());
    ctx = {
      host: {},
      api,
      scratch: {
        project: { id: "p1", name: "x" },
        scenes: [
          {
            film: { name: "S1", target_duration: 12 },
            index: 0,
            scene: { id: sceneId },
            shot: null,
          },
        ],
      },
    };
    s = step(steps, "movie-clip-1");
    await s.prepare(ctx);
    const made = await s.execute(ctx);
    assertEquals(made.kind, "jobs");
    assertEquals(made.job_ids.length, 1);
    assertEquals(api.created.clipGenerations.length, 1);
    assertEquals(api.created.clipGenerations[0].slug, clipSlug);
    assertEquals(ctx.scratch.clips[0].version_id, null);
  });

  it("the pack step assembles the pack from the generated images", async () => {
    const api = makeApi();
    const steps = buildMovieDemoSteps({}, makePreflight());
    const ctx = {
      host: {},
      api,
      scratch: {
        project: { id: "p1", name: "x" },
        assets: Object.fromEntries(
          DEMO_FILM.reference_pack.members.map((m) => [
            m.slug,
            { asset_id: `a-${m.slug}`, version_id: `v-${m.slug}` },
          ]),
        ),
      },
    };
    const s = step(steps, "movie-pack");
    await s.prepare(ctx);
    const work = await s.execute(ctx);
    assertEquals(work.kind, "none");
    assertEquals(api.created.packs.length, 1);
    assertEquals(
      api.created.packs[0].unique_slug,
      DEMO_FILM.reference_pack.unique_slug,
    );
    assertEquals(
      api.created.packItems.length,
      DEMO_FILM.reference_pack.members.length,
    );
    // Roles + aliases ride through verbatim (canonical role vocabulary,
    // per-pack aliases — D-0008 decisions 3/6).
    DEMO_FILM.reference_pack.members.forEach((m, i) => {
      const item = api.created.packItems[i];
      assertEquals(item.role, m.role);
      assertEquals(item.alias, m.alias);
      assertEquals(item.asset_id, `a-${m.slug}`);
    });
    assertEquals(ctx.scratch.pack.members, DEMO_FILM.reference_pack.members.length);
    // The narration teaches the feature: stable labels are named at least once.
    const narration = await s.describe(ctx);
    assert(narration.includes("<Character 1>"));
  });

  it("the pack step reuses an existing pack and adds only missing members", async () => {
    const api = makeApi();
    // An existing pack that already carries the keeper (a re-run).
    api.created.packs.push({
      id: "pack-existing",
      unique_slug: DEMO_FILM.reference_pack.unique_slug,
      display_name: DEMO_FILM.reference_pack.display_name,
    });
    api.created.packItems.push({
      id: "item-existing",
      pack_id: "pack-existing",
      asset_id: "a-keeper",
      role: "character",
      alias: "Eamonn",
    });
    const steps = buildMovieDemoSteps({}, makePreflight());
    const ctx = {
      host: {},
      api,
      scratch: {
        project: { id: "p1", name: "x" },
        assets: {
          keeper: { asset_id: "a-keeper" },
          lighthouse: { asset_id: "a-lighthouse" },
          boat: { asset_id: "a-boat" },
        },
      },
    };
    const s = step(steps, "movie-pack");
    await s.prepare(ctx);
    const work = await s.execute(ctx);
    assertEquals(work.kind, "none");
    assertEquals(api.created.packs.length, 1, "no new pack created");
    assertEquals(api.created.packItems.length, 3, "only the two missing members added");
    assertEquals(ctx.scratch.pack.id, "pack-existing");
  });

  it("the pack step is skipped when the member images are missing or t2i is off", async () => {
    // Missing member images (the asset steps were skipped).
    let api = makeApi();
    let steps = buildMovieDemoSteps({}, makePreflight());
    let ctx = { host: {}, api, scratch: { project: { id: "p1" }, assets: {} } };
    let s = step(steps, "movie-pack");
    await s.prepare(ctx);
    let work = await s.execute(ctx);
    assertEquals(work.kind, "none");
    assert(work.skipped === true);
    assertEquals(api.created.packs.length, 0);

    // No text-to-image model at all — the preflight's announce-and-skip.
    api = makeApi();
    steps = buildMovieDemoSteps(
      {},
      makePreflight({
        assets: { key: "assets", ok: false, model_id: null, error: "none" },
      }),
    );
    ctx = {
      host: {},
      api,
      scratch: {
        project: { id: "p1" },
        assets: {
          keeper: { asset_id: "a" },
          lighthouse: { asset_id: "b" },
          boat: { asset_id: "c" },
        },
      },
    };
    s = step(steps, "movie-pack");
    await s.prepare(ctx);
    work = await s.execute(ctx);
    assert(work.skipped === true);
    assertEquals(api.created.packs.length, 0);
  });

  it("the attach step attaches the pack to every scene, else skips", async () => {
    // With a pack → every scene gets the pack id.
    let api = makeApi();
    let steps = buildMovieDemoSteps({}, makePreflight());
    let ctx = {
      host: {},
      api,
      scratch: {
        project: { id: "p1" },
        pack: { id: "pack-1" },
        scenes: [
          { scene: { id: "sc-1" } },
          { scene: { id: "sc-2" } },
          { scene: { id: "sc-3" } },
        ],
      },
    };
    let s = step(steps, "movie-pack-attach");
    await s.prepare(ctx);
    let work = await s.execute(ctx);
    assertEquals(work.kind, "none");
    assertEquals(api.created.sceneUpdates.length, 3);
    for (const u of api.created.sceneUpdates) {
      assertEquals(u.reference_pack_ids, ["pack-1"]);
    }

    // No pack (its step was skipped) → nothing to attach.
    api = makeApi();
    steps = buildMovieDemoSteps({}, makePreflight());
    ctx = {
      host: {},
      api,
      scratch: { project: { id: "p1" }, scenes: [{ scene: { id: "sc-1" } }] },
    };
    s = step(steps, "movie-pack-attach");
    await s.prepare(ctx);
    work = await s.execute(ctx);
    assert(work.skipped === true);
    assertEquals(api.created.sceneUpdates.length, 0);
  });

  it("the clip poll narrates the job's role-tagged references", async () => {
    const api = makeApi({
      async getJob(jobId) {
        return {
          id: jobId,
          status: "succeeded",
          progress: 100,
          // The scene-generate path populated reference_roles from the
          // attached pack (alias-when-present keys — D-0008 decision 3).
          reference_roles: { Eamonn: "character", "The Lighthouse": "location" },
        };
      },
    });
    const sceneId = "f47ac10b58cc4372a5670e02b2c3d479";
    const steps = buildMovieDemoSteps({}, makePreflight());
    const ctx = {
      host: {},
      api,
      scratch: {
        project: { id: "p1", name: "x" },
        scenes: [
          {
            film: { name: "S1", target_duration: 12 },
            index: 0,
            scene: { id: sceneId },
            shot: null,
          },
        ],
      },
    };
    const s = step(steps, "movie-clip-1");
    await s.prepare(ctx);
    const work = await s.execute(ctx);
    assertEquals(work.kind, "jobs");
    const state = await s.poll(ctx, work);
    assert(state.done === true);
    assert(typeof state.note === "string");
    assert(state.note.includes("Eamonn → character"));
    assert(state.note.includes("The Lighthouse → location"));
  });

  it("the render step skips when no clips are placed, else queues a draft render", async () => {
    const seed = async (withClips) => {
      const api = makeApi();
      const tl = await api.createTimeline({
        name: "The Lighthouse — timeline",
        project_id: "p1",
      });
      const video = await api.createTimelineTrack(tl.id, {
        track_type: "video",
        name: "Scenes",
      });
      if (withClips) {
        await api.createTimelineItem(tl.id, {
          track_id: video.id,
          asset_version_id: "cv1",
          start_time: 0,
          end_time: 12,
        });
      }
      const steps = buildMovieDemoSteps({}, makePreflight());
      const ctx = {
        host: {},
        api,
        scratch: {
          project: { id: "p1", name: "x" },
          timeline: { id: tl.id },
          videoTrack: { id: video.id },
          audioTrack: { id: "audio-1" },
        },
      };
      return { api, steps, ctx };
    };

    // No clips → nothing to render.
    const a = await seed(false);
    const skipStep = step(a.steps, "movie-render");
    await skipStep.prepare(a.ctx);
    const skipped = await skipStep.execute(a.ctx);
    assertEquals(skipped.kind, "none");
    assert(skipped.skipped === true);
    assertEquals(a.api.created.renders.length, 0);

    // Clips present → a draft render is queued.
    const b = await seed(true);
    const renderStep = step(b.steps, "movie-render");
    await renderStep.prepare(b.ctx);
    const queued = await renderStep.execute(b.ctx);
    assertEquals(queued.kind, "render");
    assertEquals(queued.render_id, b.api.created.renders[0].id);
    assertEquals(
      b.api.created.renders[0].preset_id,
      DEMO_FILM.timeline.render_preset,
    );
  });
});

// ---- movie-demo VRAM device resolution (issue #246) -------------------------

// A local_cli model with a 4 GiB requirement that stays short after the demo's
// force-free — demoVramDevice then returns { blocked: true, ... } and the
// generation step must not queue silently on the CPU (the December defect).
const LOCAL_MODEL = { id: 10, backend: "local_cli", vram_requirement_mb: 4096 };
const SHORT_GPU = { hardware: { gpu: { vram_mb: 16384, vram_used_mb: 14336, model: "Test GPU" } } };

const origGetHardware = api.getModelsHardware;
const origFreeVram = api.freeVramUnload;
function installShortGpu() {
  // 2 GiB free < 4 GiB needed; freeVramUnload frees nothing (freed=false), so
  // demoVramDevice gives up immediately instead of polling the unload.
  api.getModelsHardware = async () => SHORT_GPU;
  api.freeVramUnload = async () => ({});
}
function restoreHardware() {
  api.getModelsHardware = origGetHardware;
  api.freeVramUnload = origFreeVram;
}

function makeLocalModelApi(overrides = {}) {
  return makeApi({
    async getModel() {
      return LOCAL_MODEL;
    },
    ...overrides,
  });
}

describe("movie-demo VRAM device resolution", () => {
  it("an asset step parks when VRAM is short and no host can ask", async () => {
    installShortGpu();
    try {
      const apiMock = makeLocalModelApi();
      const steps = buildMovieDemoSteps({}, makePreflight());
      const ctx = {
        host: {}, // no requestVramChoice — nobody to ask
        api: apiMock,
        scratch: { project: { id: "p1", name: "x" } },
      };
      const s = step(steps, `assets-${DEMO_FILM.assets[0].slug}`);
      await s.prepare(ctx);
      const work = await s.execute(ctx);
      assertEquals(work.kind, "blocked", "the run parks instead of queueing");
      assert(
        typeof work.note === "string" && work.note.length > 0,
        "the park carries the explanation",
      );
      assertEquals(
        apiMock.created.assetGenerations.length,
        0,
        "nothing is queued without a decision (issue #246)",
      );
    } finally {
      restoreHardware();
    }
  });

  it("a disconnected host that cannot render the dialog still parks", async () => {
    installShortGpu();
    try {
      let asked = 0;
      const apiMock = makeLocalModelApi();
      const steps = buildMovieDemoSteps({}, makePreflight());
      const ctx = {
        host: {
          isConnected: false, // the page is away — the dialog cannot render
          async requestVramChoice() {
            asked += 1;
            return "cuda";
          },
        },
        api: apiMock,
        scratch: { project: { id: "p1", name: "x" } },
      };
      const s = step(steps, `assets-${DEMO_FILM.assets[0].slug}`);
      await s.prepare(ctx);
      const work = await s.execute(ctx);
      assertEquals(work.kind, "blocked");
      assertEquals(asked, 0, "the dialog is never offered to a dead page");
      assertEquals(apiMock.created.assetGenerations.length, 0);
    } finally {
      restoreHardware();
    }
  });

  it("the dialog's cuda choice queues the generation on the GPU", async () => {
    installShortGpu();
    try {
      const asked = [];
      const apiMock = makeLocalModelApi();
      const steps = buildMovieDemoSteps({}, makePreflight());
      const ctx = {
        host: {
          isConnected: true,
          async requestVramChoice(model, check) {
            asked.push({ model, check });
            return "cuda";
          },
        },
        api: apiMock,
        scratch: { project: { id: "p1", name: "x" } },
      };
      const s = step(steps, `assets-${DEMO_FILM.assets[0].slug}`);
      await s.prepare(ctx);
      const work = await s.execute(ctx);
      assertEquals(work.kind, "jobs");
      assertEquals(apiMock.created.assetGenerations[0].device, "cuda");
      assertEquals(asked.length, 1);
      assertEquals(asked[0].model, LOCAL_MODEL);
      assert(asked[0].check && typeof asked[0].check === "object");
    } finally {
      restoreHardware();
    }
  });

  it("the dialog's cpu choice queues with device=cpu, explicitly approved", async () => {
    installShortGpu();
    try {
      const apiMock = makeLocalModelApi();
      const steps = buildMovieDemoSteps({}, makePreflight());
      const ctx = {
        host: {
          isConnected: true,
          async requestVramChoice() {
            return "cpu";
          },
        },
        api: apiMock,
        scratch: { project: { id: "p1", name: "x" } },
      };
      const s = step(steps, `assets-${DEMO_FILM.assets[0].slug}`);
      await s.prepare(ctx);
      const work = await s.execute(ctx);
      assertEquals(work.kind, "jobs");
      assertEquals(apiMock.created.assetGenerations[0].device, "cpu");
    } finally {
      restoreHardware();
    }
  });

  it("the dialog's cancel choice settles the step as skipped", async () => {
    installShortGpu();
    try {
      const apiMock = makeLocalModelApi();
      const steps = buildMovieDemoSteps({}, makePreflight());
      const ctx = {
        host: {
          isConnected: true,
          async requestVramChoice() {
            return "cancel";
          },
        },
        api: apiMock,
        scratch: { project: { id: "p1", name: "x" } },
      };
      const s = step(steps, `assets-${DEMO_FILM.assets[0].slug}`);
      await s.prepare(ctx);
      const work = await s.execute(ctx);
      assertEquals(work.kind, "skipped");
      assert(typeof work.note === "string" && work.note.length > 0);
      assertEquals(apiMock.created.assetGenerations.length, 0);
    } finally {
      restoreHardware();
    }
  });

  it("the poll narrates the runner's live device from runner.log events", async () => {
    const apiMock = makeApi({
      async getJob(jobId) {
        return { id: jobId, status: "running", progress: 30 };
      },
      async listJobEvents() {
        return [
          { event_type: "runner.log", message: "loading weights…" },
          {
            event_type: "runner.log",
            // The exact forwarding format of adapters.ts formatRunnerStatus.
            message: "device=cpu, free_vram_gib=1.2",
          },
        ];
      },
    });
    const steps = buildMovieDemoSteps({}, makePreflight());
    const ctx = {
      host: {},
      api: apiMock,
      scratch: { project: { id: "p1", name: "x" } },
    };
    const s = step(steps, `assets-${DEMO_FILM.assets[0].slug}`);
    await s.prepare(ctx);
    const work = await s.execute(ctx);
    assertEquals(work.kind, "jobs");
    const state = await s.poll(ctx, work);
    assertEquals(state.done, undefined);
    assertEquals(state.progress, 30);
    assert(typeof state.note === "string");
    assert(state.note.includes("device=cpu"), state.note);
    assert(state.note.includes("CPU"), state.note);
    assert(state.note.includes("1.2"), state.note);
  });

  it("a cuda runner status narrates without the CPU warning", async () => {
    const apiMock = makeApi({
      async getJob(jobId) {
        return { id: jobId, status: "running", progress: 30 };
      },
      async listJobEvents() {
        return [
          {
            event_type: "runner.log",
            message: "device=cuda, free_vram_gib=9.4",
          },
        ];
      },
    });
    const steps = buildMovieDemoSteps({}, makePreflight());
    const ctx = {
      host: {},
      api: apiMock,
      scratch: { project: { id: "p1", name: "x" } },
    };
    const s = step(steps, `assets-${DEMO_FILM.assets[0].slug}`);
    await s.prepare(ctx);
    const work = await s.execute(ctx);
    const state = await s.poll(ctx, work);
    assert(state.note.includes("device=cuda"), state.note);
    assert(!state.note.includes("CPU"), state.note);
  });
});

// ---- guided-movie page segmentation ---------------------------------------

describe("movie demo page segmentation", () => {
  const preflight = makePreflight();

  it("splits the full pipeline into exactly one segment per guided-movie page", () => {
    const segments = movieDemoSegments({}, preflight);
    assertEquals(segments.map((s) => s.page), MOVIE_PAGES.map((p) => p.page));
    // Each page owns at least one step.
    for (const seg of segments) {
      assert(seg.steps.length > 0, `${seg.page} hosts steps`);
    }
  });

  it("concatenating the page segments in order reproduces the full pipeline", () => {
    const full = buildMovieDemoSteps({}, preflight);
    const concatenated = movieDemoSegments({}, preflight).flatMap(
      (seg) => seg.steps,
    );
    assertEquals(
      concatenated.map((s) => s.id),
      full.map((s) => s.id),
      "segments must be a partition of the pipeline, in order",
    );
  });

  it("each page's segment carries only that page's steps", () => {
    const expected = {
      projects: ["movie-intro", "movie-project"],
      assets: [...DEMO_FILM.assets.map((a) => `assets-${a.slug}`), "movie-pack"],
      storyboard: ["movie-storyboard", "movie-panels", "movie-panels-preview"],
      scenes: [
        "movie-scenes",
        "movie-pack-attach",
        "movie-clips-link",
        ...DEMO_FILM.scenes.map((_, i) => `movie-clip-${i + 1}`),
      ],
      timeline: [
        "movie-timeline",
        "movie-tracks",
        "movie-clips-place",
        "movie-score",
        "movie-score-place",
        "movie-render",
        "movie-done",
      ],
    };
    for (const page of Object.keys(expected)) {
      const steps = movieDemoStepsForPage({}, preflight, page);
      assertEquals(
        steps.map((s) => s.id),
        expected[page],
        `${page} hosts its own steps`,
      );
    }
  });
});
