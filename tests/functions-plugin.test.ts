import { ActionService } from "@molis-ai/molis-work-kernel";
import { ActionError, bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { functionsActionProvider } from "@molis-ai/molis-work-module-judgment-rules";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";

function registeredFunctionActions(service: import("@molis-ai/molis-work-module-judgment-rules").FunctionsService) {
  const actions = new ActionService();
  actions.registerProvider(functionsActionProvider({ read: run => run(service), run: run => run(service), credentialAvailable: () => service.settingsStatus().has_credential }));
  return bindActionClient(actions, () => ({ actor_id: "test", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["functions:invoke", "functions:manage"] }));
}
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pageText } from "./fixtures/page-text.js";
import { INTERACTION_TEXTURE_STYLES } from "@molis-ai/molis-work-design-system";
import { createFileSecretStore, resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { renderMolisWorkSettings, renderMolisWorkWorkbenchClientScript } from "./workbench-renderer-fixture.js";
import { renderSettingsDirectorySection } from "../apps/workbench/dist/settings-directory.js";
import { choiceCriteriaFollowContext, type JudgmentRuleAuthoringCatalog, type TypeSafeEvaluateResult } from "@molis-ai/molis-work-contracts/modules/functions";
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

test("a draft Choice can be saved with empty instructions, then published only after a matching preview", async () => {
  await withHome(async (home) => {
    const functions = createFunctionsService({ home, credential: () => "sk-test", provider: fixtureProvider({ choice: "billing" }) });
    const created = functions.createChoice({ name: "账单分流" });
    assert.equal(created.status, "draft");
    assert.equal(created.scene_id, null);
    assert.deepEqual({ ...created.scene_map }, {});
    assert.equal(created.version, null);
    assert.match(created.function_key, /^fn_|[a-z]/);
    const updated = functions.updateDraft(created.id, {
      instructions: "这是账单吗？",
      criteria: [
        { key: "billing", description: "钱、发票、退款" },
        { key: "other", description: "其他" },
      ],
      scene_id: "agent.mcp",
      subject_kinds: ["mcp_invoke"],
    }, functions.get(created.id).updated_at);
    assert.equal(updated.instructions, "这是账单吗？");
    assert.equal(updated.scene_id, "agent.mcp");
    assert.deepEqual([...updated.subject_kinds], ["mcp_invoke"]);
    assert.equal(updated.last_preview, null);
    assert.throws(() => functions.publish(created.id, functions.get(created.id).updated_at), (error: unknown) => (
      error instanceof ActionError && error.code === "functions.preview_required"
    ));
    const previewed = await functions.preview(created.id, "请退款", functions.get(created.id).updated_at);
    assert.equal(previewed.last_preview?.choice, "billing");
    const published = functions.publish(previewed.id, functions.get(previewed.id).updated_at);
    assert.equal(published.status, "published");
    assert.equal(published.version, 1);
    assert.throws(() => functions.updateDraft(published.id, { name: "改名" }, functions.get(published.id).updated_at), (error: unknown) => (
      error instanceof ActionError && error.code === "functions.published_immutable"
    ));
    functions.close();
    const reopenedService = createFunctionsService({ home, credential: () => null });
    try {
      const reopened = reopenedService.get(created.id);
      assert.equal(reopened.status, "published");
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
    const drafted = functions.updateDraft(created.id, {
      instructions: "这封邮件急吗？",
      criteria: [
        { key: "urgent", description: "急" },
        { key: "later", description: "不急" },
      ],
      subject_kinds: ["inbox_entry"],
    }, functions.get(created.id).updated_at);
    const hash = drafted.config_hash;
    const mapped = functions.updateDraft(created.id, {
      scene_id: INBOX_NEXT_SCENE_ID,
      scene_map: {
        urgent: INBOX_DONE_OPTION_ID,
        later: INBOX_DISMISS_OPTION_ID,
      },
    }, functions.get(created.id).updated_at);
    assert.equal(mapped.scene_id, INBOX_NEXT_SCENE_ID);
    assert.equal(mapped.config_hash, hash);
    assert.deepEqual(mapped.criteria, drafted.criteria);
    assert.deepEqual({ ...mapped.scene_map }, {
      urgent: INBOX_DONE_OPTION_ID,
      later: INBOX_DISMISS_OPTION_ID,
    });
    const noul = functions.create({ primitive: "noul", name: "材料够不够" });
    assert.equal(noul.scene_id, null);
    const noulMapped = functions.updateDraft(noul.id, {
      scene_id: INBOX_NEXT_SCENE_ID,
      scene_map: { true: INBOX_DONE_OPTION_ID, false: INBOX_DISMISS_OPTION_ID },
    }, functions.get(noul.id).updated_at);
    assert.equal(noulMapped.scene_id, INBOX_NEXT_SCENE_ID);
    const score = functions.create({ primitive: "score", name: "相关程度" });
    assert.throws(() => functions.updateDraft(score.id, { scene_id: INBOX_NEXT_SCENE_ID }, functions.get(score.id).updated_at), (error: unknown) => (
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
      service.updateDraft(created.id, {
        instructions: "急吗？",
        criteria: [
          { key: "yes", description: "急" },
          { key: "no", description: "不急" },
        ],
      }, service.get(created.id).updated_at);
      const previewed = await service.preview(created.id, "三天没人回", service.get(created.id).updated_at);
      assert.equal(calls.count, 1);
      assert.equal(previewed.last_preview?.outcome, "ok");
      assert.equal(previewed.last_preview?.choice, "yes");
      assert.equal(previewed.last_preview?.input, "三天没人回");
      const published = service.publish(created.id, service.get(created.id).updated_at);
      assert.equal(published.version, 1);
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
    service.updateDraft(created.id, {
      instructions: "急吗？",
      criteria: [{ key: "yes", description: "急" }, { key: "no", description: "不急" }],
    }, service.get(created.id).updated_at);
    await assert.rejects(() => service.preview(created.id, "hello", service.get(created.id).updated_at), (error: unknown) => (
      error instanceof ActionError && error.code === "functions.provider_not_configured"
    ));
    assert.equal(calls.count, 0);
    assert.deepEqual(service.settingsStatus(), { has_credential: false, source: "none" });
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
    service.updateDraft(created.id, {
      instructions: "第一版",
      criteria: [{ key: "yes", description: "是" }, { key: "no", description: "否" }],
    }, service.get(created.id).updated_at);
    await service.preview(created.id, "input", service.get(created.id).updated_at);
    const changed = service.updateDraft(created.id, { instructions: "第二版" }, service.get(created.id).updated_at);
    assert.equal(changed.last_preview, null);
    assert.throws(() => service.publish(created.id, service.get(created.id).updated_at), (error: unknown) => (
      error instanceof ActionError && error.code === "functions.preview_required"
    ));
  });
});

test("TYPESAFE_API_KEY wins over the stored secret and settings JSON never includes the key", async () => {
  await withHome(async (home) => {
    const credential = () => "sk-stored";
    const service = createFunctionsService({
      home,
      credential,
      env: { TYPESAFE_API_KEY: "sk-env" },
    });
    const status = service.settingsStatus();
    assert.deepEqual(status, { has_credential: true, source: "env" });
    assert.equal("api_key" in status, false);
    const html = renderFunctionsSettings({ settings: status, primitives });
    assert.match(html, /data-functions-settings/);
    assert.match(html, /data-functions-connection/);
    assert.match(html, /管理 TypeSafe 连接/);
    assert.doesNotMatch(html, /<input[^>]*api[_-]?key/i);
    assert.doesNotMatch(html, /sk-env|sk-stored/);
  });
});

test("route table lists, previews, publishes, and maps missing functions to 404", async () => {
  await withHome(async (home) => {
    const service = createFunctionsService({
      home,
      credential: () => "sk-test",
      provider: fixtureProvider({ choice: null }),
    });
    const routes = new FunctionsHttpRouteTable(createFunctionsRouteHandlers({ actions: registeredFunctionActions(service) }));
    const created = await routes.handle({ method: "POST", pathname: "/api/functions", query: new URLSearchParams(), body: { name: "复核" } });
    assert.equal(created?.status, 200);
    const { id, updated_at } = (created?.body as { function: { id: string; updated_at: string } }).function;
    const saved = await routes.handle({
      method: "POST",
      pathname: `/api/functions/${id}`,
      query: new URLSearchParams(),
      body: {
        expected_updated_at: updated_at,
        instructions: "要不要人看？",
        criteria: [{ key: "yes", description: "要" }, { key: "no", description: "不要" }],
      },
    });
    const preview = await routes.handle({
      method: "POST",
      pathname: `/api/functions/${id}/preview`,
      query: new URLSearchParams(),
      body: { input: "unclear", expected_updated_at: (saved?.body as { function: { updated_at: string } }).function.updated_at },
    });
    assert.equal((preview?.body as { function: { last_preview: { outcome: string } } }).function.last_preview.outcome, "needs_review");
    const published = await routes.handle({
      method: "POST",
      pathname: `/api/functions/${id}/publish`,
      query: new URLSearchParams(),
      body: { expected_updated_at: (saved?.body as { function: { updated_at: string } }).function.updated_at },
    });
    assert.equal((published?.body as { function: { status: string } }).function.status, "published");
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
    L: (text) => text,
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
  delete process.env.TYPESAFE_API_KEY;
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
  const page = await (await fetch(`${origin}/settings/functions`)).text();
  assert.match(page, /data-functions-settings/);
  assert.match(page, /data-connector-detail="typesafe"[\s\S]*data-functions-settings/);
  assert.doesNotMatch(page, /sk-live-secret|sk-test|TYPESAFE_API_KEY=sk/);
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
    body: JSON.stringify({ service_id: "typesafe", display_name: "TypeSafe 测试账号", token: "sk-live-secret" }),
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
  assert.doesNotMatch(await (await fetch(`${origin}/capabilities/connections`)).text(), /sk-live-secret/);
  assert.deepEqual(await (await fetch(`${origin}/api/functions/settings`)).json(), { has_credential: true, source: "ui" });
  const listed = await (await fetch(`${origin}/api/functions`)).json() as { functions: Array<{ function_key: string; scene_id: string | null }> };
  // A rule is written when the scene that declares it registers (RAC-484), and no project has been opened here, so no scene has.
  assert.deepEqual(listed.functions, []);
  const catalog = await (await fetch(`${origin}/api/functions/catalog`)).json() as {
    catalog: {
      destinations: Array<{ destination_id: string; configure_at: string; kind: string; when?: string; option_ids?: string[]; availability?: { available: boolean; code?: string } }>;
      options: Array<{ option_id: string; source: string; effect: string; action_ref?: { capability_id: string; version: number; provider_id: string } }>;
    };
  };
  assert.deepEqual(catalog.catalog.destinations.map(row => row.destination_id), ["agent.mcp"], "global authoring lists actual registered scenes only");
  assert.ok(catalog.catalog.options.some(row => row.action_ref?.capability_id === "functions.invoke"));
  assert.ok(catalog.catalog.options.every(row => row.action_ref?.provider_id && row.action_ref.version > 0));
  assert.equal(catalog.catalog.options.some(row => row.option_id === "molis_work_v1_form_create" || row.option_id === "feed.save"), false,
    "global authoring must not invent unavailable project actions or legacy MCP aliases");
  const created = await fetch(`${origin}/api/functions`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ name: "工单分流" }),
  });
  assert.equal(created.status, 200);
  const record = (await created.json() as { function: { name: string; status: string } }).function;
  assert.equal(record.name, "工单分流");
  assert.equal(record.status, "draft");
  const runtimes = await (await fetch(`${origin}/settings/runtimes`)).text();
  assert.match(runtimes, /data-settings-section="runtimes"/);
  assert.match(runtimes, /href="\/capabilities\/library/);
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
  assert.match(settingsHtml, /href="\/capabilities\/connections/);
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

test("Noul preview stores probability without confidence, and publish pins the resolved model", async () => {
  await withHome(async (home) => {
    const service = createFunctionsService({
      home,
      credential: () => "sk-test",
      provider: fixtureProvider({ noul: 0.91 }),
    });
    const created = service.create({ primitive: "noul", name: "材料是否够" });
    assert.equal(created.primitive, "noul");
    assert.equal(created.model, "jev-latest");
    service.updateDraft(created.id, {
      instructions: "这些材料能否支持这个结论？",
      criteria: { true_description: "证据充分", false_description: "证据不够" },
    }, service.get(created.id).updated_at);
    const previewed = await service.preview(created.id, "只有一句口号", service.get(created.id).updated_at);
    assert.equal(previewed.last_preview?.outcome, "ok");
    assert.equal(previewed.last_preview?.noul, 0.91);
    assert.equal(previewed.last_preview?.confidence, null);
    const published = service.publish(created.id, service.get(created.id).updated_at);
    assert.equal(published.status, "published");
    assert.equal(published.model, "jev-1.13.0");
    assert.equal(published.version, 1);
  });
});

test("samples do not change config_hash, drafts can be deleted, published cannot", async () => {
  await withHome(async (home) => {
    const functions = createFunctionsService({ home, credential: () => "sk-test", provider: fixtureProvider({ choice: "yes" }) });
    const created = functions.create({ primitive: "score", name: "相关程度" });
    const updated = functions.updateDraft(created.id, {
      instructions: "材料与主题有多相关",
      criteria: ["无关", "相关"],
    }, functions.get(created.id).updated_at);
    const hash = updated.config_hash;
    const withSample = functions.addSample(updated.id, { label: "清楚", input: "完全对题" }, functions.get(updated.id).updated_at);
    assert.equal(withSample.samples.length, 1);
    assert.equal(withSample.config_hash, hash);
    functions.deleteDraft(updated.id, functions.get(updated.id).updated_at);
    assert.throws(() => functions.get(updated.id), (error: unknown) => error instanceof ActionError && error.code === "functions.not_found");
    const again = functions.createChoice({ name: "可发布" });
    functions.updateDraft(again.id, {
      instructions: "急吗？",
      criteria: [{ key: "yes", description: "急" }, { key: "no", description: "不急" }],
    }, functions.get(again.id).updated_at);
    await functions.preview(again.id, "三天没人回", functions.get(again.id).updated_at);
    functions.publish(again.id, functions.get(again.id).updated_at);
    assert.throws(() => functions.deleteDraft(again.id, functions.get(again.id).updated_at), (error: unknown) => (
      error instanceof ActionError && error.code === "functions.published_immutable"
    ));
    assert.equal(functions.get(again.id).status, "published");
  });
});

test("invoke uses published config once and does not overwrite last_preview", async () => {
  await withHome(async (home) => {
    const calls = { count: 0 };
    const service = createFunctionsService({
      home,
      credential: () => "sk-test",
      provider: fixtureProvider({ choice: "yes" }, calls),
    });
    const created = service.createChoice({ name: "急单" });
    service.updateDraft(created.id, {
      instructions: "急吗？",
      criteria: [{ key: "yes", description: "急" }, { key: "no", description: "不急" }],
    }, service.get(created.id).updated_at);
    await assert.rejects(() => service.invokePublished(created.function_key, "三天没人回"), (error: unknown) => (
      error instanceof ActionError && error.code === "functions.not_found"
    ));
    const previewed = await service.preview(created.id, "预览输入", service.get(created.id).updated_at);
    const published = service.publish(created.id, service.get(created.id).updated_at);
    const invoked = await service.invokePublished(published.function_key, "调用输入");
    assert.equal(calls.count, 2);
    assert.equal(invoked.status, "ok");
    assert.equal(invoked.data.choice, "yes");
    assert.equal(invoked.model, "jev-1.13.0");
    const after = service.get(published.id);
    assert.equal(after.last_preview?.input, previewed.last_preview?.input);
  });
});

test("invoke by key goes through the Functions actions, drafts stay hidden, and the by-key HTTP routes are gone (BL-081 ②, RAC-1021)", async () => {
  await withHome(async (home) => {
    await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
    const service = createFunctionsService({
      home,
      credential: () => "sk-test",
      provider: fixtureProvider({ choice: "no" }),
    });
    const draft = service.createChoice({ name: "草稿" });
    service.updateDraft(draft.id, {
      instructions: "要不要？",
      criteria: [{ key: "yes", description: "要" }, { key: "no", description: "不要" }],
    }, service.get(draft.id).updated_at);
    const live = service.createChoice({ name: "已发" });
    service.updateDraft(live.id, {
      instructions: "要不要？",
      criteria: [{ key: "yes", description: "要" }, { key: "no", description: "不要" }],
    }, service.get(live.id).updated_at);
    await service.preview(live.id, "input", service.get(live.id).updated_at);
    service.publish(live.id, service.get(live.id).updated_at);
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
