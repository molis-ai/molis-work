import { isDeepStrictEqual } from "node:util";
import { SHELF_PLUGIN_ID, builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { LocalHostHttpClient, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ASSISTANT_RULES_PROVIDER } from "@molis-ai/molis-work-app-local-host";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantRule } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantServiceFor } from "../apps/local-host/dist/assistant/assistant-http.js";
import { openTestHome, type TestHome } from "./fixtures/test-home.js";

/**
 * PG-036: a rule names a page by the id of an installed plugin, read from the project catalog when the rule is written.
 * Everything here goes through the Home's own interfaces: plugins are installed or taken out through the project settings,
 * rules are written through the Assistant's HTTP route and through the `assistant.rules.add` action.
 */
interface RulePages { rules: AssistantRule[]; pages: Array<{ page_id: string; label: string }> }

const quiet = (surfaces: string[], label = "在这里不提醒") => ({ kind: "quiet" as const, surfaces, except: [], label });
const person: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };

async function setup(t: TestContext, options: Parameters<typeof openTestHome>[1] = {}) {
  const home = await openTestHome(t, options);
  const project = await home.createProject("规则页面");
  const pluginsPath = `/api/settings/projects/${encodeURIComponent(project.project_id)}/plugins`;
  const installed = async () => (await home.web.get<RulePages>("/api/assistant/rules")).pages.map(page => page.page_id);
  const addRule = (rule: object, ruleId?: string) => home.web.post<{ rules: AssistantRule[] }>("/api/assistant/rules", { rule, ...(ruleId ? { rule_id: ruleId } : {}) });
  return {
    home, installed, addRule,
    install: async (pluginId: string) => home.web.post(pluginsPath, { plugin_id: pluginId, expected_revision: await projectPluginRevision(home.web, project.project_id) }),
    remove: async (pluginId: string) => home.web.delete(pluginsPath, { plugin_id: pluginId, expected_revision: await projectPluginRevision(home.web, project.project_id) }),
    // The personal space is a partition of its own (batch 106): a page it still shows can still be named. A new Home's personal space
    // starts with Schedule only (batch 108, no plugin is personal any more), so a page shown there is one its settings added.
    addPersonal: async (pluginId: string) => home.web.post(`/api/settings/projects/${PERSONAL_SPACE_PROJECT_ID}/plugins`,
      { plugin_id: pluginId, expected_revision: await projectPluginRevision(home.web, PERSONAL_SPACE_PROJECT_ID) }),
    removePersonal: async (pluginId: string) => home.web.delete(`/api/settings/projects/${PERSONAL_SPACE_PROJECT_ID}/plugins`,
      { plugin_id: pluginId, expected_revision: await projectPluginRevision(home.web, PERSONAL_SPACE_PROJECT_ID) }),
  };
}

const missingPage = (page: string) => (error: unknown) => error instanceof ActionError && error.code === "assistant.invalid"
  && error.text_key === "workbench.assistant.error.pages-missing" && isDeepStrictEqual(error.text_args?.missing, { kind: "list", items: [page] })
  && (error.text_args?.pages as { items?: readonly string[] } | undefined)?.items?.includes("home") === true;

const addByAction = (home: TestHome, input: object) => home.host.homeActionClient().invoke(person,
  { capability_id: "assistant.rules.add", provider_id: ASSISTANT_RULES_PROVIDER }, input) as Promise<{ rules: AssistantRule[] }>;

test("PG036-01: the Host offers add@1, refuses retired add@2 without writing, and keeps the rule written through the new version", async t => {
  const { home } = await setup(t);
  const before = (await home.web.get<RulePages>("/api/assistant/rules")).rules;
  const actions = home.host.homeActionClient();
  const directory = (await actions.discover(person))
    .filter(view => view.provider.provider_id === ASSISTANT_RULES_PROVIDER && view.capability_id.startsWith("assistant.rules."));
  assert.deepEqual(directory.map(view => view.capability_id).sort(), [
    "assistant.rules.add", "assistant.rules.list", "assistant.rules.remove",
  ]);
  const input = quiet(["home"]);
  await assert.rejects(actions.invoke(person,
    { capability_id: "assistant.rules.retired", provider_id: ASSISTANT_RULES_PROVIDER }, input), { code: "actions.missing" });
  assert.deepEqual((await home.web.get<RulePages>("/api/assistant/rules")).rules, before, "the rejected old reference writes no rule");
  const added = await addByAction(home, input);
  assert.deepEqual(added.rules.map(rule => [rule.kind, rule.surfaces, rule.label]), [["quiet", ["home"], input.label]]);
  assert.deepEqual((await home.web.get<RulePages>("/api/assistant/rules")).rules, added.rules, "the HTTP read observes the action's stored rule");
});

