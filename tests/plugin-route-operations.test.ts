import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { existingPartitionPluginHost, registerHostCode, HOST_CODE_OWNERS, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { openTestSqlite, type SqliteDatabase } from "@molis-ai/molis-work-test-kit/sqlite";
import { createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import type { PluginRuntimeRepository } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { installRecordsOf } from "./fixtures/plugin-installations.js";

/**
 * The HTTP operations every Runtime plugin shares (restart, release-quarantine, upgrade, "not running", then the
 * plugin's own route) live in one place, `apps/local-host/src/plugin-route-operations.ts`, so that the project's instance and the
 * Home-level instance (W3-06 F) answer them the same way. This pins their answers through the product's web server, with Coding
 * as the plugin, before and after the code moved out of the Coding surface into the project's entry (`project-plugin-http.ts`).
 */
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";

/** A project with Coding enabled whose install failed to start, behind the product's web server. */
async function withCrashedCoding(run: (api: {
  base: string;
  projectId: string;
  root: string;
  request: (url: string, method?: string, body?: unknown, authorized?: boolean) => Promise<Response>;
  repository: PluginRuntimeRepository;
  installId: string;
}) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "plugin-route-operations-"));
  const token = "plugin-route-operations-fixture-control-token";
  const server = createMolisWorkWebServer({ homeDirectory: root, controlToken: token });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const request = (url: string, method = "GET", body?: unknown, authorized = true) => fetch(origin + url, {
    method, headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(),
      ...(authorized ? { "x-molis-work-control-token": token } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let db: SqliteDatabase | undefined;
  try {
    const created = await request("/api/settings/projects", "POST", { display_name: "Route operations", user_confirmed: true });
    assert.equal(created.status, 201);
    const projectId = (await created.json()).project.project_id;
    assert.equal((await request(`/api/settings/projects/${projectId}/plugins`, "POST", { plugin_id: builtinPluginUuid("coding"), expected_revision: await projectPluginRevisionAt(origin, projectId) })).status, 200);
    db = openTestSqlite(path.join(root, "projects", projectId, "molis-work.db"));
    const repository = installRecordsOf(db);
    const current = createCodingPlugin();
    const failing = { ...current, async start(): Promise<never> { throw new Error("fixture startup failure"); },
      manifest: { ...current.manifest, name: "Coding (failing build)" } };
    // The seeded older Coding declares a presentation; this bare runtime has no Host catalog to check it against, and the test is about recovery.
    const runtime = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS, maxRecoveryAttempts: 1, assertPresentation: () => undefined });
    const installed = runtime.install({ definition: registerHostCode(failing), deployment: "local", grants: failing.manifest.permissions.map(p => p.permission) }).install;
    await assert.rejects(runtime.start(installed.install_id), { code: "plugin.executor_failed", kind: "invalid", text_key: "workbench.project-plugin-stages.start-failed" });
    repository.save({ ...repository.get(installed.install_id)!, execution: "sandbox" });
    await run({ base: `/projects/${projectId}`, projectId, root, request, repository, installId: installed.install_id });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    db?.close();
    await rm(root, { recursive: true, force: true });
  }
}

test("a plugin that is not running answers 503 with its own reason, a retry needs a POST, and the restart brings it back (route operations)", async () => {
  await withCrashedCoding(async ({ base, projectId, root, request, installId }) => {
    const route = (operation: string) => `${base}/api/plugins/${CODING}/${operation}`;
    // The first request starts the project's platform; the plugin comes up crashed and says why.
    // The page says it in the platform's words, not the message the start threw (12-05 security review).
    const pageBefore = await (await request(base)).text();
    const platform = existingPartitionPluginHost(root)!.platform(CODING, projectId)!;
    const reason = runWithLocale("zh", () => uiText.text("workbench.project-plugin-stages.start-failed"));
    assert.ok(pageBefore.includes(reason));
    assert.equal(platform.supervisor.state(CODING)?.code, "plugin.state_invalid");
    assert.equal(platform.supervisor.state(CODING)?.text_key, "workbench.project-plugin-stages.start-failed");
    {
      const operation = "state";
      const notRunning = await request(route(operation));
      assert.equal(notRunning.status, 503, `${operation} while the plugin is not running`);
      assert.equal((await notRunning.json()).error, reason);
    }
    for (const [operation, sentence] of [["restart", "重试必须通过 POST 确认"], ["release-quarantine", "重试必须通过 POST 确认"], ["upgrade", "升级必须通过 POST 确认"]]) {
      const refused = await request(route(operation));
      assert.equal(refused.status, 405, operation);
      assert.deepEqual(await refused.json(), { error: sentence });
    }
    // The project's instance keeps the plugin's lifecycle (batch 109): its state route says what the Home's install row does not.
    assert.equal((await (await request(route("state"))).json()).error, reason);
    assert.equal(platform.installRecords.get(installId)?.state, "crashed", "a refused retry changes nothing");
    const restarted = await request(route("restart"), "POST", {});
    assert.equal(restarted.status, 200, await restarted.clone().text());
    assert.equal((await restarted.json()).state.status, "running");
    assert.equal((await request(route("state"))).status, 200, "the restarted plugin answers its state route");
    // The Coding surface follows the restart: the page that showed the failure shows the plugin.
    const page = await (await request(base)).text();
    assert.doesNotMatch(page, /请检查插件状态后重新打开/);
    assert.match(page, /data-coding/);
    // Only registered plugin operations dispatch.
    assert.equal((await request(route("not-declared"))).status, 404);
    assert.equal((await request(`${base}/api/plugins/9a903d36-2794-4606-886d-299f0c0e6422/restart`, "POST", {})).status, 404);
  });
});

test("an upgrade that does not happen answers 409 with the supervisor's reason and code, and changes nothing (route operations)", async () => {
  await withCrashedCoding(async ({ base, projectId, root, request, repository, installId }) => {
    await request(base);
    const upgrade = `${base}/api/plugins/${CODING}/upgrade`;
    assert.equal((await request(upgrade, "POST", {}, false)).status, 403, "the control token comes first");
    const platform = existingPartitionPluginHost(root)!.platform(CODING, projectId)!;
    const current = platform.installRecords.get(installId)!;
    // A quarantined installation cannot be upgraded until explicitly released: the route answers 409 with the supervisor's code and leaves it unchanged.
    platform.installRecords.save({ ...current, state: "quarantined" });
    const before = repository.get(installId)!;
    const refused = await request(upgrade, "POST", {});
    assert.equal(refused.status, 409);
    const reason = runWithLocale("zh", () => uiText.text("workbench.plugin-runtime.error.upgrade-blocked"));
    assert.deepEqual(await refused.json(), { error: reason, code: "plugin.state_invalid" });
    assert.equal(repository.get(installId)!.manifest_digest, before.manifest_digest);
  });
});
