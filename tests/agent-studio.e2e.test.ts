import { BUILDER_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
/**
 * Golden E2E #45 (spec.md §5.5 & §6.2 #3, SLIM-17): Plugin Studio end-to-end.
 *
 * Covers:
 * 1. Real Studio workbench surface (`?openPlugin=<studio UUID>`) rendered in Chrome.
 * 2. Pillar 2 (Advanced Settings + C-05): human toggles/edits standards & custom instructions,
 *    verified in the rendered standards prompt and live Coding Agent system prompt; non-human
 *    callers (`agent`/`workflow`/`mcp`) are refused on `settings.save` / `settings.reset`.
 * 3. Pillar 1 (Coding Agent on the Home's Prologue AgentHost): live `session.send` in the draft's
 *    real folder only, executing real workspace read + `plugin_builder.build` +
 *    `plugin_builder.sandbox.test` tools; C-05 `session.control` (`kind: "answer"`) person-only.
 * 4. Pillar 3 (Isolated Test Sandbox) + 3b (`plugin_builder.package@1`): build + sandbox start/invoke/reset
 *    in an isolated ExtensionHost worker outside Home -> package under the draft's `plugin_uuid` ->
 *    real 1-step workbench install sheet (`pageHost.packageInstall`, trusted mouse press) ->
 *    installed plugin executes cleanly in the real project ExtensionHost with isolated partition DB.
 *
 * Uses file-level Chrome reuse (`sharedGoalChrome`), zero sleeps >= 500ms, and respects
 * `shouldSaveReviewScreenshots()`.
 */
import assert from "node:assert/strict";
import { sendBarrier } from "./fixtures/assistant-send-journey.js";
import { realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import {
  bindActionClient,
  LOCAL_PERSON_ACTOR_ID,
  PERSONAL_SPACE_PROJECT_ID,
  pinProvider,
  type ActionAudience,
  type ActionCallContext,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  ensureSystemAgentService,
  homePrompts,
  molisWorkHostProjectReference,
  PLUGIN_INSTALL_PERMISSIONS,
  pluginInstallActions,
  PluginPackageStore,
} from "@molis-ai/molis-work-app-local-host/testing";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import {
  PLUGIN_STUDIO_AGENT_OWNER,
  PLUGIN_STUDIO_PERMISSIONS,
  PLUGIN_STUDIO_STANDARDS_PROMPT_ID,
  PLUGIN_STUDIO_PROVIDER_ID,
  pluginStudioActions,
  StudioDrafts,
  StudioPlans,
  StudioQa,
  type StudioDraft,
  type StudioQaState,
  type StudioSandboxCall,
  type StudioSandboxReport,
  type StudioSettingsView,
} from "@molis-ai/molis-work-plugin-studio";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { packageManifest } from "./fixtures/code-package.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { asideReply } from "./fixtures/background-calls.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { operate, operationsOf, person } from "./fixtures/home-sandbox.js";
import { testProjectReference } from "./fixtures/test-home.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

const chrome = sharedGoalChrome();
const WAIT_MS = 30_000;
const SHEET = "[data-install-sheet]";
const STUDIO_NOTES_SQL = "CREATE TABLE IF NOT EXISTS studio_notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)";

const STUDIO_NOTES_SOURCE = `
import manifest from "../manifest.json";
export default {
  start(context) {
    const db = context.services.database;
    return {
      views: manifest.ui.contributions.map(contribution_id => ({ descriptor: {
        contribution_id, kind: "primary-page", label: manifest.name, slots: [],
        surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }],
      } })),
      actions: [
        {
          capability_id: "studio_notes.add",
          version: 1,
          async handle(caller, input) {
            await db.transaction(tx => {
              tx.run("INSERT INTO studio_notes (text) VALUES (?)", [input.text]);
            });
            context.services.ui?.invalidate({ topics: ["home"], reason: "note added" });
            return { added: input.text };
          },
        },
        {
          capability_id: "studio_notes.list",
          version: 1,
          handle() {
            return db.all("SELECT text FROM studio_notes ORDER BY id").map(row => String(row.text));
          },
        },
        {
          capability_id: "studio_notes.network",
          version: 1,
          handle() {
            context.requireGrant("network:fetch");
            return { reached: true };
          },
        },
      ],
    };
  },
};
`;

const STUDIO_NOTES_CLIENT = `
export default function mount(host) {
  const wrap = document.createElement("div");
  const btn = document.createElement("button");
  btn.type = "button";
  btn.id = "sandbox-add-note";
  btn.textContent = "Add sandbox note";
  const list = document.createElement("ul");
  list.id = "sandbox-note-list";
  const render = async () => {
    const rows = await host.invokeAction({ capability_id: "studio_notes.list" }, {});
    list.replaceChildren(...rows.map(text => {
      const li = document.createElement("li");
      li.textContent = String(text);
      return li;
    }));
  };
  btn.addEventListener("click", async () => {
    await host.invokeAction({ capability_id: "studio_notes.add" }, { text: "from live preview" });
    await render();
  });
  wrap.append(btn, list);
  host.root.replaceChildren(wrap);
  return render();
}
`;

function makeStudioNotesManifest(pluginUuid: string) {
  const base = packageManifest("studio-author", { pluginId: pluginUuid });
  const common = { scope: "project", audiences: ["user", "agent"], subject_kinds: [] } as const;
  return {
    ...base,
    name: "Studio Notes",
    summary: "Built and sandbox-checked in Plugin Studio",
    permissions: [
      { permission: "storage:private", reason: "Store studio notes in partition DB" },
      { permission: "notes:read", reason: "Read studio notes" },
      { permission: "notes:write", reason: "Write studio notes" },
      { permission: "ui:register", reason: "Emit UI invalidation" },
    ],
    databases: {
      partition: { version: 1, schema: STUDIO_NOTES_SQL, read_permission: "notes:read", write_permission: "notes:write" },
    },
    actions: [
      {
        capability_id: "studio_notes.add",
        operation: "command",
        action: {
          ...common,
          permissions: ["notes:write"],
          local_id: "notes.add",
          title: "Add studio note",
          description: "Save a note in partition DB.",
          kind: "operation",
          effect: "local_write",
          input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
          output_schema: { type: "object", properties: { added: { type: "string" } }, required: ["added"] },
        },
      },
      {
        capability_id: "studio_notes.list",
        operation: "query",
        action: {
          ...common,
          permissions: ["notes:read"],
          local_id: "notes.list",
          title: "List studio notes",
          description: "List saved notes.",
          kind: "query",
          effect: "read",
          input_schema: { type: "object", properties: {} },
          output_schema: { type: "array", items: { type: "string" } },
        },
      },
      {
        capability_id: "studio_notes.network",
        operation: "query",
        action: {
          ...common,
          permissions: [],
          local_id: "notes.network",
          title: "Probe undeclared network grant",
          description: "Verifies sandbox and host refuse undeclared permissions.",
          kind: "query",
          effect: "read",
          input_schema: { type: "object", properties: {} },
          output_schema: { type: "object", properties: { reached: { type: "boolean" } }, required: ["reached"] },
        },
      },
    ],
  };
}

function homePersonCaller(): ActionCallContext {
  return {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: null,
    audience: "user",
    principal: simulatedPrincipal("user"),
    permissions: [...PLUGIN_STUDIO_PERMISSIONS],
    locale: "en",
  };
}

function homeNonHumanCaller(audience: Exclude<ActionAudience, "user">): ActionCallContext {
  return {
    actor_id: `${audience}:probe`,
    project_id: null,
    audience,
    principal: simulatedPrincipal(audience, `${audience}:probe`),
    permissions: [...PLUGIN_STUDIO_PERMISSIONS],
    locale: "en",
  };
}

type SheetBrowser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;
/** The sheet to install (`confirm`) or to keep a plugin on trial (`keep`), once it can be agreed to: all of it was in sight for long enough. Real DOM and frames, zero fixed sleeps. */
async function sheetReady(browser: SheetBrowser, control: "confirm" | "keep"): Promise<void> {
  const sheet = `document.querySelector(${JSON.stringify(SHEET)})`, stage = control === "keep" ? "keep" : "review";
  await browser.waitFor(`${sheet}?.dataset.stage === "${stage}"`, WAIT_MS);
  await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  await browser.waitFor(`(() => { const sheet = ${sheet}, control = sheet?.querySelector('[data-framed-control="${control}"]'); return sheet?.dataset.stage === "${stage}" && !sheet.hasAttribute("data-unready") && !!control && !control.hasAttribute("aria-disabled"); })()`, WAIT_MS);
}
/** The person's own press on it. */
async function agree(browser: SheetBrowser, control: "confirm" | "keep"): Promise<void> {
  await sheetReady(browser, control);
  const point = await browser.evaluate<{ x: number; y: number }>(`(() => { const box = document.querySelector('${SHEET} [data-framed-control="${control}"]').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
  for (const type of ["mousePressed", "mouseReleased"]) await browser.command("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, browser.sessionId);
}

async function pollUntil<T>(read: () => Promise<T | undefined>, label: string, timeoutMs = WAIT_MS): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

test("SLIM-17 Plugin Studio renders workbench surface, enforces C-05 Advanced Settings, and runs live Coding Agent with build & sandbox tools", { timeout: 120_000 }, async t => {
  const priorSecret = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(() => {
    if (priorSecret === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND;
    else process.env.MOLIS_WORK_SECRET_BACKEND = priorSecret;
    resetSecretStoreCache();
  });

  type ModelRequest = { system?: unknown; messages?: unknown; tools?: Array<{ name: string; description?: string }> };
  const DIRECT = "change-reversible", studioCallOf = (capability_id: string) => ({ name: DIRECT, input: { capability_id, provider_id: PLUGIN_STUDIO_PROVIDER_ID, input: { build_uuid: buildUuidForModel } } });

  const requests: ModelRequest[] = [];
  let buildUuidForModel = "";
  let readFrom: number | undefined;
  let turn = 0, passedByQa = async () => {};

  const modelServer = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request.setEncoding("utf8")) raw += chunk;
    const aside = asideReply(raw);
    let result: Response;
    if (aside) {
      result = cogniaModelResponse(aside);
    } else {
      const body = JSON.parse(raw) as ModelRequest;
      requests.push(body);
      const toolNames = (body.tools ?? []).map(tool => tool.name);
      const listTool = toolNames.find(name => name === "list");
      const current = turn++;
      if (readFrom !== undefined && toolNames.includes("read-role-prompt")) {
        result = cogniaScriptedResponse({ name: "read-role-prompt", input: { prompt: PLUGIN_STUDIO_STANDARDS_PROMPT_ID, offset: readFrom, characters: 256 } });
        readFrom = undefined;
      } else if (current === 0 && listTool) {
        result = cogniaScriptedResponse({ name: listTool, input: { path: "." } });
      } else if (current === 1 || current === 2) {
        result = cogniaScriptedResponse(studioCallOf(current === 1 ? "plugin_builder.build" : "plugin_builder.sandbox.test"));
      } else {
        if (current === 3) await passedByQa();
        result = cogniaModelResponse("Draft built and verified in the isolated sandbox.");
      }
    }
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(await result.text());
  });
  await new Promise<void>(resolve => modelServer.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    modelServer.closeAllConnections();
    await new Promise<void>(resolve => modelServer.close(() => resolve()));
  });
  const address = modelServer.address();
  assert.ok(address && typeof address !== "string");

  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, {
    chrome,
    prepareHome: home => seedConfiguredModels(home, [{ provider_id: "fixture", model_id: "fixture-model" }], `http://127.0.0.1:${address.port}`),
  });
  if (!browser) return;
  await browser.setViewport(1440, 960);
  const { projectId, localHost } = browser;
  assert.ok(projectId && localHost);

  // 1. Real Studio workbench surface framed in Chrome (`plugin-builder` srcdoc frame).
  const studioFrame = await pluginFrameBrowser(t, browser, BUILDER_PLUGIN_ID);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${PERSONAL_SPACE_PROJECT_ID}/?openPlugin=${BUILDER_PLUGIN_ID}` }, browser.sessionId));
  await studioFrame.waitFor(`document.querySelector('[data-agent-studio] [data-act=example]')?.checkVisibility()`, WAIT_MS);
  if (shouldSaveReviewScreenshots()) {
    const folder = reviewEvidenceUrl("agent-studio/");
    await mkdir(folder, { recursive: true });
    const shot = await browser.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, browser.sessionId);
    await writeFile(new URL("studio-surface.png", folder), Buffer.from(shot.data, "base64"));
  }

  const homeActions = localHost.homeActionClient();
  const studioCall = <T>(capabilityId: string, input: Record<string, unknown>, caller: ActionCallContext = homePersonCaller()) =>
    homeActions.invoke(caller, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: capabilityId }, input) as Promise<T>;

  // 2. Pillar 2: Advanced Settings soft guidance + C-05 person-only mutation.
  const customRule = "Always title the plugin Pocket Ledger.";
  const saved = await studioCall<StudioSettingsView>("plugin_builder.settings.save", {
    settings: {
      standards: {
        "dark-mode": { enabled: false },
        locales: { level: "all" },
      },
      custom_instructions: [customRule],
      agent: { max_turns: 8, model: { provider_id: "fixture", model_id: "fixture-model" } },
    },
  });
  assert.equal(saved.effective.agent.max_turns, 8);
  assert.ok(!saved.prompt.includes("both light and dark appearance"), "disabled dark-mode standard is omitted");
  assert.ok(saved.prompt.includes("locales/zh.json"), "locales=all level takes effect in rendered prompt");
  assert.ok(saved.prompt.trimEnd().endsWith(customRule), "custom instructions appear after built-in standards");

  for (const audience of ["agent", "workflow", "mcp"] as const) {
    await assert.rejects(
      studioCall("plugin_builder.settings.save", { settings: { custom_instructions: ["Hijack"] } }, homeNonHumanCaller(audience)),
      (error: { code?: string }) => error.code === "actions.forbidden",
      `C-05: ${audience} cannot save Advanced Settings`,
    );
    await assert.rejects(
      studioCall("plugin_builder.settings.reset", {}, homeNonHumanCaller(audience)),
      (error: { code?: string }) => error.code === "actions.forbidden",
      `C-05: ${audience} cannot reset Advanced Settings`,
    );
  }

  // 3. Pillar 1: Live Coding Agent round on the Home's Prologue AgentHost.
  const { draft } = await studioCall<{ draft: StudioDraft }>("plugin_builder.drafts.create", { title: "Pocket Ledger" });
  buildUuidForModel = draft.build_uuid;
  // A round that built is over once QA has passed the build.
  passedByQa = async () => {
    const qa = new StudioQa(browser.homeDirectory), [need] = qa.save(draft.build_uuid, [{ via: "action", where: "Its page", keeps: "plugin", statement: "It starts", expected: "The sandbox runs it" }]);
    const { version } = await studioCall<StudioQaState>("plugin_builder.requirements.get", { build_uuid: draft.build_uuid });
    qa.record(draft.build_uuid, version!, "qa", [{ requirement_id: need!.requirement_id, result: "passed", evidence: "Seen." }]);
  };
  const started = await studioCall<{ session_id: string; run_id: string }>("plugin_builder.session.send", {
    build_uuid: draft.build_uuid,
    text: "List the draft files, build the draft, and verify it starts in the isolated sandbox.",
  });
  assert.ok(started.session_id && started.run_id);

  // The round finishes all its tool turns by itself: nothing it does in its own draft waits for the person.
  const reviews = ensureSystemAgentService(localHost, browser.homeDirectory).agentHost.reviews;
  const finished = await pollUntil(async () => {
    assert.deepEqual(reviews.list(PERSONAL_SPACE_PROJECT_ID, "pending"), [], "nobody is asked to approve");
    const { session } = await studioCall<{ session: AgentSessionView | null }>("plugin_builder.session.get", { build_uuid: draft.build_uuid });
    const run = session?.latest_run?.ref.run_id === started.run_id ? session.latest_run : undefined;
    if (!run) return undefined;
    if (run.phase === "completed" || run.phase === "failed" || run.phase === "cancelled") return run;
    return undefined;
  }, "Studio Coding Agent round completion");
  assert.equal(finished.phase, "completed", `expected completed round, got ${finished.phase}`);

  assert.ok(requests.length >= 4, `expected at least 4 live model turns (list, build, sandbox.test, reply), got ${requests.length}`);
  const firstRequest = requests[0]!;
  const systemText = JSON.stringify(firstRequest.system ?? "");
  assert.ok(systemText.includes(customRule), "Advanced Settings custom rule reached the live Coding Agent system prompt");
  assert.ok(!systemText.includes("both light and dark appearance"), "disabled Advanced Setting omitted from live Coding Agent prompt");
  assert.ok(JSON.stringify(firstRequest.messages ?? "").includes(draft.build_uuid), "draft build_uuid passed to model as data material");

  const registry = homePrompts(browser.homeDirectory);
  const shipped = registry.inForce(PLUGIN_STUDIO_AGENT_OWNER, PLUGIN_STUDIO_STANDARDS_PROMPT_ID);
  const receipts = () => registry.uses(shipped.use.key);
  for (const request of requests) {
    const instructions = JSON.stringify(request.system);
    assert.equal(instructions.split(customRule).length, 2, "each tool continuation carries the chosen rule once");
    assert.ok(!instructions.includes("both light and dark appearance"));
  }
  assert.equal(receipts().length, 1, "tool continuations share one dispatch");
  assert.equal(receipts()[0]!.hash, shipped.use.hash);
  assert.equal(receipts()[0]!.user_revision, null);

  const exposedTools = (firstRequest.tools ?? []).map(tool => tool.name);
  assert.ok(exposedTools.includes(DIRECT) && exposedTools.includes("delegate-work"), "it calls the Studio's actions through the gateway and may hand parts out");
  assert.equal(exposedTools.includes("run-command"), false, "Studio Coding Agent never runs arbitrary shell commands");
  for (const never of ["plugin_builder.drafts.delete", "plugin_builder.settings.save"]) assert.ok(!JSON.stringify(firstRequest).includes(never), `${never} is never offered`);

  // Confirm both build & sandbox.test tool results returned ok:true to the model.
  type Part = { type: string; name?: string; input?: unknown; id?: string; tool_use_id?: string; content?: unknown; is_error?: boolean };
  const messages = requests.at(-1)?.messages as Array<{ content: string | Part[] }>;
  const parts = messages.flatMap(message => Array.isArray(message.content) ? message.content : []);
  for (const suffix of ["plugin_builder.build", "plugin_builder.sandbox.test"]) {
    const call = parts.find(part => part.type === "tool_use" && part.name === DIRECT && (part.input as { capability_id?: string }).capability_id === suffix);
    assert.ok(call?.id, `model saw the call to ${suffix}`);
    const result = parts.find(part => part.type === "tool_result" && part.tool_use_id === call.id);
    assert.ok(result && !result.is_error, `a successful receipt for ${suffix}`);
    const content = typeof result.content === "string" ? result.content : JSON.stringify(result.content);
    assert.ok(content.includes('\\"ok\\":true') || content.includes('"ok":true'), `${suffix} itself succeeded`);
  }

  // C-05: non-human callers cannot answer a Studio Coding Agent question.
  for (const audience of ["workflow", "mcp"] as const) {
    await assert.rejects(
      studioCall("plugin_builder.session.control", {
        build_uuid: draft.build_uuid,
        run_id: started.run_id,
        control: { kind: "answer", pending_id: "q-1", text: "Yes" },
      }, homeNonHumanCaller(audience)),
      (error: { code?: string }) => error.code === "plugin_builder.answer_person_only",
      `C-05: ${audience} cannot answer Studio agent questions`,
    );
  }

  const nextRound = async (locale: "zh" | "ja") => {
    const before = requests.length;
    const next = await studioCall<typeof started>("plugin_builder.session.send", {
      build_uuid: draft.build_uuid, text: "Review the settings.",
    }, { ...homePersonCaller(), locale });
    assert.equal(next.session_id, started.session_id);
    const phase = await pollUntil(async () => {
      const { session } = await studioCall<{ session: AgentSessionView | null }>("plugin_builder.session.get", { build_uuid: draft.build_uuid });
      const run = session?.latest_run;
      return run?.ref.run_id === next.run_id && ["completed", "failed", "cancelled"].includes(run.phase) ? run.phase : undefined;
    }, "next Studio settings round");
    assert.equal(phase, "completed");
    return requests.slice(before);
  };
  const end = "最後一行 🧩 {{language}}";
  const long = await studioCall<StudioSettingsView>("plugin_builder.settings.save", {
    settings: { custom_instructions: ["line\n".repeat(15_000) + end] },
  });
  readFrom = long.prompt.indexOf(end);
  assert.ok(readFrom > 64_000);
  const paged = await nextRound("ja");
  assert.equal(paged.length, 2);
  assert.ok(!JSON.stringify(paged[0]!.system).includes(end));
  assert.ok(JSON.stringify(paged[1]!.messages).includes(end), "the model read the final line of the selected standards");
  assert.equal(receipts().length, 2);
  // Reset Advanced Settings back to built-in defaults.
  const reset = await studioCall<StudioSettingsView>("plugin_builder.settings.reset", {});
  assert.ok(reset.prompt.includes("both light and dark appearance"), "reset restores built-in standards");
  assert.ok(!reset.prompt.includes(customRule), "reset clears custom instructions");
  const restored = await nextRound("zh");
  assert.equal(restored.length, 1);
  const after = JSON.stringify(restored[0]!.system);
  assert.ok(after.includes("both light and dark appearance") && !after.includes(customRule) && !after.includes(end));
  assert.equal(new Set(receipts().map(use => use.call_id)).size, 3);
  assert.ok(receipts().every(use => use.hash === shipped.use.hash && use.user_revision === null));
  assert.ok(!JSON.stringify(receipts()).includes(end));
});

test("Studio keeps rules and switches through a slow save, a failed save and a retry", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { origin, sessionId, navigate, command, localHost } = browser;
  assert.ok(localHost);
  const frame = await pluginFrameBrowser(t, browser, BUILDER_PLUGIN_ID);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${PERSONAL_SPACE_PROJECT_ID}/?openPlugin=${BUILDER_PLUGIN_ID}` }, sessionId));
  const enter = async () => {
    await frame.waitFor("document.querySelector('[data-act=example]')?.checkVisibility()", WAIT_MS);
    await frame.click("#as-more-button");
    await frame.click("#as-more [data-act=settings]");
    await frame.waitFor("document.querySelector('[data-own-rules]')?.checkVisibility()");
  };
  const values = () => frame.evaluate("[document.querySelector('[data-own-rules]').value, document.querySelector('[data-standard=indexes-and-pagination]').checked]");
  const typeRule = async (text: string) => {
    await frame.click("[data-own-rules]");
    await command("Input.insertText", { text }, sessionId);
  };
  await enter();
  const gate = await sendBarrier(browser, [{ urlPattern: "*/api/host/plugin-page-actions*", requestStage: "Request" }], "POST");
  try {
    await typeRule("逐项检验");
    await frame.click("label:has([data-standard=indexes-and-pagination])");
    const first = await gate.next();
    assert.ok(first.request.postData?.includes("plugin_builder.settings.save"));
    await frame.click("[data-act=settings-done]");
    assert.deepEqual(await values(), ["逐项检验", false]);
    assert.equal(await frame.evaluate("document.querySelector('[data-own-rules]').checkVisibility()"), true);
    await gate.release(first);
    const second = await gate.next();
    await gate.drop(second);
    await frame.waitFor("document.querySelector('[data-act=settings-retry]')?.checkVisibility()");
    await frame.click("[data-act=settings-done]");
    await frame.click("[data-page-dialog=confirm][open] button[type=button]");
    assert.deepEqual(await values(), ["逐项检验", false]);
    await frame.click("[data-act=settings-retry]");
    await gate.release(await gate.next());
  } finally { await gate.close(); }
  await frame.click("[data-act=settings-done]");
  await enter();
  assert.deepEqual(await values(), ["逐项检验", false]);
  const { settings } = await localHost.homeActionClient().invoke(homePersonCaller(), { provider_id: PLUGIN_STUDIO_PROVIDER_ID,
    capability_id: "plugin_builder.settings.get" }, {}) as StudioSettingsView;
  assert.deepEqual(settings.custom_instructions, ["逐项检验"]);
  assert.equal(settings.standards?.["indexes-and-pagination"]?.enabled, false);
  await frame.click("[data-act=settings-reset]");
  await frame.click("[data-page-dialog=confirm][open] button[type=submit]");
  await frame.waitFor("!document.querySelector('[data-own-rules]').value");
  assert.deepEqual(await values(), ["", true]);
});

