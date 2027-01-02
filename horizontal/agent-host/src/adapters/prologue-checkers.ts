import { type CheckerResult, isTerminalEventType, type CheckRequest, type ConditionCheckers, type HeldWait, type Runtime, type QueuedTask, type QueueWorkResult } from "@prologue/sdk";
import type { AgentSessionView, AgentActionClient, AgentFrozenCharacter, AgentFrozenStart, AgentScheduledTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { SelectPrompt } from "../model-dispatch.js";
import { currentCharacterMatches } from "../run-prompts.js";
import { actionToolRefs } from "./prologue-action-tools.js";
import { GATEWAY_FEEDBACK, GATEWAY_TOOLS, TOOL_PROMPTS, toolReply, WAIT_CHANGE, WAIT_FILE, WAIT_QUERY, WAIT_SESSION } from "../gateway-prompts.js";
import { isNonEmptyString, isRecord as object } from "@molis-ai/molis-work-contracts/platform/json";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { exactBoundActionView, platformErrorKind, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PrologueRuntimePort } from "./prologue.js";
import type { PrologueEffects } from "./prologue-effects.js";
import { actionReaches } from "./prologue-network.js";
import type { SessionIndexStore } from "./prologue-session-index.js";

/** Trusted session identity, read by the adapter; never supplied in checker parameters. */
type OwnedCheckScope = AgentSessionView["owner"] & { session_id: string };

/**
 * A Host domain can prove a narrow read grant from its durable owner record after a restart. This is an App port,
 * never a plugin/model registration API. Both authorization and reading must be side-effect-free and model-free.
 */
export interface OwnedConditionChecker {
  readonly id: string;
  readonly params: Readonly<Record<string, unknown>>;
  checkParams(params: unknown): string | undefined;
  /** Recheck ownership and current grants at registration and before and after every read. Throws to refuse; `actions.conflict` where they changed while it checked, which refuses only this look. */
  authorize(scope: OwnedCheckScope, params: unknown): Promise<void>;
  read(scope: OwnedCheckScope, params: unknown, signal: AbortSignal): Promise<{
    status: "pending" | "satisfied" | "failed" | "unknown"; note?: string; source?: { ref: string };
    /** When what it says was so, where that is not now. */
    factAtMs?: number;
  }>;
}

/**
 * The Host, or the project's runtime in it, is closing: who may look cannot be told any more, which is no refusal. The runtime keeps a refusal for
 * good, and what waits there would never go on after the restart; an unknown look is made again then.
 */
const HOST_CLOSING: ReadonlySet<unknown> = new Set(["actions.host_closed", "host.closed", "host.project_closing"]);
const hostClosing = (error: unknown) => HOST_CLOSING.has((error as { code?: unknown } | undefined)?.code);
/** What the owner checks changed while it checked (`actions.conflict`): it has not said no either, and is asked again at the next look. */
const changedMeanwhile = (error: unknown) => (error as { code?: unknown } | undefined)?.code === "actions.conflict";

function ownedConditionChecks(checkers: readonly OwnedConditionChecker[], owner: (sessionId: string) => Promise<AgentSessionView["owner"] | undefined>) {
  const entries = new Map(checkers.map(checker => [checker.id, checker]));
  if (entries.size !== checkers.length || checkers.some(checker => !/^molis\.[a-z][a-z0-9-]*$/.test(checker.id)
    || ["molis.action-query", "molis.file-present"].includes(checker.id))) throw new Error("Duplicate or invalid host checker name");
  const scopeOf = async (sessionId: string): Promise<OwnedCheckScope> => {
    const identity = await owner(sessionId);
    if (!identity) throw agentErrors.collaboration_check_refused("Cannot verify the wait owner's session", { key: "common.error.forbidden" });
    return { ...identity, session_id: sessionId };
  };
  return {
    entries,
    async authorized(id: string, sessionId: string, params: unknown): Promise<boolean> {
      try { await entries.get(id)!.authorize(await scopeOf(sessionId), params); return true; }
      // Registering reads nothing, and every look checks again: only a no keeps the wait from being registered.
      catch (error) { return changedMeanwhile(error); }
    },
    async check(id: string, sessionId: string, params: unknown, signal: AbortSignal): Promise<CheckerResult> {
      const checker = entries.get(id)!;
      let scope: OwnedCheckScope;
      const denied: CheckerResult = { status: "unknown", refused: { code: agentErrors.collaboration_check_refused("Wait checker authorization refused", { key: "common.error.forbidden" }).code } };
      const notAuthorized = (error: unknown): CheckerResult => { signal.throwIfAborted(); return hostClosing(error) || changedMeanwhile(error) ? { status: "unknown" } : denied; };
      try { scope = await scopeOf(sessionId); await checker.authorize(scope, params); }
      catch (error) { return notAuthorized(error); }
      signal.throwIfAborted();
      let result: CheckerResult;
      try { result = await checker.read(scope, params, signal); }
      catch { signal.throwIfAborted(); return { status: "unknown" }; }
      try { await checker.authorize(scope, params); }
      catch (error) { return notAuthorized(error); }
      signal.throwIfAborted();
      // The SDK repeats its note in the model's next turn. The owner's UI note may contain an account or display name.
      return { status: result.status, source: result.source, ...(result.factAtMs === undefined ? {} : { factAtMs: result.factAtMs }) };
    },
  };
}

/**
 * The checkers a step may wait on (specs/prologue-adoption §4.6.8): something outside the runtime, looked at by the Host
 * on the SDK's bounded schedule, never through a model. Both only look. Every look is checked again against the round
 * that registered the wait: its own check (its plugin instance, its Character), its actions through the action service,
 * its directory. What the round could not do now is refused, and the SDK stops looking and holds the step for a person.
 */
export const ACTION_QUERY_CHECKER = { id: "molis.action-query" } as const;

export const FILE_PRESENT_CHECKER = { id: "molis.file-present" } as const;

/** A session of another AI tool, watched by the service that keeps them. It is that service's to answer (`PrologueCheckPorts.owned`), and a board shows whom the step waits for. */
export const EXTERNAL_SESSION_CHECKER = { id: "molis.external-session" } as const;

/** Something that is to appear or change, as the Assistant keeps it: what came of it was told apart from any look, which only reads that (S-27). */
export const CHANGE_ARRIVED_CHECKER = { id: "molis.change-arrived" } as const;

const REFUSED = agentErrors.collaboration_check_refused("Collaboration check refused", { key: "common.error.forbidden" }).code;

const NOT_READ = agentErrors.collaboration_check_not_read("Collaboration check requires a read", { key: "common.error.forbidden" }).code;

/** One look of a wait: the query it asks, or the folder it looks in. */
export type WaitLook = { readonly action: ExactActionReference } | { readonly folder: string };
/** What the owner of a conversation kept of what one of its rounds was given, and what the conversation may do of that now (S-27). */
export interface KeptRound {
  /** Whether that round was given this and it was not taken back since. */
  may(look: WaitLook): boolean;
  /** Whether anybody there offers that action now, whoever may call it: a plugin that is off or being updated has taken nothing back. */
  offered(action: ExactActionReference): Promise<boolean>;
  /** Whether that folder of the round's was the project's own default location and made way for another default: nothing was taken back, and it is still looked in. */
  madeWay?(folder: string): boolean;
  /** The conversation's own action client as it is now; none when it may call nothing. */
  readonly actions?: { readonly client: AgentActionClient };
  /** The person holds back what runs by itself there: nothing is looked at meanwhile, and nothing has come. */
  readonly paused?: boolean;
  /** Throws once the conversation waits no more: put away, stopped, gone. */
  assertCurrent(): void;
  readonly actor_id: string;
  readCharacter?(ref: AgentFrozenCharacter["ref"]): AgentFrozenCharacter;
}

/** What a round leaves for the looks at the waits it registers. Kept in memory: after a restart there is none, and a look is refused, unless the conversation's owner kept what the round was given (`PrologueCheckPorts.given`). */
interface RoundCheckAuthority {
  readonly session_id: string;
  /** The round's own check before anything leaves for it (its plugin instance, its Character); none for a trusted Host start. */
  readonly beforeDispatch?: () => void | Promise<void>;
  /** The round's action client: every look finds and calls the action through it, with the round's grant. */
  readonly actions?: { readonly client: AgentActionClient };
  /** The round's action tools by the name the model calls them (`actionToolRefs`, prologue-action-tools.ts); a name outside it is refused. */
  readonly tools?: Promise<ReadonlyMap<string, ExactActionReference>>;
  /** The round reads any action of its gateway through `read-capability`, so a look may name one that way. */
  readonly gateway?: true;
  /** The round's authorized directory. */
  readonly root_path?: string;
}

/** What a work's authority gives the looks at the jobs it follows: its own check and its action client, as it is now. */
type WorkCheckAuthority = Pick<RoundCheckAuthority, "beforeDispatch"> & Required<Pick<RoundCheckAuthority, "actions">>;

/** What the Host answers for the checks. */
export interface PrologueCheckPorts {
  /** Whether this directory is still authorized for the project now. */
  directoryAuthorized?(projectId: string, path: string): Promise<boolean>;
  /** The project's workspace at this directory, authorized with its real path verified now, for its after-write checks; none when it is not. */
  workspaceAt?(projectId: string, path: string): Promise<string | undefined>;
  /** Every folder of the project as it stands now, writable or not: where checks the person keeps are looked for. */
  foldersOf?(projectId: string): Promise<readonly { readonly workspace_id: string; readonly canonical_path: string }[]>;
  /**
   * Every file of the folder Git would know of, with a mark that changes when the file does: what a command changed is the difference of two.
   * `no-git` when the folder is no Git repository; none when its files could not be listed.
   */
  folderState?(directory: string): Promise<ReadonlyMap<string, string> | "no-git" | undefined>;
  /** Same project output or owned worktree, held through the accepting write or actual dispatch. */
  holdWorkspaceDirectory?(projectId: string, directory: string): Promise<(import("../review-decisions.js").ReviewDecisionControl & { identity: string }) | undefined>;
  /** Narrow, read-only owner checks whose current grants can be proven from durable domain facts. */
  owned?: readonly OwnedConditionChecker[];
  /**
   * What a conversation's rounds were given of such looks, where its owner keeps that beside the runtime (S-27): the Assistant's own. Nothing for any other
   * session. `keep`: a round registers a wait on this. `of`: asked at every look; throws where it cannot be told now, or where the conversation may not wait.
   */
  readonly given?: {
    keep(round: { readonly session_id: string; readonly run_id: string }, look: WaitLook): void;
    of(round: { readonly session_id: string; readonly run_id: string }): Promise<KeptRound | undefined>;
  };
  /**
   * The authority of the work that follows the job a Host wait hangs on (§6.0o; the step on that work's graph names
   * it): asked on every look, since no round registered that wait. None when the work is gone. Given when the Host is
   * assembled, so it is there for the first look after a restart.
   */
  workAuthority?(at: { taskboard_id: string; node_id: string }): Promise<WorkCheckAuthority | undefined>;
}

/**
 * The name a Host wait gives the status query of a job it follows: the exact reference itself. A round's tool names come
 * from its own table and never take this form, so a model cannot name an action through it.
 */
const JOB_QUERY = "molis-job-query:";

export const jobQueryTool = (ref: ExactActionReference) => `${JOB_QUERY}${JSON.stringify([ref.provider_id, ref.capability_id])}`;

export const jobQueryRef = (params: unknown): { tool: string; action: ExactActionReference } | undefined => {
  const tool = object(params) ? params.tool : undefined;
  if (typeof tool !== "string" || !tool.startsWith(JOB_QUERY)) return undefined;
  try {
    const [provider_id, capability_id] = JSON.parse(tool.slice(JOB_QUERY.length)) as unknown[];
    return typeof provider_id === "string" && typeof capability_id === "string" ? { tool, action: { provider_id, capability_id } } : undefined;
  } catch { return undefined; }
};

type Look = (round: Remembered, params: unknown, signal: AbortSignal) => Promise<CheckerResult>;

interface Remembered extends RoundCheckAuthority {
  readonly started_at_ms: number;
  /** Whether the person has the network on for its conversation now. */
  online(): boolean;
  /** What it was given and was not taken back since, where the conversation's owner keeps that. */
  may?(look: WaitLook): boolean;
  offered?: KeptRound["offered"];
  madeWay?: KeptRound["madeWay"];
  /** A job the work follows: its owner declares only what done and failed are, so any other state is not yet. */
  readonly anyOtherPending?: true;
}

// The SDK keeps only the refusal code for a poll. Registration feedback goes to the requesting run separately.
const refused = (code: string): CheckerResult => ({ status: "unknown", refused: { code } });

/** The error's own code when it is one; else the given one. */
const codeOf = (error: unknown, fallback: string) => {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === "string" && /^[a-z][a-z0-9_]*\.[a-z0-9_.]+$/.test(code) ? code : fallback;
};

/** An answer that says the caller may not do this (any more): the look is refused, not unknown. */
const notAllowed = (error: unknown) => {
  const code = (error as { code?: unknown } | undefined)?.code, kind = (error as { kind?: unknown } | undefined)?.kind;
  return kind === "forbidden" || typeof code === "string" && platformErrorKind(code) === "forbidden";
};

const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).every(key => keys.includes(key));

