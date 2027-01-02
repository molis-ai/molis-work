import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { ExactRef, HookContext, HookVerdict } from "@prologue/sdk";
import { DEVELOPMENT_PACKAGE_HOSTS, type CommandDispatchContext } from "@prologue/sdk/node";
import { actionReachesNetwork, exactBoundActionView, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { agentErrors } from "../errors.js";
import { toolReply, GATEWAY_FEEDBACK } from "../gateway-prompts.js";
import type { NodeHost, RoundState, RunToolAttempt } from "./prologue-node-kit.js";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";

/**
 * Whether a round's work may reach the network: the person's two switches, the project's (`setAgentNetwork`, kept by the permission service) and
 * the conversation's (`network_off` in its session record). Either one off is off, for the conversation, its sub-tasks, the parts it handed to
 * roles and what they start, in this round and every later one. Only on and off: which sites are allowed is the package sources' list for commands and each owner's own rule
 * elsewhere (SRV-9). The model's own calls are not the round's work and go on.
 *
 * Asked at each place that could reach out, before the person is asked to approve anything and again where it is sent: commands (the Host's
 * relay reads `commandHosts` for every command and connection), MCP servers (`toolVerdict`), actions (`actionReaches`, in the round's
 * gateway and at each look of a wait, `prologue-checkers.ts`) and the side panel's browser (its binding, `prologue-surfaces.ts`).
 */
export interface RoundNetwork {
  open(sessionId: string): boolean;
  /** Throws once the network is off for the conversation; the last check before something is sent. */
  assertOpen(sessionId: string): void;
  /** The conversation's own switch. Turning it off stops the commands that are using the network before it answers. */
  setConversation(sessionId: string, open: boolean): Promise<void>;
  /** Hear when a switch was turned off, with the commands that are stopped for it: whoever else is online for a conversation stops too. */
  onClosed(heard: () => Promise<void>): () => void;
  /** Whether that switch is off for this session: its own, or for a sub-task or a part that of the conversation it works for. One another plugin took has both, and either one off is off. */
  switchedOff(sessionId: string): Promise<boolean>;
  /**
   * This conversation is about to be deleted: once its board is gone, what another plugin took of it answers to it no more and goes on there.
   * While this one is off, that is off by its own switch from now on, until the person turns it on there.
   */
  handDown(sessionId: string, board: string): Promise<void>;
  /** The hosts a networked command started from this folder may reach now. */
  commandHosts(root: ExactRef<"authorized-root">): readonly string[];
  /**
   * Whether a command started from this folder may use this Mac's own ports (115-2). It goes with the network: a proxy the person runs
   * here, or a local service that sends things on, would otherwise carry an offline conversation's work out.
   */
  localPorts(root: ExactRef<"authorized-root">): boolean;
  /** Refuses a command or MCP call that needs the network while it is off, with what the model should do instead. */
  toolVerdict(context: HookContext): HookVerdict;
  /**
   * The last check before a command starts, after any approval: without a sandbox nothing keeps it off the network, so none starts for a
   * conversation that is offline by now. With one, the relay refuses its connections instead. From here on a command given this Mac's
   * ports is known, as the system cannot take them back from it: going offline stops it.
   */
  starting(command: Pick<CommandDispatchContext, "rootRef" | "commandId" | "localPorts">, check?: { readonly project: string; readonly session: string }): void;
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

/** A command under way that can reach the network or this Mac's ports, and the session whose turn started it: known for as long as it runs, past that turn too. */
interface Running { readonly root: string; readonly session: string | undefined; stop(): Promise<unknown> }

export interface NetworkCommands {
  /** The Host with its commands followed, so those using the network can be stopped. */
  readonly host: Pick<NodeHost, "runCommand" | "startBackgroundCommand">;
  running(): readonly Running[];
  /** The Host is about to start this command with this Mac's ports open to it. */
  portsOpened(commandId: string, rootId: string): void;
}

/** The session whose running turn works in this root; a conversation shares it with nobody but its sub-tasks. */
function sessionAt(state: Pick<RoundState, "runRoots" | "runSessions">, rootId: string): string | undefined {
  for (const [run, root] of state.runRoots) if (root.id === rootId) return state.runSessions.get(run);
  return undefined;
}

/** Follow the commands that can reach the network: those granted it or this Mac's ports, and every one on a computer whose sandbox cannot keep them off it. */
export function followNetworkCommands(node: NodeHost, sandboxed: () => boolean, state: Pick<RoundState, "runRoots" | "runSessions">): NetworkCommands {
  const held = new Map<string, Running>();
  const hold = (commandId: string, rootId: string) => { held.set(commandId, { root: rootId, session: sessionAt(state, rootId), stop: () => node.cancelCommand(commandId) }); };
  const reaches = (grants: { readonly network?: boolean } | undefined) => grants?.network === true || !sandboxed();
  return {
    host: {
      async runCommand(request, onProgress) {
        const { commandId } = request;
        if (!commandId) return node.runCommand(request, onProgress);
        // A start refused for reusing the id of a command under way must not drop that one.
        const running = held.has(commandId);
        if (reaches(request.grants)) hold(commandId, request.rootRef.id);
        try { return await node.runCommand(request, onProgress); } finally { if (!running) held.delete(commandId); }
      },
      async startBackgroundCommand(request) {
        // Named here, so it is followed, and can be stopped, from before it starts.
        const commandId = request.commandId ?? `bg-${randomUUID()}`, running = held.has(commandId);
        if (reaches(request.grants)) hold(commandId, request.rootRef.id);
        try {
          const started = await node.startBackgroundCommand({ ...request, commandId });
          if (held.has(commandId)) void node.waitBackgroundCommand(commandId).catch(() => undefined).finally(() => { held.delete(commandId); });
          return started;
        } catch (error) { if (!running) held.delete(commandId); throw error; }
      },
    },
    running: () => [...held.values()],
    portsOpened: hold,
  };
}

/**
 * Whether calling this action reaches the network. One that must call another reaches what that one reaches; one that cannot be read is
 * taken to reach out.
 */
export async function actionReaches(client: Parameters<typeof exactBoundActionView>[0], view: ActionView | undefined, seen = new Set<string>()): Promise<boolean> {
  if (!view || actionReachesNetwork(view)) return true;
  for (const required of view.action.required_actions ?? []) {
    const key = `${required.provider_id}:${required.capability_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (await actionReaches(client, await exactBoundActionView(client, required), seen)) return true;
  }
  return false;
}

const COMMAND_TOOLS: ReadonlySet<string> = new Set(["run-command", "start-command"]);
const MCP_RESOURCE_TOOLS: ReadonlySet<string> = new Set(["list-mcp-resources", "read-mcp-resource"]);

/**
 * What a sub-task, a part that was handed out, or an AI that looks over work works for; `null` for a conversation of its own, and what another plugin took is that once
 * the one that handed it out is deleted. `undefined`: it works for one that cannot be told.
 */
export const worksFor = ({ parent_run, handed_from, looks_over }: Pick<SessionIndex, "parent_run" | "handed_from" | "looks_over">, conversationOf: (board: string) => string | null | undefined) => {
  if (looks_over) return looks_over;
  if (parent_run || !handed_from) return parent_run?.session_id ?? null;
  const of = conversationOf(handed_from.board);
  return of === null && !handed_from.taken_as ? undefined : of;
};

/** The conversations of the person's a session answers to (`AgentHandoutsPort.answersTo`). */
export function answersTo(index: Pick<SessionIndexStore, "peek">, conversationOf: (board: string) => string | null | undefined, sessionId: string): string[][] {
  const found: string[][] = [];
  for (let at: string | null | undefined = sessionId; at; ) {
    const held = index.peek(at), up = held ? worksFor(held, conversationOf) : null, from = held?.handed_from, gone = from?.answers_to ?? [];
    if (!up || from?.taken_as) found.push([held?.conversation ?? at, ...held?.branch_of ?? [], ...up === null ? gone : []]);
    // There, and not to be told of now: by what it answered to as this was handed over.
    if (up === undefined && gone.length) found.push([...gone]);
    at = up;
  }
  return found;
}

export function createRoundNetwork(deps: {
  readonly permissions: UnifiedPermissionService;
  readonly index: Pick<SessionIndexStore, "peek" | "read" | "update" | "takenFrom">;
  /** The conversation a board is of: null once that was deleted. */
  readonly conversationOf: (board: string) => string | null | undefined;
  readonly state: Pick<RoundState, "runRoots" | "runSessions" | "activeRuns">;
  readonly commands: Pick<NetworkCommands, "running" | "portsOpened">;
  readonly sandboxed: () => boolean;
  /** Whom a check that runs outside a round's own root answers to. */
  readonly checkAt?: (rootId: string) => { readonly project: string; readonly session: string } | undefined;
  readonly toolAttempt?: RunToolAttempt;
}): RoundNetwork {
  const { permissions, index, state } = deps;
  const askedBy = new AsyncLocalStorage<{ readonly session: string | undefined }>();
  const above = (at: Pick<SessionIndex, "parent_run" | "handed_from" | "looks_over">) => worksFor(at, deps.conversationOf);
  /** The session the person sees: a sub-task and a part answer to the conversation they work for. One that cannot be told is none. */
  const conversationOf = (sessionId: string) => {
    for (let at = index.peek(sessionId); at; ) {
      const up = above(at);
      if (up === null) return at;
      at = up === undefined ? undefined : index.peek(up);
    }
    return undefined;
  };
  /** Off at one of the conversations this session answers to: the one it works for, and on the way one another plugin took, which has a page and a switch of its own there. */
  const closed = (sessionId: string): boolean => {
    for (let at = index.peek(sessionId), up; at; at = up ? index.peek(up) : undefined) {
      up = above(at);
      if (at.network_off && (up === null || at.handed_from?.taken_as)) return true;
    }
    return false;
  };
  // A session the Host has no record of is no conversation a person could have opened the network for.
  const open = (sessionId: string) => {
    const conversation = conversationOf(sessionId);
    return conversation !== undefined && !closed(sessionId) && permissions.agentNetworkOpen(conversation.owner.project_id);
  };
  // A command kept running past its turn still answers to the conversation that started it.
  const sessionForRoot = (rootId: string) =>
    sessionAt(state, rootId) ?? deps.commands.running().find(command => command.root === rootId)?.session;
  const openAt = (rootId: string) => {
    const session = sessionForRoot(rootId);
    if (session !== undefined) return open(session);
    // A check of the person's outside a round: its conversation's switch, or, run by hand, the project's.
    const check = deps.checkAt?.(rootId);
    return check !== undefined && (check.session ? open(check.session) : permissions.agentNetworkOpen(check.project));
  };
  /** Stop what is using the network where it is now off. A command that already ended has nothing to stop. */
  const listeners = new Set<() => Promise<void>>();
  const stopClosed = async () => {
    await Promise.all([...deps.commands.running().filter(command => !(command.session === undefined ? openAt(command.root) : open(command.session))).map(command => command.stop()), ...[...listeners].map(heard => heard())]);
  };
  const offRevoked = permissions.onRevoked((event, waitUntil) => {
    if (event.capability !== "trust:agent-network") return;
    const stopped = stopClosed();
    if (waitUntil) waitUntil(stopped); else void stopped.catch(() => undefined);
  });
  const switchedOff = async (sessionId: string) => {
    for (let at = await index.read(sessionId), up; at && (up = above(at)); ) at = await index.read(up);
    return closed(sessionId);
  };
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
    onClosed(heard) { listeners.add(heard); return () => { listeners.delete(heard); }; },
    switchedOff,
    async handDown(sessionId, board) {
      if (!await switchedOff(sessionId)) return;
      // Completed steps are pruned. The receiving conversation keeps the relation across pruning and continuation.
      const targets = new Set(await index.takenFrom(board));
      for (const id of targets) {
        const taken = await index.read(id);
        if (!taken?.handed_from?.taken_as || taken.handed_from.board !== board) continue;
        if (taken.continued_by) { targets.add(taken.continued_by); continue; }
        await index.update(id, saved => {
          // A concurrent handoff either inherits this switch or has already published the session that must receive it.
          if (saved.continued_by) targets.add(saved.continued_by);
          else if (saved.handed_from?.taken_as && saved.handed_from.board === board) saved.network_off = true;
        });
      }
    },
    commandHosts: root => openAt(root.id) ? DEVELOPMENT_PACKAGE_HOSTS : [],
    localPorts: root => openAt(root.id),
    toolVerdict(context) {
      const session = context.origin?.session, name = context.toolName;
      if (!session || !name || open(session)) return { kind: "allow" };
      const select = context.origin?.run ? state.activeRuns.get(context.origin.run)?.selectPrompt : undefined;
      if (needsNetwork(name, context.input)) return { kind: "deny", why: toolReply(GATEWAY_FEEDBACK.networkOff, select) };
      // Without a sandbox nothing keeps a command off the network, so none runs while the person wants it off.
      if (COMMAND_TOOLS.has(name) && !deps.sandboxed()) return { kind: "deny", why: toolReply(GATEWAY_FEEDBACK.commandsNeedNetworkOff, select) };
      return { kind: "allow" };
    },
    starting({ rootRef, commandId, localPorts }, check) {
      // A check answers to its conversation like any other command; one the person runs by hand, outside any, to the project's switch.
      if (!deps.sandboxed() && !(check && !check.session && permissions.agentNetworkOpen(check.project))) {
        const session = check?.session || (rootRef ? sessionForRoot(rootRef.id) : undefined);
        if (session === undefined) throw agentErrors.review_not_permitted("Network is off for this conversation", { key: "workbench.agent-network.error.off" });
        this.assertOpen(session);
      }
      if (localPorts && rootRef && commandId) deps.commands.portsOpened(commandId, rootRef.id);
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