test("Studio tells drafts with the same title apart, and deletes the one that is open after asking", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { projectId, localHost } = browser;
  assert.ok(projectId && localHost);
  await browser.setViewport(1440, 960);
  const call = <T>(name: string, input: Record<string, unknown>) => localHost.homeActionClient().invoke(homePersonCaller(), { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: `plugin_builder.${name}` }, input) as Promise<T>;
  const title = "Studio Notes", made: StudioDraft[] = [];
  for (let one = 0; one < 2; one += 1) made.push((await call<{ draft: StudioDraft }>("drafts.create", { title })).draft);
  const frame = await pluginFrameBrowser(t, browser, BUILDER_PLUGIN_ID);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${PERSONAL_SPACE_PROJECT_ID}/?openPlugin=${BUILDER_PLUGIN_ID}` }, browser.sessionId));
  const rows = "[...document.querySelectorAll('.as-drafts [data-act=open]')]";
  await frame.waitFor(`${rows}.length === 2`, WAIT_MS);
  const labels = await frame.evaluate<string[]>(`${rows}.map(row => row.innerText.trim())`);
  assert.ok(labels.every(label => label.includes(title) && label.length > title.length), "each says when it was made");

  const [gone, kept] = made as [StudioDraft, StudioDraft];
  await frame.click(`[data-act=open][data-value="${gone.build_uuid}"]`);
  await frame.waitFor(`document.querySelector('[data-studio-title]')?.checkVisibility() && document.querySelector('[data-studio-title]').textContent === ${JSON.stringify(title)}`, WAIT_MS);
  const dialog = "[data-page-dialog=confirm][open]";
  for (const action of ["button", "submit"]) {
    await frame.waitFor("document.querySelector('#as-more [data-act=delete]').hidden === false", WAIT_MS);
    await frame.click("#as-more-button");
    await frame.click("#as-more [data-act=delete]");
    await frame.waitFor(`document.querySelector('${dialog}')?.checkVisibility()`);
    assert.ok((await frame.evaluate<string>(`document.querySelector('${dialog}').innerText`)).includes(title));
    await frame.click(`${dialog} button[type=${action}]`);
    await frame.waitFor(`!document.querySelector('${dialog}')`);
    if (action === "button") assert.equal((await call<{ drafts: StudioDraft[] }>("drafts.list", {})).drafts.length, 2);
  }
  await frame.waitFor(`${rows}.length === 1`, WAIT_MS);
  assert.deepEqual((await call<{ drafts: StudioDraft[] }>("drafts.list", {})).drafts.map(draft => draft.build_uuid), [kept.build_uuid]);
});

test("Studio shows nothing of a draft that was left: what was still being read of it when another was opened stays out", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { localHost, sessionId } = browser;
  assert.ok(localHost);
  await browser.setViewport(1440, 960);
  const made: StudioDraft[] = [];
  for (const title of ["Slow Ledger", "Quick Ledger"]) made.push((await localHost.homeActionClient().invoke(homePersonCaller(), { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.drafts.create" }, { title }) as { draft: StudioDraft }).draft);
  const [slow, quick] = made as [StudioDraft, StudioDraft], held: (() => void)[] = [];
  let holding = true;
  const off = browser.on("Fetch.requestPaused", (params, session) => {
    const { requestId, request } = params as { requestId: string; request: { postData?: string } };
    const go = () => { void browser.command("Fetch.continueRequest", { requestId }, session).catch(() => undefined); };
    if (holding && request.postData?.includes("plugin_builder.drafts.get") && request.postData.includes(slow.build_uuid)) held.push(go); else go();
  });
  t.after(off);
  await browser.command("Fetch.enable", { patterns: [{ urlPattern: "*/api/host/plugin-page-action*" }] }, sessionId);
  const frame = await pluginFrameBrowser(t, browser, BUILDER_PLUGIN_ID), title = "document.querySelector('[data-studio-title]').textContent", opened = "document.querySelector('#as-more [data-act=delete]').hidden === false";
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${PERSONAL_SPACE_PROJECT_ID}/?openPlugin=${BUILDER_PLUGIN_ID}` }, sessionId));
  await frame.waitFor("document.querySelectorAll('.as-drafts [data-act=open]').length === 2", WAIT_MS);
  const bar = "document.querySelector('[data-assistant-island]')", field = `${bar}.querySelector('.mw-composer__input')`;
  const ready = `globalThis.molisBarReceivers.front()?.options.entry === 'studio' && !!globalThis.molisBarReceivers.front().box?.() && !${field}.disabled`;
  const unsent = `${field}.value === '做报销工具' && ${bar}.querySelector('.mw-upload:not(.is-reading,.is-failed) .mw-composer__name')?.textContent === '报销表.csv' && ${bar}.querySelector('[data-composer-send]')?.disabled === false`;
  await browser.waitFor(ready, WAIT_MS);
  await browser.evaluate(`(() => {
    const box = ${field}, data = new DataTransfer();
    box.value = '做报销工具'; box.dispatchEvent(new InputEvent('input', { bubbles: true }));
    data.items.add(new File(['code,total'], '报销表.csv', { type: 'text/csv' }));
    box.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData: data }));
  })()`);
  await browser.waitFor(unsent, WAIT_MS);
  await frame.click(`[data-act=open][data-value="${slow.build_uuid}"]`);
  for (const until = Date.now() + WAIT_MS; !held.length && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(held.length, "the first one is being read");
  await browser.waitFor(`${field}.disabled && !${field}.value && !${bar}.querySelector('.mw-upload')`, WAIT_MS);
  await frame.click("[data-act=home]");
  await frame.waitFor(`document.querySelector('[data-act=open][data-value="${quick.build_uuid}"]')?.checkVisibility()`, WAIT_MS);
  await browser.waitFor(`${ready} && ${unsent}`, WAIT_MS);
  await frame.click(`[data-act=open][data-value="${quick.build_uuid}"]`);
  await frame.waitFor(`${title} === ${JSON.stringify(quick.title)}`, WAIT_MS);
  holding = false;
  for (const go of held.splice(0)) go();
  await frame.waitFor(opened, WAIT_MS);
  await browser.waitFor(`${ready} && !${field}.value && !${bar}.querySelector('.mw-upload')`, WAIT_MS);
  await frame.evaluate("new Promise(resolve => setTimeout(resolve, 300))");
  assert.equal(await frame.evaluate(title), quick.title);
});

