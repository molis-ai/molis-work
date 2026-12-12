import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { BrowserHost } from "@molis-ai/molis-work-app-local-host";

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
  private pending = 0;
  get closed(): boolean {
    return false;
  }
  on(): () => void {
    return () => undefined;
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
          if (this.casting) {
            this.refused.push(method);
            throw new Error("Screencast is already active");
          }
          this.casting = { maxWidth: params.maxWidth, maxHeight: params.maxHeight };
          return {};
        case "Page.stopScreencast":
          this.casting = null;
          return {};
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
