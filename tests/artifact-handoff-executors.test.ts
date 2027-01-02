import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fakeBoundActionClient } from "@molis-ai/molis-work-test-kit";
import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AssistantNameable } from "@molis-ai/molis-work-contracts/services/assistant";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { readPartitionPrivateValues } from "@molis-ai/molis-work-app-local-host/testing";
import { invalidateExecutorOffers, knownExecutors } from "../apps/local-host/dist/executor-offers.js";
import { consentsChanged } from "../apps/local-host/dist/entry-user-action.js";
import { homePermissionServiceFor } from "../apps/local-host/dist/permission-host.js";
import { platformChanged } from "../apps/local-host/dist/platform-sync-catalog.js";
import { payloadOf } from "./fixtures/code-package.js";
import { pageText } from "./fixtures/page-text.js";
import { createPackageProject, openTestHome } from "./fixtures/test-home.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { EXECUTOR_MODES, roleDefinitions, roleOfCapability, roleViews } from "./fixtures/work-executor-fake.js";

const EXT_EXECUTOR_ID = "9b21e80b-95e0-4d34-9c44-4a31e75d6d11";
const BROKEN_EXECUTOR_ID = "45c20c5c-11ab-4fb8-84fd-a8938982f018";

function deferredExecutorBundle(pluginId: string, name: string, options: { failState?: boolean; stateError?: string } = {}) {
  const definitions = roleDefinitions(pluginId, "ext_exec_session", []);
  const manifest: PluginManifest = {
    plugin_uuid: pluginId,
    name,
    publisher: { publisher_id: "io.example.executors" },
    entrypoints: [{ deployment: "local", entrypoint: `./${PLUGIN_PACKAGE_FILES.entry}` }],
    permissions: [{ permission: "storage:private", reason: "Record executor startup count for test verification" }],
    capabilities: { provides: [] },
    actions: definitions,
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
  };
  const code = `
export default {
  start(context) {
    const storage = context.services.storage;
    const prev = Number(storage.get("start_count") ?? "0");
    storage.set("start_count", String(prev + 1));
    return {
      views: [],
      actions: [
        {
          capability_id: ${JSON.stringify(`${pluginId}.state`)},
          version: 1,
          handle() {
            ${options.failState ? `throw new Error(${JSON.stringify(options.stateError ?? "executor status unavailable")});` : `return { modes: [{ id: "plan", title: "Plan", role_id: "planner" }, { id: "run", title: "Run", role_id: "builder" }], default_mode: "run" };`}
          },
        },
        {
          capability_id: ${JSON.stringify(`${pluginId}.session.open`)},
          version: 1,
          handle() { return { session_id: "ext-session-1", runtime_session_id: "ext-runtime-1" }; },
        },
        {
          capability_id: ${JSON.stringify(`${pluginId}.session.read`)},
          version: 1,
          handle(_caller, input) { return { session_id: input.session_id, title: "External", state: "idle", mode: "run", runs: [], runtime_session_id: null, recovery: null }; },
        },
        {
          capability_id: ${JSON.stringify(`${pluginId}.session.update`)},
          version: 1,
          handle(_caller, input) { return { session_id: input.session_id, mode: input.mode }; },
        },
        {
          capability_id: ${JSON.stringify(`${pluginId}.run.start`)},
          version: 1,
          handle() { return { run_id: "ext-run-1" }; },
        },
        {
          capability_id: ${JSON.stringify(`${pluginId}.run.control`)},
          version: 1,
          handle() { return { accepted: true }; },
        },
      ],
    };
  },
};
`;
  return { payload: payloadOf(manifest, { [PLUGIN_PACKAGE_FILES.entry]: code }) };
}