test("B13 The Studio opens in the person's own space from any project; what cannot be read or done is said, with a way to try again", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { projectId, localHost, sessionId } = browser;
  assert.ok(projectId && localHost);
  await browser.setViewport(1440, 960);
  const { draft } = await localHost.homeActionClient().invoke(homePersonCaller(), { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.drafts.create" }, { title: "Pocket Ledger" }) as { draft: StudioDraft };
  // The page's calls go through the workbench: one of them is refused here as often as `refusing` says.
  let refusing: { action: string; times: number } | null = { action: "plugin_builder.drafts.list", times: 1 };
  const off = browser.on("Fetch.requestPaused", (params, session) => {
    const { requestId, request } = params as { requestId: string; request: { postData?: string } };
    const refuse = refusing && refusing.times > 0 && request.postData?.includes(refusing.action);
    if (refuse) refusing!.times -= 1;
    void browser.command(refuse ? "Fetch.fulfillRequest" : "Fetch.continueRequest", refuse
      ? { requestId, responseCode: 503, responseHeaders: [{ name: "content-type", value: "application/json" }], body: Buffer.from(JSON.stringify({ error: "Not now", code: "actions.unavailable", recovery: "retry" })).toString("base64") }
      : { requestId }, session).catch(() => undefined);
  });
  t.after(off);
  await browser.command("Fetch.enable", { patterns: [{ urlPattern: "*/api/host/plugin-page-action*" }] }, sessionId);
  const frame = await pluginFrameBrowser(t, browser, BUILDER_PLUGIN_ID);
  const visit = async () => {
    await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${BUILDER_PLUGIN_ID}` }, sessionId));
    await browser.waitFor(`document.body.dataset.projectId === ${JSON.stringify(PERSONAL_SPACE_PROJECT_ID)}`, WAIT_MS);
  };
  await visit();

  await frame.waitFor("document.querySelector('[data-load-failed]')?.innerText.trim().length > 0", WAIT_MS);
  assert.equal(refusing.times, 0);
  assert.equal(await frame.evaluate("document.querySelectorAll('[data-act=open]').length"), 0, "a list that was not read is not called empty");
  await frame.click("[data-load-failed] button");
  await frame.waitFor("document.querySelectorAll('.as-drafts [data-act=open]').length === 1", WAIT_MS);

  await frame.click("[data-act=open]");
  await frame.waitFor(`document.querySelector('[data-studio-title]').textContent === ${JSON.stringify(draft.title)}`, WAIT_MS);
  await frame.waitFor("document.querySelector('#as-more [data-act=delete]').hidden === false", WAIT_MS);
  refusing = { action: "plugin_builder.drafts.delete", times: 1 };
  await frame.click("#as-more-button");
  await frame.click("#as-more [data-act=delete]");
  await frame.click("[data-page-dialog=confirm][open] button[type=submit]");
  await frame.waitFor("[...document.querySelectorAll('[data-failure-toast]')].some(toast => toast.checkVisibility() && toast.innerText.trim())", WAIT_MS);
  assert.equal(await frame.evaluate("document.querySelector('[data-studio-title]').textContent"), draft.title, "what was refused changed nothing");

  // B6: a read that fails as the page opens says nothing of the draft that was open. It is still the one to come back to.
  const opened = `!document.querySelector("[data-studio-work]")?.hidden && document.querySelector("[data-studio-title]")?.textContent === ${JSON.stringify(draft.title)}`;
  refusing = { action: "plugin_builder.drafts.list", times: 1 };
  await visit();
  await frame.waitFor(opened, WAIT_MS);
  assert.equal(refusing.times, 0);
  refusing = { action: "plugin_builder.drafts.get", times: 1 };
  await visit();
  await frame.waitFor("document.querySelector('[data-studio-start]')?.hidden === false && document.querySelectorAll('.as-drafts [data-act=open]').length === 1", WAIT_MS);
  assert.equal(refusing.times, 0);
  await visit();
  await frame.waitFor(opened, WAIT_MS);
});

test("114-2 the person can stop the members while the assistant's own turn is over, and swaps a corrected table in only after they read what goes with the earlier one", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { localHost, sessionId } = browser;
  assert.ok(localHost);
  await browser.setViewport(1440, 960);
  const { draft } = await localHost.homeActionClient().invoke(homePersonCaller(), { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.drafts.create" }, { title: "Pocket Ledger" }) as { draft: StudioDraft };
  // The records of a draft whose assistant handed a part out and ended its turn; what the members are at is told by the conversation's wait alone.
  const run = { session_id: "s", run_id: "r" };
  const over = { ref: run, frozen: { text_materials: [], image_materials: [] }, phase: "completed", ended_at: "2026-12-30T00:00:00Z", awaiting_input: [], turns: [], activity: [] };
  let atWork = true, again = ["november.csv"];
  const asked: { action: string; input: Record<string, unknown> }[] = [];
  const answers: Record<string, (input: Record<string, unknown>) => unknown> = {
    "plugin_builder.session.get": () => ({ session: { session: { runtime_id: "prologue", session_id: "s" }, title: "", runs: [run], latest_run: over },
      waits: atWork ? { session_id: "s", wait: { wait_id: "w", session_id: "s", run_id: "r", for_rounds: ["r"], state: "waiting" }, continuation: { session_id: "s", state: "armed", auto: true } } : null, resting: false, stopped: !atWork }),
    "plugin_builder.session.round": () => ({ round: over }),
    "plugin_builder.session.control": () => { atWork = false; return { ok: true }; },
    "plugin_builder.drafts.get": () => ({ draft, installed: { trial: true, content: "one", current: true, renewal: null, tables_waiting: 0, tables_replacing: again, tables_untaken: [] } }),
    "plugin_builder.tables.move": () => { again = []; return { sheets: [], left_in: ["October"] }; },
  };
  const off = browser.on("Fetch.requestPaused", (params, session) => {
    const { requestId, request } = params as { requestId: string; request: { postData?: string } };
    const body = JSON.parse(request.postData ?? "{}") as { reference?: { capability_id?: string }; input?: Record<string, unknown> }, action = body.reference?.capability_id ?? "", answer = Object.hasOwn(answers, action) ? answers[action] : undefined;
    if (answer) asked.push({ action, input: body.input ?? {} });
    void browser.command(answer ? "Fetch.fulfillRequest" : "Fetch.continueRequest", answer
      ? { requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "application/json" }], body: Buffer.from(JSON.stringify(answer(body.input ?? {}))).toString("base64") } : { requestId }, session).catch(() => undefined);
  });
  t.after(off);
  await browser.command("Fetch.enable", { patterns: [{ urlPattern: "*/api/host/plugin-page-action*" }] }, sessionId);
  const frame = await pluginFrameBrowser(t, browser, BUILDER_PLUGIN_ID), of = (action: string) => asked.filter(one => one.action === action).map(({ input }) => input);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${PERSONAL_SPACE_PROJECT_ID}/?openPlugin=${BUILDER_PLUGIN_ID}` }, sessionId));
  await frame.waitFor("document.querySelectorAll('.as-drafts [data-act=open]').length === 1", WAIT_MS);
  await frame.click("[data-act=open]");
  const STOP = "[data-composer-stop]", SWAP = "[data-act=swap-tables]";
  // The box is the workbench's own bar, outside the page's frame.
  await browser.waitFor(`document.querySelector(${JSON.stringify(STOP)})?.checkVisibility()`, WAIT_MS);
  assert.equal(await frame.evaluate(`!!document.querySelector(${JSON.stringify(SWAP)})`), false, "nothing is swapped under a team at work");
  await browser.click(STOP);
  await browser.waitFor(`!document.querySelector(${JSON.stringify(STOP)})`, WAIT_MS);
  await frame.waitFor(`document.querySelector(${JSON.stringify(SWAP)})?.checkVisibility()`, WAIT_MS);
  assert.deepEqual(of("plugin_builder.session.control"), [{ build_uuid: draft.build_uuid, run_id: "r", control: { kind: "stop" } }]);
  assert.match(String(await frame.evaluate(`document.querySelector(${JSON.stringify(SWAP)}).closest(".as-look").innerText`)), /november\.csv/u);
  assert.deepEqual(of("plugin_builder.tables.move"), []);
  await frame.click(SWAP);
  await frame.waitFor(`!document.querySelector(${JSON.stringify(SWAP)})`, WAIT_MS);
  assert.deepEqual(of("plugin_builder.tables.move"), [{ build_uuid: draft.build_uuid, replace: ["november.csv"] }]);
  await frame.waitFor("document.body.innerText.includes('October')", WAIT_MS);
});

