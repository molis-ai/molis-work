import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
import { HOME_CONTINUE_OPTION_ID, HOME_DOCK_SCENE_ID, SYSTEM_HOME_DOCK_FUNCTION_KEY, filterSuggestedOptionIds, mapJudgmentChoice } from "@molis-ai/molis-work-contracts/modules/functions";
import { FEED_ARCHIVE_OPTION_ID, FEED_CAPTURE_SCENE_ID, FEED_OPEN_OPTION_ID, FEED_PROMOTE_OPTION_ID, FEED_SAVE_OPTION_ID, INBOX_ADMIT_OPTION_ID, SYSTEM_INBOX_ADMIT_FUNCTION_KEY, defaultFeedCaptureOptionIds, visibleFeedDispositionIds } from "@molis-ai/molis-work-plugin-feed";
import { INBOX_DONE_OPTION_ID, INBOX_DISMISS_OPTION_ID, INBOX_NEXT_SCENE_ID, SYSTEM_INBOX_NEXT_FUNCTION_KEY, defaultInboxNextOptionIds } from "@molis-ai/molis-work-plugin-inbox";
import {
  functionsErrors,
  createFunctionsService,
  ruleFunctionAction,
  ruleFunctionReference,
  ruleFunctionKey,
  type TypeSafeProvider,
} from "@molis-ai/molis-work-module-judgment-rules";
import { feedManifest } from "@molis-ai/molis-work-plugin-feed";
import { inboxManifest } from "@molis-ai/molis-work-plugin-inbox";
import { installHostUiText, liveHostJudgmentRuleAuthoringCatalog, recordShippedEnabledConsentAtHome, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { LOCAL_PERSON_ACTOR_ID, defineSubjectOffersAction, type ActionProvider, type ActionSceneView, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { MolisWorkLocalHost, molisWorkHostProjectReference, LOCAL_OWNER_PERMISSIONS } from "@molis-ai/molis-work-app-local-host";
import { openTestHome } from "./fixtures/test-home.js";

const ROOT = dirname(fileURLToPath(import.meta.url));

// D-16: a rule has no versions of its own, so its action version is the action contract's and the reference is the key alone.
test("FI-1 RAC-482 rule references keep their owner and key without a full definition", () => {
  const reference = ruleFunctionReference({ function_key: "next_step_v7" });
  assert.deepEqual(reference, { capability_id: "functions.rule.next_step_v7", version: 1, provider_id: "system.functions" });
  assert.equal(ruleFunctionKey(reference), "next_step_v7");
});

function fixtureProvider(choice: string | null): TypeSafeProvider {
  return {
    async evaluate(_apiKey, record) {
      return {
        primitive: record.primitive,
        choice: record.primitive === "choice" ? choice : null,
        noul: null,
        score: null,
        legend: null,
        probabilities: choice ? { [choice]: 1 } : {},
        confidence: 1,
        model: "jev-1.13.0",
      };
    },
  };
}

async function withHome<T>(run: (home: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "molis-work-functions-system-"));
  try {
    return await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

async function publishChoice(
  home: string,
  input: { name: string; function_key: string; keys: readonly string[]; provider?: TypeSafeProvider },
) {
  const service = createFunctionsService({
    home,
    credential: () => null,
    env: { TYPESAFE_API_KEY: "sk-test" },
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
      [HOME_CONTINUE_OPTION_ID, INBOX_DONE_OPTION_ID],
      [HOME_CONTINUE_OPTION_ID, INBOX_DONE_OPTION_ID],
      HOME_CONTINUE_OPTION_ID,
    ),
    [HOME_CONTINUE_OPTION_ID],
  );
  assert.deepEqual(
    filterSuggestedOptionIds(
      [HOME_CONTINUE_OPTION_ID],
      [HOME_CONTINUE_OPTION_ID],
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

test("historical judgments retain original object, project and scene scope", async () => {
  await withHome(async home => {
    const functions = createFunctionsService({ home, credential: () => null });
    try {
      const write = (scene: string, project: string, result: string) => functions.recordSceneJudgment({ function_key: "old-rule",
        subject: { kind: "inbox_entry", id: "same-object", project_id: project }, scene_id: scene, outcome: "ok", suggested_behavior_ids: [result], error_code: null });
      const inbox = write(INBOX_NEXT_SCENE_ID, "first", INBOX_DONE_OPTION_ID);
      const home = write(HOME_DOCK_SCENE_ID, "first", HOME_CONTINUE_OPTION_ID);
      const foreign = write(INBOX_NEXT_SCENE_ID, "other", INBOX_DISMISS_OPTION_ID);
      assert.deepEqual(functions.latestJudgment("inbox_entry", "same-object", "first", INBOX_NEXT_SCENE_ID), inbox);
      assert.deepEqual(functions.latestJudgment("inbox_entry", "same-object", "first", HOME_DOCK_SCENE_ID), home);
      assert.deepEqual(functions.latestJudgment("inbox_entry", "same-object", "other", INBOX_NEXT_SCENE_ID), foreign);
      assert.deepEqual(functions.latestSceneJudgments("first", INBOX_NEXT_SCENE_ID, null), [inbox]);
    } finally { functions.close(); }
  });
});

test("system module offers a saved rule from the existing rule store, tried or not", async () => {
  await withHome(async (home) => {
    const service = createFunctionsService({
      home,
      credential: () => null,
      env: { TYPESAFE_API_KEY: "sk-test" },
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

const catalogAction = (id: string, version = 1, provider = "example.notes"): ActionView => ({
  capability_id: id, version, operation: "query", provider: { provider_id: provider, kind: "system", title: "Notes" }, availability: { available: true },
  action: { title: "Read note", description: "Read original note", kind: "query", effect: "read", scope: "home", audiences: ["agent", "user"],
    permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" } },
});

test("authoring derives exact Agent capabilities from the supplied directory without static aliases or guessed scenes", () => {
  const first = catalogAction("unknown.notes");
  const second = catalogAction("unknown.notes", 2);
  const unavailable = { ...catalogAction("unknown.write"), availability: { available: false as const, code: "notes.offline", reason: "Offline" } };
  const userOnly = { ...catalogAction("private.user"), action: { ...first.action, audiences: ["user" as const] } };
  const catalog = liveHostJudgmentRuleAuthoringCatalog([first, second, unavailable, userOnly]);
  assert.deepEqual(catalog.destinations.map(row => row.destination_id), ["agent.mcp"]);
  assert.equal(catalog.options.length, 3);
  assert.deepEqual(catalog.options.map(row => row.action_ref), [first, second, unavailable].map(row => ({ capability_id: row.capability_id, version: row.version, provider_id: row.provider.provider_id })));
  assert.equal(new Set(catalog.options.map(row => row.option_id)).size, 3);
  assert.equal(catalog.options[2]?.availability?.available, false);
  assert.deepEqual(liveHostJudgmentRuleAuthoringCatalog().options, [], "an empty directory cannot expose builtins or legacy aliases");
  assert.equal(liveHostJudgmentRuleAuthoringCatalog([catalogAction("unknown.notes", 1, "replacement")]).options[0]?.option_id === catalog.options[0]?.option_id, false);
});

test("authoring names the owning plugin by its plugin id, never by the installation that registered it", () => {
  // A plugin that is not bundled registers under `plugin-install-<hash>`; `plugin_id` is what says which plugin that is.
  const notes: ActionProvider = { provider_id: "plugin-install-abc", plugin_id: "36c0caec-8f06-4e7a-b6a8-e3842d06334e", kind: "plugin", title: "Notes" };
  const consumer: ActionProvider = { provider_id: "plugin-install-def", plugin_id: "79358437-bd71-4e35-985d-61ec223aee98", kind: "plugin", title: "Consumer" };
  const host: ActionProvider = { provider_id: "home-host", kind: "system", title: "Home" };
  const read: ActionView = { ...catalogAction("notes.read"), provider: notes };
  const finishAction = { ...read.action, kind: "operation" as const, effect: "local_write" as const, audiences: ["user" as const], subject_kinds: ["note"] };
  const finish: ActionView = { ...read, capability_id: "notes.finish", operation: "command", action: finishAction };
  const offerDefinition = defineSubjectOffersAction("notes.offers", 1, ["note"], "Offer next steps", [],
    [{ offer_id: "notes.finish", title: "Finish note", action: { capability_id: "notes.finish", version: 1 } }]);
  const offers: ActionView = { capability_id: offerDefinition.capability_id, version: offerDefinition.version, operation: "query", provider: notes,
    availability: { available: true }, action: { ...offerDefinition.action, audiences: ["user"] } };
  const system: ActionView = catalogAction("system.read", 1, "system-host");
  const scene = (provider: ActionProvider, definition: Partial<ActionSceneView["definition"]>): ActionSceneView => ({
    configuration_availability: { available: true }, availability: { available: true }, compatible: true, provider,
    definition: { scene_id: "example.scene", version: 1, title: "Scene", description: "Picks a next step", trigger: "when it fires", scope: "project", subject_kinds: ["note"],
      permissions: [], input_schema: { type: "object" }, result_schema: { type: "object" }, result_type: "molis.behavior-recommendation.v1", ...definition },
  });
  const offered = scene(host, { scene_id: "example.offered", recommendation_source: "subject-offers" });
  const finite = scene(consumer, { scene_id: "example.finite", result_schema: { type: "object", properties: { suggested_behavior_ids: { type: "array", items: { enum: ["example.one"] } } } } });
  const catalog = liveHostJudgmentRuleAuthoringCatalog([read, finish, offers, system], [offered, finite]);
  const option = (match: (row: (typeof catalog.options)[number]) => boolean) => catalog.options.find(match)!;

  const agentRead = option(row => row.action_ref?.capability_id === "notes.read");
  assert.equal(agentRead.plugin_id, "36c0caec-8f06-4e7a-b6a8-e3842d06334e", "an Agent action names its plugin, not the installation behind plugin-install-abc");
  assert.equal(agentRead.action_ref?.provider_id, "plugin-install-abc", "the pinned action reference keeps the registration it will be invoked on");
  assert.equal(option(row => row.action_ref?.capability_id === "system.read").plugin_id, "system-host", "a provider without a plugin id is named by its provider id");

  const offer = option(row => row.destination_id === "example.offered");
  assert.equal(offer.title, "Finish note");
  assert.equal(offer.plugin_id, "36c0caec-8f06-4e7a-b6a8-e3842d06334e", "a subject offer names the plugin that offers it, not the scene's provider or the installation");
  assert.equal(offer.provider_id, "home-host", "the scene's provider id still says who owns the consumer scene");
  assert.equal(offer.effect, "local_write");

  const fixed = option(row => row.option_id === "example.one");
  assert.equal(fixed.plugin_id, "79358437-bd71-4e35-985d-61ec223aee98", "a scene's finite recommendation names the consuming plugin");
  assert.equal(fixed.provider_id, "plugin-install-def", "the scene registration stays in provider_id");
  assert.ok(catalog.options.every(row => !/^plugin-install-/.test(row.plugin_id)), "no installation id is presented as a plugin id");
});

/** A Home whose project has opened, so the shipped scenes have registered and written the rules they declare (RAC-484). */
async function openHomeWithRules(t: TestContext) {
  const home = await openTestHome(t, { host: { functions: { env: {}, credential: () => null } } });
  const project = await home.createProject("规则", ["feed", "inbox"]);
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

test("built-in function keys exist in the Module store once the scenes that declare them have registered", async (t) => {
  const home = await openHomeWithRules(t);
  const functions = createFunctionsService({ home, credential: () => null });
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

test("the built-in Home rule is seeded for the Home scene and Inbox entries", async (t) => {
  const home = await openHomeWithRules(t);
  const functions = createFunctionsService({ home, credential: () => null });
  try {
    assert.equal(functions.getByKey(SYSTEM_HOME_DOCK_FUNCTION_KEY)?.scene_id, HOME_DOCK_SCENE_ID);
    assert.deepEqual(functions.getByKey(SYSTEM_HOME_DOCK_FUNCTION_KEY)?.subject_kinds, ["inbox_entry"]);
  } finally {
    functions.close();
  }
});

test("a judgment's choice follows the rule's scene map", () => {
  assert.equal(mapJudgmentChoice({
    primitive: "choice",
    criteria: [
      { key: "urgent", description: "急" },
      { key: "later", description: "不急" },
    ],
    scene_map: { urgent: INBOX_DONE_OPTION_ID, later: INBOX_DISMISS_OPTION_ID },
  }, { choice: "urgent" }), INBOX_DONE_OPTION_ID);
  assert.equal(mapJudgmentChoice({
    primitive: "noul",
    criteria: { true_description: "够", false_description: "不够" },
    scene_map: { true: INBOX_DONE_OPTION_ID, false: INBOX_DISMISS_OPTION_ID },
  }, { noul: 0.8 }), INBOX_DONE_OPTION_ID);
});

test("agent.mcp functions are plain judgments, never a site scene's recommendation", async () => {
  await withHome(async (home) => {
    const service = createFunctionsService({
      home,
      credential: () => null,
      env: { TYPESAFE_API_KEY: "sk-test" },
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
        scene_id: "agent.mcp",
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

test("Agent suggestions respect subject contracts and exclude other scenes", () => {
  const generic = catalogAction("generic.read");
  const note = { ...catalogAction("note.read"), action: { ...generic.action, subject_kinds: ["note"] } };
  const feed = { ...catalogAction("feed.read"), action: { ...generic.action, subject_kinds: ["feed_item"] } };
  const base = liveHostJudgmentRuleAuthoringCatalog([generic, note, feed]);
  const catalog = { ...base, options: [...base.options, { ...base.options[0]!, option_id: "other-scene-symbol", destination_id: "other.scene", action_ref: undefined }] };
  // The page filters these rows by the chosen subject kinds (tests/functions-plugin.test.ts runs that rule); the catalog carries each
  // suggestion with its own subject kinds, hangs only Agent capabilities under agent.mcp, and keeps another scene's symbol out.
  const agent = catalog.options.filter(row => row.destination_id === "agent.mcp");
  assert.deepEqual(agent.map(row => [row.action_ref?.capability_id, row.subject_kinds]), [["generic.read", []], ["note.read", ["note"]], ["feed.read", ["feed_item"]]]);
  assert.deepEqual(catalog.destinations.find(row => row.destination_id === "agent.mcp")?.option_ids, agent.map(row => row.option_id));
  assert.equal(catalog.options.find(row => row.option_id === "other-scene-symbol")?.destination_id, "other.scene");
  assert.ok(!agent.some(row => row.option_id === "other-scene-symbol"));
  assert.deepEqual(catalog.options.filter(row => !row.destination_id), [], "no scene-less suggestion exists to offer without a destination");
  assert.equal(catalog.destinations.some(row => row.destination_id === "unregistered.scene"), false);
});

test("Feed and Inbox declare scenes without naming the Functions plugin implementation", () => {
  assert.equal(feedManifest.action_scenes?.[0]?.scene_id, FEED_CAPTURE_SCENE_ID);
  assert.ok(!feedManifest.requires?.some((row) => row.capability_id === "functions.evaluate"));
  // Saving, promoting and ignoring are real registered actions offered for a Feed item, not a separate behavior list.
  const offered = feedManifest.actions?.find((row) => row.capability_id === "feed.items.offers")?.action.subject_offer_choices ?? [];
  for (const [offer, capability] of [["feed.save", "feed.items.disposition"], ["feed.promote", "feed.items.promote"], ["feed.archive", "feed.items.disposition"]]) {
    assert.equal(offered.find((row) => row.offer_id === offer)?.action.capability_id, capability);
    assert.ok(feedManifest.actions?.some((row) => row.capability_id === capability));
  }
  assert.equal(inboxManifest.action_scenes?.[0]?.scene_id, "inbox.next");
  assert.equal(inboxManifest.plugin_uuid.includes("functions"), false);
});

test("Feed, Inbox and home do not import the Functions plugin implementation", async () => {
  const files = [
    "plugins/native/feed/src/application.ts",
    "plugins/native/feed/src/application-ports.ts",
    "plugins/native/feed/src/manifest.ts",
    "plugins/native/feed/src/ui.ts",
    "plugins/native/feed/src/out-rule-route-handlers.ts",
    "plugins/native/inbox/src/manifest.ts",
    "plugins/native/inbox/src/projection.ts",
    "plugins/native/inbox/src/ui.ts",
    "plugins/native/inbox/src/route-handlers.ts",
    "plugins/native/inbox/src/routes.ts",
    "plugins/native/inbox/src/actions.ts",
    "plugins/native/feed/src/query-actions.ts",
    "plugins/native/feed/src/stage-ui.ts",
    "apps/workbench/src/stage-renderers.ts",
    "apps/workbench/src/declared-stages.ts",
    "apps/workbench/src/browser/project-home.ts",
    "apps/workbench/src/browser/project-home-render.ts",
    "plugins/native/inbox/src/browser/client.ts",
    "plugins/native/feed/src/browser/factory.ts",
    "plugins/native/feed/src/browser/sources.ts",
    "plugins/native/feed/src/browser/stage.ts",
    "apps/workbench/src/scripts/client/events-primary.ts",
    "apps/local-host/src/home-dock-http.ts",
    "apps/local-host/src/plugin-stage-fragment-http.ts",
    "apps/local-host/src/web-view.ts",
  ];
  for (const relative of files) {
    const source = await readFile(join(ROOT, "..", relative), "utf8");
    assert.equal(
      source.includes("@molis-ai/molis-work-plugin-functions"),
      false,
      relative,
    );
  }
  const webView = await readFile(join(ROOT, "..", "apps/local-host/src/web-view.ts"), "utf8");
  assert.doesNotMatch(webView, /latestJudgment\(/, "page composition must not bypass the registered consumer's current binding query");
  assert.doesNotMatch(webView, /home_dock_suggested_behavior_ids/);
});

test("home dock HTTP binds a published function at the scene without executing writes", async (t) => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "molis-work-home-dock-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  const created = await catalog.createProject({ display_name: "卡底绑定", actor_id: "test" });
  // The Home dock's choices are the Inbox's options: they exist while the project has the Inbox (FI-6: a Runtime plugin of the project, not always there).
  for (const plugin_id of ["feed", "inbox"]) catalog.addProjectPlugin({ project_id: created.project_id, plugin_id, actor_id: "test" });
  const project = catalog.getProject(created.project_id);
  const token = "home-dock-test-token-0123456789012345";
  catalog.close();
  // The person turned these plugins on (batch 113 P3): what they use of the person's accounts (Inbox's connections:use) is agreed as that
  // enable records it, which writing the catalog directly does not, or the plugin does not start.
  await recordShippedEnabledConsentAtHome(homeDirectory, created.project_id, ["feed", "inbox"]);
  const localHost = new MolisWorkLocalHost({ homeDirectory, functions: { env: { TYPESAFE_API_KEY: "fixture-only" } } });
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
    "Inbox scene result symbols are not canonical declared Home offer references");

  const page = await (await webFetch(`${origin}${prefix}/`)).text();
  assert.doesNotMatch(page, /"function_scenes"/);
  assert.doesNotMatch(page, /"inbox_judgment"/, "QEA-94 Goals bootstrap does not carry an unused Inbox summary");
  assert.doesNotMatch(page, /"home_dock_functions"/);
  const homeClient = (await Promise.all(["project-home", "project-home-render"].map(part => readFile(join(ROOT, "..", `apps/workbench/src/browser/${part}.ts`), "utf8")))).join("\n");
  const functionsClient = (await Promise.all(["client", "client-render", "client-records", "client-events"].map(part => readFile(join(ROOT, "..", `apps/workbench/src/judgment-rules/${part}.ts`), "utf8")))).join("\n");
  assert.doesNotMatch(homeClient, /data-home-dock-judgment/);
  assert.doesNotMatch(functionsClient, /\/api\/home\/dock-judgment|\/api\/inbox\/judgment/, "the generic editor must not keep native scene dispatch branches");
  const now = new Date();
  const eventResult = await localHost.actionClient(molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path })).invoke(
    { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: LOCAL_OWNER_PERMISSIONS },
    { capability_id: "home.events.read", version: 1 }, {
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
  const error = functionsErrors.invalid("x");
  assert.deepEqual([error.code, error.kind], ["functions.invalid", "invalid"]);
});


test("all builtin action declarations feed the Agent palette without maintaining a second tool list", async () => {
  const { BUILTIN_PLUGIN_CATALOG } = await import("@molis-ai/molis-work-app-workbench");
  const directory = BUILTIN_PLUGIN_CATALOG.flatMap(entry => (entry.manifest.actions ?? []).map(definition => ({ ...definition,
    provider: { provider_id: entry.manifest.plugin_uuid, title: entry.manifest.name, kind: "plugin" as const }, availability: { available: true as const },
  })));
  const actual = liveHostJudgmentRuleAuthoringCatalog(directory);
  const expected = directory.filter(row => row.action.audiences.some(audience => audience === "agent" || audience === "mcp"));
  assert.ok(expected.length > 0);
  assert.equal(actual.options.length, expected.length);
  for (const action of expected) assert.ok(actual.options.some(row => row.action_ref?.capability_id === action.capability_id
    && row.action_ref.version === action.version && row.action_ref.provider_id === action.provider.provider_id), action.capability_id);
});
