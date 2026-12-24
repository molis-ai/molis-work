import type { HostPersonEntry } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, requireSynchronous, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionUserAction,
  type ActionReference, type InferActionInput, type RetainedActionAuthority } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineAction } from "@molis-ai/molis-work-plugin-sdk";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { PROJECT_APPROVAL_RULE_CHANGE_SCHEMA, PROJECT_APPROVAL_RULE_FILTER_SCHEMA, TRUSTED_REVIEW_COMMAND_SCHEMA, TRUSTED_REVIEW_READ_SCHEMA,
  projectApprovalRuleActions, trustedReviewActions, type ProjectApprovalRuleChange, type ProjectApprovalRulePage,
  type TrustedReviewCommand, type TrustedReviewRead } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { projectApprovalRules } from "@molis-ai/molis-work-service-permissions";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { entryUserAction } from "./entry-user-action.js";
import { withProtectedHostAction } from "./installed-stage-identity.js";
import { openProjectPersonContext } from "./local-web-actions.js";
import { decideProjectReview, readProjectReview, type GrantShown, type ProtectedReviewEntry, type SendShown } from "./project-review-commands.js";
import { webEntryDoor, webEntryProvider } from "./web-entry-actions.js";
import { readLocalWebBody, sendLocalWebRefusal, sendLocalWebJson } from "./web-http.js";
import { shellPageRead, webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { requestHost } from "./web-http.js";
import { castTeamApproval } from "./team-spaces.js";
import type { PersonalAccountLease } from "./personal-auth.js";

interface Entry {
  readonly host: HostPersonEntry;
  readonly project: LocalHostProjectReference;
  readonly vote?: ProtectedReviewEntry["vote"];
  readonly shown?: SendShown | GrantShown;
  readonly onSaved?: ProtectedReviewEntry["onSaved"];
}
const door = webEntryDoor<Entry>("project:approvals");

/** Resolve the person's authority once in the project that owns the review. */
export function projectReviewPerson({ host, project }: Entry, signal: AbortSignal | undefined, assertCurrent: () => void) {
  assertCurrent();
  return host.withProject(project, ({ store }) => {
    assertCurrent();
    return openProjectPersonContext(host, project, store, signal).caller;
  }, { activatePlugins: true });
}

/**
 * What a decided command may go on with after this request has answered (a run that continues past its approved send) is still the person's: their
 * session, this Host and each target are asked every time, and only the request itself is not.
 */
async function goingOn(entry: Entry, controls: ProtectedReviewEntry): Promise<ProtectedReviewEntry> {
  const person = await projectReviewPerson(entry, undefined, controls.assertCurrent);
  const retain = (references: readonly ActionReference[], permissions: readonly string[] = []): RetainedActionAuthority => {
    const check = () => {
      if (entry.host.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Host is closing", { text_key: "common.error.unavailable" });
      for (const reference of references) requireSynchronous(person.assert_authority_current?.(reference, permissions));
    };
    check();
    return Object.assign(async () => {
      check();
      for (const reference of references) await person.validate_authority?.(reference);
      check();
    }, { assertCurrent: check, forTargets: (targets: readonly ActionReference[], options?: { readonly permissions?: readonly string[] }) => retain(targets, options?.permissions) });
  };
  return { ...controls, caller: { ...controls.caller, retain_background_authority: retain } };
}

async function controls({ host, project, vote, shown, onSaved }: Entry, exposed: ActionExecutionContext): Promise<ProtectedReviewEntry> {
  const assertCurrent = () => { exposed.signal?.throwIfAborted(); requireSynchronous(exposed.assert_authority_current?.()); };
  const action = exposed.user_action;
  if (action?.source !== "web") throw new ActionError("actions.forbidden", "Original approval entry closed", { text_key: "workbench.project.error.review-expired" });
  const caller = await projectReviewPerson({ host, project }, exposed.signal, assertCurrent);
  // A nested dispatch must carry the identical audit locator that the protected entry originally issued.
  return { caller, action: action as ProtectedReviewEntry["action"], assertCurrent, vote, ...(shown ? { shown } : {}), ...(onSaved ? { onSaved } : {}) };
}

/**
 * The management entry's calls (the CLI, the management MCP): one frozen `user_action` per call, issued by `invokeProjectReviewManagement`
 * alone, for the person on this machine and the project the transport verified. They go through the same two registered actions as the
 * page's, so the kernel settles each one: a refusal before the owner's action runs (cancelled, disconnected, stale) leaves its row as well.
 */
interface ManagementReview extends Entry {
  readonly action: ActionUserAction & { readonly source: "management" };
  assertCurrent(): void;
  readonly signal?: AbortSignal;
}
const managementIssued = new WeakMap<ActionUserAction, ManagementReview>();

function managementEntryOf(caller: ActionCallContext): ManagementReview | undefined {
  const held = caller.user_action ? managementIssued.get(caller.user_action) : undefined;
  if (!held) return undefined;
  if (caller.audience !== "user" || caller.actor_id !== LOCAL_PERSON_ACTOR_ID || caller.host_plugin || caller.delegated_by
    || caller.project_id !== held.project.project_id) throw new ActionError("actions.forbidden", "Original approval entry closed", { text_key: "workbench.project.error.review-expired" });
  return held;
}

async function managementControls(held: ManagementReview): Promise<ProtectedReviewEntry> {
  const caller = await projectReviewPerson(held, held.signal, held.assertCurrent);
  return { caller, action: held.action, assertCurrent: held.assertCurrent };
}

/** One of the two review actions, served to the page's door and to the management entry. */
function reviewEntryAction<Input, Output>(defined: { readonly definition: ActionDefinition<Input, Output> },
  serve: (entry: Entry, input: Input, controls: ProtectedReviewEntry) => Promise<Output>) {
  const decides = defined.definition.operation === "command";
  return defineAction<Input, Output>(defined.definition, async (caller, input) => {
    const held = managementEntryOf(caller), entry = held ?? door.entryOf(caller);
    const own = held ? await managementControls(held) : await controls(entry, caller);
    return await serve(entry, input, decides ? await goingOn(entry, own) : own);
  });
}

export const projectReviewEntryActions = {
  read: reviewEntryAction(door.define({ ...trustedReviewActions.read, scope: "project", effect: "read", title: "读取原决定请求",
    description: "向原动作提供方读取本人的待审对象和选项，或按原引用打开已决定的记录。", input_schema: TRUSTED_REVIEW_READ_SCHEMA }, unreachable),
  (entry, input, controls) => readProjectReview(entry.host, entry.project, input, controls)),
  decide: reviewEntryAction(door.define({ ...trustedReviewActions.decide, scope: "project", effect: "local_write", title: "提交本人决定",
    description: "对原请求的已阅版本选择一项，并在原动作实际提交时保存决定。", input_schema: TRUSTED_REVIEW_COMMAND_SCHEMA }, unreachable),
  (entry, input, controls) => decideProjectReview(entry.host, entry.project, input, controls)),
};

/** `door.define` gives the definition; the handler is `reviewEntryAction`'s, which serves both entries. */
function unreachable(): never { throw new ActionError("actions.forbidden", "Original approval entry closed", { text_key: "workbench.project.error.review-expired" }); }

const projectRuleEntries = {
  read: door.define({ ...projectApprovalRuleActions.read, scope: "project", effect: "read", title: "查看项目审批规则",
    description: "读取当前项目的审批规则、当前版本和原始历史。", input_schema: PROJECT_APPROVAL_RULE_FILTER_SCHEMA },
    ({ host, project }, input, caller) => host.withProject(project, runtime => {
      requireSynchronous(caller.assert_authority_current?.());
      return projectApprovalRules(runtime.store.db, project.project_id).page(input.cursor);
    })),
  change: door.define({ ...projectApprovalRuleActions.change, scope: "project", effect: "local_write", title: "修改项目审批规则",
    description: "本人按已阅版本修改项目默认要求或撤回现有规则，保留原因及历史。", input_schema: PROJECT_APPROVAL_RULE_CHANGE_SCHEMA },
    ({ host, project }, input, caller) => host.withProject(project, async runtime => {
      const owner = projectApprovalRules(runtime.store.db, project.project_id);
      // The type read from the schema lists every field; which come with which `kind` its `oneOf` has checked, and this type says it.
      await owner.change(input as ProjectApprovalRuleChange, caller.actor_id, new Date().toISOString(), {
        beforeEffect: () => caller.beforeEffect(), assertCurrent: () => requireSynchronous(caller.assert_authority_current?.()),
      });
      return owner.page();
    })),
};

export const projectApprovalsProvider = () => webEntryProvider("system.project-approvals", "项目审批",
  [...Object.values(projectReviewEntryActions), ...Object.values(projectRuleEntries)], { owner: "workbench", key: "workbench.provider.project-approvals" });

export function projectRulesFromSettings(input: {
  host: HostPersonEntry; project: LocalHostProjectReference; request: IncomingMessage; assertCurrent(): void;
}, change?: unknown, cursor?: NonNullable<ProjectApprovalRulePage["next_cursor"]>): Promise<ProjectApprovalRulePage> {
  const call = { host: input.host, request: input.request, reference: input.project, entry: input, assertCurrent: input.assertCurrent };
  return change === undefined ? door.invoke(call, projectRuleEntries.read.definition, cursor ? { cursor } : {})
    : door.invoke(call, projectRuleEntries.change.definition, change as InferActionInput<typeof PROJECT_APPROVAL_RULE_CHANGE_SCHEMA>);
}

export async function handleProjectReviewHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: HostPersonEntry,
  project: LocalHostProjectReference, accountCurrent?: () => void, lease?: PersonalAccountLease) {
  const read = request.method === "POST" && url.pathname === "/api/project-approvals/request";
  if (!read && (request.method !== "POST" || url.pathname !== "/api/project-approvals/decide")) return false;
  const control = authorizationSettingsControl(request, response, host, accountCurrent);
  try {
    if (!webManagementAuthenticated(request)) throw new ActionError("actions.forbidden", "Missing authenticated page identity", { text_key: "common.error.forbidden" });
    control.assertCurrent();
    const vote = shellPageRead(request, "http://" + requestHost(request)) ? workbenchVote(lease, control.assertCurrent) : undefined;
    const call = { host, request, reference: project, entry: { host, project, vote }, assertCurrent: control.assertCurrent };
    const body: unknown = await readLocalWebBody(request);
    const result = read ? await door.invoke(call, projectReviewEntryActions.read.definition, body as TrustedReviewRead)
      : await door.invoke(call, projectReviewEntryActions.decide.definition, body as TrustedReviewCommand);
    sendLocalWebJson(response, 200, result);
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  }
  return true;
}

const workbenchVote = (lease: PersonalAccountLease | undefined, assertCurrent: () => void): ProtectedReviewEntry["vote"] =>
  lease && ((team, command, signal) => castTeamApproval(lease, team, command, assertCurrent, signal));

/**
 * Decides a command that sends or lets work run by itself, for the person's press on the platform's own card (`plugin-send-card-http.ts`,
 * `plugin-grant-card-http.ts`, which have checked that the shell asks):
 * `shown` is what that card had on it. Until the decision is saved `pageCurrent` is asked too: the card has to be there still. From then on the letter
 * is on its way, and leaving the page neither takes it back nor loses what came of it (C-08): the session, the account and this Host are asked alone.
 */
export function decideFromCard({ host, project, request, lease, accountCurrent, pageCurrent }: { host: HostPersonEntry; project: LocalHostProjectReference; request: IncomingMessage; lease?: PersonalAccountLease; accountCurrent?(): void; pageCurrent(): void },
  shown: SendShown | GrantShown, command: TrustedReviewCommand) {
  let saved = false;
  const assertCurrent = () => {
    accountCurrent?.();
    if (host.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Host is closing", { text_key: "common.error.unavailable" });
    if (!saved) pageCurrent();
  };
  return door.invoke({ host, request, reference: project, entry: { host, project, shown, onSaved: now => { saved = now; }, vote: workbenchVote(lease, assertCurrent) }, assertCurrent }, projectReviewEntryActions.decide.definition, command);
}

/** The resident management transport has verified Home, project, origin, token and one-time key. */
export async function invokeProjectReviewManagement(host: HostPersonEntry, project: LocalHostProjectReference, name: keyof typeof trustedReviewActions,
  input: unknown, callId: string, signal?: AbortSignal, accountCurrent?: () => void) {
  const assertCurrent = () => {
    signal?.throwIfAborted();
    requireSynchronous(accountCurrent?.());
    if (host.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Management host is closing", { text_key: "common.error.unavailable" });
  };
  assertCurrent();
  const action = Object.freeze({ ...entryUserAction("management", project.project_id, { id: callId }), source: "management" as const });
  managementIssued.set(action, { host, project, action, assertCurrent, ...(signal ? { signal } : {}) });
  const definition = projectReviewEntryActions[name].definition;
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user",
    principal: { kind: "human", entry: "cli" }, permissions: [], user_action: action, allowed_actions: [{ capability_id: definition.capability_id }], call_id: callId,
    ...(signal ? { signal } : {}), validate_authority: async () => { assertCurrent(); }, assert_authority_current: () => { assertCurrent(); } };
  // Held as a protected action for the call, so the Host keeps its identity (`snapshotHostUserAction`) and the handler finds it here.
  try { return await withProtectedHostAction(action, () => bindActionClient(host.actionClient(project), () => caller).invoke(definition as ActionDefinition<unknown, unknown>, input)); }
  finally { managementIssued.delete(action); }
}
