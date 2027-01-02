import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { AssistantSendResult, AssistantWork, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { seedBoard } from "./goal-application.js";
import { openGoalBrowser, sharedGoalChrome, sharedGoalHome, type SharedGoalChrome, type SharedGoalHome } from "./goal-browser.js";
import { issueModel, type IssueModelBehavior } from "./issue-model.js";
import { CURRENT_WORK, OPEN_DETAILS } from "./assistant-current-work.js";
import { untilPasses } from "./until-passes.js";

const fileChrome = sharedGoalChrome();
export type SendBrowser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;
type Model = Awaited<ReturnType<typeof issueModel>>;
export interface SharedSendHome { readonly home: SharedGoalHome; model?: Model }
/** One Home with one model for the plain cases of a file (`sharedGoalHome`): each case has its own project, browser context and count of model
 * requests. A case that scripts or holds the model, or has none, takes a Home of its own. Call it at the top level of the file. */
export const sharedSendHome = (): SharedSendHome => ({ home: sharedGoalHome() });

/** `behavior`: the model's script, kept by reference, so a test may hold later Assistant calls (`behavior.held`) after its setup has run. */
export async function sendBrowser(t: TestContext, modelAvailable = true, projectPlugins: readonly string[] = ["pages"], behavior: IssueModelBehavior = {}, chrome: SharedGoalChrome | SharedSendHome = fileChrome) {
  let model: Model | null = null;
  const replyText = behavior.replyText ?? "收到本次发送。";
  const shared = "home" in chrome ? chrome : undefined;
  if (shared) assert.ok(modelAvailable && !Object.keys(behavior).length, "a case with a model script of its own needs a Home of its own");
  // Creating demo goals starts another Host. Only projects with Goals use those examples.
  const browser = await openGoalBrowser(t, "user", projectPlugins.includes("goals") ? undefined : seedBoard, undefined, undefined, undefined, {
    prepareHome: async homeDirectory => {
      if (!modelAvailable) return;
      // The shared model ends with the file, not with the case that started it.
      model = await issueModel(shared ? { after: (done: () => unknown) => { shared.home.also.push(done); } } as unknown as TestContext : t, homeDirectory, Object.assign(behavior, { replyText }));
      if (shared) shared.model = model;
    },
    // Results here are Pages documents; since batch 107 a project shows Pages only when it turned it on (and Todo, since batch 108).
    projectPlugins,
    ...("home" in chrome ? { home: chrome.home } : { chrome }),
  });
  if (!browser) return null;
  if (shared) {
    model = shared.model!;
    model.requests.length = model.namings.length = 0;
    // A round still under way would spend its model call in the next case.
    t.after(async () => {
      const running = async () => (await allWorks(browser)).filter(work => work.state === "running" || work.state === "queued").map(work => work.title);
      await untilPasses(async () => assert.deepEqual(await running(), [], "every round of this case has ended"), { timeout: 15_000 });
    });
  }
  const worksBefore: ReadonlySet<string> = new Set((await allWorks(browser)).map(work => work.work_id));
  await browser.command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
  await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + "/" }, browser.sessionId));
  await browser.waitFor(`document.querySelector('.chooser')?.dataset.selected === ${JSON.stringify(browser.projectId)}`);
  return { ...browser, model, worksBefore };
}

export async function seedWork(browser: SendBrowser, text: string, kind: "project" | "personal" = "project") {
  const route = kind === "project" ? `/projects/${browser.projectId}/api/assistant/send` : "/api/assistant/send";
  const scope = kind === "project" ? browser.projectId : PERSONAL_SPACE_PROJECT_ID;
  const result = await browser.evaluate<AssistantSendResult | { error: string; code: string; details?: { work?: AssistantWorkView["work"] } }>(`fetch(${JSON.stringify(route)}, {
    method: 'POST', headers: molisWorkControlHeaders(), body: JSON.stringify({ text: ${JSON.stringify(text)}, request_id: crypto.randomUUID(), scope: ${JSON.stringify(scope)} })
  }).then(r => r.json())`);
  const failed = "error" in result, work = failed ? result.details?.work : result.work;
  assert.ok(work, JSON.stringify(result));
  if (!failed) await waitWork(browser, work.work_id, view => view.work.state === "completed");
  return work.work_id;
}