const words = (value: unknown, min: number, max: number) => Array.isArray(value) && value.length >= min && value.length <= max
  && value.every(item => isNonEmptyString(item, 100));

// The SDK supplies the rejection and schema diagnostics. Extra validation identifies only the rejected fields.
// Names below are schema paths, never input keys, file contents or instructions from an exception.
/** `molis.action-query`: one of the round's action tools by its name, its input, where its answer says the state, and which states count as what. */
function actionQueryProblem(params: unknown): string | undefined {
  if (!object(params) || !onlyKeys(params, ["tool", "input", "status"])) return "$";
  if (typeof params.tool !== "string" || !params.tool || params.tool.length > 200) return "$.tool";
  const status = params.status;
  if (!object(status) || !onlyKeys(status, ["path", "satisfied", "failed", "pending"])) return "$.status";
  if (!Array.isArray(status.path) || status.path.length > 8 || !status.path.every(part => isNonEmptyString(part, 64))) return "$.status.path";
  if (!words(status.satisfied, 1, 20) || status.failed !== undefined && !words(status.failed, 0, 20) || status.pending !== undefined && !words(status.pending, 0, 20)) return "$.status.satisfied, $.status.failed, $.status.pending";
  const all = [...status.satisfied as string[], ...(status.failed as string[] | undefined ?? []), ...(status.pending as string[] | undefined ?? [])];
  return new Set(all).size === all.length ? undefined : "$.status.satisfied, $.status.failed, $.status.pending";
}

