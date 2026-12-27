import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { BrowserHost } from "@molis-ai/molis-work-service-browser";
import { browserTransport } from "./fixtures/surface-transport.js";

/*
 * BL-side-browser-stale-frame-after-resize, without a real Chrome: the page drives a stand-in connection that answers like
 * Chrome does (a second start while one is running is refused, "Screencast is already active"), each answer a turn of the
 * event loop later. Two panels attaching at the same moment used to start twice; the second start was refused, the page
 * forgot it was casting, and the next resize started again without stopping, refused again, so new-size frames never came.
 * Here that path fails every run on the old code; the end-to-end case in side-panel-browser.e2e.test.ts stays as the proof
 * against real Chrome.
 */

type Sent = { method: string; params: Record<string, unknown>; sessionId?: string };

class StandInCdp {
  readonly sent: Sent[] = [];
  readonly refused: string[] = [];
  casting: { maxWidth: unknown; maxHeight: unknown } | null = null;
  selection = "";
  /** A navigation is putting the new page in place. */
  swapping = false;
  private pending = 0;
  private readonly heard = new Map<string, Array<(params: Record<string, unknown>, sessionId?: string) => void>>();
  get closed(): boolean {
    return false;
  }
  on(method: string, listener: (params: Record<string, unknown>, sessionId?: string) => void): () => void {
    this.heard.set(method, [...(this.heard.get(method) ?? []), listener]);
    return () => undefined;
  }
  say(method: string, params: Record<string, unknown> = {}): void {
    for (const listener of this.heard.get(method) ?? []) listener(params, "session-1");
  }
  onClose(): () => void {
    return () => undefined;
  }
  close(): void {}
  async send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<Record<string, unknown>> {
    this.sent.push({ method, params, ...(sessionId ? { sessionId } : {}) });
    this.pending++;
    try {
      await new Promise((resolve) => setImmediate(resolve));
      switch (method) {
        case "Target.createTarget":
          return { targetId: "target-1" };
        case "Target.attachToTarget":
          return { sessionId: "session-1" };
        case "Runtime.evaluate":
          return { result: { value: this.selection } };
        case "Page.startScreencast":
          if (this.swapping) {
            this.refused.push(method);
            throw new Error("Not attached to an active page");
          }
          if (this.casting) {
            this.refused.push(method);
            throw new Error("Screencast is already active");
          }
          this.casting = { maxWidth: params.maxWidth, maxHeight: params.maxHeight };
          return {};
        case "Page.stopScreencast":
          this.casting = null;
          return {};
        case "Page.getNavigationHistory":
          return { currentIndex: 0, entries: [] };
        default:
          return {};
      }
    } finally {
      this.pending--;
    }
  }
  /** Every command sent so far has been answered, and nothing new was sent while waiting a few more turns. */
  async settled(): Promise<void> {
    for (let quiet = 0; quiet < 5; ) {
      const before = this.sent.length;
      await new Promise((resolve) => setImmediate(resolve));
      quiet = this.pending === 0 && this.sent.length === before ? quiet + 1 : 0;
    }
  }
}

type Running = Awaited<ReturnType<BrowserHost["browser"]>>;
class StandInHost extends BrowserHost {
  constructor(
    homeDirectory: string,
    private readonly cdp: StandInCdp,
  ) {
    super({ homeDirectory });
  }
  override async browser(): Promise<Running> {
    // The page only reads `cdp` from what the host runs; nothing is launched.
    return Object.assign(Object.create(null), { cdp: this.cdp, engine: "stand-in", downloads: "", child: null });
  }
}

const listener = () => ({ state: () => undefined, frame: () => undefined });

test("browser shutdown collects a launch that began during an idle restart", async t => {
  const { host, holdNext } = await browserTransport(t);
  const barrier = holdNext("Target.setDiscoverTargets");
  const restarting = host.restart();
  const starting = host.browser();
  await restarting;
  await barrier.reached;
  const closing = host.close();
  barrier.release();
  const { child, cdp } = await starting;
  try {
    await closing;
    assert.equal(cdp.closed, true);
    assert.ok(child.exitCode !== null || child.signalCode !== null);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  }
});

test("browser shutdown waits for a restart already stopping the first launch", async t => {
  const { host, holdNext, frames } = await browserTransport(t);
  const launch = holdNext("Target.setDiscoverTargets");
  const starting = host.browser();
  await launch.reached;
  const stop = holdNext("Browser.close");
  const restarting = host.restart();
  const closing = host.close();
  launch.release();
  const { child, cdp } = await starting;
  let exitedAtClose = false;
  const closed = closing.then(() => { exitedAtClose = child.exitCode !== null || child.signalCode !== null; });
  await stop.reached;
  stop.release();
  await Promise.all([restarting, closed]);
  assert.equal(exitedAtClose, true);
  assert.equal(cdp.closed, true);
  assert.equal(frames.filter(frame => frame.method === "Browser.close").length, 1);
});