const allWorks = (browser: Pick<SendBrowser, "web">) => browser.web.get<{ items: AssistantWork[] }>("/api/assistant/works").then(list => list.items);
/** The conversations that came into being in this case, in any space: a shared Home's list holds other cases' too. */
export const newWorks = async (browser: Pick<SendBrowser, "web"> & { readonly worksBefore: ReadonlySet<string> }) => (await allWorks(browser)).filter(work => !browser.worksBefore.has(work.work_id));
export const readWork = (browser: SendBrowser, id: string) => browser.evaluate<AssistantWorkView>(`fetch('/api/assistant/works/${id}').then(r => r.json())`);
export async function waitWork(browser: SendBrowser, id: string, ready: (view: AssistantWorkView) => boolean) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const view = await readWork(browser, id);
    if (ready(view)) return view;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail(`Assistant work did not reach the expected persisted state: ${JSON.stringify(await readWork(browser, id))}`);
}
export async function openWork(browser: SendBrowser, id: string) {
  await browser.evaluate(`document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { work_id: '${id}' } }))`);
  // The panel names the conversation. Read the mounted editor without a Host request that a test may be holding.
  await browser.waitFor(`${CURRENT_WORK} === '${id}' && document.querySelector('[data-assistant-head]')?.dataset.about === '${id}'
    && document.querySelector('[data-assistant-composer] [data-composer-add]')?.checkVisibility()`);
}
/** A work's details (path, sub-tasks, results, changes, usage) are behind 更多 › 详情 (36A-3); this opens them once. */
export async function openDetails(browser: Pick<SendBrowser, "evaluate" | "waitFor">) {
  await browser.evaluate(OPEN_DETAILS);
  await browser.waitFor("document.querySelector('[data-info-details]').checkVisibility()");
}
/** On the project list: turns the input to another space, from the tag that names its space once something is written, or from ＋ while nothing is. */
export async function aimAt(browser: Pick<SendBrowser, "evaluate" | "click" | "waitFor">, id: string) {
  const there = `document.querySelector('.chooser').dataset.selected === ${JSON.stringify(id)}`, tag = "[data-assistant-composer] [data-composer-receiver]";
  if (await browser.evaluate(there)) return;
  if (await browser.evaluate(`Boolean(document.querySelector('${tag}'))`)) await browser.click(tag);
  else {
    await browser.click("[data-assistant-composer] [data-composer-add]");
    await browser.click("[data-assistant-composer] [data-composer-control=to]");
  }
  await browser.click(`[data-assistant-send-to]:popover-open [data-space="${id}"]`);
  await browser.waitFor(there);
}
export async function putInput(browser: SendBrowser, text: string, material?: string) {
  await browser.evaluate(`(() => { const input = document.querySelector('[data-assistant-composer] .mw-composer__input'); input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event('input', { bubbles: true }));
    ${material ? `document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { materials: [{ title: ${JSON.stringify(material)}, text: ${JSON.stringify(material + "的正文")} }] } }));` : ""}
  })()`);
}

export interface PausedSend { requestId: string; networkId?: string; request: { url: string; method: string; postData?: string }; responseStatusCode?: number }
/** Chrome holds the actual HTTP request/response; no fetch or Host result is mocked. */
export async function sendBarrier(browser: Pick<SendBrowser, "on" | "command" | "sessionId">, patterns: Array<{ urlPattern: string; requestStage: string }>, /** Only these are held; the others under the same address go on. */ method?: string) {
  const queue: PausedSend[] = [];
  let take: ((event: PausedSend) => void) | undefined;
  const off = browser.on("Fetch.requestPaused", (event, session) => {
    if (session !== browser.sessionId) return;
    if (method && (event.request as { method: string }).method !== method) { void browser.command("Fetch.continueRequest", { requestId: String(event.requestId) }, browser.sessionId); return; }
    const paused: PausedSend = { requestId: String(event.requestId), request: event.request as PausedSend["request"],
      ...(typeof event.networkId === "string" ? { networkId: event.networkId } : {}),
      ...(typeof event.responseStatusCode === "number" ? { responseStatusCode: event.responseStatusCode } : {}) };
    if (take) { const resolve = take; take = undefined; resolve(paused); } else queue.push(paused);
  });
  await browser.command("Fetch.enable", { patterns }, browser.sessionId);
  return {
    next: (timeoutMs = 5_000) => queue.length ? Promise.resolve(queue.shift()!) : new Promise<PausedSend>((resolve, reject) => {
      const timer = setTimeout(() => { take = undefined; reject(new Error("Expected Assistant HTTP barrier was not reached")); }, timeoutMs);
      take = event => { clearTimeout(timer); resolve(event); };
    }),
    release: (paused: PausedSend) => browser.command("Fetch.continueRequest", { requestId: paused.requestId }, browser.sessionId),
    drop: (paused: PausedSend) => browser.command("Fetch.failRequest", { requestId: paused.requestId, errorReason: "ConnectionClosed" }, browser.sessionId),
    close: async () => { off(); await browser.command("Fetch.disable", {}, browser.sessionId); },
  };
}
