import { declaredPrompts } from "./fixtures/agent-prompts.js";
// The person's after-write checkers (specs/prologue-adoption §6.0p.2): PA-25, and the saving half of PA-26 and PA-28.
// WLHR-04: the public Agent Host contract is the first value import from contracts.
// Running them, the "未检查：工作区授权已撤回" observation and the `./` prefix belong to the executor (A2-2).
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { agentWriteCheckerActions, type AgentWriteChecker, type AgentWriteCheckerList, type AgentWriteCheckerStore } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost, registerAgentHostCapabilities } from "@molis-ai/molis-work-service-agent-host";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { callerPlugin, projectPluginCaller, type CallerPlugin } from "./fixtures/plugin-callers.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const { list, save } = agentWriteCheckerActions;
const NODE: AgentWriteChecker = { checker_id: "node-check", display_name: "Node 语法", executable: "node", args: ["--check", "{file}"], applies_to: [".js", ".mjs"] };
const KEPT = { ...NODE, cwd: "." };
const code = (expected: string) => (error: unknown) => { assert.equal((error as { code?: unknown }).code, expected, String(error)); return true; };

/** A project on a throwaway Home with one workspace the test can authorize and take back, and `plugin` among its plugins when given. */
async function fixture(plugin?: CallerPlugin) {
  const home = await mkdtemp(join(tmpdir(), "write-checkers-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const project = await catalog.createProject({ display_name: "写后检查", actor_id: "web-user" });
  catalog.close();
  const workspace: ProjectWorkspaceRef = { workspace_id: "app", canonical_path: await realpath(home), realpath_verified: true, display_name: "app" };
  let granted: ProjectWorkspaceRef[] = [workspace];
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, workspaceFor: async () => granted[0] ?? null, workspacesFor: async () => granted,
    ...(plugin ? { pluginFixtures: { project: [plugin.definition] } } : {}) });
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const client = host.actionClient(reference);
  const person: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["projects:settings"] };
  return {
    workspace, person,
    grant(rows: ProjectWorkspaceRef[]) { granted = rows; },
    lists: async () => ((await client.invoke(person, list, {})) as { lists: AgentWriteCheckerList[] }).lists,
    save: (input: unknown, caller: ActionCallContext = person) => client.invoke(caller, save, input as never) as Promise<AgentWriteCheckerList>,
    list: (caller: ActionCallContext) => client.invoke(caller, list, {}),
    /** The plugin's call: it carries the caller the Host issued its session (S-15), claiming the person's permissions. */
    asPlugin() { assert.ok(plugin, "the fixture has a plugin"); return projectPluginCaller(host, reference, plugin, person.permissions); },
    async close() { await host.close(); await rm(home, { recursive: true, force: true }); },
  };
}

test("PA-25 the person saves a workspace's checkers from version 1; stale or omitted expected_version succeeds locally (P1-06)", { timeout: 60_000 }, async () => {
  const f = await fixture();
  try {
    assert.deepEqual(await f.lists(), [{ workspace_id: "app", version: 0, checkers: [] }]);
    const first = await f.save({ workspace_id: "app", expected_version: 0, checkers: [NODE] });
    assert.deepEqual(first, { workspace_id: "app", version: 1, checkers: [KEPT] }, "an omitted deadline stays omitted in the saved list");
    const checkers = [{ ...NODE, timeout_ms: 240_001 }, { ...NODE, checker_id: "quick", timeout_ms: 1 }];
    const second = await f.save({ workspace_id: "app", expected_version: 1, checkers });
    assert.deepEqual(second, { workspace_id: "app", version: 2, checkers: checkers.map(checker => ({ ...checker, cwd: "." })) });
    assert.deepEqual(await f.lists(), [second], "both explicit durations survive a read");
    // P1-06 (Decision 88): single-user local save succeeds with stale or omitted expected_version (LWW).
    const third = await f.save({ workspace_id: "app", expected_version: 1, checkers: [] });
    assert.deepEqual(third, { workspace_id: "app", version: 3, checkers: [] });
    const fourth = await f.save({ workspace_id: "app", checkers: [NODE] });
    assert.deepEqual(fourth, { workspace_id: "app", version: 4, checkers: [KEPT] });
    assert.deepEqual(await f.lists(), [fourth]);
  } finally { await f.close(); }
});

