import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { BrowserClientMessage, BrowserLifted } from "@molis-ai/molis-work-contracts/services/browser";
import { BrowserHost } from "@molis-ai/molis-work-service-browser";

// Dragging out of the side panel's browser (119-4), at the Host: what Chrome gives up when a page begins a drag, what the page is given back,
// and that no drag is ever left standing in it. The shapes are Chrome's own (159); context-carry-web.e2e.test.ts has the real one.

type Sent = { method: string; params: Record<string, unknown>; sessionId?: string };
type Handler = (params: Record<string, unknown>, sessionId?: string) => void;

async function openPage(t: TestContext, answers: Record<string, unknown | ((params: Record<string, unknown>) => unknown)> = {}) {
  const sent: Sent[] = [], handlers = new Map<string, Handler>(), lifted: BrowserLifted[] = [];
  const cdp = { closed: false, close: () => undefined, onClose: () => () => undefined,
    on: (method: string, run: Handler) => { handlers.set(method, run); return () => undefined; },
    send: async (method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
      if (method.startsWith("Input.") || method.startsWith("Page.getResource")) sent.push({ method, params, sessionId });
      const answer = answers[method];
      if (answer) return typeof answer === "function" ? answer(params) : answer;
      return method === "Target.createTarget" ? { targetId: "t1" } : method === "Target.attachToTarget" ? { sessionId: params.targetId === "t1" ? "s1" : "s2" } : method === "Page.getNavigationHistory" ? { currentIndex: 0, entries: [] } : {};
    } };
  const home = await mkdtemp(join(tmpdir(), "browser-drag-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const host = new BrowserHost({ homeDirectory: home });
  t.mock.method(host, "browser", async () => ({ cdp, engine: "stand-in", downloads: "", child: null }));
  const page = host.page("p1"), leave = page.attach({ state: () => undefined, frame: () => undefined, lifted: what => { lifted.push(what); } }, { width: 800, height: 600, dpr: 1 });
  await page.ensure();
  handlers.get("Page.frameNavigated")!({ frame: { id: "t1", url: "https://example.com/list" } }, "s1");
  const mouse = (event: "down" | "move" | "up", x: number, y: number) => page.input({ type: "mouse", event, x, y, button: "left", buttons: event === "up" ? 0 : 1, click_count: 1, modifiers: 0 } as Extract<BrowserClientMessage, { type: "mouse" }>);
  /** Each input told to the page, in short, since the last time. */
  const told = () => sent.splice(0).map(({ method, params }) => method === "Input.setInterceptDrags" ? `intercept:${params.enabled}` : `${params.type}@${params.x},${params.y}`);
  const began = (items: object[], sessionId = "s1") => handlers.get("Input.dragIntercepted")!({ data: { items, dragOperationsMask: -1 } }, sessionId);
  return { page, mouse, told, began, lifted, leave, sent, tick: () => new Promise(resolve => setImmediate(resolve)) };
}

const LINK = [{ mimeType: "text/uri-list", data: "https://example.com/a", title: "报名\n说明" }, { mimeType: "text/plain", data: "https://example.com/a" }, { mimeType: "text/html", data: "<a href=\"https://example.com/a\">报名说明</a>" }];

test("over the page every step of its drag is given back to it, and it is let go there", async t => {
  const { mouse, told, began, lifted } = await openPage(t);
  await mouse("down", 10, 10);
  await mouse("move", 14, 12);
  assert.deepEqual(told(), ["intercept:true", "mousePressed@10,10", "mouseMoved@14,12"]);
  began([{ mimeType: "application/x-own", data: "42" }, { mimeType: "text/plain", data: "一张卡片" }]);
  assert.deepEqual(lifted, [{ page: { url: "https://example.com/list", title: "" }, text: "一张卡片" }]);
  await mouse("move", 20, 20);
  await mouse("move", 30, 20);
  await mouse("move", -1, -1);
  await mouse("move", -1, -1);
  await mouse("move", 40, 20);
  assert.deepEqual(told(), ["dragEnter@20,20", "dragOver@20,20", "dragOver@30,20", "dragOver@-1,-1", "dragEnter@40,20", "dragOver@40,20"], "it is told once that the pointer has left it");
  await mouse("up", 41, 20);
  assert.deepEqual(told(), ["dragOver@41,20", "drop@41,20", "dragCancel@10,10", "intercept:false", "mouseReleased@41,20"]);
  await mouse("move", 50, 20);
  assert.deepEqual(told(), ["mouseMoved@50,20"], "the pointer is the page's again");
});

test("a drag is called off however it ends: let go elsewhere, given up by whoever held it, or begun after the button was up", async t => {
  const { mouse, told, began, lifted, leave, tick } = await openPage(t);
  await mouse("down", 10, 10);
  began(LINK);
  told();
  await mouse("up", -1, -1);
  assert.deepEqual(told(), ["dragCancel@10,10", "intercept:false", "mouseReleased@-1,-1"], "where it was pressed: a frame of another site hears it only there");

  // Chrome says so only after the button is up: nobody carries it.
  lifted.length = 0;
  began(LINK);
  await tick();
  assert.deepEqual([told(), lifted], [["dragCancel@10,10"], []]);

  // The next press finds one that was left standing.
  await mouse("down", 10, 10);
  began(LINK);
  told();
  await mouse("down", 12, 10);
  assert.deepEqual(told(), ["dragCancel@10,10", "intercept:false", "intercept:true", "mousePressed@12,10"]);
  began(LINK);
  told();
  leave();
  await tick();
  await tick();
  assert.deepEqual(told(), ["dragCancel@12,10", "intercept:false"], "the panel has gone");
});

/** The page around a frame of another site that fills its first 50 by 50 pixels. */
const FRAMED = { "Runtime.evaluate": ({ expression }: Record<string, unknown>) => {
  const [, x, y] = /\)\((-?\d+), (-?\d+)\)$/u.exec(String(expression)) ?? [];
  return { result: { value: Number(x) < 50 && Number(y) < 50 ? JSON.stringify({ left: 0, top: 0, right: 50, bottom: 50 }) : null } };
} };

test("nothing goes from one site to another within a page: a frame of another site keeps its own drag, and hears of no other", async t => {
  const { mouse, told, began } = await openPage(t, FRAMED);
  await mouse("down", 10, 10);
  began(LINK);
  told();
  await mouse("move", 40, 40);
  await mouse("move", 60, 40);
  await mouse("up", 60, 40);
  assert.deepEqual(told(), ["dragEnter@40,40", "dragOver@40,40", "dragOver@-1,-1", "dragCancel@10,10", "intercept:false", "mouseReleased@60,40"], "the page around it is not let go on");

  await mouse("down", 100, 100);
  began(LINK);
  told();
  await mouse("move", 90, 100);
  await mouse("move", 40, 40);
  await mouse("up", 40, 40);
  assert.deepEqual(told(), ["dragEnter@90,100", "dragOver@90,100", "dragOver@-1,-1", "dragCancel@100,100", "intercept:false", "mouseReleased@40,40"], "nor is the frame");
});

test("a window that closes takes what was held on it along: the page below is pressed and moved over as ever", async t => {
  const { page, mouse, told, began, sent, tick } = await openPage(t);
  await page.adoptPopup("t2");
  await mouse("down", 10, 10);
  began(LINK, "s2");
  await mouse("move", 20, 20);
  assert.equal(sent.at(-1)!.sessionId, "s2");
  page.targetGone("t2", false);
  await tick();
  told();
  await mouse("move", 30, 30);
  await mouse("up", 30, 30);
  await mouse("down", 31, 30);
  assert.ok(sent.every(one => one.sessionId === "s1"));
  assert.deepEqual(told(), ["mouseMoved@30,30", "mouseReleased@30,30", "intercept:true", "mousePressed@31,30"]);
});

test("what is lifted: a link by its name, words, a picture; nothing that is no address of the web passes for a link", async t => {
  const { mouse, began, lifted } = await openPage(t), page = { url: "https://example.com/list", title: "" };
  await mouse("down", 10, 10);
  const lift = (items: object[]) => { lifted.length = 0; began(items); const [{ picture, ...what } = { picture: undefined }] = lifted; return { ...what, ...(picture ? { picture: true } : {}) }; };
  const picture = (src: string) => ({ mimeType: "text/html", data: `<img id="a" src="${src}" alt="地图">` });
  assert.deepEqual(lift(LINK), { page, link: { url: "https://example.com/a", title: "报名 说明" } });
  assert.deepEqual(lift([{ mimeType: "text/html", data: "<b>东门</b>" }, { mimeType: "text/plain", data: "东门\n 集合" }]), { page, text: "东门\n 集合" }, "as written");
  assert.deepEqual(lift([{ mimeType: "text/uri-list", data: "https://example.com/m.png", title: "地图" }, picture("https://example.com/m.png?a=1&amp;b=2")]), { page, link: { url: "https://example.com/m.png", title: "地图" }, picture: true });
  assert.deepEqual(lift([{ mimeType: "text/uri-list", data: "data:image/png;base64,AAAA", title: "地图" }, picture("data:image/png;base64,AAAA")]), { page, link: { url: page.url, title: "地图" }, picture: true }, "one written into the page leads back to the page");
  assert.deepEqual(lift([{ mimeType: "text/uri-list", data: "javascript:alert(1)", title: "点我" }, { mimeType: "text/plain", data: "javascript:alert(1)" }]), { page, text: "javascript:alert(1)" });
  assert.deepEqual(lift([{ mimeType: "application/x-own", data: "42" }]), {}, "only the page can do anything with it");
  // The page writes the markup, at any length: what is no lone picture is told at once.
  const started = performance.now();
  for (const html of ["<img" + ' src="a"'.repeat(60_000), "<img" + " ".repeat(200_000), `<img src="${"a".repeat(400_000)}`, "<meta ".repeat(60_000), `<img src="https://example.com/a.png"><script>`]) {
    assert.equal("picture" in lift([{ mimeType: "text/uri-list", data: "https://example.com/a.png" }, { mimeType: "text/html", data: html }]), false);
  }
  assert.ok(performance.now() - started < 2_000);
});

test("a picture is the one the page has loaded, named as the kind it is, and only as long as it is the one that was lifted", async t => {
  const tree = { frameTree: { frame: { id: "top" }, resources: [], childFrames: [{ frame: { id: "inner" }, resources: [{ url: "https://example.com/%E5%9C%B0%E5%9B%BE.php?id=1", type: "Image", mimeType: "image/jpeg" }, { url: "https://example.com/app.js", mimeType: "text/javascript" }] }] } };
  const { page, mouse, began, lifted, sent } = await openPage(t, { "Page.getResourceTree": tree, "Page.getResourceContent": { content: "/9j/", base64Encoded: true } });
  await mouse("down", 10, 10);
  const lift = (src: string) => { began([{ mimeType: "text/uri-list", data: src }, { mimeType: "text/html", data: `<img src="${src}">` }]); return lifted.at(-1)!.picture!; };
  // What is on show is not always what the markup says first: a page offers several, or something small until the picture is in.
  const offered = (address: string, markup: string) => { began([{ mimeType: "text/uri-list", data: address }, { mimeType: "text/html", data: markup }]); return page.picture(lifted.at(-1)!.picture!); };
  const SMALL = "data:image/gif;base64,R0lGODlhAQABAAAAACw=", loaded = "https://example.com/%E5%9C%B0%E5%9B%BE.php?id=1";
  assert.equal((await offered(loaded, `<img src="${SMALL}" srcset="${loaded} 1x">`)).name, "地图.jpg");
  assert.equal((await offered("https://example.com/full", `<img alt="a &gt; b" src="https://example.com/small.png" srcset="/none.png 1x, ${loaded.replace("https://example.com", "")} 2x">`)).name, "地图.jpg", "in a link the address is the link's");
  assert.equal((await offered("https://example.com/full", `<img src="${SMALL}">`)).mime, "image/gif");
  const key = lift("https://example.com/%E5%9C%B0%E5%9B%BE.php?id=1");
  sent.length = 0;
  assert.deepEqual(await page.picture(key), { name: "地图.jpg", mime: "image/jpeg", bytes_base64: "/9j/" });
  assert.deepEqual(sent.at(-1)!.params, { frameId: "inner", url: "https://example.com/%E5%9C%B0%E5%9B%BE.php?id=1" });
  assert.deepEqual(await page.picture(lift("data:image/svg+xml,%3Csvg/%3E")), { name: "image.svg", mime: "image/svg+xml", bytes_base64: Buffer.from("<svg/>").toString("base64") });
  assert.equal((await page.picture(lift("data:image/svg+xml,<svg width='100%' height='1'/>"))).bytes_base64, Buffer.from("<svg width='100%' height='1'/>").toString("base64"));
  await assert.rejects(page.picture(key), { code: "browser.load_failed" });
  await assert.rejects(page.picture(lift("https://example.com/app.js")), { code: "browser.load_failed" }, "what the page loaded as something else is no picture");
  await assert.rejects(page.picture(lift("https://elsewhere.example/x.png")), { code: "browser.load_failed" });
});
