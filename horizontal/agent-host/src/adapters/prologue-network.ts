import { AsyncLocalStorage } from "node:async_hooks";
import type { ExactRef, HookContext, HookVerdict } from "@prologue/sdk";
import { DEVELOPMENT_PACKAGE_HOSTS } from "@prologue/sdk/node";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { agentErrors } from "../errors.js";
import { toolReply, GATEWAY_FEEDBACK } from "../gateway-prompts.js";
import type { NodeHost, RoundState, RunToolAttempt } from "./prologue-node-kit.js";
import type { SessionIndexStore } from "./prologue-session-index.js";

/**
 * Whether a round's work may reach the network: the person's two switches, the project's (`setAgentNetwork`, kept by the permission service) and
 * the conversation's (`network_off` in its session record). Either one off is off, for the conversation, its sub-tasks and what they start, in
 * this round and every later one. Only on and off: which sites are allowed is the package sources' list for commands and each owner's own rule
 * elsewhere (SRV-9). The model's own calls are not the round's work and go on.
 *
 * Asked at each place that could reach out, before the person is asked to approve anything and again where it is sent: commands (the Host's
 * relay reads `commandHosts` for every command and connection), MCP servers (`toolVerdict`), actions (`actionReachesNetwork`, in the round's
 * gateway) and the side panel's browser (its binding, `prologue-surfaces.ts`).
 */
export interface RoundNetwork {
  open(sessionId: string): boolean;
  /** Throws once the network is off for the conversation; the last check before something is sent. */
  assertOpen(sessionId: string): void;
  /** The conversation's own switch. Turning it off stops the commands that are using the network before it answers. */
  setConversation(sessionId: string, open: boolean): Promise<void>;
  /** The hosts a networked command started from this folder may reach now. */
  commandHosts(root: ExactRef<"authorized-root">): readonly string[];
  /** Refuses a command or MCP call that needs the network while it is off, with what the model should do instead. */
  toolVerdict(context: HookContext): HookVerdict;
  /**
   * The last check before a command starts, after any approval: without a sandbox nothing keeps it off the network, so none starts for a
   * conversation that is offline by now. With one, the relay refuses its connections instead.
   */
  assertCommand(root: ExactRef<"authorized-root"> | null): void;
  /** Whether a message from one session to another would have an online conversation work for an offline one. An answer to its own request may go. */
  leavesOffline(from: string, to: string): boolean;
  /** Runs one tool attempt as its round's, so a conversation opened while it works is known to be opened by it. */
  readonly attempt: RunToolAttempt;
  /**
   * Whether a conversation opened now starts with its own switch off: a tool attempt of an offline conversation opens it (a delegation, a
   * plugin's own Agent, a work handed on), in a project whose switch alone would leave it on. The person can turn it on in its menu.
   */
  startsOffline(projectId: string): boolean;
  close(): void;
}

/** A command under way that can reach the network, and the session whose turn started it: known for as long as it runs, past that turn too. */
interface Running { readonly root: string; readonly session: string | undefined; stop(): Promise<unknown> }

export interface NetworkCommands {
  /** The Host with its commands followed, so those using the network can be stopped. */
  readonly host: Pick<NodeHost, "runCommand" | "startBackgroundCommand">;
  running(): readonly Running[];
}

/** The session whose running turn works in this root; each turn is authorized one of its own. */
function sessionAt(state: Pick<RoundState, "runRoots" | "runSessions">, rootId: string): string | undefined {
  for (const [run, root] of state.runRoots) if (root.id === rootId) return state.runSessions.get(run);
  return undefined;
}

/** Follow the commands that can reach the network: those granted it, and every one on a computer whose sandbox cannot keep them off it. */
export function followNetworkCommands(node: NodeHost, sandboxed: () => boolean, state: Pick<RoundState, "runRoots" | "runSessions">): NetworkCommands {
  const held = new Set<Running>();
  const reaches = (grants: { readonly network?: boolean } | undefined) => grants?.network === true || !sandboxed();
  return {
    host: {
      async runCommand(request, onProgress) {
        const { commandId } = request;
        if (!commandId || !reaches(request.grants)) return node.runCommand(request, onProgress);
        const entry: Running = { root: request.rootRef.id, session: sessionAt(state, request.rootRef.id), stop: () => node.cancelCommand(commandId) };
        held.add(entry);
        try { return await node.runCommand(request, onProgress); } finally { held.delete(entry); }
      },
      async startBackgroundCommand(request) {
        const session = sessionAt(state, request.rootRef.id), started = await node.startBackgroundCommand(request);
        if (reaches(request.grants)) {
          const entry: Running = { root: request.rootRef.id, session, stop: () => node.cancelCommand(started.commandId) };
          held.add(entry);
          void node.waitBackgroundCommand(started.commandId).catch(() => undefined).finally(() => { held.delete(entry); });
        }
        return started;
      },
    },
    running: () => [...held],
  };
}

