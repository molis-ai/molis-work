import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { AGENT_RUNTIME, AGENT_TOOLS, AgentHost } from "@molis-ai/molis-work-service-agent-host";
import {
  applyRunEvent,
  emptyCapabilityMatrix,
  emptyPrologueStreamState,
  isAgentTool,
  RUNTIME_TOOLS_NOT_OFFERED,
  worksOnBoard,
  type PrologueEvent,
} from "@molis-ai/molis-work-service-agent-host/testing";
import { KIT_TOOL_ORIGINS } from "@molis-ai/molis-work-contracts/platform/kit-report";
import { AGENT_HOST_TOOLS, CONVERSATION_HOST_TOOLS, SKILL_TOOLS, type AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { AGENT_ACTIVITY_KINDS, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { testPermissionService } from "./fixtures/test-permissions.js";

// CPK-07 (specs/archive/capability-pack/contract-design.md §5): every Agent tool is in one set in the Agent Host, aligned with the vendored SDK's own
// tools, and a role naming a tool outside it is not available — shown when the plugin is assembled, and refused before a round starts.

const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { CODING_TOOLS, SYSTEM_TOOL_NAMES } = await import(requireSdk.resolve("@prologue/sdk")) as {
  SYSTEM_TOOL_NAMES: readonly string[];
  CODING_TOOLS: Readonly<Record<string, { readonly name: string }>>;
};
// The SDK's coding tools are offered too (`coding.find-symbol`), bound by the round with Work's own runner rather than in the SDK's
// system closed set; the set may name either, and nothing else.
// Only the tool the Host actually provides a runner for: the other coding tools are not offered here.
const PACK_TOOLS: readonly string[] = Object.values(CODING_TOOLS).map(tool => tool.name).filter(name => name === "coding.find-symbol");

test("CPK-07: the tool set matches the SDK's tools — each runtime tool exists there, and each SDK tool is offered or says why not", () => {
  const sdkPackage = JSON.parse(readFileSync(new URL("../horizontal/agent-host/node_modules/@prologue/sdk/package.json", import.meta.url), "utf8")) as { version: string };
  assert.equal(AGENT_RUNTIME.version, sdkPackage.version, "AGENT_RUNTIME.version stays aligned with the vendored @prologue/sdk package version");
  const names = AGENT_TOOLS.map(tool => tool.name);
  assert.equal(new Set(names).size, names.length, "one entry per name");
  assert.deepEqual(names.filter(name => !Object.hasOwn(AGENT_HOST_TOOLS, name)), AGENT_TOOLS.flatMap(({ origin, name }) => origin === "gateway" && name !== "suggest-action" ? [name] : []), "a plugin may write each name but those a round is given by itself");
  assert.deepEqual(Object.keys(AGENT_HOST_TOOLS).filter(name => !names.includes(name)), [], "and no other");
  assert.ok(AGENT_TOOLS.every(tool => (KIT_TOOL_ORIGINS as readonly string[]).includes(tool.origin) && tool.description.length > 0));
  const mapped = AGENT_TOOLS.flatMap(tool => tool.runtime_name ? [tool.runtime_name] : []);
  assert.ok(AGENT_TOOLS.filter(tool => tool.origin === "runtime").every(tool => tool.runtime_name), "a runtime tool names the SDK's tool");
  assert.deepEqual(mapped.filter(name => !SYSTEM_TOOL_NAMES.includes(name) && !PACK_TOOLS.includes(name)), [], "renamed or removed in the SDK: update the set");
  const notOffered = RUNTIME_TOOLS_NOT_OFFERED.map(row => row.runtime_name);
  assert.deepEqual(notOffered.filter(name => !SYSTEM_TOOL_NAMES.includes(name)), [], "a reason for a tool the SDK no longer has");
  assert.deepEqual(notOffered.filter(name => mapped.includes(name)), [], "a tool is offered or not, never both");
  assert.deepEqual(SYSTEM_TOOL_NAMES.filter(name => !mapped.includes(name) && !notOffered.includes(name)), [], "new in the SDK: offer it or say why not");
  assert.ok(RUNTIME_TOOLS_NOT_OFFERED.every(row => row.why.length > 0));
  assert.ok(AGENT_TOOLS.filter(tool => tool.unasked).every(tool => tool.runtime_name), "only a runtime tool can run without asking");
});

test("CPK-07: the contract's two tool lists, and every role of the built-in plugins, name only tools in the set", () => {
  assert.deepEqual([...CONVERSATION_HOST_TOOLS, ...SKILL_TOOLS].filter(name => !isAgentTool(name)), []);
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(probe());
  for (const { manifest } of PAGE_REGISTRATIONS) {
    if (!manifest.agent) continue;
    const named = [...manifest.agent.roles, ...manifest.agent.subagents?.roles ?? []].flatMap(role => role.host_tools ?? []);
    assert.deepEqual(named.filter(name => !isAgentTool(name)), [], manifest.plugin_uuid);
    assert.deepEqual(host.availableRoles("probe", manifest.agent).filter(role => !role.available && role.code === "agent.role_tool_unknown"), [], manifest.plugin_uuid);
  }
});

test("CPK-07: a role or a child role naming a tool outside the set is not available, and its round is refused before the runtime starts", async () => {
  const starts: unknown[] = [];
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(probe(() => { starts.push(1); }));
  const manifest: AgentManifest = { roles: [
    { role_id: "reader", name: "Reader", host_tools: ["read-file", "web-search"] },
    { role_id: "lead", name: "Lead", host_tools: ["read-file"] },
    { role_id: "fine", name: "Fine", host_tools: ["read-file", "search"] }],
    subagents: { parent_role_ids: ["lead"], roles: [{ role_id: "child", name: "Child", parent_role_ids: ["lead"], host_tools: ["read"] }] } };
  const roles = host.availableRoles("probe", manifest);
  assert.deepEqual(roles.map(role => [role.role_id, role.available]), [["reader", false], ["lead", false], ["fine", true]]);
  assert.equal(roles[0]!.available, false);
  assert.equal(roles[1]!.available, false);
  assert.match(roles[0]!.reason, /web-search/, "the reason names the tool");
  assert.match(roles[1]!.reason, /\bread\b/, "the SDK's own name is not a role's name for it");
  await assert.rejects(host.start("probe", { session: { session_id: "s", runtime_id: "probe" }, project_id: "p", plugin_id: "io.example", install_id: "i",
    actor_id: "tester", task: "读", role_id: "reader", directory: { canonical_path: "/tmp/x", realpath_verified: true } },
  { manifest, authorizedDirectories: ["/tmp/x"] }), { code: "agent.role_tool_unknown", text_key: "common.error.invalid" });
  assert.equal(starts.length, 0);
});

function probe(started: () => void = () => undefined): AgentRuntimeAdapter {
  const capabilities = emptyCapabilityMatrix();
  const unused = () => { throw new Error("Not used by this fixture"); };
  return { descriptor: { runtime_id: "probe", display_name: "probe", provider_version: "1.0.0", capabilities },
    async health() { return { ok: true, status: "ready", message: "就绪" }; },
    createSession: unused, read: unused, observe: unused, control: unused, readCommandOutput: unused, readSession: unused,
    async start() { started(); return unused(); } };
}

test("the tools that work on the task board are marked once in the set: a round offered any of them, dispatching or delegating included, is told how the board is used", () => {
  const board = AGENT_TOOLS.filter(tool => tool.board).map(tool => tool.name).sort();
  // Opening, planning and revising the conversation board's cells, reading or reporting a step, waiting on one, and handing work out, to a child role (dispatch-subagent) or to a separate work (delegate-work).
  assert.deepEqual(board, ["await-subagents", "board-open", "board-plan", "board-read", "board-report", "board-revise", "board-wait", "check-delegated-work", "delegate-work", "dispatch-subagent",
    "follow-up-delegated-work", "steer-subagent", "step-progress", "stop-delegated-work"]);
  for (const name of board) assert.equal(worksOnBoard([name]), true, name);
  assert.equal(worksOnBoard(["read-file", "find-capabilities", "ask-user", "session-send"]), false, "no board tool, no board text");
  assert.equal(worksOnBoard([]), false);
});

test("62-4B-1d: every tool in the set declares what sort of step it makes, and a recorded call carries it under either of its names", () => {
  for (const tool of AGENT_TOOLS) assert.ok((AGENT_ACTIVITY_KINDS as readonly string[]).includes(tool.activity), tool.name);
  const state = emptyPrologueStreamState();
  const call = (id: string, name: string) => applyRunEvent(state, { type: "tool-call", call: { id, name, input: {} } } as PrologueEvent, null);
  assert.ok(AGENT_TOOLS.some(tool => tool.runtime_name && tool.runtime_name !== tool.name), "some tool has a runtime name of its own");
  for (const tool of AGENT_TOOLS) for (const name of new Set([tool.name, tool.runtime_name ?? tool.name])) {
    call(`${tool.name}:${name}`, name);
    assert.equal(state.activity.at(-1)!.activity_kind, tool.activity, name);
  }
  // The symbol tool runs under one scoped name per code-intelligence scope; its steps carry that name.
  const symbols = AGENT_TOOLS.find(tool => tool.name === "find-symbol")!;
  call("symbol", `${symbols.runtime_name}-project-1`);
  assert.equal(state.activity.at(-1)!.activity_kind, symbols.activity, "a scoped symbol step has the symbol tool's kind");
  call("panel", "surface-act");
  assert.equal(state.activity.at(-1)!.activity_kind, "surface", "the side panel's interface tools are surface steps");
  call("own", "act__notes_write");
  assert.equal(state.activity.at(-1)!.activity_kind, undefined, "a tool the set does not list carries no kind and is read by its name");
});

test("PS-08: context-remaining tool description states that it estimates packaged context without proving compaction", () => {
  const contextTool = AGENT_TOOLS.find(tool => tool.name === "context-remaining");
  assert.ok(contextTool);
  assert.match(contextTool.description, /Estimates current packaged context/i);
  assert.match(contextTool.description, /does not prove compaction or saving/i);
});
