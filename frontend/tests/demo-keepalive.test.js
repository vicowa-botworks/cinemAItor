import { assertEquals } from "jsr:@std/assert";
import { describe, it } from "jsr:@std/testing/bdd";
import {
  DEMO_RESET_EVENT,
  DEMO_RESET_KEY,
  DemoHost,
  installDemoResetStorageGuard,
  stopAllLiveDemoRuns,
} from "../src/components/demo-host.js";

// Apply the mixin to a bare base class so the keep-alive lifecycle can be
// exercised without Lit/DOM. Only the connect/disconnect/stop paths are under
// test; the Lit render getters (which need a DOM) are never invoked here.
class Base {}
const Host = DemoHost(Base);

function mockWindow() {
  globalThis.window = {
    location: { hash: "" },
    addEventListener() {},
    removeEventListener() {},
  };
}

// A stand-in for a live DemoRun exposing just the surface the mixin touches:
// finished/stopped flags, a ctx, and stop().
function fakeRun({ finished = false, stopped = false } = {}) {
  return {
    finished,
    stopped,
    ctx: { host: null },
    stop() {
      this.stopped = true;
    },
  };
}

let keySeq = 0;
function makeHost(key) {
  mockWindow();
  const h = new Host();
  h.requestUpdate = () => {};
  if (key !== undefined) {
    Object.defineProperty(h, "demoKeepAliveKey", {
      value: key,
      configurable: true,
    });
  }
  return h;
}

describe("DemoHost keep-alive across navigation (issue #197)", () => {
  it("a keep-alive host parks a live run on disconnect without stopping it", () => {
    const key = `k-park-${keySeq++}`;
    const host = makeHost(key);
    const run = fakeRun();
    host._demoRun = run;

    host.disconnectedCallback();

    assertEquals(run.stopped, false, "a keep-alive run must not be stopped");
    assertEquals(host._demoRun, null, "the field is cleared on disconnect");
  });

  it("the next mount of the same page reattaches the parked run", () => {
    const key = `k-reattach-${keySeq++}`;
    const first = makeHost(key);
    const run = fakeRun();
    first._demoRun = run;
    first.disconnectedCallback();

    const second = makeHost(key);
    second.connectedCallback();

    assertEquals(second._demoRun, run, "the live run is readopted");
    assertEquals(run.ctx.host, second, "the run's ctx points at the live page");
  });

  it("a default host (no key) stops its run on disconnect", () => {
    const host = makeHost(undefined); // demoKeepAliveKey defaults to ""
    const run = fakeRun();
    host._demoRun = run;

    host.disconnectedCallback();

    assertEquals(run.stopped, true, "a page-bound run is stopped");
    assertEquals(host._demoRun, null);
  });

  it("a finished run is not parked, so a remount shows nothing", () => {
    const key = `k-finished-${keySeq++}`;
    const first = makeHost(key);
    const run = fakeRun({ finished: true });
    first._demoRun = run;
    first.disconnectedCallback();

    const second = makeHost(key);
    second.connectedCallback();

    assertEquals(second._demoRun, null, "a finished run is dropped, not shown");
  });

  it("a stopped run is not parked, so a remount shows nothing", () => {
    const key = `k-stopped-${keySeq++}`;
    const first = makeHost(key);
    const run = fakeRun({ stopped: true });
    first._demoRun = run;
    first.disconnectedCallback();

    const second = makeHost(key);
    second.connectedCallback();

    assertEquals(second._demoRun, null);
  });

  it("stopping a keep-alive run clears it so a remount shows nothing", () => {
    const key = `k-stop-${keySeq++}`;
    const first = makeHost(key);
    const run = fakeRun();
    first._demoRun = run;
    first.disconnectedCallback(); // parked

    // A fresh mount reattaches, then the user stops it from the card.
    const second = makeHost(key);
    second.connectedCallback();
    assertEquals(second._demoRun, run);
    second._demoStop();

    assertEquals(run.stopped, true);

    const third = makeHost(key);
    third.connectedCallback();
    assertEquals(
      third._demoRun,
      null,
      "after an explicit stop the parked run is gone",
    );
  });

  it("a navigation does not stop a keep-alive run", () => {
    const key = `k-nav-${keySeq++}`;
    const host = makeHost(key);
    const run = fakeRun();
    host._demoRun = run;

    host._onDemoNavigate();

    assertEquals(run.stopped, false, "keep-alive hosts defer to disconnect");
    assertEquals(host._demoRun, run, "the run stays attached through nav");
  });

  it("a navigation stops a default (page-bound) run", () => {
    const host = makeHost(undefined);
    const run = fakeRun();
    host._demoRun = run;

    host._onDemoNavigate();

    assertEquals(run.stopped, true);
  });

  it("reattach does not clobber a run already in progress on this page", () => {
    const key = `k-noclobber-${keySeq++}`;
    const parked = fakeRun();
    const stasher = makeHost(key);
    stasher._demoRun = parked;
    stasher.disconnectedCallback();

    const host = makeHost(key);
    const current = fakeRun();
    host._demoRun = current; // a run already started on this page
    host.connectedCallback();

    assertEquals(
      host._demoRun,
      current,
      "the live run wins over the parked one",
    );
  });
});