test("SLIM-17 3b the Studio page shows a draft's build in its sandbox (C-09, C-10) and starts its trial through the real install sheet", { timeout: 240_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  await browser.setViewport(1440, 960);
  const { homeDirectory, localHost } = browser;
  assert.ok(localHost);

  const homeActions = localHost.homeActionClient();
  const studioCall = <T>(capabilityId: string, input: Record<string, unknown>) =>
    homeActions.invoke(homePersonCaller(), { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: capabilityId }, input) as Promise<T>;

  // 1. Create a real draft and write a full partition-SQLite + client.ts plugin into its draft folder.
  const { draft } = await studioCall<{ draft: StudioDraft }>("plugin_builder.drafts.create", { title: "Studio Notes" });
  const drafts = new StudioDrafts(homeDirectory, () => partitionRoot(realpathSync(homeDirectory), PERSONAL_SPACE_PROJECT_ID));
  const folders = drafts.folders(draft.build_uuid);
  // Preserve the draft's actual stage and locale. A sandbox can display client.ts without an installed view, a trial cannot.
  const manifestPath = join(folders.draft, "manifest.json");
  const { ui } = JSON.parse(await readFile(manifestPath, "utf8"));
  await writeFile(manifestPath, JSON.stringify({ ...makeStudioNotesManifest(draft.plugin_uuid), ui }, null, 2));
  await writeFile(join(folders.draft, "src/index.ts"), STUDIO_NOTES_SOURCE);
  await writeFile(join(folders.draft, "src/client.ts"), STUDIO_NOTES_CLIENT);

  // Unbuilt checks: sandbox reports build-missing without throwing; package refuses cleanly.
  const unbuilt = await studioCall<StudioSandboxReport>("plugin_builder.sandbox.test", { build_uuid: draft.build_uuid });
  assert.equal(unbuilt.ok, false);
  assert.equal(unbuilt.problems[0]?.code, "build-missing");
  await assert.rejects(
    studioCall("plugin_builder.package", { build_uuid: draft.build_uuid }),
    (error: { code?: string }) => error.code === "plugin_builder.package_unbuilt",
  );

  // 2. A build of the team's shows beside the conversation, running in the sandbox, with nothing to press for it.
  const built = await studioCall<{ ok: boolean }>("plugin_builder.build", { build_uuid: draft.build_uuid });
  assert.equal(built.ok, true, JSON.stringify(built));
  const studioFrame = await pluginFrameBrowser(t, browser, BUILDER_PLUGIN_ID);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${PERSONAL_SPACE_PROJECT_ID}/?openPlugin=${BUILDER_PLUGIN_ID}` }, browser.sessionId));
  await studioFrame.waitFor(`Boolean(document.querySelector('[data-act=open][data-value="${draft.build_uuid}"]'))`, WAIT_MS);
  await studioFrame.click(`[data-act=open][data-value="${draft.build_uuid}"]`);
  await studioFrame.waitFor("document.querySelector('[data-studio-work]').dataset.stage === 'ready' && document.querySelector('[data-act=try]')?.checkVisibility()", WAIT_MS);
  await browser.waitFor("document.querySelector('[data-plugin-embedded=sandbox] iframe')?.checkVisibility()", WAIT_MS);
  const previewUrl = await browser.evaluate<string>("document.querySelector('[data-plugin-embedded=sandbox] iframe').getAttribute('src')");
  assert.ok(previewUrl.startsWith(`/studio-sandbox/${draft.build_uuid}?i=`));
  const { client_url: clientUrl = "" } = await studioCall<{ client_url?: string }>("plugin_builder.sandbox.preview", { build_uuid: draft.build_uuid });
  assert.ok(clientUrl.startsWith(`/studio-sandbox/${draft.build_uuid}/client.mjs?i=`));

  // Verify undeclared permission is refused inside the sandbox without blocking preview or install.
  const network = await studioCall<StudioSandboxCall>("plugin_builder.sandbox.invoke", {
    build_uuid: draft.build_uuid, capability_id: "studio_notes.network",
  });
  assert.equal(network.ok, false);
  assert.ok(network.error?.text);

  // 3. Open the dedicated sandbox preview URL in a live Chrome tab (Look-ahead ③), verify srcdoc mounts client.mjs
  //    (C-01 Origin:null + script + HMAC) and invoking an action inside srcdoc writes ONLY to the sandbox DB.
  const { targetId: previewTarget } = await browser.command<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
  t.after(async () => { await browser.command("Target.closeTarget", { targetId: previewTarget }).catch(() => undefined); });
  const { sessionId: previewSession } = await browser.command<{ sessionId: string }>("Target.attachToTarget", { targetId: previewTarget, flatten: true });
  await browser.command("Page.enable", {}, previewSession);
  const previewEval = async <T = unknown>(expression: string): Promise<T> => {
    const res = await browser.command<{ result: { value: T }; exceptionDetails?: unknown }>("Runtime.evaluate", {
      expression, awaitPromise: true, returnByValue: true,
    }, previewSession);
    assert.equal(res.exceptionDetails, undefined, JSON.stringify(res.exceptionDetails));
    return res.result.value;
  };
  const previewFrame = await pluginFrameBrowser(t, {
    command: browser.command,
    on: browser.on,
    evaluate: previewEval,
    sessionId: previewSession,
  }, "studio-sandbox", undefined, "[data-studio-sandbox-frame]");
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + previewUrl }, previewSession), previewSession);
  await pollUntil(async () => (await previewEval<string>("document.body.dataset.studioSandboxReady ?? ''")) === "mounted" ? true : undefined, "sandbox_preview srcdoc mounted");
  assert.equal(await previewEval<string>("document.querySelector('[data-studio-sandbox-frame]')?.getAttribute('sandbox')"), "allow-scripts allow-forms", "C-10: no allow-same-origin");

  // Locate the opaque-origin srcdoc OOPIF child frame, confirm origin === "null" (C-10), and click the plugin's button inside it.
  await previewFrame.waitFor(`document.getElementById("sandbox-add-note") !== null`, WAIT_MS);
  assert.equal(await previewFrame.evaluate<string>("window.origin"), "null", "C-10: sandbox_preview runs in an opaque null origin");
  await previewFrame.evaluate(`document.getElementById("sandbox-add-note").click()`);
  await previewFrame.waitFor(`(document.getElementById("sandbox-note-list")?.textContent ?? "").includes("from live preview")`, WAIT_MS);

  // Sandbox staged code is NEVER mistaken for an installed package in PluginPackageStore.
  assert.deepEqual(new PluginPackageStore(homeDirectory).releasesOf(draft.plugin_uuid), []);

  // Close the sandbox preview tab and bring the Studio workbench tab back to the front before real mouse input.
  await browser.command("Target.closeTarget", { targetId: previewTarget }).catch(() => undefined);
  await browser.command("Page.bringToFront", {}, browser.sessionId);

  // 4. C-09: a reset invalidates the old preview_url and client_url at once (404).
  await studioCall("plugin_builder.sandbox.reset", { build_uuid: draft.build_uuid });
  assert.equal((await fetch(browser.origin + previewUrl)).status, 404, "C-09: preview_url immediately 404 after sandbox reset");
  assert.equal((await fetch(browser.origin + clientUrl, { headers: { origin: "null", "sec-fetch-dest": "script" } })).status, 404, "C-09: client_url immediately 404 after sandbox reset");

  // Where there is room for one of the two, the way back from the code and what the preview is are still in sight.
  await browser.setViewport(390, 844);
  const inSight = (selector: string) => studioFrame.waitFor(`Boolean(document.querySelector(${JSON.stringify(selector)})?.checkVisibility())`, WAIT_MS);
  await studioFrame.click("#as-more-button");
  await studioFrame.click("#as-more [data-act=code]");
  await inSight("[data-code] pre");
  await studioFrame.click("[data-act=tool]");
  await browser.waitFor("document.querySelector('[data-plugin-embedded=sandbox] iframe')?.checkVisibility()", WAIT_MS);
  await inSight("[data-cap] span");
  await browser.setViewport(1440, 960);

  // 5. Start the trial on the page -> the real install sheet of the workbench -> trusted press. It opens as well where the ways to choose from
  //    still stand: the assistant has built one to try something out, and the person tries that.
  const plans = new StudioPlans(homeDirectory), id = draft.build_uuid;
  const outline = { steps: [{ now: "Write it down", then: "It is kept", who: "plugin" as const }], uses: [],
    pages: [{ title: "Tasks", why: "Track progress" }, { title: "Report", why: "Share progress" }],
    rules: [{ text: "Remind me on the {day}", choices: ["25th", "last day"] }] };
  const { plan } = plans.save(id, { ...outline, options: [{ title: "By date", why: "Today first" }] });
  plans.choose(id, { option: plan!.options[0]!.id, later: [plan!.pages[1]!.id], rules: { [plan!.rules[0]!.id]: "last day" } });
  plans.save(id, { ...outline, pages: outline.pages.slice(1), options: [{ title: "A list", why: "Newest first" }, { title: "A board", why: "By state" }] });
  await browser.reloadPage();
  await studioFrame.waitFor("document.querySelector('[data-studio-work]')?.dataset.stage === 'pick' && document.querySelector('[data-act=try]')?.checkVisibility()", WAIT_MS);
  const pageSelected = () => studioFrame.evaluate("document.querySelector('[data-act=later]').getAttribute('aria-pressed')");
  assert.equal(await pageSelected(), "false", "Report was put off even though it is now the only page");
  await studioFrame.click("[data-act=later]");
  assert.equal(await pageSelected(), "true");
  assert.equal(await studioFrame.evaluate("document.querySelector('[data-act=word]').textContent.trim()"), "last day");
  assert.deepEqual(await studioFrame.evaluate("[...document.querySelectorAll('[data-act=pick]')].map(one => [one.querySelector('.as-name').getAttribute('aria-label') ?? one.querySelector('.as-name').textContent, one.getAttribute('aria-pressed'), ...['mark', 'why'].map(part => one.querySelector(`.as-credit__${part}`).checkVisibility())])"),
    [["A list", "true", true, true], ["A board", "false", true, true]], "beside a tool the ways are a list to choose from: which is chosen and why each, in sight");
  await studioFrame.click("[data-act=draw]");
  await studioFrame.waitFor("Boolean(document.querySelector('.as-pad svg')?.getAttribute('viewBox'))", WAIT_MS);
  assert.ok(await studioFrame.evaluate<boolean>("(() => { const sheet = document.querySelector('.as-pad svg'), [, , width, height] = sheet.getAttribute('viewBox').split(' ').map(Number); return width > 300 && Math.abs(width / height - sheet.clientWidth / sheet.clientHeight) < .02; })()"), "a circle that is drawn is a circle in the picture");
  await studioFrame.click("[data-act=pad-leave]");
  await studioFrame.click("[data-act=try]");

  await sheetReady(browser, "confirm");
  if (shouldSaveReviewScreenshots()) {
    const folder = reviewEvidenceUrl("agent-studio/");
    await mkdir(folder, { recursive: true });
    const shot = await browser.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, browser.sessionId);
    await writeFile(new URL("studio-package-install-sheet.png", folder), Buffer.from(shot.data, "base64"));
  }

  // Real trusted mouse press on confirm control installs the Studio-built package.
  await agree(browser, "confirm");

  // 6. On trial it is the plugin itself, in the person's space: its page stands beside the conversation, and its actions run in the real ExtensionHost.
  await studioFrame.waitFor("document.querySelector('[data-studio-work]').dataset.stage === 'trial'", WAIT_MS);
  const reference = await testProjectReference(localHost, homeDirectory)(PERSONAL_SPACE_PROJECT_ID);
  const projectActions = localHost.actionClient(reference);
  const baseCaller = person(PERSONAL_SPACE_PROJECT_ID);
  const projectCaller = { ...baseCaller, permissions: [...(baseCaller.permissions ?? []), "notes:read", "notes:write"] };
  const ops = await operationsOf(projectActions, projectCaller, draft.plugin_uuid);
  const initialInstalled = await operate(projectActions, projectCaller, ops, "notes.list", {}) as string[];
  assert.deepEqual(initialInstalled, [], "installed plugin partition DB is completely isolated from sandbox preview writes");

  await operate(projectActions, projectCaller, ops, "notes.add", { text: "from installed plugin" });
  const afterInstallWrite = await operate(projectActions, projectCaller, ops, "notes.list", {}) as string[];
  assert.deepEqual(afterInstallWrite, ["from installed plugin"]);

  // The person's answer is bound to this opened trial. A build waiting to be put in must not take its place.
  const qa = new StudioQa(homeDirectory);
  const [need] = qa.save(id, [{ via: "person", where: "Its page", keeps: "plugin", statement: "Read a real note", expected: "The note I added is visible" }]);
  const record = (version: string) => qa.record(id, version, "qa", [{ requirement_id: need!.requirement_id, result: "unverifiable", evidence: "Only available on trial" }]);
  const first = drafts.version(id)!;
  record(first);
  await browser.reloadPage();
  const installedPage = await pluginFrameBrowser(t, browser, draft.plugin_uuid, undefined, `[data-plugin-embedded="${draft.plugin_uuid}"] iframe[data-plugin-frame]`);
  await installedPage.waitFor("document.querySelector('#sandbox-note-list li')?.textContent === 'from installed plugin'", WAIT_MS);
  await studioFrame.waitFor("document.querySelector('[data-act=seen]')?.checkVisibility()", WAIT_MS);
  await studioFrame.click("[data-act=seen]");
  await studioFrame.waitFor("!document.querySelector('[data-act=seen]')", WAIT_MS);
  assert.deepEqual(qa.state(id, first).requirements[0]?.person, { result: "right", version: first });
  await writeFile(join(folders.draft, "src/client.ts"), STUDIO_NOTES_CLIENT.replace("Add sandbox note", "Add another note"));
  const next = await drafts.build(id);
  assert.ok(next.ok && next.version !== first);
  record(next.version);
  await browser.reloadPage();
  await studioFrame.waitFor("document.querySelector('[data-act=swap]')?.checkVisibility()", WAIT_MS);
  assert.equal(await studioFrame.evaluate("!!document.querySelector('[data-act=seen]')"), false);

  // 7. Deleting the draft removes the draft and cleans up its sandbox while leaving the installed plugin intact.
  assert.deepEqual(await studioCall<{ removed: boolean }>("plugin_builder.drafts.delete", { build_uuid: draft.build_uuid }), { removed: true });
  const stillRunning = await operate(projectActions, projectCaller, ops, "notes.list", {}) as string[];
  assert.deepEqual(stillRunning, ["from installed plugin"], "installed plugin keeps running after draft deletion");
});

test("114-2 a draft is tried on a copy of a project, kept and added to it: what is really there is in the next copy, and what they do to that is not in the project", { timeout: 240_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  await browser.setViewport(1440, 960);
  const { projectId, homeDirectory, localHost, databasePath, sessionId } = browser;
  assert.ok(projectId && localHost);
  const actions = bindActionClient(localHost.homeActionClient(), homePersonCaller), studio = pinProvider(pluginStudioActions, PLUGIN_STUDIO_PROVIDER_ID);
  const { draft: { build_uuid, plugin_uuid } } = await actions.invoke(studio.create, { title: "Studio Notes" });
  const folder = new StudioDrafts(homeDirectory, () => partitionRoot(realpathSync(homeDirectory), PERSONAL_SPACE_PROJECT_ID)).folders(build_uuid).draft;
  const { ui } = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8"));
  for (const [file, text] of [["manifest.json", JSON.stringify({ ...makeStudioNotesManifest(plugin_uuid), ui })], ["src/index.ts", STUDIO_NOTES_SOURCE], ["src/client.ts", STUDIO_NOTES_CLIENT]] as const) await writeFile(join(folder, file), text);
  const build = await actions.invoke(studio.build, { build_uuid });
  assert.ok(build.ok, JSON.stringify(build.errors));
  const project = localHost.actionClient(molisWorkHostProjectReference({ projectId, databasePath })), base = person(projectId), caller = { ...base, permissions: [...(base.permissions ?? []), "notes:read", "notes:write"] };
  const real = async (action: string, input: object = {}) => operate(project, caller, await operationsOf(project, caller, plugin_uuid), action, input);

  const streams: string[] = [];
  t.after(browser.on("Network.requestWillBeSent", params => { const { url } = (params as { request: { url: string } }).request; if (url.includes("/events?i=copy-")) streams.push(url); }));
  await browser.command("Network.enable", {}, sessionId);
  const VIEW = "[data-plugin-embedded=sandbox] iframe", page = await pluginFrameBrowser(t, browser, BUILDER_PLUGIN_ID), tool = await pluginFrameBrowser(t, browser, "studio-sandbox", VIEW, "[data-studio-sandbox-frame]");
  const stands = (copy: boolean) => browser.waitFor(`(() => { const view = document.querySelector(${JSON.stringify(VIEW)}); return !!view?.checkVisibility() && view.getAttribute("src").includes("i=copy-") === ${copy} && view.contentDocument?.body?.dataset.studioSandboxReady === "mounted"; })()`, WAIT_MS);
  const inUse = () => browser.waitFor(`!!document.querySelector('[data-plugin-embedded="${plugin_uuid}"] iframe[data-plugin-frame]')?.checkVisibility() && !document.querySelector(${JSON.stringify(VIEW)})`, WAIT_MS);
  const notes = () => tool.evaluate<string[]>("[...document.querySelectorAll('#sandbox-note-list li')].map(row => row.textContent)");
  const pick = async (value: string) => {
    await page.click("[data-act=data]");
    await page.waitFor(`Boolean(document.querySelector('[data-act=use][data-value="${value}"]')?.checkVisibility())`, WAIT_MS);
    // The list has the tool's place to itself, as soon as the workbench has drawn again.
    await browser.waitFor(`!document.querySelector(${JSON.stringify(VIEW)})?.checkVisibility()`, WAIT_MS);
    await page.click(`[data-act=use][data-value="${value}"]`);
  };
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${PERSONAL_SPACE_PROJECT_ID}/?openPlugin=${BUILDER_PLUGIN_ID}` }, sessionId));
  await page.waitFor(`Boolean(document.querySelector('[data-act=open][data-value="${build_uuid}"]'))`, WAIT_MS);
  await page.click(`[data-act=open][data-value="${build_uuid}"]`);
  await stands(false);

  // They agree to use it while they are on a copy: that is what they look at then, and go on with for good.
  await pick(projectId);
  await stands(true);
  await page.click("[data-act=try]");
  await agree(browser, "confirm");
  await inUse();
  await browser.reloadPage();
  await inUse();
  await page.waitFor("document.querySelector('[data-studio-work]').dataset.stage === 'trial' && !!document.querySelector('[data-act=keep]')?.checkVisibility()", WAIT_MS);
  await page.click("[data-act=keep]");
  await agree(browser, "keep");
  await page.waitFor("document.querySelector('[data-studio-work]').dataset.stage === 'kept'", WAIT_MS);
  await inUse();

  // Where it is not used yet there is nothing of it to copy. They add it there, and use it.
  await pick(projectId);
  await stands(true);
  assert.deepEqual(await notes(), []);
  await page.waitFor("Boolean(document.querySelector('[data-act=join]')?.checkVisibility())", WAIT_MS);
  await page.click("[data-act=join]");
  await page.waitFor("!document.querySelector('[data-act=join]')", WAIT_MS);
  await real("notes.add", { text: "Boats at nine" });

  // They are on the copy still, as nobody but them goes to what is really theirs. Made again, it has what is there by now.
  await stands(true);
  assert.deepEqual(await notes(), []);
  await page.click("[data-act=data-again]");
  await tool.waitFor("document.querySelector('#sandbox-note-list li')?.textContent === 'Boats at nine'", WAIT_MS);
  // The draft's page never asks to hear of changes: what keeps its copy there is the page around it.
  assert.ok(streams.length > 0, "somebody is known to look at the copy");
  await tool.evaluate("document.getElementById('sandbox-add-note').click()");
  await tool.waitFor("document.querySelectorAll('#sandbox-note-list li').length === 2", WAIT_MS);
  assert.deepEqual(await real("notes.list"), ["Boats at nine"]);

  // Another build goes in on it, with what was tried still there; and a page that is loaded again finds it.
  await writeFile(join(folder, "src/client.ts"), STUDIO_NOTES_CLIENT.replace("Add sandbox note", "Add another note"));
  assert.ok((await actions.invoke(studio.build, { build_uuid })).ok);
  await browser.reloadPage();
  await stands(true);
  await tool.waitFor("document.getElementById('sandbox-add-note')?.textContent === 'Add another note' && document.querySelectorAll('#sandbox-note-list li').length === 2", WAIT_MS);

  await pick("start");
  await stands(false);
  assert.deepEqual([await notes(), await real("notes.list")], [[], ["Boats at nine"]]);
  await pick("own");
  await inUse();
});

