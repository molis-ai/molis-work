import { randomUUID } from "node:crypto";
import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionReviewControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID, type AssistantTerminal } from "@molis-ai/molis-work-contracts/services/assistant";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { hostLog, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { resolveLoginShell } from "@molis-ai/molis-work-service-runtime-host";
import { closeTerminal, folderInside, openTerminal, projectTerminalFolder, terminalHost, terminalPanelId } from "../terminal-launch.js";
import { terminalText } from "../terminal-text.js";
import { assistantErrors } from "./assistant-errors.js";
import type { ReadMaterial } from "./assistant-external-sessions.js";
import { workPartition } from "./assistant-service-shared.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";

/** What the model is told instead of the terminal while the person keeps it. */
const KEPT = "The person's terminal in this conversation has new output, but they have chosen not to let you see it. If they ask about it, say so plainly and suggest that they let you look or paste the part that matters.";
const REDACTED = /\[REDACTED(?: TOKEN| PRIVATE KEY)?\]/gu;
const count = (text: string) => text.match(REDACTED)?.length ?? 0;

/** What the person's message takes along of their terminal, and `taken`: called once the message was accepted, so the next one starts after it. */
export interface TerminalReading { readonly material: ReadMaterial; taken(): void }

/**
 * The person's own terminal in a conversation (decision 111): one login shell per conversation, in its project's default folder. The person
 * types in it; the Assistant never does. It is read only here, when the person sends a message in that conversation, only what is new since
 * the last message, with known secrets out, and never while the person keeps it from the Assistant (`terminal_hidden`).
 */
export class AssistantTerminals {
  /** How far each running terminal was read: a terminal started again counts from its own beginning. */
  readonly #read = new Map<string, { readonly run: symbol; readonly written: number }>();
  readonly #running = new Map<string, { readonly panelId: string; readonly projectId: string }>();
  readonly #leave: () => void;

  constructor(private readonly home: string, private readonly store: AssistantStore, private readonly actorId: string) {
    this.#leave = store.onChange((workId, reason) => {
      if (!this.#running.has(workId)) return;
      if (reason !== "removed" && !store.get(actorId, workId).archived) return;
      // A conversation put away or removed takes its terminal with it: nothing keeps running where the person no longer sees it.
      this.#end(workId);
    });
  }

  close(): void { this.#leave(); }

  /** The terminal as the page shows it; undefined while none runs. */
  view(work: Pick<StoredWork, "work_id" | "scope">): AssistantTerminal | undefined {
    const panel_id = this.#panel(work);
    return this.#host()?.alive(panel_id) ? { panel_id } : undefined;
  }

  /** Starts it, or finds it running. Another shell than last time is no conflict: a terminal that is not running keeps nothing. */
  async open(workId: string, control: AgentActionReviewControl): Promise<void> {
    const work = this.store.get(this.actorId, workId), projectId = workPartition(work);
    const check = () => {
      control.assertCurrent();
      if (this.store.get(this.actorId, workId).archived) throw assistantErrors.state("Work archived", { key: "workbench.assistant.error.work-closed" });
    };
    check();
    const shown = this.view(work);
    if (shown) { this.#watch(work, shown.panel_id); return; }
    await control.beforeEffect();
    await this.#forget(workId, projectId, check);
    const owner = this.#owner(work);
    const { panelId } = await openTerminal({ home: this.home, owner, key: workId, subject: null, title: readWorkbenchText("workbench.assistant-terminal.title"),
      program: { command: resolveLoginShell(), args: ["-l"] }, check,
      directory: async () => folderInside(await projectTerminalFolder(this.home, projectId, undefined, check), undefined, check) });
    this.#watch(work, panelId);
    this.store.workChanged(workId);
  }

  /** Ends it, unless something still runs in it and the person has not said to stop that: then it is left as it is, and the page asks. */
  async end(workId: string, stop: boolean, control: AgentActionReviewControl): Promise<void> {
    const work = this.store.get(this.actorId, workId);
    if (!stop && this.#busy(this.#panel(work))) return;
    await control.beforeEffect(); control.assertCurrent();
    this.#running.delete(workId); this.#read.delete(workId);
    this.#host()?.kill(this.#panel(work));
    await this.#forget(workId, workPartition(work), () => control.assertCurrent());
    this.store.workChanged(workId);
  }

  /** Whether the Assistant may read it: the person's switch, kept with the conversation. */
  see(workId: string, on: unknown): void {
    if (typeof on !== "boolean") throw assistantErrors.invalid("Invalid terminal switch", { key: "common.error.invalid" });
    this.store.update(this.actorId, workId, null, { terminal_hidden: on ? undefined : true }, false);
  }

  /** What the person's message brings of it; null when there is nothing new, nothing running, or it is kept from the Assistant. */
  async reading(workId: string): Promise<TerminalReading | null> {
    const work = this.store.get(this.actorId, workId);
    if (work.executor.kind !== "assistant" || work.reply_target) return null;
    const transcript = this.#host()?.transcript(this.#panel(work));
    if (!transcript) return null;
    const last = this.#read.get(workId), seen = last?.run === transcript.run ? last.written : 0;
    if (transcript.written === seen) return null;
    if (work.terminal_hidden) return { taken: () => {}, material: this.#material({ lines: 0, hidden: true }, KEPT, false) };
    const { lines, clipped } = await terminalText(transcript, seen);
    // One line is only the prompt waiting: the person has done nothing there since.
    if (lines.filter(line => line.trim()).length < 2) return null;
    const printed = lines.join("\n"), text = redactSecrets(printed), secrets = count(text) - count(printed);
    return { taken: () => { this.#read.set(workId, { run: transcript.run, written: transcript.written }); },
      material: this.#material({ lines: lines.length, ...(secrets > 0 ? { secrets } : {}) }, text, clipped) };
  }

  #material(terminal: NonNullable<ReadMaterial["terminal"]>, text: string, excerpt: boolean): ReadMaterial {
    return { material_id: `terminal-${randomUUID()}`, kind: "text", title: "Terminal", explicit: false, text, terminal, reading: { source: "terminal", excerpt } };
  }

  /** Something other than the shell itself holds the terminal. */
  #busy(panelId: string): boolean {
    const program = this.#host()?.foreground(panelId);
    return Boolean(program) && path.basename(program!).replace(/^-/u, "") !== path.basename(resolveLoginShell());
  }

  #watch(work: Pick<StoredWork, "work_id" | "scope">, panelId: string): void {
    const workId = work.work_id;
    if (this.#running.has(workId)) return;
    this.#running.set(workId, { panelId, projectId: workPartition(work) });
    this.#host()?.whenGone(panelId, () => {
      if (!this.#running.delete(workId)) return;
      this.#read.delete(workId);
      this.store.workChanged(workId);
    });
  }

  #owner(work: Pick<StoredWork, "scope">) { return { install_id: ASSISTANT_PLUGIN_ID, project_id: workPartition(work), actor_id: this.actorId }; }
  #panel(work: Pick<StoredWork, "work_id" | "scope">) { return terminalPanelId(this.#owner(work), work.work_id); }
  /** A Home nobody serves over the web has no terminal host. */
  #host() { try { return terminalHost(this.home).host; } catch (error) { if (error instanceof ActionError) return undefined; throw error; } }

  #end(workId: string): void {
    const running = this.#running.get(workId);
    if (!running) return;
    this.#running.delete(workId); this.#read.delete(workId);
    this.#host()?.kill(running.panelId);
    // The person may bring the conversation back and start another meanwhile: that one's record stays.
    const check = () => { if (this.#running.has(workId)) throw new ActionError("actions.missing", "Terminal started again", { text_key: "workbench.plugin-terminal.error.not-found" }); };
    void this.#forget(workId, running.projectId, check).catch(error => hostLog.warn("assistant", "terminal_record_kept", error));
  }

  /** The record of a terminal that is not running is only its last program: gone before the next one starts. */
  async #forget(workId: string, projectId: string, check: () => void): Promise<void> {
    await closeTerminal(this.home, { install_id: ASSISTANT_PLUGIN_ID, project_id: projectId, actor_id: this.actorId }, workId, check).catch((error: unknown) => {
      if (!(error instanceof ActionError && error.code === "actions.missing")) throw error;
    });
  }
}
