import { isDeepStrictEqual } from "node:util";
import { SHELF_PLUGIN_ID, builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { NotificationQuietRule, NotificationSettings } from "@molis-ai/molis-work-contracts/services/notifications";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { NOTIFICATIONS_PROVIDER, QUIET_ACTIONS, quietHandlers, removeQuiet, saveQuiet } from "../apps/local-host/dist/notifications/quiet.js";
import { installedPagesPort, pageChoices } from "../apps/local-host/dist/notifications/quiet-pages.js";
import { openTestHome, type TestHome } from "./fixtures/test-home.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";

/**
 * The person's quiet times (125-3a), and PG-036: one names a page by the id of an installed plugin, read from the project catalog when it is
 * written. The pages go through the Home's own interfaces: plugins are installed or taken out through the project settings, quiet times are
 * written through the page's own route and through the `notifications.quiet.add` action.
 */
installHostUiText();

const quiet = (surfaces: string[], label = "在这里不提醒") => ({ kind: "places" as const, surfaces, label });
const person: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };

async function setup(t: TestContext, options: Parameters<typeof openTestHome>[1] = {}) {
  const home = await openTestHome(t, options);
  const project = await home.createProject("规则页面");
  const pluginsPath = `/api/settings/projects/${encodeURIComponent(project.project_id)}/plugins`;
  const choices = async (): Promise<NotificationSettings["pages"]> => pageChoices(await installedPagesPort(home.host.ensureWebCatalog(home.home, openMolisWorkProjectCatalog).withCatalog, home.home)(), home.home);
  const installed = async () => (await choices()).map(page => page.page_id);
  const addRule = async (rule: object, ruleId?: string) => ({ rules: (await home.web.post<{ quiet: NotificationQuietRule[] }>("/api/notifications", { quiet: rule, ...(ruleId ? { rule_id: ruleId } : {}) })).quiet });
  return {
    home, choices, installed, addRule,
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

const missingPage = (page: string) => (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid"
  && error.text_key === "workbench.notification.error-pages-missing" && isDeepStrictEqual(error.text_args?.missing, { kind: "list", items: [page] })
  && (error.text_args?.pages as { items?: readonly string[] } | undefined)?.items?.includes("home") === true;

const addByAction = (home: TestHome, input: object) => home.host.homeActionClient().invoke(person,
  QUIET_ACTIONS.add, input as never) as Promise<{ rules: NotificationQuietRule[] }>;
const kept = async (home: TestHome) => (await home.host.homeActionClient().invoke(person, QUIET_ACTIONS.list, {}) as { rules: NotificationQuietRule[] }).rules;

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
  const { choices } = await setup(t), pages = await choices();
  const byId = new Map(pages.map(page => [page.page_id, page.label]));
  assert.equal(byId.get("home"), "项目主页");
  assert.ok((byId.get(builtinPluginUuid("schedule")) ?? "").length > 0 && byId.get(builtinPluginUuid("schedule")) !== builtinPluginUuid("schedule"), "an installed plugin is listed under the name of its rail entry, not its id");
});

test("PG-036: a plugin with no entry in the workbench rail is not a page a rule can name, since the client never reports it", async t => {
  const { home, choices, installed, addRule } = await setup(t), pages = await choices();
  for (const page of [SHELF_PLUGIN_ID]) {
    assert.ok(!pages.some(choice => choice.page_id === page), `${page} is not offered`);
    await assert.rejects(addRule(quiet([page])), new RegExp(page), `a rule naming ${page} is refused over HTTP`);
    await assert.rejects(addByAction(home, quiet([page])), missingPage(page), `a rule naming ${page} is refused as an action`);
  }
  assert.ok(pages.every(choice => choice.page_id === "home" || choice.label !== choice.page_id), "every page offered has the name its rail entry shows");
  assert.ok((await installed()).includes(builtinPluginUuid("schedule")), "a plugin the personal space shows that has a rail entry is still offered");
  assert.deepEqual(await kept(home), [], "nothing was kept");
});

test("PG-036: a page no installed plugin has is refused, over HTTP and as an action, and the refusal lists the pages there are", async t => {
  const { home, addRule } = await setup(t);
  await assert.rejects(addRule(quiet(["no-such-page"])), (error: Error) => /no-such-page/.test(error.message) && /home/.test(error.message));
  await assert.rejects(addRule(quiet(["Bad Id"])), { code: "actions.input_invalid" }, "an id of the wrong shape is refused over HTTP too, not dropped");
  await assert.rejects(addByAction(home, quiet(["no-such-page"])), missingPage("no-such-page"));
  assert.deepEqual(await kept(home), [], "nothing was kept");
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

test("a quiet time is checked when it is written: its shape, its end, its hours and its exceptions; what is refused changes nothing", async t => {
  const { home, addRule } = await setup(t), stuck = { owner_id: "system.platform", channel_id: "stuck" };
  // As the page adds one: no words of its own. As it turns one off: the whole rule it was given, with `enabled`.
  const { rules: [rule] } = await addRule({ kind: "places", surfaces: ["home"], except: [stuck] });
  const { rule_id, created_at, ...given } = rule!;
  assert.deepEqual(given, { kind: "places", surfaces: ["home"], except: [stuck], enabled: true });
  const { rules: before } = await addRule({ ...given, enabled: false }, rule_id);
  assert.deepEqual(before, [{ ...rule, enabled: false }]);
  const past = new Date(Date.now() - 1000).toISOString();
  for (const [body, text_key] of [
    [{ kind: "places", surfaces: "home" }], [{ kind: "sometimes" }], [{ ...given, enabled: "no" }], [{ kind: "hours", from: "25:00", to: "08:00" }], ["places"],
    [{ kind: "pause" }, "workbench.notification.error-pause-end"], [{ kind: "pause", until: past }, "workbench.notification.error-quiet-past"], [{ kind: "pause", until: "someday" }, "workbench.notification.error-quiet-past"],
    [{ kind: "hours", from: "22:00" }, "workbench.notification.error-quiet-hours"], [{ kind: "hours", from: "22:00", to: "22:00" }, "workbench.notification.error-quiet-hours"],
    [{ kind: "places", except: [{ owner_id: "system.platform", channel_id: "nothing" }] }, "workbench.notification.error-kind-missing"],
  ] as const) await assert.rejects(home.web.post("/api/notifications", { quiet: body }), { status: 400, code: "actions.input_invalid", ...(text_key ? { message: readWorkbenchText(text_key) } : {}) }, JSON.stringify(body));
  await assert.rejects(addRule(given, "gone"), { status: 404, message: readWorkbenchText("workbench.notification.error-quiet-gone") });
  assert.deepEqual(await kept(home), before, "every refusal left them as they were");
  // A pause names no page and hours no end: what does not belong to the kind is not kept.
  const until = new Date(Date.now() + 3_600_000).toISOString();
  const { rules: [, pause, hours] } = await addRule({ kind: "pause", surfaces: ["no-such-page"], until }).then(() => addRule({ kind: "hours", from: "22:00", to: "08:00", until }));
  assert.deepEqual([[pause?.until, pause?.surfaces], [hours?.from, hours?.to, hours?.until]], [[until, undefined], ["22:00", "08:00", undefined]]);
  assert.deepEqual((await home.web.post<{ quiet: NotificationQuietRule[] }>("/api/notifications", { rule_id })).quiet.map(one => one.kind), ["pause", "hours"]);
});

function own(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "quiet-times-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}
const pages = async () => ["home"];

test("decision 91: the person's words for a quiet time are kept as written, however long, and none is dropped for another", async t => {
  const home = own(t), said = `写文档时不提醒 🟢\n${"除非很急".repeat(200)}`, allow = async () => {};
  const [first] = await saveQuiet(home, pages, { kind: "places", surfaces: ["home"], label: ` ${said} ` }, allow);
  assert.equal(first?.label, said);
  let rules = await saveQuiet(home, pages, { kind: "places", surfaces: ["home"], label: "  " }, allow);
  assert.equal(rules[1]?.label, undefined, "one without words is named from what it is");
  for (let n = 0; n < 53; n += 1) rules = await saveQuiet(home, pages, { kind: "places", surfaces: ["home"], label: `第 ${n} 段` }, allow);
  assert.deepEqual([rules.length, rules[0]?.label], [55, said]);
  assert.deepEqual(removeQuiet(home, rules[0]!.rule_id).length, 54);
});

test("the Assistant finds quiet times like any capability, says exceptions by kind, and finds nothing that sets a level", async t => {
  const home = own(t), actions = new ActionService();
  actions.registerProvider({ provider: { provider_id: NOTIFICATIONS_PROVIDER, title: "Notifications", kind: "system" }, definitions: Object.values(QUIET_ACTIONS), handlers: quietHandlers(home, pages) });
  const caller = { actor_id: "web-user", project_id: null, audience: "agent" as const, principal: { kind: "assistant" as const }, permissions: [] };
  assert.deepEqual(actions.discover(caller).map(view => [view.capability_id, view.operation]).sort(),
    [["notifications.quiet.add", "command"], ["notifications.quiet.list", "query"], ["notifications.quiet.remove", "command"]]);
  const { rules: [rule] } = await actions.invoke(caller, QUIET_ACTIONS.add, { kind: "hours", start_time: "22:00", end_time: "08:00", except: ["stuck", "confirm"], label: "晚上别弹，没办成和要我点头的除外" }) as { rules: NotificationQuietRule[] };
  assert.deepEqual([rule?.from, rule?.to, rule?.label, rule?.except], ["22:00", "08:00", "晚上别弹，没办成和要我点头的除外", [{ owner_id: "system.platform", channel_id: "stuck" }, { owner_id: "system.platform", channel_id: "confirm" }]]);
  await assert.rejects(actions.invoke(caller, QUIET_ACTIONS.add, { kind: "sometimes", label: "x" } as never), { code: "actions.input_invalid" });
  assert.deepEqual((await actions.invoke(caller, QUIET_ACTIONS.remove, { rule_id: rule!.rule_id }) as { rules: NotificationQuietRule[] }).rules, []);
  assert.doesNotMatch(JSON.stringify((QUIET_ACTIONS.add.action.input_schema.properties as { surfaces: object }).surfaces), /"enum"/, "PG-036: the pages are read when it is written, not listed in the contract");
});

for (const change of ["cancelled", "withdrawn", "withdrawn and granted again", "loaded again by its provider"] as const) {
  test(`C-09 a quiet time whose call is ${change} while the pages are read is not saved; the next request is`, async t => {
    const home = own(t), reading = Promise.withResolvers<void>(), read = Promise.withResolvers<void>(), cancel = new AbortController();
    const actions = new ActionService(), permissions = testPermissionService();
    const register = () => actions.registerProvider({ provider: { provider_id: NOTIFICATIONS_PROVIDER, title: "Notifications", kind: "system" }, definitions: Object.values(QUIET_ACTIONS),
      handlers: quietHandlers(home, async () => { reading.resolve(); await read.promise; return ["home"]; }) }), unregister = register();
    const key = { scopeKey: "home" as const, subjectKey: "assistant", capability: capability.action("notifications.quiet.add") };
    const turn = (enabled: boolean) => permissions.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: null }, { scope: { kind: "home" }, subjectKey: key.subjectKey, capability: key.capability, enabled });
    // One request of the Assistant: it lives on the person's permission as it was when the request came in.
    const add = (signal?: AbortSignal) => {
      const withdrawn = permissions.revocationSignal(key);
      return actions.invoke({ actor_id: "web-user", project_id: null, audience: "agent", principal: { kind: "assistant" }, permissions: [], ...(signal ? { signal } : {}),
        assert_authority_current: () => { if (withdrawn.aborted) throw new ActionError("actions.forbidden", "withdrawn", { text_key: "" }); } }, QUIET_ACTIONS.add, { kind: "places", surfaces: ["home"], label: "写文档时不要提醒" });
    };
    const adding = assert.rejects(add(cancel.signal), change === "cancelled" ? { name: "AbortError" } : { code: change === "loaded again by its provider" ? "actions.provider_changed" : "actions.forbidden" });
    await reading.promise;
    if (change === "cancelled") cancel.abort();
    else if (change === "loaded again by its provider") { unregister(); register(); }
    else { await turn(false); if (change === "withdrawn and granted again") await turn(true); }
    read.resolve();
    await adding;
    assert.deepEqual(removeQuiet(home, "none"), [], "nothing was written after the call stopped counting");
    const { rules } = await add() as { rules: NotificationQuietRule[] };
    assert.deepEqual(rules.map(item => item.surfaces), [["home"]]);
  });
}