/** `molis.file-present`: a file under the round's directory, an optional marker that says it is complete, and one that says it failed. */
function filePresentProblem(params: unknown): string | undefined {
  if (!object(params) || !onlyKeys(params, ["path", "marker", "failed_marker", "non_empty"])) return "$";
  for (const key of ["path", "marker", "failed_marker"] as const) {
    const value = params[key];
    if (value === undefined && key !== "path") continue;
    if (typeof value !== "string" || !value || value.length > 400 || value.includes("\0") || isAbsolute(value) || value.startsWith("~")
      || value.split(/[\\/]/).includes("..")) return `$.${key}`;
  }
  return params.non_empty === undefined || typeof params.non_empty === "boolean" ? undefined : "$.non_empty";
}

const states = (description: string) => ({ type: "array", items: { type: "string" }, description }) as const;

const insidePath = (description: string) => ({ type: "string", description }) as const;

/**
 * Each checker's parameters as a JSON schema, in the subset the SDK checks: the model sees them on `board-wait`, and the SDK
 * refuses parameters that do not match before the checker's own rules above look (specs/prologue-adoption §6.0e). How long and how many
 * they may be is left to those rules: every round of a small window pays for what stands here.
 */
const PARAMS = new Map<string, Readonly<Record<string, unknown>>>([
  [ACTION_QUERY_CHECKER.id, {
    type: "object",
    description: WAIT_QUERY.description.body,
    properties: {
      tool: { type: "string", description: WAIT_QUERY.tool.body },
      input: { type: "object", description: WAIT_QUERY.input.body },
      status: {
        type: "object",
        description: WAIT_QUERY.status.body,
        properties: {
          path: { type: "array", items: { type: "string" }, description: WAIT_QUERY.path.body },
          satisfied: states(WAIT_QUERY.satisfied.body),
          failed: states(WAIT_QUERY.failed.body),
          pending: states(WAIT_QUERY.pending.body),
        },
        required: ["path", "satisfied"],
      },
    },
    required: ["tool", "status"],
  }],
  [EXTERNAL_SESSION_CHECKER.id, {
    type: "object",
    description: WAIT_SESSION.description.body,
    properties: {
      session_key: { type: "string" },
      seen: { type: "integer", minimum: 0, description: WAIT_SESSION.seen.body },
    },
    required: ["session_key", "seen"],
  }],
  [CHANGE_ARRIVED_CHECKER.id, {
    type: "object",
    description: WAIT_CHANGE.description.body,
    properties: { change_id: { type: "string" } },
    required: ["change_id"],
  }],
  [FILE_PRESENT_CHECKER.id, {
    type: "object",
    description: WAIT_FILE.description.body,
    properties: {
      path: insidePath(WAIT_FILE.path.body),
      marker: insidePath(WAIT_FILE.marker.body),
      failed_marker: insidePath(WAIT_FILE.failed_marker.body),
      non_empty: { type: "boolean", description: WAIT_FILE.non_empty.body },
    },
    required: ["path"],
  }],
]);

