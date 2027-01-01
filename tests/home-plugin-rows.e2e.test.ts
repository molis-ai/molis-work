import assert from "node:assert/strict";
import test from "node:test";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { todoActions } from "@molis-ai/molis-work-plugin-todo";
import { workBriefActions } from "@molis-ai/molis-work-plugin-work-brief";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { goalApplicationFor, seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

test("the brief version and home controls stay reachable in a narrow pane", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["work-brief"] });
  if (!b) return;
  const project = b.projectId!;
  const ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: project });
  const client = typedActionClient(b.localHost!.actionClient(ref)), me = await b.localHost!.localPersonContext(ref);
  await client.invoke(me, workBriefActions.save, { request_id: "first", draft: { claims: [{ text: "Delivery on Friday." }] } });
  await client.invoke(me, workBriefActions.save, { request_id: "second", draft: {
    claims: [{ text: "Delivery delayed by ten days." }, { text: "Confirm the other supplier on Thursday." }],
  } });
  for (const [lang, width, touch] of [["en", 390, false], ["en", 390, true], ["ja", 600, false], ["zh", 390, true]] as const) {
    await b.setViewport(width, 844, touch);
    await b.command("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 1 }, b.sessionId);
    const url = b.origin + "/locale?lang=" + lang + "&next=" + encodeURIComponent("/projects/" + project + "/");
    await b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
    await b.waitFor("document.querySelector('[data-home-version] button')?.checkVisibility()", 30_000);
    // A click helper might scroll a clipped control into view. Check the initial positions.
    const reachable: boolean[] = await b.evaluate<boolean[]>(`[...document.querySelectorAll('.mw-first-page__meta button')].map(button => {
      const r = button.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth &&
        button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })`);
    assert.deepEqual(reachable, [true, true, true, true], lang);
    await b.waitFor(`matchMedia('(pointer: coarse)').matches === ${touch}`);
    const actions: [number, boolean, boolean][] = await b.evaluate<[number, boolean, boolean][]>(`[...document.querySelectorAll('.home-page-actions button')].map(el => {
      const r = el.getBoundingClientRect(), x = r.left + r.width / 2;
      return [${touch} ? el.clientHeight : r.height,
        !${touch} || Math.min(r.width, r.height) >= 44,
        [r.top + 1, r.bottom - 1].every(y => el.contains(document.elementFromPoint(x, y)))];
    })`);
    assert.deepEqual(actions, Array(3).fill([28, true, true]), `${lang} at ${width}, touch=${touch}`);
  }
});

test("retrying an unreadable homepage preview keeps its origin and cannot reopen a dismissed dialog", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals"] });
  if (!b) return;
  const project = b.projectId!;
  goalApplicationFor(b.store, project).goalEvents.createIntent({ project_id: project, actor_kind: "user", actor_id: "goal-browser",
    goal_id: "FREIGHT", title: "Compare quotes", outcome: "Check eight crates", idempotency_key: "preview-freight" });
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
  const title = '[data-home-subject-id="FREIGHT"] .mw-presentation__row-title[aria-haspopup]';
  const preview = "[data-home-peek][open]", retry = preview + ' [data-home-control="retry-peek"]';
  const close = preview + " [data-home-close]";
  await b.waitFor(`document.querySelector('${title}')?.checkVisibility()`, 25_000);
  // Keep the real lookup, but lose its values. In the second round hold the new reply until after dismissal.
  for (const dismiss of [false, true]) {
    await b.evaluate(`(() => {
      const read = Response.prototype.text;
      let first = true;
      Response.prototype.text = async function () {
        const body = await read.call(this);
        if (!this.url.endsWith("/surface-home/click")) return body;
        const result = JSON.parse(body);
        if (result.kind !== "peek") return body;
        if (first) {
          first = false;
          result.row.read = { state: "unreadable" };
          return JSON.stringify(result);
        }
        Response.prototype.text = read;
        if (${dismiss}) await new Promise(resolve => { window.releasePreview = resolve; });
        return body;
      };
    })()`);
    await b.click(title);
    await b.waitFor(`document.querySelector('${retry}')?.checkVisibility()`);
    await b.click(retry);
    if (dismiss) await b.waitFor("typeof window.releasePreview === 'function'");
    else await b.waitFor(`document.querySelector('${preview}')?.innerText.includes("Check eight crates") && !document.querySelector('${retry}')`);
    await b.click(close);
    await b.waitFor(`document.activeElement.matches('${title}')`);
    if (dismiss) {
      await b.click('[data-home-control="adjust"]');
      const editing = `document.querySelector('[data-home-control="layout:done"]')?.checkVisibility()`;
      await b.waitFor(editing);
      await b.evaluate("window.releasePreview(); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
      assert.equal(await b.evaluate(`!!document.querySelector('${preview}')`), false);
      assert.equal(await b.evaluate(editing), true);
    }
  }
});