test("Studio preview mounts only the default function exported by client.mjs", async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { localHost, homeDirectory, navigate, command, sessionId, origin, waitFor, evaluate } = browser;
  assert.ok(localHost);
  const actions = bindActionClient(localHost.homeActionClient(), homePersonCaller);
  const studio = pinProvider(pluginStudioActions, PLUGIN_STUDIO_PROVIDER_ID);
  const { draft } = await actions.invoke(studio.create, { title: "Preview entry" });
  const drafts = new StudioDrafts(homeDirectory, () => partitionRoot(homeDirectory, PERSONAL_SPACE_PROJECT_ID));
  const client = join(drafts.folders(draft.build_uuid).draft, "src/client.ts");
  const frame = await pluginFrameBrowser(t, browser, "studio-sandbox", undefined, "[data-studio-sandbox-frame]");

  async function preview(declaration: string) {
    await writeFile(client, `function mount(host) { host.root.append("Called"); }\n${declaration}`);
    const input = { build_uuid: draft.build_uuid };
    const build = await actions.invoke(studio.build, input);
    assert.ok(build.ok, JSON.stringify(build.errors));
    const result = await actions.invoke(studio.sandboxPreview, input);
    assert.ok(result.ok && result.has_client && result.preview_url, JSON.stringify(result.problems));
    const url = origin + result.preview_url;
    await navigate(() => command("Page.navigate", { url }, sessionId));
    await waitFor("document.body.dataset.studioSandboxReady || document.body.dataset.studioSandboxError");
    return {
      ready: await evaluate("document.body.dataset.studioSandboxReady"),
      text: await frame.evaluate("document.querySelector('[data-studio-sandbox-root]').textContent"),
    };
  }

  assert.deepEqual({
    defaultFunction: await preview("export default mount;"),
    namedFunction: await preview("export { mount };"),
    defaultObject: await preview("export default { mount };"),
  }, {
    defaultFunction: { ready: "mounted", text: "Called" },
    namedFunction: { ready: undefined, text: "" },
    defaultObject: { ready: undefined, text: "" },
  });
});

