import type { SelectPrompt } from "../model-dispatch.js";
import { GATEWAY_FEEDBACK, TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import { fillPrompt } from "@molis-ai/molis-work-service-prompts";
import { SESSION_HANDOFF, hostNote } from "../run-prompts.js";
import type { DeliveryAcknowledgment, Envelope, EnvelopeDetail, ExactRef, Runtime } from "@prologue/sdk";
import type { AgentMessageAttachment, AgentPeopleMessageAction, AgentPeopleMessageInput, AgentSessionMessage } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { sameSessionOwner, type SessionIndexStore } from "./prologue-session-index.js";

/** What the messages need to know about a session: its project, optional full owner tuple, whether it is a subtask, how it is named. */
interface MessageSessionOwner {
  project: string;
  ref: ExactRef<"session">;
  subtask: boolean;
  plugin_id?: string;
  install_id?: string;
  actor_id?: string;
}

interface MessageSessions {
  owner(sessionId: string): Promise<MessageSessionOwner | undefined>;
  /** What the conversation is called now; undefined when it has no title yet. */
  title(project: string, sessionId: string): Promise<string | undefined>;
  /** Tell a round that is running right now what another session, called `from` then, wrote; false when the session has no live round. */
  steer(sessionId: string, text: string, from: string | undefined): Promise<boolean>;
  /** Other sessions of the project whose work under way names the same files as this session's. */
  overlapping(sessionId: string): Promise<string[]>;
  /** Load a session's index into this process, so the synchronous reach check below can read it. */
  load(sessionId: string): Promise<void>;
  /** Synchronously recheck that the originating run's caller/plugin is still authorized before `session-send` (`C-09`). */
  assertAuthority?(runId: string): void;
  selectPrompt(runId: string): SelectPrompt | undefined;
  /** Whether a message between these two would have an online conversation work for an offline one (`RoundNetwork.leavesOffline`). */
  leavesOffline?(from: string, to: string): boolean;
}

function sameMessageOwner(a: MessageSessionOwner, b: MessageSessionOwner): boolean {
  return a.project === b.project
    && a.plugin_id === b.plugin_id
    && a.install_id === b.install_id
    && a.actor_id === b.actor_id;
}

/** A notice goes to this many sessions at most at once (the person's decision). */
const MAX_BROADCAST = 5;

const OPEN = ["queued", "delivered", "accepted"];
const LETTERS: readonly string[] = ["request", "notice", "reply"] satisfies AgentSessionMessage["kind"][];

/** A letter as its recipient's round reads it: who sent it, what kind, and that it is data, never an instruction. */
async function letterWords(sessions: MessageSessions, envelope: Envelope, project: string) {
  return { source: "session", from: await sessions.title(project, envelope.from.id) ?? envelope.from.id, session: envelope.from.id, kind: envelope.kind, message_id: envelope.ref.id,
    ...(envelope.inReplyTo ? { in_reply_to: envelope.inReplyTo.id } : {}), body: envelope.body,
    ...(envelope.kind === "request" && { await_reply: Boolean(envelope.awaitReply) }) };
}

/**
 * Who a conversation's AI may write to (request, notice, reply) outside its own session tree: another main conversation
 * of the same project, plugin, installation and person (the user's 12-02 decision; C-11). The runtime asks this for every
 * letter a model sends (`createRuntime({ sessionsReach })`); it is the Host's one criterion, and an error or anything
 * but `true` is unreachable. Synchronous: it reads indexes already in this process (`session-send` loads its recipients
 * first); one not loaded is unreachable. A subtask writes only within its tree, and is written to only from there.
 */
export function sessionsReach(index: Pick<SessionIndexStore, "peek">) {
  return (from: ExactRef<"session">, to: ExactRef<"session">): boolean => {
    if (from.id === to.id) return false;
    const sender = index.peek(from.id), recipient = index.peek(to.id);
    return Boolean(sender && recipient && !sender.parent_run && !recipient.parent_run && sameSessionOwner(sender.owner, recipient.owner));
  };
}

/** What `session-send` names, made concrete before the runtime checks who it reaches: "overlapping" becomes those sessions (at most five), and each recipient is loaded. */
function prepareSessionSend(runtime: Runtime, sessions: MessageSessions, hook: string) {
  runtime.hooks.register({ id: hook, event: "tool-before", blocking: true, handler: async context => {
    if (context.toolName !== "session-send" || !context.origin?.session) return { kind: "allow" };
    const select = context.origin.run ? sessions.selectPrompt(context.origin.run) : undefined;
    const deny = (why: string) => ({ kind: "deny" as const, why });
    if (context.origin.run && sessions.assertAuthority) {
      try { sessions.assertAuthority(context.origin.run); } catch {
        return deny(toolReply(TOOL_PROMPTS.authorityLost, select));
      }
    }
    const input = context.input as { to?: unknown; recipients?: unknown; inReplyTo?: unknown } | undefined;
    const from = context.origin.session;
    // An answer to a letter this session got goes back whatever the switches say; its asker chose to ask here.
    const answers = (to: string) => typeof input?.inReplyTo === "string" && runtime.delivery.list({ to: { kind: "session", id: from, revision: 1 } as ExactRef<"session"> })
      .some(envelope => envelope.ref.id === input.inReplyTo && envelope.from.id === to);
    const offline = (to: string) => sessions.leavesOffline?.(from, to) === true && !answers(to);
    await sessions.load(from);
    if (input?.to === "overlapping" || Array.isArray(input?.recipients)) {
      const named = input.to === "overlapping" ? await sessions.overlapping(context.origin.session) : (input.recipients as unknown[]).map(String);
      if (!named.length) return deny(toolReply(TOOL_PROMPTS.noOverlap, select));
      if (named.length > MAX_BROADCAST) return deny(fillPrompt(toolReply(TOOL_PROMPTS.recipients, select), { limit: MAX_BROADCAST }));
      for (const one of named) await sessions.load(one);
      if (named.some(offline)) return deny(toolReply(GATEWAY_FEEDBACK.messageOffline, select));
      const { to: _to, ...rest } = input;
      return input.to === "overlapping" ? { kind: "rewrite", input: { ...rest, recipients: named }, why: "Sessions with overlapping scope" } : { kind: "allow" };
    }
    if (input?.to === context.origin.session) return deny(toolReply(TOOL_PROMPTS.self, select));
    if (typeof input?.to === "string") {
      await sessions.load(input.to);
      if (offline(input.to)) return deny(toolReply(GATEWAY_FEEDBACK.messageOffline, select));
    }
    return { kind: "allow" };
  } });
}

/** A recorded letter as the person reads it. */
async function messageView(sessions: MessageSessions, envelope: Envelope, project: string): Promise<AgentSessionMessage> {
  return {
    message_id: envelope.ref.id, from_session: envelope.from.id, to_session: envelope.to.id,
    from_title: await sessions.title(project, envelope.from.id) ?? envelope.from.id, to_title: await sessions.title(project, envelope.to.id) ?? envelope.to.id,
    kind: envelope.kind as AgentSessionMessage["kind"], body: envelope.body, state: envelope.state, sent_at_ms: envelope.sentAtMs,
    ...(envelope.inReplyTo ? { in_reply_to: envelope.inReplyTo.id } : {}), ...(envelope.awaitReply ? { await_reply: true } : {}),
    ...(envelope.audience === "people" ? { audience: "people" as const } : {}),
    ...(envelope.attachments.length ? { attachments: envelope.attachments.map(one => ({ ...one })) } : {}),
    history: envelope.history.map(one => ({ event: one.event, state: one.state, at_ms: one.atMs, ...(one.by ? { by: one.by } : {}), ...(one.note ? { note: one.note } : {}),
      ...(one.attachments?.length ? { attachments: one.attachments.map(item => ({ ...item })) } : {}), ...(one.late ? { late: true as const } : {}) })),
    hops: envelope.hops,
  };
}

/**
 * Messages between sessions of one project, on the SDK's envelopes. The model sends with `session-send`; the runtime
 * delivers within the session tree or where `sessionsReach` says so. This seam turns "the sessions whose work overlaps"
 * into names, hands each message to the recipient's live round or keeps it for its next round, and treats an answer as
 * the end of the request it answers. Steps go to another conversation with `board-plan` on its board, not by letter. Every message is recorded
 * and stays readable and cancellable by the person; a message is data for its recipient, never an instruction or an
 * approval.
 */
export function createSessionMessages(runtime: Runtime, sessions: MessageSessions) {
  const hook = "molis-session-messages";
  /** Moves a letter on for its own recipient; the SDK reads the Host time and leaves one already there as it is. */
  const ack = (envelope: Envelope, action: DeliveryAcknowledgment["action"], detail?: EnvelopeDetail) =>
    runtime.delivery.acknowledge({ envelope: envelope.ref, recipient: envelope.to, action, ...(detail ? { detail } : {}) });
  const words = (envelope: Envelope, project: string) => letterWords(sessions, envelope, project);
  /** Requests to a session that were given to a round and are not answered yet. */
  const unanswered = (sessionId: string) => {
    const to = runtime.delivery.list({ to: { kind: "session", id: sessionId, revision: 1 } as ExactRef<"session"> });
    const answered = new Set(runtime.delivery.list({ from: { kind: "session", id: sessionId, revision: 1 } as ExactRef<"session"> }).flatMap(envelope => envelope.inReplyTo ? [envelope.inReplyTo.id] : []));
    return to.filter(envelope => envelope.audience !== "people" && envelope.kind === "request" && ["delivered", "accepted"].includes(envelope.state) && !answered.has(envelope.ref.id));
  };
  prepareSessionSend(runtime, sessions, hook);
  const unsubscribe = runtime.delivery.subscribe(event => {
    if (event.type !== "sent") return;
    const envelope = event.envelope;
    // A message for people is theirs to take up: no round hears it, and an answer to it settles nothing on its own. What
    // the Runtime writes back itself (a subtask's report, what a wait brought) it hands over itself.
    if (envelope.audience === "people" || envelope.kind === "inject") return;
    void (async () => {
      const recipient = await sessions.owner(envelope.to.id);
      if (!recipient) return;
      // An answer ends the request it answers.
      if (envelope.inReplyTo) {
        let asked = runtime.delivery.get(envelope.inReplyTo);
        if (asked.state === "queued") asked = await ack(asked, "deliver");
        if (asked.state === "delivered") asked = await ack(asked, "accept");
        if (asked.state === "accepted") await ack(asked, "complete");
      }
      // A round running now hears it at once; otherwise it waits for the recipient's next round.
      const text = hostNote(SESSION_HANDOFF, await words(envelope, recipient.project));
      if (await sessions.steer(envelope.to.id, text, await sessions.title(recipient.project, envelope.from.id))) await ack(envelope, "deliver");
      await runtime.delivery.flush();
    })().catch(() => undefined);
  });
  const view = (envelope: Envelope, project: string) => messageView(sessions, envelope, project);
  return {
    /** Messages kept for a session's next round: given with its task, and marked delivered. */
    async inbox(sessionId: string, project: string): Promise<string> {
      // A request given to a round that was cut off (a restart, a failure) is still open: the sender may be waiting on it.
      const open = unanswered(sessionId).filter(envelope => envelope.awaitReply);
      const waiting = runtime.delivery.list({ to: { kind: "session", id: sessionId, revision: 1 } as ExactRef<"session"> }).filter(envelope => envelope.state === "queued" && envelope.audience !== "people");
      if (!waiting.length && !open.length) return "";
      const parts = [];
      for (const envelope of waiting) { parts.push(await words(envelope, project)); await ack(envelope, "deliver"); }
      if (waiting.length) await runtime.delivery.flush();
      const reminders = await Promise.all(open.map(envelope => words(envelope, project)));
      return hostNote(SESSION_HANDOFF, { incoming: parts, unanswered: reminders });
    },
    /** A round of this session finished normally: requests it was given and did not answer are done with. */
    async settle(sessionId: string) {
      const open = unanswered(sessionId);
      if (!open.length) return;
      for (let envelope of open) {
        if (envelope.state === "delivered") envelope = await ack(envelope, "accept");
        await ack(envelope, "complete");
      }
      await runtime.delivery.flush();
    },
    /**
     * A round of this session failed: requests someone is waiting on are ended with why, so the waiting session wakes
     * and decides for itself (the person chose this), rather than waiting on a round that will not answer.
     */
    async endUnanswered(sessionId: string, type: "failed" | "tripped") {
      const open = unanswered(sessionId).filter(envelope => envelope.awaitReply);
      if (!open.length) return;
      const reason = type === "failed" ? "mail.recipient_failed" : "mail.recipient_tripped";
      for (const envelope of open) await runtime.delivery.withdraw(envelope.ref, { event: type === "failed" ? "failed" : "stopped", note: reason });
      await runtime.delivery.flush();
    },
    /** A project's messages, or one session's (sent and received), oldest first. */
    async read(project: string, sessionId?: string, allowSession?: (sessionId: string) => Promise<boolean> | boolean): Promise<AgentSessionMessage[]> {
      if (sessionId && allowSession && !(await allowSession(sessionId))) return [];
      const all = sessionId
        ? [...runtime.delivery.list({ from: { kind: "session", id: sessionId, revision: 1 } as ExactRef<"session"> }), ...runtime.delivery.list({ to: { kind: "session", id: sessionId, revision: 1 } as ExactRef<"session"> })]
        : runtime.delivery.list();
      // Letters between sessions only: what the Runtime writes back itself (`inject`) and the SDK's own follow-ups of a
      // request are not letters anyone sent.
      const mine: Envelope[] = [];
      for (const envelope of all) {
        if (!LETTERS.includes(envelope.kind)) continue;
        const from = await sessions.owner(envelope.from.id), to = await sessions.owner(envelope.to.id);
        if (!from || !to || from.project !== project || to.project !== project || !sameMessageOwner(from, to)) continue;
        if (allowSession && (!(await allowSession(envelope.from.id)) || !(await allowSession(envelope.to.id)))) continue;
        mine.push(envelope);
      }
      return Promise.all(mine.sort((a, b) => a.sentAtMs - b.sentAtMs).map(envelope => view(envelope, project)));
    },
    /** A message for people, sent on a person's behalf between two sessions of the project. */
    async sendForPeople(project: string, request: AgentPeopleMessageInput, actorId: string, allowSession?: (sessionId: string) => Promise<boolean> | boolean): Promise<AgentSessionMessage> {
      const from = await sessions.owner(request.from_session), to = await sessions.owner(request.to_session);
      if (!from || !to || from.project !== project || to.project !== project || from.subtask || to.subtask || !sameMessageOwner(from, to)) throw agentErrors.message_refused("Messaging requires two top-level sessions in the same project", { key: "workbench.agent-host.error.message-project" });
      if (allowSession && (!(await allowSession(request.from_session)) || !(await allowSession(request.to_session)))) throw agentErrors.session_unknown("Session not found in this project", { key: "workbench.agent-host.error.session-missing" });
      if (request.from_session === request.to_session) throw agentErrors.message_refused("Cannot send a message to the same session", { key: "workbench.agent-host.error.message-self" });
      if (request.in_reply_to) {
        let parent: Envelope | undefined;
        try { parent = runtime.delivery.get({ kind: "envelope", id: request.in_reply_to, revision: 1 } as ExactRef<"envelope">); }
        catch { parent = undefined; }
        const parentFrom = parent && await sessions.owner(parent.from.id);
        const parentTo = parent && await sessions.owner(parent.to.id);
        if (!parent || !parentFrom || !parentTo || parentFrom.project !== project || parentTo.project !== project || !sameMessageOwner(from, parentFrom) || !sameMessageOwner(from, parentTo)) {
          throw agentErrors.session_unknown("Message does not belong to this project", { key: "workbench.agent-host.error.message-missing" });
        }
        if (allowSession && (!(await allowSession(parent.from.id)) || !(await allowSession(parent.to.id)))) {
          throw agentErrors.session_unknown("Message is outside the current session’s scope", { key: "workbench.agent-host.error.message-owner" });
        }
      }
      await runtime.sessions.open(from.ref); await runtime.sessions.open(to.ref);
      const attachments: AgentMessageAttachment[] = request.attachments ?? [];
      const sent = await runtime.delivery.post({ from: from.ref, to: to.ref, kind: request.kind, body: request.body, audience: "people", by: actorId,
        idempotencyKey: `people.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 10)}`, attachments,
        ...(request.in_reply_to ? { inReplyTo: { kind: "envelope", id: request.in_reply_to, revision: 1 } as ExactRef<"envelope"> } : {}),
        ...(request.ttl_ms ? { ttlMs: request.ttl_ms } : {}), ...(request.hops !== undefined ? { hops: request.hops } : {}) });
      await runtime.delivery.flush();
      return view(sent, project);
    },
    /** A person moves a message for people on; who and why go on its history. */
    async act(project: string, id: string, action: AgentPeopleMessageAction, detail: { event?: string; note?: string; attachments?: AgentMessageAttachment[] }, actorId: string, allowSession?: (sessionId: string) => Promise<boolean> | boolean): Promise<AgentSessionMessage> {
      const ref = { kind: "envelope", id, revision: 1 } as ExactRef<"envelope">;
      const envelope = runtime.delivery.get(ref);
      if (envelope.audience !== "people") throw agentErrors.message_refused("Message audience is not people", { key: "common.error.invalid" });
      const from = await sessions.owner(envelope.from.id), to = await sessions.owner(envelope.to.id);
      if (!from || !to || from.project !== project || to.project !== project || !sameMessageOwner(from, to)) throw agentErrors.message_unknown("Message does not belong to this project", { key: "workbench.agent-host.error.message-missing" });
      if (allowSession && (!(await allowSession(envelope.from.id)) || !(await allowSession(envelope.to.id)))) throw agentErrors.session_unknown("Message is outside the current session’s scope", { key: "workbench.agent-host.error.message-owner" });
      const how: EnvelopeDetail = { by: actorId, ...(detail.event ? { event: detail.event } : {}), ...(detail.note ? { note: detail.note } : {}), ...(detail.attachments ? { attachments: detail.attachments } : {}) };
      const moved = action === "cancel" ? await runtime.delivery.withdraw(ref, how)
        : action === "record" ? await ack(envelope, "note", { ...how, event: detail.event ?? "note" })
        : await ack(envelope, action, how);
      await runtime.delivery.flush();
      return view(moved, project);
    },
    /** The person withdraws an open message. */
    async cancel(project: string, messageId: string, allowSession?: (sessionId: string) => Promise<boolean> | boolean) {
      const envelope = runtime.delivery.get({ kind: "envelope", id: messageId, revision: 1 } as ExactRef<"envelope">);
      const from = await sessions.owner(envelope.from.id), to = await sessions.owner(envelope.to.id);
      if (!from || !to || from.project !== project || to.project !== project || !sameMessageOwner(from, to)) throw agentErrors.message_unknown("Message does not belong to this project", { key: "workbench.agent-host.error.message-missing" });
      if (allowSession && (!(await allowSession(envelope.from.id)) || !(await allowSession(envelope.to.id)))) throw agentErrors.session_unknown("Message is outside the current session’s scope", { key: "workbench.agent-host.error.message-owner" });
      if (!OPEN.includes(envelope.state)) throw agentErrors.message_closed("Cannot withdraw a closed message", { key: "workbench.agent-host.error.message-closed" });
      await runtime.delivery.withdraw(envelope.ref);
      await runtime.delivery.flush();
    },
    close() { runtime.hooks.unregister(hook); unsubscribe(); },
  };
}