/** The Host's side of `molis.external-session`: what it takes and says to a model is said here, what it looks at is the caller's. */
export function externalSessionChecker(ports: {
  /** Throws unless this conversation's plugin may read the session here now. */
  authorize(scope: OwnedCheckScope, session_key: string): Promise<void>;
  /** Whether more than `seen` was said in it and it has stopped, as of when it was last looked at. */
  look(scope: OwnedCheckScope, session_key: string, seen: number, signal: AbortSignal): Promise<{ status: "pending" | "satisfied" | "unknown"; looked_at: string | null }>;
}): OwnedConditionChecker {
  type Params = { session_key: string; seen: number };
  return {
    id: EXTERNAL_SESSION_CHECKER.id, params: PARAMS.get(EXTERNAL_SESSION_CHECKER.id)!,
    checkParams: params => !object(params) || !onlyKeys(params, ["session_key", "seen"]) ? "$" : typeof params.session_key !== "string" || !params.session_key ? "$.session_key"
      : !Number.isSafeInteger(params.seen) || (params.seen as number) < 0 ? "$.seen" : undefined,
    authorize: (scope, params) => ports.authorize(scope, (params as Params).session_key),
    read: async (scope, params, signal) => {
      const { session_key, seen } = params as Params, { status, looked_at } = await ports.look(scope, session_key, seen, signal);
      return { status, source: { ref: session_key }, ...(looked_at ? { factAtMs: Date.parse(looked_at) } : {}) };
    },
  };
}

/** The Host's side of `molis.change-arrived`: it takes the id of a wait and nothing else, and reads the answer that is kept for it. */
export function changeArrivedChecker(ports: {
  /** What is kept for it; nothing while it has not come. Throws unless it is this conversation's own, and may still be waited for. */
  kept(scope: OwnedCheckScope, change_id: string): Promise<"arrived" | "gone" | undefined>;
}): OwnedConditionChecker {
  const idOf = (params: unknown) => (params as { change_id: string }).change_id;
  return {
    id: CHANGE_ARRIVED_CHECKER.id, params: PARAMS.get(CHANGE_ARRIVED_CHECKER.id)!,
    checkParams: params => !object(params) || !onlyKeys(params, ["change_id"]) ? "$" : isNonEmptyString(params.change_id, 200) ? undefined : "$.change_id",
    authorize: async (scope, params) => { await ports.kept(scope, idOf(params)); },
    async read(scope, params) {
      const kept = await ports.kept(scope, idOf(params));
      return { status: kept === "arrived" ? "satisfied" : kept === "gone" ? "failed" : "pending", source: { ref: idOf(params) } };
    },
  };
}

/** Its plugin does not run just now: what it would say has not come yet. */
const NOT_THERE: CheckerResult = { status: "pending", note: "unavailable" };
/** What its availability says then. Any other reason may never pass: an account or a server that is gone, a refusal. */
const NOT_RUNNING: ReadonlySet<string | undefined> = new Set(["actions.plugin_disabled", "actions.plugin_unavailable", "actions.provider_changed", "actions.provider_stopped", "actions.stopped"]);

/** Which action one of the round's tool names is, where the round has such a tool. A gateway round has one for every read: the action is in its input, as the model calls it. */
async function namedAction(round: Remembered, { tool, input = {} }: { tool: string; input?: unknown }): Promise<{ readonly ref: ExactActionReference; readonly through?: Record<string, unknown> } | undefined> {
  const through = tool === GATEWAY_TOOLS.read && object(input) && typeof input.capability_id === "string" && typeof input.provider_id === "string" ? input : undefined;
  if (through) return round.gateway ? { ref: { capability_id: through.capability_id as string, provider_id: through.provider_id as string }, through } : undefined;
  const ref = (await round.tools?.catch(() => undefined))?.get(tool);
  return ref && { ref };
}

