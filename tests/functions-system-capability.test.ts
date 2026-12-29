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
import { HOME_DOCK_USE_ID, SYSTEM_HOME_DOCK_FUNCTION_KEY, filterSuggestedOptionIds, mapJudgmentChoice } from "@molis-ai/molis-work-contracts/modules/functions";
import { FEED_ARCHIVE_OPTION_ID, FEED_CAPTURE_USE_ID, FEED_OPEN_OPTION_ID, FEED_PROMOTE_OPTION_ID, FEED_SAVE_OPTION_ID, INBOX_ADMIT_OPTION_ID, SYSTEM_INBOX_ADMIT_FUNCTION_KEY, defaultFeedCaptureOptionIds, visibleFeedDispositionIds } from "@molis-ai/molis-work-plugin-feed";
import { INBOX_DONE_OPTION_ID, INBOX_DISMISS_OPTION_ID, INBOX_NEXT_USE_ID, SYSTEM_INBOX_NEXT_FUNCTION_KEY } from "@molis-ai/molis-work-plugin-inbox";
import {
  functionsErrors,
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
import { defineJudgmentSlotActions, defineSubjectOffersAction, type ActionProvider, type ActionView, type JudgmentUse } from "@molis-ai/molis-work-contracts/platform/actions";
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

// D-16 (12 assets): a judgment rule change offers Undo instead of asking first, and clicking Undo reverts via the Host API.
test("D-16 judgment rule settings: deleting a rule offers undo and clicking undo recreates it (and recovers on error)", async () => {
  type Listener = (event: { type: string; target?: unknown; detail?: unknown; preventDefault(): void }) => void;
  class StubElement {
    dataset: Record<string, string> = {};
    style: Record<string, string> = {};
    attributes = new Map<string, string>();
    classes = new Set<string>();
    classList = {
      add: (...names: string[]) => { for (const n of names) this.classes.add(n); },
      remove: (...names: string[]) => { for (const n of names) this.classes.delete(n); },
      toggle: (name: string, force?: boolean) => { if (force ?? !this.classes.has(name)) this.classes.add(name); else this.classes.delete(name); },
      contains: (name: string) => this.classes.has(name),
    };
    children: (StubElement | string)[] = [];
    hidden = false;
    disabled = false;
    checked = false;
    inert = false;
    scrollTop = 0;
    textContent = "";
    value = "";
    placeholder = "";
    className = "";
    listeners = new Map<string, Listener[]>();
    nodes = new Map<string, StubElement>();
    content?: { firstElementChild: StubElement };
    addEventListener(type: string, fn: Listener) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    dispatchEvent(event: { type: string; target?: unknown; detail?: unknown; preventDefault?: () => void }) {
      const normalized = { preventDefault() {}, target: this, ...event };
      for (const fn of this.listeners.get(event.type) ?? []) fn(normalized);
      return true;
    }
    querySelector(selector: string): StubElement {
      let node = this.nodes.get(selector);
      if (!node) { node = new StubElement(); this.nodes.set(selector, node); }
      return node;
    }
    querySelectorAll(selector: string): StubElement[] {
      const found = this.nodes.get(selector);
      return found ? [found] : [];
    }
    matches(selector: string) { return selector === "[data-functions=workbench]"; }
    closest() { return null; }
    append(...items: (StubElement | string)[]) { this.children.push(...items); }
    replaceChildren(...items: (StubElement | string)[]) { this.children = [...items]; }
    setAttribute(k: string, v: string) { this.attributes.set(k, v); }
    removeAttribute(k: string) { this.attributes.delete(k); }
    getAttribute(k: string) { return this.attributes.get(k) ?? null; }
    focus() {}
    remove() {}
    cloneNode(): StubElement {
      const copy = new StubElement();
      for (const [key] of this.nodes) copy.nodes.set(key, new StubElement());
      return copy;
    }
  }

  const rule = {
    id: "rule-undo-1",
    function_key: "triage_undo_rule",
    name: "可撤销规则",
    primitive: "choice",
    instructions: "根据内容挑一个去向",
    criteria: [{ key: "keep", description: "保留" }, { key: "skip", description: "跳过" }],
    use_id: null,
    use_owner: null,
    subject_kinds: ["note"],
    option_map: {},
    action_map: {},
    samples: [{ id: "s1", label: "样本", input: "测试输入" }],
    declared_by: null,
  };
  let rules = [rule];
  let failRecreate = false;
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];

  const bench = new StubElement();
  const undoTemplate = new StubElement();
  const alertProto = new StubElement();
  alertProto.nodes.set("strong", new StubElement());
  alertProto.nodes.set("p", new StubElement());
  alertProto.nodes.set("[data-functions-undo-act]", new StubElement());
  undoTemplate.content = { firstElementChild: alertProto };
  bench.nodes.set("template[data-functions-undo-alert]", undoTemplate);

  const molisWorkRequest = Object.assign(
    async (path: string, opts: { method?: string; body?: unknown } = {}) => {
      const method = opts.method ?? "GET";
      calls.push({ method, path, ...(opts.body !== undefined ? { body: opts.body } : {}) });
      if (path === "/api/functions/catalog") return { catalog: { subjects: [], destinations: [], options: [] } };
      if (path === "/api/functions" && method === "GET") return { functions: rules };
      if (path === "/api/functions/rule-undo-1" && method === "GET") return { function: rule };
      if (path === "/api/functions/rule-undo-1/places") return { places: [] };
      if (path === "/api/functions/namesakes") return { rules: [] };
      if (path === "/api/functions/rule-undo-1/history") return { judgments: [] };
      if (path === "/api/functions/rule-undo-1/delete" && method === "POST") { rules = []; return { function: rule }; }
      if (path === "/api/functions" && method === "POST") {
        if (failRecreate) throw new Error("recreate failed");
        rules = [rule];
        return { function: rule };
      }
      return {};
    },
    { show(el: StubElement, error: unknown) { el.textContent = error instanceof Error ? error.message : String(error); } },
  );

  const page = createContext({
    document: {
      documentElement: {},
      createElement: () => new StubElement(),
      createDocumentFragment: () => new StubElement(),
      createTextNode: (text: string) => text,
      activeElement: null,
    },
    URL,
    CustomEvent: class { constructor(public type: string, init?: { detail?: unknown }) { this.detail = init?.detail; } detail?: unknown; },
    WeakMap, Map, Set, Array, Object, JSON, Promise, Number, String, Boolean, Error,
    setTimeout, clearTimeout, encodeURIComponent, molisWorkRequest,
  });
  runInContext(pageTextScript("zh"), page);
  const { mountRules } = browserModule("settings/judgment/entry", page) as { mountRules(host: unknown): void };

  let currentHref = "http://127.0.0.1/settings/judgment-rules?rule=rule-undo-1";
  mountRules({
    root: bench,
    page: { address: () => new URL(currentHref), replace: (url: URL) => { currentHref = url.href; } },
  });
  for (let i = 0; i < 6; i++) await settle();

  // 1. Delete rule -> undo alert appears with active Undo button; clicking Undo recreates the rule and clears the alert.
  bench.querySelector("[data-functions-delete]").dispatchEvent({ type: "click" });
  for (let i = 0; i < 6; i++) await settle();
  const undoEl = bench.querySelector("[data-functions-undo]");
  assert.equal(undoEl.children.length, 1, "deleting a rule renders the undo alert");
  const alertEl = undoEl.children[0] as StubElement;
  assert.match(alertEl.querySelector("p").textContent, /可撤销规则/);
  const undoBtn = alertEl.querySelector("[data-functions-undo-act]");
  undoBtn.dispatchEvent({ type: "click" });
  for (let i = 0; i < 6; i++) await settle();

  const recreate = calls.find((c) => c.method === "POST" && c.path === "/api/functions");
  assert.ok(recreate, "clicking Undo calls POST /api/functions to restore the deleted rule");
  assert.equal((recreate.body as { definition: { function_key: string } }).definition.function_key, "triage_undo_rule");
  assert.equal(undoEl.children.length, 0, "undo alert clears after successful revert");

  // 2. If revert fails, the Undo button re-enables and the error is shown without discarding the alert.
  failRecreate = true;
  bench.querySelector("[data-functions-delete]").dispatchEvent({ type: "click" });
  for (let i = 0; i < 6; i++) await settle();
  const secondAlert = undoEl.children[0] as StubElement;
  const secondUndo = secondAlert.querySelector("[data-functions-undo-act]");
  secondUndo.dispatchEvent({ type: "click" });
  for (let i = 0; i < 6; i++) await settle();
  assert.equal(secondUndo.disabled, false, "failed undo re-enables the Undo button for retry");
  assert.equal(undoEl.children.length, 1, "failed undo keeps the alert visible");
  assert.match(bench.querySelector("[data-functions-list-note]").textContent, /recreate failed/);
});
