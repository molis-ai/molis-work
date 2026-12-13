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
