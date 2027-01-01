import { html, nothing } from "lit";
import { api } from "../api.js";
import { DEMO_RESET_EVENT, DEMO_RESET_KEY } from "./demo-host.js";
import { demoPreflight } from "./demo-content.js";
import { DemoRun } from "./demo-engine.js";
import { movieDemoStepsForPage } from "./demo-movie.js";
import {
  clearMovieState,
  loadMovieState,
  MOVIE_PAGES,
  MOVIE_STATE_KEY,
  newMovieRunToken,
  routeForPage,
  saveMovieState,
} from "./demo-movie-state.js";
import "./demo-runner.js";

/**
 * MovieDemoHost — mixin that lets a page host a segment of the guided,
 * cross-page "full movie" demo (docs/demo.md).
 *
 * The guided movie demo is one run split across the five movie pages:
 *   Projects → Assets → Storyboard → Scenes → Timeline
 * Each page runs only its own stage segment (see `movieDemoStepsForPage`); the
 * cross-page object ids (project, assets, storyboard, scenes, clips, timeline,
 * tracks) flow through the run's `ctx.scratch`, which is persisted to
 * localStorage after every completed step. Navigating away does NOT stop the
 * run — the next page re-hosts it from the persisted state and picks up where
 * the previous page left off. When a page's segment is exhausted the host
 * auto-navigates to the next movie page; after the last one the state is
 * cleared.
 *
 * Host contract (pages that host a segment):
 *   - `movieDemoPage` — which movie page this host is ("projects" | "assets" |
 *     "storyboard" | "scenes" | "timeline"); null/undefined means this page
 *     never hosts the movie demo (it stays out of the flow).
 *   - `movieDemoStartButton` (the start page, project-list, overrides this to
 *     offer "Start the guided movie demo") — nothing by default.
 *   - render `${this.movieDemoRunnerPanel}` where the live run's control panel
 *     should appear.
 *
 * This is a separate mixin from `DemoHost` (the per-page demos) so a page can
 * host both without name collisions; the two runs are independent.
 */
