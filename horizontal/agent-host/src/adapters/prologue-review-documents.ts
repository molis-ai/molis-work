import { NOBODY_TO_ASK, REJECTED_EDIT, hostNote } from "../run-prompts.js";
import { DEFAULT_MODULE_CONFIG, WORKSPACE_COMMAND_KIND, type ExactRef, type Runtime } from "@prologue/sdk";
import { DELEGATION_TOOLS, DELIVERY_TOOLS, GATEWAY_TOOLS, MEMORY_TOOLS, feedbackFor } from "../gateway-prompts.js";
import { ROUND_REPORT_TOOL, gatewayInput, parseCapability } from "./prologue-action-invocation.js";
import { actionToolReview, gatewayReview } from "./prologue-gateway-review.js";
import { isGatewayChange } from "./prologue-action-gateway.js";
import { ACTION_TOOL_PREFIX, actionToolRefs } from "./prologue-action-tools.js";
import { PrologueApprovalBridge, type ProloguePendingPort } from "./prologue-approvals.js";
import { mcpConnectionId } from "./prologue-mcp-dispatch.js";
import type { PrologueSurfaces } from "./prologue-surfaces.js";
import { actionReferenceOf, isRecord, sameActionReference } from "@molis-ai/molis-work-plugin-sdk";
import { asksNobody, wasSetOffByItself, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentReviewDocument, AgentReviewLaterStep, AgentReviewWords, AgentToolOperationReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { PrologueActionReviews } from "./prologue-action-reviews.js";
import type { AskedStep } from "./prologue-later-steps.js";
import { reviewField, reviewProposalVersion, reviewText } from "../review-decisions.js";
import { createSurfaceReview, type SurfaceReview } from "./prologue-surface-review.js";
import type { ConversationBoards } from "./prologue-conversation-board.js";
import { readResource, type NodeHost, type PrologueNodeAdapterOptions, type RoundState } from "./prologue-node-kit.js";
import type { SessionIndexStore } from "./prologue-session-index.js";
import { prologueReviewReference } from "./prologue-review-decisions.js";
import { inspectReviewEffect } from "./prologue-checkpoints.js";
import { bindUnknownWrite, headOf, isUnknownWrite, settleSaid } from "./prologue-unknown-writes.js";
import { writeCheckKey } from "./prologue-write-checks.js";
import type { ReviewDecisionStore } from "../review-decisions.js";
import { agentErrors } from "../errors.js";
import { reviewRefresh, reviewNotice, type PolicySource } from "../review-helpers.js";
import { commandFile } from "../command-rules.js";
import { actionReviewPermission, askedAlike, commandPermission, localPagePermission, mcpToolPermission, nobodyAsked, NOBODY_ASKED, folderWritePermission, surfacePermission, type ReviewPermission } from "../review-decisions.js";
import { BLANK_PAGE, reversibleAppAction, servedHere, standingPlaces } from "./prologue-surfaces.js";

/**
 * What the person reviews before a held operation goes through (W4-06 split this out of the Node composition): the
 * pending-question port, the card for each kind of operation, the approval bridge, and the review history a project reads
 * back after a restart.
 */
interface ReviewDeps {
  readonly runtime: Runtime;
  readonly host: NodeHost;
  readonly state: RoundState;
  readonly index: SessionIndexStore;
  readonly options: PrologueNodeAdapterOptions;
  readonly surfaces: () => PrologueSurfaces | undefined;
  readonly conversationBoards: ConversationBoards;
  readonly decisions: ReviewDecisionStore;
  readonly folderChecks: import("./prologue-checks.js").RoundChecks;
}

type Pending = Parameters<ProloguePendingPort["document"]>[0];
type Effect = NonNullable<ReturnType<Runtime["effects"]["get"]>>;
type Card = Awaited<ReturnType<ProloguePendingPort["document"]>>;
type ActiveRun = NonNullable<ReturnType<RoundState["activeRuns"]["get"]>>;
type RunDirectories = NonNullable<Awaited<ReturnType<typeof attemptOf>>["attempt"]>["frozen"]["directories"];
/** A lasting answer to a step on an interface; `permission` is what it rests on, when that is not the interface's own. */
interface SurfaceAnswer { readonly source: PolicySource; readonly permission?: ReviewPermission; assertCurrent(): void }

const attemptOf = async (deps: ReviewDeps, pending: Pending) => {
  const index = await deps.index.read(pending.origin!.session!);
  return { index, attempt: index?.attempts.find(item => item.run_id === pending.origin!.run) };
};
/** Whether nobody is there in the round this is asked in: `by-itself`, nobody set it off; `scheduled`, a time the person set gave it out and nobody is asked. Said by the round, or by the one it is a sub-task of. */
async function nobodyIn(deps: ReviewDeps, { origin }: Pending): Promise<"scheduled" | "by-itself" | undefined> {
  let at = origin?.session && origin.run ? { session_id: origin.session as string, run_id: origin.run as string | undefined } : undefined, alone = false;
  for (const seen = new Set<string>(); at && !seen.has(at.session_id);) {
    seen.add(at.session_id);
    const index = await deps.index.read(at.session_id), run_id = at.run_id, pieces = index?.attempts.find(item => item.run_id === run_id)?.pieces_of_work;
    if (asksNobody(pieces)) return "scheduled";
    alone ||= wasSetOffByItself(pieces);
    at = index?.parent_run;
  }
  return alone ? "by-itself" : undefined;
}
const jsonObject = (input: string, message: string) => {
  const args = JSON.parse(input);
  if (!isRecord(args)) throw agentErrors.review_unreadable(message, { key: "workbench.agent-review.unreadable" });
  return args;
};

/** The view a card is drawn from, with the words the Host has for the action where its contract names none. What is held and checked stays the original. */
const inWords = ({ options }: ReviewDeps, view: ActionView): ActionView => {
  const title_text = view.action.title_text ?? options.actionTitle?.(view);
  return title_text === view.action.title_text ? view : { ...view, action: { ...view.action, title_text } };
};

const fixedToolCard = (tool: string, { capability_id, provider_id }: ExactActionReference, args: Record<string, unknown>, summary: string): AgentToolOperationReviewDocument => ({ kind: "tool-operation", tool, summary_text: [summary], fields: [
  reviewField("capability", { value: capability_id }), reviewField("provider", { value: provider_id }), reviewField("arguments", { value: JSON.stringify(args, null, 2) })] });

type HeldAction = ReturnType<PrologueActionReviews["forEffect"]>;

/** What exactly a step would do, and by which action: with anything of it changed, an answer given beforehand is not this step's. */
const stepVersion = ({ capability_id, provider, action }: ActionView, tool: string, input: unknown, account: string | undefined) => reviewProposalVersion([tool, input, account ?? null, capability_id, provider, action]);

/** The card of a later step as its turn would show it, by the action held for the first; none for another action. It throws for one that could not be made as it was asked for. */
async function stepAhead(deps: ReviewDeps, held: HeldAction, { id, name, input }: AskedStep): Promise<{ account: string | undefined; input: unknown; document: AgentToolOperationReviewDocument } | undefined> {
  const { view } = held, args = isRecord(input) ? input : {}, gateway = isGatewayChange(name);
  if (gateway && (args.capability_id !== view.capability_id || args.provider_id !== view.provider.provider_id)) return undefined;
  const asked = gateway ? gatewayInput(view, parseCapability(feedbackFor(), args)) : input, { accountSelection: selection } = await held.ahead(id, asked);
  return { account: selection?.account, input: asked, document: gateway ? gatewayReview(JSON.stringify(args), inWords(deps, view), name, selection)
    : view.action.agent_scenario?.review || selection ? actionToolReview(inWords(deps, view), name, args, selection) : fixedToolCard(name, actionReferenceOf(view), args, view.action.title) };
}

/** A change through the business gateway, a catalog action, or an MCP call: the card from the round's frozen tools. */
async function actionCard(deps: ReviewDeps, pending: Pending, effect: Effect, subject: { name: string; input?: unknown }): Promise<Card | undefined> {
  if (isGatewayChange(subject.name)) {
    if (typeof subject.input !== "string") throw agentErrors.review_unreadable("Action change arguments unavailable", { key: "workbench.agent-review.unreadable" });
    const { attempt } = await attemptOf(deps, pending);
    const live = effect.state === "awaiting-approval" && deps.state.activeRuns.get(pending.origin!.run!)?.live();
    const fixed = !attempt?.frozen.action_gateway && subject.name === GATEWAY_TOOLS.change && attempt?.frozen.action_tools;
    if (fixed) {
      const args = jsonObject(subject.input, "Invalid action arguments");
      if (!fixed.some(ref => sameActionReference(ref, { capability_id: String(args.capability_id ?? ""), provider_id: typeof args.provider_id === "string" ? args.provider_id : undefined }) && typeof args.capability_id === "string")) throw agentErrors.review_not_permitted("Action outside frozen tool selection", { key: "common.error.forbidden" });
    } else if (!attempt?.frozen.action_gateway) throw agentErrors.review_not_permitted("Change is outside this run's action gateway", { key: "common.error.forbidden" });
    // History is drawn from the original proposal, never today's directory or
    // a recreated live gateway. This card cannot authorize execution.
    if (!live || !fixed && !deps.state.gatewayRuns.has(pending.origin!.session!)) return { kind: "tool-operation", tool: subject.name, summary_text: [effect.proposal.summary],
      fields: [reviewField("exact-arguments", { value: subject.input, format: "exact" })] };
    const selected = deps.state.actionReviews.get(pending.origin!.session!)?.forEffect(effect);
    if (!selected) throw agentErrors.review_unreadable("Cannot read original action review authority", { key: "workbench.agent-review.unreadable" });
    return gatewayReview(subject.input, inWords(deps, selected.view), subject.name, selected.control.accountSelection);
  }
  if (subject.name.startsWith(ACTION_TOOL_PREFIX)) {
    if (typeof subject.input !== "string") throw agentErrors.review_unreadable("Action arguments unavailable", { key: "workbench.agent-review.unreadable" });
    const { attempt } = await attemptOf(deps, pending);
    const selected = attempt && actionToolRefs(attempt.frozen.action_tools ?? []).get(subject.name);
    if (!selected) throw agentErrors.review_not_permitted("Action outside frozen tool selection", { key: "common.error.forbidden" });
    const args = jsonObject(subject.input, "Invalid action arguments");
    const held = deps.state.actionReviews.get(pending.origin!.session!)?.forEffect(effect);
    if ((held?.view.action.agent_scenario?.review || held?.control.accountSelection) && sameActionReference(actionReferenceOf(held.view), selected))
      return actionToolReview(inWords(deps, held.view), subject.name, args, held.control.accountSelection);
    return fixedToolCard(subject.name, selected, args, effect.proposal.summary);
  }
  if (subject.name.startsWith("mcp:")) {
    if (typeof subject.input !== "string") throw agentErrors.review_unreadable("Original MCP arguments unavailable", { key: "workbench.agent-review.unreadable" });
    const { attempt } = await attemptOf(deps, pending);
    const selected = attempt?.frozen.mcp_tools.find(item => `mcp:${mcpConnectionId(item)}/${item.tool}` === subject.name);
    if (!selected) throw agentErrors.review_not_permitted("MCP operation outside frozen tool selection", { key: "common.error.forbidden" });
    jsonObject(subject.input, "Invalid MCP arguments");
    return { kind: "mcp", server: selected.server_label ?? selected.server, tool: selected.tool, arguments_json: subject.input };
  }
  return undefined;
}

/**
 * A project instruction file the runtime reads into later rounds (`AGENTS.md` and the like): the names are the runtime's own
 * (`config.context.instructionNames`, which Work leaves at their defaults), matched as it matches them, by path suffix on a segment boundary.
 */
const INSTRUCTION_NAMES_LOWER = DEFAULT_MODULE_CONFIG.context.instructionNames.map(name => name.replaceAll("\\", "/").toLowerCase());
const instructionFile = (filePath: string) => {
  const normalized = filePath.replaceAll("\\", "/").replace(/^(?:\.\/)+/u, "").toLowerCase();
  return INSTRUCTION_NAMES_LOWER.some(name => normalized === name || normalized.endsWith(`/${name}`));
};

/** What the platform itself records for a round, by the name the person knows it by. */
const OWN_RECORDS: Readonly<Record<string, string>> = {
  [MEMORY_TOOLS.remember]: "workbench.kit.tool-title.remember",
  [MEMORY_TOOLS.propose]: "workbench.kit.tool-title.suggest-memory",
  [MEMORY_TOOLS.forget]: "workbench.kit.tool-title.forget-memory",
  [MEMORY_TOOLS.erase]: "workbench.kit.tool-title.erase-from-memory",
  [GATEWAY_TOOLS.suggest]: "workbench.kit.tool-title.suggest-action",
  [DELIVERY_TOOLS.report]: "workbench.kit.tool-title.report-delivery",
  [ROUND_REPORT_TOOL]: "workbench.kit.tool-title.submit-result",
  [DELEGATION_TOOLS.start]: "workbench.kit.tool-title.delegate-work",
  [DELEGATION_TOOLS.follow]: "workbench.kit.tool-title.follow-up-delegated-work",
  [DELEGATION_TOOLS.stop]: "workbench.kit.tool-title.stop-delegated-work",
};

/** A write nobody was asked about, in the words an approval of it would have had: the file or command it was, or what the platform was to record. */
async function unaskedCard(deps: ReviewDeps, { proposal: { origin, subject, summary, kind, reviewRef } }: Effect): Promise<AgentReviewDocument> {
  const card = reviewRef && await workspaceCard(deps, { origin } as Pending, reviewRef).catch(() => undefined);
  if (card) return card;
  if (subject.what !== "tool" || typeof subject.input !== "string") return { kind: "tool-operation", tool: kind, summary_text: [summary], fields: [] };
  const key = OWN_RECORDS[subject.name];
  if (!key) return { kind: "tool-operation", tool: subject.name, summary_text: [summary], fields: [reviewField("exact-arguments", { value: subject.input, format: "exact" })] };
  const { title, text, passage, summary: told } = jsonObject(subject.input, "Invalid arguments"), said = [title, text, passage, told].filter(one => typeof one === "string" && one.trim()).join("\n");
  return { kind: "tool-operation", tool: subject.name, summary_text: [{ owner: "workbench", key }], action_text: [{ owner: "workbench", key }], fields: said ? [reviewField("content", { value: said })] : [] };
}

/** A command or a file change in the round's own workspace: read from the exact review resource the runtime published. */
async function workspaceCard(deps: ReviewDeps, pending: Pending, ref: ExactRef<"resource">, permit?: (permission: ReviewPermission) => void): Promise<Card> {
  const review = await readResource(deps.runtime, ref);
  const index = pending.origin?.session ? await deps.index.read(pending.origin.session) : undefined;
  const attempt = index?.attempts.find(each => each.run_id === pending.origin?.run);
  // What runs beside a round's own steps, for this very conversation, has a root the Host took for it in the same folder.
  const beside = pending.origin?.session && deps.folderChecks.rootFor(review.rootRef?.id)?.session === pending.origin.session;
  const root = pending.origin?.run && (beside ? review.rootRef : deps.state.activeRuns.get(pending.origin.run)?.live() ? deps.state.runRoots.get(pending.origin.run) : attempt?.root_ref);
  if (!root || review.rootRef?.kind !== root.kind || review.rootRef?.id !== root.id || review.rootRef?.revision !== root.revision) throw agentErrors.review_not_permitted("Review root does not match the authorized workspace", { key: "common.error.forbidden" });
  const childDirectory = index?.parent_run && attempt?.frozen.directory?.canonical_path;
  if (review.kind === WORKSPACE_COMMAND_KIND && review.version === 1
    && typeof review.executable === "string" && Array.isArray(review.argv) && review.argv.every((arg: unknown) => typeof arg === "string")
    && typeof review.cwd === "string" && Number.isFinite(review.timeoutMs) && review.timeoutMs > 0
    && Array.isArray(review.envAllowlist) && review.envAllowlist.every((name: unknown) => typeof name === "string") && typeof review.escalate === "boolean") {
    // Extra access the command names (paths, network) is shown exactly as asked; one the card cannot read is not approvable.
    const grants = review.grants === undefined ? undefined : commandGrants(review.grants);
    if (grants === null) throw agentErrors.review_unreadable("Cannot read additional command access", { key: "workbench.agent-review.unreadable" });
    const run = pending.origin?.run ? deps.state.activeRuns.get(pending.origin.run) : undefined;
    const directories = attempt?.frozen.directories, directory = attempt?.frozen.directory?.canonical_path;
    // What a decision on this command allows comes from the plan the runtime published, as published (105-1a).
    const plan = { executable: review.executable, argv: review.argv, cwd: review.cwd, envAllowlist: review.envAllowlist,
      background: review.background === true, outlivesRun: review.outlivesRun === true, ...(directory ? { workspacePath: directory } : {}) };
    // No lasting allow is offered for a command that runs without a working sandbox: none would ever answer it (D-28).
    // Nor for one in a round whose every change is the person's to see: the person's checks are asked each time there too, whatever the tier
    // (S-assistant-round-folder).
    const mayKeep = Boolean(directory && attempt?.frozen.directory?.realpath_verified && !directories?.review_each_change && run?.stop && run.usePolicy && deps.runtime.capabilities.sandbox === "present");
    // One of the person's checks answers to the switch they turned it on with, and to nothing else (S-42).
    const checked = await deps.folderChecks.review(review, mayKeep), check = checked?.check;
    const permission = permit && index ? checked?.permission ?? commandPermission(index.owner, { ...plan, timeoutMs: review.timeoutMs, escalate: review.escalate,
      ...(review.grants !== undefined ? { grants: review.grants } : {}) }, mayKeep && !check, check ? undefined : await commandFile(plan)) : undefined;
    if (permission) permit!(permission);
    const sameFiles = permission?.files?.[0]?.slot;
    return { kind: "command", ...(directory ? { workspace_path: directory } : {}), command: review.executable, args: review.argv, cwd: review.cwd,
      timeout_ms: review.timeoutMs, env_allowlist: review.envAllowlist, escalate: review.escalate, ...(grants ? { grants } : {}),
      ...(review.background === true ? { background: true, outlives_run: review.outlivesRun === true } : {}),
      ...(sameFiles ? { same_files: sameFiles } : {}),
      ...(check ? { check: { display_name: check.display_name, command: check.command, when: check.when } } : {}) };
  }
  if (review.kind !== "workspace-patch" || review.version !== 1 || typeof review.path !== "string"
    || typeof review.baseExists !== "boolean" || typeof review.baseText !== "string" || typeof review.nextText !== "string") throw agentErrors.review_unreadable("Incomplete edit review", { key: "workbench.agent-review.unreadable" });
  // A file a conversation's main round writes joins its scope; other conversations under way that cover it are named on the card.
  const origin = pending.origin, sessionId = origin?.run && origin.session && deps.state.liveSessions.get(origin.session) === origin.run ? origin.session : undefined;
  let concurrent_text: AgentReviewWords[] = [];
  if (sessionId) {
    const boards = deps.conversationBoards;
    void boards.project.touch(sessionId, review.path).catch(() => undefined);
    try {
      const concurrent = index ? await boards.project.related(index.owner.project_id, sessionId, review.path) : undefined;
      concurrent_text = (concurrent?.overlaps ?? []).map(({ conversation }) => [reviewText(conversation.state === "running"
        ? "workbench.assistant-review.overlap-running" : "workbench.assistant-review.overlap-waiting", { title: conversation.title })]);
    } catch { /* the card still shows the change itself */ }
  }
  // A write into the round's own folder, or a sub-task's into it (user 2026-12-21), carries that folder as its
  // permission: a folder that was read-write when the round started answers the write while it stays so (spec §5.9 item 38).
  const run = pending.origin?.run ? deps.state.activeRuns.get(pending.origin.run) : undefined, directories = attempt?.frozen.directories;
  if (permit && index && directories) {
    // A worktree is a checkout of the default working directory, which is always read-write. A project instruction file keeps its card
    // (user 2026-12-15): later rounds read it as instructions, so what goes into it is the person's to see first. One-way tightening on the
    // runtime's own list of those names (decision 90).
    const folder = directories.execution.kind === "folder" ? directories.execution.workspace_id : directories.default;
    permit(folderWritePermission(index.owner, folder, !directories.review_each_change && directories.read_write.includes(folder) && !instructionFile(review.path)
      && Boolean(run?.stop && run.usePolicy)));
  }
  // The check before review of exactly this text, when the round's hook made one (prologue-write-checks.ts).
  const checks = pending.origin?.session ? deps.state.writeChecks.get(writeCheckKey(pending.origin.session, review.path, review.nextText)) : undefined;
  return { kind: "text-edit", ...(childDirectory ? { workspace_path: childDirectory } : {}), target_path: review.path, exists: review.baseExists,
    before_text: review.baseExists ? review.baseText : null, after_text: review.nextText, ...(concurrent_text.length ? { concurrent_text } : {}), ...(checks ? { checks: structuredClone(checks) } : {}) };
}

/** The pending port the approval bridge uses: read, whether it can be answered now, answer, and the card to show. */
export function createPendingPort(deps: ReviewDeps): ProloguePendingPort {
  const { runtime, state, options } = deps;
  const surfaceReviews = new WeakMap<Pending, SurfaceReview>();
  const proposalPermissions = new WeakMap<Pending, ReviewPermission>();
  /**
   * What lets a plugin's round act on a page served from this computer without a question (Decision 138): it works in the project's own
   * read-write folder, and the project is not cautious. Either one taken back is asked about again from the next step on. A page that shows
   * another site inside it is asked about as that site is: the sign-ins there are the person's.
   */
  const localPage = async (owner: { project_id: string; plugin_id: string }, directories: RunDirectories, run: ActiveRun, action: string, review: SurfaceReview): Promise<SurfaceAnswer | undefined> => {
    if (!directories || directories.review_each_change || owner.plugin_id === ASSISTANT_PLUGIN_ID || !run.stop || !run.usePolicy) return undefined;
    const folder = directories.execution.kind === "folder" ? directories.execution.workspace_id : directories.default;
    if (!directories.read_write.includes(folder) || action !== "navigate" && await review.showsOtherSites()) return undefined;
    const permission = localPagePermission(owner);
    const [tier, writable] = await Promise.all([options.reviewQueue?.matchRule(permission, false), options.reviewQueue?.matchRule(folderWritePermission(owner, folder, true), false)]);
    return tier && writable ? { source: tier.source, permission, assertCurrent: () => { tier.assertCurrent(); writable.assertCurrent(); } } : undefined;
  };
  return {
    async read(ref) {
      return runtime.effects.pendings.read(ref);
    },
    async withdrawn(pending) {
      const ref = pending.effectRef && runtime.effects.get(pending.effectRef)?.proposal.reviewRef;
      const review = pending.state === "open" && ref ? await readResource(runtime, ref).catch(() => undefined) : undefined;
      return review?.kind === WORKSPACE_COMMAND_KIND && await deps.folderChecks.withdrawn(pending.ref, review.stdin);
    },
    canAnswer(ref) {
      // EffectChain.whenSettled and ordinary Pending waits have different
      // wait registries in this SDK. hasLiveWaiter only covers the latter.
      // Require the actual live SDK Run plus its exact still-waiting effect;
      // restored references never enter activeRuns and cannot be approved.
      const pending = runtime.effects.pendings.get(ref);
      const effect = pending?.effectRef && runtime.effects.get(pending.effectRef);
      const run = pending?.origin?.run ? state.activeRuns.get(pending.origin.run) : undefined;
      return pending?.state === "open" && effect?.state === "awaiting-approval"
        && effect.pending?.ref.id === ref.id && effect.pending.ref.revision === ref.revision
        && effect.proposal.origin?.run === pending.origin?.run && effect.proposal.origin?.session === pending.origin?.session
        && Boolean(run?.live());
    },
    finalPresentation(pending, document) {
      const presented = surfaceReviews.get(pending)?.present() ?? document;
      const runId = pending.origin?.run;
      const run = runId ? state.activeRuns.get(runId) : undefined;
      // A command that runs without a working sandbox is asked every time: the card offers no lasting choice for it (D-28).
      if (presented.kind === "command" && runtime.capabilities.sandbox !== "present") return { ...presented, session_rule_blocked: true };
      if (run?.stop && run.usePolicy) return presented;
      if (presented.kind === "command") return { ...presented, session_rule_blocked: true };
      if (presented.kind !== "tool-operation" || !presented.round_allow) return presented;
      const { round_allow: _roundAllow, ...once } = presented;
      return once;
    },
    async later(pending, permission) {
      const effect = pending.effectRef && runtime.effects.get(pending.effectRef), { origin, subject } = effect?.proposal ?? {}, kind = askedAlike(permission);
      if (!effect || !kind || !permission?.action || !origin?.session || !origin.run || !origin.toolCall || subject?.what !== "tool") return [];
      const steps = state.laterSteps.after(origin.run, origin.toolCall).filter(({ name }) => name === subject.name);
      const held = steps.length ? state.actionReviews.get(origin.session)?.forEffect(effect) : undefined, owner = held && (await deps.index.read(origin.session))?.owner;
      if (!held || held.mcp_tool || !owner) return [];
      const later: AgentReviewLaterStep[] = [];
      for (const step of steps) {
        // One that is something else, or that would be refused as it stands, is left to its own turn.
        const ahead = await stepAhead(deps, held, step).catch(() => undefined);
        if (ahead && askedAlike(actionReviewPermission(owner, held.view, ahead.account, true, ahead.input)) === kind)
          later.push({ step_id: step.id, version: stepVersion(held.view, step.name, step.input, ahead.account), document: ahead.document });
      }
      return later;
    },
    answered(pending) {
      const effect = pending.effectRef && runtime.effects.get(pending.effectRef), { origin, subject } = effect?.proposal ?? {};
      const given = origin?.run && origin.toolCall ? state.laterSteps.take(origin.run, origin.toolCall) : undefined;
      // A check of the person's wants them asked about this very step after all.
      if (!given || !effect || !origin?.session || subject?.what !== "tool" || typeof subject.input !== "string" || state.askedSteps.has(`${origin.run}\0${origin.toolCall}`)) return undefined;
      const held = state.actionReviews.get(origin.session)?.forEffect(effect);
      return held && stepVersion(held.view, subject.name, JSON.parse(subject.input), held.control.accountSelection?.account) === given.version ? given : undefined;
    },
    keepAnswers(pending, answers, actor_id, boundary) { if (pending.origin?.run) state.laterSteps.keep(pending.origin.run, answers, actor_id, boundary); },
    dropAnswers(pending, answers) { if (pending.origin?.run) state.laterSteps.drop(pending.origin.run, answers?.map(answer => answer.step_id)); },
    async answer(ref, answer, assertBeforeAnswer) { return runtime.effects.answer(ref, answer, { assertBeforeAnswer }); },
    async approvalAuthority(pending, owner) {
      const run = pending.origin?.run && state.activeRuns.get(pending.origin.run);
      if (!run) throw agentErrors.review_unreadable("Original run grant is unreadable", { key: "workbench.agent-review.unreadable" });
      const effect = pending.effectRef && runtime.effects.get(pending.effectRef), subject = effect?.proposal.subject;
      const surfaceReview = surfaceReviews.get(pending);
      if (subject?.what === "surface" && !surfaceReview) throw agentErrors.review_unreadable("Original surface review not verified", { key: "workbench.agent-review.unreadable" });
      const changesAction = subject?.what === "tool" && (isGatewayChange(subject.name) || subject.name.startsWith(ACTION_TOOL_PREFIX));
      const action = effect && changesAction
        ? state.actionReviews.get(pending.origin!.session!)?.forEffect(effect) : undefined;
      const nativeMcp = subject?.what === "tool" && subject.name.startsWith("mcp:");
      const mcp = nativeMcp && effect && typeof subject.input === "string"
        ? run.mcp?.approval(effect.ref, effect.proposal.origin, subject.name, jsonObject(subject.input, "Original MCP arguments unavailable")) : undefined;
      if (nativeMcp && !mcp) throw agentErrors.mcp_refused("Original MCP call or tool binding unavailable", { key: "workbench.prologue.error.tool-changed" });
      const acting = subject?.what === "surface" ? subject.action : "", leaving = effect && subject?.what === "surface" ? runtime.surfaces.reviewTarget(effect.ref)?.expected.scope : undefined;
      const places = effect && subject?.what === "surface" && pending.origin?.session && pending.origin.run ? standingPlaces(subject, effect.proposal.kind, leaving) : [];
      const nobody = await nobodyIn(deps, pending);
      const app = nobody === undefined && places.length ? await attemptOf(deps, pending).then(async ({ index, attempt }) => {
        const matched = await Promise.all(places.map(async (place): Promise<SurfaceAnswer | undefined> => index && ((leaving === BLANK_PAGE ? undefined : await options.reviewQueue?.matchSurface(index.owner.project_id, index.owner.plugin_id, place))
          ?? (servedHere(place) ? await localPage(index.owner, attempt?.frozen.directories, run, acting, surfaceReview!) : undefined))));
        // Where the step ends is what answers it; the page it leaves for another site has to be let as well.
        return matched[0] && matched.every(one => one !== undefined) ? { source: matched[0].source, permission: matched[0].permission, assertCurrent: () => { for (const one of matched) one!.assertCurrent(); } } : undefined;
      }) : undefined;
      // A page changes by itself. On a site the person lets AI act on, one that changed is refused by the runtime as the step is done, and the model looks
      // again. Held for a card that reads the page as it was, it would leave them one they can only refuse. Should the allow not answer it after all, it is
      // the person's, with everything a card of theirs is checked by.
      let byPage = app !== undefined && subject?.what === "surface" && subject.surface === "browser";
      const selected = subject?.what === "surface" ? surfaceReview!.control : action?.control ?? mcp, checked = () => byPage ? undefined : selected;
      if (changesAction && !selected) throw agentErrors.review_unreadable("Cannot read original action review authority", { key: "workbench.agent-review.unreadable" });
      const rulesAllowed = Boolean(run.stop && run.usePolicy);
      const facts = mcp?.facts ?? action?.mcp_tool;
      const permission = facts ? mcpToolPermission(owner, facts, rulesAllowed && !action?.mcp_tool?.confirmationRequired(), !!mcp?.trusted_read)
        : action ? actionReviewPermission(owner, action.view, action.control.accountSelection?.account, rulesAllowed, action.input)
        : app?.permission ?? proposalPermissions.get(pending) ?? (subject?.what === "surface" && effect
          ? surfacePermission(subject, rulesAllowed && surfaceReview!.reviewable() && reversibleAppAction(subject.action, effect.proposal.kind)) : undefined);
      // A command's one automatic answer: the person's lasting allow of this exact plan, or the efficient workspace tier while the
      // Host reports a working system sandbox (`runtime.capabilities`), which bounds what the command can write and reach. A write into the
      // round's own folder is answered by that folder's 「可读写」 switch (spec §5.9 item 38).
      // A check of the person's wants them asked about this very step: nothing answers it for them.
      const step = effect?.proposal.origin, theirs = Boolean(step?.run && step.toolCall && state.askedSteps.has(`${step.run}\0${step.toolCall}`));
      const refused = permission && options.reviewQueue?.refusal(permission);
      // What they let an AI do for good is for while somebody is there, but for what they let go out to one repository at the times they set (S-push-standing).
      const toRepo = action?.view.action.to_repository;
      const scheduledRepoAction = nobody === "scheduled" && permission?.action !== undefined && Boolean(toRepo && !("folder" in toRepo));
      const left_out = nobody !== undefined && !scheduledRepoAction && (permission?.action !== undefined || permission?.mcp !== undefined || permission?.download !== undefined);
      const rule = theirs || refused || left_out ? undefined : permission?.lasting || permission?.download || permission?.byFolder || permission?.mcp?.trust && run.stop && run.usePolicy ? await options.reviewQueue?.matchRule(permission, runtime.capabilities.sandbox === "present") : undefined;
      const scheduledPushPreparer = nobody === "scheduled" && action?.view.operation === "command" && action.view.action.effect === "local_write"
        && action.view.action.nothing_to_undo === true && action.view.action.external === true && Boolean(toRepo && "folder" in toRepo);
      const automatic = theirs || refused ? undefined : (nobody === undefined || scheduledPushPreparer) && !facts && action && run.policy && action.automatic(run.policy)
        || nobody === undefined && app && { ...app, activate: app.assertCurrent, toPerson: () => { byPage = false; } }
        || rule && { ...rule, activate: rule.assertCurrent };
      const left = refused || automatic || nobody !== "scheduled" ? undefined : nobodyAsked();
      const assertCurrent = () => {
        if (!run.live()) throw agentErrors.pending_not_open("Original run has ended", { key: "workbench.prologue.error.round-ended" }); run.assertAuthority(); checked()?.assertCurrent();
        if (rule && action?.mcp_tool?.confirmationRequired()) throw agentErrors.review_not_permitted("Tool requires confirmation on every call", { key: "workbench.agent-review.error.remember-tool" });
      };
      assertCurrent();
      return { assertCurrent, ...(refused ?? left ? { refused: refused ?? left } : {}), ...(automatic ? { automatic } : {}), ...(permission ? { permission } : {}),
        ...(surfaceReview?.control.beforeAnswer ? { beforeAnswer: () => { if (!byPage || surfaceReview.reviewable()) surfaceReview.control.beforeAnswer!(); } } : {}), beforeEffect: async () => {
        assertCurrent(); await checked()?.beforeEffect();
        assertCurrent();
      } };
    },
    async reference(pending) {
      const { index, attempt } = await attemptOf(deps, pending);
      const effect = pending.effectRef && runtime.effects.get(pending.effectRef);
      if (!index || !attempt || !effect) throw agentErrors.review_unreadable("Frozen review owner unavailable", { key: "workbench.agent-review.unreadable" });
      state.reviewEffects.set(`prologue:${pending.ref.id}`, effect.ref);
      const subject = effect.proposal.subject;
      const action = subject.what === "tool" ? actionToolRefs(attempt.frozen.action_tools ?? []).get(subject.name) : undefined;
      const mcp = subject.what === "tool" ? attempt.frozen.mcp_tools.find(ref => `mcp:${mcpConnectionId(ref)}/${ref.tool}` === subject.name) : undefined;
      return prologueReviewReference(index.owner, `prologue:${pending.ref.id}`, effect, {
        run: { session_id: pending.origin!.session, run_id: pending.origin!.run },
        directory: attempt.frozen.directory?.canonical_path, action,
        mcp: mcp && { server: mcp.server, tool: mcp.tool, version: mcp.version, configuration_version: mcp.configuration_version },
      }, pending.ref.id);
    },
    async document(pending) {
      const effect = pending.effectRef && runtime.effects.get(pending.effectRef);
      const ref = effect?.proposal.reviewRef;
      if (!effect || effect.proposal.origin?.session !== pending.origin?.session
        || effect.proposal.origin?.run !== pending.origin?.run) throw agentErrors.review_unreadable("Original review or run owner unavailable", { key: "workbench.agent-review.unreadable" });
      const subject = effect.proposal.subject;
      if (subject.what === "surface") {
        const review = await createSurfaceReview(runtime, state, deps.surfaces(), pending, effect, subject);
        surfaceReviews.set(pending, review); return review.document;
      }
      const action = subject.what === "tool" ? await actionCard(deps, pending, effect, subject) : undefined;
      if (action) return action;
      if (!ref) throw agentErrors.review_unreadable("Original review resource unavailable", { key: "workbench.agent-review.unreadable" });
      return workspaceCard(deps, pending, ref, permission => proposalPermissions.set(pending, permission));
    },
  };
}

/** The approval bridge: requests mirrored to the Host's review queue; a refusal with a note reaches the round as a steer. */
export function createApprovals(deps: ReviewDeps, pendings: ProloguePendingPort) {
  const queue = deps.options.reviewQueue;
  if (!queue) return undefined;
  return new PrologueApprovalBridge({
    queue, pendings,
    async rememberDesktopApp(pending, request, receipt) {
      const runId = pending.origin?.run, run = runId && deps.state.activeRuns.get(runId);
      const effect = pending.effectRef && deps.runtime.effects.get(pending.effectRef), original = effect?.proposal.subject, document = request.document;
      if (!runId || !run || !run.live() || !run.stop || document.kind !== "tool-operation" || !document.round_allow
        || original?.what !== "surface" || original.surface !== "desktop" || ["app", "upload", "download"].includes(original.action) || original.scope !== document.round_allow.app
        || effect?.proposal.kind !== "external_send" || receipt.source?.kind !== "person" || !receipt.decided_at) {
        throw agentErrors.review_not_permitted("Round or desktop grant expired", { key: "workbench.agent-review.authority-ended" });
      }
      run.assertAuthority();
      await queue.rememberDesktopApp(request, { id: original.scope, label: document.round_allow.label }, receipt.source.actor_id, receipt.decided_at);
    },
    useRule(request, source, permission) {
      const run = request.run && deps.state.activeRuns.get(request.run.run_id);
      if (!run?.live() || !run.stop || !run.usePolicy) throw agentErrors.review_not_permitted("Run cannot reuse this grant", { key: "workbench.agent-review.authority-ended" });
      run.assertAuthority();
      // Turning a check off stops that check (`prologue-checks.ts`), not the round it looks at.
      // One action of the directory taken back is refused the next time it is called, and the round goes on without it.
      const alone = permission?.standing_only || permission?.action !== undefined;
      const held = queue.holdForRun(source, request, permission, alone ? async () => {} : run.stop);
      // For the same reason the round's later requests do not lean on its allow: it is asked about again before each use.
      return { assertCurrent: () => { run.assertAuthority(); held.assertCurrent(); },
        activate: () => { if (!alone) run.usePolicy!(source.id, held.assertRoundCurrent); }, release: held.release };
    },
    // The decision and its source are already saved together in the decision store; the person's refusal is handed to the round.
    async recordDecision(pending, receipt) {
      if (!pending.origin?.session) throw agentErrors.review_unreadable("Missing session owner for review decision", { key: "common.error.unavailable" });
      if (receipt.status !== "rejected") return;
      const action = deps.state.actionReviews.get(pending.origin.session)?.releaseEffect(
        pending.effectRef ? deps.runtime.effects.get(pending.effectRef) : undefined);
      // The runtime tells the model of any refusal in the policy's words ("the decision was rule-ask"), so without this note the model
      // takes the person's "no" for a setting and asks them to allow it again (134-2, seen with a real model). A person's decision
      // carries their own note as they wrote it, never a queue notice.
      const note = typeof receipt.note === "string" ? receipt.note : null;
      const nobody = receipt.source?.kind === "policy" && receipt.source.owner === NOBODY_ASKED;
      if (!nobody && (receipt.source?.kind !== "person" || receipt.source.handoff)) return;
      // Deliver once to the original live run before denying. A second session-level input could race
      // completion and leave this decision for an unrelated round. A saved reason must never be silently lost.
      const active = pending.origin.run && deps.state.activeRuns.get(pending.origin.run);
      // A round started without the Host's registered notes would be stopped by one (`appliedSupplements`): only words of the person's are worth that.
      if (!active || !active.live() || !action && !note?.trim() && !active.selectPrompt) {
        if (note?.trim()) throw agentErrors.pending_not_open("Run ended before feedback delivery", { key: "workbench.prologue.error.feedback-undelivered" });
        return;
      }
      const request = queue.get(receipt.review_id)!;
      const document = request.document;
      const target = document.kind === "text-edit" ? document.target_path
        : document.kind === "command" ? [document.command, ...document.args].join(" ")
        : document.kind === "tool-operation" ? { tool: document.tool, ...action }
        : document.kind === "mcp" ? { server: document.server, tool: document.tool } : request.kind;
      const told = nobody ? active.steer(hostNote(NOBODY_TO_ASK, { source: "review-rejected", review_id: receipt.review_id, target }), NOBODY_TO_ASK, { note: { notice: "host-note" } })
        : active.steer(hostNote(REJECTED_EDIT, {
          source: "review-rejected", review_id: receipt.review_id, target, reason: note,
        }), REJECTED_EDIT, { note: { notice: "review-declined" } });
      // Without words of the person's to lose, a round that can take no note (its authority ended while it waited) is still refused:
      // a failed note must not keep the declined permission open.
      await (note?.trim() ? told : told.catch(() => undefined));
    },
  });
}

/** The runtime ended an unanswered wait itself (a stopped run, an expiry); no person decided. */
const EXECUTOR_ENDED = { code: "agent.pending_not_open", text_key: "workbench.agent-review.no-waiter" } as const;

/**
 * A project's review history read back once after a restart, then kept in step with the runtime's effects on each refresh. The decision
 * store is the only source of a decision (S-review-decision-provenance): an operation with none restored is shown as not approved, never run.
 */
export function restoreReviewHistory(deps: ReviewDeps, pendings: ProloguePendingPort) {
  const queue = deps.options.reviewQueue;
  if (!queue) return undefined;
  const restoredBoards = new Set<string>();
  /** Over before this process started. Its outcome is put on the record, and nobody is told of it as if it had just happened. */
  const overBefore = new Set<string>();
  const refreshing = new Map<string, Promise<void>>();
  let closed = false;
  const restore = async (projectId: string) => {
    const report = await deps.runtime.effects.readRecovery();
    if (report.unavailable.length) throw agentErrors.review_unreadable("Incomplete execution review history", { key: "workbench.prologue.error.review-history" });
    for (const effect of report.effects) {
      const pending = effect.pending;
      if (!pending?.origin?.session || !pending.origin.run) continue;
      const index = await deps.index.read(pending.origin.session);
      if (!index || index.owner.project_id !== projectId) continue;
      const attempt = index.attempts.find(item => item.run_id === pending.origin!.run);
      if (!attempt || deps.state.activeRuns.has(pending.origin.run) || deps.state.sessionRuns.has(pending.origin.run)) continue;
      const restored = await pendings.read(pending.ref);
      if (!restored) throw agentErrors.review_unreadable("Cannot read historical approval reference", { key: "common.error.unavailable" });
      const reference = await pendings.reference(restored);
      if (["denied", "cancelled", "failed", "completed"].includes(effect.state)) overBefore.add(reference.id);
      const subject = effect.proposal.subject;
      const plain: AgentReviewDocument = { kind: "tool-operation", tool: subject.what === "tool" ? subject.name : effect.proposal.kind, summary_text: [effect.proposal.summary], fields: [] };
      const undecided = async () => {
        // Nobody can answer it any more: one whose card cannot be drawn again is told in the runtime's words, and keeps none of the others back.
        const document = await pendings.document(restored).catch(() => plain);
        const request = { review_id: reference.id, reference, run: { session_id: pending.origin!.session!, run_id: pending.origin!.run! },
          project_id: projectId, plugin_id: index.owner.plugin_id, kind: document.kind, document, requested_at: new Date(effect.preparedAtMs).toISOString() };
        // No decision was saved: the runtime either ended the wait itself (as a live refresh reports it) or it was left unanswered.
        return { request, decision: { status: "cancelled" as const, decided_by: null, decided_at: null,
          note: reviewNotice(["cancelled", "denied"].includes(effect.state) ? EXECUTOR_ENDED
            : { code: "agent.review_not_approved", text_key: "workbench.agent-host.error.approval-unconfirmed" }) } };
      };
      let recorded;
      try { recorded = await deps.decisions.read(reference); }
      catch {
        queue.restoreUnreadableDecision({ review_id: reference.id, reference, run: { session_id: pending.origin.session, run_id: pending.origin.run },
          project_id: projectId, plugin_id: index.owner.plugin_id, kind: plain.kind, document: plain, requested_at: new Date(effect.preparedAtMs).toISOString() }, undecided);
        deps.state.reviewEffects.set(reference.id, effect.ref);
        continue;
      }
      if (recorded) { queue.restoreRecordedDecision(recorded); deps.state.reviewEffects.set(recorded.request.review_id, effect.ref); continue; }
      const historical = await undecided();
      queue.restoreDecision(historical.request, historical.decision);
      deps.state.reviewEffects.set(reference.id, effect.ref);
    }
    restoredBoards.add(projectId);
  };
  /** After a restart: one the person had settled by saying what became of it says so again, with who said it. */
  const settledBySaying = async (effect: Effect, review_id: string): Promise<boolean> => {
    const session = effect.proposal.origin?.session;
    if (!session || effect.state !== "completed" && effect.state !== "failed") return false;
    const said = (await deps.index.read(await headOf(deps.index, session)))?.settled_writes?.[effect.ref.id];
    if (!said || said.happened !== (effect.state === "completed")) return false;
    settleSaid(queue, review_id, effect, said);
    return true;
  };
  /** A write nobody was asked about beforehand (a lasting permission, the folder's own switch) gets its card now: only the person can say what became of it. */
  const admitUnasked = async (projectId: string) => {
    const shown = new Set([...deps.state.reviewEffects.values()].map(ref => ref.id));
    for (const effect of deps.runtime.effects.openEffects()) {
      const { session, run } = effect.proposal.origin ?? {};
      if (!session || !run || !isUnknownWrite(effect) || shown.has(effect.ref.id)) continue;
      const index = await deps.index.read(session);
      if (index?.owner.project_id !== projectId) continue;
      const review_id = `prologue-write:${effect.ref.id}`, document = await unaskedCard(deps, effect);
      queue.restoreDecision({ review_id, reference: prologueReviewReference(index.owner, review_id, effect, { run: { session_id: session, run_id: run } }, review_id),
        run: { session_id: session, run_id: run }, project_id: projectId, plugin_id: index.owner.plugin_id, kind: document.kind, document,
        requested_at: new Date(effect.preparedAtMs).toISOString() }, { status: "approved", decided_by: null, decided_at: null, note: null });
      deps.state.reviewEffects.set(review_id, effect.ref);
    }
  };
  const refresh = async (projectId: string) => {
    if (!restoredBoards.has(projectId)) await restore(projectId);
    await admitUnasked(projectId);
    for (const request of queue.list(projectId)) {
      const ref = deps.state.reviewEffects.get(request.review_id);
      if (!ref) continue;
      let effect = deps.runtime.effects.get(ref);
      const receipt = queue.receipt(request.review_id);
      if (!effect || queue.isDeciding(request.review_id) || receipt?.decision_save_error || receipt?.effect_settled || receipt?.effect_error) continue;
      const inspected = await inspectReviewEffect(deps.runtime, ref);
      effect = inspected.effect; if (!effect) continue;
      const dispatched = inspected.dispatch;
      if (receipt?.source && receipt.delivery_error && ["prepared", "awaiting-approval", "authorized"].includes(effect.state)) {
        if (dispatched.state === "not-dispatched") { await deps.runtime.effects.cancel(ref); effect = deps.runtime.effects.get(ref)!; }
      }
      if (receipt?.status === "pending" && ["cancelled", "denied"].includes(effect.state)) {
        queue.cancel(request.review_id, EXECUTOR_ENDED);
      } else if (receipt?.status === "approved") {
        // The execution record alone says what is unknown, and holds the conversation by that same word. What is still out has an answer to come:
        // it is not unknown, however long it takes, and whoever cuts it off leaves it unknown there.
        if (effect.state === "reconcile-required") {
          if (!receipt.effect_uncertain) queue.confirmDecisionClosed(request.review_id);
          const asked = isUnknownWrite(effect) && effect.proposal.origin?.session;
          if (asked && !receipt.holds_session) bindUnknownWrite(deps, queue, request.review_id, ref, () => closed);
          queue.uncertain(request.review_id, { code: "actions.outcome_unknown", text_key: asked ? "workbench.agent-review.unknown-write" : "workbench.assistant-card-view.status-unknown" },
            asked ? { holds: await headOf(deps.index, asked) } : {});
        } else if (await settledBySaying(effect, request.review_id)) {
          continue;
        } else if (effect.state === "completed") {
          queue.settle(request.review_id, { ok: true }, { restored: overBefore.has(request.review_id) });
        } else if (["failed", "denied", "cancelled"].includes(effect.state)) {
          if (dispatched.state === "not-dispatched") queue.settleNotDispatched(request.review_id, { code: "actions.execution_failed", text_key: "workbench.prologue.error.not-run" });
          else queue.settle(request.review_id, { ok: false, error: { code: "actions.execution_failed", text_key: "workbench.prologue.error.result-incomplete" } }, { restored: overBefore.has(request.review_id) });
        }
      }
      if (receipt?.status === "rejected" && ["denied", "cancelled", "failed"].includes(effect.state)) queue.confirmDecisionClosed(request.review_id);
      if (["denied", "cancelled", "failed", "completed"].includes(effect.state)) deps.state.actionReviews.get(effect.proposal.origin?.session ?? "")?.releaseEffect(effect);
    }
  };
  const detach = queue.registerRefresh(reviewRefresh(refreshing, () => closed, refresh));
  return async () => { closed = true; detach(); await Promise.allSettled(refreshing.values()); };
}

/** A command's named extra access, as the runtime recorded it for review; null when it is not that shape. */
function commandGrants(value: unknown): import("@molis-ai/molis-work-contracts/services/agent-host").AgentCommandGrants | null {
  if (!isRecord(value)) return null;
  const { paths = [], network = false } = value as { paths?: unknown; network?: unknown };
  if (!Array.isArray(paths) || typeof network !== "boolean") return null;
  const named = paths.map(item => item && typeof item === "object" && typeof (item as { path?: unknown }).path === "string" && ["read", "write"].includes((item as { access?: unknown }).access as string)
    ? { path: (item as { path: string }).path, access: (item as { access: "read" | "write" }).access } : null);
  if (named.some(item => item === null) || !named.length && !network) return null;
  return { paths: named as Array<{ path: string; access: "read" | "write" }>, network };
}
