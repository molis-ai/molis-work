import { externalTool, type ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { randomUUID } from "node:crypto";
import {
  EXTERNAL_SESSION_HISTORY_MAX,
  sessionsErrors as errors,
  type ExternalSessionEntry,
  type ExternalSessionHandoffBeginInput,
  type ExternalSessionHandoffDraft,
  type ExternalSessionHandoffPrepareInput,
  type ExternalSessionHandoffReadInput,
  type ExternalSessionHandoffReadOutput,
  type ExternalSessionHandoffReceiver,
  type ExternalSessionHandoffRefInput,
  type ExternalSessionHandoffRetryInput,
  type ExternalSessionHandoffSettleInput,
  type ExternalSessionHandoffView,
  type ExternalSessionHistoryInput,
  type ExternalSessionHistoryOutput,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { redactSecrets, createKeyedQueue } from "@molis-ai/molis-work-plugin-sdk";
import type { SessionControl } from "./control.js";
import type { SessionsPorts } from "./ports.js";
import { assertPersonalCaller, nowIso, titleLine, type SessionsCaller } from "./runtime-view.js";
import type { SessionsStore, StoredExternalSessionRow } from "./store.js";

type ReadHistory = (input: ExternalSessionHistoryInput, caller: SessionsCaller) => Promise<ExternalSessionHistoryOutput>;

/**
 * The person hands a session's work to someone else (specs/sessions-rebuild/control-design.md §2). The choice is kept first and every step
 * after it is kept as it happens, so a closed page or a restarted Host goes on from what is true and repeats nothing: a session is
 * stopped once, a receiver is started once. Whoever receives answers for its own work; here is only whether it took it.
 */
export class SessionHandoffs {
  private readonly turns = createKeyedQueue();

  constructor(private readonly store: SessionsStore, private readonly ports: SessionsPorts, private readonly control: SessionControl, private readonly history: ReadHistory) {
    control.onEnded(sessionKey => { void this.inTurn(sessionKey, () => this.stopped(sessionKey)).catch(() => { /* the handoff says itself that nobody took it, or the store is closed */ }); });
    for (const handoff of store.handoffs()) {
      // The last Host stopped in between. With a session made, that one has the work (its message is checked there); without one, nothing was sent.
      if (handoff.stage === "joining") this.save(handoff, handoff.target ? { stage: "taken" } : { stage: "failed", request_id: randomUUID() });
      // Whether the original stopped is not known any more: nobody has the work, and the person says how it goes on, seeing what the original does now.
      else if (handoff.stage === "stopping") this.save(handoff, { stage: "failed", original: "stopped", request_id: randomUUID() });
    }
  }

  /** Two windows, or a stop and a press, act on one session one after the other, so a handoff starts its receiver once. */
  private inTurn<T>(sessionKey: string, work: () => Promise<T>): Promise<T> { return this.turns.run(sessionKey, work); }

  async read(input: ExternalSessionHandoffReadInput, caller: SessionsCaller): Promise<ExternalSessionHandoffReadOutput> {
    const { session } = await this.control.checked(input.session_key, caller);
    return { handoff: this.store.latestHandoff(input.session_key), tools: await this.control.otherTools(session) };
  }

  async prepare(input: ExternalSessionHandoffPrepareInput, caller: SessionsCaller): Promise<ExternalSessionHandoffDraft> {
    assertPersonalCaller(caller);
    const pick = this.ports.handoff?.().prepare;
    if (!pick) throw errors.handoff_unprepared("No text model is available", { key: "common.error.model-required" });
    const entries: ExternalSessionEntry[] = [];
    for await (const page of this.pages(input.session_key, caller)) entries.push(...page.filter(entry => entry.role === "you" || entry.role === "tool"));
    const draft = await pick(entries.map(entry => ({ who: entry.role === "you" ? "person" as const : "tool" as const, text: redactSecrets(entry.text) })), caller.signal ?? AbortSignal.any([]), async () => {
      // The person may have taken the tool out of reach while its record was read (S-sessions-recheck-before-return).
      await this.control.checked(input.session_key, caller);
      await caller.beforeEffect?.();
    });
    return { task: draft.task, items: draft.items.flatMap(({ text, entry }) => text.trim() && entries[entry] ? [{ text, position: entries[entry].position }] : []) };
  }

  async begin(input: ExternalSessionHandoffBeginInput, caller: SessionsCaller): Promise<ExternalSessionHandoffView> {
    assertPersonalCaller(caller);
    const seen = this.store.latestHandoff(input.session_key)?.handoff_id;
    return this.inTurn(input.session_key, () => this.begun(input, seen, caller));
  }

  /** `seen`: the handoff there was when the person pressed. Another one since, from a second window, is a choice this press knew nothing of. */
  private async begun(input: ExternalSessionHandoffBeginInput, seen: string | undefined, caller: SessionsCaller): Promise<ExternalSessionHandoffView> {
    const { session, tool } = await this.control.checked(input.session_key, caller);
    const known = this.store.handoff(input.handoff_id);
    if (known) return known;
    const latest = this.store.latestHandoff(input.session_key), live = this.control.isLive(input.session_key);
    if (latest?.handoff_id !== seen || latest && ["stopping", "joining"].includes(latest.stage)) throw changed();
    if (input.original === "stop" && !live || input.original === "stopped" && live) throw changed();
    const to = input.to.kind === "tool" ? externalTool(input.to.entry_id) : null;
    if (input.to.kind === "tool" && (!to || to.id === tool.id || !(await this.control.otherTools(session)).some(one => one.entry_id === to.id))) {
      throw errors.source_unsupported("This tool cannot take the work", { key: "workbench.sessions.error.control-unsupported" });
    }
    await caller.beforeEffect?.();
    const message = to ? await this.compose(input, caller) : null;
    try { caller.assert_authority_current?.(); } catch (error) { if (message && input.whole) await this.ports.handoff?.().discardConversation(input.handoff_id); throw error; }
    const handoff: ExternalSessionHandoffView = {
      handoff_id: input.handoff_id, session_key: input.session_key, project_id: input.project_id ?? null, to: input.to, original: input.original, task: input.task,
      carried: input.carried, whole: input.whole, message, stage: input.original === "stop" ? "stopping" : "ready", request_id: input.handoff_id, target: null, failure: null, created_at: nowIso(this.ports),
    };
    this.store.saveHandoff(handoff);
    if (input.original === "stop") {
      // It may have ended by itself while the choice was being kept; then it has stopped.
      if (this.control.isLive(input.session_key)) await this.control.stop({ session_key: input.session_key }, caller);
      else await this.stopped(input.session_key);
    } else await this.go(handoff);
    return this.store.handoff(input.handoff_id)!;
  }

  /**
   * What the Assistant starts with, for the one start this handoff waits for; any other start of it is refused. `work_id`: the work it became, which asks
   * once more for the plugin the person chose, as that is given its part; the start may not be settled yet by then.
   */
  async brief(input: { handoff_id: string; request_id: string; to: ExternalSessionHandoffReceiver; work_id?: string }, caller: SessionsCaller): Promise<{ session_key: string; project_id: string | null; title: string; carried: string[]; conversation: string | null }> {
    const handoff = this.of(input, caller), { to } = handoff;
    const taken = handoff.stage === "taken" && input.work_id !== undefined && handoff.target?.id === input.work_id;
    if (handoff.stage !== "ready" && !taken || handoff.request_id !== input.request_id || to.kind === "tool" || to.kind !== input.to.kind || to.kind === "plugin" && to.plugin_id !== (input.to as { plugin_id?: string }).plugin_id) throw changed();
    const { session, tool } = await this.control.checked(handoff.session_key, caller);
    let conversation = handoff.whole ? "" : null;
    if (handoff.whole) for await (const page of this.conversation(handoff.session_key, caller)) conversation += `${page}\n`;
    return { session_key: handoff.session_key, project_id: handoff.project_id, title: redactSecrets(titleLine(session.title) ?? tool.display_name), carried: handoff.carried.map(redactSecrets), conversation };
  }

  async settle(input: ExternalSessionHandoffSettleInput, caller: SessionsCaller): Promise<ExternalSessionHandoffView> {
    const handoff = this.of(input, caller);
    if (handoff.to.kind === "tool" || handoff.request_id !== input.request_id) throw changed();
    if (handoff.stage === "ready") {
      // A refused start never ran, so the next try is a new request; an accepted one is this request for good.
      this.save(handoff, input.work_id === null ? { stage: "failed", request_id: randomUUID() } : { stage: "taken", target: { kind: "work", id: input.work_id } });
    }
    return this.store.handoff(input.handoff_id)!;
  }

  async retry(input: ExternalSessionHandoffRetryInput, caller: SessionsCaller): Promise<ExternalSessionHandoffView> {
    return this.inTurn(this.of(input, caller).session_key, () => this.retried(input, caller));
  }

  private async retried(input: ExternalSessionHandoffRetryInput, caller: SessionsCaller): Promise<ExternalSessionHandoffView> {
    const handoff = this.of(input, caller);
    const parallel = input.parallel_in !== undefined;
    if (handoff.stage !== (parallel ? "stopping" : "failed")) throw changed();
    const { session } = await this.control.checked(handoff.session_key, caller);
    const original = parallel ? "parallel" : handoff.original;
    if (parallel && (input.parallel_in !== handoff.project_id || this.control.glance(session) !== "stuck")) throw changed();
    // It was handed over as stopped; it may have been taken up again since.
    if (original !== "parallel" && await this.control.isOpen(handoff.session_key, caller)) throw errors.open_elsewhere("The original session is running", { key: "workbench.sessions.error.handoff-original-open" });
    await caller.beforeEffect?.();
    const files = !parallel && written(handoff) ? this.ports.handoff?.() : undefined;
    if (files) {
      // Written again where the message says it is: the scope may have been closed in between, and the conversation gone on.
      await files.discardConversation(handoff.handoff_id);
      await files.writeConversation(handoff.handoff_id, this.conversation(handoff.session_key, caller));
    }
    try {
      const current = await this.control.checked(handoff.session_key, caller);
      if (parallel && (this.control.glance(current.session) !== "stuck" || this.store.latestHandoff(handoff.session_key)?.handoff_id !== handoff.handoff_id)) throw changed();
      caller.assert_authority_current?.();
    } catch (error) {
      if (files) await files.discardConversation(handoff.handoff_id);
      throw error;
    }
    await this.go(this.save(handoff, { stage: "ready", original, failure: null }));
    return this.store.handoff(input.handoff_id)!;
  }

  async cancel(input: ExternalSessionHandoffRefInput, caller: SessionsCaller): Promise<Record<string, never>> {
    const handoff = this.of(input, caller);
    if (handoff.stage === "joining" || handoff.stage === "taken") throw changed();
    this.store.removeHandoff(handoff.handoff_id);
    this.discard(handoff);
    return {};
  }

  /** The original has stopped, so what was waiting for that goes on. */
  private async stopped(sessionKey: string): Promise<void> {
    const handoff = this.store.latestHandoff(sessionKey);
    if (handoff?.stage === "stopping") await this.go(this.save(handoff, { stage: "ready" }));
  }

  private async go(handoff: ExternalSessionHandoffView): Promise<void> {
    const { to, message } = handoff;
    if (to.kind !== "tool") return;
    const tool = externalTool(to.entry_id)!;
    if (!this.control.startsNew(tool.id)) { this.save(handoff, { stage: "copied" }); return; }
    let joining = this.save(handoff, { stage: "joining" });
    const failed = (failure: ExternalSessionHandoffView["failure"]) => { this.save(joining, { stage: "failed", request_id: randomUUID(), failure, target: null }); };
    const taken = await this.control.create({ from: handoff.session_key, entry_id: tool.id as ExternalToolId, message_id: handoff.request_id, text: message!, title: handoff.task,
      made: id => { joining = this.save(joining, { target: { kind: "session", id } }); } })
      .catch(error => { failed(null); throw error; });
    if ("session_key" in taken) this.save(joining, { stage: "taken" });
    else failed(taken.failure);
  }

  /** What another tool is told, whole: the person's words first, then what they kept, then where the conversation is. */
  private async compose({ handoff_id, session_key, task, carried, whole, headings }: ExternalSessionHandoffBeginInput, caller: SessionsCaller): Promise<string> {
    const parts = [task];
    if (carried.length) parts.push([headings?.carried, ...carried.map(item => `- ${item}`)].filter(Boolean).join("\n"));
    if (whole) {
      const files = this.ports.handoff?.();
      if (!files) throw errors.control_unavailable("The conversation cannot be written out here", { key: "common.error.unavailable" });
      parts.push([headings?.whole, await files.writeConversation(handoff_id, this.conversation(session_key, caller))].filter(Boolean).join("\n"));
    }
    return parts.join("\n\n");
  }

  /** Whether a conversation may still lie written out for another tool. */
  get anyFile(): boolean { return this.store.handoffs().some(written); }

  /** The read scope no longer covers what was written out from it (C-09). A session that is only gone from its tool stays handed over. */
  discardUncovered(covers: (session: StoredExternalSessionRow) => boolean): void {
    for (const handoff of this.store.handoffs()) {
      const session = this.store.getSession(handoff.session_key);
      if (session && !covers(session)) this.discard(handoff);
    }
  }

  discardProject(projectId: string): void {
    for (const handoff of this.store.handoffs()) if (handoff.project_id === projectId) this.discard(handoff);
  }

  private discard(handoff: ExternalSessionHandoffView): void {
    if (written(handoff)) void this.ports.handoff?.().discardConversation(handoff.handoff_id).catch(() => { /* it is in the computer's temporary folder, which is cleaned by itself */ });
  }

  private async *conversation(sessionKey: string, caller: SessionsCaller): AsyncGenerator<string> {
    for await (const page of this.pages(sessionKey, caller)) {
      yield page.map(entry => `## ${entry.role}${entry.at ? ` · ${entry.at}` : ""}\n\n${redactSecrets(entry.text)}\n`).join("\n");
    }
  }

  /** The whole record, oldest first. */
  private async *pages(sessionKey: string, caller: SessionsCaller): AsyncGenerator<ExternalSessionEntry[]> {
    let page = await this.history({ session_key: sessionKey, limit: EXTERNAL_SESSION_HISTORY_MAX }, caller);
    const newest: ExternalSessionHistoryOutput[] = [page];
    while (page.older_cursor) newest.push(page = await this.history({ session_key: sessionKey, from: { before: page.older_cursor }, limit: EXTERNAL_SESSION_HISTORY_MAX }, caller));
    for (const one of newest.reverse()) yield one.entries;
  }

  private of(input: ExternalSessionHandoffRefInput, caller: SessionsCaller): ExternalSessionHandoffView {
    assertPersonalCaller(caller);
    const handoff = this.store.handoff(input.handoff_id);
    if (!handoff) throw changed();
    return handoff;
  }

  private save(handoff: ExternalSessionHandoffView, next: Partial<ExternalSessionHandoffView>): ExternalSessionHandoffView {
    const saved = { ...handoff, ...next };
    this.store.saveHandoff(saved);
    return saved;
  }
}

/** Another tool reads the conversation from a file of its own; the Assistant and a plugin are given it. */
const written = ({ to, whole }: ExternalSessionHandoffView) => whole && to.kind === "tool";

const changed = () => errors.control_changed("The handoff moved on since the page was read", { key: "workbench.sessions.error.control-changed" });