const COMMAND_TOOLS: ReadonlySet<string> = new Set(["run-command", "start-command"]);
const MCP_RESOURCE_TOOLS: ReadonlySet<string> = new Set(["list-mcp-resources", "read-mcp-resource"]);

export function createRoundNetwork(deps: {
  readonly permissions: UnifiedPermissionService;
  readonly index: Pick<SessionIndexStore, "peek" | "update">;
  readonly state: Pick<RoundState, "runRoots" | "runSessions" | "activeRuns">;
  readonly commands: Pick<NetworkCommands, "running">;
  readonly sandboxed: () => boolean;
  readonly toolAttempt?: RunToolAttempt;
}): RoundNetwork {
  const { permissions, index, state } = deps;
  const askedBy = new AsyncLocalStorage<{ readonly session: string | undefined }>();
  /** The session the person sees: a sub-task answers to the conversation that opened it. */
  const conversationOf = (sessionId: string) => {
    let at = index.peek(sessionId);
    while (at?.parent_run) at = index.peek(at.parent_run.session_id);
    return at;
  };
  // A session the Host has no record of is no conversation a person could have opened the network for.
  const open = (sessionId: string) => {
    const conversation = conversationOf(sessionId);
    return conversation !== undefined && !conversation.network_off && permissions.agentNetworkOpen(conversation.owner.project_id);
  };
  // A command kept running past its turn still answers to the conversation that started it.
  const openAt = (rootId: string) => {
    const session = sessionAt(state, rootId) ?? deps.commands.running().find(command => command.root === rootId)?.session;
    return session !== undefined && open(session);
  };
  /** Stop what is using the network where it is now off. A command that already ended has nothing to stop. */
  const stopClosed = async () => {
    await Promise.all(deps.commands.running().filter(command => command.session === undefined || !open(command.session)).map(command => command.stop()));
  };
  const offRevoked = permissions.onRevoked((event, waitUntil) => {
    if (event.capability !== "trust:agent-network") return;
    const stopped = stopClosed();
    if (waitUntil) waitUntil(stopped); else void stopped.catch(() => undefined);
  });
  const needsNetwork = (name: string, input: unknown): boolean => {
    if (!COMMAND_TOOLS.has(name)) return name.startsWith("mcp:") || MCP_RESOURCE_TOOLS.has(name);
    const grants = typeof input === "object" && input !== null && "grants" in input ? input.grants : undefined;
    return typeof grants === "object" && grants !== null && "network" in grants && grants.network === true;
  };
  return {
    open,
    assertOpen(sessionId) {
      if (!open(sessionId)) throw agentErrors.review_not_permitted("Network is off for this conversation", { key: "workbench.agent-network.error.off" });
    },
    async setConversation(sessionId, isOpen) {
      await index.update(sessionId, saved => { if (isOpen) delete saved.network_off; else saved.network_off = true; });
      if (!isOpen) await stopClosed();
    },
    commandHosts: root => openAt(root.id) ? DEVELOPMENT_PACKAGE_HOSTS : [],
    toolVerdict(context) {
      const session = context.origin?.session, name = context.toolName;
      if (!session || !name || open(session)) return { kind: "allow" };
      const select = context.origin?.run ? state.activeRuns.get(context.origin.run)?.selectPrompt : undefined;
      if (needsNetwork(name, context.input)) return { kind: "deny", why: toolReply(GATEWAY_FEEDBACK.networkOff, select) };
      // Without a sandbox nothing keeps a command off the network, so none runs while the person wants it off.
      if (COMMAND_TOOLS.has(name) && !deps.sandboxed()) return { kind: "deny", why: toolReply(GATEWAY_FEEDBACK.commandsNeedNetworkOff, select) };
      return { kind: "allow" };
    },
    assertCommand(root) {
      const session = root && !deps.sandboxed() ? sessionAt(state, root.id) : undefined;
      if (session !== undefined) this.assertOpen(session);
    },
    leavesOffline: (from, to) => !open(from) && open(to),
    attempt: (attempt, run) => askedBy.run({ session: state.runSessions.get(attempt.run_id) }, () => deps.toolAttempt ? deps.toolAttempt(attempt, run) : run()),
    startsOffline(projectId) {
      const asked = askedBy.getStore();
      return asked !== undefined && !(asked.session !== undefined && open(asked.session)) && permissions.agentNetworkOpen(projectId);
    },
    close: offRevoked,
  };
}
