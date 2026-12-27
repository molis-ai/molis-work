import { oauthNetwork, type OAuthNetworkAnswer } from "./fixtures/oauth-network.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ActionError, bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_ACTIONS, ARTIFACT_ACTION_PERMISSIONS, ARTIFACTS_PROVIDER_ID, artifactsActions as a, type ArtifactImportResult } from "@molis-ai/molis-work-module-artifacts";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { openAssetBlobStore, resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { withBody } from "./fixtures/artifacts.js";
import { artifactActionProvider, projectActionAvailability } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { serveTestHost } from "./fixtures/test-home.js";
import { initializeBoard } from "./fixtures/goals-board.js";
import { goalApplicationOf } from "./fixtures/goal-application.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

test("Artifacts share real records through Host and production MCP, preserving fixed versions, authority and restart", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "artifacts-actions-"));
  const policy = projectActionAvailability((options, run) => withCatalog(options, run), home);
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null, actionAvailability: policy,
    workspaceFor: async () => ({ workspace_id: "fixture", display_name: "fixture", canonical_path: await realpath(home), realpath_verified: true }) });
  const withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  try {
    await withCatalog({ homeDirectory: home }, async catalog => {
      const project = await catalog.createProject({ display_name: "Artifact actions", actor_id: "owner" });
      catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "owner" });
      assert.throws(() => catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: "artifacts", actor_id: "owner" }),
        (error: unknown) => error instanceof Error && "code" in error && error.code === "catalog.plugin_not_found", "the platform has no project Plugin membership");

      // The Home is served so that the MCP client's grants are saved the way a person saves them; this file keeps its own host (it needs `src` imports of the provider).
      const served = await serveTestHost(t, { home, host });
      const ref = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
      const caller: ActionCallContext = { actor_id: "owner", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ARTIFACT_ACTION_PERMISSIONS };
      const client = host.actionClient(ref), bound = bindActionClient(client, () => caller);
      const clients: Client[] = [];
      const connect = async (identity: string) => {
        const sdk = new Client({ name: "untrusted-name", version: "1" }); clients.push(sdk);
        await sdk.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx",
          fileURLToPath(new URL("./fixtures/production-action-mcp-server.ts", import.meta.url)), home, project.project_id, identity, project.database_path, served.origin], stderr: "pipe" }));
        return sdk;
      };
      try {
        // RAC-1040 (PG-077): the 成果库 is the platform's provider (`system`, no plugin id); the id is the one it was called by as a plugin.
        const directory = (await client.discover(caller)).filter(row => row.provider.provider_id === ARTIFACTS_PROVIDER_ID);
        assert.deepEqual(directory.map(row => row.capability_id).sort(), ARTIFACT_ACTIONS.map(row => row.capability_id).sort());
        for (const row of directory) {
          assert.equal(row.provider.kind, "system"); assert.equal(row.provider.plugin_id, undefined); assert.equal(row.provider.plugin_install_id, undefined);
          assert.equal(row.provider.project_id, project.project_id); assert.equal("words_of" in row.provider, false, "platform text uses the Workbench dictionary");
        }
        const input = { source: "file" as const, filename: "结果.md", content: "# 固定原文\n跨入口保存" };
        const first = await bound.invoke(a.importFile, input);
        const record = (await bound.invoke(a.read, { reference: { version_uuid: first.version_uuid } })).selected!;
        assert.equal(record.created_by, "owner"); assert.equal(record.scope, "personal");
        assert.deepEqual(JSON.parse((await bound.invoke(a.export, { reference: { version_uuid: first.version_uuid } })).content), record);
        assert.equal((await bound.invoke(a.importFile, input)).reused, true);
        assert.equal((await bound.invoke(a.browser, {})).versions.length, 1);
        // W3-02-G1-05: the subject reader accepts only an exact version; the refused input changes no saved artifact.
        await assert.rejects(bound.invoke(a.subject, { subject_id: first.artifact_id }), {
          code: "actions.input_invalid", text_key: "common.error.invalid",
        });
        assert.equal((await bound.invoke(a.browser, {})).versions.length, 1);
        await assert.rejects(client.invoke({ ...caller, permissions: ["artifacts:read"] }, a.importFile, input), { code: "actions.forbidden" });
        await assert.rejects(client.invoke({ ...caller, project_id: "other" }, a.read, { reference: { version_uuid: first.version_uuid } }), { code: "actions.scope_mismatch" });
        await assert.rejects(client.invoke({ ...caller, permissions: ["artifacts:read", "artifacts:write"] }, a.importExternal,
          { source: "notion", url: "https://www.notion.so/11223344556677889900112233445566" }), { code: "actions.forbidden" });
        // An author, producer or scope named in the input is dropped before the import: the same file is the caller's own, reused as it was.
        for (const authority of [{ actor_id: "intruder" }, { producer: { plugin_id: "other" } }, { scope: "team_project" }]) {
          const again = await bound.invoke(a.importFile, { ...input, ...authority } as never);
          assert.deepEqual([again.version_uuid, again.artifact_id, again.version, again.reused], [first.version_uuid, first.artifact_id, first.version, true], JSON.stringify(authority));
        }
        assert.deepEqual((await bound.invoke(a.read, { reference: { version_uuid: first.version_uuid } })).selected, record);
        assert.equal((await bound.invoke(a.browser, {})).versions.length, 1);
        await writeFile(join(home, "result.txt"), "原始文件字节\n");
        assert.equal(Buffer.from((await bound.invoke(a.projectReference, { reference: "project://result.txt" })).content_base64, "base64").toString(), "原始文件字节\n");
        await assert.rejects(bound.invoke(a.projectReference, { reference: "project://../outside.txt" }),
          { code: "host.project_reference_invalid", text_key: "workbench.project.error.relative-path" });
        // A root named in the input is dropped: the reference still resolves inside the project's own folder.
        assert.equal(Buffer.from((await bound.invoke(a.projectReference, { reference: "project://result.txt", projectRoot: "/" } as never)).content_base64, "base64").toString(), "原始文件字节\n");
        await host.closeProject(ref);
        assert.deepEqual((await bound.invoke(a.read, { reference: { version_uuid: first.version_uuid } })).selected, record);

        const view = (definition: { capability_id: string }) => directory.find(row => row.capability_id === definition.capability_id)!;
        await served.grant("runtime:writer", project.project_id, [a.importFile, a.read, a.browser, a.export].map(view));
        const sdk = await connect("writer");
        assert.ok((await sdk.listTools()).tools.some(tool => tool.name === molisWorkActionToolName(a.importFile)));
        const result = await sdk.callTool({ name: molisWorkActionToolName(a.importFile), arguments: { ...input, content: "MCP 原文" },
          _meta: { actor_id: "forged", project_id: "other" } });
        assert.equal(result.isError, false, JSON.stringify(result));
        const saved = result.structuredContent as unknown as ArtifactImportResult;
        const exact = { version_uuid: saved.version_uuid };
        const mcpRecord = (await bound.invoke(a.read, { reference: exact })).selected!;
        assert.equal(mcpRecord.created_by, "runtime:writer");
        assert.equal((mcpRecord.payload as { content: string }).content, "MCP 原文");
        const read = await sdk.callTool({ name: molisWorkActionToolName(a.read), arguments: { reference: exact } });
        assert.deepEqual((read.structuredContent as any).selected, mcpRecord);
        const stranger = await connect("stranger");
        assert.equal((await stranger.callTool({ name: molisWorkActionToolName(a.read), arguments: { reference: exact } })).isError, true);
        await served.revoke("runtime:writer", project.project_id, [view(a.importFile)]);
        assert.equal((await sdk.callTool({ name: molisWorkActionToolName(a.importFile), arguments: { ...input, content: "撤权后不能保存" } })).isError, true);
        assert.equal((await bound.invoke(a.browser, {})).versions.length, 2);
        // RAC-1044 (PG-077, D1): the project's plugin list gates the plugins' actions and no longer the 成果库's, which the platform provides.
        // The witness is Pages, which this project added (batch 107: no longer personal) and then takes out: its actions are refused here.
        const isPages = (row: { provider: { plugin_id?: string } }) => row.provider.plugin_id === "94020ba8-1177-4976-a21a-f2ee58b702e2";
        const person = await host.localPersonContext(ref);
        const shown = (await client.discover(person)).filter(row => isPages(row) && row.availability.available).map(row => row.capability_id);
        assert.throws(() => catalog.removeProjectPlugin({ project_id: project.project_id, plugin_id: "artifacts", actor_id: "owner" }),
          (error: unknown) => error instanceof Error && "code" in error && error.code === "catalog.plugin_not_found");
        catalog.removeProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "owner" });
        const without = await client.discover(person);
        assert.ok(without.filter(row => row.provider.provider_id === ARTIFACTS_PROVIDER_ID).every(row => row.availability.available), "every 成果库 action is still available");
        assert.deepEqual((await bound.invoke(a.read, { reference: exact })).selected, mcpRecord);
        // Taken out, its instance in this partition stops (batch 107): what is left of it in the directory is refused as disabled.
        const left = without.filter(row => isPages(row) && shown.includes(row.capability_id));
        assert.ok(shown.length > 0 && left.every(row => !row.availability.available && row.availability.code === "actions.plugin_disabled"),
          "a plugin's own action in the same project is still refused: the plugin list gates plugins");
        catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "owner" });
        assert.throws(() => catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: "artifacts", actor_id: "owner" }),
          (error: unknown) => error instanceof Error && "code" in error && error.code === "catalog.plugin_not_found", "the platform has no project Plugin membership");
      } finally {
        await Promise.all(clients.map(value => value.close())); await served.close();
      }
    });
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("external Artifact import checks live authority and plugin state after fetching and before saving", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "artifacts-await-"));
  const keys = ["MOLIS_WORK_SECRET_BACKEND", "MOLIS_WORK_ENCRYPTION_KEY"] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  process.env.MOLIS_WORK_ENCRYPTION_KEY = Buffer.alloc(32, 19).toString("base64");
  resetSecretStoreCache();
  let enabled = true;
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null,
    actionAvailability: () => enabled ? { available: true } : { available: false, code: "actions.plugin_disabled", reason: "已停用" } });
  const ref = molisWorkHostProjectReference({ databasePath: join(home, "project.sqlite"), projectId: "project" });
  const caller: ActionCallContext = { actor_id: "owner", project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ARTIFACT_ACTION_PERMISSIONS };
  const client = typedActionClient(host.actionClient(ref));
  let answer: OAuthNetworkAnswer;
  oauthNetwork(t, (url, init) => answer(url, init));
  try {
    await initializeBoard(host, ref, { actor_id: "owner", idempotency_key: "init" });
    withConnectorConnections(home, store => store.createToken({ serviceId: "google-drive", displayName: "Google Drive", token: "fixture-only-token" }));
    for (const mode of ["revoked", "disabled", "cancelled", "success"] as const) {
      let enter!: () => void, release!: () => void, allowed = true;
      const entered = new Promise<void>(resolve => { enter = resolve; });
      const released = new Promise<void>(resolve => { release = resolve; });
      answer = async (url, init) => {
        assert.equal(new Headers(init.headers).get("authorization"), "Bearer fixture-only-token");
        if (!String(url).includes("/export?")) return Response.json({ id: "fixtureDocument12345", name: "外部原文", mimeType: "application/vnd.google-apps.document" });
        enter(); await released;
        return new Response("真实等待后的文档内容");
      };
      const controller = new AbortController();
      const pending = client.invoke({ ...caller, signal: controller.signal, validate_authority: async () => {
        if (!allowed) throw new ActionError("mcp.action_revoked", "撤权", { text_key: "" });
      } }, a.importExternal, { source: "google-docs", url: "https://docs.google.com/document/d/fixtureDocument12345/edit" });
      const rejection = mode === "success" ? null : assert.rejects(pending, mode === "revoked" ? { code: "mcp.action_revoked" }
        : mode === "disabled" ? { code: "actions.plugin_disabled" } : { name: "AbortError" });
      await entered;
      if (mode === "revoked") allowed = false;
      if (mode === "disabled") enabled = false;
      if (mode === "cancelled") controller.abort();
      release();
      if (rejection) await rejection; else await pending;
      enabled = true;
      const rows = await client.invoke(caller, a.browser, {});
      assert.equal(rows.versions.length, mode === "success" ? 1 : 0);
    }
  } finally {
    await host.close(); resetSecretStoreCache();
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
    await rm(home, { recursive: true, force: true });
  }
});