test("BL-1034 what a plugin that takes work said is kept until a model, directory, connection, permission or consent changes, also one that changes while it is asked", async t => {
  const homes = await Promise.all(["a", "b", "ws"].map(name => mkdtemp(join(tmpdir(), `molis-bl1034-${name}-`)))), [homeA, homeB, workspaceDir] = homes as [string, string, string];
  t.after(() => Promise.all(homes.map(home => rm(home, { recursive: true, force: true }))));
  const catalogA = await openMolisWorkProjectCatalog({ homeDirectory: homeA });
  t.after(() => catalogA.close());
  const projectA = await catalogA.createProject({ display_name: "Inv A", actor_id: "fixture-user" });
  const scopeA = { homeDirectory: homeA, projectId: projectA.project_id }, scopeB = { homeDirectory: homeB, projectId: "proj-b" };
  let asked = 0, held: PromiseWithResolvers<void> | null = null;
  const actions = fakeBoundActionClient({
    discover: async () => roleViews(EXT_EXECUTOR_ID, "External Studio", "ext_session"),
    invoke: async <Input, Output>(definition: ActionDefinition<Input, Output>) => {
      if (roleOfCapability((definition as { provider_id?: string }).provider_id ?? "", definition.capability_id) !== "state") throw new ActionError("actions.missing", `Unexpected action ${definition.capability_id}`, { text_key: "" });
      asked += 1;
      await held?.promise;
      return { modes: EXECUTOR_MODES, default_mode: "execute" } as Output;
    },
  });
  /** How often one more look asks the plugin itself. */
  const asks = async (scope: typeof scopeA) => { const before = asked; assert.ok((await knownExecutors(actions, scope))[0]!.state); return asked - before; };
  const changes: Record<string, () => unknown> = {
    "a model provider": () => catalogA.models.upsert({ provider_id: "local-test-provider", display_name: "Local Test Provider", base_url: "http://127.0.0.1:11434/v1", api_format: "anthropic-messages", auth_mode: "none",
      models: [{ model_id: "test-model", enabled: true }] }),
    "a project folder": () => catalogA.changeDirectories({ project_id: projectA.project_id, actor_id: "fixture-user", change: { kind: "add", workspace_path: workspaceDir },
      expected_revision: catalogA.projectDirectories(projectA.project_id).revision }),
    "a connection": () => platformChanged(homeA, "connections"),
    "a consent": () => consentsChanged(),
    "a permission": () => homePermissionServiceFor(homeA).patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: projectA.project_id },
      { scope: { kind: "partition", partitionId: projectA.project_id }, subjectKey: `plugin:${EXT_EXECUTOR_ID}`, capability: "service:terminal:run", enabled: false }),
  };
  await asks(scopeB);
  for (const [name, change] of Object.entries(changes)) {
    await asks(scopeA);
    platformChanged(homeA, "appearance"); platformChanged(homeA, "assistant");
    assert.equal(await asks(scopeA), 0, "what it said is kept, also past an unrelated change");
    if (name !== "a consent") await asks(scopeB);
    await change();
    // A consent is not one Home's: every Home asks again.
    assert.deepEqual([await asks(scopeA), await asks(scopeB)], [1, name === "a consent" ? 1 : 0], name);
  }
  invalidateExecutorOffers(homeA);
  held = Promise.withResolvers<void>();
  const during = knownExecutors(actions, scopeA);
  await new Promise(resolve => setImmediate(resolve));
  invalidateExecutorOffers(homeA);
  held.resolve(); held = null;
  await during;
  assert.equal(await asks(scopeA), 1, "an answer from before the change is not kept");
});