test("a plugin's section on the home draws as many rows as the person set, fills up what they took off, and says how many more there are", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["todo"] }); if (!b) return;
  const project = b.projectId!, todo = builtinPluginUuid("todo"), endpoint = `/projects/${project}/api/host/surface-home`;
  const ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: project }), client = typedActionClient(b.localHost!.actionClient(ref)), me = await b.localHost!.localPersonContext(ref);
  const ids: string[] = [];
  for (let at = 0; at < 30; at++) ids.push((await client.invoke(me, todoActions.create, { title: `Thing ${at}` })).item.id);
  const section = `[data-home-group="plugin:${todo}"]`, rows = `[...document.querySelectorAll('${section} [data-home-row]')].filter(row => row.checkVisibility()).length`;
  const links = `[...document.querySelectorAll('${section} .mw-first-page__quiet button')].map(button => button.textContent.trim())`;
  const open = async (expected: number) => {
    await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
    await b.waitFor(`${rows} === ${expected}`, 25_000);
  };
  const arrange = (layout: object) => b.evaluate(`molisWorkRequest(${JSON.stringify(endpoint)}, { method: "POST", body: { layout: { change: "save", layout: ${JSON.stringify(layout)} } } }).then(() => true)`);

  await open(5);
  assert.equal(await b.evaluate("document.querySelectorAll('[data-home-group=next], [data-home-next]').length"), 0, "one matter is listed once: no separate next-steps section (decision 132)");
  assert.deepEqual(await b.evaluate(links), ["另有 25 件"]);
  await b.click(`${section} [data-home-control="more:plugin:${todo}"]`);
  await b.waitFor(`${rows} === 20`);
  assert.deepEqual(await b.evaluate(links), ["收起", "另有 10 件"], "what was read opens in place, and the rest is on the plugin's page");

  const block = { id: "rows", kind: "plugin", plugin_id: todo, count: 24 };
  await arrange({ blocks: [block] });
  await open(24);
  assert.deepEqual(await b.evaluate(links), ["另有 6 件"]);
  // A custom count still leaves the default available without resetting the rest of the page.
  await b.click('[data-home-control="adjust"]');
  await b.click('[data-home-control="cell:open:rows"]');
  const count = (value: number) => `[data-home-control="cell:set:rows:count:${value}"]`;
  assert.equal(await b.evaluate(`document.querySelector('${count(24)}')?.ariaPressed`), "true");
  await b.click(count(3));
  await b.waitFor(`document.querySelector('${count(3)}')?.ariaPressed === 'true'`);
  await b.click(count(5));
  await b.waitFor(`document.querySelector('${count(5)}')?.ariaPressed === 'true'`);
  await b.click('[data-home-control="layout:done"]');
  await b.waitFor(`${rows} === 5`);
  await open(5);
  await arrange({ blocks: [block], row_overrides: ids.slice(0, 3).map(id => ({ subject: { kind: "todo_item", id }, hidden: true })) });
  await open(24);
  assert.deepEqual(await b.evaluate(links), ["另有 3 件"], "a row taken off makes room for the next");
  await b.click(`${section} .mw-first-page__quiet button`);
  await b.waitFor(`document.querySelector('iframe[data-plugin-frame="${todo}"]')?.checkVisibility()`, 20_000);
});

test("a create button in the plugin panel whose answer is lost says to check, not that nothing opened", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals", "coding"] });
  if (!b) return;
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/` }, b.sessionId));
  /** Presses the plugin's create button and loses the click, before it is sent or after the Host answered it. */
  const lose = async (plugin: string, requestStage: "Request" | "Response") => {
    const tile = `[data-plugin-tile="${builtinPluginUuid(plugin)}"]`, start = tile + " [data-rail-start]";
    await b.waitFor("document.querySelector('[data-bar-menu=plugins]')?.checkVisibility()", 25_000);
    await b.click("[data-bar-menu=plugins]");
    const text = await b.evaluate<string>(`document.querySelector('${tile} .plugin-rail-item').title`);
    await b.click("[data-plugin-find]");
    await b.command("Input.insertText", { text }, b.sessionId);
    await b.waitFor(`document.querySelector('${start}')?.checkVisibility()`, 25_000);
    await b.command("Fetch.enable", { patterns: [{ urlPattern: "*/surface-home/click", requestStage }] }, b.sessionId);
    const paused = Promise.withResolvers<{ requestId: string; responseStatusCode?: number }>();
    const release = b.on("Fetch.requestPaused", event => paused.resolve(event as { requestId: string; responseStatusCode?: number }));
    await b.click(start);
    const { requestId, responseStatusCode } = await paused.promise;
    await b.command("Fetch.failRequest", { requestId, errorReason: "ConnectionReset" }, b.sessionId);
    release();
    await b.command("Fetch.disable", {}, b.sessionId);
    return responseStatusCode;
  };
  const says = (key: string) => b.waitFor(`document.querySelector('[data-toast].is-visible')?.textContent.trim() === t.text(${JSON.stringify(key)})`);
  assert.equal(await lose("coding", "Response"), 200, "the conversation was created");
  await says("common.request-client.we-can-t-tell-whether-finished-refresh-page");
  // Goals only opens its form: with no answer there is nothing to check, it can be pressed again.
  await lose("goals", "Request");
  await says("common.request-client.can-t-reach-molis-work-service-try-again");
});
