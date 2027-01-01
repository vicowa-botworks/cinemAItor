import { assertEquals } from "jsr:@std/assert";
import { describe, it } from "jsr:@std/testing/bdd";
import { MovieDemoHost } from "../src/components/movie-demo-host.js";
import { DEMO_RESET_KEY } from "../src/components/demo-host.js";
import {
  loadMovieState,
  MOVIE_STATE_KEY,
  saveMovieState,
} from "../src/components/demo-movie-state.js";

// Apply the mixin to a bare base class so the pure transition logic can be
// exercised without Lit/DOM. The engine steps' `execute` closures (which touch
// the API) are never invoked by the methods under test.
class Base {}
const Host = MovieDemoHost(Base);

// The step ids per movie page, in pipeline order — kept in sync with
// buildMovieDemoSteps in demo-movie.js (a drift here fails the transition
// tests).
const PAGE_IDS = {
  projects: ["movie-intro", "movie-project"],
  assets: ["assets-lighthouse", "assets-keeper", "assets-boat", "movie-pack"],
  storyboard: ["movie-storyboard", "movie-panels", "movie-panels-preview"],
  scenes: [
    "movie-scenes",
    "movie-pack-attach",
    "movie-clips-link",
    "movie-clip-1",
    "movie-clip-2",
    "movie-clip-3",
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

function freshStore() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
  };
}

function mockWindow() {
  const loc = { hash: "" };
  globalThis.window = {
    location: loc,
    addEventListener() {},
    removeEventListener() {},
  };
  return loc;
}

function makeHost(page) {
  const h = new Host();
  Object.defineProperty(h, "movieDemoPage", {
    value: page,
    configurable: true,
  });
  h.requestUpdate = () => {};
  return h;
}

describe("MovieDemoHost transition logic", () => {
  it("the first page with pending work is the start page", () => {
    const h = makeHost("projects");
    const next = h._nextPendingPage([]);
    assertEquals(next?.page, "projects");
  });

  it("skips pages whose steps are all settled", () => {
    const h = makeHost("projects");
    assertEquals(h._nextPendingPage(PAGE_IDS.projects)?.page, "assets");
    const throughAssets = [...PAGE_IDS.projects, ...PAGE_IDS.assets];
    assertEquals(h._nextPendingPage(throughAssets)?.page, "storyboard");
    const throughScenes = [
      ...throughAssets,
      ...PAGE_IDS.storyboard,
      ...PAGE_IDS.scenes,
    ];
    assertEquals(h._nextPendingPage(throughScenes)?.page, "timeline");
  });

  it("returns null once every page is settled", () => {
    const h = makeHost("projects");
    const all = Object.values(PAGE_IDS).flat();
    assertEquals(h._nextPendingPage(all), null);
  });

  it("collects done + skipped step ids", () => {
    const h = makeHost("projects");
    const run = {
      states: [
        { id: "a", status: "done" },
        { id: "b", status: "active" },
        { id: "c", status: "skipped" },
        { id: "d", status: "pending" },
      ],
    };
    assertEquals(h._movieDoneIds(run), ["a", "c"]);
  });

  it("deep-copies scratch (mutations do not bleed back)", () => {
    const h = makeHost("projects");
    const src = { a: { b: 1 } };
    const copy = h._clone(src);
    copy.a.b = 2;
    assertEquals(src.a.b, 1);
  });

  it("clones non-serializable scratch to an empty object", () => {
    const h = makeHost("projects");
    const o = {};
    o.self = o;
    assertEquals(h._clone(o), {});
  });

  it("advances to the next page, persists state, and sets the hash", () => {
    const store = freshStore();
    Object.defineProperty(globalThis, "localStorage", {
      value: store,
      writable: true,
      configurable: true,
    });
    const loc = mockWindow();
    saveMovieState({
      page: "projects",
      doneIds: [],
      scratch: {},
      startedAt: 1,
    });

    const h = makeHost("projects");
    h._movieRun = {
      finished: true,
      failed: false,
      states: [
        { id: "movie-intro", status: "done" },
        { id: "movie-project", status: "done" },
      ],
      ctx: { scratch: { project: { id: "P" } } },
    };
    h._advanceMovieDemo();

    const st = loadMovieState();
    assertEquals(st?.page, "assets");
    assertEquals(st?.scratch.project.id, "P");
    assertEquals(loc.hash, "#/project/P/assets");
  });

  it("clears state and the run when the last page is done", () => {
    const store = freshStore();
    Object.defineProperty(globalThis, "localStorage", {
      value: store,
      writable: true,
      configurable: true,
    });
    mockWindow();
    saveMovieState({
      page: "timeline",
      doneIds: [],
      scratch: {},
      startedAt: 1,
    });

    const h = makeHost("timeline");
    const all = Object.values(PAGE_IDS).flat();
    h._movieRun = {
      finished: true,
      failed: false,
      states: all.map((id) => ({ id, status: "done" })),
      ctx: { scratch: { project_id: "P" } },
    };
    h._advanceMovieDemo();

    assertEquals(loadMovieState(), null);
    assertEquals(h._movieRun, null);
  });

  it("a finished run is not re-persisted (the advanced page survives)", () => {
    const store = freshStore();
    Object.defineProperty(globalThis, "localStorage", {
      value: store,
      writable: true,
      configurable: true,
    });
    mockWindow();
    // The run finished on "projects"; _advanceMovieDemo already saved the
    // next page. The hashchange / disconnect persist must not clobber it.
    saveMovieState({
      page: "assets",
      doneIds: ["movie-intro", "movie-project"],
      scratch: { project: { id: "P" } },
      startedAt: 1,
    });
    const h = makeHost("projects");
    h._movieRun = {
      finished: true,
      failed: false,
      states: [],
      ctx: { scratch: { project: { id: "P" } } },
    };
    h._persistMovieRun();
    assertEquals(loadMovieState()?.page, "assets");
  });
});

