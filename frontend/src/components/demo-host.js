import { html, nothing } from "lit";
import { api } from "../api.js";
import { demoPreflight } from "./demo-content.js";
import { DemoRun } from "./demo-engine.js";
import "./demo-launcher.js";
import "./demo-runner.js";

/**
 * Runs kept alive across a route change, keyed by the host's
 * `demoKeepAliveKey`. A run parked here keeps executing while its host page is
 * unmounted; the next time that page mounts it is reattached (see
 * `_reattachLiveDemo`). Module-level so it outlives the page component, which
 * the router tears down on every navigation.
 */
const liveDemoRuns = new Map();

/**
 * The window event a demo-data reset broadcasts before it clears the saved
 * state (docs/demo.md). Both demo mixins listen for it and stop whatever run
 * they host, so a reset can't be undone by a run that was still polling —
 * and an in-flight start that loses the race against the reset is aborted
 * via the generation counters (issue #244).
 */
export const DEMO_RESET_EVENT = "demo-reset";

/**
 * The localStorage key a demo-data reset stamps with a timestamp. Other tabs
 * learn about the reset through the `storage` event on this key (and on the
 * movie-state key being cleared) and stop their own runs — the same-tab
 * broadcast above does not cross tab boundaries (issue #244).
 */
export const DEMO_RESET_KEY = "cinemaitor:demo-reset";

/**
 * Stop and drop every parked keep-alive run. The reset path calls this so a
 * run parked under any host key dies with the demo data it was working on —
 * module-level because the registry outlives the page components.
 */
export function stopAllLiveDemoRuns() {
  for (const run of liveDemoRuns.values()) run.stop();
  liveDemoRuns.clear();
}

/**
 * Watch for the demo-reset sentinel written by another tab and stop every
 * parked run here. Installed once at import (every tab loads the demo pages
 * at boot); a no-op where there is no window (tests, SSR).
 */
export function installDemoResetStorageGuard() {
  window.addEventListener("storage", (e) => {
    if (e?.key === DEMO_RESET_KEY) stopAllLiveDemoRuns();
  });
}

if (
  typeof window !== "undefined" && typeof window.addEventListener === "function"
) {
  installDemoResetStorageGuard();
}

/**
 * DemoHost — mixin that adds the demo-mode entry point to a page component
 * (docs/demo.md).
 *
 * Host contract:
 *   - `demoTitle` — a string (property or getter) shown on the control panel.
 *   - `demoSubtitle` — optional string (e.g. the object the demo works on).
 *   - `buildDemoSteps(mode, preflight)` — the ordered engine steps for the
 *     page. Steps are plain functions that drive the page's real handlers
 *     (its own methods, its form elements), so both modes run the same step
 *     list — the engine differs: auto runs the steps back to back, guided
 *     pauses after each prepare so the user can edit anything before
 *     continuing.
 *
 * The host renders:
 *   - `${this.demoLauncher}` — the demo launcher (put it in the page header),
 *   - `${this.demoRunnerPanel}` — the control panel while a run is alive.
 *
 * Lifecycle: by default a run that is still alive when the page is disconnected
 * (route change) is stopped — the jobs it queued finish server-side, the
 * narration ends with the page. A host that opts into `demoKeepAliveKey` keeps
 * its run alive across the navigation instead: the run (whose steps must drive
 * the API, not the page's form) keeps executing while the page is gone, and the
 * next time the page mounts the still-running run is reattached so the progress
 * card reappears mid-run (issue #197).
 */
