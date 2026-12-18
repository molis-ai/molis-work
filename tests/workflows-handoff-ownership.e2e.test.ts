import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { defineAction } from "@molis-ai/molis-work-plugin-sdk";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import type { Workflow, WorkflowInstance } from "@molis-ai/molis-work-plugin-workflows";
import { openWorkflowsBrowser } from "./fixtures/workflows-browser.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import { openPagesStore, openWorkflowsStore } from "./fixtures/plugin-home-stores.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { openTestShelfStore } from "./shelf-direct-actions.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { workflowChoices } from "./fixtures/workflows-actions.js";
import { pageText } from "./fixtures/page-text.js";

async function handoffs(t: TestContext) {
  const browser = await openWorkflowsBrowser(t, { open: false, chrome });
  await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, browser.sessionId);
  const project = browser.projectId!, path = `/projects/${project}/api/plugins/738c293f-f4f6-4752-9526-2580d65c2ae4/workflows`;
  const source = (await createLocalFeedSourceService(browser.store.db, project).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "handoff-ownership" } })).source;
  const feed = createLocalFeedApplication(browser.store.db);
  const runs: WorkflowInstance[] = [], flows: Workflow[] = [];
  for (const [index, flow] of [browser.a, browser.b].entries()) {
    const marker = index === 0 ? "A" : "B";
    const item = feed.ingestItem({ source, externalId: marker, title: `${marker} 的独立材料`, summary: `${marker} 摘要`, body: `只属于 ${marker} 的原始正文`, occurredAt: new Date().toISOString(), attention: false }).item;
    const updated = (await browser.web.post<{ workflow: Workflow }>(`${path}/${flow.workflow_id}`, {
      chain: { stations: [{ plugin: "feed" }, { plugin: "pages" }], links: [{ kind: "manual", title_template: "", body_template: "", instructions: "" }] } })).workflow;
    flows.push(updated);
    runs.push((await browser.web.post<{ instance: WorkflowInstance }>(`${path}/${updated.workflow_id}/instances`, { item_id: item.item_id })).instance);
  }
  await feed.flushPendingJudgments();
  const store = openWorkflowsStore(browser.homeDirectory, project), pages = openPagesStore(browser.homeDirectory, project);
  t.after(() => { store.close(); pages.close(); });
  await browser.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("workflows")}"]`);
  const directory = async () => {
    if (await browser.frame.evaluate("document.querySelector('[data-workflows=workbench]').dataset.wfMode") === "instance") {
      await browser.frame.click("[data-wf-action=back-to-flow]");
      await browser.frame.waitFor("document.querySelector('[data-workflows=workbench]').dataset.wfMode === 'workflow'");
    }
    if (await browser.frame.evaluate("document.querySelector('[data-workflows=workbench]').dataset.wfMode") === "workflow") {
      await browser.frame.click("[data-wf-action=back]");
      await browser.frame.waitFor("document.querySelector('[data-workflows=workbench]').dataset.wfMode === 'list'");
    }
  };
  const open = async (index: number) => {
    await directory();
    await browser.frame.click(`[data-wf-open="${flows[index]!.workflow_id}"]`);
    await browser.frame.waitFor(`document.querySelector('[data-wf-open-instance="${runs[index]!.instance_id}"]')`);
    await browser.frame.click(`[data-wf-open-instance="${runs[index]!.instance_id}"]`);
    await browser.frame.waitFor(`document.querySelector('.wf-run')?.dataset.id === '${runs[index]!.instance_id}'`);
  };
  await browser.frame.waitFor(`document.querySelector('[data-wf-open="${flows[0]!.workflow_id}"]')`);
  await open(0);
  const current = (index: number) => store.instance(runs[index]!.instance_id);
  return { ...browser, project, path, flows, runs, pages, open, directory, current };
}

type Handoffs = Awaited<ReturnType<typeof handoffs>>;

// Delay a real response after the production route finishes; a stale version produces the real owner refusal.
async function hold(b: Handoffs, operation: "preview" | "continue", stale = false) {
  await b.frame.evaluate(`(() => {
    const original = window.molisWorkRequest;
    window.__handoffHeld = false; window.__handoffReturned = false; window.__handoffCalls = []; window.__handoffReads = 0;
    let first = true;
    window.molisWorkRequest = Object.assign(async (url, init = {}) => {
      const path = new URL(String(url), 'http://plugin.invalid').pathname;
      if (init.method === 'POST' && /\\/(preview|continue)$/.test(path)) window.__handoffCalls.push({ path, body: structuredClone(init.body) });
      if (!first || !path.endsWith('/instances/${b.runs[0]!.instance_id}/${operation}')) {
        window.__handoffReads++;
        try { return await original(url, init); }
        finally { requestAnimationFrame(() => requestAnimationFrame(() => { window.__handoffReads--; })); }
      }
      first = false;
      let answer, failure;
      try { answer = await original(url, ${stale} ? { ...init, body: { ...init.body, updated_at: 'stale-version' } } : init); }
      catch (error) { failure = error; }
      window.__handoffHeld = true;
      await new Promise(resolve => { window.__releaseHandoff = resolve; });
      requestAnimationFrame(() => requestAnimationFrame(() => { window.__handoffReturned = true; }));
      if (failure) throw failure;
      return answer;
    }, original);
  })()`);
}