/** The action behind one of the round's tool names, as the round may call it now: found through the action service, a read-only query. */
async function readableAction(round: Remembered, { tool, input = {} }: { tool: string; input?: unknown }): Promise<{ view: ActionView; ref: ExactActionReference; input: unknown } | { refused: string; reason: OwnedPrompt } | { answer: CheckerResult; reason?: OwnedPrompt }> {
  if (!round.actions) return { refused: REFUSED, reason: TOOL_PROMPTS.waitUnknown };
  const named = await namedAction(round, { tool, input });
  if (!named) return { refused: REFUSED, reason: TOOL_PROMPTS.waitUnknown };
  const { ref, through } = named;
  let view: ActionView | undefined;
  try { view = await exactBoundActionView(round.actions.client, ref); }
  catch (error) { if (notAllowed(error)) return { refused: codeOf(error, REFUSED), reason: TOOL_PROMPTS.waitAuthority }; throw error; }
  const kept = round.may?.({ action: ref });
  if (!view && kept && !await round.offered!(ref)) return { answer: NOT_THERE, reason: TOOL_PROMPTS.waitAuthority };
  if (!view || !view.action.audiences.includes("agent") || kept === false) return { refused: REFUSED, reason: TOOL_PROMPTS.waitAuthority };
  // A judgment asks a model (it is a command), a navigation opens something: only a plain query that reads is looked at again and again.
  if (view.operation !== "query" || view.action.kind !== "query" || view.action.effect !== "read") {
    return { refused: NOT_READ, reason: TOOL_PROMPTS.waitNotRead };
  }
  // Looked at again and again, a query that asks a model (it declares model:invoke) would spend on every look (coordinator 2026-10-16).
  if (view.action.permissions.includes("model:invoke")) return { refused: NOT_READ, reason: TOOL_PROMPTS.waitModel };
  if (!view.availability.available) return { answer: kept && NOT_RUNNING.has(view.availability.code) ? NOT_THERE : { status: "unknown", note: "unavailable" } };
  // The person may turn the network off and on again while it waits: nothing goes out meanwhile, and the wait goes on. Not "unknown": the
  // SDK stops looking, and calls the condition failed, after a few of those in a row.
  if (!round.online() && await actionReaches(round.actions.client, view)) return { answer: { status: "pending", note: "network_off" }, reason: GATEWAY_FEEDBACK.networkOff };
  return { view, ref, input: through ? through.input ?? {} : input };
}

/** A JSON Pointer into the submitted condition. Never put an owner's display title or arbitrary answer in an SDK wait note. */
export const matchedState = (status: string, index: number) => `/status/${status}/${index}`;

const answerAt = (value: unknown, path: readonly string[]) => path.reduce<unknown>((at, key) => object(at) ? at[key] : undefined, value);

const lookAtAction: Look = async (round, params, signal) => {
  const query = params as { tool: string; input?: unknown; status: { path: string[]; satisfied: string[]; failed?: string[]; pending?: string[] } };
  const found = await readableAction(round, query);
  if ("refused" in found) return refused(found.refused);
  if ("answer" in found) return found.answer;
  signal.throwIfAborted();
  let output: unknown;
  try { output = await round.actions!.client.invoke(found.ref, found.input, signal); }
  catch (error) { if (notAllowed(error)) return refused(codeOf(error, REFUSED)); throw error; }
  const said = answerAt(output, query.status.path), source = { ref: `${found.ref.capability_id}` };
  if (typeof said !== "string" && typeof said !== "number" && typeof said !== "boolean") return { status: "unknown", source, note: "missing_state" };
  const state = String(said);
  for (const status of ["satisfied", "failed", "pending"] as const) {
    const index = query.status[status]?.indexOf(state) ?? -1;
    if (index >= 0) return { status, source, note: matchedState(status, index) };
  }
  return round.anyOtherPending ? { status: "pending", source } : { status: "unknown", source, note: "unlisted_state" };
};

/** A file under the directory, written since the round that waits on it started; anything else, or outside, is not it. */
async function freshFile(root: string, path: string, since: number, nonEmpty: boolean): Promise<"here" | "absent" | "old" | "empty" | "outside"> {
  const base = await realpath(root);
  let real: string;
  try { real = await realpath(resolve(base, path)); } catch { return "absent"; }
  const inside = relative(base, real);
  if (!inside || inside.startsWith(`..${sep}`) || inside === ".." || isAbsolute(inside)) return "outside";
  // Not followed again: a path swapped for a link after it was resolved is not the file.
  const seen = await lstat(real);
  if (!seen.isFile()) return "absent";
  if (seen.mtimeMs < since) return "old";
  return nonEmpty && seen.size === 0 ? "empty" : "here";
}

