import { NO_JUDGE } from "./fixtures/judgment-provider.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";
import { MiniElement, parseMiniHtml } from "./fixtures/mini-element.js";
import { renderFunctionsWorkbench } from "../apps/workbench/dist/judgment-rules/ui.js";
import { dispatchFunctionsHttpRoute } from "../apps/local-host/dist/judgment-rules-http.js";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { HOME_DOCK_USE_ID, SYSTEM_HOME_DOCK_FUNCTION_KEY, filterSuggestedOptionIds, mapJudgmentChoice } from "@molis-ai/molis-work-contracts/modules/functions";
import { FEED_ARCHIVE_OPTION_ID, FEED_CAPTURE_USE_ID, FEED_OPEN_OPTION_ID, FEED_PROMOTE_OPTION_ID, FEED_SAVE_OPTION_ID, INBOX_ADMIT_OPTION_ID, SYSTEM_INBOX_ADMIT_FUNCTION_KEY, defaultFeedCaptureOptionIds, visibleFeedDispositionIds } from "@molis-ai/molis-work-plugin-feed";
import { INBOX_DONE_OPTION_ID, INBOX_DISMISS_OPTION_ID, INBOX_NEXT_USE_ID, SYSTEM_INBOX_NEXT_FUNCTION_KEY } from "@molis-ai/molis-work-plugin-inbox";
import {
  functionsActionProvider, functionsErrors,
  createFunctionsService,
  ruleFunctionAction,
  ruleFunctionReference,
  ruleFunctionKey,
  type JudgmentProvider,
} from "@molis-ai/molis-work-module-judgment-rules";
import { feedManifest } from "@molis-ai/molis-work-plugin-feed";
import { inboxManifest } from "@molis-ai/molis-work-plugin-inbox";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { liveHostJudgmentRuleAuthoringCatalog, recordProjectEnabledConsentAtHome } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { bindActionClient, defineJudgmentSlotActions, defineSubjectOffersAction, type ActionProvider, type ActionView, type JudgmentUse } from "@molis-ai/molis-work-contracts/platform/actions";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { judgeWith } from "./fixtures/judgment-provider.js";
import { openTestHome } from "./fixtures/test-home.js";


// D-16: a rule has no versions of its own, so its action version is the action contract's and the reference is the key alone.
test("FI-1 RAC-482 rule references keep their owner and key without a full definition", () => {
  const reference = ruleFunctionReference({ function_key: "next_step_v7" });
  assert.deepEqual(reference, { capability_id: "functions.rule.next_step_v7", provider_id: "system.functions" });
  assert.equal(ruleFunctionKey(reference), "next_step_v7");
});

const fixtureProvider = (choice: string | null): JudgmentProvider => judgeWith(() => ({ choice, probabilities: choice ? { [choice]: 1 } : {}, confidence: 1 }));

