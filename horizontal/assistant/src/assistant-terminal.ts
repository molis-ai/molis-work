import { randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionReviewControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID, type AssistantTerminal } from "@molis-ai/molis-work-contracts/services/assistant";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { TerminalScreen } from "./terminal-text.js";
import { assistantErrors } from "./assistant-errors.js";
import type { ReadMaterial } from "./assistant-external-sessions.js";
import { workPartition } from "./assistant-service-shared.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";

/** What the model is told instead of the terminal while the person keeps it. */
const KEPT = "The person's terminal in this conversation has new output, but they have chosen not to let you see it. If they ask about it, say so plainly and suggest that they let you look or paste the part that matters.";
/** Whose a terminal is. */
interface TerminalOwner { install_id: string; project_id: string; actor_id: string }

/** The login shells the Host runs in a project's default folder, each by whose it is and a key of theirs. */
export interface LoginTerminals {
  /** The program every one of them runs. */
  shell(): string;
  panelOf(owner: TerminalOwner, key: string): string;
  /** Starts it, or finds it running. `check` is asked after every wait and throws once the person's authority is gone. */
  open(owner: TerminalOwner, key: string, title: string, check: () => void): Promise<string>;
  /** Ends it and forgets its record; one never recorded is missing. */
  close(owner: TerminalOwner, key: string, check: () => void): Promise<unknown>;
  /** The running ones; undefined in a Home nobody serves over the web, which has none. */
  running(): {
    alive(panelId: string): boolean;
    busy(panelId: string, shell: string): Promise<boolean>;
    kill(panelId: string): void;
    follow(panelId: string, make: (cols: number, rows: number) => TerminalScreen): { readonly follower: TerminalScreen; stop(): void } | null;
    whenGone(panelId: string, listener: () => void): unknown;
  } | undefined;
}

/** What the person's message takes along of their terminal, and `taken`: called once the message was accepted, so the next one starts after it. */
export interface TerminalReading { readonly material: ReadMaterial; taken(): void }

/**
 * The person's own terminal in a conversation (decision 111): one login shell per conversation, in its project's default folder. The person
 * types in it; the Assistant never does. It is read only here, when the person sends a message in that conversation, only what is new since
 * the last message, with known secrets out, and never while the person keeps it from the Assistant (`terminal_hidden`).
 */
export class AssistantTerminals {
  /** The running terminals of these conversations, each followed as it prints. */
  readonly #running = new Map<string, { readonly panelId: string; readonly projectId: string; readonly screen: TerminalScreen; stop(): void }>();
  readonly #leave: () => void;

  constructor(private readonly terminals: LoginTerminals, private readonly store: AssistantStore, private readonly actorId: string) {
    this.#leave = store.onChange((workId, reason) => {
      if (!this.#running.has(workId)) return;
      if (reason !== "removed" && !store.get(actorId, workId).archived) return;
      // A conversation put away or removed takes its terminal with it: nothing keeps running where the person no longer sees it.
      this.#end(workId);
    });
  }

  close(): void { this.#leave(); for (const workId of [...this.#running.keys()]) this.#let(workId); }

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
    this.#watch(work, await this.terminals.open(this.#owner(work), workId, work.title, check));
    this.store.workChanged(workId);
  }

  /** Ends it, unless something still runs in it and the person has not said to stop that: then it is left as it is, and the page asks. */
  async end(workId: string, stop: boolean, control: AgentActionReviewControl): Promise<void> {
    const work = this.store.get(this.actorId, workId), asked = this.#running.get(workId);
    if (!stop && await this.#host()?.busy(this.#panel(work), this.terminals.shell())) return;
    await control.beforeEffect(); control.assertCurrent();
    // Ended and opened again meanwhile: the new one is not the one this was asked about.
    const now = this.#running.get(workId);
    if (now && now !== asked) return;
    this.#let(workId);
    this.#host()?.kill(this.#panel(work));
    await this.#forget(workId, workPartition(work), () => { control.assertCurrent(); this.#notAgain(workId); });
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
    const shown = this.view(work);
    if (shown) this.#watch(work, shown.panel_id);
    const news = await this.#running.get(workId)?.screen.read();
    // One line is only the prompt waiting: the person has done nothing there since.
    if (!news || news.lines.filter(line => line.trim()).length < 2) return null;
    if (work.terminal_hidden) return { taken: () => {}, material: this.#material({ lines: 0, hidden: true }, KEPT, false) };
    const { lines, secrets, clipped, taken } = news;
    return { taken, material: this.#material({ lines: lines.length, ...(secrets ? { secrets } : {}) }, lines.join("\n"), clipped) };
  }

  #material(terminal: NonNullable<ReadMaterial["terminal"]>, text: string, excerpt: boolean): ReadMaterial {
    return { material_id: `terminal-${randomUUID()}`, kind: "text", title: "Terminal", explicit: false, text, terminal, reading: { source: "terminal", excerpt } };
  }

  #watch(work: Pick<StoredWork, "work_id" | "scope">, panelId: string): void {
    const workId = work.work_id;
    if (this.#running.has(workId)) return;
    const host = this.#host(), followed = host?.follow(panelId, (cols, rows) => new TerminalScreen(cols, rows));
    if (!host || !followed) return;
    this.#running.set(workId, { panelId, projectId: workPartition(work), screen: followed.follower, stop: followed.stop });
    host.whenGone(panelId, () => { if (this.#let(workId)) this.store.workChanged(workId); });
  }

  /** Lets go of what is kept of a running terminal; false when none was. */
  #let(workId: string): boolean {
    const running = this.#running.get(workId);
    running?.stop(); running?.screen.dispose();
    return this.#running.delete(workId);
  }

  /** The person may start another in the same conversation meanwhile: that one, and its record, stay. */
  #notAgain(workId: string): void {
    if (this.#running.has(workId)) throw new ActionError("actions.missing", "Terminal started again", { text_key: "workbench.plugin-terminal.error.not-found" });
  }

  #owner(work: Pick<StoredWork, "scope">) { return { install_id: ASSISTANT_PLUGIN_ID, project_id: workPartition(work), actor_id: this.actorId }; }
  #panel(work: Pick<StoredWork, "work_id" | "scope">) { return this.terminals.panelOf(this.#owner(work), work.work_id); }
  #host() { return this.terminals.running(); }

  #end(workId: string): void {
    const running = this.#running.get(workId);
    if (!running) return;
    this.#let(workId);
    this.#host()?.kill(running.panelId);
    void this.#forget(workId, running.projectId, () => this.#notAgain(workId)).catch(error => hostLog.warn("assistant", "terminal_record_kept", error));
  }

  /** The record of a terminal that is not running is only its last program: gone before the next one starts. */
  async #forget(workId: string, projectId: string, check: () => void): Promise<void> {
    await this.terminals.close({ install_id: ASSISTANT_PLUGIN_ID, project_id: projectId, actor_id: this.actorId }, workId, check).catch((error: unknown) => {
      if (!(error instanceof ActionError && error.code === "actions.missing")) throw error;
    });
  }
}