function filePresentLook(ports: PrologueCheckPorts, project: (sessionId: string) => Promise<string | undefined>): Look {
  return async (round, params) => {
    const file = params as { path: string; marker?: string; failed_marker?: string; non_empty?: boolean };
    const root = round.root_path, projectId = await project(round.session_id);
    if (!root || !projectId || round.may?.({ folder: root }) === false) return refused(REFUSED);
    if (!round.madeWay?.(root) && !await ports.directoryAuthorized?.(projectId, root)) return refused(REFUSED);
    const since = round.started_at_ms;
    const failed = file.failed_marker ? await freshFile(root, file.failed_marker, since, false) : undefined;
    if (failed === "outside") return refused(REFUSED);
    if (failed === "here") return { status: "failed", source: { ref: file.failed_marker! } };
    const main = await freshFile(root, file.path, since, file.non_empty === true);
    if (main === "outside") return refused(REFUSED);
    if (main !== "here") return { status: "pending", note: main };
    if (file.marker) {
      const marker = await freshFile(root, file.marker, since, false);
      if (marker === "outside") return refused(REFUSED);
      if (marker !== "here") return { status: "pending", note: "missing_marker" };
    }
    return { status: "satisfied", source: { ref: file.path } };
  };
}

// Work arms only step waits; a session-scoped one is never Work's and is refused.
const sameScope = (wait: HeldWait, scope: CheckRequest["scope"]) => wait.scope.kind === "board-step" && scope.kind === "board-step"
  && wait.scope.board === scope.board && wait.scope.node === scope.node && wait.scope.generation === scope.generation;

const REGISTER_HOOK = "molis-external-check-register";

/**
 * The Host's checkers, and the rounds they answer for. A round is remembered when it starts and let go once it is over
 * and no wait it registered is still waiting.
 */
