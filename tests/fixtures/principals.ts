import type { ActionAudience, ActionCallContext, ActionClient, ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { CallPrincipal } from "@molis-ai/molis-work-contracts/platform/permissions";

/** A plugin no installation names, for a test's plugin-audience call that carries no issued caller. */
export const UNNAMED_TEST_PLUGIN = "0e0e0e0e-0000-4000-8000-000000000001";

/**
 * Who a test's simulated caller of one audience is, for tests that run the same call as each audience (113 W1-e): a person at the
 * workbench, the assistant, an outside client named by `actorId`, a workflow named by `actorId`, or a plugin. Product code never maps
 * an audience to a principal: the Host writes the principal where it builds each caller.
 */
export function simulatedPrincipal(audience: ActionAudience, actorId = "test-caller"): CallPrincipal {
  switch (audience) {
    case "user": return { kind: "human", entry: "workbench" };
    case "agent": return { kind: "assistant" };
    case "mcp": return { kind: "mcp_client", client_id: actorId };
    case "workflow": return { kind: "workflow", workflow_id: actorId };
    case "plugin": return { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN };
  }
}

/**
 * A call the Host makes on its own in a project (113 W1-e): no person, plugin or client asked, so its principal is `system`. Tests that
 * once used the removed `LocalHost.invoke` / `client(reference).invoke` shortcut make the same call through `actionClient` with this caller.
 */
export const hostOwnCall = (reference: { readonly project_id: string }, change: Partial<ActionCallContext> = {}): ActionCallContext => ({
  actor_id: "local-host", project_id: reference.project_id, audience: "user", principal: { kind: "system" }, permissions: [], ...change,
});

/** `hostOwnCall` as a client of one project, for tests that make several of the Host's own calls there; `before_effect` is the Host's own fence. */
export const hostOwnClient = (host: { actionClient(reference: LocalHostProjectReference): ActionClient }, reference: LocalHostProjectReference) => ({
  invoke: async <Input, Output>(definition: ActionDefinition<Input, Output>, input: Input, options: { signal?: AbortSignal; before_effect?: () => Promise<void> } = {}) =>
    await host.actionClient(reference).invoke(hostOwnCall(reference, {
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.before_effect ? { validate_authority: async () => { await options.before_effect!(); } } : {}),
    }), definition, input) as Output,
});