async function withHome<T>(run: (home: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "molis-work-functions-system-"));
  try {
    return await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

void publishChoice;
async function publishChoice(
  home: string,
  input: { name: string; function_key: string; keys: readonly string[]; provider?: JudgmentProvider },
) {
  const service = createFunctionsService({
    home,
    provider: input.provider ?? fixtureProvider(input.keys[0] ?? null),
  });
  const created = service.createChoice({ name: input.name, function_key: input.function_key });
  const criteria = input.keys.map((key) => ({ key, description: key }));
  service.update(created.id, {
    instructions: "挑一个已登记行为",
    criteria,
  });
  await service.preview(created.id, "样例");
  const published = service.get(created.id);
  return { service, published };
}

test("filterSuggestedOptionIds keeps registered Choice keys and drops talk plus unknowns", () => {
  assert.deepEqual(
    filterSuggestedOptionIds(
      ["home.continue", INBOX_DONE_OPTION_ID],
      ["home.continue", INBOX_DONE_OPTION_ID],
      "home.continue",
    ),
    ["home.continue"],
  );
  assert.deepEqual(
    filterSuggestedOptionIds(
      ["home.continue"],
      ["home.continue"],
      "not-a-behavior",
    ),
    [],
  );
});

test("Feed disposition defaults are offered until a valid choice selects them", () => {
  assert.deepEqual(defaultFeedCaptureOptionIds(true), [
    INBOX_ADMIT_OPTION_ID,
    FEED_SAVE_OPTION_ID,
    FEED_PROMOTE_OPTION_ID,
    FEED_ARCHIVE_OPTION_ID,
    FEED_OPEN_OPTION_ID,
  ]);
  assert.deepEqual(defaultFeedCaptureOptionIds(false), []);
  assert.deepEqual(visibleFeedDispositionIds([], true), [
    INBOX_ADMIT_OPTION_ID,
    FEED_SAVE_OPTION_ID,
    FEED_PROMOTE_OPTION_ID,
    FEED_ARCHIVE_OPTION_ID,
  ]);
  assert.deepEqual(visibleFeedDispositionIds([FEED_OPEN_OPTION_ID], true), [
    FEED_SAVE_OPTION_ID,
    FEED_PROMOTE_OPTION_ID,
    FEED_ARCHIVE_OPTION_ID,
  ]);
  assert.deepEqual(visibleFeedDispositionIds([FEED_PROMOTE_OPTION_ID], true), [FEED_PROMOTE_OPTION_ID]);
  assert.deepEqual(visibleFeedDispositionIds(["invented.behavior"], true), [
    INBOX_ADMIT_OPTION_ID,
    FEED_SAVE_OPTION_ID,
    FEED_PROMOTE_OPTION_ID,
    FEED_ARCHIVE_OPTION_ID,
  ]);
});

test("historical judgments retain original object, project and use", async () => {
  await withHome(async home => {
    const functions = createFunctionsService({ home, provider: NO_JUDGE });
    try {
      const write = (useId: string, project: string, result: string) => functions.recordUseJudgment({ function_key: "old-rule",
        subject: { kind: "inbox_entry", id: "same-object", project_id: project }, use_id: useId, outcome: "ok", suggested_behavior_ids: [result], error_code: null });
      const inbox = write(INBOX_NEXT_USE_ID, "first", INBOX_DONE_OPTION_ID);
      const home = write(HOME_DOCK_USE_ID, "first", "home.continue");
      const foreign = write(INBOX_NEXT_USE_ID, "other", INBOX_DISMISS_OPTION_ID);
      assert.deepEqual(functions.latestJudgment("inbox_entry", "same-object", "first", INBOX_NEXT_USE_ID), inbox);
      assert.deepEqual(functions.latestJudgment("inbox_entry", "same-object", "first", HOME_DOCK_USE_ID), home);
      assert.deepEqual(functions.latestJudgment("inbox_entry", "same-object", "other", INBOX_NEXT_USE_ID), foreign);
      assert.deepEqual(functions.latestUseJudgments("first", INBOX_NEXT_USE_ID, null), [inbox]);
    } finally { functions.close(); }
  });
});

test("system module offers a saved rule from the existing rule store, tried or not", async () => {
  await withHome(async (home) => {
    const service = createFunctionsService({
      home,
        provider: fixtureProvider("yes"),
    });
    try {
      const created = service.createChoice({ name: "账单", function_key: "billing_route" });
      service.update(created.id, {
        instructions: "是账单吗",
        criteria: [
          { key: "yes", description: "账单" },
          { key: "no", description: "其他" },
        ],
      });
      assert.ok(service.summaries().some(row => row.function_key === "billing_route"));
      const tried = await service.preview(created.id, "请退款");
      assert.deepEqual(service.get(created.id), tried);
    } finally {
      service.close();
    }
  });
});

const catalogAction = (id: string, provider = "example.notes"): ActionView => ({
  capability_id: id, operation: "query", provider: { provider_id: provider, kind: "system", title: "Notes" }, availability: { available: true },
  action: { title: "Read note", description: "Read original note", kind: "query", effect: "read", scope: "home", audiences: ["agent", "user"],
    permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" } },
});

test("authoring derives exact Agent capabilities from the supplied directory without static aliases or guessed scenes", () => {
  const first = catalogAction("unknown.notes");
  const second = catalogAction("unknown.notes", "example.other-notes");
  const unavailable = { ...catalogAction("unknown.write"), availability: { available: false as const, code: "notes.offline", reason: "Offline" } };
  const userOnly = { ...catalogAction("private.user"), action: { ...first.action, audiences: ["user" as const] } };
  const catalog = liveHostJudgmentRuleAuthoringCatalog([first, second, unavailable, userOnly]);
  assert.deepEqual(catalog.destinations.map(row => row.destination_id), ["agent.mcp"]);
  assert.equal(catalog.options.length, 3);
  assert.deepEqual(catalog.options.map(row => row.action_ref), [first, second, unavailable].map(row => ({ capability_id: row.capability_id, provider_id: row.provider.provider_id })));
  assert.equal(new Set(catalog.options.map(row => row.option_id)).size, 3);
  assert.equal(catalog.options[2]?.availability?.available, false);
  assert.deepEqual(liveHostJudgmentRuleAuthoringCatalog().options, [], "an empty directory cannot expose builtins or legacy aliases");
  assert.equal(liveHostJudgmentRuleAuthoringCatalog([catalogAction("unknown.notes", "replacement")]).options[0]?.option_id === catalog.options[0]?.option_id, false);
});

test("authoring names the owning plugin by its plugin id, never by the installation that registered it", () => {
  // A plugin that is not bundled registers under `plugin-install-<hash>`; `plugin_id` is what says which plugin that is.
  const notes: ActionProvider = { provider_id: "plugin-install-abc", plugin_id: "36c0caec-8f06-4e7a-b6a8-e3842d06334e", kind: "plugin", title: "Notes" };
  const consumer: ActionProvider = { provider_id: "plugin-install-def", plugin_id: "79358437-bd71-4e35-985d-61ec223aee98", kind: "plugin", title: "Consumer" };
  const host: ActionProvider = { provider_id: "home-host", kind: "system", title: "Home" };
  const read: ActionView = { ...catalogAction("notes.read"), provider: notes };
  const finishAction = { ...read.action, kind: "operation" as const, effect: "local_write" as const, audiences: ["user" as const], subject_kinds: ["note"] };
  const finish: ActionView = { ...read, capability_id: "notes.finish", operation: "command", action: finishAction };
  const offerDefinition = defineSubjectOffersAction("notes.offers", ["note"], "Offer next steps", [],
    [{ offer_id: "notes.finish", title: "Finish note", action: { capability_id: "notes.finish" } }]);
  const offers: ActionView = { capability_id: offerDefinition.capability_id, operation: "query", provider: notes,
    availability: { available: true }, action: { ...offerDefinition.action, audiences: ["user"] } };
  const system: ActionView = catalogAction("system.read", "system-host");
  const words = { title: "Places", description: "Places", permissions: [] };
  const using = (provider: ActionProvider, over: Partial<JudgmentUse> & Pick<JudgmentUse, "use_id">) => {
    const use: JudgmentUse = { title: "Use", description: "Picks a next step", trigger: "when it fires", subject_kinds: ["note"], ...over };
    const { slots } = defineJudgmentSlotActions(use, { ...words, capability_id: `${use.use_id}.slots` }, { ...words, capability_id: `${use.use_id}.change` });
    const listing: ActionView = { capability_id: slots.capability_id, operation: "query", provider, availability: { available: true }, action: { ...slots.action, audiences: ["user"] } };
    return { listing, registered: { provider, uses: [use] } };
  };
  const offered = using(host, { use_id: "example.offered", option_source: "subject-offers" });
  const finite = using(consumer, { use_id: "example.finite", options: [{ key: "example.one", title: "One" }, { key: "example.two", title: "Two" }] });
  const catalog = liveHostJudgmentRuleAuthoringCatalog([read, finish, offers, system, offered.listing, finite.listing], [offered.registered, finite.registered]);
  const option = (match: (row: (typeof catalog.options)[number]) => boolean) => catalog.options.find(match)!;

  const agentRead = option(row => row.action_ref?.capability_id === "notes.read");
  assert.equal(agentRead.plugin_id, "36c0caec-8f06-4e7a-b6a8-e3842d06334e", "an Agent action names its plugin, not the installation behind plugin-install-abc");
  assert.equal(agentRead.action_ref?.provider_id, "plugin-install-abc", "the pinned action reference keeps the registration it will be invoked on");
  assert.equal(option(row => row.action_ref?.capability_id === "system.read").plugin_id, "system-host", "a provider without a plugin id is named by its provider id");

  const offer = option(row => row.destination_id === "example.offered");
  assert.equal(offer.title, "Finish note");
  assert.equal(offer.plugin_id, "36c0caec-8f06-4e7a-b6a8-e3842d06334e", "a subject offer names the plugin that offers it, not the use's provider or the installation");
  assert.equal(offer.provider_id, "home-host", "the use's provider id still says who judges there");
  assert.equal(offer.effect, "local_write");

  const fixed = option(row => row.option_id === "example.one");
  assert.equal(fixed.plugin_id, "79358437-bd71-4e35-985d-61ec223aee98", "an option of a use names the plugin that uses it");
  assert.equal(fixed.provider_id, "plugin-install-def", "the registration stays in provider_id");
  assert.ok(catalog.options.every(row => !/^plugin-install-/.test(row.plugin_id)), "no installation id is presented as a plugin id");
});

/** A Home whose project has opened, so the shipped judgment uses have registered and written the rules they declare (RAC-484). */
async function openHomeWithRules(t: TestContext) {
  const home = await openTestHome(t, { host: { functions: { provider: NO_JUDGE } } });
  const project = await home.createProject("规则", ["feed", "inbox"].map(builtinPluginUuid));
  await home.inspect("owner", project.project_id);
  return home.home;
}

// F-hc2-27 (moved here from the task grant tests, whose list is gone): the authoring catalog's destination words follow the caller's language.
test("F-hc2-27: the judgment rule authoring catalog's destinations localize in en and ja", () => {
  installHostUiText();
  const enDest = runWithLocale("en", () => liveHostJudgmentRuleAuthoringCatalog([], [])).destinations[0]!;
  const jaDest = runWithLocale("ja", () => liveHostJudgmentRuleAuthoringCatalog([], [])).destinations[0]!;
  for (const text of [enDest.when, enDest.configure_at, enDest.effect, jaDest.when, jaDest.configure_at, jaDest.effect]) {
    assert.doesNotMatch(text, /发布后|系统里建好的|每次拿到结果/u);
  }
  assert.notEqual(enDest.configure_at, jaDest.configure_at);
});

test("the rule editor identifies where the result goes separately from the content being judged", () => {
  installHostUiText();
  for (const locale of ["zh", "en", "ja"] as const) {
    const catalog = runWithLocale(locale, () => liveHostJudgmentRuleAuthoringCatalog([], []));
    const text = pageText(locale);
    const destination = catalog.destinations.find(row => row.destination_id === "agent.mcp")!;
    const subject = catalog.subjects.find(row => row.subject_kind === "mcp_invoke")!;
    assert.equal(destination.title, text("workbench.judgment-rules-client.agent-mcp"));
    assert.equal(subject.title, text("workbench.object-kind.agent"));
    assert.notEqual(subject.title, destination.title);
  }
});

test("built-in function keys exist in the Module store once the uses that declare them have registered", async (t) => {
  const home = await openHomeWithRules(t);
  const functions = createFunctionsService({ home, provider: NO_JUDGE });
  try {
    const keys = functions.list().map((row) => row.function_key);
    assert.ok(keys.includes(SYSTEM_HOME_DOCK_FUNCTION_KEY));
    assert.ok(keys.includes(SYSTEM_INBOX_ADMIT_FUNCTION_KEY));
    assert.ok(keys.includes(SYSTEM_INBOX_NEXT_FUNCTION_KEY));
    const homeDock = functions.getByKey(SYSTEM_HOME_DOCK_FUNCTION_KEY)!;
    assert.ok(functions.summaries().some(row => row.function_key === SYSTEM_HOME_DOCK_FUNCTION_KEY), "a declared rule is in effect");
    assert.ok(
      Array.isArray(homeDock.criteria)
      && homeDock.criteria.some((row) => "key" in row && row.key === INBOX_DISMISS_OPTION_ID),
    );
  } finally {
    functions.close();
  }
});

test("the built-in Home rule is seeded for the Home use and Inbox entries", async (t) => {
  const home = await openHomeWithRules(t);
  const functions = createFunctionsService({ home, provider: NO_JUDGE });
  try {
    assert.equal(functions.getByKey(SYSTEM_HOME_DOCK_FUNCTION_KEY)?.use_id, HOME_DOCK_USE_ID);
    assert.deepEqual(functions.getByKey(SYSTEM_HOME_DOCK_FUNCTION_KEY)?.subject_kinds, ["inbox_entry"]);
  } finally {
    functions.close();
  }
});

test("a judgment's choice follows the rule's option map", () => {
  assert.equal(mapJudgmentChoice({
    primitive: "choice",
    criteria: [
      { key: "urgent", description: "急" },
      { key: "later", description: "不急" },
    ],
    option_map: { urgent: INBOX_DONE_OPTION_ID, later: INBOX_DISMISS_OPTION_ID },
  }, { choice: "urgent" }), INBOX_DONE_OPTION_ID);
  assert.equal(mapJudgmentChoice({
    primitive: "noul",
    criteria: { true_description: "够", false_description: "不够" },
    option_map: { true: INBOX_DONE_OPTION_ID, false: INBOX_DISMISS_OPTION_ID },
  }, { holds: true }), INBOX_DONE_OPTION_ID);
});

test("agent.mcp functions are plain judgments, never a page's recommendation", async () => {
  await withHome(async (home) => {
    const service = createFunctionsService({
      home,
        provider: fixtureProvider("molis_work_v1_form_create"),
    });
    try {
      const created = service.createChoice({ name: "挑工具", function_key: "pick_tool" });
      service.update(created.id, {
        instructions: "Agent 该调哪个工具",
        criteria: [
          { key: "molis_work_v1_form_create", description: "建问卷" },
          { key: "molis_work_v1_dataset_create", description: "建表" },
        ],
        use_id: "agent.mcp",
        subject_kinds: ["mcp_invoke"],
      });
      await service.preview(created.id, "样例");
      const published = service.get(created.id);
      assert.equal(ruleFunctionAction(published).action.output_type, "molis.judgment.v1");
    } finally {
      service.close();
    }
  });
});

test("Agent suggestions respect subject contracts and exclude other uses", () => {
  const generic = catalogAction("generic.read");
  const note = { ...catalogAction("note.read"), action: { ...generic.action, subject_kinds: ["note"] } };
  const feed = { ...catalogAction("feed.read"), action: { ...generic.action, subject_kinds: ["feed_item"] } };
  const base = liveHostJudgmentRuleAuthoringCatalog([generic, note, feed]);
  const catalog = { ...base, options: [...base.options, { ...base.options[0]!, option_id: "other-use-symbol", destination_id: "other.use", action_ref: undefined }] };
  // The page filters these rows by the chosen subject kinds (tests/functions-plugin.test.ts runs that rule); the catalog carries each
  // suggestion with its own subject kinds, hangs only Agent capabilities under agent.mcp, and keeps another use's symbol out.
  const agent = catalog.options.filter(row => row.destination_id === "agent.mcp");
  assert.deepEqual(agent.map(row => [row.action_ref?.capability_id, row.subject_kinds]), [["generic.read", []], ["note.read", ["note"]], ["feed.read", ["feed_item"]]]);
  assert.deepEqual(catalog.destinations.find(row => row.destination_id === "agent.mcp")?.option_ids, agent.map(row => row.option_id));
  assert.equal(catalog.options.find(row => row.option_id === "other-use-symbol")?.destination_id, "other.use");
  assert.ok(!agent.some(row => row.option_id === "other-use-symbol"));
  assert.deepEqual(catalog.options.filter(row => !row.destination_id), [], "no suggestion without a use exists to offer without a destination");
  assert.equal(catalog.destinations.some(row => row.destination_id === "unregistered.use"), false);
});

test("Feed and Inbox declare judgment uses without naming the Functions plugin implementation", () => {
  assert.equal(feedManifest.judgment_uses?.[0]?.use_id, FEED_CAPTURE_USE_ID);
  assert.ok(!feedManifest.requires?.some((row) => row.capability_id === "functions.evaluate"));
  // Saving, promoting and ignoring are real registered actions offered for a Feed item, not a separate behavior list.
  const offered = feedManifest.actions?.find((row) => row.capability_id === "feed.items.offers")?.action.subject_offer_choices ?? [];
  for (const [offer, capability] of [["feed.save", "feed.items.disposition"], ["feed.promote", "feed.items.promote"], ["feed.archive", "feed.items.disposition"]]) {
    assert.equal(offered.find((row) => row.offer_id === offer)?.action.capability_id, capability);
    assert.ok(feedManifest.actions?.some((row) => row.capability_id === capability));
  }
  assert.equal(inboxManifest.judgment_uses?.[0]?.use_id, "inbox.next");
  assert.equal(inboxManifest.plugin_uuid.includes("functions"), false);
});

test("home dock HTTP puts a rule to use without executing writes", async (t) => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "molis-work-home-dock-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  const created = await catalog.createProject({ display_name: "卡底绑定", actor_id: "test" });
  // The Home dock's choices are the Inbox's options: they exist while the project has the Inbox (FI-6: a Runtime plugin of the project, not always there).
  for (const plugin_id of ["feed", "inbox"].map(builtinPluginUuid)) catalog.addProjectPlugin({ project_id: created.project_id, plugin_id, actor_id: "test" });
  const project = catalog.getProject(created.project_id);
  const token = "home-dock-test-token-0123456789012345";
  catalog.close();
  // The person turned these plugins on (batch 113 P3): what they use of the person's accounts (Inbox's connections:use) is agreed as that
  // enable records it, which writing the catalog directly does not, or the plugin does not start.
  await recordProjectEnabledConsentAtHome(homeDirectory, created.project_id, ["feed", "inbox"].map(builtinPluginUuid));
  const localHost = new MolisWorkLocalHost({ homeDirectory, functions: { provider: fixtureProvider(null) } });
  const server = createMolisWorkWebServer({ homeDirectory, localHost, controlToken: token });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const prefix = `/projects/${encodeURIComponent(project.project_id)}`;
  let sequence = 0;
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await localHost.close();
    await rm(homeDirectory, { recursive: true, force: true });
  });

  const webFetch = (input: string, init: RequestInit = {}): Promise<Response> => {
    const method = (init.method ?? "GET").toUpperCase();
    if (method === "GET") return fetch(input, init);
    const headers = new Headers(init.headers);
    headers.set("origin", origin);
    headers.set("x-molis-work-control-token", token);
    if (!headers.has("x-molis-work-idempotency-key")) {
      sequence += 1;
      headers.set("x-molis-work-idempotency-key", `home-dock-${sequence}`);
    }
    return fetch(input, { ...init, headers });
  };

  const listed = await webFetch(`${origin}${prefix}/api/home/dock-judgment`);
  assert.equal(listed.status, 200);
  const listedBody = await listed.json() as {
    function_key: string | null;
    functions: Array<{ function_key: string }>;
  };
  assert.equal(listedBody.function_key, null);
  assert.ok(listedBody.functions.some((row) => row.function_key === SYSTEM_HOME_DOCK_FUNCTION_KEY));
  assert.equal(listedBody.functions.some((row) => row.function_key === SYSTEM_INBOX_ADMIT_FUNCTION_KEY), false);
  assert.equal(listedBody.functions.some((row) => row.function_key === SYSTEM_INBOX_NEXT_FUNCTION_KEY), false,
    "Inbox result symbols are not canonical declared Home offer references");

  const page = await (await webFetch(`${origin}${prefix}/`)).text();
  assert.doesNotMatch(page, /"inbox_judgment"/, "QEA-94 Goals bootstrap does not carry an unused Inbox summary");
  assert.doesNotMatch(page, /"home_dock_functions"/);
  const now = new Date();
  const projectRef = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const eventResult = await localHost.actionClient(projectRef).invoke(
    await localHost.localPersonContext(projectRef),
    { capability_id: "home.events.read" }, {
      from: new Date(now.getTime() - 86400000).toISOString(), to: new Date(now.getTime() + 86400000).toISOString(), now: now.toISOString(),
    }) as { events: Array<{ suggested_behavior_ids: string[] }> };
  assert.ok(eventResult.events.every(event => event.suggested_behavior_ids.length === 0), "Home has no judgment suggestions before a rule is bound");
  assert.doesNotMatch(page, /"dock_behaviors"/);

  const mismatched = await webFetch(`${origin}${prefix}/api/home/dock-judgment`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ function_key: SYSTEM_INBOX_ADMIT_FUNCTION_KEY }),
  });
  assert.equal(mismatched.status, 400);

  const bound = await webFetch(`${origin}${prefix}/api/home/dock-judgment`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ function_key: SYSTEM_HOME_DOCK_FUNCTION_KEY }),
  });
  assert.equal(bound.status, 200, await bound.clone().text());
  assert.equal((await bound.json() as { function_key: string }).function_key, SYSTEM_HOME_DOCK_FUNCTION_KEY);

  const reread = await webFetch(`${origin}${prefix}/api/home/dock-judgment`);
  assert.equal((await reread.json() as { function_key: string }).function_key, SYSTEM_HOME_DOCK_FUNCTION_KEY);

  const board = await (await webFetch(`${origin}${prefix}/api/board`)).json() as {
    function_scenes?: { home_dock: string | null };
  };
  assert.equal(board.function_scenes, undefined, "the page does not expose a second Functions binding snapshot");

  const unpublished = await webFetch(`${origin}${prefix}/api/home/dock-judgment`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ function_key: "not_a_published_function" }),
  });
  assert.equal(unpublished.status, 400);

  const unbound = await webFetch(`${origin}${prefix}/api/home/dock-judgment`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ function_key: null }),
  });
  assert.equal(unbound.status, 200);
  assert.equal((await unbound.json() as { function_key: string | null }).function_key, null);
});