for (const stop of ["withdraw", "cancel"] as const) test(`Artifact imports stay concurrent and ${stop} before commit cannot save a late document`, { timeout: 30_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "artifact-import-execution-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const ref = molisWorkHostProjectReference({ databasePath: join(home, "project.sqlite"), projectId: "project" });
  try {
    await host.withProject(ref, async runtime => {
      goalApplicationOf(runtime).initializeBoard({ project_id: "project", actor_id: "owner", idempotency_key: "init" });
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), controller = new AbortController();
      const service = new ActionService(undefined, { beforeEffect: async caller => {
        if (caller.actor_id === "slow") { entered.resolve(); await release.promise; }
      } });
      const dispose = service.registerProvider(artifactActionProvider(runtime, { homeDirectory: home }));
      const caller: ActionCallContext = { actor_id: "slow", project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ARTIFACT_ACTION_PERMISSIONS };
      const html = { source: "file", filename: "slow.html", content: "<p>Slow document</p>" };
      const pending = service.invoke({ ...caller, signal: controller.signal }, a.importFile, html);
      const rejected = assert.rejects(pending, stop === "cancel" ? { name: "AbortError" } : { code: "actions.provider_changed" });
      let fast: Promise<unknown> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await entered.promise;
        assert.equal(a.importExternal.action.scheduling, "concurrent");
        fast = service.invoke({ ...caller, actor_id: "fast" }, a.importFile, { source: "file", filename: "fast.txt", content: "Fast document" });
        const result = await Promise.race([fast, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 2_000); })]) as ArtifactImportResult | null;
        assert.ok(result, "a waiting import must not occupy the project's serial write queue");
        if (stop === "withdraw") dispose(); else controller.abort();
        release.resolve(); await rejected;
        const rows = runtime.artifacts.query.listArtifacts("project");
        assert.equal(rows.length, 1); assert.equal(rows[0]!.artifact_id, result.artifact_id);
        const saved = runtime.artifacts.query.getArtifactVersion("project", result)!;
        assert.equal((withBody(home, saved).payload as Record<string, unknown>).content, "Fast document");
        // The late import keeps no body either (batch 111-3b): the only asset is the saved version's.
        assert.deepEqual(openAssetBlobStore(home).bytesByOwner().map(row => [row.owner, row.bytes]), [["system.artifacts", saved.size_bytes]]);
      } finally {
        clearTimeout(timer); controller.abort(); release.resolve();
        await Promise.allSettled([pending, rejected, ...(fast ? [fast] : [])]); dispose();
      }
    });
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});
