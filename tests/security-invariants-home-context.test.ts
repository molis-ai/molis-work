import { pageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import test from "node:test";
import { contextTool, homeContextHost, homeContextStdio } from "./fixtures/home-context-host.js";
import { changeMcpClientCredential, createMcpClientProof } from "@molis-ai/molis-work-app-local-host/testing";
import { homeStorageTree } from "./fixtures/home-storage-files.js";
import { storageOwnerProcesses } from "./fixtures/home-storage-owner.js";

// Deleting a project opens the observation store and schedules its first retention sweep.
// Flush on both sides so the sweep finishes before comparison and a refused request's queued writes would be visible.
function snapshot(resident: Awaited<ReturnType<typeof homeContextHost>>) {
  resident.host.observation!.layer.flush();
  return homeStorageTree(resident.home);
}

test("S-07 RAC-105-A-09: shipped stdio shares the resident Home for context tools, replay, restart restoration and late panel alias", { timeout: 180_000 }, async t => {
  const peers = storageOwnerProcesses(t), resident = await homeContextHost(t);
  const projects = await resident.catalog({ homeDirectory: resident.home }, async catalog => {
    const one = await catalog.createProject({ display_name: "已有项目", actor_id: "fixture-user" });
    const two = await catalog.createProject({ display_name: "另一个项目", actor_id: "fixture-user" });
    // A terminal the platform started (S-103) for a plugin in the first project: its own work context is bound there. The late alias
    // below is RAC-2565's MCP half: the session a runtime reports through MCP is what the terminal resumes (`tests/security-invariants-plugin-terminal-launch.test.ts`).
    const panel = await catalog.commit(() => catalog.terminalPanels.insert({ panel_id: "plugin-home-context-fixture", install_id: "fixture-install",
      project_id: one.project_id, actor_id: "fixture-user", key: "fixture", subject: "fixture-goal", runtime: "codex", launch_command: "codex",
      launch_args: [], title: "Codex" }, resident.home));
    return { one, two, panel };
  });
  const client = await homeContextStdio(t, { ...resident, panelId: projects.panel.panel_id, workContext: projects.panel.panel_id });
  const peer = await peers.start(join(resident.home, "agent-runtime"));
  assert.deepEqual(await peer.request("acquire"), { code: "storage.owner.busy" });
  const forgedBeforeAlias = await client.callTool({ name: "molis_work_v1_context_bind",
    arguments: { project_id: projects.two.project_id, actor_id: "fixture-user" }, _meta: { "molis-work/sessionId": "refused-native-session" } });
  assert.equal(forgedBeforeAlias.isError, true); assert.match(JSON.stringify(forgedBeforeAlias), /mcp.unexpected_field/);
  assert.equal(await resident.catalog({ homeDirectory: resident.home }, catalog => catalog.terminalPanels.get(projects.panel.panel_id)?.host_session_id), null,
    "a tool-supplied actor is refused before the protocol Session alias writes anything");
  type Resolution = { status: string; connection: { project_id: string } | null };
  assert.equal((await contextTool<Resolution>(client, "context_resolve")).connection?.project_id, projects.one.project_id);
  const switched = await contextTool<Resolution>(client, "context_bind", { project_id: projects.two.project_id });
  assert.equal(switched.connection?.project_id, projects.two.project_id);
  await contextTool(client, "context_unbind", {});
  const workspace = await mkdtemp(join(tmpdir(), "home-context-rejection-workspace-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  // A fresh Session is offered the project this Runtime's other Session was last confirmed to (the panel's switch to the second one).
  const rejection = await homeContextStdio(t, { ...resident, workContext: "fresh-rejection-session", workspace });
  const suggestions = await contextTool<{ suggested_projects: Array<{ project_id: string }> }>(rejection, "context_resolve");
  assert.ok(suggestions.suggested_projects.some(project => project.project_id === projects.two.project_id));
  assert.equal((await contextTool<{ changed: boolean }>(rejection, "context_reject_suggestion", { project_id: projects.two.project_id })).changed, true);
  await rejection.close();
  const input = { display_name: "真正由常驻服务创建", idempotency_key: "create-from-real-stdio" };
  const created = await contextTool<Resolution>(client, "context_create_and_bind", input);
  assert.ok(created.connection);
  assert.equal((await contextTool<Resolution>(client, "context_create_and_bind", input)).connection?.project_id, created.connection.project_id);
  const forged = await client.callTool({ name: "molis_work_v1_context_bind", arguments: { project_id: projects.one.project_id, actor_id: "fixture-user" } });
  assert.equal(forged.isError, true); assert.match(JSON.stringify(forged), /mcp.unexpected_field/);
  await contextTool(client, "context_list_projects", {}, { "molis-work/sessionId": "late-native-session" });
  const persisted = await resident.catalog({ homeDirectory: resident.home }, catalog => ({
    projects: catalog.listProjects(), panel: catalog.terminalPanels.get(projects.panel.panel_id)!,
    events: catalog.listRuntimeContextBindingEvents({ runtime_id: "codex", stable_work_context_id: projects.panel.panel_id, host_declares_stable: true }),
  }));
  assert.equal(persisted.projects.filter(project => project.display_name === input.display_name).length, 1);
  assert.equal(persisted.panel.host_session_id, "late-native-session");
  assert.ok(persisted.events.some(event => event.project_id === created.connection!.project_id && event.actor_id === `runtime:codex:${projects.panel.panel_id}`));
  const deleted = await contextTool<{ deletion: { actor_id: string } }>(client, "project_delete", { project_id: created.connection.project_id, delete_confirmed: true, idempotency_key: "delete-from-real-stdio" });
  assert.equal(deleted.deletion.actor_id, `runtime:codex:${projects.panel.panel_id}`);
  await contextTool(client, "project_delete", { project_id: created.connection.project_id, delete_confirmed: true, idempotency_key: "delete-from-real-stdio" });
  await contextTool(client, "context_bind", { project_id: projects.two.project_id });
  await client.close();
  const restarted = await homeContextStdio(t, { ...resident, workContext: projects.panel.panel_id });
  assert.ok((await restarted.listTools()).tools.some(tool => tool.name === "molis_work_v1_context_resolve"));
  assert.equal((await contextTool<Resolution>(restarted, "context_resolve")).connection?.project_id, projects.two.project_id);
  assert.deepEqual(await peer.request("acquire"), { code: "storage.owner.busy" });
  await restarted.close(); await peer.stop();
});

test("S-03/S-07 RAC-105-A-10: context transport refuses foreign authority, open metadata, stale instances and one-time replay without business writes", { timeout: 60_000 }, async t => {
  const resident = await homeContextHost(t);
  const homeId = createHash("sha256").update(resolve(resident.home)).digest("hex"), endpoint = resident.origin + "/api/internal/action-service";
  const metadata = { runtimeContext: { runtime_id: "codex", stable_work_context_id: "wire-session", host_declares_stable: true } };
  const protocol = { runtimeSessionId: "wire-native", runtimeSessionIdSource: "threadId" };
  const envelope = { operation: "context.tool", home_id: homeId, instance_id: resident.host.instanceId, metadata, protocol, call_id: randomUUID(),
    tool: { name: "molis_work_v1_context_create_and_bind", arguments: { display_name: "forbidden", idempotency_key: "forbidden-create" } } };
  const send = (body: unknown, headers: Record<string, string> = {}, raw?: string) => fetch(endpoint, { method: "POST", headers: {
    origin: resident.origin, "content-type": "application/json", "x-molis-work-control-token": resident.token, "x-molis-work-idempotency-key": randomUUID(),
    "x-molis-work-client-proof": createMcpClientProof(resident.home, "runtime:codex", resident.home, resident.host.instanceId),
    "x-molis-work-operation": typeof (body as { operation?: unknown }).operation === "string" ? (body as { operation: string }).operation : "context.tool", ...headers,
  }, body: raw ?? JSON.stringify(body) });
  const original = snapshot(resident);
  const badHeaders: Record<string, string>[] = [{ origin: "https://foreign.invalid" }, { "x-molis-work-control-token": "wrong-token" }, { "x-molis-work-control-token": "" }];
  for (const headers of badHeaders) assert.equal((await send(envelope, headers)).status, 403);
  for (const patch of [{ actor_id: "fixture-user" }, { database_path: join(resident.home, "projects", "untrusted.db") }, { operation: "sql" }, { operation: ["context.tool"] }, { operation: { toString: "context.tool" } },
    { metadata: { ...metadata, actor_id: "fixture-user" } }, { metadata: { ...metadata, homeDirectory: resident.home } },
    { metadata: { runtimeContext: { ...metadata.runtimeContext, project_id: "forged" } } },
    { metadata: { runtimeContext: { ...metadata.runtimeContext, runtime_id: " " } } },
    { protocol: { ...protocol, actor_id: "fixture-user" } }, { protocol: { ...protocol, runtimeSessionIdSource: "arguments" } },
    { tool: { ...envelope.tool, database_path: "/elsewhere.db" } }, { tool: { name: "arbitrary_tool", arguments: {} } }]) assert.equal((await send({ ...envelope, ...patch })).status, 400);
  const wrongHome = await send({ ...envelope, home_id: "another-home" }); assert.equal(wrongHome.status, 403);
  const replaced = await send({ ...envelope, instance_id: "old-instance" }); assert.equal(replaced.status, 409);
  assert.equal((await send([], {}, undefined)).status, 400);
  assert.equal((await send({}, {}, "{")).status, 400);
  assert.equal((await send({}, {}, " ".repeat(64 * 1024 + 1))).status, 413);
  const key = randomUUID();
  const describe = { operation: "context.describe", home_id: homeId };
  assert.equal((await send(describe, { "x-molis-work-idempotency-key": key })).status, 200);
  assert.equal((await send(describe, { "x-molis-work-idempotency-key": key })).status, 409);
  assert.deepEqual(snapshot(resident), original);
});

test("S-03/S-07 RAC-105-A-GW-02: the retained context deletion gate refuses untrusted requests and only the confirmed service records an actor", { timeout: 60_000 }, async t => {
  const resident = await homeContextHost(t);
  const project = await resident.catalog({ homeDirectory: resident.home }, catalog => catalog.createProject({ display_name: "只能由现行服务删除", actor_id: "fixture-user" }));
  const other = await resident.catalog({ homeDirectory: resident.home }, catalog => catalog.createProject({ display_name: "同一个键不能改删它", actor_id: "fixture-user" }));
  const homeId = createHash("sha256").update(resolve(resident.home)).digest("hex"), endpoint = resident.origin + "/api/internal/action-service";
  const input = { project_id: project.project_id, delete_confirmed: true, idempotency_key: "retained-context-delete" };
  const envelope = { operation: "context.tool", home_id: homeId, instance_id: resident.host.instanceId,
    metadata: { runtimeContext: { runtime_id: "codex", stable_work_context_id: "environment-session", host_declares_stable: true } },
    protocol: { runtimeSessionId: "protocol-session", runtimeSessionIdSource: "threadId" }, call_id: randomUUID(),
    tool: { name: "molis_work_v1_project_delete", arguments: input } };
  const headers = () => ({ origin: resident.origin, "content-type": "application/json", "accept-language": "zh-CN", "x-molis-work-control-token": resident.token, "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-operation": "context.tool",
    "x-molis-work-client-proof": createMcpClientProof(resident.home, "runtime:codex", resident.home, resident.host.instanceId) });
  const post = (body: unknown, extra: Record<string, string> = {}) => fetch(endpoint, { method: "POST", headers: { ...headers(), ...extra }, body: JSON.stringify(body) });
  const original = snapshot(resident);
  for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
    const response = await fetch(endpoint, { method, headers: headers() });
    assert.equal(response.status, 405, method);
  }
  const badHeaders: Record<string, string>[] = [{ "x-molis-work-control-token": "" }, { "x-molis-work-control-token": "wrong-token" }, { origin: "https://foreign.invalid" }];
  for (const extra of badHeaders) {
    const response = await post(envelope, extra); assert.equal(response.status, 403);
    assert.equal((await response.json() as { code: string }).code, "host.request_refused");
  }
  assert.equal((await post(envelope, { "x-molis-work-idempotency-key": "" })).status, 400);
  for (const [body, status, code] of [
    [{ ...envelope, home_id: "another-home" }, 403, "actions.home_mismatch"],
    [{ ...envelope, instance_id: "old-instance" }, 409, "actions.host_replaced"],
    [{ ...envelope, actor_id: "web-user" }, 400, "actions.input_invalid"],
    [{ ...envelope, metadata: { ...envelope.metadata, actor_id: "web-user" } }, 400, "actions.input_invalid"],
    [{ ...envelope, protocol: { ...envelope.protocol, runtimeSessionId: " " } }, 400, "actions.input_invalid"],
    [{ ...envelope, tool: { ...envelope.tool, arguments: { ...input, actor_id: "web-user" } } }, 400, "mcp.unexpected_field"],
    [{ ...envelope, tool: { ...envelope.tool, arguments: { ...input, delete_confirmed: false } } }, 400, "catalog.delete_confirmation_required"],
    [{ ...envelope, tool: { ...envelope.tool, arguments: { ...input, delete_confirmed: "yes" } } }, 400, "catalog.delete_confirmation_required"],
    [{ ...envelope, tool: { ...envelope.tool, arguments: { ...input, delete_confirmed: undefined } } }, 400, "catalog.delete_confirmation_required"],
  ] as const) {
    const response = await post(body); assert.equal(response.status, status);
    assert.equal((await response.json() as { code: string }).code, code);
  }
  // RAC-105-A-GW-01: the retired URL is no longer an alternative deletion entrance.
  const retired = await fetch(resident.origin + "/api/internal/project-deletion", { method: "POST", headers: headers(),
    body: JSON.stringify({ home_id: homeId, client_id: "runtime:codex", ...input }) });
  assert.equal(retired.status, 400);
  assert.deepEqual(await retired.json(), { error: pageText("zh")("workbench.project-navigation.choose-molis-work-project-first"), code: "actions.project_required", text_key: "workbench.project-navigation.choose-molis-work-project-first" }, "the retired URL reaches the existing generic project guard, never a deletion handler");
  assert.deepEqual(snapshot(resident), original, "every refusal preserved all Home business bytes and wrote no deletion receipt");
  const result = await post(envelope); assert.equal(result.status, 200);
  const response = await result.json() as { result: string };
  const receipt = JSON.parse(response.result) as { deletion: { actor_id: string }; replayed: boolean };
  assert.equal(receipt.deletion.actor_id, "runtime:codex:protocol-session", "the Home-token holder supplies protocol metadata; tool arguments never choose the actor");
  assert.equal(receipt.replayed, false);
  const replay = await post(envelope); assert.equal(replay.status, 200);
  assert.equal((JSON.parse((await replay.json() as { result: string }).result) as { replayed: boolean }).replayed, true);
  const beforeConflict = snapshot(resident);
  const conflict = await post({ ...envelope, tool: { ...envelope.tool, arguments: { ...input, project_id: other.project_id } } });
  assert.equal(conflict.status, 400);
  assert.equal((await conflict.json() as { code: string }).code, "catalog.deletion_idempotency_conflict");
  assert.deepEqual(snapshot(resident), beforeConflict, "reusing the deletion key for another project does not delete or record anything");
});

test("S-07 a connection tool is the registered client's own: none without its proof, none for another client, and none once its connection is removed", { timeout: 60_000 }, async t => {
  const resident = await homeContextHost(t), homeId = createHash("sha256").update(resolve(resident.home)).digest("hex");
  await resident.catalog({ homeDirectory: resident.home }, catalog => catalog.createProject({ display_name: "移除后看不到", actor_id: "fixture-user" }));
  changeMcpClientCredential(resident.home, "runtime:claude", "connect");
  const call = async (operation: string, proof: string | null, tool?: object) => {
    const response = await fetch(resident.origin + "/api/internal/action-service", { method: "POST", headers: { origin: resident.origin, "content-type": "application/json",
      "x-molis-work-control-token": resident.token, "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-operation": operation,
      ...(proof ? { "x-molis-work-client-proof": proof } : {}) }, body: JSON.stringify({ operation, home_id: homeId,
        ...(operation === "context.describe" ? {} : { instance_id: resident.host.instanceId, call_id: randomUUID(), ...(tool ? { tool } : {}),
          metadata: { runtimeContext: { runtime_id: "codex", stable_work_context_id: "one-session", host_declares_stable: true } }, protocol: { runtimeSessionId: null, runtimeSessionIdSource: null } }) }) });
    return { status: response.status, text: await response.text() };
  };
  const proofOf = (client: string) => createMcpClientProof(resident.home, client, resident.home, resident.host.instanceId);
  const list = { name: "molis_work_v1_context_list_projects", arguments: {} }, create = { name: "molis_work_v1_context_create_and_bind", arguments: { display_name: "不该建出来", idempotency_key: "removed" } };
  const projects = () => resident.catalog({ homeDirectory: resident.home }, catalog => catalog.listProjects().map(project => project.display_name));
  assert.match((await call("context.tool", proofOf("runtime:codex"), list)).text, /移除后看不到/u);
  const issued = proofOf("runtime:codex"), before = await projects();
  for (const [operation, tool] of [["context.describe"], ["context.restore"], ["context.alias"], ["context.tool", list], ["context.tool", create]] as const) {
    assert.equal((await call(operation, null, tool)).status, 403, `${operation} without a proof`);
  }
  assert.equal((await call("context.tool", proofOf("runtime:claude"), list)).status, 403, "a client cannot ask as another");
  changeMcpClientCredential(resident.home, "runtime:codex", "remove");
  for (const tool of [list, create]) {
    const refused = await call("context.tool", issued, tool);
    assert.equal(refused.status, 403); assert.doesNotMatch(refused.text, /移除后看不到/u);
  }
  assert.deepEqual(await projects(), before);
});