test("A new draft has a page from its first action on: what each takes to fill in, what it answers, and a question before something goes for good", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { localHost, homeDirectory, navigate, command, sessionId, origin, waitFor } = browser;
  assert.ok(localHost);
  const actions = bindActionClient(localHost.homeActionClient(), homePersonCaller), studio = pinProvider(pluginStudioActions, PLUGIN_STUDIO_PROVIDER_ID);
  const { draft } = await actions.invoke(studio.create, { title: "Units" });
  const folder = new StudioDrafts(homeDirectory, () => partitionRoot(homeDirectory, PERSONAL_SPACE_PROJECT_ID)).folders(draft.build_uuid).draft;
  // Only what the tool does is added: the page is the one the draft started with. None says who may call it, so all of them are on it (decision 155).
  const manifest = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8"));
  const declared = (capability_id: string, title: string, properties: object, required: string[], more: object = {}) => ({ capability_id, operation: "query", action: { title, description: title, kind: "query", effect: "read", scope: "project",
    permissions: [], subject_kinds: [], input_schema: { type: "object", properties, required }, output_schema: { type: "object", properties: { note: { type: "string", title: "Rounded" } } }, ...more } });
  const measurements = ["Name", "Symbol", "System", "Quantity", "Country", "Plural", "Meters per unit"];
  const columns = Object.fromEntries(measurements.map((title, i) => [`field${i}`, { title, type: "string" }]));
  const listed = (values: string[]) => Object.fromEntries(values.map((value, i) => [`field${i}`, value]));
  manifest.actions = [
    declared("units.convert", "Convert", { value: { type: "number", title: "Value" }, to: { title: "To", oneOf: [{ const: "mi", title: "Miles" }, { const: "ft", title: "Feet" }] }, note: { type: "string", title: "Note" } }, ["value", "to"], { result_view: { summary: "Converted", title_pointer: "/said" } }),
    declared("units.list", "All units", { cursor: { type: "string" } }, [], { output_schema: { type: "object", properties: { units: { type: "array", items: { type: "object", properties: columns } }, next_cursor: { type: ["string", "null"] } } } }),
    { ...declared("units.keep", "Remember one", { name: { type: "string", title: "Name" } }, ["name"], { kind: "operation", effect: "local_write", output_schema: { type: "object", properties: { id: { type: "string" } } } }), operation: "command" },
    { ...declared("units.clear", "Forget all", {}, [], { kind: "operation", effect: "destructive", description: "Empties the units table. Written for the model." }), operation: "command" },
    declared("units.count", "How many", { open: { type: "boolean", title: "Only the open ones" } }, []),
    declared("units.one", "One of them", { name: { type: "string", title: "Name" } }, ["name"], { output_schema: { type: "object", properties: { unit: { type: "object", properties: {
      meters: { type: "number", title: "Meters" }, symbol: { type: "string", title: "Symbol" }, made: { type: "object", title: "Made", properties: { country: { type: "string", title: "Country" } } } } } } } }),
    declared("units.read", "Read a file", { pages: { type: "array", items: { type: "object" } } }, ["pages"]),
  ];
  await writeFile(join(folder, "manifest.json"), JSON.stringify(manifest));
  const source = await readFile(join(folder, "src/index.ts"), "utf8");
  await writeFile(join(folder, "src/index.ts"), source.replace("actions: [],", `actions: [
    { capability_id: "units.convert", version: 1, handle: (_caller: unknown, input: any) => { if (input.value < 0) throw new Error("nothing is that short"); return { said: input.value + " km = " + input.value * 0.62 + " " + input.to, note: "note" in input ? "given" : "two places" }; } },
    { capability_id: "units.list", version: 1, handle: (_caller: unknown, input: any) => input.cursor ? { units: [${JSON.stringify(listed(["mile", "mi", "Imperial", "Length", "US", "miles", "1609.344"]))}], next_cursor: null } : { units: [${JSON.stringify(listed(["kilometre", "km", "Metric", "Length", "France", "kilometres", "1000"]))}], next_cursor: "2" } },
    { capability_id: "units.keep", version: 1, handle: () => ({ id: "5f0c0a52-kept" }) },
    { capability_id: "units.clear", version: 1, handle: () => { cleared += 1; return { note: "gone " + cleared }; } },
    { capability_id: "units.count", version: 1, handle: (_caller: unknown, input: object) => ({ note: "asked " + JSON.stringify(input) }) },
    { capability_id: "units.one", version: 1, handle: () => ({ unit: { meters: 1852, symbol: "nmi", made: { country: "Monaco" } } }) },
    { capability_id: "units.read", version: 1, handle: () => ({}) },
  ],`).replace("export default", "let cleared = 0;\nexport default"));
  const input = { build_uuid: draft.build_uuid }, build = await actions.invoke(studio.build, input);
  assert.ok(build.ok, JSON.stringify(build.errors));
  assert.deepEqual(build.warnings.filter(({ code }) => code === "drawn_by_hand"), []);
  // A later broken edit must not take away the first preview, even when the sandbox has not been opened yet.
  await writeFile(join(folder, "src/client.ts"), "export default (");
  assert.equal((await actions.invoke(studio.build, input)).ok, false);
  const preview = await actions.invoke(studio.sandboxPreview, input);
  assert.ok(preview.ok && preview.preview_url, JSON.stringify(preview.problems));
  assert.equal(preview.version, build.version);
  await navigate(() => command("Page.navigate", { url: origin + preview.preview_url }, sessionId));
  await waitFor("document.body.dataset.studioSandboxReady || document.body.dataset.studioSandboxError");
  const frame = await pluginFrameBrowser(t, browser, "studio-sandbox", undefined, "[data-studio-sandbox-frame]");
  const answer = "document.querySelector('[data-answer]').innerText", lead = "document.querySelector('[data-lead]')?.textContent", choose = (title: string) => frame.evaluate(`[...document.querySelectorAll("[data-tool]")].find(one => one.textContent.trim() === ${JSON.stringify(title)}).click()`);

  await frame.waitFor("!!document.querySelector('form')");
  await frame.evaluate(`(() => { const form = document.querySelector("form"); form.elements.value.value = "5"; form.elements.to.value = "mi"; form.requestSubmit(); })()`);
  await frame.waitFor(`${lead} === "5 km = 3.1 mi"`);
  assert.match(String(await frame.evaluate(answer)), /Rounded\s+two places/u, "what was left empty is not sent, and the rest of the answer stands under it by its name");
  await frame.evaluate(`(() => { const form = document.querySelector("form"); form.elements.value.value = "-5"; form.requestSubmit(); })()`);
  await frame.waitFor("!document.querySelector('[role=alert]').hidden");
  assert.equal(await frame.evaluate(answer), "", "the answer before does not stand under what failed now");

  await choose("All units");
  await frame.waitFor(`${answer}.includes("kilometre")`);
  assert.equal(await frame.evaluate("!!document.querySelector('form')"), false, "how a long answer is read on is not asked of the person");
  await frame.click("[data-more]");
  await frame.waitFor(`${answer}.includes("kilometre") && ${answer}.includes("mile") && !document.querySelector("[data-more]")`);

  await frame.evaluate(`document.querySelector("[data-tool-page]").style.width = "320px"`);
  assert.deepEqual(await frame.evaluate(`[...document.querySelectorAll("[data-answer] tbody tr")].map(row => row.cells[6]?.innerText)`),
    ["1000", "1609.344"], "the seventh field is available for both pages of a wide result");
  assert.equal(await frame.evaluate(`(() => {
    const column = document.querySelector("[data-answer] th:nth-child(7)");
    column.scrollIntoView({ inline: "end", block: "nearest", behavior: "instant" });
    return column.getBoundingClientRect().right <= document.querySelector("[data-tool-page]").getBoundingClientRect().right + 1;
  })()`), true, "the last column is reachable in a narrow pane");
  await frame.evaluate(`document.querySelector("[data-tool-page]").style.removeProperty("width")`);

  await choose("Remember one");
  await frame.evaluate(`(() => { const form = document.querySelector("form"); form.elements.name.value = "league"; form.requestSubmit(); })()`);
  await frame.waitFor(`${answer}.trim() !== ""`);
  assert.doesNotMatch(String(await frame.evaluate(answer)), /5f0c0a52/u, "an id is nothing to read: it only says that it is done");

  await choose("Forget all");
  await frame.evaluate(`document.querySelector("form").requestSubmit()`);
  await frame.waitFor("document.querySelector('[data-page-dialog=confirm][open]')?.checkVisibility()");
  assert.equal(await frame.evaluate(answer), "", "nothing goes before the person said so");
  assert.doesNotMatch(String(await frame.evaluate("document.querySelector('[data-page-dialog=confirm][open]').innerText")), /Written for the model/u);
  await frame.click("[data-page-dialog=confirm][open] button[type=submit]");
  await frame.waitFor(`${lead} === "gone 1"`);

  // A choice nobody made is no answer, as the page opens and when it is asked again; made, it is one.
  await choose("How many");
  await frame.waitFor(`${lead} === "asked {}"`);
  await frame.evaluate(`document.querySelector("form").requestSubmit()`);
  await frame.waitFor(`${lead} === "asked {}" && !document.querySelector("[type=submit]").disabled`);
  await frame.evaluate(`(() => { const form = document.querySelector("form"); form.elements.open.checked = true; form.requestSubmit(); })()`);
  await frame.waitFor(`${lead} === 'asked {"open":true}'`);

  // An answer that is one thing under its name is that thing, with what belongs to it under theirs.
  await choose("One of them");
  await frame.evaluate(`(() => { const form = document.querySelector("form"); form.elements.name.value = "knot"; form.requestSubmit(); })()`);
  await frame.waitFor(`/1,?852/u.test(${lead} ?? "")`);
  assert.match(String(await frame.evaluate(answer)), /Symbol\s+nmi\s+Made\s+Country\s+Monaco/u);

  await choose("Read a file");
  assert.equal(await frame.evaluate("!!document.querySelector('form')"), false, "what nobody can fill in by hand is left to the assistant, and says so");
});

