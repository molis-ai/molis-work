import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createContext, runInContext } from "node:vm";
import { createBrowserSurfaceDriver } from "@molis-ai/molis-work-service-browser";
import { feedbackFor } from "../horizontal/agent-host/dist/gateway-prompts.js";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { ROUND_TEXT_READER, type TextRange } from "@molis-ai/molis-work-contracts/text-range";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { answeringTitles } from "./fixtures/background-calls.js";
import { observeSurface, surfaceContext } from "./fixtures/surface-target.js";
import { browserTransport } from "./fixtures/surface-transport.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const title = "Fixture article";
const origin = "https://article.example";
const tail = "End of the article 🌿.";
const article = "a".repeat(5_999) + "🚀" + "b".repeat(14_300) + tail;
const label = "Search for ".repeat(10) + "a specific document";
const secret = "private password value";

async function fixture(t: TestContext) {
  const transport = await browserTransport(t), { page } = transport;
  let blocked = false, selection = "", retained: unknown;
  const node = (tagName: string, top: number, innerText: string, attributes: Record<string, string> = {}) => ({
    tagName, innerText, matches: (selector: string) => selector.split(",").includes(tagName.toLowerCase()), getAttribute: (name: string) => attributes[name] ?? null, checkVisibility: () => true,
    getBoundingClientRect: () => ({ left: 0, right: 200, top, bottom: top + 20, height: 20 }),
  });
  const buttons = [node("BUTTON", 0, label), { ...node("INPUT", 20, ""), type: "password", value: secret },
    { ...node("INPUT", 40, ""), type: "checkbox", checked: true }];
  const elements = [...buttons, node("P", 60, article)];
  const document = {
    title, body: { innerText: article }, documentElement: { scrollHeight: 600 },
    querySelector: () => null,
    querySelectorAll: (selector: string) => {
      const tags = selector.split(",").map(part => /^[a-z]+/u.exec(part)?.[0]);
      return elements.filter(element => tags.includes(element.tagName.toLowerCase()));
    },
    elementFromPoint: (_x: number, y: number) => buttons[Math.floor(y / 20)],
  };
  const world = createContext({ document, location: new URL(`${origin}/article`), innerWidth: 800, innerHeight: 600, scrollY: 0,
    getComputedStyle: () => ({ visibility: "visible", display: "block", pointerEvents: "auto", opacity: "1" }),
    getSelection: () => selection,
  });
  // Execute the production DOM programs across the real Host's CDP boundary, with fixture DOM geometry.
  transport.respondWith(({ method, params }) => {
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "article-frame" } } };
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    if (method === "Runtime.evaluate") {
      const value: unknown = runInContext(String(params.expression), world);
      if (params.returnByValue) return { result: { value } };
      retained = value;
      return { result: { objectId: "outline" } };
    }
    if (method === "Runtime.callFunctionOn") {
      const operation = runInContext(`(${String(params.functionDeclaration)})`, world) as () => unknown;
      return { result: { value: operation.call(retained) } };
    }
    if (method === "Runtime.releaseObjectGroup") retained = undefined;
    return undefined;
  });
  const session = await page.session();
  page.targetInfo({ targetId: session.targetId, title, url: `${origin}/article` });
  const surface = createBrowserSurfaceDriver(page, () => blocked);
  t.after(() => surface.close());
  return { ...transport, surface, select(text: string) { selection = text; }, block(value: boolean) { blocked = value; } };
}

function continuation(observation: string) {
  const ref = observation.split("\n").find(line => line.startsWith("{") && line.includes('"offset"'));
  assert.ok(ref, "the preview supplies structured range arguments");
  assert.match(observation, /\bpartial\b/iu);
  assert.ok(observation.includes(ROUND_TEXT_READER));
  return JSON.parse(ref) as { id: string; offset: number };
}

