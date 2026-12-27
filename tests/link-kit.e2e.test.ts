import assert from "node:assert/strict";
import test from "node:test";
import type { ChromeHarness, ChromePage } from "@molis-ai/molis-work-test-kit/browser";
import { assistantInput, browsers, discussion, homes } from "./fixtures/discussion-page.js";
import { untilPasses } from "./fixtures/until-passes.js";

const board = ".mw-link-board iframe";
const ready = `document.querySelector('${board}[aria-busy=false]')`;
const picker = ".mw-link-dialog[open]:not(.mw-link-board)";

/** Inspect the opaque frame in its own browser context. Input is delivered to the visible page at the measured points. */
async function canvas(page: ChromePage, browser: ChromeHarness) {
  await page.wait(ready, { timeoutMs: 20000 });
  const url = await page.evaluate<string>(`document.querySelector('${board}').src`);
  const { targetInfos } = await browser.command<{ targetInfos: { type: string; url: string; targetId: string }[] }>("Target.getTargets");
  const child = targetInfos.find(target => target.type === "iframe" && target.url === url);
  const frame = child ? await browser.page(child.targetId) : page;
  interface Tree { frame: { id: string; url: string }; childFrames?: Tree[] }
  const { frameTree } = await frame.command<{ frameTree: Tree }>("Page.getFrameTree");
  const context = [frameTree, ...(frameTree.childFrames ?? [])].find(tree => tree.frame.url === url);
  assert.ok(context);
  const { executionContextId } = await frame.command<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId: context.frame.id });
  const read = async <T>(expression: string) => {
    const result = await frame.command<{ result: { value: T }; exceptionDetails?: unknown }>("Runtime.evaluate", { expression, contextId: executionContextId, returnByValue: true });
    assert.equal(result.exceptionDetails, undefined);
    return result.result.value;
  };
  const click = async (selector: string) => {
    const point = await read<{ x: number; y: number }>(`(() => {
      const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    const offset = await page.evaluate<{ x: number; y: number }>(`document.querySelector('${board}').getBoundingClientRect().toJSON()`);
    for (const type of ["mousePressed", "mouseReleased"]) await page.command("Input.dispatchMouseEvent", { type, x: point.x + offset.x, y: point.y + offset.y, button: "left", clickCount: 1 });
  };
  const openFile = async (content: string) => read(`(() => {
    const input = document.querySelector('input.wb-file-input[accept*="json"]');
    const files = new DataTransfer();
    files.items.add(new File([${JSON.stringify(content)}], "board.json", { type: "application/json" }));
    input.files = files.files;
    return input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  return { click, read, openFile };
}

async function projectMenu(page: ChromePage) {
  await page.wait("document.querySelector('[data-bar-menu=projects]')?.checkVisibility({ visibilityProperty: true })");
  await page.click("[data-bar-menu=projects]");
  await page.click("[data-project-panel] [data-link-kit-open]");
}

async function activeController(page: ChromePage) {
  const result = await homes.get(page)!.request("/api/link-kit/active", { method: "POST", body: {} });
  assert.equal(result.status, 200);
  return (await result.json() as { origin: string | null }).origin;
}

test("LKT-03/04/09 Link tools in project and discussion keep a private board, preview only selected text and reuse project copies", { timeout: 120_000 }, async t => {
  let stage = "open project discussion";
  t.after(() => { if (stage) t.diagnostic("Whiteboard step: " + stage); });
  const page = await discussion(t), browser = browsers.get(page)!, host = homes.get(page)!;
  await page.viewport(1280, 860);
  await page.evaluate(`(() => {
    window.quoteCount = 0;
    document.addEventListener("molis:assistant-open", event => {
      if (event.detail?.source?.surface === "whiteboard") window.quoteCount++;
    });
  })()`);
  const receipts: number[] = [], imports: string[] = [];
  await page.command("Network.enable");
  const off = browser.on("Network.responseReceived", ({ response, requestId }, id) => {
    if (id !== page.sessionId) return;
    const { url, status } = response as { url: string; status: number };
    if (url.endsWith("/api/artifacts/import/original")) { receipts.push(status); imports.push(String(requestId)); }
  });
  t.after(off);
  let sends = 0;
  t.after(browser.on("Network.requestWillBeSent", ({ request }, id) => {
    if (id === page.sessionId && (request as { url: string }).url.endsWith("/api/assistant/send")) sends++;
  }));
  const originalWords = "Notes before the whiteboard";
  await page.click(assistantInput);
  await page.command("Input.insertText", { text: originalWords });
  stage = "draw from the discussion toolbar";
  await page.click('[data-link-kit-open]:not([data-project-panel] *)');
  await page.click("[data-link-tool=whiteboard]");
  const editor = await canvas(page, browser);
  assert.equal(await editor.read("window.origin"), "null");
  assert.equal(await activeController(page), null);
  await editor.click("#board-tool-text");
  await editor.click(".wb-ink-canvas");
  await untilPasses(async () => assert.ok(await editor.read("document.activeElement?.matches('.wb-text-pop')")), { timeout: 5000 });
  const sample = "下次访谈保留试用反馈 <test>";
  await page.command("Input.insertText", { text: sample });
  for (const type of ["keyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter" });
  await untilPasses(async () => assert.equal(await editor.read("document.querySelector('.wb-text-content')?.textContent"), sample), { timeout: 5000 });
  stage = "cancel closing, save privately and preview the selected text";
  await page.click(".mw-link-board header button:last-child");
  await page.click(picker + " footer button:first-child");
  await editor.click("#save-board");
  const copy = ".mw-link-board header .mw-btn--secondary";
  await page.wait(`document.querySelector('${copy}')?.checkVisibility()`);
  await editor.click("#send-selection");
  await page.wait(`document.querySelector('${picker} blockquote')`);
  assert.equal(await page.evaluate(`document.querySelector('${picker} blockquote').textContent`), sample);
  await page.click(picker + " footer button:first-child");
  assert.deepEqual(receipts, []);
  assert.equal(await page.evaluate("window.quoteCount"), 0);
  stage = "save the selection twice to the project";
  for (const expected of [201, 200]) {
    await editor.click("#send-selection");
    await page.click(picker + " footer .mw-btn--secondary");
    await page.wait(`!document.querySelector('${picker}')`);
    assert.equal(receipts.at(-1), expected);
  }
  assert.deepEqual(receipts, [201, 200]);
  stage = "hand the selection to the personal assistant draft";
  await editor.click("#send-selection");
  await page.click(picker + " footer .mw-btn--primary");
  await page.wait("window.quoteCount === 1 && !document.querySelector('.mw-link-board[open]')");
  await page.wait("document.querySelector('[data-assistant-context-strip] [data-strip-key^=\"file:open-\"]')?.textContent.includes(t.text('workbench.link.selection'))");
  assert.ok(await page.evaluate("document.querySelector('[data-assistant-composer] [data-composer-receiver]')?.textContent.includes(t.text('workbench.assistant-island.personal'))"));
  assert.equal(await page.evaluate("document.querySelector('" + assistantInput + "').value"), originalWords);
  assert.equal(sends, 0);
  // The open assistant hides the bottom project switcher. Minimize it before returning to the board.
  stage = "minimize the assistant without sending or clearing the draft";
  await page.click("[data-assistant-panel-close]");
  await page.wait("document.querySelector('[data-assistant-panel]')?.hidden");
  assert.equal(await page.evaluate("document.querySelector('" + assistantInput + "').value"), originalWords);
  assert.equal(sends, 0);
  stage = "resume the still-open board from the project menu";
  await projectMenu(page);
  await page.wait("document.querySelector('.mw-link-board[open]')");
  await page.click(".mw-link-board header button:last-child");
  await page.wait("!document.querySelector('.mw-link-board')");
  stage = "reopen the saved board from the project menu";
  await projectMenu(page);
  await page.click("[data-link-tool=whiteboard]");
  const reopened = await canvas(page, browser);
  assert.equal(await reopened.read("document.querySelector('.wb-text-content')?.textContent"), sample);
  // Import through the real file control. Preserve the private transcript, exclude it from the project file.
  stage = "import a board with a private transcript";
  const visible = "Planning notes", privateWords = "Private spoken words";
  await reopened.openFile(JSON.stringify({
    format: "molis-link-whiteboard", docVersion: 3, activePageId: "p_one", generation: 0, lamportClock: 1,
    pages: [{ id: "p_one", name: "Planning", kind: "normal", order: 0,
      elements: [{ id: "el_one", authorId: "author", type: "text", text: visible, x: 400, y: 320, color: "#212121", fontSize: 16, clock: 1 }] }],
    aiMeta: { producerName: "Private producer" },
    transcript: [{ uttId: "utt_one", rev: 1, speakerId: "speaker", transcriberId: "speaker", transcribeMode: "self", text: privateWords, isFinal: true }],
  }));
  await untilPasses(async () => assert.equal(await reopened.read("document.querySelector('.wb-text-content')?.textContent"), visible), { timeout: 5000 });
  await page.wait(`document.querySelector('${copy}').hidden`);
  await reopened.click("#save-board");
  await page.wait(`!document.querySelector('${copy}').hidden`);
  stage = "confirm a project copy and verify its downloadable content";
  await page.click(copy);
  await page.click(picker + " footer .mw-btn--primary");
  await page.wait(`!document.querySelector('${picker}')`);
  assert.deepEqual(receipts, [201, 200, 201]);
  const { body } = await page.command<{ body: string }>("Network.getResponseBody", { requestId: imports.at(-1) });
  const project = await page.evaluate<string>("document.body.dataset.projectId");
  const download = await host.request("/projects/" + project + "/api/artifacts/versions/" + JSON.parse(body).version_uuid + "/file");
  assert.equal(download.status, 200);
  const shared = await download.text();
  assert.ok(shared.includes(visible) && !shared.includes(privateWords));
  assert.equal(JSON.parse(shared).aiMeta, undefined);
  stage = "verify the private draft still carries its transcript";
  const draft = await page.evaluate<string>(`(async () => {
    const name = (await caches.keys()).find(name => name.endsWith(':link-board:' + encodeURIComponent(document.body.dataset.projectId) + ':drafts'));
    return (await (await caches.open(name)).match('/.molis-draft/whiteboard')).text();
  })()`);
  assert.equal(JSON.parse(draft).transcript[0].text, privateWords);
  // Only successful import into the actual canvas emits the next dirty change.
  stage = "import the shared file back into the real canvas";
  await reopened.openFile(shared);
  await page.wait(`document.querySelector('${copy}').hidden`);
  assert.equal(await reopened.read("document.querySelector('.wb-text-content')?.textContent"), visible);
  for (const width of [600, 390]) {
    stage = "check the board at " + width + " px";
    await page.viewport(width, 800);
    await page.wait("window.innerWidth === " + width);
    assert.ok(await page.evaluate("document.querySelector('.mw-link-board').scrollWidth <= innerWidth"));
    assert.ok(await reopened.read("document.querySelector('#save-board').checkVisibility()"));
  }
  stage = "discard the unsaved import on a narrow screen";
  await page.click(".mw-link-board header button:last-child");
  await page.click(picker + " footer .mw-btn--danger");
  await page.wait("!document.querySelector('.mw-link-board')");
  assert.equal(await activeController(page), null);
  assert.equal(sends, 0);
  stage = "";
});

test("LKT-05 each project tool opens a local connection form without contacting the service", { timeout: 120_000 }, async t => {
  let stage = "open the project menu";
  t.after(() => { if (stage) t.diagnostic("Connection form step: " + stage); });
  const page = await discussion(t), browser = browsers.get(page)!;
  await page.viewport(1280, 860);
  await projectMenu(page);
  assert.equal(await activeController(page), null);
  const fetchLocal = globalThis.fetch;
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!["127.0.0.1", "localhost"].includes(url.hostname)) {
      attempts++;
      return Response.json({}, { status: 503 });
    }
    return fetchLocal(input, init);
  });
  for (const tool of ["transfer", "remote", "meeting"]) {
    stage = "open " + tool + " from Work";
    await page.click("[data-link-tool=" + tool + "]");
    await page.wait(`document.querySelector('${picker} a[target=_blank]')`);
    const url = new URL(await page.evaluate<string>(`document.querySelector('${picker} a[target=_blank]').href`));
    if (tool === "meeting") assert.ok(await page.evaluate("document.querySelector('.mw-link-dialog[open]').textContent.includes(t.text('workbench.link.meeting-return'))"));
    assert.equal(url.origin, await activeController(page));
    assert.equal(url.searchParams.get("tool"), tool);
    // Attach the test browser before navigation to keep external sites blocked even on an SDK regression.
    stage = "load the isolated " + tool + " form";
    const window = await browser.page();
    await window.command("Network.enable");
    await window.command("Network.setBlockedURLs", { urls: ["https://*", "wss://*"] });
    await window.command("Page.navigate", { url: url.href });
    const field = tool === "meeting" ? ".meet-join-row input" : ".pairing-form input[name=device]";
    await window.wait(`document.querySelector('${field}')?.checkVisibility()`);
    if (tool !== "meeting") {
      assert.equal(await window.evaluate("document.querySelector('.pairing-form .scan-alternative, .pairing-form input[type=checkbox]') === null"), true);
      stage = "switch " + tool + " to paste mode";
      await window.click(".pair-methods button:last-child");
      await window.wait("document.querySelector('.pairing-form textarea')?.checkVisibility()");
    }
    stage = "return from " + tool + " to Work";
    await browser.command("Target.closeTarget", { targetId: window.targetId });
    assert.equal(attempts, 0);
    await page.click(picker + " footer button");
  }
  stage = "";
});