test("BL-1034 real isolated Home: the page the Host gives for a result starts no plugin; who it can be handed to is asked once it is shown, and follows what each plugin says, its place in the project and whether it is on", { timeout: 90_000 }, async t => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "molis-bl1034-home-"));
  let projectId = "", versionUuid = "";
  const starts = async (host: Awaited<ReturnType<typeof openTestHome>>) => {
    const { database_path } = await host.withCatalog({ homeDirectory }, catalog => catalog.getProject(projectId));
    return [EXT_EXECUTOR_ID, BROKEN_EXECUTOR_ID].map(id => Number(readPartitionPrivateValues(dirname(database_path), id, homeDirectory).find(row => row.item_key === "start_count")?.item_value ?? 0));
  };
  {
    const h = await openTestHome(t, { homeDirectory });
    const project = await createPackageProject(h, "BL-1034 Real Home");
    projectId = project.project_id;
    await project.install(deferredExecutorBundle(EXT_EXECUTOR_ID, "External Executor"));
    await project.install(deferredExecutorBundle(BROKEN_EXECUTOR_ID, "Failing State Executor", { failState: true, stateError: "modes unavailable" }));
    versionUuid = (await h.web.post<{ version_uuid: string }>(`/projects/${projectId}/api/artifacts/import`, { source: "file", filename: "handoff-check.md", content: "# Handoff check\n\nReal artifact version." })).version_uuid;
    assert.deepEqual(await starts(h), [1, 1], "install confirmation runs start() once");
    await h.close();
    await h.host.close();
  }
  // The same Home opened again: the plugins are there, and none is loaded before it is first used (129-1).
  const reopened = await openTestHome(t, { homeDirectory });
  // After the Host's own cleanup, which was registered first.
  t.after(() => rm(homeDirectory, { recursive: true, force: true }));
  const page = await fetch(`${reopened.origin}/projects/${projectId}/artifacts/versions/${versionUuid}`, { headers: { "accept-language": "en", "x-molis-work-fragment": "artifact-workbench" } });
  assert.equal(page.status, 200);
  assert.deepEqual([...(await page.text()).matchAll(/data-artifact-hand="([^"]*)"/g)].map(found => found[1]), ["assistant"], "the page itself knows no plugin");
  assert.deepEqual(await starts(reopened), [1, 1], "nor does it start one");

  const names = async () => Object.fromEntries((await reopened.web.get<AssistantNameable[]>(`/projects/${projectId}/api/assistant/names`)).filter(one => one.plugin).map(({ title, problem }) => [title, problem ? "problem" : "takes work"]));
  const both = { "External Executor": "takes work", "Failing State Executor": "problem" };
  assert.deepEqual(await names(), both);
  assert.deepEqual(await starts(reopened), [2, 2], "asked who takes work, each is started once");
  const member = async (method: "DELETE" | "POST") => {
    const { projects } = await reopened.web.get<{ projects: Array<{ project_id: string; revision: string }> }>("/api/settings/project-plugins");
    const response = await fetch(`${reopened.origin}/api/settings/projects/${encodeURIComponent(projectId)}/plugins`, { method,
      headers: { "content-type": "application/json", origin: reopened.origin, "x-molis-work-control-token": reopened.controlToken, "x-molis-work-idempotency-key": randomUUID() },
      body: JSON.stringify({ plugin_id: EXT_EXECUTOR_ID, expected_revision: projects.find(one => one.project_id === projectId)!.revision }) });
    assert.equal(response.status, 200, await response.text());
  };
  await member("DELETE");
  assert.notEqual((await names())["External Executor"], "takes work", "taken out of the project");
  await member("POST");
  assert.deepEqual(await names(), both);
  await reopened.web.post(`/projects/${projectId}/api/plugin-trust/installed/disable`, { plugin_id: EXT_EXECUTOR_ID });
  assert.notEqual((await names())["External Executor"], "takes work", "turned off");
});