test("viewport and page previews mark omissions and read the remaining frozen text in the original round", async t => {
  const f = await fixture(t), decoder = new TextDecoder(), control = surfaceContext("reader");
  const read = async (id: string, offset: number) => {
    const range = await f.surface.readObservationText!(id, offset, undefined, control);
    assert.ok(range, "the driver recognizes its own observation reference");
    return range;
  };
  const outline = decoder.decode(await observeSurface(f.surface, "accessibility-tree", control));
  const tree = continuation(outline);
  assert.ok(!outline.includes(label) && !outline.includes(tail));
  assert.doesNotMatch(outline, /\p{Script=Han}/u, "the host uses English headings and control states");
  assert.match(outline, /\bchecked\b/u);
  assert.ok(!outline.includes("\ufffd"), "the viewport preview ends at a whole character");
  const { text: fullOutline, next } = await read(tree.id, tree.offset);
  assert.equal(next, null);
  assert.ok(fullOutline.includes(label) && fullOutline.endsWith(article));
  assert.ok(![outline, fullOutline].some(text => text.includes(secret)));
  await assert.rejects(f.surface.readObservationText!(tree.id, 0, 10, surfaceContext("reader")), { code: "browser.load_failed", text_key: "workbench.computer.error.observation-expired" });

  const dom = decoder.decode(await observeSurface(f.surface, "dom", control)), wholePage = continuation(dom);
  const sample = dom.slice(dom.indexOf("\n\n") + 2);
  assert.equal(wholePage.offset, sample.length);
  assert.ok(!sample.includes(tail));
  await assert.rejects(read(tree.id, 0), { code: "browser.load_failed", text_key: "workbench.computer.error.observation-expired" });
  const before = f.frames.length;
  const rest = await read(wholePage.id, wholePage.offset);
  assert.equal(rest.next, null);
  assert.ok((sample + rest.text).endsWith(article));
  assert.equal(f.frames.length, before, "continuation reads the capture without refreshing the live page");
  f.block(true);
  await assert.rejects(read(wholePage.id, 0), { code: "actions.forbidden", text_key: "workbench.browser.error.site-blocked" });
  assert.equal(f.frames.length, before, "the blocked site was not queried again");
  f.block(false);
  f.page.setControl({ mode: "taken-over", work_id: "reader", activity: null });
  f.page.setControl({ mode: "person", work_id: null, activity: null });
  await assert.rejects(read(wholePage.id, 0), { code: "browser.load_failed", text_key: "workbench.prologue.error.surface-changed" });

  assert.equal((await f.page.capture()).text, article, "a person hands over the whole readable page");
  const selected = `Original  selection\r\n\r\n${article}`;
  f.select(selected);
  const capture = await f.page.capture();
  assert.equal(capture.selection, true);
  assert.equal(capture.text, selected);
});

test("a read-only Agent round can follow a browser observation reference through the real model tool", { timeout: 30_000 }, async t => {
  const f = await fixture(t), root = await mkdtemp(join(tmpdir(), "browser-observation-agent-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let turn = 0, restored = "", absent = "";
  const endpoint = await loopbackModel(t, answeringTitles(text => cogniaScriptedResponse(undefined, text), async (_url, init: RequestInit) => {
    type Block = { type: string; content: string };
    const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    const body = JSON.parse(raw) as { tools: { name: string }[]; messages: { content: Block[] | string }[] };
    if (++turn === 1) {
      assert.ok(body.tools.some(tool => tool.name === ROUND_TEXT_READER));
      assert.ok(!body.tools.some(tool => tool.name === "surface-act"));
      return cogniaScriptedResponse({ name: ROUND_TEXT_READER, input: { id: "unissued-material", offset: 0 } });
    }
    const output = body.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
      .filter(block => block.type === "tool_result").at(-1)?.content;
    assert.ok(output);
    if (turn === 2) {
      absent = output;
      return cogniaScriptedResponse({ name: "surface-list", input: {} });
    }
    if (turn === 3) {
      const target = output.split(" — ")[0];
      return cogniaScriptedResponse({ name: "surface-observe", input: { target, kind: "dom" } });
    }
    if (turn === 4) {
      const reference = continuation(output);
      assert.ok(!output.includes(tail));
      return cogniaScriptedResponse({ name: ROUND_TEXT_READER, input: reference });
    }
    const page = JSON.parse(output) as TextRange & { source: string };
    assert.equal(page.source, "untrusted-browser-observation");
    assert.equal(page.next, null);
    restored = page.text;
    return cogniaScriptedResponse();
  }));
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId: "io.molis.browser-observation-test", appVersion: "1.0.0" }, storageRoot: root,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only", surfaces: { driverFor: () => f.surface },
  });
  try {
    const owner = { project_id: "project", plugin_id: "fixture", install_id: "test", actor_id: "reader" };
    // The side panel is a grant its caller gives the round; a read-only round may only look at it.
    const role = { role_id: "reader", execution: "read-only" as const, prompts: [], host_tools: ["context-remaining"], side_panel: () => true };
    const session = await adapter.createSession({ ...owner, role_id: role.role_id, title });
    const run = await adapter.start({ ...owner, session, role_id: role.role_id, role, task: "Read the attached page.", budget: { max_turns: 8 } });
    const view = await new Promise<Awaited<ReturnType<typeof adapter.read>>>(resolve => {
      const off = adapter.observe(run.ref, value => {
        if (["completed", "failed", "cancelled", "stopped"].includes(value.phase)) { queueMicrotask(off); resolve(value); }
      });
    });
    assert.equal(view.phase, "completed", view.stop_reason);
    assert.ok(absent.includes(feedbackFor()("roundMissing", { last: 1 })), `an unknown material must receive the round reader's own response, got ${absent}`);
    assert.ok(restored.length > tail.length && restored.endsWith(tail), "the model reads beyond the initial preview");
  } finally { await adapter.close(); }
});