test("PG-036: a plugin installed in a project can have its page named by a rule; one the personal space shows and the project home always can", async t => {
  const { installed, addRule, install } = await setup(t);
  assert.ok(!(await installed()).includes(builtinPluginUuid("coding")), "the plugin is not installed in any project yet");
  await assert.rejects(addRule(quiet([builtinPluginUuid("coding")])), new RegExp(builtinPluginUuid("coding")));
  await install(builtinPluginUuid("coding"));
  const pages = await installed();
  assert.ok(pages.includes(builtinPluginUuid("coding")) && pages.includes(builtinPluginUuid("schedule")) && pages.includes("home"), "the project plugin, one the personal space shows and the project home are all there");
  const { rules } = await addRule(quiet([builtinPluginUuid("coding"), builtinPluginUuid("schedule"), "home"]));
  assert.deepEqual(rules.map(rule => rule.surfaces), [[builtinPluginUuid("coding"), builtinPluginUuid("schedule"), "home"]]);
});

test("PG-036: the pages the settings page offers come with the server, each with the name the workbench rail shows", async t => {
  const { home } = await setup(t);
  const { pages } = await home.web.get<RulePages>("/api/assistant/rules");
  const byId = new Map(pages.map(page => [page.page_id, page.label]));
  assert.equal(byId.get("home"), "项目主页");
  assert.ok((byId.get(builtinPluginUuid("schedule")) ?? "").length > 0 && byId.get(builtinPluginUuid("schedule")) !== builtinPluginUuid("schedule"), "an installed plugin is listed under the name of its rail entry, not its id");
});

test("PG-036: a plugin with no entry in the workbench rail is not a page a rule can name, since the client never reports it", async t => {
  const { home, installed, addRule } = await setup(t);
  const { pages } = await home.web.get<RulePages>("/api/assistant/rules");
  for (const page of [SHELF_PLUGIN_ID]) {
    assert.ok(!pages.some(choice => choice.page_id === page), `${page} is not offered`);
    await assert.rejects(addRule(quiet([page])), new RegExp(page), `a rule naming ${page} is refused over HTTP`);
    await assert.rejects(addByAction(home, quiet([page])), missingPage(page), `a rule naming ${page} is refused as an action`);
  }
  assert.ok(pages.every(choice => choice.page_id === "home" || choice.label !== choice.page_id), "every page offered has the name its rail entry shows");
  assert.ok((await installed()).includes(builtinPluginUuid("schedule")), "a plugin the personal space shows that has a rail entry is still offered");
  assert.deepEqual((await home.web.get<RulePages>("/api/assistant/rules")).rules, [], "nothing was kept");
});

test("PG-036: a page no installed plugin has is refused, over HTTP and as an action, and the refusal lists the pages there are", async t => {
  const { home, addRule } = await setup(t);
  await assert.rejects(addRule(quiet(["no-such-page"])), (error: Error) => /no-such-page/.test(error.message) && /home/.test(error.message));
  await assert.rejects(addRule(quiet(["Bad Id"])), { code: "actions.input_invalid" }, "an id of the wrong shape is refused over HTTP too, not dropped");
  await assert.rejects(addByAction(home, quiet(["no-such-page"])), missingPage("no-such-page"));
  assert.deepEqual((await home.web.get<RulePages>("/api/assistant/rules")).rules, [], "nothing was kept");
});

test("PG-036: the add action accepts an installed page and refuses one whose plugin is not installed", async t => {
  const { home, install } = await setup(t);
  await assert.rejects(addByAction(home, quiet([builtinPluginUuid("feed")])), missingPage(builtinPluginUuid("feed")));
  await install(builtinPluginUuid("feed"));
  const added = await addByAction(home, quiet([builtinPluginUuid("feed")]));
  assert.deepEqual(added.rules.map(rule => rule.surfaces), [[builtinPluginUuid("feed")]]);
});

test("PG-036: after the plugin is taken out of every project its page is refused; a rule that already names it can still be turned off", async t => {
  const { installed, addRule, install, remove } = await setup(t);
  await install(builtinPluginUuid("coding"));
  const { rules: [rule] } = await addRule(quiet([builtinPluginUuid("coding")]));
  await remove(builtinPluginUuid("coding"));
  assert.ok(!(await installed()).includes(builtinPluginUuid("coding")));
  await assert.rejects(addRule(quiet([builtinPluginUuid("coding")])), new RegExp(builtinPluginUuid("coding")));
  const { rules: off } = await addRule({ ...quiet([builtinPluginUuid("coding")]), enabled: false }, rule!.rule_id);
  assert.deepEqual(off.map(item => [item.surfaces, item.enabled]), [[[builtinPluginUuid("coding")], false]], "turning the rule off keeps the page it names");
  await assert.rejects(addRule(quiet([builtinPluginUuid("coding"), builtinPluginUuid("feed")]), rule!.rule_id), new RegExp(builtinPluginUuid("feed")), "a page the rule did not name still has to be installed");
});

