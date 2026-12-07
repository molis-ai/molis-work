import { changeMcpClientCredential } from "@molis-ai/molis-work-app-local-host";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { MolisWorkProjectCatalog } from "@molis-ai/molis-work-app-local-host";
import { gitActions, gitManifest } from "@molis-ai/molis-work-plugin-git";
import { diffActions } from "@molis-ai/molis-work-plugin-diff";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { MolisWorkLocalHost, molisWorkHostProjectReference, recordInstallConsent } from "@molis-ai/molis-work-app-local-host";
import { projectActionAvailability } from "@molis-ai/molis-work-app-local-host";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { allowClientActions, clientGrants } from "./fixtures/mcp-client-grants.js";
import { serveTestHost } from "./fixtures/test-home.js";

test("headless runtime companions are discovered and called by the official MCP client with live project and client grants", { timeout: 120_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "companion-actions-"));
  let workspaceReads = 0, completions = 0;
  const host = new MolisWorkLocalHost({ homeDirectory: home,
    actionAvailability: projectActionAvailability((options, operation) => withCatalog(options, operation), home),
    workspaceFor: async () => { workspaceReads++; return null; },
    completeText: async () => { completions++; throw new Error("Discovery must not call a model"); },
  });
  const withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, options =>
    MolisWorkProjectCatalog.open(options)).withCatalog);
  try {
    await withCatalog({ homeDirectory: home }, async catalog => {
      const project = await catalog.createProject({ display_name: "Headless companions", actor_id: "owner" });
      // Git embeds Diff, and nothing else in this project does: taking Git out takes Diff's actions with it.
      catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: "git", actor_id: "owner" });
      // The person turned Git on, as its plugin switch records it (batch 113 P3): Git runs commands, which pass only on the stored allow that
      // switch writes. The catalog was written directly above; this is that press.
      await recordInstallConsent(host.permissions!.service, gitManifest, project.project_id, { principal: { kind: "human", entry: "workbench" }, project_id: project.project_id });
      const served = await serveTestHost(null, { home, host });
      const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
      const caller: ActionCallContext = { actor_id: "runtime:reader", project_id: project.project_id, audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:reader" }, permissions: ["artifact:read"] };
      const client = host.actionClient(reference), clients: Client[] = [];
      const connect = async (identity: string) => {
    changeMcpClientCredential(home, `runtime:${identity}`, "connect");
        const sdk = new Client({ name: "untrusted", version: "1" }); clients.push(sdk);
        const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx",
          fileURLToPath(new URL("./fixtures/production-action-mcp-server.ts", import.meta.url)), home, project.project_id, identity, project.database_path, served.origin], stderr: "pipe" });
        let errors = ""; transport.stderr?.on("data", chunk => { errors += String(chunk); });
        try { await sdk.connect(transport); } catch (error) { throw new Error(`${String(error)}\n${errors}`); }
        return sdk;
      };
      try {
        await assert.rejects(async () => client.discover({ ...caller, project_id: "wrong" }), { code: "actions.scope_mismatch" });
        const definitions = [diffActions.compare, diffActions.state];
        const directories = await Promise.all([client.discover(caller), client.discover(caller)]);
        const rows = directories[0].filter(row => definitions.some(def => def.capability_id === row.capability_id));
        assert.equal(rows.length, 2);
        assert.ok(rows.every(row => row.availability.available));
        assert.deepEqual(directories[0], directories[1], "concurrent discovery shares providers");
        assert.equal(workspaceReads, 0); assert.equal(completions, 0);
        const reader = await connect("reader"), stranger = await connect("stranger");
        const compareName = molisWorkActionToolName(diffActions.compare);
        assert.equal((await reader.listTools()).tools.some(tool => tool.name === compareName), false, "discovery does not grant execution");
        // The person turns the reader on in this space and allows its actions; the stranger's switch stays off.
        await allowClientActions(host, caller.actor_id, project.project_id, rows);
        assert.ok((await reader.listTools()).tools.some(tool => tool.name === compareName));
        const fileAction = (await host.inspectActions(caller, reference)).find(row => row.capability_id === gitActions.selectDiff.capability_id)!;
        assert.equal(fileAction.availability.available, false, "legacy owner-bound actions must disclose their current identity limit");
        await allowClientActions(host, caller.actor_id, project.project_id, [fileAction]);
        const foreignWrite = await reader.callTool({ name: molisWorkActionToolName(gitActions.selectDiff), arguments: { workspace_id: "unknown", path: ["note.txt"], side: "index" } });
        assert.equal(foreignWrite.isError, true, "an explicit action grant cannot impersonate the local Artifact owner");
        const compared = await reader.callTool({ name: compareName, arguments: { before: "a\r\nb\n", after: "a\r\nc" } });
        assert.equal(compared.isError, false, JSON.stringify(compared));
        const ops = (compared.structuredContent as any).ops;
        assert.equal(ops.filter((op: any) => op.kind !== "insert").map((op: any) => op.line.text + op.line.ending).join(""), "a\r\nb\n");
        assert.equal(ops.filter((op: any) => op.kind !== "delete").map((op: any) => op.line.text + op.line.ending).join(""), "a\r\nc");
        const state = await reader.callTool({ name: molisWorkActionToolName(diffActions.state), arguments: {} });
        assert.equal(state.isError, false, JSON.stringify(state));
        assert.equal((state.structuredContent as any).view.phase, "waiting");
        const tiny = { before: "a\n", after: "b\n" };
        assert.equal((await stranger.callTool({ name: compareName, arguments: tiny })).isError, true);
        // An identity named in the arguments is dropped before the handler (W1-b): the reader's own compare, the same as without it.
        const named = await reader.callTool({ name: compareName, arguments: { ...tiny, actor_id: "owner" } });
        assert.equal(named.isError, false, JSON.stringify(named));
        assert.deepEqual(named.structuredContent, (await reader.callTool({ name: compareName, arguments: tiny })).structuredContent);
        const compareRow = rows.find(row => row.capability_id === diffActions.compare.capability_id)!;
        await allowClientActions(host, caller.actor_id, project.project_id, [compareRow], false);
        assert.equal((await reader.callTool({ name: compareName, arguments: tiny })).isError, true, "the person turned this one action off");
        await allowClientActions(host, caller.actor_id, project.project_id, [compareRow]);
        // Taking Git out of the project disables the plugins only it brought (Diff, BL-088 registerPluginOffHere).
        catalog.removeProjectPlugin({ project_id: project.project_id, plugin_id: "git", actor_id: "owner" });
        assert.equal((await reader.callTool({ name: compareName, arguments: tiny })).isError, true);
        const disabledView = (await client.discover(caller)).find(row => row.capability_id === diffActions.compare.capability_id);
        assert.equal(disabledView?.availability.available, false, "the resident Host marks the disabled Runtime's actions unavailable");
        assert.equal(disabledView?.availability.code, "actions.plugin_disabled");
        await assert.rejects(client.invoke(caller, diffActions.compare, tiny), { code: "actions.plugin_disabled" });
        const kept = (await clientGrants(host, caller.actor_id)).filter(row => row.effect === "allow").map(row => row.capability).sort();
        assert.deepEqual(kept, [`action:${diffActions.compare.capability_id}`, `action:${diffActions.state.capability_id}`,
          `action:${gitActions.selectDiff.capability_id}`, "client:use"].sort(), "taking the plugin out keeps what the person allowed");
        catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: "git", actor_id: "owner" });
        await reader.close();
        await host.closeProject(reference);
        const reopened = await client.discover(caller);
        assert.equal(reopened.find(row => row.capability_id === diffActions.compare.capability_id)!.provider.provider_id, compareRow.provider.provider_id);
        const restarted = await connect("reader");
        assert.equal((await restarted.callTool({ name: compareName, arguments: { before: "", after: "" } })).isError, false);
      } finally { await Promise.all(clients.map(client => client.close())); await served.close();  }
    });
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});