test("A board of the component board is dragged from column to column, moved with the keys, and goes back when saving fails", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { localHost, homeDirectory, navigate, command, sessionId, origin, waitFor } = browser;
  assert.ok(localHost);
  const actions = bindActionClient(localHost.homeActionClient(), homePersonCaller), studio = pinProvider(pluginStudioActions, PLUGIN_STUDIO_PROVIDER_ID);
  const { draft } = await actions.invoke(studio.create, { title: "Board" }), input = { build_uuid: draft.build_uuid };
  await writeFile(join(new StudioDrafts(homeDirectory, () => partitionRoot(homeDirectory, PERSONAL_SPACE_PROJECT_ID)).folders(draft.build_uuid).draft, "src/client.ts"), `import { renderButton, renderKanban } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindKanban } from "@molis-ai/molis-work-plugin-sdk/browser";
export default function mount(host) {
  const columns = [{ id: "quoted", label: "Quoted", cards: [{ id: "c1", title: "Bowl Noodles", body: renderButton({ label: "Call" }) }, { id: "c2", title: "South Wind" }] }, { id: "signed", label: "Signed", cards: [] }, { id: "lost", label: "Lost", cards: [] }];
  host.root.innerHTML = renderKanban({ label: "Clients", columns });
  globalThis.told = [];
  host.root.addEventListener("click", event => { if (event.target.closest("[data-kanban-card]")) told.push("pressed"); });
  bindKanban(host.root, { signal: host.scope.signal, moved: async (card, column) => { told.push(card + ">" + column); if (column === "lost") throw new Error("no"); }, failed: () => told.push("failed") });
}
`);
  const build = await actions.invoke(studio.build, input);
  assert.deepEqual([build.ok, build.warnings.filter(({ code }) => code === "drawn_by_hand")], [true, []]);
  const preview = await actions.invoke(studio.sandboxPreview, input);
  await navigate(() => command("Page.navigate", { url: origin + preview.preview_url }, sessionId));
  await waitFor("document.body.dataset.studioSandboxReady || document.body.dataset.studioSandboxError");
  const frame = await pluginFrameBrowser(t, browser, "studio-sandbox", undefined, "[data-studio-sandbox-frame]");
  await frame.waitFor("!!document.querySelector('[data-kanban-card=c1]')");
  const at = () => frame.evaluate<string>(`[...document.querySelectorAll("[data-kanban-column]")].map(column => column.dataset.kanbanColumn + ":" + [...column.querySelectorAll("[data-kanban-card]")].map(card => card.dataset.kanbanCard).join("+") + "/" + column.querySelector("[data-kanban-count]").textContent).join(" ")`);
  // The preview's frame fills its page, so a place in the one is a place in the other.
  const middle = (selector: string) => frame.evaluate<{ x: number; y: number }>(`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + 14 }; })()`);
  const mouse = (type: string, point: { x: number; y: number }, buttons: number) => command("Input.dispatchMouseEvent", { type, ...point, button: type === "mouseMoved" ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 }, sessionId);
  async function drag(card: string, column: string) {
    const from = await middle(`[data-kanban-card=${card}]`), to = await middle(`[data-kanban-column=${column}]`);
    await mouse("mousePressed", from, 1);
    for (const part of [0.1, 0.5, 1]) await mouse("mouseMoved", { x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part }, 1);
    await mouse("mouseReleased", to, 0);
  }

  await drag("c1", "signed");
  await frame.waitFor("told.length > 0");
  assert.deepEqual([await at(), await frame.evaluate("told")], ["quoted:c2/1 signed:c1/1 lost:/0", ["c1>signed"]], "it is there at once, and the drag was no press on the card");
  await drag("c2", "lost");
  await frame.waitFor("told.includes('failed')");
  assert.equal(await at(), "quoted:c2/1 signed:c1/1 lost:/0", "what was not saved is where it was");
  await frame.evaluate(`(() => { const card = document.querySelector("[data-kanban-card=c1]"); card.focus(); card.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true })); })()`);
  await frame.waitFor("told.includes('c1>quoted')");
  assert.deepEqual([await at(), await frame.evaluate("document.activeElement.dataset.kanbanCard")], ["quoted:c2+c1/2 signed:/0 lost:/0", "c1"], "the keys do the same, and stay with the card");
});

/** A page as Studio's own instructions ask for it: words from `locales/`, first draw from `host.view.initial`, a reread on refresh. */
const PARITY_CLIENT = `
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
const ADD = { capability_id: "studio_parity.add" };
export default async function mount(host) {
  const { root } = host;
  const outcome = work => work().then(value => ({ value }), error => ({ code: error.code, message: error.message }));
  const list = document.createElement("ul"), add = document.createElement("button");
  const draw = page => list.replaceChildren(...page.data.rows.map(text => Object.assign(document.createElement("li"), { textContent: text })));
  draw(host.view.initial);
  add.textContent = t.text("parity.add");
  add.addEventListener("click", async () => {
    await host.invokeAction(ADD, { text: "from the page" });
    draw(await host.view.readData({ signal: host.scope.signal }));
    host.showToast(t.text("parity.saved"), { tone: "success" });
    root.dataset.added = "true";
  });
  host.onRefresh(async event => {
    draw(await host.view.readData({ signal: event.signal }));
    (globalThis.refreshes ??= []).push({ keys: Object.keys(event).sort(), trigger: event.trigger, topics: event.target?.topics, live: event.signal.aborted === false });
  });
  globalThis.seen = {
    title: t.text("parity.add"), initial: host.view.initial.data, mount: host.mount, scope: host.scope.alive, invoke: typeof host.invoke,
    request: typeof globalThis.molisWorkRequest, own: await host.actionAvailability(ADD),
    bareName: await outcome(() => host.invokeAction("studio_parity.list", {})),
    otherOwner: await outcome(() => host.invokeAction({ ...ADD, provider_id: "someone-else" }, { text: "refused" })),
  };
  root.replaceChildren(add, list);
}
`;
const PARITY_SOURCE = `
export default { start(context) {
  const db = context.services.database;
  return {
    views: [{ descriptor: { contribution_id: "CONTRIBUTION", kind: "primary-page", label: "Parity", slots: [],
      surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }] } }],
    actions: [
      { capability_id: "studio_parity.add", version: 1, async handle(caller, input) {
        await db.transaction(tx => { tx.run("INSERT INTO studio_notes (text) VALUES (?)", [input.text]); });
        return { added: input.text };
      } },
      { capability_id: "studio_parity.list", version: 1, handle: () => ({ rows: db.all("SELECT text FROM studio_notes ORDER BY id").map(row => String(row.text)) }) },
    ],
  };
} };
`;

