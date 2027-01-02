import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import type { MolisWorkSettingsView } from "./workbench-renderer-fixture.js";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { connectorDirectory } from "@molis-ai/molis-work-service-connectors";
import { connectionLineState, renderConnectionLine } from "../apps/workbench/dist/settings-connection-lines.js";
import { withIntegrationHome } from "./fixtures/integration-home.js";

type ConnectorSettingsConnection = NonNullable<MolisWorkSettingsView["connector_connections"]>[number];

installHostUiText();

const connection = (over: Partial<ConnectorSettingsConnection> = {}): ConnectorSettingsConnection => ({ connection_id: "11111111-1111-4111-8111-111111111111", service_id: "github", display_name: "Work", account_label: "ada",
  auth_method: "oauth", source: "managed", enabled: true, state: "connected", revision: "r1", ...over });

test("124-2: a line says what the declarations say the account does: read, find, write after asking and what can come in", async () => {
  await withIntegrationHome(async home => {
    const registry = await homeIntegrationRegistry(home.directory);
    const words = (locale: string, id: string, over?: Partial<ConnectorSettingsConnection>) => runWithLocale(locale, () => {
      const card = connectorDirectory(registry).find(entry => entry.connector_id === id)!;
      return connectionLineState(connection({ service_id: id, ...over }), card).words;
    });
    assert.equal(words("zh", "github"), "读取、搜索仓库文件、议题和拉取请求；管理议题和拉取请求、评论、评审、合并、重跑检查前会先请你确认；可自动接收未读通知");
    assert.equal(words("en", "github"), "Reads and searches issues, PRs, and repository files; asks before managing issues and pull requests, commenting, reviewing, merging, and rerunning checks; can automatically import unread notifications");
    assert.equal(words("zh", "google-calendar"), "读取日程；新建和修改日程前会先请你确认；可自动接收主日历的近期日程", "nothing there searches, so it does not say so");
    assert.equal(words("en", "linkedin"), "Asks before posting publicly");
    assert.match(words("zh", "github", { auth_method: "cli" }), /仅读取$/, "the service's own client only reads");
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
  const model = { ...card, declared_by: null, ui_kind: "models", auth_kind: "token" } as const;
  assert.notEqual(runWithLocale("zh", () => connectionLineState(connection({ auth_method: "token", status: status({ state: "failed" }) }), model)).act?.name, "check",
    "a key checked only where it is used has no standalone check to retry");
});

test("removal, the menu and notifications identify the selected account even with several accounts of one service", () => {
  const card = { connector_id: "github", title: "GitHub", availability: "live", auth_kind: "oauth", group_id: "code", summary: "" } as const;
  for (const locale of ["zh", "en", "ja"]) runWithLocale(locale, () => {
    for (const over of [{ account_label: "ada & team" }, { account_label: null, display_name: "ada & team" }]) {
      const line = renderConnectionLine(connection(over), card);
      assert.match(line, /data-line-name="[^"]*GitHub[^"]*ada &amp; team/);
      assert.match(line, /role="menu" aria-label="[^"]*ada &amp; team/);
      assert.match(line, /data-more-remove hidden>\s*<strong>[^<]*ada &amp; team/);
    }
  });
});
