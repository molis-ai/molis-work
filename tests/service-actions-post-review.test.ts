import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { homeIntegrationRegistry, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { runActionTool } from "../horizontal/agent-host/dist/adapters/prologue-action-invocation.js";
import { withConnectorProtocols } from "../apps/local-host/dist/connectors/store.js";
import { feedbackFor } from "../horizontal/agent-host/dist/gateway-feedback.js";
import { agentPrompt, declaredPrompts } from "./fixtures/agent-prompts.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaScriptedResponse as reply } from "./fixtures/cognia-model-response.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { toolField } from "./fixtures/connector-assistant-model.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { openTestHome } from "./fixtures/test-home.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

test("a refused account query reaches the person through change-capability and sends only the reviewed request", async t => {
  const { home, host, createProject } = await openTestHome(t);
  await homeIntegrationRegistry(home);
  const project = await createProject("Account query");
  const agent = { ...await host.localPersonContext(project.reference), actor_id: "agent:prologue",
    principal: { kind: "assistant" as const }, audience: "agent" as const };
  const client = host.actionClient(project.reference);
  const catalog = await client.discover(agent);
  const connect = (serviceId: string) => {
    const connectionId = withConnectorConnections(home, store =>
      store.createToken({ serviceId, displayName: "Office " + serviceId, token: "fixture-" + serviceId })).connection_id;
    return (grantedScopes: string[]) => withConnectorProtocols(home, store => store.save({ connectionId, serviceId, protocol: "token", grantedScopes }));
  };
  const grant = connect("notion");
  connect("linear")(["issues:create"]);
  connect("dropbox")(["files.content.read", "files.content.write"]);
  const sent: { url: string; body: string; header?: string }[] = [];
  const half = DEFAULT_ASSISTANT_BUDGETS.observationBytes / 2;
  oauthNetwork(t, (url, { headers, body }) => {
    sent.push({ url, body, header: headers["notion-version"] ?? headers["dropbox-api-arg"] });
    if (url.endsWith("/query")) return Response.json({ results: [{ id: "row", url: "https://example.test",
      properties: { notes: "a".repeat(half) + "original middle value" + "b".repeat(half) + "original last value" },
    }], has_more: false });
    if (url.endsWith("/download")) return new Response("original");
    if (url.endsWith("/graphql")) return Response.json({ data: { issue: { id: "task", identifier: "A-1", title: "Plan", url: "https://example.org/task" } } });
    return Response.json({ results: [], has_more: false, next_cursor: null });
  });

  const owner = { project_id: project.project_id, plugin_id: "caller", install_id: "original", actor_id: "person", role_id: "reader" };
  const observations: string[] = [];
  type Call = { name: string; input: unknown };
  let script: ((tools: string[], messages: unknown) => Call | undefined)[] = [];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const request = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    observations.push(JSON.stringify(request.messages.at(-1)));
    return reply(script.shift()?.(request.tools.map((tool: { name: string }) => tool.name), request.messages));
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const usage: string[] = [];
  const runner = new AgentHost({ reviews: queue, prompts: { ...declaredPrompts, recordUse: use => { usage.push(use.key); } } });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "molis.test.query", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only" });
  runner.register(adapter);
  t.after(async () => { await adapter.close(); queue.close(); });

  const start = async (capability_id: string, input: object, retry: "same" | "changed" | "none", fixed = false) => {
    const view = catalog.find(row => row.capability_id === capability_id)!;
    const ref = { capability_id, provider_id: view.provider.provider_id };
    const directory = { canonical_path: home, realpath_verified: true };
    const workspace = fixed ? { directory } : { workspace: "business" as const };
    const session = await adapter.createSession({ ...owner, ...workspace, title: "Query" });
    const authority: AgentStartAuthority = { authorizedDirectories: [home],
      manifest: { roles: [{ role_id: owner.role_id, name: "Reader", prompts: ["base"], host_tools: [],
        ...fixed ? { execution: "workspace-write" as const } : { workspace: "business" as const, execution: "operate" as const } }] },
      prompts: [agentPrompt("base", "Use the selected action.", { layer: "base" })],
      actions: async () => ({ discover: async () => [view],
        prepareReview: async (row, fields) => host.prepareActionReview(agent, row, fields, project.reference),
        invoke: (action, fields, signal, _, review) => client.invoke({ ...agent, signal, reviewed_account: review?.reviewedAccount }, action, fields) }),
    };
    observations.length = 0;
    usage.length = 0;
    script = [tools => fixed ? { name: tools.find(name => name.startsWith("molis-action-"))!, input }
      : { name: "read-capability", input: { ...ref, input } }];
    if (retry !== "none") script.push(tools => ({ name: tools.find(name => name === "change-capability")!,
      input: { ...ref, input: retry === "same" ? input : { query: "different" } } }));
    if (capability_id === "notion.data-source.query") {
      let result: { id: string; units: number } | undefined;
      const read = (offset: number) => result && { name: "read-round-text", input: { id: result.id, offset, length: 500 } };
      script.push((_, messages) => {
        const id = toolField(messages, "id"), units = toolField(messages, "units");
        if (typeof id !== "string" || typeof units !== "number") return;
        result = { id, units };
        return read(Math.floor(units / 2) - 200);
      }, () => result && read(result.units - 300), () => {
        grant([]); // Change the selection that authorized the original query before another page is read.
        return read(half - 50);
      });
    }
    const run = await runner.start("prologue", { ...owner, ...workspace, session, task: "Query",
      ...fixed ? { action_tools: [ref] } : { action_gateway: true } }, authority);
    const done = async () => isTerminalAgentPhase((await adapter.read(run.ref)).phase);
    const pending = () => queue.list(project.project_id, "pending").find(row => row.run?.run_id === run.ref.run_id);
    const finish = async () => {
      await until(done);
      assert.equal((await adapter.read(run.ref)).phase, "completed", JSON.stringify(observations));
      assert.equal(pending(), undefined);
      const accountReplies = usage.filter(key => key.startsWith("system:agent-host/tool.feedback.account-"));
      assert.deepEqual(accountReplies, retry === "none" ? [] : [
        "system:agent-host/tool.feedback.account-review",
        ...(retry === "changed" ? ["system:agent-host/tool.feedback.account-read-first"] : []),
      ], "the SDK continuation used only the applicable account instructions");
    };
    if (retry !== "same") { await finish(); return; }
    const review = await until(async () => {
      const held = pending();
      if (!held && await done()) assert.fail(JSON.stringify(observations));
      return held;
    });
    for (const value of ["service.review_required", "change-capability", capability_id, ref.provider_id]) {
      assert.ok(observations[1]?.includes(value), JSON.stringify(observations));
    }
    assert.deepEqual([...sent], []);
    if (review.document.kind !== "tool-operation") assert.fail("Expected the account review card");
    const fields = review.document.fields;
    const site = fields.find(field => field.key === "site")!.value;
    const body = fields.find(field => field.key === "content")!.value;
    await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" });
    await finish();
    return { site, body };
  };

  const search = "notion.content.search", input = { query: "收入 & plans" };
  const url = "https://api.notion.com/v1/search";
  const card = await start(search, input, "same");
  assert.deepEqual(card, { site: "POST " + url + "\nnotion-version: 2026-12-01", body: JSON.stringify(input) });
  assert.deepEqual(sent.splice(0), [{ url, body: card!.body, header: "2026-12-01" }]);
  const view = catalog.find(row => row.capability_id === search)!;
  const control = host.prepareActionReview(agent, view, input, project.reference);
  const stop = new AbortController();
  let kept = false, reviewed = false;
  const cancelled = runActionTool({ signal: stop.signal } as Parameters<typeof runActionTool>[0], undefined, async execution => {
    await execution.invoke({ discover: async () => [view], async invoke(_ref, _fields, _signal, _memory, approval) {
      reviewed = approval === control;
      stop.abort();
      return {};
    } }, view, input, { control, view, tool: "change-capability", args: JSON.stringify(input),
      assertChoiceCurrent() {}, automatic: () => undefined, keepLateResult() { kept = true; } });
    return "";
  }, feedbackFor());
  await assert.rejects(cancelled, { code: "CANCELLED" });
  assert.ok(reviewed);
  assert.equal(kept, false);
  grant(["insert_content"]);
  await start(search, input, "changed");
  assert.ok(observations.at(-1)?.includes("actions.gateway_mismatch"), JSON.stringify(observations));
  assert.ok(observations.at(-1)?.includes("service.review_required"));
  assert.deepEqual([...sent], []);

  const file = { path: "/note.txt" }, download = "https://content.dropboxapi.com/2/files/download";
  const fixedCard = await start("dropbox.file.read", file, "same", true);
  assert.deepEqual(fixedCard, { site: "POST " + download + "\nDropbox-API-Arg: " + JSON.stringify(file), body: "" });
  assert.deepEqual(sent.splice(0), [{ url: download, body: "", header: JSON.stringify(file) }]);

  for (const fixed of [false, true]) {
    grant(["insert_content"]);
    await start("notion.data-source.query", { data_source_id: "sales" }, "same", fixed);
    assert.deepEqual(sent.splice(0), [{ url: "https://api.notion.com/v1/data_sources/sales/query", body: "{}", header: "2026-12-01" }]);
    assert.ok(observations[2]?.includes("read-round-text"), "approved read supplies a round reference");
    assert.ok(observations[3]?.includes("original middle value"), "the SDK can read the omitted middle");
    assert.ok(observations[4]?.includes("original last value"), "the SDK can read the end");
    const denied = observations[5] ?? "";
    assert.match(denied, /account_unavailable/);
    assert.ok(!denied.includes("original middle value"), "a stale review cannot serve pages");
  }

  grant([]);
  await start(search, input, "none");
  assert.deepEqual(sent.splice(0), [{ url, body: JSON.stringify(input), header: "2026-12-01" }]);
  await start("linear.task.read", { id: "A-1" }, "none");
  assert.deepEqual(sent.map(item => item.url), ["https://api.linear.app/graphql"]);
  assert.deepEqual(JSON.parse(sent[0]!.body).variables, { id: "A-1" });
});
