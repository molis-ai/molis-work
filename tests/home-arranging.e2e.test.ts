import assert from "node:assert/strict";
import test from "node:test";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import type { HomeLayoutState } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { todoActions } from "@molis-ai/molis-work-plugin-todo";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { httpsImageProvider } from "./fixtures/https-image-provider.js";
import { saveImageService } from "./fixtures/image-services.js";
import { pageText } from "./fixtures/page-text.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

// Arranging the home as a person does it: with real presses and keys. What a script dispatches skips the order a browser gives a press, the
// change of the field it leaves and the focus it moves, which is where a page that draws itself again loses one of them.

test("a press right after typing does what it says and keeps the words; the keyboard walks the page without being thrown to its top; a step back is offered as a step forward once taken", { timeout: 150_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["todo", "dataset"] }); if (!b) return;
  const project = b.projectId!, endpoint = `/projects/${project}/api/host/surface-home`, reference = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: project });
  await typedActionClient(b.localHost!.actionClient(reference)).invoke(await b.localHost!.localPersonContext(reference), todoActions.create, { title: "问露台能借到几点" });
  const ask = <T>(body: object) => b.evaluate(`molisWorkRequest(${JSON.stringify(endpoint)}, { method: "POST", body: ${JSON.stringify(body)} })`) as Promise<T>;
  const saved = async () => (await ask<HomeLayoutState>({ layout: { change: "read" } })).layout!.blocks;
  const until = async (what: () => Promise<boolean>, say: string) => { for (let tries = 0; tries < 80; tries++) { if (await what()) return; await new Promise(resolve => setTimeout(resolve, 100)); } assert.fail(say); };
  const key = async (name: string, code = 0) => { for (const type of ["rawKeyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code }, b.sessionId); };
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
  await ask({ layout: { change: "save", layout: { blocks: [{ id: "first", kind: "text", body: "先看这里" }, { id: "second", kind: "text", body: "再看这里" }] } } });
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
  await b.waitFor(`document.querySelector('[data-home-cell="first"]') && !document.querySelector('[data-home-control="adjust"]').hidden`, 25_000);
  await b.click('[data-home-control="adjust"]');

  // Typed, then straight to a width: one press, and both are kept.
  await b.click('[data-home-control="cell:open:first"]');
  await b.click('[data-home-cell-name="first"]');
  await b.command("Input.insertText", { text: "交通" }, b.sessionId);
  await b.click('[data-home-control="cell:set:first:width:3"]');
  await b.waitFor(`document.querySelector('[data-home-cell="first"]').dataset.homeWidth === "3" && document.querySelector('[data-home-control="cell:open:first"]').textContent.includes("交通")`, 5_000);
  await until(async () => { const [block] = await saved(); return block?.name === "交通" && block.width === 3; }, "the words and the width are both saved");
  assert.equal(await b.evaluate(`document.activeElement.dataset.homeControl`), "cell:set:first:width:3", "the focus is where the person pressed");

  // By keyboard: one step down passes one block that is on the page, whatever has nothing to show in between.
  await b.evaluate(`document.querySelector('[data-home-grip="first"]').focus()`);
  await key("ArrowDown", 40);
  await b.waitFor(`document.querySelector('[data-home-cell="second"]').compareDocumentPosition(document.querySelector('[data-home-cell="first"]')) & Node.DOCUMENT_POSITION_FOLLOWING`, 5_000);
  assert.equal(await b.evaluate(`document.activeElement.dataset.homeGrip`), "first");
  // Down to the end, one block that is there at a time: a press that passed one with nothing to show would move nothing.
  const order = () => b.evaluate("[...document.querySelectorAll('[data-home-cell][data-home-width]')].map(cell => cell.dataset.homeCell)") as Promise<string[]>;
  const standing = await order();
  assert.ok(standing.length > 2 && standing.at(-1) !== "first", standing.join(" "));
  for (let at = standing.indexOf("first") + 1; at < standing.length; at++) {
    await key("ArrowDown", 40);
    await until(async () => (await order()).indexOf("first") === at, `one press, one block: ${(await order()).join(" ")}`);
  }

  const moved = async () => (await saved()).filter(block => block.id === "first" || block.id === "second").map(block => block.id);
  await until(async () => (await moved()).join(" ") === "second first", "the new order of the text blocks is saved");

  // Put away, the next one has the focus; brought back, it has it itself.
  await b.evaluate(`document.querySelector('[data-home-control="cell:hide:second"]').focus()`);
  await b.evaluate(`document.activeElement.click()`);
  await b.waitFor(`!document.querySelector('[data-home-cell="second"]')`, 5_000);
  assert.equal(await b.evaluate(`document.activeElement.hasAttribute("data-home-grip")`), true);
  await b.evaluate(`(() => { const back = document.querySelector('[data-home-control="cell:show:second"]'); back.focus(); back.click(); })()`);
  await b.waitFor(`document.querySelector('[data-home-cell="second"]') && document.activeElement.dataset.homeGrip === "second"`, 5_000);

  // Carried to the foot of a small window, a cell brings on the ones that were out of sight below.
  await b.setViewport(780, 420);
  const scroll = "document.querySelector('[data-home-scroll]')", mouse = (type: string, x: number, y: number, buttons: number) => b.command("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1 }, b.sessionId);
  const grip = await b.evaluate(`(async () => { ${scroll}.scrollTop = 0; for (let left = 5; left; left--) await new Promise(requestAnimationFrame); const { left, top } = document.querySelector('[data-home-grip]').getBoundingClientRect(); return { x: left + 8, y: top + 8 }; })()`) as { x: number; y: number };
  await mouse("mousePressed", grip.x, grip.y, 1); await mouse("mouseMoved", grip.x + 6, 400, 1);
  await b.waitFor(`${scroll}.scrollTop > 40 && document.querySelector(".home-slot")`, 5_000);
  await key("Escape", 27); await mouse("mouseReleased", grip.x + 6, 400, 0);
  await b.waitFor(`!document.querySelector(".is-carried, .home-slot") && [...document.querySelector("[data-home-groups]").children].every(child => !child.style.order)`);
  await b.setViewport(1440, 900);

  // One step back; from there the way is forward.
  const step = `document.querySelector('.home-edit [data-home-control="layout:undo"]')`;
  await b.waitFor(`${step}?.textContent.trim() === "撤销"`, 5_000);
  await b.click('.home-edit [data-home-control="layout:undo"]');
  await b.waitFor(`!document.querySelector('[data-home-cell="second"]') && ${step}?.textContent.trim() === "重做"`, 10_000);
  assert.equal((await saved()).find(block => block.id === "second")?.hidden, true);
  await b.click('.home-edit [data-home-control="layout:undo"]');
  await b.waitFor(`document.querySelector('[data-home-cell="second"]') && ${step}?.textContent.trim() === "撤销" && document.querySelector('[data-home-status]').textContent.includes("已重做")`, 10_000);
  assert.ok((await saved()).some(block => block.id === "second" && !block.hidden));

  // A failed save offers to discard the local changes and read back the last saved layout.
  await b.evaluate(`(() => { const send = globalThis.fetch; globalThis.restoreFetch = () => { globalThis.fetch = send; }; globalThis.fetch = async (address, init) => typeof init?.body === "string" && init.body.includes('"change":"save"') ? new Response(JSON.stringify({ error: "x", code: "actions.unavailable" }), { status: 503, headers: { "content-type": "application/json" } }) : send(address, init); })()`);
  const before = JSON.stringify(await saved());
  await b.click('[data-home-control="cell:hide:second"]');
  await b.waitFor(`document.querySelector('[data-home-control="layout:save-again"]') && !document.querySelector('[data-home-cell="second"]')`, 10_000);
  const abandon = '.home-edit [data-home-control="layout:abandon"]';
  assert.equal(await b.evaluate(`${step} === null`), true, "ordinary undo would take back a saved change");
  assert.equal(await b.evaluate(`document.querySelector('${abandon}')?.textContent.trim()`), pageText("zh")("workbench.home.layout.abandon"));
  await b.click(abandon);
  await b.waitFor(`document.querySelector('[data-home-cell="second"]') && !document.querySelector('[data-home-control="layout:save-again"]')`, 10_000);
  // Done with customizing, the page still says that something was not saved, and saves it on a press.
  await b.click('[data-home-control="cell:hide:second"]');
  await b.waitFor(`document.querySelector('.home-edit [data-home-control="layout:save-again"]')`, 10_000);
  await b.click('[data-home-control="layout:done"]');
  await b.waitFor(`document.querySelector('[data-home-status] [data-home-unsaved]')?.textContent.trim() && document.querySelector('[data-home-status] [data-home-control="layout:retry"]')`, 5_000);
  await b.evaluate("globalThis.restoreFetch()");
  assert.equal(JSON.stringify(await saved()), before, "nothing that was saved was taken back");
  assert.deepEqual(await moved(), ["second", "first"]);
  await b.click('[data-home-status] [data-home-control="layout:retry"]');
  await b.waitFor(`!document.querySelector('[data-home-unsaved]')`, 10_000);
  assert.equal((await saved()).find(block => block.id === "second")?.hidden, true);
  await b.click('[data-home-control="adjust"]');
  // What the plugins offer could not be read: said where it is missing, with a way to read it again.
  await b.evaluate(`(() => { const send = globalThis.fetch; globalThis.restoreFetch = () => { globalThis.fetch = send; }; globalThis.fetch = async (address, init) => typeof init?.body === "string" && init.body.includes('"available":true') ? new Response(JSON.stringify({ error: "x", code: "actions.unavailable" }), { status: 503, headers: { "content-type": "application/json" } }) : send(address, init); })()`);
  await b.click('[data-home-control="layout:done"]'); await b.click('[data-home-control="adjust"]');
  await b.waitFor(`document.querySelector('.home-add [role="alert"] [data-home-control="add:read-again"]')`, 10_000);
  await b.evaluate("globalThis.restoreFetch()");
  await b.click('[data-home-control="add:read-again"]');
  await b.waitFor(`document.querySelector('.home-add [data-home-control^="add:figure:"]') && !document.querySelector('[data-home-control="add:read-again"]')`, 15_000);

  // Where the page was read from is one line at its foot, and stays open while the page is drawn again.
  const sources = "document.querySelector('[data-home-sources] details')";
  assert.equal(await b.evaluate(`${sources}.open`), false);
  await b.click("[data-home-sources] summary");
  await b.click('[data-home-control="layout:done"]');
  await b.waitFor(`${sources}?.open === true && document.querySelector('[data-home-sources] [data-home-card]')?.checkVisibility()`, 5_000);
});

test("a block is taken by its grip with nothing opened first: the others make way while it is in hand, nothing is saved until it is let go, and one step brings it back", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["todo"] }); if (!b) return;
  const project = b.projectId!, endpoint = `/projects/${project}/api/host/surface-home`;
  const ask = <T>(body: object) => b.evaluate(`molisWorkRequest(${JSON.stringify(endpoint)}, { method: "POST", body: ${JSON.stringify(body)} })`) as Promise<T>;
  const words = (id: string, width?: 3) => ({ id, kind: "text", body: `${id}\n\n${id}\n\n${id}`, ...(width ? { width } : {}) });
  const saved = async () => (await ask<HomeLayoutState>({ layout: { change: "read" } })).layout!.blocks.filter(block => block.kind === "text").map(block => block.id + (block.width ?? 6)).join(" ");
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
  await ask({ layout: { change: "save", layout: { blocks: [words("one"), words("two", 3), words("three", 3)] } } });
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
  await b.waitFor(`document.querySelector('[data-home-cell="three"]')`, 25_000);
  const mouse = (type: string, { x, y }: { x: number; y: number }, buttons: number) => b.command("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1 }, b.sessionId);
  const at = (selector: string, across: number, down: number) => b.evaluate(`(() => { const { left, top, width, height } = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: left + width * ${across}, y: top + height * ${down} }; })()`) as Promise<{ x: number; y: number }>;
  const shown = () => b.evaluate(`[...document.querySelectorAll('[data-home-cell][data-home-width], .home-slot')].filter(cell => !cell.classList.contains("is-carried")).sort((a, b) => a.style.order - b.style.order).map(cell => (cell.dataset.homeCell ?? "place") + cell.dataset.homeWidth).join(" ")`) as Promise<string>;
  assert.equal(await b.evaluate(`document.querySelector('[data-home-grip="three"]').tabIndex`), -1, "a keyboard is not walked through grips on a page that is only read");

  const grip = '[data-home-grip="three"]', from = await at(grip, 0.5, 0.5), beside = await at('[data-home-cell="one"]', 0.95, 0.5);
  await mouse("mouseMoved", from, 0); await mouse("mousePressed", from, 1);
  for (let step = 1; step <= 5; step++) await mouse("mouseMoved", { x: from.x + (beside.x - from.x) * step / 5, y: from.y + (beside.y - from.y) * step / 5 }, 1);
  await b.waitFor(`document.querySelector(".home-slot")?.dataset.homeWidth === "3" && document.querySelector('[data-home-cell="one"]').dataset.homeWidth === "3"`, 5_000);
  assert.equal(await shown(), "one3 place3 two6", "it has a place beside the whole row, and the row it left is whole again");
  assert.equal(await saved(), "one6 two3 three3", "nothing is saved while it is in hand");
  await mouse("mouseReleased", beside, 0);
  await b.waitFor(`!document.querySelector(".home-slot, .is-carried")`, 5_000);
  assert.equal(await b.evaluate(`document.querySelector(".home-groups").classList.contains("is-editing")`), false, "a move is no press on the grip, which would open its look");
  const until = async (line: string) => { for (let tries = 0; tries < 60; tries++) { if (await saved() === line) return; await new Promise(resolve => setTimeout(resolve, 100)); } assert.equal(await saved(), line); };
  await until("one3 three3 two6");
  // The way back stands with what was said about it.
  await b.waitFor(`[...document.querySelectorAll("button")].some(button => button.textContent.trim() === "撤销" && button.checkVisibility())`, 5_000);
  await b.evaluate(`document.querySelector('${grip}').focus()`);
  for (const type of ["rawKeyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent", { type, key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 4 }, b.sessionId);
  await until("one6 two3 three3");

  // The edge between two gives to one what it takes from the other.
  await b.waitFor(`document.querySelector('[data-home-cell="two"]').dataset.homeWidth === "3"`, 5_000);
  const edge = await at('[data-home-resize="two"]', 0.5, 0.5), wider = { x: edge.x + 150, y: edge.y };
  await mouse("mouseMoved", edge, 0); await mouse("mousePressed", edge, 1); await mouse("mouseMoved", { x: edge.x + 60, y: edge.y }, 1); await mouse("mouseMoved", wider, 1); await mouse("mouseReleased", wider, 0);
  await until("one6 two4 three2");
  // A press that goes nowhere opens what can be changed about it, where it stands.
  const still = await at('[data-home-grip="two"]', 0.5, 0.5);
  await mouse("mouseMoved", still, 0); await mouse("mousePressed", still, 1); await mouse("mouseReleased", still, 0);
  await b.waitFor(`document.querySelector('[data-home-cell="two"].is-open .home-cell__options') && document.querySelector('.home-edit [data-home-control="layout:done"]')`, 5_000);
});

test("a plugin's pictures are shown on the home from its own routes, and a press on one opens what it stands for", { timeout: 150_000 }, async t => {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", backend = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file"; resetSecretStoreCache();
  t.after(() => { if (backend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = backend; resetSecretStoreCache(); });
  const reply = Promise.withResolvers<void>();
  const provider = await httpsImageProvider(t, async (request, response) => {
    for await (const _ of request) {}
    await reply.promise;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: [{ b64_json: PNG }] }));
  });
  t.after(() => reply.resolve());
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["todo", "images"] }); if (!b) return;
  const project = b.projectId!, images = builtinPluginUuid("images"), jobs = `/projects/${project}/api/plugins/${images}/jobs`;
  await saveImageService(b.homeDirectory, { name: "生图", base_url: `${provider.origin}/v1`, key: "fixture-only-image-key" });
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
  const { job } = await b.evaluate<{ job: { id: string } }>(`molisWorkRequest(${JSON.stringify(jobs)}, { method: "POST", body: { request_id: crypto.randomUUID(), prompt: "雨后树叶上的水珠" } })`);
  const status = () => b.evaluate<string>(`molisWorkRequest(${JSON.stringify(jobs + "/" + job.id)}).then(result => result.job.status)`);
  await b.evaluate(`molisWorkRequest("/projects/${project}/api/host/surface-home", { method: "POST", body: { layout: { change: "save", layout: { blocks: [{ id: "wall", kind: "figure", plugin_id: "${images}", block_id: "recent", look: "wall" }] } } } })`);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
  await b.waitFor(`document.querySelector('[data-home-cell="wall"] .mw-block__empty')?.checkVisibility()`);
  assert.equal(await status(), "running");
  reply.resolve();
  await t.waitFor(async () => assert.equal(await status(), "succeeded"), { timeout: 30_000 });
  await b.waitFor(`document.querySelector('[data-home-cell="wall"] button[data-presentation-open] img')?.naturalWidth > 0`, 25_000);
  await b.click('[data-home-cell="wall"] button[data-presentation-open]');
  await b.waitFor(`[...document.querySelectorAll('[role="tab"]')].some(tab => tab.textContent.includes("雨后树叶上的水珠"))`, 15_000);
});