test("PA-25 no model's tool, MCP client, workflow or plugin reads or changes them, nor a person without the settings permission", { timeout: 60_000 }, async () => {
  assert.deepEqual(save.action.audiences, ["user"]);
  assert.deepEqual(save.action.permissions, ["projects:settings"]);
  assert.deepEqual(list.action.audiences, ["user"]);
  // A plugin that holds the settings permission, started by the Host.
  const f = await fixture(callerPlugin("checkers", { "projects:settings": true }));
  try {
    await f.save({ workspace_id: "app", expected_version: 0, checkers: [NODE] });
    const plugin = await f.asPlugin();
    for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
      const caller = audience === "plugin" ? plugin : { ...f.person, audience };
      await assert.rejects(f.save({ workspace_id: "app", expected_version: 1, checkers: [] }, caller), code("actions.forbidden"), audience);
      await assert.rejects(f.list(caller), code("actions.forbidden"), audience);
    }
    await assert.rejects(f.save({ workspace_id: "app", expected_version: 1, checkers: [] }, { ...f.person, permissions: [] }), code("actions.forbidden"));
    assert.deepEqual(await f.lists(), [{ workspace_id: "app", version: 1, checkers: [KEPT] }]);
  } finally { await f.close(); }
});

test("PA-25 a plugin's own route reaching the Host as the plugin is refused, and a call revoked before the save writes nothing", async () => {
  const handlers = new Map<string, (source: unknown, input: unknown, invocation: unknown) => Promise<unknown>>();
  const saved: unknown[] = [];
  const store: AgentWriteCheckerStore = {
    read: async (_project, workspaceId) => ({ workspace_id: workspaceId, version: 0, checkers: [] }),
    save: async (project, workspaceId, version, checkers) => { saved.push([project, workspaceId, version]); return { workspace_id: workspaceId, version: (version ?? 0) + 1, checkers }; },
  };
  const workspace = { workspace_id: "app", canonical_path: "/tmp/app", realpath_verified: true, display_name: "app" };
  registerAgentHostCapabilities({ register(definition, handler) { handlers.set(definition.capability_id, handler as never); return () => {}; } },
    { agentHost: () => new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService({ cautious: ["project"] }) }), projectId: () => "project", authority: () => ({ manifest: { roles: [], prompts: [] }, authorizedDirectories: [] }),
      writeCheckers: async () => ({ workspaces: [workspace], store }) });
  const call = (invocation: Record<string, unknown>) => handlers.get(save.capability_id)!({}, { workspace_id: "app", expected_version: 0, checkers: [NODE] },
    { beforeEffect: async () => {}, assertAuthorityCurrent() {}, ...invocation });
  const plugin = { project_id: "project", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install", actor_id: "web-user", assertActive() {}, declaration: { manifest: {} } };
  await assert.rejects(call({ consumer: "plugin", plugin }), code("actions.forbidden"));
  // The wrapper's own check passes; the one right before the save finds the call revoked.
  let checks = 0;
  await assert.rejects(call({ beforeEffect: async () => { if (++checks > 1) throw new Error("revoked"); } }), /revoked/);
  assert.deepEqual(saved, []);
  await call({});
  assert.deepEqual(saved, [["project", "app", 0]]);
});

test("PA-26 a list is saved only for a workspace authorized now with its real path verified, and kept while the authorization is away", { timeout: 60_000 }, async () => {
  const f = await fixture();
  try {
    await assert.rejects(f.save({ workspace_id: "elsewhere", expected_version: 0, checkers: [NODE] }), code("agent.directory_unauthorized"));
    f.grant([{ ...f.workspace, realpath_verified: false }]);
    await assert.rejects(f.save({ workspace_id: "app", expected_version: 0, checkers: [NODE] }), code("agent.directory_unauthorized"));
    assert.deepEqual(await f.lists(), []);
    f.grant([f.workspace]);
    await f.save({ workspace_id: "app", expected_version: 0, checkers: [NODE] });
    f.grant([]);
    await assert.rejects(f.save({ workspace_id: "app", expected_version: 1, checkers: [] }), code("agent.directory_unauthorized"));
    assert.deepEqual(await f.lists(), []);
    // Authorized again, the list it had is the one it has.
    f.grant([f.workspace]);
    assert.deepEqual(await f.lists(), [{ workspace_id: "app", version: 1, checkers: [KEPT] }]);
  } finally { await f.close(); }
});

