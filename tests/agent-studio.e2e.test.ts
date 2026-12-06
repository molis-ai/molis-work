/**
 * Golden E2E #45 (spec.md §5.5 & §6.2 #3, SLIM-17): Plugin Studio end-to-end.
 *
 * Covers:
 * 1. Real Studio workbench surface (`?openPlugin=plugin-builder`) rendered in Chrome.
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
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import {
  LOCAL_PERSON_ACTOR_ID,
  PERSONAL_SPACE_PROJECT_ID,
  type ActionAudience,
  type ActionCallContext,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  ensureSystemAgentService,
  molisWorkHostProjectReference,
  PluginPackageStore,
} from "@molis-ai/molis-work-app-local-host";
import { LocalHostHttpClient, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import {
  PLUGIN_STUDIO_PROVIDER_ID,
  StudioDrafts,
  type StudioDraft,
  type StudioSandboxCall,
  type StudioSandboxReport,
  type StudioSettingsView,
} from "@molis-ai/molis-work-plugin-studio";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { packageManifest } from "./fixtures/code-package.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { asideReply } from "./fixtures/ending-review.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { operate, operationsOf, person } from "./fixtures/home-sandbox.js";
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

const chrome = sharedGoalChrome();
const WAIT_MS = 30_000;
const SHEET = "[data-install-sheet]";
const STUDIO_NOTES_SQL = "CREATE TABLE IF NOT EXISTS studio_notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)";

const STUDIO_NOTES_SOURCE = `
export default {
  start(context) {
    const db = context.services.database;
    return {
      kind: "app",
      views: [],
      actions: [
        {
          capability_id: "studio_notes.add",
          version: 1,
          async handle(caller, input) {
            await db.transaction(caller.beforeEffect, tx => {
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
        version: 1,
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
        version: 1,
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
        version: 1,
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
    actor_kind: "user",
    project_id: null,
    audience: "user",
    principal: simulatedPrincipal("user"),
    permissions: [],
    locale: "en",
  };
}

function homeNonHumanCaller(audience: Exclude<ActionAudience, "user">): ActionCallContext {
  return {
    actor_id: `${audience}:probe`,
    actor_kind: "runtime",
    project_id: null,
    audience,
    principal: simulatedPrincipal(audience, `${audience}:probe`),
    permissions: [],
    locale: "en",
  };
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
  const studioActionSuffix = (capabilityId: string) =>
    createHash("sha256").update(JSON.stringify([capabilityId, 1, PLUGIN_STUDIO_PROVIDER_ID])).digest("hex").slice(0, 24);
  const buildSuffix = studioActionSuffix("plugin_builder.build");
  const sandboxTestSuffix = studioActionSuffix("plugin_builder.sandbox.test");
  const deleteSuffix = studioActionSuffix("plugin_builder.drafts.delete");
  const settingsSaveSuffix = studioActionSuffix("plugin_builder.settings.save");

  const requests: ModelRequest[] = [];
  let buildUuidForModel = "";
  let turn = 0;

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
      const buildTool = toolNames.find(name => name.endsWith(`-${buildSuffix}`));
      const sandboxTestTool = toolNames.find(name => name.endsWith(`-${sandboxTestSuffix}`));
      const listTool = toolNames.find(name => name === "list");
      const current = turn++;
      if (current === 0 && listTool) {
        result = cogniaScriptedResponse({ name: listTool, input: { path: "." } });
      } else if (current === 1 && buildTool) {
        result = cogniaScriptedResponse({ name: buildTool, input: { build_uuid: buildUuidForModel } });
      } else if (current === 2 && sandboxTestTool) {
        result = cogniaScriptedResponse({ name: sandboxTestTool, input: { build_uuid: buildUuidForModel } });
      } else {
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

  // 1. Real Studio workbench surface in Chrome.
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=plugin-builder` }, browser.sessionId));
  await browser.waitFor(`Boolean(document.querySelector('[data-work-surface="plugin-builder"] [data-agent-studio]'))`, WAIT_MS);
  if (shouldSaveReviewScreenshots()) {
    const folder = reviewEvidenceUrl("agent-studio/");
    await mkdir(folder, { recursive: true });
    const shot = await browser.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, browser.sessionId);
    await writeFile(new URL("studio-surface.png", folder), Buffer.from(shot.data, "base64"));
  }

  const homeActions = localHost.homeActionClient();
  const studioCall = <T>(capabilityId: string, input: Record<string, unknown>, caller: ActionCallContext = homePersonCaller()) =>
    homeActions.invoke(caller, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: capabilityId, version: 1 }, input) as Promise<T>;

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
  const started = await studioCall<{ session_id: string; run_id: string }>("plugin_builder.session.send", {
    build_uuid: draft.build_uuid,
    text: "List the draft files, build the draft, and verify it starts in the isolated sandbox.",
  });
  assert.ok(started.session_id && started.run_id);

  // Wait for the live Prologue round to finish all tool turns, approving any pending Studio action reviews in real time.
  const reviews = ensureSystemAgentService(localHost, browser.homeDirectory).agentHost.reviews;
  const approvedReviewIds = new Set<string>();
  const finished = await pollUntil(async () => {
    for (const pending of reviews.list(PERSONAL_SPACE_PROJECT_ID, "pending")) {
      if (pending.run?.run_id !== started.run_id || approvedReviewIds.has(pending.review_id)) continue;
      approvedReviewIds.add(pending.review_id);
      await reviews.respond({
        review_id: pending.review_id,
        version: pending.reference.version,
        actor_id: LOCAL_PERSON_ACTOR_ID,
        decision: "approve",
      });
    }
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

  const exposedTools = (firstRequest.tools ?? []).map(tool => tool.name);
  assert.ok(exposedTools.some(name => name.endsWith(`-${buildSuffix}`)), "Studio round exposes plugin_builder.build");
  assert.ok(exposedTools.some(name => name.endsWith(`-${sandboxTestSuffix}`)), "Studio round exposes plugin_builder.sandbox.test");
  assert.equal(exposedTools.includes("run-command"), false, "Studio Coding Agent never runs arbitrary shell commands");
  assert.equal(exposedTools.some(name => name.endsWith(`-${deleteSuffix}`)), false, "Studio round never exposes drafts.delete");
  assert.equal(exposedTools.some(name => name.endsWith(`-${settingsSaveSuffix}`)), false, "Studio round never exposes settings.save");

  // Confirm both build & sandbox.test tool results returned ok:true to the model.
  const finalMessages = JSON.stringify(requests.at(-1)?.messages ?? "");
  assert.ok(finalMessages.includes('\\"ok\\":true') || finalMessages.includes('"ok":true'), "live tool results succeeded");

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

  // Reset Advanced Settings back to built-in defaults.
  const reset = await studioCall<StudioSettingsView>("plugin_builder.settings.reset", {});
  assert.ok(reset.prompt.includes("both light and dark appearance"), "reset restores built-in standards");
  assert.ok(!reset.prompt.includes(customRule), "reset clears custom instructions");
});

test("SLIM-17 3b Isolated Test Sandbox builds, runs, resets outside Home, then packages into real workbench install sheet and runs installed", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  await browser.setViewport(1440, 960);
  const { projectId, homeDirectory, databasePath, localHost } = browser;
  assert.ok(projectId && localHost);

  const web = new LocalHostHttpClient({ origin: browser.origin, controlToken: browser.controlToken });
  await web.post(`/api/settings/projects/${projectId}/plugins`, { plugin_id: "feed", expected_revision: await projectPluginRevision(web, projectId) });
  await pluginFrameInitScript(t, browser, `window.molisWorkbenchPluginFactories=new Proxy({}, {set(target,key,value){target[key]=key==='feed'?host=>{window.pageHost=host;return value(host)}:value;return true}});`);
  const child = await pluginFrameBrowser(t, browser, "feed");
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=feed` }, browser.sessionId));
  await child.waitFor("Boolean(window.pageHost)", WAIT_MS);

  const homeActions = localHost.homeActionClient();
  const studioCall = <T>(capabilityId: string, input: Record<string, unknown>) =>
    homeActions.invoke(homePersonCaller(), { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: capabilityId, version: 1 }, input) as Promise<T>;

  // 1. Create a real draft and write a full partition-SQLite plugin into its draft folder.
  const { draft } = await studioCall<{ draft: StudioDraft }>("plugin_builder.drafts.create", { title: "Studio Notes" });
  const drafts = new StudioDrafts(homeDirectory, () => partitionRoot(realpathSync(homeDirectory), PERSONAL_SPACE_PROJECT_ID));
  const folders = drafts.folders(draft.build_uuid);
  await rm(join(folders.draft, "locales"), { recursive: true, force: true });
  await writeFile(join(folders.draft, "manifest.json"), JSON.stringify(makeStudioNotesManifest(draft.plugin_uuid), null, 2));
  await writeFile(join(folders.draft, "src/index.ts"), STUDIO_NOTES_SOURCE);

  // Unbuilt checks: sandbox reports build-missing without throwing; package refuses cleanly.
  const unbuilt = await studioCall<StudioSandboxReport>("plugin_builder.sandbox.test", { build_uuid: draft.build_uuid });
  assert.equal(unbuilt.ok, false);
  assert.equal(unbuilt.problems[0]?.code, "build-missing");
  await assert.rejects(
    studioCall("plugin_builder.package", { build_uuid: draft.build_uuid }),
    (error: { code?: string }) => error.code === "plugin_builder.package_unbuilt",
  );

  // 2. Build via real esbuild and verify in Isolated Test Sandbox (ExtensionHost worker on temp partition).
  const built = await studioCall<{ ok: boolean; errors: unknown[] }>("plugin_builder.build", { build_uuid: draft.build_uuid });
  assert.equal(built.ok, true, JSON.stringify(built.errors));

  const started = await studioCall<StudioSandboxReport>("plugin_builder.sandbox.test", { build_uuid: draft.build_uuid });
  assert.equal(started.ok, true, JSON.stringify(started.problems));
  assert.deepEqual(started.actions.map(action => action.capability_id), ["studio_notes.add", "studio_notes.list", "studio_notes.network"]);

  const added = await studioCall<StudioSandboxCall>("plugin_builder.sandbox.invoke", {
    build_uuid: draft.build_uuid, capability_id: "studio_notes.add", input: { text: "from sandbox" },
  });
  assert.equal(added.ok, true, JSON.stringify(added.error));
  assert.deepEqual(added.invalidated, [{ topics: ["home"], reason: "note added" }]);

  const listed = await studioCall<StudioSandboxCall>("plugin_builder.sandbox.invoke", {
    build_uuid: draft.build_uuid, capability_id: "studio_notes.list",
  });
  assert.deepEqual(listed.output, ["from sandbox"]);

  // Undeclared permission is refused inside the sandbox and reported cleanly (never crashes host or blocks install).
  const network = await studioCall<StudioSandboxCall>("plugin_builder.sandbox.invoke", {
    build_uuid: draft.build_uuid, capability_id: "studio_notes.network",
  });
  assert.equal(network.ok, false);
  assert.ok(network.error?.text);

  // Sandbox staged code is NEVER mistaken for an installed package in PluginPackageStore.
  assert.deepEqual(new PluginPackageStore(homeDirectory).releasesOf(draft.plugin_uuid), []);

  // Sandbox reset empties its temporary partition DB.
  await studioCall("plugin_builder.sandbox.reset", { build_uuid: draft.build_uuid });
  const afterReset = await studioCall<StudioSandboxCall>("plugin_builder.sandbox.invoke", {
    build_uuid: draft.build_uuid, capability_id: "studio_notes.list",
  });
  assert.deepEqual(afterReset.output, [], "sandbox reset starts from an empty partition DB");

  // 3. Package via `plugin_builder.package@1` (3b) and install through the real workbench install sheet.
  const packaged = await studioCall<{ bundle: PluginPackageBundle; build_ok: boolean }>("plugin_builder.package", { build_uuid: draft.build_uuid });
  assert.equal(packaged.build_ok, true);
  assert.equal(packaged.bundle.payload.manifest.plugin_uuid, draft.plugin_uuid);

  await child.evaluate(`(() => {
    const element = document.body.appendChild(Object.assign(document.createElement("div"), { id: "studio-install" }));
    element.style.cssText = "position:fixed;z-index:2147483647;left:24px;top:24px;width:720px";
    window.__studioInstall = pageHost.packageInstall(element, { bundle: ${JSON.stringify(packaged.bundle)} })
      .then(outcome => JSON.stringify(outcome), error => "refused: " + error.message);
  })()`);

  // Wait for review sheet to settle via real DOM + rAF steady-time guard (zero fixed sleeps).
  await browser.waitFor(`document.querySelector(${JSON.stringify(SHEET)})?.dataset.stage === "review"`, WAIT_MS);
  await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  await browser.waitFor(
    `(() => {
      const sheet = document.querySelector(${JSON.stringify(SHEET)});
      const confirm = sheet?.querySelector('[data-framed-control="confirm"]');
      return sheet?.dataset.stage === "review" && !sheet.hasAttribute("data-unready") && (!confirm || !confirm.hasAttribute("aria-disabled"));
    })()`,
    WAIT_MS,
  );
  if (shouldSaveReviewScreenshots()) {
    const folder = reviewEvidenceUrl("agent-studio/");
    await mkdir(folder, { recursive: true });
    const shot = await browser.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, browser.sessionId);
    await writeFile(new URL("studio-package-install-sheet.png", folder), Buffer.from(shot.data, "base64"));
  }

  // Real trusted mouse press on confirm control installs the Studio-built package.
  const confirmPoint = await browser.evaluate<{ x: number; y: number }>(`(() => {
    const box = document.querySelector('${SHEET} [data-framed-control="confirm"]').getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  })()`);
  await browser.command("Input.dispatchMouseEvent", { type: "mousePressed", ...confirmPoint, button: "left", clickCount: 1 }, browser.sessionId);
  await browser.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...confirmPoint, button: "left", clickCount: 1 }, browser.sessionId);
  await browser.waitFor(`document.querySelector(${JSON.stringify(SHEET)})?.dataset.stage === "done"`, WAIT_MS);
  assert.equal(await child.evaluate<string>("window.__studioInstall"), JSON.stringify({ status: "installed", plugin_id: draft.plugin_uuid }));

  // 4. Execute the newly installed plugin inside the real project ExtensionHost.
  const projectActions = localHost.actionClient(molisWorkHostProjectReference({ projectId, databasePath }));
  const baseCaller = person(projectId);
  const projectCaller = { ...baseCaller, permissions: [...(baseCaller.permissions ?? []), "notes:read", "notes:write"] };
  const ops = await operationsOf(projectActions, projectCaller, draft.plugin_uuid);
  const initialInstalled = await operate(projectActions, projectCaller, ops, "notes.list", {}) as string[];
  assert.deepEqual(initialInstalled, [], "installed plugin partition DB is completely isolated from sandbox writes");

  await operate(projectActions, projectCaller, ops, "notes.add", { text: "from installed plugin" });
  const afterInstallWrite = await operate(projectActions, projectCaller, ops, "notes.list", {}) as string[];
  assert.deepEqual(afterInstallWrite, ["from installed plugin"]);

  // 5. Deleting the draft removes the draft and cleans up its sandbox while leaving the installed plugin intact.
  assert.deepEqual(await studioCall<{ removed: boolean }>("plugin_builder.drafts.delete", { build_uuid: draft.build_uuid }), { removed: true });
  const stillRunning = await operate(projectActions, projectCaller, ops, "notes.list", {}) as string[];
  assert.deepEqual(stillRunning, ["from installed plugin"], "installed plugin keeps running after draft deletion");
});
