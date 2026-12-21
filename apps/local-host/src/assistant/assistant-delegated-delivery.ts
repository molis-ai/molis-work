import { ACCEPTANCE_PROVIDER_ID, acceptanceActions as acceptanceContract, type AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { ActionError, pinProvider, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentDelegatedAcceptance, AgentDelivery, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { delegationError } from "./assistant-errors.js";
import { acceptanceSubjectOf } from "./assistant-line-actions.js";
import { identity } from "./assistant-relations.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Acceptance's actions, pinned to their owner: a same-named plugin action never takes a delegated delivery (batch 113 W1-f). */
const acceptanceActions = pinProvider(acceptanceContract, ACCEPTANCE_PROVIDER_ID);

/**
 * What a delegated work delivers against the requirements it was handed (specs/proactive-assistant §7.3.1, PWA-144–147): where
 * they stand as the platform recorded it, the delivery report of a round, and the lines a hand-back says about them. The works
 * and their graph are `assistant-delegation.ts`'s; the facts are `modules/acceptance`'s, reached as the work itself.
 */

/** The acceptance actions, called as one work: its own authority and, once it has one, its own session (so what it cites is looked up as its own). */
export interface WorkAcceptancePort { invoke<I, O>(action: ActionDefinition<I, O>, input: I): Promise<O> }

/** What reading and recording a delivery needs from the Assistant service (a part of delegation's own ports). */
export interface DeliveryPorts {
  store: AssistantStore;
  actorId: string;
  host(): Promise<AgentHost>;
  latestRun(host: AgentHost, work: StoredWork): Promise<AgentRunView | null>;
  lastReply(work: StoredWork): Promise<{ run_id: string; phase: string; text?: string } | undefined>;
  acceptance?(work: StoredWork, signal?: AbortSignal): Promise<WorkAcceptancePort | undefined>;
}

/** Where the requirements stand, in the shape a delegating round reads: the platform's findings, item by item. */
const standing = (view: AcceptanceView): AgentDelegatedAcceptance => ({ version: view.version, counts: { ...view.counts },
  items: view.requirements.map(item => ({ id: item.id, statement: item.statement, reported: item.check !== null || item.hands_on !== null, verified: item.verified, gap: item.gap, person: item.person,
    ...(item.person === "returned" && item.decision?.note ? { returned_because: item.decision.note } : {}) })) });
/** One requirement a sub-task is handed, with the id it is reported against. */
export interface ListedRequirement { id: string; statement: string; expected?: string; requires_person: boolean }
/** Written as the sub-task itself, before its first round: what it is measured against stands before it starts. */
export async function hangRequirements(ports: DeliveryPorts, child: StoredWork, listed: readonly ListedRequirement[], assertCurrent: () => void, signal?: AbortSignal): Promise<void> {
  const port = await ports.acceptance?.(child, signal);
  if (!port) throw delegationError("scope", "delegateRequirements", "Requirements service unavailable for delegation", { key: "workbench.assistant.error.requirements-unavailable" });
  assertCurrent();
  await port.invoke(acceptanceActions.set, { subject: acceptanceSubjectOf(child), requirements: [...listed] });
}
/** Where the work's requirements stand, read as the work itself; undefined when it was handed none, or the read is refused. */
export async function readStanding(ports: DeliveryPorts, work: StoredWork): Promise<AgentDelegatedAcceptance | undefined> {
  if (!work.delegated_by?.requirements || !ports.acceptance) return undefined;
  try {
    const port = await ports.acceptance(work);
    return port ? standing((await port.invoke(acceptanceActions.read, { subjects: [acceptanceSubjectOf(work)] })).views[0]!) : undefined;
  } catch (error) { if (error instanceof ActionError) return undefined; throw error; }
}

/**
 * The delivery report of a round of `work`: only a delegated work that was handed requirements has one. Each report is one more
 * delivered version of the work's own object, made in the round that reports it, and one check per requirement it names, all
 * written as the work itself; nothing here decides what counts as verified (`modules/acceptance` weighs what is cited).
 */
export function deliveryOf(ports: DeliveryPorts, work: StoredWork): AgentDelivery | undefined {
  if (!work.delegated_by?.requirements || !ports.acceptance) return undefined;
  return { report: async (input, signal) => {
    const now = ports.store.get(ports.actorId, work.work_id), port = await ports.acceptance!(now, signal);
    if (!port) throw delegationError("scope", "deliveryUnavailable", "Delivery service unavailable", { key: "workbench.assistant.error.delivery-unavailable" });
    const subject = acceptanceSubjectOf(now), before = (await port.invoke(acceptanceActions.read, { subjects: [subject] })).views[0]!;
    const ids = new Set(before.requirements.map(item => item.id));
    const unknown = [...input.checks.map(check => check.requirement_id), ...(input.touched ?? [])].find(id => !ids.has(id));
    if (unknown !== undefined) throw delegationError("invalid", "deliveryRequirement", "Delivery names an unknown requirement", { key: "workbench.assistant.error.requirement-missing", args: { item: unknown, items: listArg([...ids]) } });
    if (before.round && !input.touched) throw delegationError("invalid", "deliveryTouched", "Follow-up delivery lacks changed requirements", { key: "workbench.assistant.error.delivery-changes" });
    // A requirement this round did not touch keeps what was found and decided on the version it stands on: a check of it against
    // the new version would only read as out of date.
    const touched = before.round ? new Set(input.touched) : ids, checks = input.checks.filter(check => touched.has(check.requirement_id));
    if (!checks.length) throw delegationError("invalid", "deliveryChecks", "Delivery checks do not cover changed requirements", { key: "workbench.assistant.error.delivery-checks" });
    const latest = await ports.latestRun(await ports.host(), now), version = `v${before.round + 1}`;
    const made = ports.store.relations.forWork(identity(now)).filter(row => row.relation === "result").map(row => `${row.object.kind} ${row.object.id}${row.object.revision ? `@${row.object.revision}` : ""}`);
    await port.invoke(acceptanceActions.deliver, { subject, version, summary: [input.summary, made.length ? `产出的对象：${made.join(", ")}` : ""].filter(Boolean).join("\n"),
      ...(before.round ? { touches: [...touched] } : {}), ...(latest ? { made_in: { run_id: latest.ref.run_id } } : {}) });
    const view = await port.invoke(acceptanceActions.report, { subject, reports: checks.map(check => {
      const evidence = [...(check.artifacts ?? []).map(one => ({ kind: "artifact_version" as const, version_uuid: one.version_uuid })),
        ...(latest ? (check.command_call_ids ?? []).map(call_id => ({ kind: "command_receipt" as const, run_id: latest.ref.run_id, call_id })) : [])];
      return { requirement_id: check.requirement_id, verdict: check.verdict, kind: check.hands_on ? "hands_on" as const : "engineering" as const, checked: { version }, method: check.method, observed: check.observed,
        ...(evidence.length ? { evidence } : {}) };
    }) });
    return [standing(view), checks.length];
  } };
}

/** A successful empty answer and an unavailable run must never have the same receipt. */
export async function delegatedReply(ports: Pick<DeliveryPorts, "lastReply">, child: StoredWork, attempt: string | undefined) {
  if (!child.session_id || !attempt) return;
  try {
    const reply = await ports.lastReply(child);
    return reply?.run_id === attempt ? reply : undefined;
  }
  catch { return undefined; }
}

/** Keep the delegate's unverified statement separate from the acceptance owner's findings. */
export async function handback(ports: DeliveryPorts, child: StoredWork, state: string, attempt: string | undefined) {
  const reply = await delegatedReply(ports, child, attempt);
  const objects = ports.store.relations.forWork(identity(child)).filter(row => row.relation === "result")
    .map(({ object: { kind, id } }) => ({ kind, id }));
  return { read: reply?.run_id, result: {
    title: child.title, state: reply ? state : "needs-check", acceptance: child.delegated_by!.acceptance, objects,
    delegate_reply: reply?.text, platform_record: await readStanding(ports, child),
  } };
}
