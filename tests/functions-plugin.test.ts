import { ActionService } from "@molis-ai/molis-work-kernel";
import { ActionError, bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { functionsActionProvider } from "@molis-ai/molis-work-module-judgment-rules";
import { functionsConnectionStatus, openFunctionsService } from "../apps/local-host/dist/judgment-rules-host.js";
import { MolisWorkLocalHost, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";

function registeredFunctionActions(service: import("@molis-ai/molis-work-module-judgment-rules").FunctionsService) {
  const actions = new ActionService();
  actions.registerProvider(functionsActionProvider({ read: run => run(service), run: run => run(service), credentialAvailable: () => true, holdEdit: () => () => true }));
  return bindActionClient(actions, () => ({ actor_id: "test", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["functions:invoke", "functions:manage"] }));
}
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pageText } from "./fixtures/page-text.js";
import { INTERACTION_TEXTURE_STYLES } from "@molis-ai/molis-work-design-system";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { renderMolisWorkSettings } from "./workbench-renderer-fixture.js";
import { renderSettingsDirectorySection } from "../apps/workbench/dist/settings-directory.js";
import { choiceCriteriaFollowContext, HOME_DOCK_SCENE_ID, SYSTEM_HOME_DOCK_FUNCTION_KEY, type JudgmentRuleAuthoringCatalog, type TypeSafeEvaluateResult } from "@molis-ai/molis-work-contracts/modules/functions";
import { INBOX_DISMISS_OPTION_ID, INBOX_DONE_OPTION_ID, INBOX_NEXT_SCENE_ID } from "@molis-ai/molis-work-plugin-inbox";
import {
  functionsErrors,
  createFunctionsService,
  functionsActions,
  hashChoiceConfig,
  hashFunctionConfig,
  readAnswer,
  type TypeSafeProvider,
} from "@molis-ai/molis-work-module-judgment-rules";
import { FunctionsHttpRouteTable } from "../apps/local-host/dist/judgment-rules-http/routes.js";
import { createFunctionsRouteHandlers } from "../apps/local-host/dist/judgment-rules-http/route-handlers.js";
import { FUNCTIONS_CLIENT_FACTORY_SCRIPT } from "../apps/workbench/dist/judgment-rules/client.js";
import { renderFunctionsWorkbench } from "../apps/workbench/dist/judgment-rules/ui.js";
import { renderFunctionsSettings } from "../apps/workbench/dist/judgment-rules/settings-ui.js";

const primitives = {
  escape: (value: unknown) => String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;"),
  text: (value: string) => value,
};

function fixtureProvider(result: { choice?: string | null; noul?: number; score?: number } = { choice: "yes" }, calls: { count: number } = { count: 0 }): TypeSafeProvider {
  return {
    async evaluate(_apiKey, record): Promise<TypeSafeEvaluateResult> {
      calls.count += 1;
      if (record.primitive === "noul") {
        return {
          primitive: "noul",
          choice: null,
          noul: result.noul ?? 0.82,
          score: null,
          legend: null,
          probabilities: {},
          confidence: null,
          model: "jev-1.13.0",
        };
      }
      if (record.primitive === "score") {
        return {
          primitive: "score",
          choice: null,
          noul: null,
          score: result.score ?? 1,
          legend: [...record.criteria] as string[],
          probabilities: { "0": 0.2, "1": 0.8 },
          confidence: 0.7,
          model: "jev-1.13.0",
        };
      }
      return {
        primitive: "choice",
        choice: result.choice === undefined ? "yes" : result.choice,
        noul: null,
        score: null,
        legend: null,
        probabilities: { yes: 0.9, no: 0.1 },
        confidence: 0.8,
        model: "jev-1.13.0",
      };
    },
  };
}

async function withHome<T>(run: (home: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "molis-work-functions-"));
  try {
    return await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

// RAC-2844 / RA4-02: exercise the existing judgment lifecycle through the renamed implementation and HTTP modules.
test("config hash ignores criteria order and changes when instructions change", () => {
  const left = hashChoiceConfig({
    instructions: "Route this.",
    criteria: [{ key: "billing", description: "money" }, { key: "other", description: "else" }],
  });
  const right = hashChoiceConfig({
    instructions: "Route this.",
    criteria: [{ key: "other", description: "else" }, { key: "billing", description: "money" }],
  });
  assert.equal(left, right);
  assert.notEqual(left, hashChoiceConfig({
    instructions: "Route that.",
    criteria: [{ key: "billing", description: "money" }, { key: "other", description: "else" }],
  }));
});

test("D-16 a Choice can be saved with empty instructions, and each later save is the rule in effect, with or without a trial", async () => {
  await withHome(async (home) => {
    const functions = createFunctionsService({ home, credential: () => "sk-test", provider: fixtureProvider({ choice: "billing" }) });
    const created = functions.createChoice({ name: "账单分流" });
    assert.equal(created.instructions, "");
    assert.equal(created.scene_id, null);
    assert.deepEqual({ ...created.scene_map }, {});
    assert.match(created.function_key, /^fn_|[a-z]/);
    const updated = functions.update(created.id, {
      instructions: "这是账单吗？",
      criteria: [
        { key: "billing", description: "钱、发票、退款" },
        { key: "other", description: "其他" },
      ],
      scene_id: "agent.mcp",
      subject_kinds: ["mcp_invoke"],
    });
    assert.equal(updated.instructions, "这是账单吗？");
    assert.equal(updated.scene_id, "agent.mcp");
    assert.deepEqual([...updated.subject_kinds], ["mcp_invoke"]);
    assert.equal(updated.last_preview, null);
    assert.deepEqual(functions.get(created.id), updated, "an untried rule reads back as saved");
    const previewed = await functions.preview(created.id, "请退款");
    assert.equal(previewed.last_preview?.choice, "billing");
    const renamed = functions.update(previewed.id, { name: "改名" });
    assert.equal(renamed.name, "改名");
    assert.equal(renamed.last_preview?.choice, "billing", "a rename keeps the trial of what the rule decides");
    functions.close();
    const reopenedService = createFunctionsService({ home, credential: () => null });
    try {
      const reopened = reopenedService.get(created.id);
      assert.deepEqual(reopened, renamed);
      assert.equal(reopened.function_key, updated.function_key);
    } finally {
      reopenedService.close();
    }
  });
});

test("custom Choice options survive an Inbox destination and bind through a scene map", async () => {
  await withHome(async (home) => {
    const functions = createFunctionsService({ home, credential: () => null });
    const created = functions.createChoice({ name: "急不急" });
    const drafted = functions.update(created.id, {
      instructions: "这封邮件急吗？",
      criteria: [
        { key: "urgent", description: "急" },
        { key: "later", description: "不急" },
      ],
      subject_kinds: ["inbox_entry"],
    });
    const hash = drafted.config_hash;
    const mapped = functions.update(created.id, {
      scene_id: INBOX_NEXT_SCENE_ID,
      scene_map: {
        urgent: INBOX_DONE_OPTION_ID,
        later: INBOX_DISMISS_OPTION_ID,
      },
    });
    assert.equal(mapped.scene_id, INBOX_NEXT_SCENE_ID);
    assert.equal(mapped.config_hash, hash);
    assert.deepEqual(mapped.criteria, drafted.criteria);
    assert.deepEqual({ ...mapped.scene_map }, {
      urgent: INBOX_DONE_OPTION_ID,
      later: INBOX_DISMISS_OPTION_ID,
    });
    const noul = functions.create({ primitive: "noul", name: "材料够不够" });
    assert.equal(noul.scene_id, null);
    const noulMapped = functions.update(noul.id, {
      scene_id: INBOX_NEXT_SCENE_ID,
      scene_map: { true: INBOX_DONE_OPTION_ID, false: INBOX_DISMISS_OPTION_ID },
    });
    assert.equal(noulMapped.scene_id, INBOX_NEXT_SCENE_ID);
    const score = functions.create({ primitive: "score", name: "相关程度" });
    assert.throws(() => functions.update(score.id, { scene_id: INBOX_NEXT_SCENE_ID }), (error: unknown) => (
      error instanceof ActionError && error.code === "functions.invalid"
    ));
    functions.close();
  });
});

test("preview uses the injected provider once, stores last_preview, and does not retry", async () => {
  await withHome(async (home) => {
    const calls = { count: 0 };
    const credential = () => "sk-test";
    const service = createFunctionsService({
      home,
      credential,
      provider: fixtureProvider({ choice: "yes" }, calls),
    });
    try {
      const created = service.createChoice({ name: "urgent" });
      service.update(created.id, {
        instructions: "急吗？",
        criteria: [
          { key: "yes", description: "急" },
          { key: "no", description: "不急" },
        ],
      });
      const previewed = await service.preview(created.id, "三天没人回");
      assert.equal(calls.count, 1);
      assert.equal(previewed.last_preview?.outcome, "ok");
      assert.equal(previewed.last_preview?.choice, "yes");
      assert.equal(previewed.last_preview?.input, "三天没人回");
      assert.deepEqual(service.get(created.id), previewed);
    } finally {
      service.close();
    }
  });
});

test("preview without a key is a configured-state, not a TypeSafe call", async () => {
  await withHome(async (home) => {
    const calls = { count: 0 };
    const service = createFunctionsService({
      home,
      credential: () => null,
      provider: fixtureProvider({ choice: "yes" }, calls),
    });
    const created = service.createChoice({ name: "urgent" });
    service.update(created.id, {
      instructions: "急吗？",
      criteria: [{ key: "yes", description: "急" }, { key: "no", description: "不急" }],
    });
    await assert.rejects(() => service.preview(created.id, "hello"), (error: unknown) => (
      error instanceof ActionError && error.code === "functions.provider_not_configured"
    ));
    assert.equal(calls.count, 0);
  });
});

test("changing instructions invalidates the previous preview", async () => {
  await withHome(async (home) => {
    const credential = () => "sk-test";
    const service = createFunctionsService({
      home,
      credential,
      provider: fixtureProvider(),
    });
    const created = service.createChoice({ name: "route" });
    service.update(created.id, {
      instructions: "第一版",
      criteria: [{ key: "yes", description: "是" }, { key: "no", description: "否" }],
    });
    await service.preview(created.id, "input");
    const changed = service.update(created.id, { instructions: "第二版" });
    assert.equal(changed.last_preview, null);
    assert.deepEqual(service.get(created.id), changed, "the changed rule is in effect untried");
  });
});

test("TypeSafe uses the saved binding for every profile and the environment only for an unconfigured development or test Home", async () => {
  for (const profile of ["dev", "test", "release"]) await withHome(async home => {
    const env = { MOLIS_WORK_RELEASE_PROFILE: profile, TYPESAFE_API_KEY: "fixture-env-key" };
    const used: string[] = [];
    const fixture = fixtureProvider();
    const provider: TypeSafeProvider = { evaluate(key, ...args) { used.push(key); return fixture.evaluate(key, ...args); } };
    const { service, close } = openFunctionsService(home, { env, provider });
    try {
      const rule = service.createChoice({ name: "Route" });
      service.update(rule.id, { instructions: "Choose", criteria: [{ key: "yes", description: "Yes" }, { key: "no", description: "No" }] });
      const preview = () => service.preview(rule.id, "input");
      const status = () => functionsConnectionStatus(home, { env });
      if (profile === "release") {
        assert.deepEqual(status(), { has_credential: false, source: "none" });
        await assert.rejects(preview, { code: "functions.provider_not_configured" });
        assert.deepEqual(used, []);
      } else {
        assert.deepEqual(status(), { has_credential: true, source: "env" });
        await preview();
        assert.deepEqual(used, [env.TYPESAFE_API_KEY]);
      }
      const savedKey = "fixture-bound-key";
      const connection = withConnectorConnections(home, store => {
        const account = store.createToken({ serviceId: "model-api", displayName: "My judgments", token: savedKey });
        store.bind({ scopeId: "home", pluginId: "functions", slotId: "typesafe", serviceId: "model-api", connectionId: account.connection_id });
        return account;
      });
      used.length = 0;
      assert.deepEqual(status(), { has_credential: true, source: "ui" });
      await preview();
      withConnectorConnections(home, store => store.setEnabled(connection.connection_id, false));
      assert.deepEqual(status(), { has_credential: false, source: "none" });
      await assert.rejects(preview, { code: "functions.provider_not_configured" });
      assert.deepEqual(used, [savedKey]);
    } finally { close(); }
  });
});

test("route table lists, saves, previews, and maps missing functions to 404", async () => {
  await withHome(async (home) => {
    const service = createFunctionsService({
      home,
      credential: () => "sk-test",
      provider: fixtureProvider({ choice: null }),
    });
    const routes = new FunctionsHttpRouteTable(createFunctionsRouteHandlers({ actions: registeredFunctionActions(service) }));
    const created = await routes.handle({ method: "POST", pathname: "/api/functions", query: new URLSearchParams(), body: { name: "复核" } });
    assert.equal(created?.status, 200);
    const { id } = (created?.body as { function: { id: string } }).function;
    const saved = await routes.handle({
      method: "POST",
      pathname: `/api/functions/${id}`,
      query: new URLSearchParams(),
      body: {
        instructions: "要不要人看？",
        criteria: [{ key: "yes", description: "要" }, { key: "no", description: "不要" }],
      },
    });
    const preview = await routes.handle({
      method: "POST",
      pathname: `/api/functions/${id}/preview`,
      query: new URLSearchParams(),
      body: { input: "unclear" },
    });
    assert.equal(saved?.status, 200);
    assert.equal((preview?.body as { function: { last_preview: { outcome: string } } }).function.last_preview.outcome, "needs_review");
    assert.equal(await routes.handle({ method: "POST", pathname: `/api/functions/${id}/publish`, query: new URLSearchParams(), body: {} }), null, "there is no publish step");
    const missing = actionErrorResponse(functionsErrors.not_found("函数不存在"));
    assert.equal(missing.status, 404);

  });
});

test("TypeSafe choice answers with a null pick are needs_review, not a thrown error", () => {
  const result = readAnswer({
    model: "jev-1.13.0",
    answers: { ticket_route: { type: "choice", choice: null, probabilities: { a: 0.5, b: 0.5 } } },
  }, { primitive: "choice", function_key: "ticket_route", criteria: [{ key: "a", description: "A" }, { key: "b", description: "B" }] });
  assert.equal(result.choice, null);
  assert.equal(result.model, "jev-1.13.0");
});

test("choice options follow destination context unless keys are custom", () => {
  assert.equal(choiceCriteriaFollowContext([], ["inbox.done"]), true);
  assert.equal(choiceCriteriaFollowContext(["yes", "no"], ["inbox.done", "inbox.dismiss"]), true);
  assert.equal(choiceCriteriaFollowContext(["inbox.done", "inbox.dismiss"], ["inbox.done", "inbox.dismiss"]), true);
  assert.equal(choiceCriteriaFollowContext(["urgent", "later"], ["inbox.done", "inbox.dismiss"]), false);
  assert.equal(choiceCriteriaFollowContext(["inbox.done", "later"], ["inbox.done", "inbox.dismiss"]), false);
});

// The rule that decides which suggestions the page offers lives in the page script alone (it was once also a function in the contracts
// that nothing but tests called). This runs the real script text in Node, not a pattern match, and needs no browser.
test("the rules page suggests options by the real page rule: destination, version and subject kind", () => {
  const from = "const matchesScene = ", to = "const defaultChoiceRows = ";
  const script = FUNCTIONS_CLIENT_FACTORY_SCRIPT;
  assert.equal(script.split(from).length, 2, "start anchor appears exactly once");
  assert.equal(script.split(to).length, 2, "end anchor appears exactly once");
  const rule = script.slice(script.indexOf(from), script.indexOf(to));
  const build = (selected: Record<string, unknown> | undefined, catalog: JudgmentRuleAuthoringCatalog) => new Function("globalThis", "L", "cat", "sel", "destKey",
    rule + "\nreturn { suggestedOptions: hints, destOf };")({ t: { text: pageText("zh") } }, (value: string) => value, catalog, selected, () => selected?.scene_id ?? "") as {
    suggestedOptions: (destinationId: string, kinds: string[]) => { option_id: string; title: string; action_ref?: { capability_id: string } }[];
    destOf: (id: string) => { option_ids: string[] } | null;
  };
  const option = (option_id: string, title: string, extra: Record<string, unknown>) => ({ option_id, title, effect: "read" as const, source: "plugin" as const,
    plugin_id: "884fd18d-8ea6-41e0-a481-49b57b410149", plugin_title: "Review", subject_kinds: [] as string[], clickable: true, ...extra });
  const scene = (scene_version: number) => ({ destination_id: "884fd18d-8ea6-41e0-a481-49b57b410149", scene_version, provider_id: "884fd18d-8ea6-41e0-a481-49b57b410149", kind: "event" as const, title: "Review", when: "Note submitted",
    configure_at: "", effect: "", subject_kinds: ["note"], option_ids: ["ack", "later"] });
  const catalog: JudgmentRuleAuthoringCatalog = {
    subjects: [],
    destinations: [scene(1), scene(2), { destination_id: "agent.mcp", kind: "mcp", title: "Agent", when: "", configure_at: "", effect: "", subject_kinds: [], option_ids: ["a.generic", "a.note", "a.feed"] }],
    options: [
      option("ack", "ack", { destination_id: "884fd18d-8ea6-41e0-a481-49b57b410149", scene_version: 1, provider_id: "884fd18d-8ea6-41e0-a481-49b57b410149", subject_kinds: ["note"] }),
      option("later", "later", { destination_id: "884fd18d-8ea6-41e0-a481-49b57b410149", scene_version: 1, provider_id: "884fd18d-8ea6-41e0-a481-49b57b410149", subject_kinds: ["note"] }),
      option("ack", "Version two approval", { destination_id: "884fd18d-8ea6-41e0-a481-49b57b410149", scene_version: 2, provider_id: "884fd18d-8ea6-41e0-a481-49b57b410149", subject_kinds: ["note"] }),
      option("later", "Version two deferral", { destination_id: "884fd18d-8ea6-41e0-a481-49b57b410149", scene_version: 2, provider_id: "884fd18d-8ea6-41e0-a481-49b57b410149", subject_kinds: ["note"] }),
      option("a.generic", "Generic", { destination_id: "agent.mcp", action_ref: { capability_id: "generic.read" } }),
      option("a.note", "Note", { destination_id: "agent.mcp", subject_kinds: ["note"], action_ref: { capability_id: "note.read" } }),
      option("a.feed", "Feed", { destination_id: "agent.mcp", subject_kinds: ["feed_item"], action_ref: { capability_id: "feed.read" } }),
      option("other-scene-symbol", "Other scene", { destination_id: "other.scene" }),
    ],
  };
  // Chosen by id alone, with two versions registered: the page does not guess, it offers nothing.
  const unpinned = build(undefined, catalog);
  assert.deepEqual(unpinned.suggestedOptions("884fd18d-8ea6-41e0-a481-49b57b410149", ["note"]), []);
  assert.deepEqual(unpinned.destOf("884fd18d-8ea6-41e0-a481-49b57b410149")?.option_ids, []);
  // Pinned to version 2 and its provider: that version's own labels, in the destination's order.
  const pinned = build({ scene_id: "884fd18d-8ea6-41e0-a481-49b57b410149", scene_version: 2, scene_provider_id: "884fd18d-8ea6-41e0-a481-49b57b410149" }, catalog);
  assert.equal(pinned.suggestedOptions("884fd18d-8ea6-41e0-a481-49b57b410149", ["note"])[0]?.title, "Version two approval");
  assert.deepEqual(pinned.suggestedOptions("884fd18d-8ea6-41e0-a481-49b57b410149", ["note"]).map(row => row.title), ["Version two approval", "Version two deferral"]);
  // Agent: filtered by subject kind, never another scene's symbol, everything when no kind is chosen.
  assert.deepEqual(unpinned.suggestedOptions("agent.mcp", ["note"]).map(row => row.action_ref?.capability_id), ["generic.read", "note.read"]);
  assert.equal(unpinned.suggestedOptions("agent.mcp", []).length, 3);
  // No destination: nothing to suggest without one; unregistered destination: nothing either.
  assert.deepEqual(unpinned.suggestedOptions("", ["note"]), []);
  assert.deepEqual(unpinned.suggestedOptions("unregistered.scene", []), []);
});

test("Functions client clears leftover preview text when switching records and hides Noul section chrome", () => {
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /const switching = sel\?\.id !== rec\.id/);
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /\/api\/functions\/catalog/);
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /data-functions-destination/);
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /data-functions-source/);
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /agent\.mcp/);
  // The preview box ([data-functions-preview-input]) is sampleText in the client.
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /if \(switching\) sampleText\.value = rec\.last_preview\?\.input \|\| ""/);
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /criteriaHead\.hidden = kind === "noul"/);
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /const addChoice = \(key, description\) =>/); // the choice rows (shortened from addChoiceRow, fa63ade24)
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /scene_map/);
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /data-functions-map/);
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /select\.className = "mw-select"/);
  assert.doesNotMatch(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /select\.className = "mw-input"/);
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /const hints =/);
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /const followContext =/);
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /const syncPanel = \(\) =>/); // the criteria panel sync (shortened from syncCriteriaPanel, fa63ade24)
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /matchesSubjects/);
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /if \(event\.target\.matches\("\[data-functions-source\]"\)\)/);
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /syncPanel\(\);/);
  assert.doesNotMatch(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /criteriaForDestination/);
  assert.doesNotMatch(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /subject_kinds: dest\?\.subject_kinds/);
  assert.doesNotMatch(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /sel = rec;\s*records = records\.some/);
  assert.doesNotMatch(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /\/api\/inbox\/judgment|\/api\/home\/dock-judgment/);
  assert.doesNotMatch(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /row\.project_id \? " · " \+ row\.project_id/);
});

