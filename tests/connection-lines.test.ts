import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host";
import type { MolisWorkSettingsView } from "./workbench-renderer-fixture.js";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { connectorDirectory } from "@molis-ai/molis-work-service-connectors";
import { connectionLineState, renderJudgmentSentence } from "../apps/workbench/dist/settings-connection-lines.js";
import { withIntegrationHome } from "./fixtures/integration-home.js";

type ConnectorSettingsConnection = NonNullable<MolisWorkSettingsView["connector_connections"]>[number];

const connection = (over: Partial<ConnectorSettingsConnection> = {}): ConnectorSettingsConnection => ({ connection_id: "11111111-1111-4111-8111-111111111111", service_id: "github", display_name: "Work", account_label: "ada",
  auth_method: "oauth", source: "managed", enabled: true, state: "connected", revision: "r1", ...over });

test("124-2: a line says what the declarations say the account does: read, find, write after asking and what can come in", async () => {
  await withIntegrationHome(async home => {
    const registry = await homeIntegrationRegistry(home.directory);
    const words = (locale: string, id: string, over?: Partial<ConnectorSettingsConnection>) => runWithLocale(locale, () => {
      const card = connectorDirectory(registry).find(entry => entry.connector_id === id)!;
      return connectionLineState(connection({ service_id: id, ...over }), card).words;
    });
    assert.equal(words("zh", "github"), "看、找仓库文件、issue 和 PR；开 issue、评论、关闭或重开前先问你；通知可以自动收进来");
    assert.equal(words("en", "github"), "Reads and searches issues, PRs and repository files; asks before opening, commenting, closing or reopening; can bring in notifications by itself");
    assert.equal(words("zh", "google-calendar"), "看日程；建、改日程前先问你；日程和会议可以自动收进来", "nothing there searches, so it does not say so");
    assert.equal(words("en", "linkedin"), "Asks before posting");
    assert.match(words("zh", "github", { auth_method: "cli" }), /只读$/, "the service's own client only reads");
    // Every service that can act names what on; a verb is never left without its object by our own services.
    for (const locale of ["zh", "en", "ja"]) for (const card of runWithLocale(locale, () => connectorDirectory(registry))) {
      const { verbs, things, writes, watches } = card.does ?? { verbs: [] };
      assert.equal(Boolean(things), verbs.includes("read") || verbs.includes("find"), `${locale} ${card.connector_id} things`);
      assert.equal(Boolean(writes), verbs.includes("write"), `${locale} ${card.connector_id} writes`);
      assert.equal(Boolean(watches), verbs.includes("watch"), `${locale} ${card.connector_id} watches`);
    }
  });
});

test("124-2: only a line the person must act on is marked, and each state offers one action", () => {
  const card = { connector_id: "github", title: "GitHub", availability: "live", auth_kind: "oauth", group_id: "code", summary: "", declared_by: { plugin_id: "p", title: "GitHub" } } as const;
  const state = (over: Partial<ConnectorSettingsConnection>) => runWithLocale("zh", () => { const { need, act } = connectionLineState(connection(over), card); return [need, act?.name]; });
  const status = (connectivity: object, last_call?: object) => ({ connectivity: { state: "connected", source: "", ...connectivity }, ...(last_call ? { last_call: { current_revision: true, ...last_call } } : {}) }) as unknown as ConnectorSettingsConnection["status"];
  assert.deepEqual(state({}), [false, undefined]);
  assert.deepEqual(state({ state: "reauth_required" }), [true, "login"]);
  assert.deepEqual(state({ state: "reauth_required", auth_method: "token" }), [true, "key"]);
  assert.deepEqual(state({ status: status({}, { failure_class: "denied", failures: 1 }) }), [true, "login"]);
  assert.deepEqual(state({ status: status({ state: "failed" }) }), [true, "check"]);
  assert.deepEqual(state({ status: status({ state: "failed", retry_at: new Date(Date.now() + 60_000).toISOString() }) }), [false, undefined], "waiting out a rate limit is not the person's work");
  assert.deepEqual(state({ enabled: false, state: "reauth_required" }), [false, "on"]);
  assert.deepEqual(state({ project_id: "p1", source: "external", auth_method: "mcp", state: "disconnected" }), [false, undefined], "a project's server is reached when a session uses it");
});

test("124-3: with nothing judging, a model that can be picked is offered in place; without one the way to the model settings is", () => {
  const own = { provider_id: "own", model_id: "own-model", label: "我的 · own-model", probabilities: false };
  const say = (current: typeof own | null, options: readonly (typeof own)[]) => runWithLocale("zh", () => renderJudgmentSentence({
    status: { current, follows_default: current !== null, default_label: current?.label ?? null }, options, typesafe: null, namesakes: [] }));
  const offered = say(null, [own]);
  assert.match(offered, /现在没有判断用的模型/);
  assert.match(offered, /data-judgment-pick/);
  assert.match(offered, /<option value="" disabled selected>选一个模型<\/option>/, "nothing is shown as chosen");
  assert.ok(offered.includes("我的 · own-model"));
  assert.doesNotMatch(say(null, []), /data-judgment-pick/);
  assert.match(say(null, []), /href="\/settings\/models"/);
  assert.doesNotMatch(say(own, [own]), /disabled selected/);
});