async function submit(b: Handoffs, body?: string) {
  await b.frame.click("[data-wf-action=continue]");
  await b.frame.waitFor("document.querySelector('[data-wf-manual]')");
  if (body) await b.frame.evaluate(`(() => { const el = document.querySelector('[data-wf-manual] textarea'); el.value = ${JSON.stringify(body)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await b.frame.click("[data-wf-action=handoff-submit]");
}

async function reviewState(b: Handoffs, name: string, control: string) {
  const evidence = reviewEvidenceUrl("quality-audit-workflows/"); await mkdir(evidence, { recursive: true });
  for (const width of [1440, 1024, 390]) for (const theme of ["light", "dark"]) {
    await b.setViewport(width, 900);
    await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] }, b.sessionId);
    await b.frame.evaluate(`document.querySelector(${JSON.stringify(control)}).scrollIntoView({ block: 'center' })`);
    assert.equal(await b.frame.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    const rect = await b.frame.evaluate<{ width: number; height: number }>(`(() => { const r = document.querySelector(${JSON.stringify(control)}).getBoundingClientRect(); return { width: r.width, height: r.height }; })()`);
    assert.ok(rect.width > 0 && rect.height > 0);
    if (shouldSaveReviewScreenshots()) {
      await writeFile(new URL(`${name}-${theme}-${width}.png`, evidence), Buffer.from((await b.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, b.sessionId)).data, "base64"));
    }
  }
  await b.setViewport(1280, 900);
}

test("QEA-60 · A's late preview cannot supply the content of B's real handoff", { timeout: 90_000 }, async t => {
  const b = await handoffs(t);
  await hold(b, "preview");
  await b.frame.click("[data-wf-action=continue]"); await b.frame.waitFor("window.__handoffHeld");
  await b.open(1);
  await b.frame.evaluate("window.__releaseHandoff()"); await b.frame.waitFor("window.__handoffReturned");
  if (!await b.frame.evaluate("Boolean(document.querySelector('[data-wf-manual]'))")) {
    await b.frame.click("[data-wf-action=continue]"); await b.frame.waitFor("document.querySelector('[data-wf-manual]')");
  }
  await b.frame.click("[data-wf-action=handoff-submit]");
  await b.frame.waitFor("document.querySelector('.wf-run__status')?.dataset.mwState === 'done'");
  const actual = b.current(1);
  assert.equal(actual.steps[0]!.handoff?.output.body, "只属于 B 的原始正文");
  const saved = b.pages.get(actual.steps[1]!.item!.item_id);
  assert.match(JSON.stringify(saved.body), /只属于 B 的原始正文/);
  assert.doesNotMatch(JSON.stringify(saved.body), /只属于 A/);
  assert.equal(b.current(0).steps[0]!.handoff, null);
  assert.equal(await b.frame.evaluate("JSON.parse(document.querySelector('[data-workflows=workbench]').dataset.assistantContext).object.id"), b.flows[1]!.workflow_id);
});

test("QEA-60 · leaving for the directory discards a late preview and leaves the next run usable", { timeout: 90_000 }, async t => {
  const b = await handoffs(t);
  await hold(b, "preview");
  await b.frame.click("[data-wf-action=continue]"); await b.frame.waitFor("window.__handoffHeld");
  await b.directory();
  await b.frame.evaluate("window.__releaseHandoff()"); await b.frame.waitFor("window.__handoffReturned");
  assert.equal(await b.frame.evaluate("document.querySelector('[data-workflows=workbench]').dataset.wfMode"), "list");
  assert.equal(await b.frame.evaluate("Boolean(document.querySelector('[data-wf-manual]'))"), false);
  await b.open(1); await submit(b);
  await b.frame.waitFor("document.querySelector('.wf-run__status')?.dataset.mwState === 'done'");
  assert.equal(b.current(1).steps[0]!.handoff?.output.body, "只属于 B 的原始正文");
});

test("QEA-60 · B can hand over while A's older preview still waits", { timeout: 90_000 }, async t => {
  const b = await handoffs(t);
  await hold(b, "preview");
  await b.frame.click("[data-wf-action=continue]"); await b.frame.waitFor("window.__handoffHeld");
  await b.open(1);
  assert.notEqual(await b.frame.evaluate("document.querySelector('[data-wf-action=continue]')?.getAttribute('aria-disabled')"), "true");
  await b.frame.evaluate(`(() => {
    const original = window.molisWorkRequest; window.__bHeld = false;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const answer = await original(url, init);
      if (String(url).endsWith('/instances/${b.runs[1]!.instance_id}/continue')) {
        window.__bHeld = true; await new Promise(resolve => { window.__releaseB = resolve; });
      }
      return answer;
    }, original);
  })()`);
  await submit(b); await b.frame.waitFor("window.__bHeld");
  await b.frame.evaluate("window.__releaseHandoff()"); await b.frame.waitFor("window.__handoffReturned");
  assert.equal(await b.frame.evaluate("document.querySelector('[data-wf-manual] textarea').disabled"), true, "A's finally cannot clear B's outstanding request");
  await b.frame.evaluate("window.__releaseB()"); await b.frame.waitFor("document.querySelector('.wf-run__status')?.dataset.mwState === 'done'");
  assert.equal(await b.frame.evaluate("document.querySelector('.wf-run')?.dataset.id"), b.runs[1]!.instance_id);
  assert.equal(b.current(1).steps[0]!.handoff?.output.body, "只属于 B 的原始正文");
  assert.equal(b.current(0).status, "active");
});

for (const stale of [false, true]) test(`QEA-60 · a late ${stale ? "CAS refusal" : "committed handoff"} cannot reopen A over B`, { timeout: 90_000 }, async t => {
  const b = await handoffs(t);
  await hold(b, "continue", stale); await submit(b);
  await b.frame.waitFor("window.__handoffHeld");
  await b.open(1);
  await b.frame.evaluate("window.__releaseHandoff()"); await b.frame.waitFor("window.__handoffReturned");
  await b.frame.waitFor("window.__handoffReads === 0");
  assert.equal(await b.frame.evaluate("document.querySelector('.wf-run')?.dataset.id"), b.runs[1]!.instance_id);
  assert.equal(await b.frame.evaluate("JSON.parse(document.querySelector('[data-workflows=workbench]').dataset.assistantContext).object.id"), b.flows[1]!.workflow_id);
  assert.equal(b.current(0).status, stale ? "active" : "done");
  assert.equal(b.current(1).status, "active");
  await submit(b); await b.frame.waitFor("document.querySelector('.wf-run__status')?.dataset.mwState === 'done'");
  assert.equal(b.current(1).steps[0]!.handoff?.output.body, "只属于 B 的原始正文");
});

test("QEA-61 · a refused uncommitted handoff retains the person's editable draft for an explicit retry", { timeout: 90_000 }, async t => {
  const b = await handoffs(t), body = "尚未受理的编辑必须保留";
  await hold(b, "continue", true); await submit(b, body); await b.frame.waitFor("window.__handoffHeld");
  assert.equal(await b.frame.evaluate("document.querySelector('[data-wf-manual] textarea').disabled"), true);
  assert.equal(await b.frame.evaluate("document.querySelector('[data-wf-action=handoff-cancel]').disabled"), true);
  await b.frame.evaluate("window.__releaseHandoff()"); await b.frame.waitFor("window.__handoffReturned && window.__handoffReads === 0");
  assert.equal(b.current(0).steps[0]!.pending, undefined); assert.equal(b.pages.list().length, 0);
  assert.equal(await b.frame.evaluate("document.querySelector('[data-wf-manual] textarea').value"), body);
  assert.equal(await b.frame.evaluate("document.querySelector('[data-wf-manual] textarea').disabled"), false);
  await b.frame.click("[data-wf-action=handoff-submit]"); await b.frame.waitFor("document.querySelector('.wf-run__status')?.dataset.mwState === 'done'");
  assert.equal(b.current(0).steps[0]!.handoff?.output.body, body); assert.equal(b.pages.list().length, 1);
});

test("QEA-61 · a lost real Pages receipt preserves the edited handoff across reload and resumes the same delivery", { timeout: 90_000 }, async t => {
  const b = await handoffs(t);
  const receive = b.runs[0]!.chain.stations[1]!.content!.actions.receive!;
  const invoke = ActionService.prototype.invoke;
  let deliveries = 0;
  const failure = t.mock.method(ActionService.prototype, "invoke", async function (this: ActionService, ...args: Parameters<typeof invoke>) {
    const result = await invoke.apply(this, args);
    if (args[1].capability_id === receive.capability_id && args[0].project_id === b.project && ++deliveries === 1) throw new Error("Fixture receipt lost after Pages commit");
    return result;
  });
  const body = "本人已经修改并提交的唯一正文";
  await submit(b, body);
  await b.frame.waitFor("document.querySelector('[data-failure-toast].is-error [data-molis-call-id]')");
  const pending = b.current(0).steps[0]!.pending!;
  assert.equal(pending.output.body, body);
  assert.equal(b.pages.list().length, 1, "the original receive actually committed");
  await b.reloadPage(); await b.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("workflows")}"]`); await b.surfaceReady(builtinPluginUuid("workflows"));
  await b.frame.waitFor(`document.querySelector('[data-wf-open="${b.flows[0]!.workflow_id}"]')`); await b.open(0);
  await b.frame.waitFor("document.querySelector('[data-wf-action=continue]')");
  assert.equal(deliveries, 1, "reload does not repeat delivery");
  await reviewState(b, "pending-content", "[data-wf-action=continue]");
  await b.frame.click("[data-wf-action=continue]");
  await b.frame.waitFor("document.querySelector('[data-wf-manual]') || document.querySelector('.wf-run__status')?.dataset.mwState === 'done'");
  if (await b.frame.evaluate("Boolean(document.querySelector('[data-wf-manual]'))")) {
    assert.equal(await b.frame.evaluate("document.querySelector('[data-wf-manual] textarea').value"), body, "a recovery cannot substitute the original source for the accepted edit");
    await b.frame.click("[data-wf-action=handoff-submit]");
    await b.frame.waitFor("document.querySelector('.wf-run__status')?.dataset.mwState === 'done'");
  }
  failure.mock.restore();
  assert.equal(deliveries, 2);
  assert.equal(b.current(0).steps[0]!.handoff?.key, pending.key);
  assert.equal(b.current(0).steps[0]!.handoff?.output.body, body);
  assert.equal(b.pages.list().length, 1, "the original request reuses the real document");
  assert.match(JSON.stringify(b.pages.list()[0]!.body), new RegExp(body));
});