test("PG-036: a plugin the person took out of every project and the personal space drops out of the pages a rule may name", async t => {
  const { installed, addRule, install, remove, addPersonal, removePersonal } = await setup(t);
  await install(builtinPluginUuid("jelly"));
  await addPersonal(builtinPluginUuid("jelly"));
  assert.ok((await installed()).includes(builtinPluginUuid("jelly")));
  await remove(builtinPluginUuid("jelly"));
  assert.ok((await installed()).includes(builtinPluginUuid("jelly")), "the personal space still shows it");
  await removePersonal(builtinPluginUuid("jelly"));
  assert.ok(!(await installed()).includes(builtinPluginUuid("jelly")));
  await assert.rejects(addRule(quiet([builtinPluginUuid("jelly")])), new RegExp(builtinPluginUuid("jelly")));
});

test("PG-036: a pause names no page, so it is never checked against the catalog", async t => {
  const { addRule } = await setup(t);
  const until = new Date(Date.now() + 3600_000).toISOString();
  const { rules } = await addRule({ kind: "pause", surfaces: ["no-such-page"], except: [], until, label: "先别提醒" });
  assert.deepEqual(rules.map(rule => [rule.kind, rule.surfaces]), [["pause", []]]);
});

test("the settings page's rule is checked by the action's own schema: a field of the wrong shape is refused and no rule changes", async t => {
  const { home, addRule } = await setup(t);
  const read = async () => (await home.web.get<RulePages>("/api/assistant/rules")).rules;
  // As the page adds one: no words of its own. As it turns one off: the whole rule it was given, with `enabled`.
  const { rules: [rule] } = await addRule({ kind: "quiet", surfaces: ["home"], except: ["failed"] });
  const { rules: kept } = await addRule({ ...rule, enabled: false }, rule!.rule_id);
  assert.deepEqual(kept, [{ ...rule, enabled: false }]);
  const refused = { status: 400, code: "actions.input_invalid" };
  // `surfaces` as text was taken for "none named", which keeps quiet everywhere.
  for (const body of [{ rule: { kind: "quiet", surfaces: "home", except: [] } }, { rule: { kind: "quiet", surfaces: ["home"], except: "failed" } },
    { rule: { ...rule, enabled: "no" }, rule_id: rule!.rule_id }, { rule: { kind: "quiet", surfaces: ["home"] }, rule_id: 7 }, { rule: "quiet" }, {}]) {
    await assert.rejects(home.web.post("/api/assistant/rules", body), refused, JSON.stringify(body));
  }
  for (const body of [{}, { rule_id: [rule!.rule_id] }]) await assert.rejects(home.web.post("/api/assistant/rules/remove", body), refused, JSON.stringify(body));
  assert.deepEqual(await read(), kept, "every refusal left the rules as they were");
  assert.deepEqual((await home.web.post<RulePages>("/api/assistant/rules/remove", { rule_id: rule!.rule_id })).rules, []);
});

for (const change of ["the request is closed", "its account signs out"] as const) {
  test(`C-09 a rule from the settings page is not saved once ${change} while the pages are read`, async t => {
    let accountCurrent = true;
    const { home } = await setup(t, { assertAccountCurrent: () => { if (!accountCurrent) throw new ActionError("actions.forbidden", "signed out", { text_key: "" }); } });
    await home.web.get("/api/assistant/rules");
    const { service } = assistantServiceFor({ localHost: home.host, homeDirectory: home.home } as Parameters<typeof assistantServiceFor>[0]);
    const ports = service.followUps["ports"], pages = ports.pages, reading = Promise.withResolvers<void>(), read = Promise.withResolvers<void>();
    const added = Promise.withResolvers<unknown>(), addRule = service.followUps.addRule.bind(service.followUps);
    t.mock.method(ports, "pages", async () => { reading.resolve(); await read.promise; return pages(); });
    t.mock.method(service.followUps, "addRule", (...args: Parameters<typeof addRule>) => {
      const adding = addRule(...args);
      adding.then(added.resolve, added.resolve);
      return adding;
    });
    const closing = new AbortController(), closed = Promise.withResolvers<void>();
    home.server.once("request", (_request, response) => response.once("close", closed.resolve));
    const web = new LocalHostHttpClient({ origin: home.origin, controlToken: home.controlToken, fetch: (url, init) => fetch(url, { ...init, signal: closing.signal }) });
    const posting = assert.rejects(web.post("/api/assistant/rules", { rule: quiet(["home"]) }), change === "the request is closed" ? /got no answer/ : { code: "actions.forbidden" });
    await reading.promise;
    if (change === "the request is closed") { closing.abort(); await closed.promise; } else accountCurrent = false;
    read.resolve();
    await posting;
    assert.ok(await added.promise instanceof Error, "the save itself was refused");
    assert.deepEqual(service.followUps.rules(), []);
  });
}