test("PA-28 saving drops grants and an environment, and refuses {file} inside other text, twice or missing, an executable with a path, a space or a shell character or one the Host never runs, a nonpositive or fractional millisecond duration and a working directory outside the root, with spaces around it, on a drive or in protected metadata", { timeout: 60_000 }, async () => {
  const f = await fixture();
  try {
    // Each refusal names the rule it breaks; where a message is given, the refusal says what to write instead (§6.0p.11).
    const refused: Array<[Record<string, unknown>, string, string?]> = [
      [{ args: ["--file={file}"] }, "agent.write_checker_invalid", "workbench.write-checkers-refusal.one-file"],
      [{ args: ["{file}", "--file={file}"] }, "agent.write_checker_invalid", "workbench.write-checkers-refusal.file-alone"],
      [{ args: ["{file}", "{file}"] }, "agent.write_checker_invalid"],
      // A command without the file would check the whole project and call that a diagnosis (§6.0p.9).
      [{ args: ["--noEmit"] }, "agent.write_checker_invalid"],
      // The SDK runs a check only by a bare name found on the Host's PATH (S-38).
      [{ executable: "/usr/local/bin/node" }, "agent.write_checker_invalid"],
      [{ executable: "node_modules/.bin/eslint" }, "agent.write_checker_invalid"],
      [{ executable: "./node" }, "agent.write_checker_invalid"],
      [{ executable: "tools\\lint.cmd" }, "agent.write_checker_invalid"],
      [{ executable: ".." }, "agent.write_checker_invalid"],
      [{ executable: " " }, "agent.write_checker_invalid"],
      // The SDK's `prepareCommand` refuses whitespace and shell characters in the executable, and its Host never runs `NEVER_RUN`.
      [{ executable: "npx eslint" }, "agent.write_checker_invalid"],
      [{ executable: "npx\u3000eslint" }, "agent.write_checker_invalid"],
      [{ executable: "eslint " }, "agent.write_checker_invalid"],
      [{ executable: "eslint;rm" }, "agent.write_checker_invalid", "workbench.write-checkers-refusal.program-name"],
      [{ executable: "$HOME" }, "agent.write_checker_invalid"],
      [{ executable: "rm" }, "agent.write_checker_invalid", "workbench.write-checkers-refusal.never-run"],
      [{ executable: "chmod" }, "agent.write_checker_invalid"],
      [{ timeout_ms: 0 }, "actions.input_invalid"],
      [{ timeout_ms: 1.5 }, "actions.input_invalid"],
      [{ applies_to: ["js"] }, "actions.input_invalid"],
      [{ cwd: "../outside" }, "agent.write_checker_invalid"],
      [{ cwd: "tools/../../outside" }, "agent.write_checker_invalid"],
      [{ cwd: "/tmp" }, "agent.write_checker_invalid"],
      [{ cwd: ".git" }, "agent.write_checker_invalid", "workbench.write-checkers-refusal.protected-folder"],
      [{ cwd: "packages/web/node_modules/eslint" }, "agent.write_checker_invalid"],
      [{ cwd: "./.prologue/" }, "agent.write_checker_invalid"],
      // The SDK trims the directory first and refuses a drive: kept as written, these would run elsewhere or not at all.
      [{ cwd: " /etc" }, "agent.write_checker_invalid", "workbench.write-checkers-refusal.relative-folder"],
      [{ cwd: ".git " }, "agent.write_checker_invalid"],
      [{ cwd: "tools " }, "agent.write_checker_invalid"],
      [{ cwd: "C:/x" }, "agent.write_checker_invalid"],
      // What is kept is the normalized directory, so the same holds after normalizing brings the spaces or the drive to an end.
      [{ cwd: "./ /etc" }, "agent.write_checker_invalid", "workbench.write-checkers-refusal.relative-folder"],
      [{ cwd: "./C:/x" }, "agent.write_checker_invalid"],
      // A trailing separator is dropped, as the SDK's is, after these are looked at: it cannot turn a path outside the root,
      // a drive or one with spaces at an end into one that is kept.
      [{ cwd: "/" }, "agent.write_checker_invalid", "workbench.write-checkers-refusal.relative-folder"],
      [{ cwd: "/tmp/" }, "agent.write_checker_invalid"],
      [{ cwd: "../" }, "agent.write_checker_invalid"],
      [{ cwd: "C:/" }, "agent.write_checker_invalid", "workbench.write-checkers-refusal.relative-folder"],
      [{ cwd: "src /" }, "agent.write_checker_invalid", "workbench.write-checkers-refusal.relative-folder"],
      [{ cwd: ".git/" }, "agent.write_checker_invalid", "workbench.write-checkers-refusal.protected-folder"],
    ];
    for (const [change, expected, says] of refused) {
      await assert.rejects(f.save({ workspace_id: "app", expected_version: 0, checkers: [{ ...NODE, ...change }] }), (error: unknown) => {
        code(expected)(error);
        if (says) {
          assert.ok(error instanceof ActionError);
          assert.equal(error.text_key, says);
          assert.deepEqual(error.text_args, { name: NODE.display_name,
            ...(change.executable === "rm" && { program: "rm" }), ...("args" in change && { file: "{file}" }) });
        }
        return true;
      }, JSON.stringify(change));
    }
    await assert.rejects(f.save({ workspace_id: "app", expected_version: 0, checkers: [NODE, { ...NODE, display_name: "又一个" }] }), code("agent.write_checker_invalid"));
    assert.deepEqual(await f.lists(), [{ workspace_id: "app", version: 0, checkers: [] }]);
    // A whole {file}, and paths with spaces and `;`, are kept exactly as written: each is one argument, never a shell's.
    const kept = await f.save({ workspace_id: "app", expected_version: 0,
      checkers: [{ ...NODE, args: ["--config", "a b;c.json", "{file}"], cwd: "./tools", timeout_ms: 123_456 }] });
    assert.deepEqual(kept.checkers, [{ ...KEPT, args: ["--config", "a b;c.json", "{file}"], cwd: "tools", timeout_ms: 123_456 }]);
    // Protected metadata is a whole path segment, not a prefix, and a drive is a letter, a colon and a separator, as in the SDK:
    // directories only named like them are kept.
    const alike = [{ ...NODE, checker_id: "workflows", cwd: ".github/workflows" }, { ...NODE, checker_id: "cache", cwd: "node_modules_cache" },
      { ...NODE, checker_id: "colon", cwd: "C:x" }];
    const likeSaved = await f.save({ workspace_id: "app", expected_version: 1, checkers: alike });
    assert.deepEqual(likeSaved.checkers, alike.map(checker => ({ ...KEPT, ...checker })));
    // The directory is kept the way the SDK gives it back (it drops a trailing separator and reads `./` as `.`): the executor
    // compares it with the written path, so `tools/` kept as it was typed would check no file at all.
    const slashes: Array<[string, string]> = [["tools/", "tools"], ["./", "."], ["tools//", "tools"], ["./tools/", "tools"], ["a/b/", "a/b"]];
    let version = likeSaved.version;
    for (const [typed, stored] of slashes) {
      const saved = await f.save({ workspace_id: "app", expected_version: version, checkers: [{ ...NODE, cwd: typed }] });
      version = saved.version;
      assert.equal(saved.checkers[0]?.cwd, stored, JSON.stringify(typed));
      assert.deepEqual((await f.lists())[0]?.checkers.map(checker => checker.cwd), [stored], JSON.stringify(typed));
    }
    // The SDK runs a check with no environment of the person's choosing and grants it nothing (S-38). Grants and an environment are not in
    // a checker's contract, so (W1-b) they are dropped before the handler: the checker is kept without them, never run with them.
    const bare = await f.save({ workspace_id: "app", expected_version: version, checkers: [{ ...NODE, grants: { network: true }, env_allowlist: ["NODE_OPTIONS"] } as AgentWriteChecker] });
    assert.deepEqual(bare.checkers, [KEPT]);
    assert.deepEqual((await f.lists())[0]?.checkers, [KEPT]);
  } finally { await f.close(); }
});
