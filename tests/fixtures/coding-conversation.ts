import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./dedicated-headless-browser.js";
import { pluginFrameBrowser } from "./plugin-frame-browser.js";
import { CODING_BOX, CODING_ON_SHOW, CODING_OPEN, codingSelect } from "./coding-composer.js";
import { codingProductHost, type CodingProviderRequest } from "./coding-product-host.js";
import { cogniaModelResponse } from "./cognia-model-response.js";
import { asideReply } from "./background-calls.js";
import { isMemoryExtract } from "./memory-extract.js";

/** The workbench's right column when it holds Coding's task board, and whether it is on show. */
export const TASK_COLUMN = `[data-side-body="plugin:${CODING_PLUGIN_ID}/tasks"]`;
export const TASK_COLUMN_SHOWN = `document.querySelector(${JSON.stringify(TASK_COLUMN)})?.checkVisibility() === true`;

/**
 * A conversation on show in a real workbench, whose round is answered by `respond`; `work` starts the round, `side` is the column's own page.
 * `before` is a script run first in the workbench, which Coding's requests go through.
 */
export async function openConversation(t: TestContext, respond: (request: CodingProviderRequest) => Response | Promise<Response>, before = "",
  { extracted, ...options }: Pick<NonNullable<Parameters<typeof codingProductHost>[2]>, "sessions" | "looks" | "plugins"> & {
    /** What is drawn out of what the person said, answered to the background extraction (memory.extract); nothing unless given. */ extracted?: (raw: string) => string } = {}) {
  const home = await codingProductHost(t, async request => {
    const raw = JSON.stringify(request), aside = extracted && isMemoryExtract(raw) ? extracted(raw) : asideReply(raw);
    return aside ? cogniaModelResponse(aside) : respond(request);
  }, { memoryExtractAside: !extracted, ...options });
  const project = home.project.project_id, api = "/api/plugins/" + CODING_PLUGIN_ID;
  const { session: { session_id: id } } = await home.web.post<{ session: { session_id: string } }>("/projects/" + project + api + "/sessions", { title: "Release review" });
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  t.after(() => browser.close());
  const page = await browser.page();
  await page.viewport(1440, 900);
  await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  const host = { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser),
    evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
  if (before) { await page.command("Page.enable"); await page.command("Page.addScriptToEvaluateOnNewDocument", { source: before }); }
  const frame = await pluginFrameBrowser(t, host, CODING_PLUGIN_ID, undefined, `[data-work-surface="${CODING_PLUGIN_ID}"] iframe[data-plugin-frame]`);
  await page.command("Page.navigate", { url: home.origin + "/projects/" + project + "/?openPlugin=" + CODING_PLUGIN_ID });
  await frame.waitFor(`document.querySelector('[data-coding-session="${id}"]')?.checkVisibility()`, 30_000);
  await frame.click(`[data-coding-session="${id}"]`);
  await page.wait(CODING_OPEN, { timeoutMs: 30_000 });
  const start = async (task: string, intent = "execute", more: object = {}) => {
    const started = await home.call<{ run: { ref: AgentRunRef } }>(project, api + "/sessions/" + id + "/runs", { task, intent, workspace_id: home.workspaceId, provider_id: "fixture", model_id: "fixture-model", ...more });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    await page.evaluate("window.dispatchEvent(new Event('focus'))");
    return started.body.run.ref;
  };
  /** The right column's own page, once the board (or another of Coding's views, `body`) is in it. */
  const column = (body = TASK_COLUMN) => pluginFrameBrowser(t, host, CODING_PLUGIN_ID, body + " iframe");
  return { home, page, frame, id, start, column,
    /** Coding's page in another place of the workbench: the right column, a second pane. */
    at: (place: string) => pluginFrameBrowser(t, host, CODING_PLUGIN_ID, undefined, place + " iframe[data-plugin-frame]"),
    /** Posts to the conversation's own address, as the page does. */
    async post<Result>(path: string, body: object): Promise<Result> {
      const answer = await home.call<Result>(project, api + "/sessions/" + id + path, body);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      return answer.body;
    },
    /** Turns to another of the project's conversations, as choosing its tab does. */
    async open(session: string) {
      await page.evaluate("window.dispatchEvent(new Event('focus'))");
      // What was just typed crosses into the frame first, as it does before a press on the tab gets there.
      const written = await page.evaluate<string>(`document.querySelector(${JSON.stringify(CODING_BOX)})?.value ?? ''`);
      // Words being sent have left the box and stay in the page until they are taken.
      if (written) await frame.waitFor(`(document.querySelector('[data-coding-input] textarea')?.value ?? '') === ${JSON.stringify(written)}`, 10_000);
      await frame.evaluate(codingSelect(session));
      await frame.waitFor(`${CODING_ON_SHOW} === ${JSON.stringify(session)}`, 60_000);
      await page.wait(CODING_OPEN, { timeoutMs: 60_000 });
    },
    async another(title: string) { return (await home.web.post<{ session: { session_id: string } }>("/projects/" + project + api + "/sessions", { title })).session.session_id; },
    draft: async (of = id) => (await home.call<{ draft: string }>(project, api + "/sessions/" + of)).body.draft,
    read: () => home.call<{ runs: unknown[]; draft: string }>(project, api + "/sessions/" + id),
    async work(task: string) {
      assert.equal(await page.evaluate(TASK_COLUMN_SHOWN), false, "a conversation with no tasks opens nothing");
      const ref = await start(task);
      await page.wait(TASK_COLUMN_SHOWN, { timeoutMs: 30_000 });
      return { ref, side: await column() };
    },
  };
}

/** The person answers each review as it comes: anything that names `refuse` is declined, the rest goes ahead. */
export function decide(t: TestContext, { home }: Pick<Awaited<ReturnType<typeof openConversation>>, "home">, refuse = "\0") {
  const reviews = ensureSystemAgentService(home.host, home.home).agentHost.reviews, decided = new Set<string>();
  const answering = setInterval(() => { for (const review of reviews.list(home.project.project_id, "pending")) if (!decided.has(review.review_id)) {
    decided.add(review.review_id);
    void reviews.respond({ review_id: review.review_id, version: review.reference.version, decision: JSON.stringify(review).includes(refuse) ? "reject" : "approve", actor_id: "web-user" });
  } }, 50);
  t.after(() => clearInterval(answering));
}
