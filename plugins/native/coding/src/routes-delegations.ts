import { codingRouteActions } from "./route-actions.js";
import { readCodingChangeSet } from "./changeset.js";
import { DELEGATION_ENDED, DELEGATION_STATE_KEY, type DelegationState } from "./cooperation.js";
import { dispatchCodingDelegation } from "./delegation-dispatch.js";
import { asAttachment, isDelegation } from "./delegation-view.js";
import { artifactMaterial, checkMaterials, materialArtifact, materialSelection, savedMaterials, type CodingMaterial } from "./materials.js";
import { codingActions, codingActionControl, type CodingBeforeWrite } from "./route-entry.js";
import { sessionOutputs } from "./outputs.js";
import { type Capabilities, type CodingActivation, selected, delegationView } from "./route-activation.js";
import { bodyOf } from "./route-selections.js";
import { roundReport } from "./routes-changesets.js";
import type { CodingExecution } from "./routes.js";
import { filled, text } from "./run-inputs.js";
import { requireSessionLetters } from "./runtime-choice.js";
import type { CodingSessionRecord } from "./store.js";
import { projectFolders } from "./project-folders.js";
import type { PluginActionClient, PluginRouteBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { AGENT_PICKED_MATERIALS_MAX, agentHostCapabilities as agent, type AgentMessageAttachment, type AgentPeopleMessageAction, type AgentSessionMessage } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingErrors, codingText } from "./words.js";

/** Coding routes for sessions working together: delegating, answering a delegation, delivering and deciding on what was delivered. */

/**
 * The most of a note a delegation letter's history keeps: the Runtime's delivery record (the vendored SDK) holds no more of it. A longer
 * reason is refused, said in so many words, rather than sent on to be cut there (decision 91); the page itself never cuts what is typed.
 */
// R8 上限依据：vendored `@prologue/sdk` 投递记录的 `MAX_NOTE_CHARS`（dist/delivery/core/envelope.js）会把说明静默截到 2000 字；
// 这里明确拒收而不是让它被悄悄截掉。SDK 放开后一并去掉，见 specs/backlog/BL-decision-91-remaining-input-caps.md ⑥。
const LETTER_NOTE_CHARS = 2000;
/** A delegation's letters are the people's to answer, at their pace: they are kept a year before they lapse. */
const DELEGATION_TTL_MS = 365 * 24 * 60 * 60 * 1000;
/** Letters for a delegation go between runtime sessions: a session that has not run yet gets its own now. */
export const runtimeSessionOf = async (a: CodingActivation, record: CodingSessionRecord, api: Capabilities, execution: CodingExecution, beforeWrite: CodingBeforeWrite) => {
  const { projectId } = a;
  if (record.runtime_session_id) return record.runtime_session_id;
  const saved = execution.sessions.configuration(record.session_id);
  const chosen = saved === null ? undefined : (JSON.parse(saved) as { workspace_id?: string }).workspace_id;
  const workspaces = await projectFolders(api);
  const workspace = workspaces.find(entry => entry.workspace_id === chosen && entry.realpath_verified) ?? workspaces.find(entry => entry.realpath_verified);
  if (!workspace) throw codingErrors.invalid("No authorized project directory selected", { key: "coding.server.authorize-workspace" });
  const session = await codingActions(a.context, beforeWrite).invoke(agent.createSession, [record.runtime_id, { title: record.title }]);
  await execution.sessions.setRuntimeSession(beforeWrite, projectId, record.session_id, session.session_id, new Date().toISOString());
  return session.session_id;
};
/** Letters between sessions are the agent Host's actions (PG-035), called with the activation's own caller. */
/** The delegation named, as this session sees it; an action against an older revision is refused. */
const delegationOf = async (a: CodingActivation, record: CodingSessionRecord, execution: CodingExecution, id: string, expected: unknown, actions: PluginActionClient) => {
  const letters = record.runtime_session_id ? await actions.invoke(agent.readMessages, [record.runtime_id, record.runtime_session_id]) : [];
  const letter = letters.find(one => one.message_id === id && isDelegation(one));
  if (!letter) throw codingErrors.invalid("Delegation not found", { key: "coding.server.delegation-missing" });
  const view = delegationView(a, execution, letter, letters);
  if (typeof expected === "number" && expected !== view.revision) throw codingErrors.invalid("Delegation revision changed", { key: "coding.server.delegation-changed" });
  return { letter, letters, view, mine: record.runtime_session_id! };
};
/** After the delegation ended, an action is kept on its history as late, and changes nothing. */
const lateOnly = async (actions: PluginActionClient, runtimeId: string, letter: AgentSessionMessage, state: DelegationState, event: string, note?: string): Promise<never> => {
  await actions.invoke(agent.actOnPeopleMessage, [runtimeId, letter.message_id, "record", { event, ...(note ? { note } : {}) }]);
  throw codingErrors.cooperation_ended("Delegation has ended", { key: "coding.server.delegation-ended", args: { state: codingText(DELEGATION_STATE_KEY[state]) } });
};
type RouteMaker = (a: CodingActivation) => PluginRouteBinding | PluginRouteBinding[];

