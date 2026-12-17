import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { pageText, pageTextScript } from "./fixtures/page-text.js";

class Part {
  readonly dataset: Record<string, string> = {};
  readonly attrs: Record<string, string> = {};
  readonly children: (Part | string)[] = [];
  readonly style = {};
  readonly classList = new Set<string>();
  readonly nodes = new Map<string, Part>();
  textContent = "";
  append(...children: (Part | string)[]) { this.children.push(...children); }
  setAttribute(key: string, value: string) { this.attrs[key] = value; }
  querySelector(key: string): Part {
    if (!this.nodes.has(key)) this.nodes.set(key, new Part());
    return this.nodes.get(key)!;
  }
  closest(selector: string) { return this.attrs[selector.slice(1, -1)] === undefined ? null : this; }
  contains() { return false; }
  matches() { return false; }
  addEventListener() {}
}

// Only the transport and document are fixtures. The page, the handoff, the reread and both halves of the request client run together.
const script = buildSync({ stdin: { resolveDir: process.cwd(), contents: `
  import { createPage } from "./plugins/native/workflows/src/browser/page.ts";
  import { resumeRun } from "./plugins/native/workflows/src/browser/handoff.ts";
  const page = createPage({ pluginRoute: path => path, route: path => path, scope: { signal } }, root);
  Object.assign(page.ui, { instance, stations, ai: true });
  globalThis.finished = resumeRun(page, 0);
` }, bundle: true, platform: "browser", write: false }).outputFiles[0]!.text;

async function handoff(recovery: "open_model_settings" | "check_result" | "abort") {
  const words = pageText("zh", "workflows");
  const stations = ["source", "destination"].map(plugin => ({ plugin, station_id: plugin, label: plugin, icon: "file-text", supported: true, receives: true }));
  const instance = {
    workflow_id: "flow", instance_id: "run", current: 0, status: "active", title: "交接", updated_at: "2026-01-01T00:00:00Z",
    chain: { stations, links: [{ kind: "ai", instructions: "整理" }] },
    steps: stations.map(({ plugin }) => ({ plugin, status: "waiting" })),
  };
  const requests: string[] = [];
  const root = new Part();
  let click: (event: { target: Part }) => void;
  const context = vm.createContext({
    root, instance, stations, Element: Part, signal: new AbortController().signal, crypto, URL,
    document: { documentElement: new Part(), createElement: () => new Part(), querySelector: () => null,
      addEventListener(type: string, listener: typeof click) { if (type === "click") click = listener; } },
    navigator: { platform: "" }, window: { matchMedia: () => ({ matches: true }) }, location: { origin: "https://example.org" },
    setTimeout() {}, clearTimeout() {},
    fetch: async (url: string, { method }: { method: string }) => {
      requests.push(method + " " + new URL(url).pathname);
      if (method === "GET") return Response.json({ instance, workflow_title: "流程", ai_available: false });
      if (recovery === "abort") throw new DOMException("Cancelled", "AbortError");
      const error = recovery === "check_result" ? words("common.request-client.we-can-t-tell-whether-finished-refresh-page") : words("workflows.ready.no-model");
      return Response.json({ error, message: "developer detail", call_id: "12345678-handoff", recovery }, { status: 409 });
    },
  });
  vm.runInContext(pageTextScript("zh", "workflows") + UI_REQUEST_CLIENT_SCRIPT + script, context);
  await context.finished;
  const toast = root.children.find((part): part is Part => part instanceof Part && part.dataset.failureToast !== undefined);
  return { toast, requests, words, click: (target: Part) => click({ target }) };
}

test("Workflows shows one recovery and the full call ID when the model disappears during an AI handoff", async () => {
  const { toast, requests, words } = await handoff("open_model_settings");
  assert.deepEqual(requests, ["POST /workflows/instances/run/continue", "GET /workflows/instances/run"]);
  assert.ok(toast);
  assert.ok(toast.classList.has("is-visible"));
  assert.equal(toast.textContent.trim(), words("workflows.ready.no-model"));
  const controls = toast.children.filter((part): part is Part => part instanceof Part);
  assert.equal(controls.length, 2);
  assert.equal(controls[0]!.attrs["data-molis-failure-step"], "open_model_settings");
  assert.equal(controls[0]!.attrs.href, "/settings/models");
  assert.equal(controls[0]!.textContent, words("common.recovery.open-model-settings"));
  assert.equal(controls[1]!.attrs["data-molis-call-id"], "12345678-handoff");
});

test("Workflows checks an unknown result on the same run without resending the handoff", async () => {
  const { toast, requests, words, click } = await handoff("check_result");
  assert.ok(toast);
  const controls = toast.children.filter((part): part is Part => part instanceof Part && !!part.attrs["data-molis-failure-step"]);
  assert.equal(controls.length, 1);
  assert.equal(controls[0]!.attrs["data-molis-failure-step"], "check_result");
  assert.equal(controls[0]!.textContent, words("common.recovery.check-result"));
  click(controls[0]!);
  assert.deepEqual(requests, ["POST /workflows/instances/run/continue", "GET /workflows/instances/run", "GET /workflows/instances/run"]);
});

test("Workflows leaves cancellation quiet", async () => {
  const { toast, requests } = await handoff("abort");
  assert.equal(toast, undefined);
  assert.deepEqual(requests, ["POST /workflows/instances/run/continue"]);
});