test("Functions' declared failures surface from the Module with their code and kind", () => {
  const error = functionsErrors.invalid("x", { key: "" });
  assert.deepEqual([error.code, error.kind], ["functions.invalid", "invalid"]);
});


test("all builtin action declarations feed the Agent palette without maintaining a second tool list", async () => {
  const { PAGE_REGISTRATIONS } = await import("./fixtures/shipped-registrations.js");
  const directory = PAGE_REGISTRATIONS.flatMap(entry => (entry.manifest.actions ?? []).map(definition => ({ ...definition,
    provider: { provider_id: entry.manifest.plugin_uuid, title: entry.manifest.name, kind: "plugin" as const }, availability: { available: true as const },
  })));
  const actual = liveHostJudgmentRuleAuthoringCatalog(directory);
  const expected = directory.filter(row => row.action.audiences.some(audience => audience === "agent" || audience === "mcp"));
  assert.ok(expected.length > 0);
  assert.equal(actual.options.length, expected.length);
  for (const action of expected) assert.ok(actual.options.some(row => row.action_ref?.capability_id === action.capability_id && row.action_ref.provider_id === action.provider.provider_id), action.capability_id);
});

// Mount the shipped editor in a simulated document. Feed supplies the catalog entries and writes reach the local service.
async function ruleEditor(t: TestContext, declared = false) {
  const home = await mkdtemp(join(tmpdir(), "judgment-settings-"));
  const service = createFunctionsService({ home, provider: NO_JUDGE });
  t.after(async () => { service.close(); await rm(home, { recursive: true, force: true }); });
  const own = service.createChoice({ name: "判断是否回访", function_key: "triage_undo_rule" });
  const rule = service.addSample(own.id, { label: "样本", input: "请回电" });
  const actions = new ActionService();
  actions.registerProvider(functionsActionProvider({ read: run => run(service), run: run => run(service), modelAvailable: () => false, holdEdit: () => () => true }));
  const client = bindActionClient(actions, () => ({ actor_id: "test", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["functions:manage"] }));
  const body = new MiniElement("body");
  installHostUiText();
  body.innerHTML = runWithLocale("zh", () => renderFunctionsWorkbench({ primitives: { escape: escapeHtml, text: pageText("zh") } }));
  const find = (selector: string) => body.querySelector(selector)!;
  const field = (key: string) => find("[data-functions-" + key + "]");
  const template = find("template[data-functions-undo-alert]"), html = template.innerHTML;
  template.replaceChildren();
  const createElement = (tag: string) => {
    const node = new MiniElement(tag);
    if (tag === "select") Object.defineProperty(node, "options", { get: () => node.children });
    return node;
  };
  Object.assign(template, { content: { firstElementChild: { cloneNode: () => parseMiniHtml(html, createElement).children[0] } } });
  const directory = find("[data-functions=directory]"), rows = field("rows"), replace = rows.replaceChildren.bind(rows);
  // Like a browser, lose scroll when the rows are temporarily emptied.
  rows.replaceChildren = (...nodes) => { directory.scrollTop = 0; replace(...nodes); };
  const io: { list?: () => Promise<void>; write?: () => Promise<void>; sampleReply?: Promise<void>; retry?: () => void } = {};
  const writes: string[] = [];
  let reads = 0;
  const request = async (pathname: string, { method, body = {} }: { method: "GET" | "POST"; body?: Record<string, unknown> }) => {
    if (pathname.endsWith("/places")) return { places: [] };
    if (pathname === "/api/functions/namesakes") return { rules: [] };
    if (pathname === "/api/functions/catalog") {
      const provider: ActionProvider = { kind: "plugin", provider_id: feedManifest.plugin_uuid, title: feedManifest.name };
      const slots = feedManifest.actions!.find(row => row.capability_id === "feed.rules.slots")!;
      return { catalog: liveHostJudgmentRuleAuthoringCatalog([{ ...slots, provider, availability: { available: true } }],
        [{ provider, uses: feedManifest.judgment_uses! }], home, true, "zh") };
    }
    if (method === "POST") { writes.push(pathname); await io.write?.(); }
    else if (pathname === "/api/functions") { reads++; await io.list?.(); }
    else if (declared && pathname === "/api/functions/" + rule.id) return { function: { ...rule, declared_by: "notes" } };
    const result = (await dispatchFunctionsHttpRoute(client, { method, pathname, query: new URLSearchParams(), body }))!.body;
    if (pathname.endsWith("/samples")) await io.sampleReply;
    return result;
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = createContext({
    document: { documentElement: {}, createElement, createDocumentFragment: () => createElement("#fragment") },
    CustomEvent: class { type: string; constructor(type: string, init: object) { this.type = type; Object.assign(this, init); } },
    URL, setTimeout, clearTimeout, molisWorkRequest: Object.assign(request, {
      show(el: MiniElement, error: Error, _fallback: string, steps?: { retry?: () => void }) { el.textContent = error.message; io.retry = steps?.retry; },
    }),
  });
  runInContext(pageTextScript("zh"), page);
  let url = new URL("http://localhost/settings/judgment-rules?rule=" + rule.id);
  const { mountRules } = browserModule("settings/judgment/entry", page);
  mountRules({ root: find("[data-functions=workbench]"), page: { address: () => new URL(url), replace(next: URL) { url = next; } } });
  await settle();
  assert.equal(field("name").value, rule.name);
  directory.scrollTop = 68;
  const type = (node: MiniElement, value: string) => { node.value = value; node.dispatchEvent({ type: "input" }); };
  const click = (key: string) => { field(key).click(); return settle(); };
  const flush = () => { t.mock.timers.tick(300); return settle(); };
  return { io, writes, reads: () => reads, selected: () => url.searchParams.get("rule"), service, rule, directory, field, find, type, click, flush };
}

test("D-16 judgment rule settings: delete and undo survive a failed list read; a failed undo itself can be retried", async t => {
  const { io, writes, reads, selected, service, rule, directory, field, click } = await ruleEditor(t);
  const delayed = Promise.withResolvers<void>();
  io.list = () => delayed.promise;
  await click("delete");
  assert.equal(service.getByKey(rule.function_key), null);
  assert.ok(field("undo").textContent.includes(rule.name));
  assert.equal(field("rows").children.length, 0);
  delayed.reject(new Error("list offline"));
  await settle();
  assert.equal(field("list-note").textContent, "list offline");
  assert.equal(reads(), 2);
  io.write = async () => { throw new Error("recreate failed"); };
  await click("undo-act");
  assert.equal(field("undo-act").disabled, false);
  assert.equal(field("list-note").textContent, "recreate failed");
  delete io.write;
  await click("undo-act");
  const restored = service.getByKey("triage_undo_rule")!;
  assert.deepEqual(restored.samples, rule.samples);
  assert.notEqual(restored.id, rule.id);
  assert.equal(selected(), restored.id);
  assert.equal(field("undo").children.length, 0);
  assert.equal(directory.scrollTop, 68);
  assert.equal(reads(), 3);
  delete io.list;
  const condition = field("criteria").children[0]!;
  service.update(restored.id, { name: "另一处已更新" });
  io.retry!();
  await settle();
  assert.equal(reads(), 4);
  assert.equal(field("editor-title").textContent, "另一处已更新");
  assert.ok(condition.isConnected, "the silent refresh does not remount the editor");
  assert.deepEqual(writes, ["/api/functions/" + rule.id + "/delete", "/api/functions", "/api/functions"]);
});

test("D-16 judgment rule settings: typing during Back keeps the later edit; saving and undoing never depend on a list read", async t => {
  const { io, writes, reads, selected, service, rule, directory, field, type, click, flush, find } = await ruleEditor(t);
  const hold = Promise.withResolvers<void>(), name = field("name");
  io.write = () => hold.promise;
  type(name, "跟进意向");
  await click("back");
  assert.equal(writes.length, 1);
  type(name, "跟进意向客户");
  hold.resolve();
  await settle();
  await flush();
  assert.equal(service.get(rule.id).name, "跟进意向客户");
  assert.equal(selected(), rule.id);
  assert.equal(name.value, "跟进意向客户");
  io.list = async () => { throw new Error("list offline"); };
  await click("undo-act");
  assert.equal(service.get(rule.id).name, "跟进意向");
  assert.equal(name.value, "跟进意向");
  assert.equal(field("undo").children.length, 0);
  delete io.list;
  io.write = async () => { throw new Error("save failed"); };
  type(name, "原文仍在");
  await click("back");
  assert.equal(name.value, "原文仍在");
  assert.equal(selected(), rule.id);
  assert.equal(field("note").textContent, "save failed");
  delete io.write;
  await click("back");
  assert.equal(selected(), null);
  assert.equal(service.get(rule.id).name, "原文仍在");
  find("[data-function-id]").click();
  await settle();
  assert.equal(selected(), rule.id);
  assert.equal(field("name").value, "原文仍在");
  assert.equal(reads(), 4);
  assert.equal(directory.scrollTop, 68);
});

for (const copy of [false, true]) test("D-16 judgment rule settings: a confirmed " + (copy ? "copy" : "creation") + " opens even if refreshing fails", async t => {
  const { io, writes, reads, selected, service, rule, directory, field, click } = await ruleEditor(t, copy);
  io.list = async () => { throw new Error("list offline"); };
  if (copy) await click("copy");
  else {
    await click("new");
    field("create-form").dispatchEvent({ type: "submit" });
    await settle();
    assert.equal(field("create-dialog").open, false);
  }
  const created = service.list().find(row => row.id !== rule.id)!;
  assert.equal(selected(), created.id);
  if (copy) assert.deepEqual(created.samples, rule.samples);
  assert.equal(field("key").value, created.function_key);
  assert.equal(field("rows").children.length, 2);
  assert.equal(reads(), 2);
  assert.equal(directory.scrollTop, 68);
  assert.deepEqual(writes, ["/api/functions"]);
});

for (const custom of ["yes/no", "Feed", "none"]) test("D-16 judgment rule settings: switching use or subject with " + (custom === "none" ? "untouched presets" : "custom " + custom + " conditions"), async t => {
  const { find, type, flush, service, rule } = await ruleEditor(t);
  const condition = "客户已同意  回访";
  // No installed language pack in this Home. The defaults should match what Feed declared.
  const capture = feedManifest.judgment_uses!.find(use => use.use_id === FEED_CAPTURE_USE_ID)!;
  const presets = capture.options!.map(({ key, title }) => ({ key, description: title }));
  if (custom === "yes/no") type(find("[data-choice-description]"), condition);
  find('[data-functions-destination="feed.capture"]').click();
  await flush();
  const saved = service.get(rule.id);
  assert.equal(saved.use_id, FEED_CAPTURE_USE_ID);
  assert.equal(find("[data-functions-map] strong").textContent, custom === "yes/no" ? condition : presets[0]!.description);
  assert.deepEqual(saved.criteria, custom === "yes/no" ? [{ key: "yes", description: condition }, { key: "no", description: "" }] : presets);
  if (custom === "yes/no") return;
  if (custom === "Feed") type(find("[data-choice-description]"), condition);
  const agent = find("[data-functions-source=mcp_invoke]");
  assert.equal(agent.disabled, false);
  agent.checked = true;
  agent.dispatchEvent({ type: "input" });
  agent.dispatchEvent({ type: "change" });
  await flush();
  const changed = service.get(rule.id);
  assert.deepEqual(changed.subject_kinds, ["mcp_invoke"]);
  assert.deepEqual(changed.criteria, custom === "Feed" ? [{ key: INBOX_ADMIT_OPTION_ID, description: condition }, ...presets.slice(1)]
    : [{ key: "yes", description: "" }, { key: "no", description: "" }]);
});

for (const timing of ["before", "after"]) test("D-16 judgment rule settings: a sample undo receipt " + timing + " autosave keeps the new name", async t => {
  const { io, find, field, type, click, flush, service, rule } = await ruleEditor(t);
  find("[data-sample-remove]").click();
  await settle();
  assert.deepEqual(service.get(rule.id).samples, []);
  const undo = Promise.withResolvers<void>();
  if (timing === "after") io.sampleReply = undo.promise;
  type(field("name"), "回访意向  已确认");
  await click("undo-act");
  await flush();
  undo.resolve();
  await settle();
  const saved = service.get(rule.id);
  assert.deepEqual(saved.samples.map(({ input, label }) => ({ input, label })), [{ label: "样本", input: "请回电" }]);
  assert.equal(saved.name, "回访意向  已确认");
  assert.equal(field("name").value, saved.name);
  assert.equal(find("[data-sample-load]").textContent, "样本");
});

test("D-16 judgment rule settings: a late edit undo cannot replace another open rule or its draft", async t => {
  const { io, selected, service, rule, field, type, click, flush, find } = await ruleEditor(t);
  type(field("name"), "临时名称");
  await flush();
  const other = service.createChoice({ name: "另一个用途" });
  const pending = Promise.withResolvers<void>();
  io.write = () => pending.promise;
  await click("undo-act");
  delete io.write;
  find("[data-functions=workbench]").dispatchEvent({ type: "molis-work:select-item", detail: { itemId: other.id } });
  await settle();
  type(field("name"), "第二条");
  await flush();
  const newerUndo = field("undo-act");
  type(field("name"), "第二条草稿");
  pending.resolve();
  await settle();
  assert.equal(service.get(rule.id).name, rule.name);
  assert.equal(selected(), other.id);
  assert.ok(newerUndo.isConnected, "the newer save still has its own undo");
  assert.equal(field("name").value, "第二条草稿");
  await flush();
  assert.equal(service.get(other.id).name, "第二条草稿");
});