const ROUTES: RouteMaker[] = [
  // Sessions working together: what this session delegated, what it was created for, and the sessions they touch.
  (a) => {
    const { context, projectId, route } = a;
    return route("coding.delegations", async (request, _api, execution, beforeWrite) => {
      const actions = codingActions(a.context, beforeWrite);
      const record = selected(a, request, execution);
      const mine = record.runtime_session_id;
      let letters = mine ? await actions.invoke(agent.readMessages, [record.runtime_id, mine]) : [];
      // A delegation whose receiving session is gone has failed; recorded once, then shown as such.
      const gone = letters.filter(letter => isDelegation(letter) && letter.from_session === mine && ["queued", "delivered", "accepted"].includes(letter.state)
        && !execution.sessions.byRuntimeSession(projectId, letter.to_session));
      for (const letter of gone) await actions.invoke(agent.actOnPeopleMessage, [record.runtime_id, letter.message_id, "cancel", { event: "failed", note: "接收委派的会话已不存在" }]).catch(() => undefined);
      if (gone.length) letters = await actions.invoke(agent.readMessages, [record.runtime_id, mine!]);
      const outgoing = letters.filter(letter => isDelegation(letter) && letter.from_session === mine).reverse().map(letter => delegationView(a, execution, letter, letters));
      const received = letters.filter(letter => isDelegation(letter) && letter.to_session === mine).at(-1);
      const incoming = received ? delegationView(a, execution, received, letters) : null;
      const materialIds = new Set(savedMaterials(context, record.session_id).flatMap(material => {
        const ref = materialArtifact(material);
        return ref ? [ref.version_uuid] : [];
      }));
      const outputs = outgoing.length || incoming || materialIds.size ? sessionOutputs(context) : [];
      const referenced = outputs.filter(output => materialIds.has(output.reference.version_uuid) && output.session_id !== record.session_id).map(output => output.session_id);
      const relatedIds = [...new Set([...outgoing.map(item => item.to_session), incoming?.from_session, ...referenced].filter((id): id is string => Boolean(id)))];
      const say = codingText;
      const related = relatedIds.map(id => {
        let session: { title: string; untitled: boolean; delegated: boolean; state: string; updated_at: string } | null = null;
        try { session = execution.sessions.get(projectId, id); } catch { session = null; }
        const relation = [outgoing.some(item => item.to_session === id) ? say("coding.server.relation-delegated-to") : "", incoming?.from_session === id ? say("coding.server.relation-delegated-from") : "",
          referenced.includes(id) ? say("coding.server.relation-referenced") : ""].filter(Boolean);
        return { session_id: id, title: session?.title ?? null, untitled: session?.untitled ?? false, delegated: session?.delegated ?? false, state: session?.state ?? null, updated_at: session?.updated_at ?? null, relation, outputs: outputs.filter(output => output.session_id === id).slice(-3).reverse().map(({ reference, kind }) => ({ reference, kind })) };
      });
      return { outgoing, incoming, related };
    });
  },
  // Delegating creates a session with the task as its draft and sends it the letter; nothing runs until that
  // session's person sends it.
  (a) => {
    const { context, route } = a;
    return route("coding.delegate", async (request, api, execution, beforeWrite) => {
      const actions = codingActions(a.context, beforeWrite);
      const record = selected(a, request, execution), body = bodyOf(request);
      // The task becomes the new session's draft and its first round's request: it takes the room both have (a round's task, the
      // session's draft: 100 000 characters), no less. The title is a session title like any other (created, renamed or delegated),
      // so it meets the one rule they share: present, kept whole with only its ends trimmed, no length of its own (decision 91).
      const task = text(body.task, "coding.field.delegation-task", 100_000);
      const untitled = body.title == null;
      const title = untitled ? "" : filled(body.title, "coding.field.delegation-title");
      const materials = materialSelection(body.materials ?? []);
      await checkMaterials(context, materials, codingActionControl(beforeWrite));
      await requireSessionLetters(actions, record.runtime_id);
      const mine = await runtimeSessionOf(a, record, api, execution, beforeWrite);
      // How far the work has been passed on: one more than the delegation this session was created for.
      const letters = await actions.invoke(agent.readMessages, [record.runtime_id, mine]);
      const hops = letters.filter(letter => isDelegation(letter) && letter.to_session === mine).at(-1)?.hops ?? 0;
      return dispatchCodingDelegation(context, execution, record,
        { mine, task, title, untitled, materials, hops, ttlMs: DELEGATION_TTL_MS }, beforeWrite,
        target => runtimeSessionOf(a, target, api, execution, beforeWrite), (letter, observed, side) => delegationView(a, side, letter, observed));
    });
  },
  (a) => {
    const { route } = a;
    return route("coding.delegation-action", async (request, _api, execution, beforeWrite) => {
      const actions = codingActions(a.context, beforeWrite);
      const record = selected(a, request, execution), body = bodyOf(request);
      const { letter, view, mine } = await delegationOf(a, record, execution, text(request.params.delegationId, "coding.field.delegation"), body.expected_revision, actions);
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      if (reason.length > LETTER_NOTE_CHARS) throw codingErrors.invalid("Delegation note exceeds the length limit", { key: "coding.server.note-2000" });
      const act = (action: AgentPeopleMessageAction, detail: { event?: string; note?: string } = {}) => actions.invoke(agent.actOnPeopleMessage, [record.runtime_id, letter.message_id, action, detail]);
      const ended = DELEGATION_ENDED.includes(view.state);
      let next: AgentSessionMessage;
      if (body.action === "accept" || body.action === "reject") {
        if (letter.to_session !== mine) throw codingErrors.invalid("Only the recipient can accept a delegation", { key: "coding.server.receiver-only-accept" });
        if (ended) return lateOnly(actions, record.runtime_id, letter, view.state, body.action === "accept" ? "accepted" : "rejected", reason);
        if (body.action === "accept") {
          if (view.state !== "delivered") throw codingErrors.invalid("Delegation is not awaiting acceptance", { key: "coding.server.delegation-not-waiting", args: { state: codingText(DELEGATION_STATE_KEY[view.state]) } });
          next = await act("accept");
        } else if (view.state === "delivered") next = await act("reject", reason ? { note: reason } : {});
        // Accepted, not started yet: turning it down after all ends it the same way.
        else if (view.state === "accepted") next = await act("cancel", { event: "rejected", ...(reason ? { note: reason } : {}) });
        else throw codingErrors.invalid("Cannot decline a delegation after starting", { key: "coding.server.started-no-decline" });
      } else if (body.action === "deliver") {
        if (letter.from_session !== mine) throw codingErrors.invalid("Only the sender can resume delivery", { key: "coding.server.sender-only-resend" });
        next = letter.state === "queued" ? await act("deliver") : letter;
      } else if (body.action === "cancel") {
        if (letter.from_session !== mine) throw codingErrors.invalid("Only the sender can cancel a delegation", { key: "coding.server.sender-only-cancel" });
        if (ended) return lateOnly(actions, record.runtime_id, letter, view.state, "cancelled", reason);
        next = await act("cancel", reason ? { note: reason } : {});
      } else throw codingErrors.invalid("Unknown cooperation action", { key: "common.error.invalid" });
      return { delegation: delegationView(a, execution, next, await actions.invoke(agent.readMessages, [record.runtime_id, mine])) };
    });
  },
  // Handing a finished round back: its report is fixed now if it was not yet; a fixed change must already be saved.
  // The delivery is a reply to the delegation's letter.
  (a) => {
    const { context, route } = a;
    return route("coding.delegation-deliver", async (request, _api, execution, beforeWrite) => {
      const actions = codingActions(a.context, beforeWrite);
      const record = selected(a, request, execution), body = bodyOf(request);
      const { letter, view, mine } = await delegationOf(a, record, execution, text(request.params.delegationId, "coding.field.delegation"), body.expected_revision, actions);
      if (letter.to_session !== mine) throw codingErrors.invalid("Only the recipient can deliver", { key: "coding.server.receiver-only-deliver" });
      const runId = text(body.run_id, "coding.field.delivery-run", 200), note = typeof body.note === "string" ? body.note.trim() : "";
      const kind: "report" | "changeset" = body.kind === "changeset" ? "changeset" : body.kind === "report" ? "report" : (() => { throw codingErrors.invalid("Invalid delivery type", { key: "coding.server.deliver-kind" }); })();
      if (["received", "delivered", "accepted"].includes(view.state)) throw codingErrors.invalid("Delivery requires a round", { key: "coding.server.deliver-run-first" });
      if (DELEGATION_ENDED.includes(view.state)) return lateOnly(actions, record.runtime_id, letter, view.state, "delivery-sent", note);
      if (view.deliveries.some(delivery => delivery.state === "sent")) throw codingErrors.invalid("Previous delivery is awaiting a decision", { key: "coding.server.delivery-pending" });
      let artifact, title;
      // The report is saved through Coding's own save action: keeping a version waits on its bytes, which a call of that action may do.
      if (kind === "report") { const saved = await actions.invoke(codingRouteActions["coding.save-report"]!.definition, { session_id: record.session_id, run_id: runId }) as Awaited<ReturnType<typeof roundReport>>; if (!saved.reference) throw codingErrors.invalid("Round has no fixed report", { key: "coding.server.report-not-fixed" }); artifact = saved.reference; title = saved.report.title; }
      else { const saved = readCodingChangeSet(context, record.session_id, runId); if (!saved) throw codingErrors.invalid("Delivery requires a fixed change set", { key: "coding.server.fix-change-first" }); artifact = saved.reference; title = "固定变更"; }
      const reply = await actions.invoke(agent.sendPeopleMessage, [record.runtime_id, { from_session: mine, to_session: letter.from_session, kind: "reply", in_reply_to: letter.message_id,
        body: JSON.stringify({ kind, run_id: runId, title, note }), attachments: [asAttachment(artifact)], ttl_ms: DELEGATION_TTL_MS }]);
      await actions.invoke(agent.actOnPeopleMessage, [record.runtime_id, reply.message_id, "deliver", {}]);
      await actions.invoke(agent.actOnPeopleMessage, [record.runtime_id, letter.message_id, "record", { event: "delivery-sent", ...(note ? { note } : {}), attachments: [asAttachment(artifact)] }]);
      const letters = await actions.invoke(agent.readMessages, [record.runtime_id, mine]);
      return { delegation: delegationView(a, execution, letters.find(one => one.message_id === letter.message_id)!, letters) };
    });
  },
  // The asking session decides: taking a delivery completes the delegation and attaches it to the next round;
  // returning it says why, and the work stays with the other session.
  (a) => {
    const { context, busy, route } = a;
    return route("coding.delegation-decide", async (request, _api, execution, beforeWrite) => {
      const actions = codingActions(a.context, beforeWrite);
      const record = selected(a, request, execution), body = bodyOf(request);
      const { letter, letters, view, mine } = await delegationOf(a, record, execution, text(request.params.delegationId, "coding.field.delegation"), body.expected_revision, actions);
      if (letter.from_session !== mine) throw codingErrors.invalid("Only the sender can accept a delivery", { key: "coding.server.sender-only-decide" });
      const delivery = view.deliveries.find(item => item.delivery_id === request.params.deliveryId);
      const reply = letters.find(one => one.message_id === request.params.deliveryId);
      if (!delivery || !reply) throw codingErrors.invalid("Delivery not found", { key: "coding.server.delivery-missing" });
      if (delivery.state !== "sent") throw codingErrors.invalid("Delivery has already been handled", { key: "coding.server.delivery-handled" });
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      if (reason.length > LETTER_NOTE_CHARS) throw codingErrors.invalid("Delegation note exceeds the length limit", { key: "coding.server.note-2000" });
      if (body.decision !== "accept" && body.decision !== "reject") throw codingErrors.invalid("Missing delivery decision", { key: "coding.server.delivery-decision" });
      if (DELEGATION_ENDED.includes(view.state)) return lateOnly(actions, record.runtime_id, letter, view.state, body.decision === "accept" ? "delivery-accepted" : "delivery-rejected", reason);
      const on = (id: string, action: AgentPeopleMessageAction, detail: { event?: string; note?: string; attachments?: AgentMessageAttachment[] } = {}) =>
        actions.invoke(agent.actOnPeopleMessage, [record.runtime_id, id, action, detail]);
      const handed = delivery.artifact ? [asAttachment(delivery.artifact)] : [];
      if (body.decision === "reject") {
        await on(reply.message_id, "reject", reason ? { note: reason } : {});
        await on(letter.message_id, "record", { event: "delivery-rejected", ...(reason ? { note: reason } : {}), attachments: handed });
      } else {
        if (!delivery.artifact) throw codingErrors.invalid("Delivery has no fixed result", { key: "coding.server.delivery-empty" });
        // The delivered fixed version, read the way every material is, by its exact reference.
        const delivered: CodingMaterial = artifactMaterial(delivery.artifact, delivery.title || "交付的成果");
        await checkMaterials(context, [delivered], codingActionControl(beforeWrite));
        await beforeWrite(); beforeWrite.assert_current();
        if (busy.has(record.session_id)) throw codingErrors.invalid("Session is submitting or accepting a delivery", { key: "coding.server.busy-delivery" });
        busy.add(record.session_id);
        try {
        const saved = savedMaterials(context, record.session_id);
        const included = saved.some(material => "ref" in material && JSON.stringify(material.ref) === JSON.stringify(delivered.ref));
        if (!included && saved.length >= AGENT_PICKED_MATERIALS_MAX) throw codingErrors.invalid("Material limit reached", { key: "coding.server.materials-full", args: { max: AGENT_PICKED_MATERIALS_MAX } });
        await on(reply.message_id, "accept"); await on(reply.message_id, "complete");
        await on(letter.message_id, "complete", { event: "delivery-accepted", attachments: handed });
        await beforeWrite(); beforeWrite.assert_current();
        if (!included)
          context.services!.storage!.set(`materials:${record.session_id}`, JSON.stringify([...saved, delivered]));
        } finally { busy.delete(record.session_id); }
      }
      const now = await actions.invoke(agent.readMessages, [record.runtime_id, mine]);
      return { delegation: delegationView(a, execution, now.find(one => one.message_id === letter.message_id)!, now), ...(body.decision === "accept" ? { attached: true } : {}) };
    });
  },
];

/** The delegation routes of one activation. */
export const delegationsRoutes = (a: CodingActivation): PluginRouteBinding[] => ROUTES.flatMap(make => make(a));