describe("MovieDemoHost run-token persistence guard (issue #244)", () => {
  function setStore(store) {
    Object.defineProperty(globalThis, "localStorage", {
      value: store,
      writable: true,
      configurable: true,
    });
  }

  // A run stand-in with the surface the guard touches: finished flag, step
  // states, scratch, and stop().
  function runWith(opts = {}) {
    return {
      finished: false,
      failed: false,
      states: opts.states ?? [],
      ctx: { scratch: opts.scratch ?? {} },
      stopped: false,
      stop() {
        this.stopped = true;
      },
    };
  }

  it("_movieRunOwnsState tracks existence and token", () => {
    setStore(freshStore());
    const h = makeHost("projects");
    h._movieRunToken = "T1";
    assertEquals(h._movieRunOwnsState(), false, "no stored state → not owned");
    saveMovieState({
      page: "projects",
      doneIds: [],
      scratch: {},
      startedAt: 1,
      token: "T2",
    });
    assertEquals(
      h._movieRunOwnsState(),
      false,
      "another run's token → not owned",
    );
    saveMovieState({
      page: "projects",
      doneIds: [],
      scratch: {},
      startedAt: 1,
      token: "T1",
    });
    assertEquals(h._movieRunOwnsState(), true);
  });

  it("persists while the run owns the stored state (token match)", () => {
    setStore(freshStore());
    mockWindow();
    saveMovieState({
      page: "projects",
      doneIds: [],
      scratch: {},
      startedAt: 1,
      token: "T1",
    });
    const h = makeHost("projects");
    h._movieRunToken = "T1";
    h._movieRun = runWith({
      states: [{ id: "movie-intro", status: "done" }],
      scratch: { project: { id: "P" } },
    });
    h._persistMovieRun();
    const st = loadMovieState();
    assertEquals(st?.page, "projects");
    assertEquals(st?.token, "T1", "the token rides along on every save");
    assertEquals(st?.doneIds, ["movie-intro"]);
  });

  it("refuses to re-save state a demo reset cleared (no stored record)", () => {
    setStore(freshStore());
    mockWindow();
    const h = makeHost("projects");
    h._movieRunToken = "T1";
    h._movieRun = runWith({ states: [{ id: "movie-intro", status: "done" }] });
    h._persistMovieRun();
    assertEquals(loadMovieState(), null, "a cleared state is not resurrected");
  });

  it("refuses to re-save state another run replaced (token mismatch)", () => {
    setStore(freshStore());
    mockWindow();
    saveMovieState({
      page: "projects",
      doneIds: [],
      scratch: {},
      startedAt: 1,
      token: "T2",
    });
    const h = makeHost("projects");
    h._movieRunToken = "T1";
    h._movieRun = runWith({ states: [{ id: "movie-intro", status: "done" }] });
    h._persistMovieRun();
    const st = loadMovieState();
    assertEquals(st?.token, "T2", "the new run's record stands");
    assertEquals(st?.doneIds, [], "and is not overwritten with stale progress");
  });

  it("a legacy tokenless record keeps persisting for its tokenless run", () => {
    setStore(freshStore());
    mockWindow();
    // A record written before the token existed (no token field at all).
    saveMovieState({
      page: "projects",
      doneIds: [],
      scratch: {},
      startedAt: 1,
    });
    const h = makeHost("projects");
    // _movieRunToken defaults to "" — the same normalisation the legacy
    // record gets, so an in-flight upgrade keeps working.
    h._movieRun = runWith({ states: [{ id: "movie-intro", status: "done" }] });
    h._persistMovieRun();
    assertEquals(loadMovieState()?.page, "projects");
  });

  it("a reset mid-run stops the run instead of re-saving or navigating", () => {
    setStore(freshStore());
    const loc = mockWindow();
    const h = makeHost("projects");
    h._movieRunToken = "T1";
    const run = runWith({
      states: [{ id: "movie-intro", status: "done" }],
      scratch: { project: { id: "P" } },
    });
    h._movieRun = run;
    h._advanceMovieDemo(); // nothing stored → not owned
    assertEquals(run.stopped, true, "the stale run is stopped");
    assertEquals(h._movieRun, null);
    assertEquals(loadMovieState(), null, "the cleared state stays cleared");
    assertEquals(loc.hash, "", "no navigation onto deleted objects");
  });

  it("a stale finished run does not clear the new run's record", () => {
    setStore(freshStore());
    const loc = mockWindow();
    saveMovieState({
      page: "projects",
      doneIds: [],
      scratch: {},
      startedAt: 1,
      token: "T2",
    });
    const h = makeHost("projects");
    h._movieRunToken = "T1";
    const all = Object.values(PAGE_IDS).flat();
    const run = runWith({ states: all.map((id) => ({ id, status: "done" })) });
    run.finished = true; // the stale run's segment is exhausted
    h._movieRun = run;
    h._advanceMovieDemo();
    const st = loadMovieState();
    assertEquals(st?.token, "T2", "the new run's record survives");
    assertEquals(loc.hash, "", "and the stale run does not navigate");
  });

  it("an owned advance still moves to the next page with its token", () => {
    setStore(freshStore());
    const loc = mockWindow();
    saveMovieState({
      page: "projects",
      doneIds: [],
      scratch: {},
      startedAt: 1,
      token: "T1",
    });
    const h = makeHost("projects");
    h._movieRunToken = "T1";
    h._movieRun = runWith({
      states: [
        { id: "movie-intro", status: "done" },
        { id: "movie-project", status: "done" },
      ],
      scratch: { project: { id: "P" } },
    });
    h._movieRun.finished = true;
    h._advanceMovieDemo();
    const st = loadMovieState();
    assertEquals(st?.page, "assets");
    assertEquals(st?.token, "T1");
    assertEquals(loc.hash, "#/project/P/assets");
  });
});