test("Studio preview runs a page on the installed page's own host: words, first data, refresh, toast and refusals match", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { projectId, homeDirectory, databasePath, localHost, navigate, command, sessionId, origin, waitFor, evaluate } = browser;
  assert.ok(projectId && localHost);
  const actions = bindActionClient(localHost.homeActionClient(), homePersonCaller);
  const studio = pinProvider(pluginStudioActions, PLUGIN_STUDIO_PROVIDER_ID);
  const { draft } = await actions.invoke(studio.create, { title: "Parity" });
  const { build_uuid, plugin_uuid } = draft;
  const root = new StudioDrafts(homeDirectory, () => partitionRoot(realpathSync(homeDirectory), PERSONAL_SPACE_PROJECT_ID)).folders(build_uuid).draft;
  const contribution = plugin_uuid + ".main", notes = makeStudioNotesManifest(plugin_uuid);
  const rename = (id: string) => ({ "studio_notes.add": "studio_parity.add", "studio_notes.list": "studio_parity.list" })[id];
  const rows = { type: "object", properties: { rows: { type: "array", items: { type: "string" } } }, required: ["rows"] };
  await writeFile(join(root, "manifest.json"), JSON.stringify({
    ...notes, name: "Parity", requires: [{ capability_id: "todo.items.create", optional: true, reason: "To-dos beside the notes" }],
    actions: notes.actions.flatMap(item => {
      const capability_id = rename(item.capability_id);
      return capability_id ? [{ ...item, capability_id, action: { ...item.action, ...(capability_id.endsWith("list") ? { output_schema: rows } : {}) } }] : [];
    }),
    ui: {
      contributions: [contribution], locales: { default: "en", available: ["en"], text_prefix: "parity" },
      views: [{ view_id: "main", slot: "stage", title: "Parity", contribution_id: contribution, stage_data: { action: "studio_parity.list" } }],
    },
  }));
  await writeFile(join(root, "locales/en.json"), JSON.stringify({ format_version: 1, owner: plugin_uuid, locale: "en",
    messages: { "parity.add": "Add a parity note", "parity.saved": "Parity note saved" } }));
  await writeFile(join(root, "src/index.ts"), PARITY_SOURCE.replace("CONTRIBUTION", contribution));
  await writeFile(join(root, "src/client.ts"), PARITY_CLIENT);
  const build = await actions.invoke(studio.build, { build_uuid });
  assert.ok(build.ok, JSON.stringify(build.errors));

  type Page = Awaited<ReturnType<typeof pluginFrameBrowser>>;
  /** What the page itself saw, before and after its own write, and after a write that came from elsewhere. */
  const walk = async (page: Page, elsewhere: () => Promise<unknown>) => {
    await page.waitFor("Boolean(globalThis.seen) && document.querySelector('ul')?.isConnected", WAIT_MS);
    const seen = await page.evaluate("globalThis.seen");
    await page.evaluate("document.querySelector('button').click()");
    await page.waitFor("Boolean(document.querySelector('[data-added]'))", WAIT_MS);
    await waitFor("document.body.textContent.includes('Parity note saved')", WAIT_MS);
    const own = await page.evaluate("({ rows: [...document.querySelectorAll('li')].map(row => row.textContent), refreshes: globalThis.refreshes ?? [] })");
    await elsewhere();
    await page.waitFor("globalThis.refreshes?.length > 0", WAIT_MS);
    return { seen, own, after: await page.evaluate("({ rows: [...document.querySelectorAll('li')].map(row => row.textContent), refreshes: globalThis.refreshes })") };
  };

  const result = await actions.invoke(studio.sandboxPreview, { build_uuid });
  assert.ok(result.ok && result.preview_url, JSON.stringify(result.problems));
  const previewPage = await pluginFrameBrowser(t, browser, "studio-sandbox", undefined, "[data-studio-sandbox-frame]");
  await navigate(() => command("Page.navigate", { url: origin + result.preview_url }, sessionId));
  await waitFor("document.body.dataset.studioSandboxReady || document.body.dataset.studioSandboxError", WAIT_MS);
  assert.equal(await evaluate("document.body.dataset.studioSandboxError ?? null"), null);
  const preview = await walk(previewPage, () => actions.invoke(studio.sandboxInvoke, { build_uuid, capability_id: "studio_parity.add", input: { text: "from elsewhere" } }));
  // A link of the workbench's to an entry of a plugin beside the draft: there is no other page here, so what would open is said around the page.
  const { item } = (await actions.invoke(studio.sandboxInvoke, { build_uuid, capability_id: "todo.items.create", plugin_uuid: TODO_PLUGIN_ID, input: { title: "Chase the racket" } })).output as { item: { id: string } };
  const follow = (id: string) => previewPage.evaluate(`{ const link = Object.assign(document.createElement("a"), { href: "/projects/studio-sandbox/?openObject=todo_item&openItem=${id}", textContent: "To it" }); document.body.append(link); link.click(); link.remove(); }`);
  await follow(item.id);
  await waitFor("/Once installed, this opens “Chase the racket” in|装好后会打开「待办」里的「Chase the racket」/u.test(document.body.textContent)", WAIT_MS);
  await follow("00000000-0000-4000-8000-000000000001");
  await waitFor("/has no such entry|「待办」里没有这一条/u.test(document.body.textContent)", WAIT_MS);

  const { bundle } = await actions.invoke(studio.package, { build_uuid });
  const project = localHost.actionClient(molisWorkHostProjectReference({ projectId, databasePath }));
  const installer = { ...person(projectId), permissions: PLUGIN_INSTALL_PERMISSIONS,
    user_action: { source: "management" as const, conversation_ref: "studio-parity:install", message_ref: "studio-parity:confirm" } };
  const { preview_id } = await project.invoke(installer, { capability_id: pluginInstallActions.preview.capability_id }, { bundle }) as { preview_id: string };
  await project.invoke(installer, { capability_id: pluginInstallActions.confirm.capability_id }, { preview_id, consent: true });
  const installedPage = await pluginFrameBrowser(t, browser, plugin_uuid);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${plugin_uuid}` }, sessionId));
  const base = person(projectId), caller = { ...base, permissions: [...(base.permissions ?? []), "notes:read", "notes:write"] };
  const installed = await walk(installedPage, async () => operate(project, caller, await operationsOf(project, caller, plugin_uuid), "notes.add", { text: "from elsewhere" }));

  assert.deepEqual(preview, installed);
  assert.partialDeepStrictEqual(preview, {
    seen: { title: "Add a parity note", initial: { rows: [] }, scope: true, invoke: "undefined", own: { available: true }, bareName: { code: "actions.input_invalid" }, otherOwner: { code: "actions.forbidden" } },
    own: { rows: ["from the page"], refreshes: [] },
    after: { rows: ["from the page", "from elsewhere"], refreshes: [{ keys: ["signal", "target", "trigger"], trigger: "invalidated", topics: ["self"], live: true }] },
  });
  // Another version goes in while the page shows something else: opened after that, the plugin's page is the new one's, with nothing to load again.
  const tile = (id: string) => evaluate(`document.querySelector('[data-work-surface-open="${id}"]').click()`);
  await evaluate("addEventListener('pagehide', () => { localStorage.clear(); sessionStorage.clear(); })");
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openSurface=artifacts` }, sessionId));
  const held = `document.querySelector('[data-surface-pool] [data-work-surface="${plugin_uuid}"]')?.dataset.pluginPageSource`;
  await waitFor(`Boolean(${held})`, WAIT_MS);
  const before = await evaluate<string>(held), declared = JSON.parse(await readFile(join(root, "manifest.json"), "utf8"));
  await writeFile(join(root, "manifest.json"), JSON.stringify({ ...declared, summary: "Its second version" }));
  await writeFile(join(root, "src/client.ts"), PARITY_CLIENT + "\nglobalThis.version = 2;\n");
  assert.ok((await actions.invoke(studio.build, { build_uuid })).ok);
  const next = await project.invoke(installer, { capability_id: pluginInstallActions.preview.capability_id }, { bundle: (await actions.invoke(studio.package, { build_uuid })).bundle }) as { preview_id: string };
  await project.invoke(installer, { capability_id: pluginInstallActions.confirm.capability_id }, { preview_id: next.preview_id, consent: true });
  await waitFor(`Boolean(${held}) && ${held} !== ${JSON.stringify(before)}`, WAIT_MS);
  await tile(plugin_uuid);
  await installedPage.waitFor("globalThis.version === 2", WAIT_MS);
});

test("Studio preview says why a page could not open, in the person's language", async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { localHost, homeDirectory, navigate, command, sessionId, origin, waitFor, evaluate } = browser;
  assert.ok(localHost);
  const actions = bindActionClient(localHost.homeActionClient(), homePersonCaller);
  const studio = pinProvider(pluginStudioActions, PLUGIN_STUDIO_PROVIDER_ID);
  const { draft: { build_uuid } } = await actions.invoke(studio.create, { title: "Broken page" });
  const client = join(new StudioDrafts(homeDirectory, () => partitionRoot(homeDirectory, PERSONAL_SPACE_PROJECT_ID)).folders(build_uuid).draft, "src/client.ts");
  const shown = async (source: string, locale: string) => {
    await writeFile(client, source);
    const build = await actions.invoke(studio.build, { build_uuid });
    assert.ok(build.ok, JSON.stringify(build.errors));
    const { preview_url } = await actions.invoke(studio.sandboxPreview, { build_uuid });
    await command("Network.setCookie", { url: origin, name: "molis_work_locale", value: locale }, sessionId);
    await navigate(() => command("Page.navigate", { url: origin + preview_url }, sessionId));
    await waitFor("document.querySelector('[data-studio-sandbox-error]')?.checkVisibility()", WAIT_MS);
    return evaluate<string>("document.querySelector('[data-studio-sandbox-error]').innerText");
  };
  const mounting = await shown("export default function mount() { throw new Error('No rows for the chart'); }", "zh");
  assert.match(mounting, /无法在预览中打开此页面/u);
  assert.match(mounting, /No rows for the chart/u);
  // A module that fails while it loads never reaches its mount function; the reason is still its own.
  const loading = await shown("throw new Error('Top level failure');\nexport default function mount() {}", "en");
  assert.match(loading, /Could not open this page in the preview/u);
  assert.match(loading, /Top level failure/u);
});