export const MovieDemoHost = (superClass) =>
  class extends superClass {
    constructor() {
      super();
      this._movieRun = null;
      this._movieStarting = false;
      this._movieError = "";
      this._movieNavHandler = null;
      this._movieResetHandler = null;
      this._movieStorageHandler = null;
      // The token of the run this host started/re-hosted; it rides inside the
      // persisted state so a reset (or another tab's fresh run) can make this
      // host's run notice it no longer owns the stored progress (issue #244).
      this._movieRunToken = "";
      // Bumped by every demo reset; an in-flight start or re-host that loses
      // the race against a reset aborts instead of coming up after it
      // (issue #244).
      this._movieGeneration = 0;
    }

    connectedCallback() {
      super.connectedCallback?.();
      this._movieNavHandler = () => this._onMovieNavigate();
      window.addEventListener("hashchange", this._movieNavHandler);
      this._movieResetHandler = () => this._onDemoReset();
      window.addEventListener(DEMO_RESET_EVENT, this._movieResetHandler);
      // Another tab reset the demo data or replaced/cleared the movie state:
      // this host's run no longer owns the demo (issue #244).
      this._movieStorageHandler = (e) => this._onMovieStorage(e);
      window.addEventListener("storage", this._movieStorageHandler);
      // Re-host an in-progress run that belongs to this page (resume after a
      // navigation or a page reload).
      this._maybeHostMovieDemo();
    }

    disconnectedCallback() {
      super.disconnectedCallback?.();
      if (this._movieNavHandler) {
        window.removeEventListener("hashchange", this._movieNavHandler);
        this._movieNavHandler = null;
      }
      if (this._movieResetHandler) {
        window.removeEventListener(DEMO_RESET_EVENT, this._movieResetHandler);
        this._movieResetHandler = null;
      }
      if (this._movieStorageHandler) {
        window.removeEventListener("storage", this._movieStorageHandler);
        this._movieStorageHandler = null;
      }
      // Persist the run up to this point but do NOT stop it: the next movie
      // page (or a later visit) re-hosts it from localStorage.
      this._persistMovieRun();
      this._movieRun = null;
    }

    /** Which movie page this host is; null means it never hosts the demo. */
    get movieDemoPage() {
      return null;
    }

    get movieDemoTitle() {
      return "Full movie demo";
    }

    get movieDemoSubtitle() {
      return "The Lighthouse — guided, page by page";
    }

    /** The start button — only the start page (project-list) overrides this. */
    get movieDemoStartButton() {
      return nothing;
    }

    /** The control panel, rendered while this page hosts a live run. */
    get movieDemoRunnerPanel() {
      if (!this._movieRun) return nothing;
      return html`
        <div class="movie-demo-host">
          ${this._movieError
            ? html`<div class="error" style="font-size:13px;">${this._movieError}</div>`
            : nothing}
          <demo-runner
            .run=${this._movieRun}
            title=${this.movieDemoTitle}
            subtitle=${this.movieDemoSubtitle}
            @continue=${() => this._movieRun?.continue()}
            @skip=${() => this._movieRun?.skip()}
            @stop=${this._onMovieStop}
            @close=${this._onMovieStop}></demo-runner>
        </div>
      `;
    }

    /** Start a fresh guided movie run from this (start) page. */
    async _onStartMovieDemo() {
      if (this._movieStarting || this._movieRun) return;
      if (!this.movieDemoPage) return;
      this._movieStarting = true;
      this._movieError = "";
      const generation = this._movieGeneration;
      this.requestUpdate?.();
      try {
        const preflight = await this._moviePreflight();
        // A demo reset landed while preflight was in flight: the runs it
        // stopped must not be replaced by this start (issue #244).
        if (generation !== this._movieGeneration) return;
        const scratch = {};
        const token = newMovieRunToken();
        saveMovieState({
          page: this.movieDemoPage,
          doneIds: [],
          scratch,
          startedAt: Date.now(),
          token,
        });
        await this._startMovieRun(preflight, scratch, [], token);
      } catch (err) {
        this._movieError = err instanceof Error ? err.message : String(err);
      } finally {
        this._movieStarting = false;
        this.requestUpdate?.();
      }
    }

    /** The preflight hook — tests override it to hold or fail the pre-start phase. */
    _moviePreflight() {
      return demoPreflight(api);
    }

    /**
     * A demo-data reset was broadcast (docs/demo.md): stop the hosted run so
     * it cannot keep polling, persisting, or navigating onto objects the
     * reset is deleting (issue #244). The stored state is cleared by the
     * reset itself; the run-token guard (D-0043) keeps a late persist from
     * re-creating it.
     */
    _onDemoReset() {
      this._movieGeneration++;
      const run = this._movieRun;
      if (run) {
        run.stop();
        this._movieRun = null;
        this.requestUpdate?.();
      }
    }

    /**
     * Cross-tab reset detection (issue #244): another tab cleared the movie
     * state (a demo reset, or a finished movie) or replaced it with another
     * run's record — this host's run no longer owns the demo, so stop it.
     * The writing tab does not get storage events; its own stop rides the
     * `demo-reset` broadcast.
     */
    _onMovieStorage(e) {
      if (e?.key !== MOVIE_STATE_KEY && e?.key !== DEMO_RESET_KEY) return;
      if (e.key === DEMO_RESET_KEY) {
        this._onDemoReset();
        return;
      }
      if (e.newValue === null) {
        this._onDemoReset();
        return;
      }
      try {
        const s = JSON.parse(e.newValue);
        const token = s && typeof s.token === "string" ? s.token : "";
        if (token !== this._movieRunToken) this._onDemoReset();
      } catch {
        this._onDemoReset();
      }
    }

    /** Re-host the persisted run if it belongs to this page (resume). */
    async _maybeHostMovieDemo() {
      if (!this.movieDemoPage || this._movieRun) return;
      const state = loadMovieState();
      if (!state || state.page !== this.movieDemoPage) return;
      const generation = this._movieGeneration;
      try {
        const preflight = await this._moviePreflight();
        // A demo reset landed while preflight was in flight — the state this
        // re-host was building on was just cleared (issue #244).
        if (generation !== this._movieGeneration) return;
        await this._startMovieRun(
          preflight,
          state.scratch ?? {},
          state.doneIds ?? [],
          state.token,
        );
      } catch (err) {
        this._movieError = err instanceof Error ? err.message : String(err);
      }
    }

    /**
     * Build this page's segment and start a guided run over it. `scratch` is
     * the (possibly restored) cross-page state; `doneIds` are steps already
     * completed on earlier pages (seeded so the engine skips them); `token`
     * identifies this run inside the persisted state (issue #244).
     */
    async _startMovieRun(preflight, scratch, doneIds, token = "") {
      this._movieRunToken = token;
      const steps = movieDemoStepsForPage(this, preflight, this.movieDemoPage);
      if (steps.length === 0) return;
      const run = new DemoRun({
        steps,
        mode: "guided",
        ctx: { api, host: this, mode: "guided", preflight, scratch },
        seed: { doneIds },
        onEvent: (e) => this._onMovieStepEvent(e),
      });
      this._movieRun = run;
      this.requestUpdate?.();
      await run.start();
      this._settleMovieRun();
    }

    /**
     * True when the persisted movie state still belongs to this host's run:
     * it exists (a demo reset or a finished movie clears it) and carries this
     * run's token. Once the run stops owning the state, no write may recreate
     * it — that is what keeps a stale run from re-saving progress a reset
     * cleared, or clobbering another tab's fresh run (issue #244).
     */
    _movieRunOwnsState() {
      const stored = loadMovieState();
      if (!stored) return false;
      return stored.token === this._movieRunToken;
    }

    /**
     * Persist the run's progress (done step ids + live scratch) to
     * localStorage so the next page — or a later visit — can re-host it.
     */
    _persistMovieRun() {
      const run = this._movieRun;
      if (!run || !this.movieDemoPage) return;
      // A finished run's state was already settled by _advanceMovieDemo (which
      // saved the NEXT page, or cleared on the last one) — persisting here
      // would clobber it with this page's id when the hash change / disconnect
      // fires right after the navigation. Failed runs are kept resumable too.
      if (run.finished) return;
      // The state was cleared underneath (a demo reset) or replaced by another
      // run: re-saving would undo the reset's "progress cleared" promise and
      // re-host a stale run on the next movie page (issue #244).
      if (!this._movieRunOwnsState()) return;
      saveMovieState({
        page: this.movieDemoPage,
        doneIds: this._movieDoneIds(run),
        scratch: this._clone(run.ctx.scratch),
        startedAt: loadMovieState()?.startedAt ?? Date.now(),
        token: this._movieRunToken,
      });
    }

    /** Step ids that reached a settled state (done or skipped). */
    _movieDoneIds(run) {
      return run.states
        .filter((s) => s.status === "done" || s.status === "skipped")
        .map((s) => s.id);
    }

    _clone(value) {
      try {
        return JSON.parse(JSON.stringify(value ?? {}));
      } catch {
        return {};
      }
    }

    /**
     * Engine event sink: persist on every completed step, and when the
     * segment is exhausted, auto-navigate to the next movie page (or clear the
     * state on the last one).
     */
    _onMovieStepEvent(e) {
      if (e.type === "step-done" || e.type === "step-skipped") {
        this._persistMovieRun();
      } else if (e.type === "done") {
        this._advanceMovieDemo();
      }
    }

    /**
     * The segment is exhausted. Move to the next movie page that still has
     * pending work, or clear the state when the whole movie is done.
     */
    _advanceMovieDemo() {
      const run = this._movieRun;
      if (!run) return;
      // A reset (or another tab's fresh run) cleared or replaced the stored
      // state: this run no longer owns the demo. Stop it instead of re-saving
      // stale progress or navigating onto objects that no longer exist.
      if (!this._movieRunOwnsState()) {
        run.stop();
        this._movieRun = null;
        this.requestUpdate?.();
        return;
      }
      const doneIds = this._movieDoneIds(run);
      const scratch = this._clone(run.ctx.scratch);
      const next = this._nextPendingPage(doneIds);
      if (!next) {
        clearMovieState();
        this._movieRun = null;
        this.requestUpdate?.();
        return;
      }
      saveMovieState({
        page: next.page,
        doneIds,
        scratch,
        startedAt: loadMovieState()?.startedAt ?? Date.now(),
        token: this._movieRunToken,
      });
      window.location.hash = routeForPage(next.page, scratch);
    }

    /**
     * The first movie page (in pipeline order) that still has a step not in
     * `doneIds`, or null when every step is settled.
     */
    _nextPendingPage(doneIds) {
      const done = new Set(doneIds);
      for (const page of MOVIE_PAGES) {
        const hasPending = movieDemoStepsForPage(this, {}, page.page).some(
          (s) => !done.has(s.id),
        );
        if (hasPending) return page;
      }
      return null;
    }

    /**
     * Navigation: if we are leaving the page that hosts the run, persist it.
     * The run is NOT stopped — the next movie page re-hosts it, and a visit to
     * this page later resumes it.
     */
    _onMovieNavigate() {
      this._persistMovieRun();
    }

    /** The user stopped/declined the run — keep it resumable, drop the panel. */
    _onMovieStop() {
      this._persistMovieRun();
      this._movieRun?.stop();
      this._movieRun = null;
      this.requestUpdate?.();
    }

    /** Finalize the run's panel after start() resolves (paused or finished). */
    _settleMovieRun() {
      const run = this._movieRun;
      if (run && run.finished) {
        // The segment was already complete when we re-hosted (e.g. the user
        // navigated back to a finished page) — advance past it.
        if (!run.failed) this._advanceMovieDemo();
      }
      this.requestUpdate?.();
    }
  };