describe("MovieDemoHost demo-reset stop (issue #244)", () => {
  function setStore(store) {
    Object.defineProperty(globalThis, "localStorage", {
      value: store,
      writable: true,
      configurable: true,
    });
  }

  it("a demo-reset stops the hosted run", () => {
    setStore(freshStore());
    mockWindow();
    const h = makeHost("projects");
    const run = {
      finished: false,
      failed: false,
      states: [],
      ctx: { scratch: {} },
      stopped: false,
      stop() {
        this.stopped = true;
      },
    };
    h._movieRun = run;

    h._onDemoReset();

    assertEquals(run.stopped, true, "the reset stops the hosted run");
    assertEquals(h._movieRun, null, "and the panel goes away");
  });

  it("a reset during re-host preflight aborts the re-host", async () => {
    setStore(freshStore());
    mockWindow();
    saveMovieState({
      page: "projects",
      doneIds: [],
      scratch: {},
      startedAt: 1,
      token: "T1",
    });
    const h = makeHost("projects");
    let releasePreflight;
    const gate = new Promise((resolve) => {
      releasePreflight = resolve;
    });
    h._moviePreflight = () => gate;

    const hosting = h._maybeHostMovieDemo();
    h._onDemoReset(); // the reset lands while preflight is in flight
    releasePreflight();
    await hosting;

    assertEquals(h._movieRun, null, "the re-host did not survive the reset");
  });

  it("a reset during a fresh start aborts it and saves nothing", async () => {
    setStore(freshStore());
    mockWindow();
    const h = makeHost("projects");
    let releasePreflight;
    const gate = new Promise((resolve) => {
      releasePreflight = resolve;
    });
    h._moviePreflight = () => gate;

    const starting = h._onStartMovieDemo();
    h._onDemoReset(); // the reset lands while preflight is in flight
    releasePreflight();
    await starting;

    assertEquals(h._movieRun, null, "the start did not survive the reset");
    assertEquals(loadMovieState(), null, "the aborted start saved no state");
    assertEquals(h._movieStarting, false, "the start button is not left busy");
  });

  function hostedRun(h) {
    const run = {
      finished: false,
      failed: false,
      states: [],
      ctx: { scratch: {} },
      stopped: false,
      stop() {
        this.stopped = true;
      },
    };
    h._movieRun = run;
    return run;
  }

  it("a storage event for the cleared movie state stops the run", () => {
    setStore(freshStore());
    mockWindow();
    const h = makeHost("projects");
    h._movieRunToken = "T1";
    const run = hostedRun(h);

    // Another tab's reset cleared the record (newValue === null).
    h._onMovieStorage({ key: MOVIE_STATE_KEY, newValue: null });

    assertEquals(run.stopped, true);
    assertEquals(h._movieRun, null);
  });

  it("a storage event replacing the record with another run's stops this run", () => {
    setStore(freshStore());
    mockWindow();
    const h = makeHost("projects");
    h._movieRunToken = "T1";
    const run = hostedRun(h);

    h._onMovieStorage({
      key: MOVIE_STATE_KEY,
      newValue: JSON.stringify({ page: "projects", token: "T2" }),
    });

    assertEquals(run.stopped, true, "the record now belongs to another run");
  });

  it("a storage event carrying this run's own token does not stop it", () => {
    setStore(freshStore());
    mockWindow();
    const h = makeHost("projects");
    h._movieRunToken = "T1";
    const run = hostedRun(h);

    // Another tab re-hosted (or this record's owner saved) the SAME run.
    h._onMovieStorage({
      key: MOVIE_STATE_KEY,
      newValue: JSON.stringify({ page: "projects", token: "T1" }),
    });

    assertEquals(run.stopped, false, "the run still owns the record");
    assertEquals(h._movieRun, run);
  });

  it("storage events for other keys and corrupt values are handled safely", () => {
    setStore(freshStore());
    mockWindow();
    const h = makeHost("projects");
    h._movieRunToken = "T1";
    const run = hostedRun(h);

    h._onMovieStorage({ key: "cinemaitor:unrelated", newValue: null });
    assertEquals(run.stopped, false, "other keys are ignored");

    h._onMovieStorage({ key: MOVIE_STATE_KEY, newValue: "{corrupt" });
    assertEquals(
      run.stopped,
      true,
      "a corrupt record ends this run's ownership",
    );
  });

  it("the demo-reset sentinel stops the hosted run cross-tab", () => {
    setStore(freshStore());
    mockWindow();
    const h = makeHost("projects");
    const run = hostedRun(h);

    h._onMovieStorage({ key: DEMO_RESET_KEY, newValue: "1234" });

    assertEquals(run.stopped, true);
    assertEquals(h._movieRun, null);
  });
});
