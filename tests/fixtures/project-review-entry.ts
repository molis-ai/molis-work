import "./own-home.js";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ReviewRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ProjectApprovalRulePage, ProjectTrustedDecision, TrustedReviewCommand } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { WebSessions, withWebSessionRequest } from "@molis-ai/molis-work-host-base";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { handleProjectReviewHttp } from "../../apps/local-host/dist/project-review-entry.js";
import type { TestHostServer } from "./test-home.js";

type Web = TestHostServer["web"];
type Draft = { readonly idempotency_key: string; readonly request_id?: string };
type ReviewAction = Pick<ActionDefinition, "capability_id">;
type Receipt<Output> = { record: ProjectTrustedDecision; replayed: boolean; result?: Output };

/** Low-level HTTP fixtures that own their loopback headers exercise the same read/decide pair. */
export function prepareWebReview<Input extends Draft>(action: ReviewAction, draft: Input, post: (path: string, body: object) => Promise<Response>) {
  return post("/api/project-approvals/request", prepareGoalReview(action, draft));
}

export function prepareGoalReview<Input extends Draft>(action: ReviewAction, draft: Input) {
  return { action: { capability_id: action.capability_id, provider_id: GOALS_PLUGIN_ID },
    request_id: draft.request_id ?? draft.idempotency_key, draft };
}

const answer = (review: ReviewRequest, request_key: string): TrustedReviewCommand => ({
  reference: review.reference as TrustedReviewCommand["reference"], choice_id: "apply", request_key,
});

/** Reading a request, and the answer that applies what was read; only a workbench door has `submit` as well. */
function reviewReader(read: (input: ReturnType<typeof prepareGoalReview> | { reference: ReviewRequest["reference"] }) => Promise<ReviewRequest>) {
  return { read, async prepare<Input extends Draft>(action: ReviewAction, draft: Input) {
    return answer(await read(prepareGoalReview(action, draft)), draft.idempotency_key);
  } };
}

function workbenchReviews(path: string, web: Pick<Web, "post">) {
  return { ...reviewReader(input => web.post<ReviewRequest>(path + "/request", input)),
    submit: <Output = unknown>(command: TrustedReviewCommand) => web.post<Receipt<Output>>(path + "/decide", command) };
}

export function webGoalReviews(web: Web, projectId: string) {
  return workbenchReviews("/projects/" + encodeURIComponent(projectId) + "/api/project-approvals", web);
}

/**
 * The workbench's door for a test that has a Host and no web server: each call is one loopback request, admitted by the page gate the
 * server uses (`WebSessions` with a control token) to the route it serves (`handleProjectReviewHttp`). That route issues the entry and
 * names the person; nothing here does.
 */
export function hostGoalReviews(host: Parameters<typeof handleProjectReviewHttp>[3], project: LocalHostProjectReference, opened?: (server: ReturnType<typeof createServer>) => void) {
  return workbenchReviews("/api/project-approvals", { async post<Output>(path: string, body: unknown) {
    const sessions = new WebSessions(project.storage_key), controlToken = randomUUID();
    const server = createServer((request, response) => withWebSessionRequest(request, () => {
      sessions.bind(request, controlToken, response);
      void handleProjectReviewHttp(request, response, new URL(request.url ?? "/", "http://127.0.0.1"), host, project);
    }));
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    opened?.(server);
    try { return await new LocalHostHttpClient({ origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, controlToken }).post<Output>(path, body); }
    finally {
      server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
      sessions.close();
    }
  } });
}

/** The management MCP's door: it reads a request, and the person answers it in the workbench. */
export function mcpGoalReviews(server: { callTool(name: string, input: object): Promise<string> }, projectId: string, databasePath: string) {
  return reviewReader(async input =>
    JSON.parse(await server.callTool("molis_work_v1_review_request", { project_id: projectId, database_path: databasePath, ...input })) as ReviewRequest);
}

export function projectRulesPage(server: Pick<TestHostServer, "origin" | "controlToken" | "web">, projectId: string) {
  const path = "/api/settings/authorizations/project-rules?project=" + encodeURIComponent(projectId);
  const read = async () => {
    const response = await fetch(server.origin + path, { headers: { "x-molis-work-control-token": server.controlToken } });
    if (!response.ok) throw new Error(await response.text());
    return await response.json() as ProjectApprovalRulePage;
  };
  const change = (input: object) => server.web.post<ProjectApprovalRulePage>(path, input);
  return { read, change, async setDefault(requires_person: boolean, reason: string) {
    return await change({ kind: "set", scope: { kind: "project_default" }, expected_revision: (await read()).revision, requires_person, reason });
  } };
}

/**
 * A root Goal and a proposal for one child under it, submitted by `person`, and the review draft that confirms the child: what a CLI
 * `review-request` reads (through Goals' `goals.tree.review`) and the person's answer in the workbench then applies (through `goals.tree.decide`).
 */
export async function proposeChildGoal(person: { invoke(definition: ActionDefinition<never, unknown>, input: never): Promise<unknown> }, key: string) {
  const { goalsActions } = await import("@molis-ai/molis-work-plugin-goals");
  await person.invoke(goalsActions.create as never, { goal_id: `${key}-root`, title: "根目标", outcome: "结果", idempotency_key: `${key}-root` } as never);
  const { proposal } = await person.invoke(goalsActions.treeSubmit as never, { root_goal_id: `${key}-root`, summary: "新增一个子目标", idempotency_key: `${key}-propose`,
    items: [{ item_id: "child", kind: "goal", operation: "create", payload: { goal_id: `${key}-child`, title: "子目标", outcome: "结果" }, source_refs: ["conversation://cli"],
      reason: "需要", confidence: 1, affected_objects: [{ object_type: "goal", object_id: `${key}-child` }] }] } as never) as { proposal: { proposal_id: string } };
  return prepareGoalReview(goalsActions.treeDecide, { proposal_id: proposal.proposal_id, decisions: [{ item_id: "child", decision: "confirm" }], reason: "确认",
    idempotency_key: `${key}-decide` });
}