export function createPrologueConditionCheckers(deps: {
  readonly selectPrompt?: (runId: string) => SelectPrompt | undefined;
  readonly runtime: () => Runtime; readonly online: (sessionId: string) => boolean; readonly ports?: PrologueCheckPorts; readonly project: (sessionId: string) => Promise<string | undefined>; readonly owner: (sessionId: string) => Promise<AgentSessionView["owner"] | undefined>;
  /** What is stored of that round: what it was started with, and when. */
  readonly round: (sessionId: string, runId: string) => Promise<{ readonly started_at: string; readonly frozen: AgentFrozenStart } | undefined> }) {
  const rounds = new Map<string, Remembered>(), ended = new Set<string>(), offs: Array<() => void> = [];
  /** Rounds being started, by session: one can ask for a wait before its start has answered with its id. */
  const starting = new Map<string, Promise<void>>();
  const ports = deps.ports ?? {};
  const owned = ownedConditionChecks(ports.owned ?? [], deps.owner);
  const looks = new Map<string, Look>([[ACTION_QUERY_CHECKER.id, lookAtAction], [FILE_PRESENT_CHECKER.id, filePresentLook(ports, deps.project)]]);
  const problems = new Map<string, (params: unknown) => string | undefined>([[ACTION_QUERY_CHECKER.id, actionQueryProblem], [FILE_PRESENT_CHECKER.id, filePresentProblem]]);
  for (const checker of owned.entries.values()) problems.set(checker.id, params => checker.checkParams(params));
  const prune = () => {
    for (const runId of [...ended]) if (!deps.runtime().waits.list().some(wait => wait.state === "waiting" && wait.run?.id === runId)) { rounds.delete(runId); ended.delete(runId); }
  };
  /** The round's own check first, every time: its plugin instance, its Character. */
  const roundRefusal = async (round: Remembered | undefined, sessionId: string): Promise<CheckerResult | undefined> => {
    if (!round || round.session_id !== sessionId) return refused(REFUSED);
    try { await round.beforeDispatch?.(); } catch (error) { return hostClosing(error) ? { status: "unknown" } : refused(codeOf(error, REFUSED)); }
    return undefined;
  };
  /** Registering: whether the round could look at this now, without looking (no action is called, no file is read). What it was given of that is kept where the conversation's owner does. */
  const couldLook = async (round: Remembered | undefined, sessionId: string, checker: string, params: unknown, runId: string | undefined): Promise<OwnedPrompt | undefined> => {
    const keep = (look: WaitLook) => { if (runId) ports.given?.keep({ session_id: sessionId, run_id: runId }, look); };
    const stop = await roundRefusal(round, sessionId);
    if (stop) return TOOL_PROMPTS.waitAuthority;
    if (owned.entries.has(checker)) return await owned.authorized(checker, sessionId, params) ? undefined : TOOL_PROMPTS.waitOwner;
    if (checker === ACTION_QUERY_CHECKER.id) {
      const query = params as { tool: string; input?: unknown }, found = await readableAction(round!, query).catch(() => undefined);
      if (found && "reason" in found) return found.reason;
      // What its round could do cannot be told just now, and is not written down as if it could.
      if (!found && ports.given) return TOOL_PROMPTS.waitLater;
      // Also where its plugin does not run just now: the wait stands, and is looked at once it does.
      const named = await namedAction(round!, query);
      if (named) keep({ action: named.ref });
      return undefined;
    }
    const projectId = await deps.project(sessionId);
    if (!round!.root_path || !projectId || !ports.directoryAuthorized || !await ports.directoryAuthorized(projectId, round!.root_path)) return TOOL_PROMPTS.waitDirectory;
    keep({ folder: round!.root_path });
    return undefined;
  };
  /** A round of before the Host was started again, from what is stored of it and what its conversation may do now. */
  const storedRound = async (sessionId: string, runId: string, kept: KeptRound): Promise<Remembered | undefined> => {
    const stored = await deps.round(sessionId, runId);
    if (!stored) return undefined;
    const { frozen, started_at } = stored, { character } = frozen, projectId = await deps.project(sessionId);
    return { session_id: sessionId, started_at_ms: Date.parse(started_at), online: () => deps.online(sessionId), tools: Promise.resolve(actionToolRefs(frozen.action_tools ?? [])),
      ...(frozen.action_gateway ? { gateway: true as const } : {}), ...(frozen.directory ? { root_path: frozen.directory.canonical_path } : {}), ...(kept.actions ? { actions: kept.actions } : {}),
      beforeDispatch: () => {
        kept.assertCurrent();
        if (character && !(projectId && kept.readCharacter && currentCharacterMatches(character, kept.readCharacter(character.ref), projectId, kept.actor_id))) throw agentErrors.capability_unavailable("Character source differs from the frozen selection", { key: "workbench.agent-host.error.character-changed" });
      } };
  };
  /**
   * A Host wait on a job a work follows (§6.0o): no round registered it, so every look is checked against the work's
   * authority now, and its query is the one the wait names exactly. A work that is gone is refused; one that cannot be
   * read just now is not known yet (the SDK looks again).
   */
  const workRound = async (wait: HeldWait): Promise<Remembered | CheckerResult> => {
    if (wait.scope.kind !== "board-step") return refused(REFUSED);
    let authority: WorkCheckAuthority | undefined;
    try { authority = await ports.workAuthority?.({ taskboard_id: wait.scope.board, node_id: wait.scope.node }); } catch { return { status: "unknown" }; }
    if (!authority) return refused(REFUSED);
    const tools = new Map<string, ExactActionReference>();
    for (const one of wait.on) {
      const query = one.kind === "external" ? jobQueryRef(one.check.params) : undefined;
      if (query) tools.set(query.tool, query.action);
    }
    return { session_id: wait.session.id, ...authority, tools: Promise.resolve(tools), started_at_ms: wait.createdAtMs, online: () => deps.online(wait.session.id), anyOtherPending: true };
  };
  const checkers: ConditionCheckers = {
    list: () => [ACTION_QUERY_CHECKER, FILE_PRESENT_CHECKER, ...[...owned.entries.values()].map(({ id }) => ({ id }))],
    describe(id) {
      const problem = problems.get(id);
      return problem && { readOnly: true, params: owned.entries.get(id)?.params ?? PARAMS.get(id), checkParams: params => problem(params as unknown) };
    },
    async check(request, signal) {
      const wait = deps.runtime().waits.get(request.wait.ref.id);
      if (!wait || wait.state !== "waiting" || !sameScope(wait, request.scope)) return refused(REFUSED);
      const round = wait.run ? rounds.get(wait.run.id) : undefined;
      // Only a registered owner checker may restore its narrowly proven read grant; general round grants still expire.
      if (owned.entries.has(request.check.checker.id)) {
        const stop = round ? await roundRefusal(round, wait.session.id) : undefined;
        return stop ?? owned.check(request.check.checker.id, wait.session.id, request.check.params, signal);
      }
      // A wait no round registered is the Host's, on a job a work follows: one that ends its step, nothing else.
      let kept: KeptRound | undefined;
      try { kept = wait.run && await ports.given?.of({ session_id: wait.session.id, run_id: wait.run.id }); }
      catch (error) { return notAllowed(error) ? refused(codeOf(error, REFUSED)) : { status: "unknown" }; }
      if (kept?.paused) return { status: "pending" };
      const own = wait.run ? round ?? (kept && await storedRound(wait.session.id, wait.run.id, kept)) : undefined;
      const found = wait.run ? own && { ...own, ...(kept ? { may: kept.may.bind(kept), offered: kept.offered.bind(kept), madeWay: kept.madeWay?.bind(kept) } : {}) } : wait.by === "app" && wait.afterwards === "end-step" ? await workRound(wait) : undefined;
      if (found && "status" in found) return found;
      const stop = await roundRefusal(found, wait.session.id);
      if (stop) return stop;
      signal.throwIfAborted();
      try {
        return await looks.get(request.check.checker.id)!(found!, request.check.params, signal);
      } catch {
        // The SDK embeds thrown messages in observations. Keep its transient-failure semantics without exposing private details.
        signal.throwIfAborted();
        throw new Error("CHECKER_FAILED");
      }
    },
  };
  /** A wait the round could never have looked at is not registered: the round hears why at once, not after its run is over. */
  const register = async (runId: string | undefined, sessionId: string, input: unknown): Promise<string | undefined> => {
    const on = object(input) && Array.isArray(input.on) ? input.on : [];
    for (const one of on) {
      if (!object(one) || one.kind !== "external" || typeof one.checker !== "string") continue;
      const id = one.checker;
      // An unknown checker or parameters it does not take: the SDK refuses those itself, with what is wrong.
      if (!problems.has(id) || problems.get(id)!(one.params ?? null) !== undefined) continue;
      if (runId && !rounds.has(runId)) await starting.get(sessionId);
      const why = await couldLook(runId ? rounds.get(runId) : undefined, sessionId, id, one.params, runId);
      if (why) return toolReply(why, runId ? deps.selectPrompt?.(runId) : undefined);
    }
    return undefined;
  };
  return {
    checkers,
    /** `start` starts a round of the session and remembers it (`remember`): what the round asks for meanwhile waits for that. */
    async starting<T>(sessionId: string, start: () => Promise<T>): Promise<T> {
      const work = start(), settled = work.then(() => undefined, () => undefined);
      starting.set(sessionId, settled);
      try { return await work; } finally { if (starting.get(sessionId) === settled) starting.delete(sessionId); }
    },
    /** A round started: what its waits will be checked against, until it is over and nothing it registered still waits. */
    remember(runId: string, authority: RoundCheckAuthority, events: { subscribe(listener: (event: { type: string }) => void): () => void }) {
      rounds.set(runId, { ...authority, started_at_ms: Date.now(), online: () => deps.online(authority.session_id) });
      // A round that already ended replays its end while subscribing: `off` is read only after the microtask, once it is set.
      let off: () => void = () => undefined;
      off = events.subscribe(event => {
        if (!isTerminalEventType(event.type)) return;
        ended.add(runId); queueMicrotask(() => off()); prune();
      });
    },
    open() {
      const runtime = deps.runtime();
      offs.push(runtime.waits.subscribe(prune));
      runtime.hooks.register({ id: REGISTER_HOOK, event: "tool-before", blocking: true, handler: async context => {
        if (context.toolName !== "board-wait" || !context.origin?.session) return { kind: "allow" as const };
        const why = await register(context.origin.run, context.origin.session, context.input);
        return why ? { kind: "deny" as const, why } : { kind: "allow" as const };
      } });
    },
    close() { for (const off of offs.splice(0)) off(); rounds.clear(); ended.clear(); },
  };
}