export const DemoHost = (superClass) =>
  class extends superClass {
    constructor() {
      super();
      this._demoRun = null;
      this._demoStarting = false;
      this._demoError = "";
      this._demoNavHandler = null;
      this._demoResetHandler = null;
      this._demoStorageHandler = null;
      // Bumped by every demo reset; an in-flight start that loses the race
      // against a reset aborts instead of replacing the runs it stopped
      // (issue #244).
      this._demoGeneration = 0;
    }

    connectedCallback() {
      super.connectedCallback?.();
      this._demoNavHandler = () => this._onDemoNavigate();
      window.addEventListener("hashchange", this._demoNavHandler);
      this._demoResetHandler = () => this._onDemoReset();
      window.addEventListener(DEMO_RESET_EVENT, this._demoResetHandler);
      // Another tab reset the demo data: stop this host's run too (the
      // module-level guard in this file covers the runs parked with no host
      // mounted) (issue #244).
      this._demoStorageHandler = (e) => {
        if (e?.key === DEMO_RESET_KEY) this._onDemoReset();
      };
      window.addEventListener("storage", this._demoStorageHandler);
      this._reattachLiveDemo();
    }

    disconnectedCallback() {
      super.disconnectedCallback?.();
      if (this._demoNavHandler) {
        window.removeEventListener("hashchange", this._demoNavHandler);
        this._demoNavHandler = null;
      }
      if (this._demoResetHandler) {
        window.removeEventListener(DEMO_RESET_EVENT, this._demoResetHandler);
        this._demoResetHandler = null;
      }
      if (this._demoStorageHandler) {
        window.removeEventListener("storage", this._demoStorageHandler);
        this._demoStorageHandler = null;
      }
      const key = this.demoKeepAliveKey;
      const run = this._demoRun;
      if (key && run && !run.finished && !run.stopped) {
        // Keep it running; the next mount of this page reattaches it.
        liveDemoRuns.set(key, run);
      } else {
        if (key) liveDemoRuns.delete(key);
        run?.stop();
      }
      this._demoRun = null;
    }

    /**
     * Opt into cross-navigation keep-alive by returning a stable non-empty key.
     * Only valid for hosts whose steps drive the API rather than the page's own
     * form (so they can run with the page unmounted) — the Projects-page auto
     * movie demo. Empty (default) keeps the run tied to the page.
     */
    get demoKeepAliveKey() {
      return "";
    }

    /** Readopt a run that survived a navigation to another page and back. */
    _reattachLiveDemo() {
      const key = this.demoKeepAliveKey;
      if (!key || this._demoRun) return;
      const run = liveDemoRuns.get(key);
      if (!run) return;
      if (run.finished || run.stopped) {
        liveDemoRuns.delete(key);
        return;
      }
      run.ctx.host = this; // steps that do reference the host see the live page
      this._demoRun = run;
      this.requestUpdate?.();
    }

    /**
     * The "Demo: auto / guided" launcher, for the page header. A host may set
     * `demoHideGuided` to show only the auto button — the Projects page does,
     * because its guided run is the separate cross-page "Guided movie demo", so
     * a single-page guided button would just be a redundant subset of it.
     */
    get demoLauncher() {
      return html`
        ${this._demoError
          ? html`<div class="error" style="font-size:13px;">${this._demoError}</div>`
          : nothing}
        <demo-launcher
          .busy=${this._demoStarting || Boolean(this._demoRun)}
          .starting=${this._demoStarting}
          .title=${this.demoTitle ?? "Demo"}
          .hideGuided=${this.demoHideGuided === true}
          @start-demo=${this._onStartDemo}></demo-launcher>
      `;
    }

    /** The control panel, rendered while a run is alive (nothing when idle). */
    get demoRunnerPanel() {
      if (!this._demoRun) return nothing;
      return html`
        <demo-runner
          .run=${this._demoRun}
          title=${this.demoTitle ?? "Demo"}
          subtitle=${this.demoSubtitle ?? ""}
          @continue=${() => this._demoRun?.continue()}
          @skip=${() => this._demoRun?.skip()}
          @stop=${this._demoStop}
          @close=${this._demoClose}></demo-runner>
      `;
    }

    /** `start-demo` handler: preflight → build steps → create + start the run. */
    async _onStartDemo(e) {
      const mode = e?.detail?.mode ?? "auto";
      if (this._demoStarting || this._demoRun) return;
      this._demoStarting = true;
      this._demoError = "";
      const generation = this._demoGeneration;
      this.requestUpdate?.();
      try {
        const preflight = await this._demoPreflight();
        // A demo reset landed while preflight was in flight: the runs it
        // stopped must not be replaced by this start (issue #244).
        if (generation !== this._demoGeneration) {
          this._demoStarting = false;
          this.requestUpdate?.();
          return;
        }
        const steps = this.buildDemoSteps(mode, preflight);
        const run = new DemoRun({
          steps,
          mode,
          ctx: { api, host: this, mode, preflight, scratch: {} },
        });
        this._demoStarting = false;
        this._demoRun = run;
        this.requestUpdate?.();
        await run.start();
      } catch (err) {
        this._demoStarting = false;
        this._demoError = err instanceof Error ? err.message : String(err);
        this.requestUpdate?.();
      }
    }

    /** The preflight hook — tests override it to hold or fail the pre-start phase. */
    _demoPreflight() {
      return demoPreflight(api);
    }

    /**
     * A demo-data reset was broadcast (docs/demo.md): stop this host's run —
     * live or reattached — and drop any parked entry under this host's key,
     * so nothing keeps working on data the reset is deleting (issue #244).
     */
    _onDemoReset() {
      this._demoGeneration++;
      const key = this.demoKeepAliveKey;
      if (key) {
        // A reattached run stays in the registry as well as on the instance,
        // and a still-parked one has no instance at all — drop and stop it.
        const parked = liveDemoRuns.get(key);
        liveDemoRuns.delete(key);
        parked?.stop();
      }
      const run = this._demoRun;
      if (run) {
        run.stop();
        this._demoRun = null;
        this.requestUpdate?.();
      }
    }

    _onDemoNavigate() {
      // A keep-alive host parks its run in `disconnectedCallback` (which fires
      // right after this, once the router swaps the view) — don't stop it here.
      if (this.demoKeepAliveKey) return;
      const run = this._demoRun;
      if (!run) return;
      if (run.finished) {
        this._demoRun = null;
        this.requestUpdate?.();
        return;
      }
      run.stop();
    }

    _demoStop() {
      if (this.demoKeepAliveKey) liveDemoRuns.delete(this.demoKeepAliveKey);
      this._demoRun?.stop();
    }

    _demoClose() {
      if (this.demoKeepAliveKey) liveDemoRuns.delete(this.demoKeepAliveKey);
      this._demoRun?.stop();
      this._demoRun = null;
      this.requestUpdate?.();
    }
  };
