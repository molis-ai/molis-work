import { agentDelegationActions, AGENT_DELEGATIONS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/agent-host";
import { blueprintActions, BLUEPRINTS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/blueprints";
import { openTestHome } from "./fixtures/test-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MolisWorkLocalHost, molisWorkHostProjectReference, runWithLocale, type WebLocale } from "@molis-ai/molis-work-app-local-host";

/**
 * What the Assistant reads to pick an action (AI entry inventory §6, §7.4): a title that names the action, a description that
 * says more than the title (what it touches and what it needs), and no two actions answering to the same title.
 */
const MIN_DESCRIPTION = 14;

test("Assistant actions keep their SDK registration and access in every language, each with a distinct title and description", async () => {
  const home = await mkdtemp(join(tmpdir(), "action-catalog-wording-"));
  const { prologueActionTools } = await import("../horizontal/agent-host/dist/adapters/prologue-action-tools.js");
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const ref = molisWorkHostProjectReference({ databasePath: join(home, "a.sqlite"), projectId: "a" });
  const found = new Map<string, { title: string; description: string }>();
  const scopes = new Set<string>(), effects = new Set<string>(), implementations = new Set<string>();
  try {
    for (const [project, reference] of [["a", ref], [null, undefined]] as const) {
      const inspect = (locale: WebLocale) => runWithLocale(locale, async () => {
        const tools = await host.inspectActions({ actor_id: "web-user", project_id: project, locale,
          audience: "agent", principal: { kind: "assistant" }, permissions: [] }, reference);
        // Exercise the SDK encoder for every declaration. Discovery is not permission to invoke one.
        const { pack } = prologueActionTools({ tools, client: {
          discover: async () => tools, invoke: async () => assert.fail("listing actions must not execute them"),
        } });
        const access = new Map(tools.map(({ provider, capability_id, action, availability }) =>
          [JSON.stringify([provider.provider_id, capability_id]), {
            permissions: action.permissions, effect: action.effect, available: availability.available,
          }]));
        const registrations = new Map(pack.tools!.map(({ registration }) => [registration.name, registration]));
        assert.equal(access.size, tools.length);
        assert.ok(registrations.size >= tools.length);
        return { tools, access, registrations };
      });
      const first = await inspect("zh");
      for (const locale of ["en", "ja"] as const) {
        const current = await inspect(locale);
        assert.deepEqual(current.access, first.access, "same actions, permissions and effects");
        assert.equal(current.registrations.size, first.registrations.size);
        for (const [name, entry] of first.registrations) {
          assert.deepEqual(current.registrations.get(name), entry, "same provider, meaning, input and effect for " + name);
        }
      }
      for (const view of first.tools) {
        scopes.add(view.action.scope);
        effects.add(view.action.effect);
        implementations.add(view.provider.kind);
        found.set(JSON.stringify([view.provider.provider_id, view.capability_id]), { title: view.action.title, description: view.action.description ?? "" });
      }
    }
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
  assert.ok(scopes.has("project") && scopes.has("home"));
  assert.ok(implementations.has("system") && implementations.has("plugin"));
  assert.ok(effects.has("read") && effects.has("local_write") && effects.has("destructive"));
  const same = [...found].filter(([, row]) => row.title.trim() === row.description.trim()).map(([id]) => id);
  assert.deepEqual(same, [], "a description that repeats the title says nothing");
  const short = [...found].filter(([, row]) => row.description.trim().length < MIN_DESCRIPTION).map(([id, row]) => `${id}: ${row.description}`);
  assert.deepEqual(short, [], `a description under ${MIN_DESCRIPTION} characters leaves out what the action touches or needs`);
  const byTitle = new Map<string, string[]>();
  for (const [id, row] of found) byTitle.set(row.title, [...(byTitle.get(row.title) ?? []), id]);
  const duplicated = Object.fromEntries([...byTitle].filter(([, ids]) => ids.length > 1));
  assert.deepEqual(duplicated, {}, "two actions with one title cannot be told apart in a search result");
});

// Some operations are deliberately visible only to a person or plugin. The Assistant's directory alone misses those.
test("published action contracts use English defaults even outside the model directory", async () => {
  const manifest = JSON.parse(await readFile(new URL("../packages/contracts/package.json", import.meta.url), "utf8"));
  const seen = new Set<object>(), ids = new Set<string>();
  function inspect(value: unknown) {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if ("capability_id" in value && typeof value.capability_id === "string" && "operation" in value && "action" in value) {
      const { title, description, input_schema } = value.action as { title: string; description: string; input_schema: unknown };
      assert.match(title, /[a-zA-Z]/, value.capability_id);
      assert.match(description, /[a-zA-Z]/, value.capability_id);
      assert.doesNotMatch(JSON.stringify([title, description, input_schema]), /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u, value.capability_id);
      ids.add(value.capability_id);
      return;
    }
    for (const child of Object.values(value)) inspect(child);
  }
  for (const path of Object.keys(manifest.exports)) inspect(await import(manifest.name + path.slice(1)));
  for (const { capability_id } of [...Object.values(blueprintActions), ...Object.values(agentDelegationActions)]) {
    assert.ok(ids.has(capability_id), capability_id);
  }
});

test("scenario adoption and work permissions keep human actions out of the model across languages", async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Scenario and delegation", []);
  const grants = new Map<string, string>();
  const declaration = [blueprintActions.draftRead, blueprintActions.draftSave, agentDelegationActions.prepare];
  const providers = new Set<string>([BLUEPRINTS_PROVIDER_ID, AGENT_DELEGATIONS_PROVIDER_ID]);
  const expected = declaration.map(entry => entry.capability_id).sort();
  const query = new URLSearchParams({ project: project.project_id, q: "保存工作权限" });
  for (const locale of ["zh", "en", "ja"] as const) {
    const agent = await runWithLocale(locale, () => home.host.inspectActions({ actor_id: "web-user", project_id: project.project_id,
      audience: "agent", principal: { kind: "assistant" }, permissions: [], locale }, project.reference));
    const found = agent.filter(view => providers.has(view.provider.provider_id));
    assert.deepEqual(found.map(view => view.capability_id).sort(), expected);
    for (const view of found) {
      const source = declaration.find(entry => entry.capability_id === view.capability_id)!.action;
      assert.equal(view.action.description, source.description);
      assert.deepEqual(view.action.permissions, source.permissions);
      assert.equal(view.action.effect, source.effect);
    }
    const response = await fetch(`${home.origin}/settings/library?${query}`, { headers: { cookie: `molis_work_locale=${locale}` } });
    assert.equal(response.status, 200);
    const html = await response.text();
    const id = `library-index-${AGENT_DELEGATIONS_PROVIDER_ID}:${agentDelegationActions.grant.capability_id}`;
    const messages = JSON.parse(await readFile(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8")).messages;
    const label = messages["workbench.capability-library.system-agent-delegations--agent-delegations-grant.title"];
    assert.ok(html.includes(`id="${id}"`) && html.includes(label), `${locale} should find the localized grant by the original title`);
    grants.set(locale, label);
  }
  assert.equal(new Set(grants.values()).size, grants.size);
});

test("the assistant policy and capability library localize the same system action without changing its grant or model contract", async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Policy labels", []);
  const base = `${home.origin}/projects/${project.project_id}`;
  const provider = "system.connectors", capability = "connectors.authorization.read";
  const action = async () => {
    const directory = await home.host.inspectActions({ actor_id: "web-user", project_id: project.project_id,
      audience: "agent", principal: { kind: "assistant" }, permissions: [] }, project.reference);
    const view = directory.find(v => v.provider.provider_id === provider && v.capability_id === capability);
    assert.ok(view);
    return structuredClone({ description: view.action.description, effect: view.action.effect, permissions: view.action.permissions });
  };
  const original = await action();
  const labels = new Set();
  const grants = new Set();
  for (const locale of ["zh", "en", "ja"]) {
    const headers = { cookie: `molis_work_locale=${locale}` };
    const messages = JSON.parse(await readFile(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8")).messages;
    const result = await fetch(`${base}/api/assistant/capabilities`, { headers });
    assert.equal(result.status, 200);
    type Row = { provider_id: string; capability_id: string; description: string; title: string; effect: string; enabled: boolean; expected: string };
    const row = ((await result.json()) as { capabilities: Row[] }).capabilities.find(v => v.provider_id === provider && v.capability_id === capability);
    assert.ok(row);
    assert.equal(row.title, messages["workbench.capability-library.system-connectors--connectors-authorization-read.title"]);
    assert.equal(row.description, messages["workbench.capability-library.system-connectors--connectors-authorization-read.description"]);
    labels.add(row.title);
    grants.add(JSON.stringify([row.expected, row.enabled, row.effect]));
    const library = await fetch(`${home.origin}/settings/library?project=${project.project_id}&action=${capability}&version=1`, { headers });
    const html = await library.text();
    assert.equal(library.status, 200);
    assert.ok(html.includes(row.title) && html.includes(row.description), `library should use the same ${locale} label and hint`);
    assert.deepEqual(await action(), original);
  }
  assert.equal(labels.size, 3);
  assert.equal(grants.size, 1);
});