test("browser launch reaps the child when the PID file cannot be written", async t => {
  const home = await mkdtemp(join(tmpdir(), "browser-pid-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, "browser", "browser.pid"), { recursive: true });
  const host = new BrowserHost({ homeDirectory: home, locate: () => ({ path: "stand-in", name: "Fixture" }) });
  const child = Object.assign(new EventEmitter(), {
    pid: 42, exitCode: null, signalCode: null,
    kill() { setImmediate(() => child.emit("exit")); },
  });
  let exited = false;
  child.once("exit", () => { exited = true; });
  const spawn = t.mock.method(childProcess, "spawn", () => child);
  syncBuiltinESMExports();
  try {
    await assert.rejects(host.browser(), { code: "EISDIR" });
    assert.equal(exited, true);
  } finally { spawn.mock.restore(); syncBuiltinESMExports(); await host.close(); }
});

for (const failure of ["Target.attachToTarget", "Page.enable"]) {
  test(`browser page closes its unowned target on ${failure} failure before retry`, async t => {
    const home = await mkdtemp(join(tmpdir(), "browser-target-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const cdp = new StandInCdp(), page = new StandInHost(home, cdp).page("project-1");
    const send = cdp.send.bind(cdp), failed = new Error("CDP failed");
    const targets = new Set<string>();
    let created = 0;
    cdp.send = async (method, params, sessionId) => {
      if (method === "Target.createTarget") {
        const targetId = `page-${++created}`;
        targets.add(targetId);
        return { targetId };
      }
      if (created === 1 && method === failure) throw failed;
      if (method === "Target.closeTarget") targets.delete(String(params?.targetId));
      return send(method, params, sessionId);
    };
    await assert.rejects(page.ensure(), error => error === failed);
    assert.equal(targets.size, 0);
    const next = await page.ensure();
    assert.deepEqual([...targets], [next.targetId]);
    assert.ok(page.owns(next.targetId));
  });
}

test("decision 91: copying a long browser selection keeps the entire CDP result", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-browser-selection-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cdp = new StandInCdp(), page = new StandInHost(home, cdp).page("project-1");
  cdp.selection = "  " + "一行 🙂\r\n".repeat(30_000) + "末尾\n";
  assert.ok(cdp.selection.length > 200_000);
  assert.equal(await page.selectedText(), cdp.selection);
});

test("BL-side-browser-stale-frame-after-resize: two panels attaching at once start one screencast, and a resize restarts it at the new size", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-browser-page-screencast-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cdp = new StandInCdp();
  const page = new StandInHost(home, cdp).page("project-1");

  page.attach(listener(), { width: 800, height: 813, dpr: 1 });
  page.attach(listener(), { width: 800, height: 813, dpr: 1 });
  await cdp.settled();

  const casts = () =>
    cdp.sent
      .filter((sent) => sent.method === "Page.startScreencast" || sent.method === "Page.stopScreencast")
      .map((sent) => sent.method);
  assert.deepEqual(cdp.refused, [], "no start is sent while one is running");
  assert.deepEqual(casts(), ["Page.startScreencast"]);
  assert.deepEqual(cdp.casting, { maxWidth: 800, maxHeight: 813 });

  await page.resize({ width: 800, height: 694, dpr: 1 });
  await cdp.settled();
  assert.deepEqual(cdp.refused, []);
  assert.deepEqual(
    casts(),
    ["Page.startScreencast", "Page.stopScreencast", "Page.startScreencast"],
    "the resize stops the running cast before starting the new one",
  );
  assert.deepEqual(cdp.casting, { maxWidth: 800, maxHeight: 694 }, "frames now come at the new size");
});

for (const [method, params] of [["Page.domContentEventFired", {}], ["Page.frameStoppedLoading", { frameId: "target-1" }]] as const) {
  test(`a panel resized as its page navigates shows the new page, once it is there: ${method}`, async (t) => {
    const home = await mkdtemp(join(tmpdir(), "molis-work-browser-page-screencast-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const cdp = new StandInCdp();
    const page = new StandInHost(home, cdp).page("project-1");
    page.attach(listener(), { width: 320, height: 783, dpr: 1 });
    await cdp.settled();

    cdp.swapping = true;
    await page.resize({ width: 320, height: 610, dpr: 1 });
    await cdp.settled();
    assert.deepEqual([cdp.refused, cdp.casting], [["Page.startScreencast"], null]);

    cdp.swapping = false;
    cdp.say(method, params);
    await cdp.settled();
    assert.deepEqual(cdp.casting, { maxWidth: 320, maxHeight: 610 });
    const starts = cdp.sent.length;
    cdp.say(method, params);
    await cdp.settled();
    assert.equal(cdp.sent.slice(starts).some((sent) => /Screencast/.test(sent.method)), false, "one that runs is left alone");
  });
}

test("P1-12: resize rejects when Emulation.setDeviceMetricsOverride fails and keeps applied pixelRatio/viewport unchanged", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-browser-page-dpr-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cdp = new StandInCdp();
  const send = cdp.send.bind(cdp);
  let failOverride = false;
  cdp.send = async (method, params, sessionId) => {
    if (method === "Emulation.setDeviceMetricsOverride" && failOverride) throw new Error("setDeviceMetricsOverride rejected");
    return send(method, params, sessionId);
  };
  const page = new StandInHost(home, cdp).page("project-1");
  page.attach(listener(), { width: 800, height: 600, dpr: 1 });
  await cdp.settled();
  assert.equal(page.pixelRatio, 1);
  assert.deepEqual(page.snapshot().viewport, { width: 800, height: 600 });

  failOverride = true;
  await assert.rejects(page.resize({ width: 900, height: 700, dpr: 2 }), /setDeviceMetricsOverride rejected/);
  assert.equal(page.pixelRatio, 1, "failed override must not advance applied pixelRatio");
  assert.deepEqual(page.snapshot().viewport, { width: 800, height: 600 }, "failed override must keep applied viewport");

  failOverride = false;
  await page.resize({ width: 900, height: 700, dpr: 2 });
  assert.equal(page.pixelRatio, 2, "successful override advances applied pixelRatio");
  assert.deepEqual(page.snapshot().viewport, { width: 900, height: 700 });
});
