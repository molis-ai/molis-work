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
  type ExternalSessionHandoffSettleInput,
  type ExternalSessionHandoffView,
  type ExternalSessionHistoryInput,
  type ExternalSessionHistoryOutput,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import type { SessionControl } from "./control.js";
import type { SessionsPorts } from "./ports.js";
import { assertPersonalCaller, nowIso, type SessionsCaller } from "./runtime-view.js";
import type { SessionsStore } from "./store.js";

type ReadHistory = (input: ExternalSessionHistoryInput, caller: SessionsCaller) => Promise<ExternalSessionHistoryOutput>;

/**
 * The person hands a session's work to someone else (specs/sessions-rebuild/control-design.md §2). The choice is kept first and every step
 * after it is kept as it happens, so a closed page or a restarted Host goes on from what is true and repeats nothing: a session is
 * stopped once, a receiver is started once. Whoever receives answers for its own work; here is only whether it took it.
 */
export class SessionHandoffs {
  constructor(private readonly store: SessionsStore, private readonly ports: SessionsPorts, private readonly control: SessionControl, private readonly history: ReadHistory) {
    control.onEnded(sessionKey => { void this.stopped(sessionKey); });
    // The last Host stopped in between. With a session made, that one has the work (its message is checked there); without one, nothing was sent.
    for (const handoff of store.joiningHandoffs()) this.save(handoff, handoff.target ? { stage: "taken" } : { stage: "failed", request_id: randomUUID() });
  }

  async read(input: ExternalSessionHandoffReadInput, caller: SessionsCaller): Promise<ExternalSessionHandoffReadOutput> {
    const { session } = await this.control.checked(input.session_key, caller);
    const handoff = this.store.latestHandoff(input.session_key);
    // The Host that was stopping the run is gone, and the run with it.
    if (handoff?.stage === "stopping" && !this.control.isLive(input.session_key)) await this.stopped(input.session_key);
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
    const { session, tool } = await this.control.checked(input.session_key, caller);
    const known = this.store.handoff(input.handoff_id);
    if (known) return known;
    const latest = this.store.latestHandoff(input.session_key), live = this.control.isLive(input.session_key);
    if (latest && ["stopping", "joining"].includes(latest.stage)) throw changed();
    if (input.original === "stop" && !live || input.original === "stopped" && live) throw changed();
    const to = input.to.kind === "tool" ? externalTool(input.to.entry_id) : null;
    if (input.to.kind === "tool" && (!to || to.id === tool.id || !(await this.control.otherTools(session)).some(one => one.entry_id === to.id))) {
      throw errors.source_unsupported("This tool cannot take the work", { key: "workbench.sessions.error.control-unsupported" });
    }
    await caller.beforeEffect?.();
    const message = to ? await this.compose(input, caller) : null;
    caller.assert_authority_current?.();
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

  /** What the Assistant or a plugin starts with, for the one start this handoff waits for; any other start of it is refused. */
  async brief(input: { handoff_id: string; request_id: string; to: ExternalSessionHandoffReceiver }, caller: SessionsCaller): Promise<{ session_key: string; title: string; carried: string[]; conversation: string | null }> {
    const handoff = this.of(input, caller), { to } = handoff;
    if (handoff.stage !== "ready" || handoff.request_id !== input.request_id || to.kind === "tool" || to.kind !== input.to.kind || to.kind === "plugin" && to.plugin_id !== (input.to as { plugin_id?: string }).plugin_id) throw changed();
    const { session, tool } = await this.control.checked(handoff.session_key, caller);
    let conversation = handoff.whole ? "" : null;
    if (handoff.whole) for await (const page of this.conversation(handoff.session_key, caller)) conversation += `${page}\n`;
    return { session_key: handoff.session_key, title: session.title?.trim() || tool.display_name, carried: handoff.carried.map(redactSecrets), conversation };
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

  async retry(input: ExternalSessionHandoffRefInput, caller: SessionsCaller): Promise<ExternalSessionHandoffView> {
    const handoff = this.of(input, caller);
    if (handoff.stage !== "failed") throw changed();
    await caller.beforeEffect?.();
    await this.go(this.save(handoff, { stage: "ready", failure: null }));
    return this.store.handoff(input.handoff_id)!;
  }

  async cancel(input: ExternalSessionHandoffRefInput, caller: SessionsCaller): Promise<Record<string, never>> {
    const handoff = this.of(input, caller);
    if (handoff.stage === "joining" || handoff.stage === "taken") throw changed();
    this.store.removeHandoff(handoff.handoff_id);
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
    const taken = await this.control.create({ from: handoff.session_key, entry_id: tool.id as ExternalToolId, message_id: handoff.request_id, text: message!, title: handoff.task,
      made: id => { joining = this.save(joining, { target: { kind: "session", id } }); } });
    this.save(joining, "session_key" in taken ? { stage: "taken" } : { stage: "failed", request_id: randomUUID(), failure: taken.failure, target: null });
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

const changed = () => errors.control_changed("The handoff moved on since the page was read", { key: "workbench.sessions.error.control-changed" });
