import { agentErrors } from "./errors.js";
import { agentHostCapabilities } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentCallPorts, Call, Register } from "./capability-ports.js";
import { placeOf } from "./run-start.js";

const mcpControl = ({ invocation }: Call) => ({
  signal: invocation.signal,
  beforeDispatch: () => invocation.beforeEffect(),
  assertCurrent: () => invocation.assertAuthorityCurrent(),
});

/**
 * The caller's own MCP servers (`mcp_owner`): no input names another's. Saving or connecting a server checks its directory is one
 * the Host authorized for the caller, and what the servers offer is republished after.
 */
export function registerLibraryActions<C extends Call>(register: Register<C>, ports: AgentCallPorts<C>): Array<() => void> {
  return [
    register(agentHostCapabilities.listMcp, async (context, [runtimeId]) => {
      const { library, owner } = ports.agentHost(context).mcpLibrary(runtimeId, await ports.authority(context));
      const servers = await library.list(owner);
      await ports.mcpChanged(context, runtimeId, library, owner);
      return servers;
    }),
    register(agentHostCapabilities.saveMcp, async (context, [runtimeId, input]) => {
      const authority = await ports.authority(context);
      // A stdio server is a process started in its directory: a read-write folder only, as a round (SSC-15); a read-only one is refused as such.
      if (input.transport === "stdio") placeOf(input.directory, authority, []);
      const { library, owner } = ports.agentHost(context).mcpLibrary(runtimeId, authority);
      await context.invocation.beforeEffect();
      // Every check passed: a default location not made yet is made for the process (§3 「碰磁盘的调用方」).
      if (input.transport === "stdio" && input.directory) await authority.prepareFolder?.(input.directory.canonical_path);
      context.invocation.assertAuthorityCurrent();
      const saved = await library.save(owner, input, mcpControl(context));
      await ports.mcpChanged(context, runtimeId, library, owner);
      return saved;
    }),
    register(agentHostCapabilities.controlMcp, async (context, [runtimeId, id, action]) => {
      const authority = await ports.authority(context);
      const { library, owner } = ports.agentHost(context).mcpLibrary(runtimeId, authority);
      let starts: string | undefined;
      if (action === "connect") {
        const server = (await library.list(owner)).find(item => item.id === id);
        if (server?.transport === "stdio" && !authority.authorizedDirectories.includes(server.directory?.canonical_path ?? "")) throw agentErrors.directory_unauthorized("MCP workspace is no longer authorized", { key: "workbench.agent-host.error.service-folder-missing" });
        starts = server?.transport === "stdio" ? server.directory?.canonical_path : undefined;
      }
      await context.invocation.beforeEffect();
      // Connecting starts the process in its folder: a default location not made yet is made once every check passed (§3 「碰磁盘的调用方」).
      if (starts) await authority.prepareFolder?.(starts);
      context.invocation.assertAuthorityCurrent();
      await library.control(owner, id, action, mcpControl(context));
      await ports.mcpChanged(context, runtimeId, library, owner);
    }),
  ];
}