async function replaceA(b: Handoffs, chain: { stations: unknown[]; links: unknown[] }) {
  b.flows[0] = (await b.web.post<{ workflow: Workflow }>(`${b.path}/${b.flows[0]!.workflow_id}`, { chain })).workflow;
  b.runs[0] = (await b.web.post<{ instance: WorkflowInstance }>(`${b.path}/${b.flows[0]!.workflow_id}/instances`, { item_id: b.runs[0]!.steps[0]!.item!.item_id })).instance;
  await b.reloadPage(); await b.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("workflows")}"]`); await b.surfaceReady(builtinPluginUuid("workflows"));
  await b.frame.waitFor(`document.querySelector('[data-wf-open="${b.flows[0]!.workflow_id}"]')`);
  await b.open(0);
}

test("QEA-62 · explicitly retrying a manual action preserves the accepted edit and reaches the real target once more", { timeout: 90_000 }, async t => {
  const b = await handoffs(t);
  const offered = await workflowChoices(cursor => b.web.get<Page<{ ref: { capability_id: string; provider_id: string }; title: string; group: string }>>(
    `${b.path}/steps/actions${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
  ));
  const shelf = offered.find(item => item.ref.capability_id === "shelf.items.admit"); assert.ok(shelf);
  await replaceA(b, { stations: [{ plugin: "feed" }, { plugin: "action", action: { ref: shelf.ref, title: shelf.title, group: shelf.group, mapping: { text: { from: "body" }, title: { from: "title" } } } }],
    links: [{ kind: "manual", title_template: "", body_template: "", instructions: "" }] });
  const invoke = ActionService.prototype.invoke, inputs: unknown[] = [];
  t.mock.method(ActionService.prototype, "invoke", async function (this: ActionService, ...args: Parameters<typeof invoke>) {
    const result = await invoke.apply(this, args);
    if (args[1].capability_id === shelf.ref.capability_id && args[0].project_id === b.project) {
      inputs.push(structuredClone(args[2]));
      if (inputs.length === 1) throw new Error("Fixture result lost after Shelf commit");
    }
    return result;
  });
  const body = "明确重试时仍使用本人改写的材料";
  await submit(b, body);
  await b.frame.waitFor("document.querySelector('[data-wf-action=retry-action]')");
  assert.equal(inputs.length, 1);
  const pending = b.current(0).steps[0]!.pending!; assert.equal(pending.output.body, body); assert.ok(pending.attempted_at);
  const stored = openTestShelfStore(b.homeDirectory);
  assert.ok((await stored.snapshot()).materials.some(item => stored.readFile(item.item_id).bytes.toString("utf8").includes(body)));
  await b.reloadPage(); await b.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("workflows")}"]`); await b.surfaceReady(builtinPluginUuid("workflows"));
  await b.frame.waitFor(`document.querySelector('[data-wf-open="${b.flows[0]!.workflow_id}"]')`); await b.open(0);
  await b.frame.waitFor("document.querySelector('[data-wf-action=retry-action]')"); assert.equal(inputs.length, 1);
  await reviewState(b, "unknown-action", "[data-wf-action=retry-action]");
  await b.frame.evaluate(`(() => {
    const original = window.molisWorkRequest; window.__retryCalls = [];
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const path = new URL(String(url), 'http://plugin.invalid').pathname;
      if (!/\\/instances\\/.*\\/(preview|continue)$/.test(path)) return original(url, init);
      const call = { path, body: structuredClone(init.body), returned: false }; window.__retryCalls.push(call);
      try { return await original(url, init); }
      finally { requestAnimationFrame(() => requestAnimationFrame(() => { call.returned = true; })); }
    }, original);
  })()`);
  await b.frame.click("[data-wf-action=retry-action]");
  await b.frame.waitFor("window.__retryCalls.some(call => call.returned)");
  if (await b.frame.evaluate("Boolean(document.querySelector('[data-wf-manual]'))")) {
    await b.frame.click("[data-wf-action=handoff-submit]");
    await b.frame.waitFor("window.__retryCalls.some(call => call.path.endsWith('/continue') && call.returned)");
  }
  assert.equal(inputs.length, 2, JSON.stringify(await b.frame.evaluate("window.__retryCalls")));
  assert.equal(await b.frame.evaluate("window.__retryCalls.find(call => call.path.endsWith('/continue'))?.body.retry_action"), true);
  await b.frame.waitFor("document.querySelector('.wf-run__status')?.dataset.mwState === 'done'");
  assert.equal(inputs.length, 2); assert.deepEqual(inputs[1], inputs[0]);
  assert.equal(b.current(0).steps[0]!.handoff?.key, pending.key);
  assert.equal(b.current(0).steps[0]!.handoff?.output.body, body);
});

test("QEA-63 · a judgment's actual refusal stays on the stopped step without claiming a target write", { timeout: 90_000 }, async t => {
  const b = await handoffs(t);
  let allow = false, judged = 0;
  const judge = defineAction({ capability_id: "functions.rule.handoff-ownership", operation: "command", action: {
    title: "交接判断", description: "实际判断入口的结果夹具", kind: "judgment", effect: "local_write", scope: "project", audiences: ["user", "workflow"], permissions: [], subject_kinds: [],
    input_schema: { type: "object", properties: { content: { type: "string" } }, required: ["content"] },
    output_schema: { type: "object", properties: { data: { type: "object", properties: { choice: { type: "string", enum: ["pass", "hold"] } } } } },
  } }, () => { judged++; return { status: "ok", function_key: "fixture", data: { choice: allow ? "pass" : "hold" }, confidence: 0.9 }; });
  const ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: b.project });
  const remove = b.localHost!.actionRegistry(ref).registerProvider({ provider: { provider_id: "handoff-ownership", kind: "system", title: "交接判断", project_id: b.project }, definitions: [judge.definition], handlers: [judge.handler] });
  t.after(remove);
  const chain = { stations: [{ plugin: "feed" }, { plugin: "pages" }], links: [{ kind: "judgment", title_template: "", body_template: "", instructions: "",
    judgment: { capability_id: judge.definition.capability_id, provider_id: "handoff-ownership" }, pass: ["pass"] }] };
  await replaceA(b, chain);
  // Its notices are the workbench's toasts (91B-2), so the workbench's page is the one watched.
  await b.evaluate(`(() => { window.__handoffToasts = []; new MutationObserver(() => { const toast = document.querySelector('[data-toast], [data-molis-host-toast]'); if (toast) window.__handoffToasts.push(toast.textContent); }).observe(document.body, { childList: true, subtree: true, characterData: true }); })()`);
  await b.frame.click("[data-wf-action=continue]");
  await b.frame.waitFor("document.querySelector('.wf-run__status')?.dataset.mwState === 'stopped'");
  const stopped = b.current(0);
  assert.equal(stopped.current, 0); assert.equal(stopped.stopped?.verdict?.choice, "hold");
  assert.equal(judged, 1); assert.equal(b.pages.list().length, 0);
  assert.equal(await b.frame.evaluate("document.querySelector('.wf-vstep.is-selected')?.dataset.wfStep"), "0");
  assert.match(await b.frame.evaluate<string>("document.querySelector('[data-wf-handoff]').innerText"), /hold/);
  const handed = pageText("zh", "workflows")("workflows.toast.handed-to", { next: "Pages" });
  assert.equal(await b.evaluate(`window.__handoffToasts.some(text => text.includes(${JSON.stringify(handed)}))`), false);
  await reviewState(b, "held-judgment", "[data-wf-handoff]");
  allow = true; await replaceA(b, chain);
  await b.frame.click("[data-wf-action=continue]"); await b.frame.waitFor("document.querySelector('.wf-run__status')?.dataset.mwState === 'done'");
  assert.equal(judged, 2); assert.equal(b.pages.list().length, 1);
  assert.equal(b.current(0).steps[0]!.handoff?.actor, "judgment");
});