test("BL-1034 a result's page offers each plugin that can take work, names it to the Assistant with the result, and drops it once it no longer can", async () => {
  class Button {
    type = ""; className = ""; textContent = ""; hidden = false; disabled = false; dataset: Record<string, string> = {};
    remove() { row.children = row.children.filter(child => child !== this); }
    closest(selector: string): unknown { return selector === "[data-artifact-hand]" ? this : selector === "[data-artifact-handoff]" ? row : null; }
  }
  const row = { isConnected: true, dataset: { artifactSubject: "result-1", artifactTitle: "Release Brief", artifactVersion: "2" }, children: [] as Button[],
    append(child: Button) { this.children.push(child); },
    querySelectorAll() { return this.children.filter(child => "artifactName" in child.dataset); },
    closest: () => ({ querySelector: () => ({ innerText: "Preview body" }) }) };
  const own = new Button(); own.dataset.artifactHand = "assistant"; row.append(own);
  const document = Object.assign(new EventTarget(), { createElement: () => new Button() }), window = new EventTarget();
  const sent: Array<[string, Record<string, unknown>]> = [];
  document.addEventListener("molis:assistant-hand", event => { sent.push(["named", (event as CustomEvent).detail]); });
  window.addEventListener("molis:assistant-message", event => { sent.push(["assistant", (event as CustomEvent).detail]); });
  let names: AssistantNameable[] | null = [{ id: "role:writer", title: "Writer" }, { id: `plugin:${EXT_EXECUTOR_ID}`, title: "External Studio", plugin: true },
    { id: `plugin:${BROKEN_EXECUTOR_ID}`, title: "Broken Studio", plugin: true, problem: "It cannot be reached" }];
  const text = pageText("en");
  const show = browserModule("shell/plugin-clients", { document, window, CustomEvent, crypto: { randomUUID }, t: { text },
    molisWorkRequest: async () => { if (!names) throw new Error("not now"); return names; } }).createHandoff({ querySelector: () => row }, (path: string) => path);
  const offered = async () => { await new Promise(resolve => setTimeout(resolve, 5)); return row.children.map(one => one.textContent); };
  const press = (button: Button) => document.dispatchEvent(Object.defineProperty(new Event("click"), "target", { value: button }));
  show();
  assert.deepEqual(await offered(), ["", "Hand to External Studio"], "neither a role nor one that can take nothing now");
  press(row.children[1]!); press(own);
  const about = { source: { surface: "artifacts", title: text("workbench.handoff-client.result") }, object: { kind: "artifact", id: "result-1", title: "Release Brief", version: 2 },
    materials: [{ title: text("workbench.handoff-client.result-title-version-version", { title: "Release Brief", version: 2 }), text: "Preview body" }] };
  const [[, named], [, plain]] = sent as [typeof sent[0], typeof sent[0]];
  assert.deepEqual(sent.map(([way]) => way), ["named", "assistant"]);
  assert.deepEqual(JSON.parse(JSON.stringify(named)), { name: { id: `plugin:${EXT_EXECUTOR_ID}`, title: "External Studio" }, about });
  assert.deepEqual([plain.purpose, "name" in plain, JSON.parse(JSON.stringify(plain.object))], ["delegate", false, about.object], "the Assistant's own button names nobody");
  for (const gone of [names.slice(0, 1), null]) {
    names = [{ id: `plugin:${EXT_EXECUTOR_ID}`, title: "External Studio", plugin: true }]; show(); assert.equal((await offered()).length, 2);
    names = gone; document.dispatchEvent(new Event("molis-work:plugins-changed"));
    assert.deepEqual(await offered(), [""], gone ? "one that is gone" : "a list that cannot be read leaves the Assistant's own button");
  }
});

test("one look that fails does not take a plugin off the list of who takes work: it is asked again the next time, and what it then says is kept", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-known-executors-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = "c2b0f5d8-1a57-4c39-9a41-6f5f0e9b7d10", state = { modes: [{ id: "make", title: "Maker", role_id: "maker" }], default_mode: "make" };
  let asked = 0;
  const client = { discover: async () => roleViews(id, "Workshop", "made_thing"), invoke: async () => { if (++asked === 1) throw new Error("timed out once"); return state; } };
  const seen: unknown[] = [];
  for (let look = 0; look < 4; look++) seen.push((await knownExecutors(client as never, { homeDirectory: home, projectId: "p" }))[0]!.state ?? null);
  assert.deepEqual([seen, asked], [[null, state, state, state], 2]);
});