test("system judgment editor and connection settings render without plugin contributions", () => {
  const stage = renderFunctionsWorkbench({ functions: [], primitives });
  assert.match(stage, /functions-system-editor/);
  assert.doesNotMatch(stage, /desktop-work-surface|data-plugin-surface/);
  assert.match(stage, /data-functions="workbench"/);
  assert.match(stage, /data-functions-new/);
  assert.match(stage, /plugin-stage-list mw-stage-list mw-stage-tree" data-functions="directory"/);
  assert.match(stage, /class="mw-btn mw-btn--ghost tree-create"[^>]*data-functions-new/);
  assert.doesNotMatch(stage, /mw-btn--secondary"[^>]*data-functions-new/);
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /mw-stage-entry directory-list-row/);
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /plugin-stage-kind/);
  assert.match(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /kindChip\(rec\.primitive \|\| "choice"/);
  assert.doesNotMatch(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /kind \+ " · " \+ rec\.function_key/);
  assert.doesNotMatch(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /mw-status--plain mw-entry-status/);
  assert.doesNotMatch(FUNCTIONS_CLIENT_FACTORY_SCRIPT, /className = "functions-row/);
  assert.match(stage, /data-functions-destinations/);
  assert.match(stage, /data-functions-subject-list/);
  assert.doesNotMatch(stage, /要不要出现「加入 Inbox」/);
  assert.match(stage, /data-functions-sources/);
  assert.match(stage, /data-functions-columns/);
  assert.match(stage, /data-functions-col="look"/);
  assert.match(stage, /data-functions-col="fn"/);
  assert.match(stage, /data-functions-col="use"/);
  assert.match(stage, /data-functions-map/);
  assert.match(stage, /data-functions-criteria-head/);
  assert.match(stage, /独立使用/);
  assert.match(stage, /结果对应的页面动作/);
  assert.match(stage, /data-functions-step="look" aria-current="step"/);
  assert.match(stage, /data-functions-save-status/);
  assert.match(stage, /data-functions-palette-search/);
  assert.match(stage, /data-functions-create-dialog/);
  assert.match(renderFunctionsWorkbench({ functions: [], primitives }), /还没有判断/);
  assert.match(renderFunctionsWorkbench({ functions: [], primitives }), /mw-empty__mark[\s\S]*#icon-zap/);
  assert.match(renderFunctionsWorkbench({ functions: [], primitives }), /点「新建判断」/);
  assert.doesNotMatch(renderFunctionsWorkbench({ functions: [], primitives }), /这道题/);
  assert.doesNotMatch(renderFunctionsWorkbench({ functions: [], primitives }), /何时 ·/);
  assert.doesNotMatch(renderFunctionsWorkbench({ functions: [], primitives }), /哪里配/);
  assert.doesNotMatch(renderFunctionsWorkbench({ functions: [], primitives }), /Inbox 列表的「下一步判断」/);
  assert.doesNotMatch(renderFunctionsWorkbench({ functions: [], primitives }), /开关仍在现场/);
  assert.doesNotMatch(renderFunctionsWorkbench({ functions: [], primitives }), /molis_work_v1_functions_invoke/);
  assert.doesNotMatch(renderFunctionsWorkbench({ functions: [], primitives }), /functions-define/);
  assert.doesNotMatch(renderFunctionsWorkbench({ functions: [], primitives }), /发布给 Agent 调用/);
  const settings = renderFunctionsSettings({ settings: { has_credential: false, source: "none" }, primitives });
  assert.match(settings, /data-functions-settings/);
  assert.doesNotMatch(settings, /Gmail|Inbox|AI 与执行工具/);
  assert.doesNotMatch(INTERACTION_TEXTURE_STYLES, /data-settings-section="functions"/);
  const directory = renderSettingsDirectorySection({
    readText: (text) => text,
    escapeHtml: (value) => String(value ?? ""),
    icon: () => "",
    htmlLang: () => "zh-CN",
  });
  assert.doesNotMatch(directory, /data-settings-section="functions"/);
});

test("catalog HTTP saves a TypeSafe key without echoing it and keeps Functions off the model-provider page", async (t) => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "molis-work-functions-http-"));
  const previous = {
    home: process.env.MOLIS_WORK_HOME,
    backend: process.env.MOLIS_WORK_SECRET_BACKEND,
    key: process.env.MOLIS_WORK_ENCRYPTION_KEY,
    typesafe: process.env.TYPESAFE_API_KEY,
  };
  process.env.MOLIS_WORK_HOME = homeDirectory;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  process.env.MOLIS_WORK_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.TYPESAFE_API_KEY = "fixture-env-key";
  resetSecretStoreCache();
  const token = "functions-http-token-0123456789012345";
  const server = createMolisWorkWebServer({ homeDirectory, controlToken: token });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    resetSecretStoreCache();
    if (previous.home === undefined) delete process.env.MOLIS_WORK_HOME;
    else process.env.MOLIS_WORK_HOME = previous.home;
    if (previous.backend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND;
    else process.env.MOLIS_WORK_SECRET_BACKEND = previous.backend;
    if (previous.key === undefined) delete process.env.MOLIS_WORK_ENCRYPTION_KEY;
    else process.env.MOLIS_WORK_ENCRYPTION_KEY = previous.key;
    if (previous.typesafe === undefined) delete process.env.TYPESAFE_API_KEY;
    else process.env.TYPESAFE_API_KEY = previous.typesafe;
    await rm(homeDirectory, { recursive: true, force: true });
  });
  const listRules = async () => (await (await fetch(`${origin}/api/functions`)).json() as { functions: Array<{ function_key: string; scene_id: string | null }> }).functions;
  assert.deepEqual(await listRules(), []);
  const page = await (await fetch(`${origin}/settings/functions`)).text();
  assert.match(page, /data-functions-settings/);
  assert.match(page, /data-connector-detail="model-api"[\s\S]*data-functions-settings/);
  assert.doesNotMatch(page, /sk-live-secret|sk-test|fixture-env-key/);
  const headers = () => ({
    origin,
    "content-type": "application/json",
    "x-molis-work-control-token": token,
    "x-molis-work-idempotency-key": `functions-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  });
  const direct = await fetch(`${origin}/api/functions/settings`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ api_key: "sk-live-secret" }),
  });
  assert.equal(direct.status, 400);
  const connectorCreated = await fetch(`${origin}/api/settings/connectors/connections`, {
    method: "POST", headers: headers(),
    body: JSON.stringify({ service_id: "model-api", display_name: "TypeSafe 测试账号", token: "sk-live-secret" }),
  });
  assert.equal(connectorCreated.status, 201);
  const createdBody = await connectorCreated.json() as { connection: { connection_id: string } };
  const saved = await fetch(`${origin}/api/functions/settings`, {
    method: "POST", headers: headers(),
    body: JSON.stringify({ connection_id: createdBody.connection.connection_id }),
  });
  assert.equal(saved.status, 200);
  const body = await saved.json() as { has_credential: boolean; source: string; api_key?: string };
  assert.deepEqual(body, { has_credential: true, source: "ui" });
  assert.equal(body.api_key, undefined);
  assert.equal(JSON.stringify(body).includes("sk-live-secret"), false);
  assert.doesNotMatch(await (await fetch(`${origin}/settings/connections`)).text(), /sk-live-secret/);
  assert.deepEqual(await (await fetch(`${origin}/api/functions/settings`)).json(), { has_credential: true, source: "ui" });
  // Connecting an account opens the personal space and registers its Home scene, without opening a project.
  assert.deepEqual((await listRules()).map(rule => [rule.function_key, rule.scene_id]), [[SYSTEM_HOME_DOCK_FUNCTION_KEY, HOME_DOCK_SCENE_ID]]);
  const catalog = await (await fetch(`${origin}/api/functions/catalog`)).json() as {
    catalog: {
      destinations: Array<{ destination_id: string; configure_at: string; kind: string; when?: string; option_ids?: string[]; availability?: { available: boolean; code?: string } }>;
      options: Array<{ option_id: string; source: string; effect: string; action_ref?: { capability_id: string; provider_id: string } }>;
    };
  };
  assert.deepEqual(catalog.catalog.destinations.map(row => row.destination_id), ["agent.mcp"], "global authoring lists actual registered scenes only");
  assert.ok(catalog.catalog.options.some(row => row.action_ref?.capability_id === "functions.invoke"));
  assert.ok(catalog.catalog.options.every(row => row.action_ref?.provider_id && row.action_ref.capability_id));
  assert.equal(catalog.catalog.options.some(row => row.option_id === "molis_work_v1_form_create" || row.option_id === "feed.save"), false,
    "global authoring must not invent unavailable project actions or legacy MCP aliases");
  const created = await fetch(`${origin}/api/functions`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ name: "工单分流" }),
  });
  assert.equal(created.status, 200);
  const record = (await created.json() as { function: { name: string; instructions: string } }).function;
  assert.equal(record.name, "工单分流");
  assert.equal(record.instructions, "");
  const runtimes = await (await fetch(`${origin}/settings/runtimes`)).text();
  assert.match(runtimes, /data-settings-section="runtimes"/);
  assert.match(runtimes, /href="\/settings\/kit/);
  const runtimesContent = runtimes.match(/<div class="settings-content">([\s\S]*?)<\/div>\s*<\/main>/)?.[1] ?? "";
  assert.notEqual(runtimesContent, "");
  assert.doesNotMatch(runtimesContent, /data-functions-settings|class="functions-settings-document"|TypeSafe API Key/);
  const settingsHtml = renderMolisWorkSettings({
    section: "functions",
    plugin_settings_html: renderFunctionsSettings({
      settings: { has_credential: true, source: "ui" },
      primitives,
    }),
    runtimes: [],
    projects: [],
    web_service: {
      provider: "macos-launchagent",
      state: "absent",
      supported: true,
      owned: false,
      running: false,
      label: "Web",
      plist_path: "",
      command: [],
      stdout_log: "",
      stderr_log: "",
      message: "",
    },
    diagnostics: {
      home_directory: "/tmp",
      installation_state: "ready",
      version: "0.2.0",
      release_directory: "/tmp",
      project_count: 0,
      launchers: [],
    },
  });
  assert.match(settingsHtml, /data-functions-settings/);
  assert.match(settingsHtml, /href="\/settings\/connections/);
});

test("config hash changes across primitives with the same instructions", () => {
  const choice = hashFunctionConfig({
    primitive: "choice",
    instructions: "判断",
    criteria: [{ key: "yes", description: "是" }, { key: "no", description: "否" }],
  });
  const noul = hashFunctionConfig({
    primitive: "noul",
    instructions: "判断",
    criteria: { true_description: "是", false_description: "否" },
  });
  assert.notEqual(choice, noul);
});

test("Noul preview stores probability without confidence and the model that answered, and the rule keeps the model it was written for", async () => {
  await withHome(async (home) => {
    const service = createFunctionsService({
      home,
      credential: () => "sk-test",
      provider: fixtureProvider({ noul: 0.91 }),
    });
    const created = service.create({ primitive: "noul", name: "材料是否够" });
    assert.equal(created.primitive, "noul");
    assert.equal(created.model, "jev-latest");
    service.update(created.id, {
      instructions: "这些材料能否支持这个结论？",
      criteria: { true_description: "证据充分", false_description: "证据不够" },
    });
    const previewed = await service.preview(created.id, "只有一句口号");
    assert.equal(previewed.last_preview?.outcome, "ok");
    assert.equal(previewed.last_preview?.noul, 0.91);
    assert.equal(previewed.last_preview?.confidence, null);
    assert.equal(previewed.last_preview?.model, "jev-1.13.0");
    assert.equal(service.get(created.id).model, "jev-latest");
  });
});

test("samples do not change config_hash, and any rule can be deleted, tried or not", async () => {
  await withHome(async (home) => {
    const functions = createFunctionsService({ home, credential: () => "sk-test", provider: fixtureProvider({ choice: "yes" }) });
    const created = functions.create({ primitive: "score", name: "相关程度" });
    const updated = functions.update(created.id, {
      instructions: "材料与主题有多相关",
      criteria: ["无关", "相关"],
    });
    const hash = updated.config_hash;
    const withSample = functions.addSample(updated.id, { label: "清楚", input: "完全对题" });
    assert.equal(withSample.samples.length, 1);
    assert.equal(withSample.config_hash, hash);
    functions.delete(updated.id);
    assert.throws(() => functions.get(updated.id), (error: unknown) => error instanceof ActionError && error.code === "functions.not_found");
    const again = functions.createChoice({ name: "可发布" });
    functions.update(again.id, {
      instructions: "急吗？",
      criteria: [{ key: "yes", description: "急" }, { key: "no", description: "不急" }],
    });
    await functions.preview(again.id, "三天没人回");
    functions.delete(again.id);
    assert.throws(() => functions.get(again.id), (error: unknown) => error instanceof ActionError && error.code === "functions.not_found");
  });
});

test("invoke uses the saved config once and does not overwrite last_preview", async () => {
  await withHome(async (home) => {
    const calls = { count: 0 };
    const service = createFunctionsService({
      home,
      credential: () => "sk-test",
      provider: fixtureProvider({ choice: "yes" }, calls),
    });
    const created = service.createChoice({ name: "急单" });
    service.update(created.id, {
      instructions: "急吗？",
      criteria: [{ key: "yes", description: "急" }, { key: "no", description: "不急" }],
    });
    // D-16: the saved rule answers before any trial.
    assert.equal((await service.invoke(created.function_key, "三天没人回")).status, "ok");
    const previewed = await service.preview(created.id, "预览输入");
    const published = service.get(created.id);
    const invoked = await service.invoke(published.function_key, "调用输入");
    assert.equal(calls.count, 3);
    assert.equal(invoked.status, "ok");
    assert.equal(invoked.data.choice, "yes");
    assert.equal(invoked.model, "jev-1.13.0");
    const after = service.get(published.id);
    assert.equal(after.last_preview?.input, previewed.last_preview?.input);
  });
});

test("invoke by key goes through the Functions actions, unfinished rules stay hidden, and the by-key HTTP routes are gone (BL-081 ②, RAC-1021)", async () => {
  await withHome(async (home) => {
    await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
    const service = createFunctionsService({
      home,
      credential: () => "sk-test",
      provider: fixtureProvider({ choice: "no" }),
    });
    // D-16: what is listed is every rule that says what it decides, tried or not; one still being written is saved but not offered.
    const draft = service.createChoice({ name: "还没写完" });
    service.update(draft.id, { criteria: [{ key: "yes", description: "要" }, { key: "no", description: "" }] });
    const live = service.createChoice({ name: "已保存" });
    service.update(live.id, {
      instructions: "要不要？",
      criteria: [{ key: "yes", description: "要" }, { key: "no", description: "不要" }],
    });
    const routes = new FunctionsHttpRouteTable(createFunctionsRouteHandlers({ actions: registeredFunctionActions(service) }));
    const listed = await routes.handle({
      method: "GET",
      pathname: "/api/functions/published",
      query: new URLSearchParams(),
      body: {},
    });
    const publishedKeys = ((listed?.body as { functions: Array<{ function_key: string }> }).functions ?? [])
      .map((item) => item.function_key);
    assert.ok(publishedKeys.includes(live.function_key));
    assert.equal(publishedKeys.includes(draft.function_key), false);
    // BL-081 ②: the HTTP spelling of describe and invoke by key was deleted; the route table answers neither (the request falls through to the Host's generic refusal).
    for (const [method, pathname] of [["GET", `/api/functions/by-key/${live.function_key}`], ["POST", `/api/functions/by-key/${live.function_key}/invoke`]] as const) {
      assert.equal(await routes.handle({ method, pathname, query: new URLSearchParams(), body: { input: "调用" } }), null, `${method} ${pathname}`);
    }
    const invoked = await registeredFunctionActions(service).invoke(functionsActions.invoke, { function_key: live.function_key, input: "调用" }) as { status: string; data: { choice: string } };
    assert.equal(invoked.status, "ok");
    assert.equal(invoked.data.choice, "no");
    const actionHost = new MolisWorkLocalHost({ homeDirectory: home, functions: {
      credential: () => "sk-test", provider: fixtureProvider({ choice: "no" }), env: {},
    } });
    const actions = bindActionClient(actionHost.homeActionClient(), () => ({
      actor_id: "test-mcp", project_id: null, audience: "mcp", principal: { kind: "mcp_client", client_id: "test-mcp" }, permissions: ["functions:invoke", "functions:manage"],
    }));
    const listedMcp = await actions.invoke(functionsActions.list, {}) as { functions: Array<{ function_key: string }> };
    assert.ok(listedMcp.functions.some((item) => item.function_key === live.function_key));
    assert.equal(listedMcp.functions.some((item) => item.function_key === draft.function_key), false);
    await assert.rejects(
      () => actions.invoke(functionsActions.describe, { function_key: draft.function_key }),
      /函数不存在/,
    );
    const invokedMcp = await actions.invoke(functionsActions.invoke, {
      function_key: live.function_key, input: "MCP test",
    }) as { status: string; data: { choice: string } };
    assert.equal(invokedMcp.status, "ok");
    assert.equal(invokedMcp.data.choice, "no");
    await actionHost.close();
  });
});