test("the open run follows a handoff made elsewhere without a reload, and a notice during a manual draft keeps the draft", { timeout: 90_000 }, async t => {
  const b = await handoffs(t);
  // The shell hands each refresh notice to the frame's container; it does not bubble, so a capturing listener sees it.
  await b.evaluate("window.__wfNotices = []; document.addEventListener('molis-work:view-refresh', event => window.__wfNotices.push(event.detail), true)");
  await b.frame.evaluate("window.__wfSamePage = true");
  // Another window hands A's content over: the run shown here updates from the notice alone.
  await b.web.post(`${b.path}/instances/${b.runs[0]!.instance_id}/continue`, { from: 0, updated_at: b.current(0).updated_at, title: "别处交接", body: "从另一个窗口交过去" });
  await b.frame.waitFor("document.querySelector('.wf-run__status')?.dataset.mwState === 'done'");
  assert.equal(await b.frame.evaluate("window.__wfSamePage === true"), true, "the page was not reloaded");
  assert.equal(b.current(0).steps[0]!.handoff?.output.body, "从另一个窗口交过去");

  // B's manual draft is open when B's workflow changes elsewhere: the draft stays, and handing it over sends what the person wrote.
  await b.open(1);
  await b.frame.click("[data-wf-action=continue]");
  await b.frame.waitFor("document.querySelector('[data-wf-manual]')");
  const body = "通知到来时还在写的交接";
  await b.frame.evaluate(`(() => { const el = document.querySelector('[data-wf-manual] textarea'); el.value = ${JSON.stringify(body)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const flow = b.flows[1]!, renamed = "B 在别处改了名";
  const seen = await b.evaluate<number>("window.__wfNotices.length");
  const saved = (await b.web.post<{ workflow: Workflow }>(`${b.path}/${flow.workflow_id}`, { title: renamed })).workflow;
  await b.waitFor(`window.__wfNotices.length > ${seen}`);
  await b.frame.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal(await b.frame.evaluate("document.querySelector('[data-wf-manual] textarea')?.value"), body, "the draft survives the notice");
  await b.frame.click("[data-wf-action=handoff-submit]");
  await b.frame.waitFor("document.querySelector('.wf-run__status')?.dataset.mwState === 'done'");
  assert.equal(b.current(1).steps[0]!.handoff?.output.body, body);
  await b.frame.waitFor(`document.querySelector('[data-wf-open="${flow.workflow_id}"]')?.textContent.includes(${JSON.stringify(renamed)})`);

  // A notice whose reread finds nothing new keeps the very rows on screen, so a press under way when it lands still ends on the
  // button it began on (full-suite run 48550984736 lost the press that opens a workflow this way).
  await b.directory();
  await b.frame.evaluate(`(() => {
    window.__wfRows = [...document.querySelectorAll('[data-wf-open]')]; window.__wfListReads = { started: 0, finished: 0 };
    const original = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (url, init = {}) => {
      const list = (init.method ?? 'GET') === 'GET' && new URL(String(url), 'http://plugin.invalid').pathname.endsWith('/workflows');
      if (list) window.__wfListReads.started++;
      try { return await original(url, init); } finally { if (list) requestAnimationFrame(() => requestAnimationFrame(() => { window.__wfListReads.finished++; })); }
    }, original);
  })()`);
  const noticed = await b.evaluate<number>("window.__wfNotices.length");
  // Another window saves B again as it stands.
  await b.web.post(`${b.path}/${flow.workflow_id}`, { title: renamed });
  await b.waitFor(`window.__wfNotices.length > ${noticed}`);
  await b.frame.waitFor("window.__wfListReads.started > 0 && window.__wfListReads.finished === window.__wfListReads.started");
  assert.equal(await b.frame.evaluate("window.__wfRows.length > 0 && window.__wfRows.every(row => row.isConnected)"), true, "the reread kept the rows a press may be on");
});

test("a late starting list cannot own the next workflow, and an empty search cannot submit hidden items", async t => {
  const b = await handoffs(t);
  await b.frame.evaluate(`(() => {
    const original = window.molisWorkRequest;
    window.__startPosts = []; window.__startReads = 0;
    window.molisWorkRequest = Object.assign(async (url, init = {}) => {
      const path = new URL(String(url), "http://plugin.invalid").pathname;
      if (path.endsWith("/stations/feed/items")) {
        const name = ++window.__startReads === 1 ? "A" : "B";
        if (name === "A") await new Promise(resolve => { window.__finishStart = resolve; });
        if (name === "A") requestAnimationFrame(() => requestAnimationFrame(() => { window.__lateStartDone = true; }));
        return { items: Array.from({ length: 8 }, (_, i) => ({ item_id: name+i, title: name+i, caption: "", at: new Date().toISOString() })), can_start_blank: true, next_cursor: null };
      }
      if (init.method === "POST" && path.endsWith("/instances")) {
        window.__startPosts.push({ path, body: init.body });
        throw new Error("captured at the request boundary");
      }
      return original(url, init);
    }, original);
  })()`);
  const pick = async (index: number) => {
    await b.directory();
    await b.frame.click(`[data-wf-open="${b.flows[index]!.workflow_id}"]`);
    await b.frame.waitFor("document.querySelector('[data-wf-action=start]')");
    await b.frame.click("[data-wf-action=start]");
  };
  await pick(0);
  await b.frame.waitFor("window.__finishStart");
  await b.frame.click("[data-wf-action=dialog-close]");
  await pick(1);
  await b.frame.waitFor("document.querySelector('input[name=start][value=B0]')");
  await b.frame.evaluate("window.__finishStart()");
  await b.frame.waitFor("window.__lateStartDone");
  assert.equal(await b.frame.evaluate("document.querySelector('input[name=start]:checked')?.value"), "B0");
  const filter = (needle: string) => b.frame.evaluate(`(() => {
    const node = document.querySelector("[data-wf-pick-filter]");
    node.value = ${JSON.stringify(needle)};
    node.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector("[data-wf-dialog-submit]").click();
  })()`);
  await filter("nothing");
  assert.equal(await b.frame.evaluate("document.querySelector('[data-wf-dialog-submit]').disabled"), true);
  assert.equal(await b.frame.evaluate("window.__startPosts.length"), 0);
  await filter("B7");
  await b.frame.waitFor("window.__startPosts.length");
  assert.deepEqual(await b.frame.evaluate("window.__startPosts"), [{ path: `${b.path}/${b.flows[1]!.workflow_id}/instances`, body: { item_id: "B7" } }]);
});

test("91B-2 Workflows: notices are the workbench's, a finished run is celebrated and steps back, the save line rests silent, a row opens behind", { timeout: 120_000 }, async t => {
  const b = await handoffs(t);
  const words = pageText("zh", "workflows");
  const flow = b.flows[0]!.workflow_id, run = b.runs[0]!.instance_id;
  await b.evaluate(`(() => { window.__wfToasts = []; new MutationObserver(() => { const toast = document.querySelector('[data-toast], [data-molis-host-toast]'); if (toast?.textContent) window.__wfToasts.push(toast.textContent); }).observe(document.body, { childList: true, subtree: true, characterData: true }); })()`);
  await b.frame.evaluate(`(() => { window.__wfCelebrated = 0; new MutationObserver(records => { for (const record of records) if (record.target.matches('.wf-run__status') && record.target.hasAttribute('data-craft-celebrate')) window.__wfCelebrated++; }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-craft-celebrate'] }); })()`);

  // The person's own handoff takes the run to its end: the workbench says where it went, and the status is celebrated once.
  await b.frame.click("[data-wf-action=continue]");
  await b.frame.waitFor("document.querySelector('[data-wf-manual]')");
  await b.frame.click("[data-wf-action=handoff-submit]");
  await b.frame.waitFor("document.querySelector('.wf-run__status')?.dataset.mwState === 'done'");
  await b.frame.waitFor("window.__wfCelebrated === 1");
  await b.waitFor(`window.__wfToasts.some(text => text.includes(${JSON.stringify(words("workflows.toast.handed-to", { next: "Pages" }))}))`);
  assert.equal(await b.frame.evaluate("document.querySelector('.mw-toast:not([data-failure-toast])')"), null, "the page draws no toast of its own");

  // Back on the workflow: the run that went to its end steps back, and its row still opens it.
  await b.frame.click("[data-wf-action=back-to-flow]");
  await b.frame.waitFor(`document.querySelector('[data-wf-open-instance="${run}"]')?.hasAttribute('data-dimmed')`);
  await b.frame.click(`[data-wf-open-instance="${run}"]`);
  await b.frame.waitFor(`document.querySelector('.wf-run')?.dataset.id === '${run}'`);
  await b.frame.click("[data-wf-action=back-to-flow]");
  await b.frame.waitFor("document.querySelector('.wf-editor [data-wf-save-state]')");
  // At rest the save line says nothing.
  const line = "document.querySelector('.wf-editor [data-wf-save-state]')";
  assert.deepEqual(await b.frame.evaluate(`[${line}.dataset.autosaveState, ${line}.textContent]`), ["idle", ""]);
  await b.frame.evaluate(`(() => { window.__wfSave = []; const el = ${line}; new MutationObserver(() => window.__wfSave.push(el.dataset.autosaveState)).observe(el, { attributes: true, attributeFilter: ['data-autosave-state'] }); })()`);
  const rename = (title: string) => b.frame.evaluate(`(() => { const input = document.querySelector('[data-wf-title]'); input.value = ${JSON.stringify(title)}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await rename("A 改了名字");
  await b.frame.waitFor("window.__wfSave.includes('saved')");
  assert.equal(await b.frame.evaluate("window.__wfSave[0]"), "dirty", "a change waiting out its delay reads as unsaved first");
  await b.frame.waitFor(`${line}.dataset.autosaveState === 'idle' && ${line}.textContent === ''`);
  assert.equal(b.saved(flow).title, "A 改了名字");

  // A save that fails stays in red with its retry; retrying saves the same edit.
  await b.frame.evaluate(`(() => {
    const original = window.molisWorkRequest; window.__wfRefuse = true;
    window.molisWorkRequest = Object.assign(async (url, init = {}) => {
      const path = new URL(String(url), 'http://plugin.invalid').pathname;
      if (window.__wfRefuse && init.method === 'POST' && path.endsWith('/${flow}')) { window.__wfRefuse = false; throw new Error('refused once'); }
      return original(url, init);
    }, original);
  })()`);
  await rename("A 第二个名字");
  await b.frame.waitFor(`${line}.dataset.autosaveState === 'error' && ${line}.querySelector('[data-wf-action=retry-save]')`);
  assert.equal(b.saved(flow).title, "A 改了名字");
  await b.frame.click(".wf-editor [data-wf-action=retry-save]");
  await b.frame.waitFor(`${line}.dataset.autosaveState === 'saved'`);
  assert.equal(b.saved(flow).title, "A 第二个名字");

  // Taking a station out is said on the workbench's toast, and its 撤销 puts the station back.
  await b.frame.evaluate(`document.querySelector('[data-wf-chain] [data-wf-station="1"] [data-wf-action=remove]').click()`);
  await b.frame.waitFor("document.querySelectorAll('[data-wf-chain] [data-wf-station]').length === 1");
  await b.waitFor(`document.querySelector('[data-toast], [data-molis-host-toast]')?.textContent.includes(${JSON.stringify(words("workflows.toast.removed", { plugin: "Pages" }))}) && document.querySelector('[data-toast-action]')`);
  await b.click("[data-toast-action]");
  await b.frame.waitFor("document.querySelectorAll('[data-wf-chain] [data-wf-station]').length === 2");
  for (let tries = 0; tries < 100 && b.saved(flow).stations.length !== 2; tries++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(b.saved(flow).stations.length, 2, "the undo is stored");

  // Starting a run is one concrete verb.
  await b.frame.click("[data-wf-action=start]");
  await b.frame.waitFor("document.querySelector('[data-wf-dialog]')?.open");
  assert.equal(await b.frame.evaluate("document.querySelector('[data-wf-dialog-submit]').textContent.trim()"), words("workflows.run.start-run"));
  await b.frame.click("[data-wf-action=dialog-close]");

  // ⌘/Ctrl on a row of the list (its record_row) opens that workflow in a tab behind, named by its title; the list stays.
  await b.directory();
  const other = b.flows[1]!;
  await b.frame.evaluate(`document.querySelector('[data-wf-open="${other.workflow_id}"]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }))`);
  const tab = `document.querySelector('[data-tab-kind=item][data-item-id="${other.workflow_id}"]')`;
  await b.waitFor(tab);
  assert.equal(await b.evaluate(`${tab}.classList.contains('is-active')`), false);
  assert.match(await b.evaluate<string>(`${tab}.textContent`), new RegExp(other.title));
  assert.equal(await b.frame.evaluate("document.querySelector('[data-workflows=workbench]').dataset.wfMode"), "list");
  // A run still under way does not step back.
  await b.frame.click(`[data-wf-open="${other.workflow_id}"]`);
  await b.frame.waitFor(`document.querySelector('[data-wf-open-instance="${b.runs[1]!.instance_id}"]')`);
  assert.equal(await b.frame.evaluate(`document.querySelector('[data-wf-open-instance="${b.runs[1]!.instance_id}"]').hasAttribute('data-dimmed')`), false);
});
