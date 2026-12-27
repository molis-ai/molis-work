import { pageText } from "./fixtures/page-text.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { installHostUiText, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { projectGuidanceActions as g } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { createProjectGuidance } from "@molis-ai/molis-work-module-projects";
import { LocalSqliteJournal } from "@molis-ai/molis-work-storage";
import { bindActionClient, presentActionResult, validActionResultView, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { randomUUID } from "node:crypto";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { typedActionClient } from "./fixtures/typed-actions.js";
import { projectGuidancePrompt } from "@molis-ai/molis-work-service-prompts";

/*
 * A project's guidance is the platform's (specs/plugin-equal-standing/contract-design.md §9, PEQ-01): receipts, revisions, prompt text,
 * scope and live policy under `projects.guidance.*` and the `projects:guidance` permission. Only the person writes it; the Assistant, an
 * Agent or a workflow proposes and the person decides; a connected MCP client only reads (user 2026-12-06, C-05).
 */
test("guidance action consumers preserve original receipts, revisions, prompt text, scope and policy", async () => {
  const home = await mkdtemp(join(tmpdir(), "project-guidance-actions-"));
  const project = await withCatalog({ homeDirectory: home }, c => c.createProject({ display_name: "Guidance", actor_id: "user" }));
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  let blocked = false;
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, actionAvailability: (_caller, action) =>
    blocked && action.capability_id.startsWith("projects.guidance.")
      ? { available: false, code: "actions.plugin_disabled", reason: "说明已停用" } : { available: true } });
  const caller: ActionCallContext = { actor_id: "user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: ["projects:guidance-read", "projects:guidance"] };
  const actions = host.actionClient(ref), bound = bindActionClient(actions, () => caller);
  const input = { kind: "constraint" as const, content: "用户数据只保存在本机。", source_refs: ["project://requirements"], reason: "长期数据边界",
    confirmation_summary: "用户已确认此原文", idempotency_key: "original" };
  try {
    const before = await bound.invoke(g.read, {});
    await assert.rejects(actions.invoke({ ...caller, permissions: [] }, g.add, input), { code: "actions.forbidden" });
    // Reading asks for its own permission, so a connected client reads the guidance only once granted (user 2026-11-18).
    await assert.rejects(actions.invoke({ ...caller, permissions: ["projects:guidance"] }, g.read, {}), { code: "actions.forbidden" });
    await assert.rejects(actions.invoke({ ...caller, project_id: "foreign" }, g.add, input), { code: "actions.scope_mismatch" });
    await assert.rejects(actions.invoke({ ...caller, project_id: "foreign" }, g.read, {}), { code: "actions.scope_mismatch" });
    assert.deepEqual(await bound.invoke(g.read, {}), before);
    const legacy = await bound.invoke(g.add, input);
    assert.equal(legacy.replayed, false);
    const replayed = await bound.invoke(g.add, input);
    assert.deepEqual(replayed, { ...legacy, replayed: true });
    // W1-b: naming the person in the input is dropped before the handler, so it is the Runtime's plain retry and replays its own entry.
    assert.deepEqual(await bound.invoke(g.add, { ...input, actor_id: "user" } as never), { ...legacy, replayed: true });
    const duplicate = await bound.invoke(g.add, { ...input, idempotency_key: "same-content" });
    assert.equal(duplicate.created, false);
    assert.equal(duplicate.entry.guidance_id, legacy.entry.guidance_id);
    const addView = g.add.action.result_view;
    assert.ok(validActionResultView(addView));
    const link = {
      label: "View project guidance",
      label_text: { owner: "workbench", key: "workbench.action-result.view-guidance" },
      href: `/projects/${encodeURIComponent(project.project_id)}/settings/guidance`,
    };
    for (const result of [legacy, replayed, duplicate]) assert.deepEqual(presentActionResult(addView, result, project.project_id), {
      summary: "Project guidance saved",
      summary_text: { owner: "workbench", key: "workbench.action-result.guidance-saved" },
      text: input.content, link,
    }, "created, replayed and same-content results share a truthful saved-content entry without claiming a new row");
    assert.equal(presentActionResult(addView, duplicate)?.link, undefined, "without the original project context no management link is guessed");
    await assert.rejects(bound.invoke(g.add, { ...input, content: "不同请求" }), { code: "projects.guidance.idempotency_key_reused" });
    const update = { guidance_id: legacy.entry.guidance_id, action: "edit" as const, kind: "constraint" as const, content: "导出前由用户明确确认。",
      source_refs: ["project://new-requirements"], reason: "准确说明导出边界", confirmation_summary: "用户确认修改", idempotency_key: "edit" };
    const edited = await bound.invoke(g.update, update);
    assert.equal(edited.entry.revision, 2); assert.equal(edited.entry.updated_by, caller.actor_id);
    assert.deepEqual(await bound.invoke(g.update, update), { ...edited, replayed: true });
    const afterEdit = await bound.invoke(g.read, {});
    assert.equal(afterEdit.entries[0]?.content, update.content);
    assert.deepEqual(new Set(afterEdit.revisions.map(revision => revision.content)), new Set([input.content, update.content]));
    assert.match(projectGuidancePrompt(afterEdit.entries), /导出前由用户明确确认/);
    assert.doesNotMatch(projectGuidancePrompt(afterEdit.entries), /用户数据只保存在本机/);
    // PLIB-15 (S8): the prefix no longer carries a "Project: <name>" line; the board has no name any more and the Host adds no layer to bring it back.
    assert.doesNotMatch(projectGuidancePrompt(afterEdit.entries), /^Project:/m);
    assert.doesNotMatch(projectGuidancePrompt(afterEdit.entries), /Guidance/);
    const change = { guidance_id: legacy.entry.guidance_id, reason: "用户改变项目设置", confirmation_summary: "已确认" };
    const deactivated = await bound.invoke(g.update, { ...change, action: "deactivate", idempotency_key: "off" });
    const disabled = await bound.invoke(g.read, {});
    assert.equal(disabled.entries.length, 0); assert.equal(disabled.inactive_entries.length, 1);
    assert.doesNotMatch(projectGuidancePrompt(disabled.entries), /导出前由用户明确确认/);
    const reactivated = await bound.invoke(g.update, { ...change, action: "restore", idempotency_key: "on" });
    const updateView = g.update.action.result_view;
    assert.ok(validActionResultView(updateView));
    for (const result of [edited, deactivated, reactivated]) assert.deepEqual(presentActionResult(updateView, result, project.project_id), {
      summary: "Project guidance changes saved",
      summary_text: { owner: "workbench", key: "workbench.action-result.guidance-updated" },
      text: update.content, link,
    }, "edit, deactivate and restore point to the original content without claiming deletion or continued activation");
    const restored = await bound.invoke(g.read, {});
    assert.equal(restored.entries[0]?.revision, 4); assert.equal(restored.revisions.length, 4);
    blocked = true;
    await assert.rejects(bound.invoke(g.read, {}), { code: "actions.plugin_disabled" });
    await assert.rejects(bound.invoke(g.add, { ...input, idempotency_key: "denied" }), { code: "actions.plugin_disabled" });
    await assert.rejects(bound.invoke(g.update, { ...update, idempotency_key: "denied" }), { code: "actions.plugin_disabled" });
    await host.close();
    const restarted = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
    try { assert.deepEqual(await restarted.actionClient(ref).invoke(caller, g.read, {}), restored); }
    finally { await restarted.close(); }
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("S-project-guidance: the Assistant, an Agent or a workflow only proposes, MCP only reads, and a proposal is written only when the person accepts it", async () => {
  const home = await mkdtemp(join(tmpdir(), "project-guidance-proposals-"));
  const project = await withCatalog({ homeDirectory: home }, c => c.createProject({ display_name: "Proposals", actor_id: "user" }));
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const permissions = ["projects:guidance-read", "projects:guidance"];
  const person: ActionCallContext = { actor_id: "user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions };
  const agent: ActionCallContext = { actor_id: "runtime:guidance", project_id: project.project_id, audience: "agent", principal: { kind: "assistant" }, permissions };
  const workflow: ActionCallContext = { ...agent, actor_id: "workflow:guidance", audience: "workflow" };
  const mcp: ActionCallContext = { ...agent, actor_id: "mcp:client", audience: "mcp" };
  const actions = typedActionClient(host.actionClient(ref));
  const write = { kind: "constraint" as const, content: "所有导出都由用户发起。", reason: "数据边界", idempotency_key: "direct" };
  // What a refused write leaves: the same entries, revisions and prompt prefix.
  const unchanged = async (before: Awaited<ReturnType<typeof read>>) => {
    const now = await read();
    assert.deepEqual([now.entries, now.inactive_entries, now.revisions], [before.entries, before.inactive_entries, before.revisions]);
  };
  const read = () => actions.invoke(person, g.read, {});
  try {
    const empty = await read();
    // C-05: nothing but the person writes what every Run starts with as the person's own instruction.
    for (const caller of [agent, workflow, mcp]) {
      await assert.rejects(actions.invoke(caller, g.add, write), (error: { code?: string }) => error.code === "actions.forbidden", `${caller.audience} cannot add`);
      await assert.rejects(actions.invoke(caller, g.decide, { proposal_id: "any", decision: "accept" }), (error: { code?: string }) => error.code === "actions.forbidden",
        `${caller.audience} cannot accept a proposal`);
    }
    await assert.rejects(actions.invoke(mcp, g.propose, { action: "add", kind: "constraint", content: "MCP 写的说明", idempotency_key: "mcp" }),
      (error: { code?: string }) => error.code === "actions.forbidden", "a connected MCP client cannot even propose");
    await unchanged(empty);
    assert.equal((await actions.invoke(mcp, g.read, {})).entries.length, 0, "MCP still reads");

    const proposed = await actions.invoke(agent, g.propose, { action: "add", kind: "constraint", content: write.content, reason: "用户提到导出", idempotency_key: "p1" });
    assert.equal(proposed.proposal.proposed_by, agent.actor_id);
    assert.deepEqual(await actions.invoke(agent, g.propose, { action: "add", kind: "constraint", content: write.content, reason: "用户提到导出", idempotency_key: "p1" }),
      { ...proposed, replayed: true });
    const waiting = await read();
    assert.deepEqual(waiting.proposals.map(item => item.proposal_id), [proposed.proposal.proposal_id]);
    assert.equal(waiting.entries.length, 0, "a proposal is not in force");
    assert.doesNotMatch(projectGuidancePrompt(waiting.entries), /所有导出都由用户发起/, "nor in any Run's prefix");

    const accepted = await actions.invoke(person, g.decide, { proposal_id: proposed.proposal.proposal_id, decision: "accept" });
    assert.equal(accepted.applied, "add"); assert.equal(accepted.entry?.created_by, "user");
    const written = await read();
    assert.equal(written.proposals.length, 0);
    assert.match(projectGuidancePrompt(written.entries), /所有导出都由用户发起/);
    await assert.rejects(actions.invoke(person, g.decide, { proposal_id: proposed.proposal.proposal_id, decision: "accept" }), { code: "projects.guidance.proposal_not_found" });

    const off = await actions.invoke(workflow, g.propose, { action: "deactivate", guidance_id: accepted.entry!.guidance_id, idempotency_key: "p2" });
    assert.deepEqual(await actions.invoke(person, g.decide, { proposal_id: off.proposal.proposal_id, decision: "dismiss" }), { decision: "dismiss", entry: null, applied: null });
    await unchanged(written);
    assert.equal((await read()).proposals.length, 0);
    await assert.rejects(actions.invoke(agent, g.propose, { action: "restore", guidance_id: accepted.entry!.guidance_id, idempotency_key: "p3" }),
      { code: "projects.guidance.already_active" }, "a proposal that could not apply is refused when proposed");
    const late = await actions.invoke(agent, g.propose, { action: "deactivate", guidance_id: accepted.entry!.guidance_id, idempotency_key: "p4" });
    await actions.invoke(person, g.update, { action: "deactivate", guidance_id: accepted.entry!.guidance_id, idempotency_key: "off-first" });
    const settled = await actions.invoke(person, g.decide, { proposal_id: late.proposal.proposal_id, decision: "accept" });
    assert.deepEqual([settled.applied, settled.entry?.active], [null, false], "accepting what the person already did settles the proposal and offers no undo");
    assert.equal((await read()).proposals.length, 0);
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("Web settings guidance obeys live read/write policy", async () => {
  const home = await mkdtemp(join(tmpdir(), "project-guidance-http-"));
  const project = await withCatalog({ homeDirectory: home }, async c => {
    const created = await c.createProject({ display_name: "Guidance HTTP", actor_id: "user" });
    c.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" });
    return created;
  });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const denied = new Set<string>();
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, actionAvailability: (_caller, action) =>
    denied.has(action.capability_id) ? { available: false, code: "actions.plugin_disabled", reason: "说明停用", text_key: "common.error.plugin-disabled" } : { available: true } });
  const token = "guidance-control-token-0123456789";
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`, base = `${origin}/projects/${project.project_id}`;
    const request = (path: string, body?: unknown, method = "POST", authorized = true) => fetch(base + path, body === undefined ? {} : {
      method, headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(),
        ...(authorized ? { "x-molis-work-control-token": token } : {}) }, body: JSON.stringify(body),
    });
    const input = { kind: "constraint", content: "所有导出必须由用户发起。", reason: "项目数据边界", idempotency_key: "web-guidance" };
    assert.equal((await request("/api/project-guidance", input, "POST", false)).status, 403);
    const response = await request("/api/project-guidance", input);
    assert.equal(response.status, 200, await response.clone().text());
    const added = await response.json() as { entry: { guidance_id: string; created_by: string }; project_guidance: unknown };
    assert.equal(added.entry.created_by, "web-user");
    assert.deepEqual(await (await request("/api/project-guidance")).json(), added.project_guidance);
    const editPath = `/api/project-guidance/${added.entry.guidance_id}`;
    denied.add(g.update.capability_id);
    const update = { ...input, action: "deactivate", idempotency_key: "off" };
    assert.equal((await request(editPath, update)).status, 403);
    assert.deepEqual(await (await request("/api/project-guidance")).json(), added.project_guidance);
    denied.clear();
    assert.equal((await request(editPath, update)).status, 200);
    assert.notDeepEqual(await (await request("/api/project-guidance")).json(), added.project_guidance, "the deactivated entry is read as changed at once");
    denied.add(g.read.capability_id);
    assert.equal((await request("/api/project-guidance")).status, 403);
    assert.equal((await request("/settings/guidance")).status, 403);
    const savedWithoutRefresh = await request("/api/project-guidance", { ...input, content: "保留恢复记录。", idempotency_key: "saved-without-refresh" });
    assert.equal(savedWithoutRefresh.status, 200);
    const receipt = await savedWithoutRefresh.json() as { created: boolean; project_guidance: unknown; project_guidance_error: string };
    assert.equal(receipt.created, true); assert.equal(receipt.project_guidance, null); assert.equal(receipt.project_guidance_error, pageText("zh")("common.error.plugin-disabled"), "the person sees the shared words for the refusal's code, not the refusal's reason");
    assert.equal(await host.withProject(ref, runtime => createProjectGuidance({ db: runtime.store.db, journal: new LocalSqliteJournal(runtime.store.db),
      requestHash: () => "" }).read(project.project_id).entries[0]?.content), "保留恢复记录。");
    // The person accepts the Assistant's proposal from the page; the write is theirs.
    denied.clear();
    const agent: ActionCallContext = { actor_id: "runtime:web-guidance", project_id: project.project_id, audience: "agent", principal: { kind: "assistant" },
      permissions: ["projects:guidance-read", "projects:guidance"] };
    const proposed = await typedActionClient(host.actionClient(ref)).invoke(agent, g.propose, { action: "add", kind: "convention", content: "周报周五发出。", idempotency_key: "web-proposal" });
    assert.equal((await request(`/api/project-guidance/proposals/${proposed.proposal.proposal_id}`, { decision: "accept" }, "POST", false)).status, 403);
    const decided = await request(`/api/project-guidance/proposals/${proposed.proposal.proposal_id}`, { decision: "accept" });
    assert.equal(decided.status, 200, await decided.clone().text());
    const decision = await decided.json() as { applied: string; entry: { created_by: string }; project_guidance: { proposals: unknown[] } };
    assert.equal(decision.applied, "add"); assert.equal(decision.entry.created_by, "web-user"); assert.deepEqual(decision.project_guidance.proposals, []);
    const badEncoding = await request("/api/project-guidance/%E0%A4%A", update);
    assert.equal(badEncoding.status, 400);
    assert.equal((await badEncoding.json() as { code?: string }).code, "actions.input_invalid");
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("F-hc2-27: /api/project-guidance localizes project_guidance_error for non-zh Accept-Language", async () => {
  installHostUiText();
  const home = await mkdtemp(join(tmpdir(), "project-guidance-i18n-"));
  const project = await withCatalog({ homeDirectory: home }, c => c.createProject({ display_name: "Guidance i18n", actor_id: "user" }));
  const host = new MolisWorkLocalHost({
    homeDirectory: home,
    completeText: null,
    actionAvailability: (_caller, action) =>
      action.capability_id === g.read.capability_id
        ? { available: false, code: "actions.plugin_disabled", reason: "说明停用", text_key: "common.error.plugin-disabled" }
        : { available: true },
  });
  const token = "guidance-i18n-control-token-0123456789";
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const response = await fetch(`${origin}/projects/${project.project_id}/api/project-guidance`, {
      method: "POST",
      headers: {
        origin,
        "accept-language": "en",
        "content-type": "application/json",
        "x-molis-work-control-token": token,
        "x-molis-work-idempotency-key": randomUUID(),
      },
      body: JSON.stringify({
        kind: "constraint",
        content: "Keep local data private.",
        reason: "Data boundary",
        idempotency_key: "i18n-refresh-error",
      }),
    });
    assert.equal(response.status, 200);
    const body = await response.json() as { created: boolean; project_guidance: unknown; project_guidance_error: string };
    assert.equal(body.created, true);
    assert.equal(body.project_guidance, null);
    assert.doesNotMatch(body.project_guidance_error, /说明停用/u);
    assert.ok(body.project_guidance_error.length > 0);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});