describe("DemoHost demo-reset stop (issue #244)", () => {
  // A window stub that records listeners so the real event wiring can be
  // exercised (the no-op mockWindow above cannot dispatch back).
  function mockWindowWithListeners() {
    const listeners = new Map();
    globalThis.window = {
      location: { hash: "" },
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener: (type, fn) => {
        const fns = listeners.get(type) ?? [];
        const i = fns.indexOf(fn);
        if (i >= 0) fns.splice(i, 1);
      },
    };
    return {
      dispatch: (type, arg) => {
        for (const fn of listeners.get(type) ?? []) fn(arg);
      },
      listenerCount: (type) => (listeners.get(type) ?? []).length,
    };
  }

  it("a demo-reset event stops the live run on this host", () => {
    const key = `k-reset-${keySeq++}`;
    const win = mockWindowWithListeners();
    const host = new Host();
    host.requestUpdate = () => {};
    Object.defineProperty(host, "demoKeepAliveKey", {
      value: key,
      configurable: true,
    });
    const run = fakeRun();
    host._demoRun = run;
    host.connectedCallback();

    win.dispatch(DEMO_RESET_EVENT);

    assertEquals(run.stopped, true, "the reset stops the live run");
    assertEquals(host._demoRun, null);
    host.disconnectedCallback();
  });

  it("a demo-reset on a fresh host drops a still-parked run under its key", () => {
    const key = `k-reset-parked-${keySeq++}`;
    // Park a run under the key (as a disconnect would).
    const parker = makeHost(key);
    const parked = fakeRun();
    parker._demoRun = parked;
    parker.disconnectedCallback(); // parks it in liveDemoRuns

    // A fresh host for the same key handles the reset; its own _demoRun is
    // null — the parked run must still be found in the registry and stopped.
    const host = makeHost(key);
    host._onDemoReset();

    assertEquals(parked.stopped, true, "the parked run is stopped");
    const third = makeHost(key);
    third.connectedCallback();
    assertEquals(third._demoRun, null, "and nothing is left to reattach");
  });

  it("stopAllLiveDemoRuns stops and clears every parked run", () => {
    const keyA = `k-stopall-a-${keySeq++}`;
    const keyB = `k-stopall-b-${keySeq++}`;
    const runA = fakeRun();
    const runB = fakeRun();
    const hostA = makeHost(keyA);
    hostA._demoRun = runA;
    hostA.disconnectedCallback(); // parked
    const hostB = makeHost(keyB);
    hostB._demoRun = runB;
    hostB.disconnectedCallback(); // parked

    stopAllLiveDemoRuns();

    assertEquals(runA.stopped, true);
    assertEquals(runB.stopped, true);
    const afterA = makeHost(keyA);
    afterA.connectedCallback();
    const afterB = makeHost(keyB);
    afterB.connectedCallback();
    assertEquals(afterA._demoRun, null);
    assertEquals(afterB._demoRun, null);
  });

  it("a reset during preflight aborts an in-flight start", async () => {
    const key = `k-reset-abort-${keySeq++}`;
    const host = makeHost(key);
    let releasePreflight;
    const gate = new Promise((resolve) => {
      releasePreflight = resolve;
    });
    host._demoPreflight = () => gate;

    const starting = host._onStartDemo({ detail: { mode: "auto" } });
    host._onDemoReset(); // the reset lands while preflight is in flight
    releasePreflight();
    await starting;

    assertEquals(host._demoRun, null, "the start did not survive the reset");
    assertEquals(host._demoStarting, false, "the launcher is not left busy");
  });

  it("a storage event for the demo-reset sentinel stops this host's run", () => {
    const key = `k-storage-${keySeq++}`;
    const win = mockWindowWithListeners();
    const host = new Host();
    host.requestUpdate = () => {};
    Object.defineProperty(host, "demoKeepAliveKey", {
      value: key,
      configurable: true,
    });
    const run = fakeRun();
    host._demoRun = run;
    host.connectedCallback();

    // Another tab stamped the reset sentinel.
    win.dispatch("storage", { key: DEMO_RESET_KEY, newValue: "1234" });

    assertEquals(run.stopped, true, "the cross-tab sentinel stops the run");
    assertEquals(host._demoRun, null);
    host.disconnectedCallback();
  });

  it("the module storage guard stops every parked run on the sentinel", () => {
    const keyA = `k-guard-a-${keySeq++}`;
    const keyB = `k-guard-b-${keySeq++}`;
    const runA = fakeRun();
    const runB = fakeRun();
    const hostA = makeHost(keyA);
    hostA._demoRun = runA;
    hostA.disconnectedCallback(); // parked
    const hostB = makeHost(keyB);
    hostB._demoRun = runB;
    hostB.disconnectedCallback(); // parked

    // The import-time guard is a no-op under Deno (no window at import);
    // install one against a recording window, then deliver the sentinel
    // write another tab's reset stamped.
    const win = mockWindowWithListeners(); // sets globalThis.window
    installDemoResetStorageGuard(); // registers on it
    win.dispatch("storage", { key: DEMO_RESET_KEY, newValue: "1234" });

    assertEquals(runA.stopped, true, "parked run A is stopped");
    assertEquals(runB.stopped, true, "parked run B is stopped");
    const afterA = makeHost(keyA);
    afterA.connectedCallback();
    assertEquals(afterA._demoRun, null, "and nothing is left to reattach");
  });
});