/**
 * Timed work the runtime keeps across restarts. Its runner is attached once, when the runtime is made; the Host registers
 * what each kind does later, so a task that falls due while the Host is still starting waits for its runner, however long,
 * instead of failing; the queue's own cancellation ends that wait.
 */
export function createPrologueSchedule() {
  const runners = new Map<string, (task: AgentScheduledTask) => Promise<void>>();
  /** Due tasks waiting for their kind's runner: told when `handle` registers one (Decision 88 D8: no fixed wait, no timer). */
  const waiting = new Map<string, Set<() => void>>();
  const runnerFor = (kind: string, signal: AbortSignal | undefined) => new Promise<(task: AgentScheduledTask) => Promise<void>>((resolve, reject) => {
    const found = runners.get(kind);
    if (found) { resolve(found); return; }
    if (signal?.aborted) { reject(signal.reason); return; }
    const listeners = waiting.get(kind) ?? new Set<() => void>();
    waiting.set(kind, listeners);
    const stop = () => { listeners.delete(ready); if (!listeners.size && waiting.get(kind) === listeners) waiting.delete(kind); signal?.removeEventListener("abort", cancelled); };
    const ready = () => { const runner = runners.get(kind); if (!runner) return; stop(); resolve(runner); };
    const cancelled = () => { stop(); reject(signal!.reason); };
    listeners.add(ready);
    signal?.addEventListener("abort", cancelled, { once: true });
  });
  const view = (task: QueuedTask): AgentScheduledTask => ({
    task_id: task.ref.id, key: task.key, session_id: task.sessionRef.id, kind: task.work.kind, payload: { ...task.work.payload },
    due_at: new Date(task.dueAtMs).toISOString(), state: task.state, attempts: task.attempts, runs: task.runs, ...(task.lastFailure ? { last_failure: task.lastFailure } : {}) });
  /** A task that falls due before its kind's runner is registered waits for it until the queue cancels this run (`signal`). */
  const run = async (task: QueuedTask, signal?: AbortSignal): Promise<void | QueueWorkResult> => {
    const runner = await runnerFor(task.work.kind, signal);
    try { await runner(view(task)); }
    catch (error) {
      // A task replays its key only while it has attempts left; a caller that wants retries says how many (none by default).
      // Unknown effects stay with SDK reconciliation.
      const code = (error as { code?: unknown } | null)?.code;
      if (task.attempts >= task.maxAttempts || signal?.aborted || code === "EFFECT_RECONCILE_REQUIRED" || code === "STORAGE_RECONCILE_REQUIRED") throw error;
      return { outcome: "retry" };
    }
  };
  /** The schedule port, once the runtime and the session index exist. */
  const port = (runtime: Runtime, index: SessionIndexStore, effects: PrologueEffects): NonNullable<PrologueRuntimePort["schedule"]> => ({
    enqueue: async (input, control) => {
      const session = await index.read(input.session_id);
      if (!session) throw agentErrors.session_unknown("Cannot schedule a missing session", { key: "workbench.prologue.error.session-missing" });
      const due = Date.parse(input.due_at);
      if (!Number.isFinite(due)) throw agentErrors.capability_unavailable("Invalid scheduled time", { key: "workbench.prologue.error.schedule-time" });
      return view(await runtime.queue.enqueue({ key: input.key, sessionRef: session.ref, work: { kind: input.kind, payload: { ...input.payload } }, dueAtMs: due,
        maxAttempts: input.max_attempts ?? 1 }, control));
    },
    cancel: async key => {
      await effects.beforeEffect(); effects.assertCurrent();
      const task = runtime.queue.find(key);
      if (!task) return null;
      if (task.state !== "queued") return view(task);
      return view(await effects.detach(() => runtime.queue.cancel(task.ref)));
    },
    find: key => { const task = runtime.queue.find(key); return task ? view(task) : null; },
    list: kind => runtime.queue.list().filter(task => !kind || task.work.kind === kind).map(view),
    handle: (kind, runner) => {
      runners.set(kind, runner);
      for (const ready of [...waiting.get(kind) ?? []]) ready();
      return () => { if (runners.get(kind) === runner) runners.delete(kind); };
    },
  });
  return { run, port };
}
