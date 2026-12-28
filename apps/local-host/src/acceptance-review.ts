import type { HostPersonEntry, HostProjects } from "./project-host-ports.js";
import { createHash } from "node:crypto";
import {
  ActionError, LOCAL_PERSON_ACTOR_ID, bindActionHandler, findSubjectReader, isSubjectReader, pinActionSubject, requireSynchronous,
  type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionProviderRegistration,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ReviewEvidence, ReviewRequest, ReviewRequirement, ReviewTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  ACCEPTANCE_PROVIDER_ID, acceptanceActions, acceptanceErrors, acceptanceRequestId, parseAcceptanceRequestId,
  type AcceptanceCheck, type AcceptanceDecideRequest, type AcceptanceReviewRequest, type AcceptanceSubject, type AcceptanceView,
} from "@molis-ai/molis-work-contracts/modules/acceptance";
import { ARTIFACT_SUBJECT_KIND, parseArtifactSubjectId } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { ProjectTrustedDecision, TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { acceptanceRequirementTarget, openAcceptance, projectDecisionVoucher, type AcceptanceCaller, type AcceptanceEvidencePorts, type AcceptanceService } from "@molis-ai/molis-work-module-acceptance";
import { ARTIFACTS_PROVIDER_ID } from "@molis-ai/molis-work-module-artifacts";
import { canonicalJsonText, hostBoundSession, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { projectReviewDecisions } from "@molis-ai/molis-work-service-permissions";
import { acceptanceSubjectOf, type AssistantLineAcceptance } from "./assistant/assistant-line-actions.js";
import type { StoredWork } from "./assistant/assistant-store.js";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { hasProtectedWebAction } from "./installed-stage-identity.js";
import { HOST_PROVIDER_ID } from "./local-provider-permissions.js";
import type { MolisWorkProjectRuntime } from "./project-host-options.js";
import { decideProjectReview, readProjectReview, type ProtectedReviewEntry, type ReadReviewEntry } from "./project-review-commands.js";
import { commitProjectReview } from "./project-review-commands.js";
import { projectReviewForSystemWrite } from "./project-review-commands.js";
import { projectReviewPerson } from "./project-review-entry.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";

// Both pinned to their owner (batch 113 W1-f): only the platform judges evidence, and a same-named plugin action never answers it.
const CHECK_EVIDENCE = { capability_id: "agent.evidence.check", provider_id: HOST_PROVIDER_ID } as const;
const READ_ARTIFACT = { capability_id: "artifacts.read", provider_id: ARTIFACTS_PROVIDER_ID } as const;

export const ACCEPTANCE_DECIDE_ACTION = {
  capability_id: acceptanceActions.decide.capability_id,
  provider_id: ACCEPTANCE_PROVIDER_ID,
} as const;

const missing = () => new ActionError("actions.missing", "No pending delivery review in this project", { text_key: "workbench.agent-review.review-missing" });
const reviewChanged = () => new ActionError("actions.conflict", "Review subject, scope or options changed", { text_key: "workbench.acceptance.error.review-changed" });
const same = (a: unknown, b: unknown) => canonicalJsonText(a) === canonicalJsonText(b);
const digest = (value: unknown) => createHash("sha256").update(canonicalJsonText(value, "null")).digest("hex");

/**
 * The platform's requirements and acceptance of one project, on that project's library (contract-design §10.2). A decision made through
 * the trusted-decision entry counts where its record is in this same library; the project approvals answer that, not this module (§10.5).
 */
export function withProjectAcceptance<T>(host: HostProjects, project: LocalHostProjectReference,
  work: (service: AcceptanceService, store: MolisWorkProjectRuntime["store"]) => T | Promise<T>): Promise<T> {
  return host.withProject(project, ({ store }) => {
    const decisions = projectReviewDecisions(store.db, project.project_id);
    return work(openAcceptance(store.db, project.project_id, { vouched: projectDecisionVoucher(project.project_id, decisions.findCommitted) }), store);
  });
}

/** The three callers that speak for the object itself (`S-acceptance-subject-owner`): its provider, the Host acting for it, the person. */
export function speaksForSubject(caller: ActionCallContext, subject: AcceptanceSubject, person: boolean): boolean {
  if (person) return true;
  // External MCP clients never speak for an object via `acting_for` and always pass the `or_readers` gate (`S-acceptance-subject-owner`).
  if (caller.audience === "mcp") return false;
  // The provider itself: the plugin the Host issued this call to (`host_plugin`, S-15). A Host action never sees `calling_plugin_uuid`, which
  // the Plugin Runtime sets only for a plugin's own handlers; `host_plugin` is the same issued fact and no caller can carry one in.
  if (caller.host_plugin !== undefined && caller.host_plugin.plugin_id === subject.provider_id) return true;
  const acting = caller.acting_for;
  return acting !== undefined && acting.provider_id === subject.provider_id && acting.kind === subject.subject.kind && acting.id === subject.subject.id;
}

/**
 * Anyone else must be able to read this very object through its owner's declared reader, asked as itself (`S-acceptance-subject-owner`).
 * No reader declared for the kind, none available, more than one, or a read that fails: refused the same way, saying nothing of whether
 * the object exists, and nothing is written.
 */
export async function assertReadsSubject(caller: ActionCallContext, client: ActionClient, subject: AcceptanceSubject): Promise<void> {
  const refused = () => acceptanceErrors.subject_unknown("No readable or writable requirements for this subject", { key: "workbench.acceptance.error.subject-unavailable" });
  const { acting_for: _acting, ...clean } = caller;
  const asked: ActionCallContext = { ...clean, query_only: true as const };
  const views = await client.discover(asked);
  const reader = findSubjectReader(views, subject.subject.kind, { provider_id: subject.provider_id });
  if (reader.found !== "one") throw refused();
  try {
    await client.invoke(asked, { capability_id: reader.view.capability_id, provider_id: reader.view.provider.provider_id }, { subject_id: subject.subject.id });
  } catch (error) {
    if (caller.signal?.aborted) throw error;
    throw refused();
  }
}

export function acceptanceSubjectFromReview(input: AcceptanceReviewRequest): AcceptanceSubject {
  const parsed = parseAcceptanceRequestId(input.request_id);
  if (!parsed) throw missing();
  return parsed;
}

/**
 * When the object's owner declares a subject reader in this project, the caller must also be allowed to read that object;
 * a caller without read permission gets no requirement text or evidence details (APR-16).
 */
export async function assertAcceptanceObjectReadable(
  caller: ActionCallContext,
  client: ActionClient,
  host: HostPersonEntry | undefined,
  project: LocalHostProjectReference | undefined,
  subject: AcceptanceSubject,
): Promise<void> {
  if (!host || !project) return;
  const declared = (await host.inspectPreparedActionMetadata(caller, project)).filter(view =>
    view.provider.provider_id === subject.provider_id
    && isSubjectReader(view.action)
    && view.action.subject_kinds.includes(subject.subject.kind));
  if (!declared.length) return;
  const discovered = await client.discover({ ...caller, query_only: true });
  const readable = declared.some(reader => discovered.some(view =>
    view.capability_id === reader.capability_id
    && view.provider.provider_id === subject.provider_id
    && view.availability.available));
  if (!readable) throw new ActionError("actions.forbidden", "Subject read access denied", { text_key: "workbench.acceptance.error.unreadable" });
}

function checkEvidence(requestId: string, itemId: string, check: AcceptanceCheck, owner: Extract<ReviewTarget["owner"], { kind: "system"; scope: "project" }>): ReviewEvidence {
  const commandReceipts = check.evidence.flatMap(ref =>
    ref.kind === "command_receipt" ? [{ run_id: ref.run_id, call_id: ref.call_id }] : [],
  );
  return {
    kind: "check",
    target: {
      owner,
      subject: { kind: "acceptance_check", id: `${requestId}:${itemId}:${check.kind}` },
      version: digest([check.requirement_version, check.checked_version, check.verdict, check.gap, check.method, check.observed, check.evidence, check.reported_by]),
    },
    reported_by: check.reported_by,
    method: check.method,
    verdict: check.verdict,
    gap: check.gap,
    ...(commandReceipts.length > 0 ? { command_receipts: commandReceipts } : {}),
  };
}

export function acceptanceStateDigest(view: AcceptanceView): string {
  return digest([
    view.subject,
    view.version,
    view.round,
    view.requirements.map(item => [
      item.id, item.version, item.statement, item.expected, item.part, item.requires_person,
      item.stands_on, item.carried, item.recheck, item.verified, item.gap, item.person,
      item.decision?.decision_id ?? null, item.check, item.hands_on, item.attached.map(one => one.evidence_id),
    ]),
  ]);
}

export function buildAcceptanceReviewOffer(
  view: AcceptanceView,
  projectId: string,
  input: AcceptanceReviewRequest,
  findCommitted: (id: string) => ProjectTrustedDecision | null,
  actorId: string,
): TrustedReviewOffer {
  if (!view.requirements.length || view.version === null) throw missing();
  const requestId = acceptanceRequestId(view.subject);
  if (requestId !== input.request_id) throw missing();
  const owner = { kind: "system", scope: "project", project_id: projectId, provider_id: ACCEPTANCE_PROVIDER_ID } as const;
  const stateVersion = acceptanceStateDigest(view);
  const target = { subject: { kind: "acceptance_subject", id: requestId }, version: stateVersion };
  const requirements: ReviewRequirement[] = view.requirements.map(item => {
    const reqTarget = acceptanceRequirementTarget(projectId, requestId, item.id, item.version, item.stands_on);
    const evidence: ReviewEvidence[] = [];
    if (item.check) evidence.push(checkEvidence(requestId, item.id, item.check, owner));
    if (item.hands_on) evidence.push(checkEvidence(requestId, item.id, item.hands_on, owner));
    if (item.person === "accepted" && item.decision) {
      const committed = findCommitted(item.decision.decision_id);
      if (committed && committed.actor_id === actorId && committed.review.requirements.some(accepted =>
        accepted.disposition === "accepted" && accepted.id === item.id && accepted.version === String(item.version) && same(accepted.target, reqTarget))) {
        evidence.push({ kind: "person_decision", target: reqTarget, decision: { reference: committed.reference, decision_id: committed.decision_id } });
      }
    }
    return { id: item.id, version: String(item.version), target: reqTarget, statement: item.statement, requires_person: item.requires_person, evidence };
  });

  if (input.draft) {
    return buildDraftAcceptanceOffer(view, target, requirements, input.draft);
  }

  const open = view.requirements.filter(item => item.stands_on !== null && item.person === "pending" && item.recheck !== "returned");
  // The shared review card allows 30 choices, with IDs of up to 240 characters. The column offers every item through its own draft.
  const shortcuts = open.filter(item => `accept:${item.id}`.length <= 240).slice(0, 29);
  const limited = shortcuts.length !== open.length;
  const summary = readWorkbenchText(limited ? "workbench.acceptance.review.more-items" : "workbench.acceptance.review.summary", undefined, textArgs({
    version: String(view.version),
    open: String(open.length),
    total: String(view.counts.needs_person),
  }));
  const choices: TrustedReviewOffer["request"]["choices"][number][] = [
    {
      id: "accept_all",
      label: limited ? { key: "workbench.acceptance.review.accept-count", args: textArgs({ open: open.length }) }
        : { key: "workbench.acceptance.review.accept-all" },
      accepts: open.map(item => item.id),
      returns: [],
      availability: open.length > 0
        ? { available: true }
        : { available: false, code: "actions.conflict", reason: { key: "workbench.acceptance.error.nothing-to-accept" } },
    },
    ...shortcuts.map(item => ({
      id: `accept:${item.id}`,
      label: { key: "workbench.acceptance.review.accept-item", args: textArgs({ item: item.part ?? item.statement }) },
      accepts: [item.id],
      returns: [] as readonly string[],
      availability: { available: true as const },
    })),
  ];
  const commands: Record<string, AcceptanceDecideRequest> = open.length > 0
    ? {
        accept_all: { subject: view.subject, version: view.version, accepts: open.map(item => ({ id: item.id, version: item.version })), returns: [] },
        ...Object.fromEntries(shortcuts.map(item => [`accept:${item.id}`, { subject: view.subject, version: view.version!, accepts: [{ id: item.id, version: item.version }], returns: [] }])),
      }
    : {};
  return {
    target,
    round_id: stateVersion.slice(0, 32),
    request: { summary, requirements, approver: { kind: "person" }, choices, expires_at: null },
    commands,
    ...(open.length > 0 ? { whole_choices: ["accept_all"] } : {}),
  };
}

function buildDraftAcceptanceOffer(
  view: AcceptanceView,
  target: TrustedReviewOffer["target"],
  requirements: readonly ReviewRequirement[],
  draft: Readonly<Record<string, unknown>>,
): TrustedReviewOffer {
  const version = typeof draft.version === "string" ? draft.version.trim() : "";
  const rawAccepts = Array.isArray(draft.accepts) ? draft.accepts : null;
  const rawReturns = Array.isArray(draft.returns) ? draft.returns : null;
  const expiresAt = draft.expires_at === undefined || draft.expires_at === null ? null : typeof draft.expires_at === "string" ? draft.expires_at : undefined;
  if (!version || !rawAccepts || !rawReturns || expiresAt === undefined || (expiresAt !== null && !Number.isFinite(Date.parse(expiresAt)))) {
    throw acceptanceErrors.invalid("Invalid delivery version or requirement selection", { key: "common.error.invalid" });
  }
  const accepts = rawAccepts.map(item => {
    if (!isRecord(item) || typeof item.id !== "string" || !item.id.trim() || !Number.isSafeInteger(item.version) || Number(item.version) < 1) {
      throw acceptanceErrors.invalid("Invalid accepted requirement id or version", { key: "common.error.invalid" });
    }
    return { id: item.id.trim(), version: Number(item.version) };
  });
  const returns = rawReturns.map(item => {
    if (!isRecord(item) || typeof item.id !== "string" || !item.id.trim() || !Number.isSafeInteger(item.version) || Number(item.version) < 1
      || (item.note !== undefined && typeof item.note !== "string")) {
      throw acceptanceErrors.invalid("Invalid returned requirement id or version", { key: "common.error.invalid" });
    }
    const note = typeof item.note === "string" ? item.note.trim() : "";
    return { id: item.id.trim(), version: Number(item.version), ...(note ? { note } : {}) };
  });
  const ids = [...accepts.map(item => item.id), ...returns.map(item => item.id)];
  if (!ids.length || new Set(ids).size !== ids.length) throw acceptanceErrors.invalid("Empty or duplicate requirement selection", { key: "workbench.acceptance.error.selection" });
  if (view.version !== version) throw acceptanceErrors.selection_changed("Delivery version changed", { key: "workbench.acceptance.error.delivery-changed" }, { version: view.version });
  for (const selected of [...accepts, ...returns]) {
    const current = view.requirements.find(item => item.id === selected.id);
    if (!current) throw acceptanceErrors.requirement_unknown("Requirement missing from delivery", { key: "workbench.acceptance.error.requirement-missing" }, { requirement_id: selected.id });
    if (current.version !== selected.version) throw acceptanceErrors.selection_changed("Requirement version changed", { key: "workbench.acceptance.error.requirement-changed" }, { requirement_id: selected.id });
  }
  // The item column asks for one decision. Its presentation and coverage name only that item, even when the full
  // delivery is too large for one card. The target above still binds the exact full delivery and all of its evidence.
  const single = ids.length === 1;
  const shown = single ? requirements.filter(item => item.id === ids[0]) : requirements;
  // Same L5 bound as readRequirements in service-permissions. Refuse without shortening anyone's statement.
  if (shown.some(item => item.statement.length > 2000)) {
    throw acceptanceErrors.invalid("Requirement statement exceeds the project review limit", { key: "workbench.acceptance.error.statement-limit" });
  }
  const command: AcceptanceDecideRequest = { subject: view.subject, version, accepts, returns };
  const label = single ? readWorkbenchText(returns.length ? "workbench.acceptance.return" : "workbench.acceptance.accept") : returns.length
    ? (accepts.length ? readWorkbenchText("workbench.acceptance.review.apply-both") : readWorkbenchText("workbench.acceptance.review.apply-return"))
    : readWorkbenchText("workbench.acceptance.review.apply-accept");
  const choiceLabel = single ? { key: returns.length ? "workbench.acceptance.return" : "workbench.acceptance.accept" } : returns.length
    ? (accepts.length ? { key: "workbench.acceptance.review.apply-both" } : { key: "workbench.acceptance.review.apply-return" })
    : { key: "workbench.acceptance.review.apply-accept" };
  return {
    target,
    round_id: digest([target.version, command, expiresAt]).slice(0, 32),
    request: {
      summary: readWorkbenchText("workbench.acceptance.review.draft-summary", undefined, textArgs({ version: String(view.version), action: label })),
      requirements: shown,
      approver: { kind: "person" },
      choices: [{ id: "apply", label: choiceLabel, availability: { available: true }, accepts: accepts.map(item => item.id), returns: returns.map(item => item.id) }],
      expires_at: expiresAt,
    },
    commands: { apply: command },
  };
}

/**
 * Assistant tasks with delivered requirements waiting on the person share the same `ReviewReference` as the acceptance card
 * and commit through the same protected trusted-decision entry (APR-15, APR-16).
 */
export function assistantLineAcceptance(ports: {
  localHost: HostPersonEntry;
  projectReference?: (projectId: string) => Promise<LocalHostProjectReference>;
}): AssistantLineAcceptance {
  return {
    async read(projectId, works, rawCaller) {
      if (!works.length || !ports.projectReference) return new Map();
      const subjects = works.map(work => ({ work, subject: acceptanceSubjectOf(work) }));
      const openByWork = new Map<string, StoredWork>();
      const project = await ports.projectReference(projectId);
      await withProjectAcceptance(ports.localHost, project, service => {
        const { views } = service.read({ project_id: projectId, actor_id: LOCAL_PERSON_ACTOR_ID, person: true, session: null }, { subjects: subjects.map(item => item.subject) });
        subjects.forEach((item, index) => {
          const view = views[index]!;
          if (view.version !== null && view.requirements.some(req => req.stands_on !== null && req.person === "pending" && req.recheck !== "returned")) {
            openByWork.set(item.work.work_id, item.work);
          }
        });
      });
      if (!openByWork.size) return new Map();
      const assertCurrent = () => {
        rawCaller?.signal?.throwIfAborted();
        if (ports.localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Host is closing", { text_key: "common.error.unavailable" });
      };
      const caller = await projectReviewPerson({ host: ports.localHost, project }, rawCaller?.signal, assertCurrent);
      const entry: ReadReviewEntry = { caller, ...(rawCaller?.user_action ? { action: rawCaller.user_action } : {}), assertCurrent };
      const out = new Map<string, ReviewRequest>();
      for (const [workId, work] of openByWork) {
        try {
          const review = await readProjectReview(ports.localHost, project, { action: ACCEPTANCE_DECIDE_ACTION, request_id: acceptanceRequestId(acceptanceSubjectOf(work)) }, entry);
          out.set(workId, review);
        } catch { /* unreadable or closed */ }
      }
      return out;
    },
    async decide(work, input, boundary, rawCaller) {
      const project = work.project_ref;
      const userAction = rawCaller?.user_action;
      if (!hasProtectedWebAction(userAction)) throw new ActionError("actions.forbidden", "Protected approval of the original request required", { text_key: "workbench.acceptance.error.original-request" });
      const assertCurrent = () => {
        rawCaller?.signal?.throwIfAborted();
        boundary?.assertCurrent?.();
        if (ports.localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Host is closing", { text_key: "common.error.unavailable" });
      };
      await boundary?.beforeEffect?.();
      assertCurrent();
      const personCaller = await projectReviewPerson({ host: ports.localHost, project }, rawCaller?.signal, assertCurrent);
      const entry: ProtectedReviewEntry = { caller: personCaller, action: userAction, assertCurrent };
      const subject = acceptanceSubjectOf(work), requestId = acceptanceRequestId(subject);
      const standing = await readProjectReview(ports.localHost, project, { action: ACCEPTANCE_DECIDE_ACTION, request_id: requestId }, entry);
      if (standing.reference.version !== input.version) throw reviewChanged();
      if (input.decision === "approve") {
        await decideProjectReview(ports.localHost, project, { reference: standing.reference, choice_id: "accept_all", request_key: userAction.message_ref }, entry);
        return true;
      }
      const note = input.note?.trim() ?? "";
      const view: AcceptanceView = await withProjectAcceptance(ports.localHost, project, service =>
        service.read({ project_id: project.project_id, actor_id: personCaller.actor_id, person: true, session: null }, { subjects: [subject] }).views[0]!);
      if (standing.target.version !== acceptanceStateDigest(view)) throw reviewChanged();
      const openItems = view.requirements.filter(req => req.stands_on !== null && req.person === "pending" && req.recheck !== "returned");
      if (!view.version || !openItems.length) throw new ActionError("actions.conflict", "No pending requirements to return", { text_key: "workbench.acceptance.error.nothing-to-return" });
      const prepared = await readProjectReview(ports.localHost, project, {
        action: ACCEPTANCE_DECIDE_ACTION,
        request_id: requestId,
        draft: { version: view.version, accepts: [], returns: openItems.map(item => ({ id: item.id, version: item.version, ...(note ? { note } : {}) })) },
      }, entry);
      if (!same(prepared.target, standing.target)) throw reviewChanged();
      await decideProjectReview(ports.localHost, project, { reference: prepared.reference, choice_id: "apply", request_key: userAction.message_ref }, entry);
      return true;
    },
  };
}

/**
 * Who is calling, from the call the Host authenticated and from nothing in the input (S-acceptance-person-decides). "The person" is a
 * page's own call as the user: a call a plugin made or handed on is not one, whatever audience it carries. A session counts only
 * when the Host bound it to an Agent round, so an outside client's own naming of one backs no evidence.
 */
function callerOf(caller: ActionCallContext): AcceptanceCaller {
  if (!caller.project_id) throw acceptanceErrors.scope("Acceptance requires a project", { key: "workbench.acceptance.error.project-required" });
  return { project_id: caller.project_id, actor_id: caller.actor_id, person: isDirectPerson(caller),
    session: hostBoundSession(caller) ?? null };
}

/** Refused before anything is fixed or read for it; the record refuses it again. */
function personEvidence(caller: AcceptanceCaller): void {
  if (!caller.person) throw acceptanceErrors.person_only("Only the person may attach evidence", { key: "workbench.acceptance.error.person-evidence" });
}

const checkAuthority = (caller: ActionCallContext) => () => {
  caller.signal?.throwIfAborted();
  requireSynchronous(caller.assert_authority_current?.());
};

/** Cited evidence is looked up as the caller: what it cannot read backs nothing, and a round is only ever one of its own session. */
function evidencePorts(caller: ActionExecutionContext, client: ActionClient): AcceptanceEvidencePorts {
  const assertCurrent = checkAuthority(caller);
  return {
    artifactReadable: async reference => (await client.invoke(caller, READ_ARTIFACT, {
      reference: { version_uuid: reference.version_uuid },
    }) as { selected: unknown }).selected != null,
    checkRun: async (run_id, command_call_ids) => {
      try { return await client.invoke(caller, CHECK_EVIDENCE, { run_id, command_call_ids }) as Awaited<ReturnType<AcceptanceEvidencePorts["checkRun"]>>; } catch (error) {
        if (error instanceof ActionError && error.code === "agent.run_unknown") return "none";
        throw error;
      }
    },
    stopped: () => caller.signal?.aborted === true,
    beforeCommit: () => caller.beforeEffect(),
    assertCurrent,
  };
}

/**
 * Requirements and acceptance in the Host (`modules/acceptance`), registered once as `system.acceptance`, on each project's own library
 * (contract-design §10.2). `acceptance.decide@1` requires a platform trusted decision (`project-review-commands.ts`): the item
 * decisions and the immutable `ProjectTrustedDecision` commit in one transaction of that library (APR-15, APR-16).
 *
 * Who may write (`S-acceptance-subject-owner`): `set` only the object's own side — its provider plugin, the Host acting for it, the
 * person; `attach` and `withdraw` the person alone; `deliver` and `report` also anyone who can read that very object through its owner's reader; `read` and `review` the same,
 * the person reading wherever the owner declares no reader. Refused calls write nothing.
 */
export function acceptanceProvider(
  clientFor: (caller: ActionCallContext) => ActionClient,
  localHost: HostPersonEntry,
  resolveProject: (projectId: string) => Promise<LocalHostProjectReference | null>,
): ActionProviderRegistration {
  const projectOf = async (projectId: string): Promise<LocalHostProjectReference> => {
    const project = await resolveProject(projectId);
    if (!project) throw acceptanceErrors.scope("Acceptance project not found", { key: "workbench.mcp-access.project-gone" });
    return project;
  };
  const run = async <T>(caller: ActionCallContext, work: (service: AcceptanceService) => T | Promise<T>): Promise<T> =>
    withProjectAcceptance(localHost, await projectOf(callerOf(caller).project_id), service => work(service));
  /** The gate before any read of the object or write to it; nothing is written before it passes. */
  const admit = async (caller: ActionCallContext, subjects: readonly AcceptanceSubject[], owners: "only" | "or_readers"): Promise<void> => {
    const person = callerOf(caller).person;
    for (const subject of subjects) {
      if (speaksForSubject(caller, subject, person)) {
        if (person && owners === "or_readers") await assertAcceptanceObjectReadable(caller, clientFor(caller), localHost, await projectOf(caller.project_id!), subject);
        continue;
      }
      if (owners === "only") throw acceptanceErrors.subject_unknown("No readable or writable requirements for this subject", { key: "workbench.acceptance.error.subject-unavailable" });
      await assertReadsSubject(caller, clientFor(caller), subject);
    }
  };
  const A = acceptanceActions;
  return {
    provider: { provider_id: ACCEPTANCE_PROVIDER_ID, title: "要求、证据与认可", title_text: { owner: "workbench", key: "workbench.provider.acceptance" }, kind: "system" },
    definitions: [A.set, A.deliver, A.report, A.attach, A.withdraw, A.read, A.review, A.decide],
    handlers: [
      bindActionHandler(A.set, async (input, caller) => {
        const check = checkAuthority(caller);
        check();
        await admit(caller, [input.subject], "only");
        const project = await projectOf(callerOf(caller).project_id);
        await caller.beforeEffect();
        check();
        return withProjectAcceptance(localHost, project, service => service.set(callerOf(caller), input, check));
      }),
      bindActionHandler(A.deliver, async (input, caller) => {
        const check = checkAuthority(caller);
        check();
        await admit(caller, [input.subject], "or_readers");
        check();
        return run(caller, service => service.deliver(callerOf(caller), input, evidencePorts(caller, clientFor(caller))));
      }),
      bindActionHandler(A.report, async (input, caller) => {
        const check = checkAuthority(caller);
        check();
        await admit(caller, [input.subject], "or_readers");
        check();
        return run(caller, service => service.report(callerOf(caller), input, evidencePorts(caller, clientFor(caller))));
      }),
      // The person's own evidence (user, 2026-12-23): one exact version, so what they look at when deciding does not change under them.
      bindActionHandler(A.attach, async (input, caller) => {
        const check = checkAuthority(caller), person = callerOf(caller);
        check();
        personEvidence(person);
        await admit(caller, [input.subject], "or_readers");
        const stands = await run(caller, service => service.read(person, { subjects: [input.subject] }).views[0]!.requirements.some(item => item.id === input.requirement.id && item.version === input.requirement.version));
        if (!stands) throw acceptanceErrors.selection_changed("Requirement changed since it was shown", { key: "workbench.acceptance.error.requirement-changed" }, { requirement_id: input.requirement.id });
        const client = clientFor(caller);
        const reference = input.object.kind === ARTIFACT_SUBJECT_KIND ? parseArtifactSubjectId(input.object.id) : (await pinActionSubject(client, caller, input.object)).artifact;
        const found = reference && (await client.invoke(caller, READ_ARTIFACT, { reference: { version_uuid: reference.version_uuid } }) as { selected: { title: string } | null }).selected;
        if (!reference || !found) throw acceptanceErrors.evidence_unknown("Evidence version unavailable", { key: "workbench.acceptance.error.evidence-missing" });
        await caller.beforeEffect();
        check();
        return run(caller, service => service.attach(person, { subject: input.subject, requirement: input.requirement, evidence_id: input.evidence_id, version_uuid: reference.version_uuid, title: found.title }, check));
      }),
      bindActionHandler(A.withdraw, async (input, caller) => {
        const check = checkAuthority(caller), person = callerOf(caller);
        check();
        personEvidence(person);
        await admit(caller, [input.subject], "or_readers");
        await caller.beforeEffect();
        check();
        return run(caller, service => service.withdraw(person, input, check));
      }),
      bindActionHandler(A.read, async (input, caller) => { await admit(caller, input.subjects, "or_readers"); return run(caller, service => service.read(callerOf(caller), input)); }),
      bindActionHandler(A.review, async (input, caller) => {
        const person = callerOf(caller);
        if (!person.person) throw acceptanceErrors.scope("Only the person may manage acceptance decisions", { key: "workbench.acceptance.error.personal" });
        const subject = acceptanceSubjectFromReview(input);
        const project = await projectOf(person.project_id);
        await assertAcceptanceObjectReadable(caller, clientFor(caller), localHost, project, subject);
        const view = await run(caller, service => service.read(person, { subjects: [subject] }).views[0]!);
        return localHost.withProject(project, ({ store }) => {
          const decisions = projectReviewDecisions(store.db, person.project_id);
          return buildAcceptanceReviewOffer(view, person.project_id, input, decisions.findCommitted, person.actor_id);
        });
      }),
      bindActionHandler(A.decide, async (input, caller) => {
        const person = callerOf(caller);
        if (!person.person) throw acceptanceErrors.scope("Only the person may manage acceptance decisions", { key: "workbench.acceptance.error.personal" });
        await caller.beforeEffect();
        const check = checkAuthority(caller);
        check();
        const bound = projectReviewForSystemWrite(caller, person.project_id, ACCEPTANCE_PROVIDER_ID);
        const project = await projectOf(person.project_id);
        const result = await withProjectAcceptance(localHost, project, (service, store) => {
          // The item decisions and the trusted-decision record commit together, or neither does (§10.2).
          // Using `commitProjectReview` rolls back the transaction if a concurrent duplicate `request_key` already won,
          // preventing unvouched ghost rows in `acceptance_decisions`.
          const view = store.db.transaction(() => {
            check();
            return service.decide(person, input, bound.held.decisionId, () => {
              commitProjectReview(store.db, bound.held, check);
            });
          }).immediate();
          try { attentionChanged(person.project_id); } catch { /* the write is done */ }
          return view;
        });
        bound.submit();
        return result;
      }),
    ],
  };
}
