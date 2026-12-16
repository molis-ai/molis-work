import { randomUUID } from "node:crypto";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentDelegationActions, type AgentActionReviewControl, type AgentDelegationActionChoice, type AgentDelegationGrantInput, type AgentDelegationProposal } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { entryUserAction } from "../entry-user-action.js";
import type { NativePluginJsonResult } from "../native-plugin-http.js";
import type { AssistantHttpPorts } from "./assistant-http.js";
import { assistantErrors } from "./assistant-errors.js";
import { ownerOf } from "./assistant-round-start.js";
import { workReference, workPartition } from "./assistant-service-shared.js";
import type { AssistantStore } from "./assistant-store.js";

/** This settings entry uses the original work and live review. The browser never sends business parameters back as authority. */
export async function workPermissionHttp(workId: string, method: "GET" | "POST", source: URLSearchParams | Record<string, unknown>,
  ports: AssistantHttpPorts & { projectRef: LocalHostProjectReference }, owner: AssistantStore, control: AgentActionReviewControl): Promise<NativePluginJsonResult> {
  control.assertCurrent();
  const fields = source instanceof URLSearchParams ? Object.fromEntries(source) : source;
  const { lifetime = "work", review_id, version, mode, expected_version, candidate_digest, selected } = fields;
  if ((lifetime !== "work" && lifetime !== "ongoing") || (review_id !== undefined || version !== undefined)
    && (typeof review_id !== "string" || !review_id || typeof version !== "string" || !version)) throw assistantErrors.invalid("Invalid work permission request", { key: "common.error.invalid" });
  const subsetPreview = method === "POST" && fields.kind === "preview";
  const keys = ["lifetime", "review_id", "version"];
  if (subsetPreview) keys.push("kind", "selected");
  else if (method === "POST") keys.push("mode", "expected_version", "candidate_digest", "selected");
  if (Object.keys(fields).some(key => !keys.includes(key))) {
    throw assistantErrors.invalid("Unsupported work permission fields", { key: "common.error.invalid" });
  }
  const work = owner.get(LOCAL_PERSON_ACTOR_ID, workId);
  // From the work's own partition; a Home page speaks for the person, so it may manage personal work (which runs in the personal space).
  if (ports.projectRef.project_id !== workPartition(work)) throw assistantErrors.scope("Work permission project mismatch", { key: "workbench.assistant.error.permission-project" });
  await ports.agentReady(); control.assertCurrent();
  const reviewChoice = () => {
    if (typeof review_id !== "string" || typeof version !== "string") return undefined;
    const review = ports.agentHost.reviews.get(review_id);
    if (!work.session_id || !review || review.project_id !== ownerOf(work) || review.run?.session_id !== work.session_id) {
      throw assistantErrors.scope("Operation belongs to another work", { key: "common.error.forbidden" });
    }
    return ports.agentHost.reviews.delegationChoice(review_id, version);
  };
  const needsReview = method === "GET" || subsetPreview || mode === "automatic", original = needsReview ? reviewChoice() : undefined;
  const wanted = original?.choice;
  const assertCurrent = () => {
    control.assertCurrent(); original?.assertPending();
  };
  const project = workReference(work);
  const request: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id,
    user_action: entryUserAction("web", project.project_id, { id: randomUUID() }),
    permissions: [], validate_authority: control.beforeEffect, assert_authority_current: assertCurrent };
  const client = bindActionClient(ports.localHost.actionClient(project, false), () => request);
  const proposal = { work_id: work.work_id, lifetime } satisfies Omit<AgentDelegationProposal, "choices">;
  if (subsetPreview) {
    const preview = await client.invoke(agentDelegationActions.prepare, { ...proposal, choices: selectWorkPermission(wanted, "automatic", selected) });
    assertCurrent();
    return { status: 200, body: { preview } };
  }
  if (method === "GET") {
    const current = await client.invoke(agentDelegationActions.prepare, { ...proposal, choices: [] });
    const automatic = wanted ? await client.invoke(agentDelegationActions.prepare, { ...proposal, choices: [wanted] }) : null;
    if (automatic && current.storage_version !== automatic.storage_version) throw new ActionError("actions.conflict", "Work permissions changed", { text_key: "workbench.assistant.error.permissions-changed" });
    assertCurrent();
    return { status: 200, body: { current, automatic, preview: automatic } };
  }
  const choices = selectWorkPermission(wanted, mode, selected);
  if (typeof expected_version !== "number" || typeof candidate_digest !== "string" || !modeValid(mode)) throw assistantErrors.invalid("Permission snapshot required", { key: "workbench.assistant.error.review-first" });
  const input: AgentDelegationGrantInput = { ...proposal, choices, expected_version, candidate_digest, mode, expires_at: null };
  return { status: 200, body: await client.invoke(agentDelegationActions.grant, input) };
}

const modeValid = (mode: unknown): mode is AgentDelegationGrantInput["mode"] => mode === "read-only" || mode === "confirm" || mode === "automatic";

function selectWorkPermission(choice: AgentDelegationActionChoice | undefined, mode: unknown, selected: unknown): AgentDelegationActionChoice[] {
  if (mode !== "automatic") return [];
  if (!choice) throw assistantErrors.invalid("No reusable scope for operation", { key: "workbench.authorization.candidate.scope-unavailable" });
  if (choice.kind === "exact") return [choice];
  if (!Array.isArray(selected) || !selected.length || new Set(selected).size !== selected.length) throw assistantErrors.invalid("Missing or duplicate operation selection", { key: "workbench.assistant.error.select-action" });
  const operations = choice.operations.filter(operation => selected.includes(operation.key));
  if (operations.length !== selected.length) throw assistantErrors.invalid("Selection exceeds the original grant", { key: "workbench.assistant.error.original-scope" });
  return [{ ...choice, operations }];
}
