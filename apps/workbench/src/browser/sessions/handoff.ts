import { objectLinkAt } from "@molis-ai/molis-work-contracts/platform/object-link";
import type { AssistantNameable, AssistantSendInput } from "@molis-ai/molis-work-contracts/services/assistant";
import type {
  ExternalSessionControlView, ExternalSessionHandoffOriginal, ExternalSessionHandoffReadOutput,
  ExternalSessionHandoffReceiver, ExternalSessionHandoffView, ExternalSessionRow,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { escapeHtml, icon, renderButton, renderStatusMark } from "@molis-ai/molis-work-plugin-sdk/ui";
import { toastFailure } from "../browser-utils.js";
import { FAILURES } from "./control.js";
import { currentProjectId, SESSIONS_SURFACE, sessionsApi } from "./detail-view.js";

const uiText = globalThis.t;
type Label = Parameters<typeof uiText>[0];

interface Options {
  readonly paneEl: HTMLElement;
  readonly detailEl: HTMLElement;
  control(): ExternalSessionControlView | null;
  refresh(): Promise<void>;
  /** Stops the session, or ends it at once, through the bar's own control, so both say the same. */
  stop(force: boolean): Promise<void>;
  resume(): Promise<void>;
  /** Scrolls the conversation to one entry and marks it; null takes the mark away. */
  showEntry(position: string | null): Promise<string>;
  openSession(sessionKey: string, title: string): void;
  mark(entryId: string, name: string): string;
  /** The bar's button says something else now. */
  changed(): void;
  readonly signal?: AbortSignal;
}

interface Destination { readonly key: string; readonly to: ExternalSessionHandoffReceiver; readonly name: string; readonly starts: boolean; readonly mark: string; readonly problem?: string }
/** `reading`: a model picks what to carry. `own`: the person writes the line themself. */
type Draft = { phase: "new" | "reading" | "ready" | "own" | "failed"; items: Array<{ text: string; position?: string }> };

interface HandoffState {
  row: ExternalSessionRow | null;
  record: ExternalSessionHandoffView | null;
  /** Whether it is known that `record` is the latest handoff, or that there is none. Until then nothing can be started. */
  known: boolean;
  unread: unknown;
  tools: ExternalSessionHandoffReadOutput["tools"];
  takers: AssistantNameable[];
  theirs: AssistantNameable[];
  draft: Draft;
  task: string;
  chosen: string;
  whole: boolean;
  shown: number | null;
  busy: boolean;
  reading: AbortController;
  sending: "" | "paused" | "busy" | "unknown" | { work_id: string | null };
  again: number;
  uncopied: boolean;
  quote: string;
  sourceRead?: { phase: "loading" | "missing" | "failed" };
  readonly dropped: Set<number>;
}

/** A sentence with a name in it. The space a Latin name takes in Chinese text is dropped beside a Chinese one (「交给助理」, 「交给 Codex」). */
const say = (key: Label, values: Record<string, string>) => uiText.text(key, values).replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, "");
const live = (view: ExternalSessionControlView | null) => view !== null && ["running", "asking", "stopping", "stuck"].includes(view.state);
const keyOf = (to: ExternalSessionHandoffReceiver) => to.kind === "assistant" ? "assistant" : to.kind === "plugin" ? `plugin:${to.plugin_id}` : `tool:${to.entry_id}`;
const button = (action: string, label: string, variant = "secondary", extra = "") => `<button class="mw-btn mw-btn--${variant} mw-btn--sm" type="button" data-handoff="${action}"${extra}>${label}</button>`;
const line = (tone: "quiet" | "progress" | "attention" | "done", key: Label, values: Record<string, string>) =>
  `<li>${renderStatusMark({ label: say(key, values), tone, plain: true, ...(tone === "progress" ? { state: "running" as const } : {}) })}</li>`;
/** Whether a handoff was started in the project this page is in. */
const here = (at: ExternalSessionHandoffView) => (at.project_id ?? "") === currentProjectId();

const pluginOf = ({ id }: AssistantNameable) => id.slice("plugin:".length);

function buildDestinations(takers: AssistantNameable[], tools: ExternalSessionHandoffReadOutput["tools"], mark: Options["mark"]): Destination[] {
  return [
    ...takers.map(one => ({ key: one.id, to: { kind: "plugin" as const, plugin_id: pluginOf(one) }, name: one.title, starts: true, mark: icon("package"), ...(one.problem ? { problem: one.problem } : {}) })),
    { key: "assistant", to: { kind: "assistant" }, name: uiText.text("workbench.sessions.handoff.assistant"), starts: true, mark: icon("assistant") },
    ...tools.map(one => ({ key: `tool:${one.entry_id}`, to: { kind: "tool" as const, entry_id: one.entry_id }, name: one.display_name, starts: one.starts, mark: mark(one.entry_id, one.display_name) })),
  ];
}

/* ── What the person decides before anything moves ── */

function renderHandoffForm(task: string): string {
  return `<div class="sessions-handoff-form"><h3>${uiText("workbench.sessions.handoff.to")}</h3><div class="sessions-handoff-to" data-handoff-slot="to"></div>
    <h3 id="sessions-handoff-next">${uiText("workbench.sessions.handoff.next")}</h3>
    <textarea class="mw-input" rows="2" data-fit data-handoff-task aria-labelledby="sessions-handoff-next" placeholder="${uiText("workbench.sessions.handoff.next-hint")}">${escapeHtml(task)}</textarea>
    <h3>${uiText("workbench.sessions.handoff.carry")}</h3><div data-handoff-slot="items"></div>
    <p class="sessions-handoff-note">${uiText("workbench.sessions.handoff.left-behind")}</p></div>`;
}

function renderHandoffUnread(error: unknown): string {
  if (!error) return `<p class="sessions-handoff-note" role="status">${uiText("workbench.sessions.handoff.checking")}</p>`;
  return `<p class="sessions-handoff-note" data-tone="attention" role="status">${uiText("workbench.sessions.handoff.unread")}${escapeHtml(molisWorkRequest.text(error))}</p><div class="sessions-handoff-actions">${button("load", uiText("workbench.sessions.handoff.read-again"))}</div>`;
}

function renderHandoffItems({ draft, whole, dropped, shown, quote, sourceRead }: Pick<HandoffState, "draft" | "whole" | "dropped" | "shown" | "quote" | "sourceRead">): string {
  const source = (index: number) => {
    if (quote) return `<blockquote class="sessions-handoff-quote">${escapeHtml(quote)}</blockquote>`;
    if (!sourceRead) return "";
    const text = sourceRead.phase === "loading" ? uiText("workbench.sessions.handoff.locating") : sourceRead.phase === "missing"
      ? uiText("workbench.sessions.handoff.missing") : uiText("workbench.sessions.handoff.failed-source");
    return `<p class="sessions-handoff-note" role="status">${text}${sourceRead.phase === "loading" ? "" : button("retry-source:" + index, uiText("common.recovery.retry"))}</p>`;
  };
  const check = (action: string, on: boolean, label: string, index?: number) => `<div class="sessions-handoff-item"><button type="button" role="checkbox" aria-checked="${on}" data-handoff="${action}">${on ? icon("check") : ""}<span>${label}</span></button>${
    index !== undefined ? `<button type="button" data-handoff="source:${index}" aria-pressed="${shown === index}" aria-label="${uiText("workbench.sessions.handoff.source-of", { text: label })}">${uiText("workbench.sessions.handoff.source")}</button>` : ""}</div>${index !== undefined && shown === index ? source(index) : ""}`;
  const all = check("whole", whole, uiText("workbench.sessions.handoff.whole"));
  if (draft.phase === "new") return button("prepare", uiText("workbench.sessions.handoff.prepare")) + all;
  if (draft.phase === "reading") return `<p class="sessions-handoff-note" role="status">${uiText("workbench.sessions.handoff.reading")}</p><div class="sessions-handoff-waiting" aria-hidden="true"><i></i><i></i><i></i></div>${button("own", uiText("workbench.sessions.handoff.own"), "ghost")}`;
  if (draft.phase === "failed") return `<p class="sessions-handoff-note" data-tone="attention" role="status">${uiText("workbench.sessions.handoff.unprepared")} ${button("prepare", uiText("workbench.sessions.handoff.prepare-again"))}</p>${all}`;
  return (draft.phase === "ready" ? draft.items.map((item, index) => check(`item:${index}`, !dropped.has(index), escapeHtml(item.text), item.position ? index : undefined)).join("") : "") + all;
}

const renderHandoffReceivers = (destinations: readonly Destination[], chosen: string) =>
  destinations.map(one => `<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-handoff="to:${escapeHtml(one.key)}" aria-pressed="${one.key === chosen}"${one.problem ? ` disabled title="${escapeHtml(one.problem)}"` : ""}>${one.mark}${escapeHtml(one.name)}</button>`).join("");

function renderHandoffChoices(view: ExternalSessionControlView | null, to: Destination | null, tool: string, state: Pick<HandoffState, "busy" | "task" | "draft">): string {
  const off = state.busy || !to || !state.task.trim() || state.draft.phase === "reading" ? " disabled" : "";
  const note = (key: Label) => `<p class="sessions-handoff-note">${escapeHtml(say(key, { tool, to: to?.name ?? "" }))}</p>`, row = (...buttons: string[]) => `<div class="sessions-handoff-actions">${buttons.join("")}</div>`;
  if (to && !to.starts) return note("workbench.sessions.handoff.paste-note") + row(button("begin:parallel", uiText("workbench.sessions.handoff.paste"), "primary", off));
  if (live(view)) return row(button("begin:parallel", uiText("workbench.sessions.handoff.parallel"), "secondary", off), button("begin:stop", uiText("workbench.sessions.handoff.stop-and"), "primary", off));
  if (view?.state === "away") return note("workbench.sessions.handoff.away-note") + row(button("begin:parallel", uiText("workbench.sessions.handoff.parallel"), "primary", off));
  if (!view || view.state === "unknown") return note("workbench.sessions.handoff.unknown-note") + row(button("begin:parallel", uiText("workbench.sessions.handoff.unknown-parallel"), "secondary", off), button("begin:stopped", uiText("workbench.sessions.handoff.unknown-stopped"), "primary", off));
  return row(button("begin:stopped", uiText("workbench.sessions.handoff.start"), "primary", off));
}

/* ── What has happened since, for each side by itself ── */

function renderHandoffProgress(
  at: ExternalSessionHandoffView,
  view: ExternalSessionControlView | null,
  names: { tool: string; to: string },
  available: boolean,
  { busy, sending, uncopied }: Pick<HandoffState, "busy" | "sending" | "uncopied">,
): string {
  const off = busy ? " disabled" : "";
  const steps = (...lines: string[]) => `<ul class="sessions-handoff-steps" role="status">${lines.join("")}</ul>`, actions = (...buttons: string[]) => `<div class="sessions-handoff-actions">${buttons.join("")}</div>`;
  const original = live(view) || view?.state === "away" ? line("progress", "workbench.sessions.handoff.step-running", names)
    : at.original === "stop" ? line("done", "workbench.sessions.handoff.step-stopped", names)
      : !view || view.state === "unknown" ? line("quiet", "workbench.sessions.handoff.step-unknown", names) : line("quiet", "workbench.sessions.handoff.step-idle", names);
  switch (at.stage) {
    case "stopping":
      if (view?.state === "stuck") {
        const parallel = !here(at) ? button("return-project", uiText("workbench.sessions.handoff.return-project"), "secondary", off)
          : available ? button("go-parallel", uiText("workbench.sessions.handoff.parallel"), "secondary", off) : "";
        return steps(line("attention", "workbench.sessions.handoff.step-stuck", names), names.to ? line("quiet", "workbench.sessions.handoff.step-not-yet", names) : "")
          + `<p class="sessions-handoff-note">${uiText("workbench.sessions.control.stuck-body")}</p>`
          + (parallel ? "" : `<p role="status">${uiText("workbench.sessions.handoff.receiver-unavailable")}</p>`)
          + actions(button("force", uiText("workbench.sessions.control.force"), "danger-outline", off), parallel, button("stop-again", uiText("workbench.sessions.handoff.stop-again"), "primary", off));
      }
      return steps(line("progress", "workbench.sessions.handoff.step-stopping", names), names.to ? line("quiet", "workbench.sessions.handoff.step-then", names) : "");
    case "ready": case "joining":
      if (typeof sending === "object") return steps(original, sending.work_id
        ? line("done", "workbench.sessions.handoff.step-taken", names) : line("attention", "workbench.sessions.handoff.step-failed", names))
        + actions(button("send", uiText("common.control.retry"), "primary", off));
      if (sending === "paused") return steps(original, line("quiet", "workbench.sessions.handoff.step-not-yet", names))
        + actions(button("send", uiText("workbench.sessions.handoff.continue"), "primary", off));
      return steps(original, sending === "unknown" ? line("attention", "workbench.sessions.handoff.step-unsure", names) : line("progress", "workbench.sessions.handoff.step-waiting", names))
        + (sending === "unknown" ? actions(button("send", uiText("workbench.sessions.control.check"), "primary", off)) : "");
    case "failed":
      if (!here(at)) return steps(original, line("attention", "workbench.sessions.handoff.step-failed", names))
        + actions(button("return-project", uiText("workbench.sessions.handoff.return-project"), "primary", off));
      return steps(original, line("attention", "workbench.sessions.handoff.step-failed", names)) + (at.failure ? `<p class="sessions-handoff-note" data-tone="attention">${uiText(FAILURES[at.failure])}</p>` : "")
        + actions(view?.controllable && !live(view) && view.state !== "away" ? button("resume", uiText("workbench.sessions.handoff.resume", names), "secondary", off) : button("again", uiText("workbench.sessions.handoff.change"), "secondary", off), button("retry", uiText("workbench.sessions.handoff.retry"), "primary", off));
    case "copied":
      return `<p class="sessions-handoff-note"${uncopied ? ' data-tone="attention"' : ""} role="status">${uncopied ? uiText("workbench.sessions.handoff.copy-failed") : escapeHtml(say("workbench.sessions.handoff.pasted-note", names))}</p>` + actions(button("again", uiText("workbench.sessions.handoff.again"), "ghost", off), button("copy", uiText("workbench.sessions.handoff.paste-again"), "secondary", off));
    default:
      return steps(original, line("done", "workbench.sessions.handoff.step-taken", names)) + actions(button("again", uiText("workbench.sessions.handoff.again"), "ghost", off), button("open", escapeHtml(say("workbench.sessions.handoff.open", names)), "primary", off));
  }
}

function updateHandoffSlot(paneEl: HTMLElement, name: string, html: string): void {
  const el = paneEl.querySelector<HTMLElement>(name === "body" ? "[data-handoff-body]" : `[data-handoff-slot="${name}"]`);
  if (!el || el.dataset.drawn === html) return;
  const focused = el.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset : null;
  el.innerHTML = html;
  el.dataset.drawn = html;
  if (!focused) return;
  const same = el.querySelector<HTMLElement>(`[data-handoff="${CSS.escape(focused.handoff ?? "")}"]:not(:disabled)`);
  (same ?? el.querySelector<HTMLElement>(".mw-btn--primary:not(:disabled)") ?? paneEl.querySelector<HTMLElement>("h2"))?.focus({ preventScroll: true });
}

function returnToProject(at: ExternalSessionHandoffView): void {
  const prefix = at.project_id ? `/projects/${encodeURIComponent(at.project_id)}` : "";
  location.assign(objectLinkAt(prefix, { surface: SESSIONS_SURFACE, id: at.session_key, params: { openAt: `handoff:${at.handoff_id}` } }));
}

/** Where the work goes on: a session of another tool, or a conversation of the Assistant's, which hands it to the plugin that was chosen. */
function openHandoffTarget(
  at: ExternalSessionHandoffView,
  openSession: Options["openSession"],
): void {
  if (at.target?.kind === "session") { openSession(at.target.id, at.task); return; }
  if (!at.target) return;
  // Its work is in the project it was started in; the same session there leads on to it.
  if (!here(at)) return returnToProject(at);
  document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: at.target.id } }));
}

async function copyHandoffText(text: Promise<string>): Promise<boolean> {
  try {
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then(value => new Blob([value], { type: "text/plain" })) })]);
    return true;
  } catch {
    return false;
  }
}

interface ActionOps {
  readonly paneEl: HTMLElement;
  readonly state: HandoffState;
  readonly options: Pick<Options, "stop" | "resume" | "showEntry" | "openSession" | "refresh">;
  close(): void;
  draw(): void;
  prepare(): Promise<void>;
  begin(original: ExternalSessionHandoffOriginal): Promise<void>;
  canStart(to: ExternalSessionHandoffReceiver): boolean;
  advance(manual?: boolean): Promise<void>;
  settle(next: ExternalSessionHandoffView | null): void;
  load(): Promise<void>;
}

async function runHandoffAction(action: string, ops: ActionOps): Promise<void> {
  const { paneEl, state, options, close, draw, prepare, begin, advance, settle, load } = ops;
  const [name, value = ""] = action.split(/:(.*)/su);
  switch (name) {
    case "close": close(); return;
    case "load": if (state.unread) await load(); return;
    case "to": state.chosen = value; draw(); return;
    case "item": { const index = Number(value); if (!state.dropped.delete(index)) state.dropped.add(index); draw(); return; }
    case "whole": state.whole = !state.whole; draw(); return;
    case "own": state.draft = { phase: "own", items: [] }; draw(); paneEl.querySelector<HTMLElement>("[data-handoff-task]")?.focus(); return;
    case "prepare":
      if (state.known && (state.draft.phase === "new" || state.draft.phase === "failed")) await prepare();
      return;
    case "retry-source":
    case "source": {
      const at = state.shown = name === "source" && state.shown === Number(value) ? null : Number(value);
      const read = state.sourceRead = at === null ? undefined : { phase: "loading" as const };
      state.quote = "";
      draw();
      try {
        const said = await options.showEntry(at === null ? null : state.draft.items[at]?.position ?? null);
        if (at === null || state.sourceRead !== read) return;
        state.quote = said;
        state.sourceRead = said ? undefined : { phase: "missing" };
      } catch {
        if (at === null || state.sourceRead !== read) return;
        state.sourceRead = { phase: "failed" };
      }
      draw();
      return;
    }
  }
  const mine = state.reading;
  const active = () => mine === state.reading && !mine.signal.aborted;
  if (state.busy || !active()) return;
  state.busy = true;
  draw();
  try {
    switch (name) {
      case "begin": await begin(value as ExternalSessionHandoffOriginal); break;
      case "force": await options.stop(true); break;
      case "stop-again": await options.stop(false); break;
      case "send": await advance(true); break;
      case "copy": state.uncopied = !(await copyHandoffText(Promise.resolve(state.record?.message ?? ""))); break;
      case "open": if (state.record) openHandoffTarget(state.record, options.openSession); break;
      case "resume": await options.resume(); break;
      case "return-project": if (state.record && !here(state.record)) returnToProject(state.record); break;
      case "retry": case "go-parallel": {
        const at = state.record, parallel = name === "go-parallel";
        if (!at || !here(at) || (parallel ? at.stage !== "stopping" || !ops.canStart(at.to) : at.stage !== "failed")) break;
        const next = await sessionsApi.handoffRetry({ handoff_id: at.handoff_id, ...(parallel && { parallel_in: at.project_id }) });
        if (!active() || state.record?.handoff_id !== at.handoff_id) break;
        settle(next);
        await advance();
        break;
      }
      case "again": {
        // A new choice about the same work: the old one goes, and what the person wrote and kept stays in the form.
        const old = state.record;
        if (!old || old.session_key !== state.row?.session_key || (old.stage === "failed" && !here(old))) break;
        if (old.stage !== "taken") await sessionsApi.handoffCancel({ handoff_id: old.handoff_id });
        if (!active() || state.record?.handoff_id !== old.handoff_id) break;
        state.chosen = keyOf(old.to);
        if (old.stage === "failed") {
          // Editing an existing request must not restore the default of sharing the full conversation.
          state.task = old.task;
          state.whole = old.whole;
          state.dropped.clear();
          state.shown = null;
          state.draft = { phase: "ready", items: old.carried.map(text => ({ text })) };
        } else {
          state.task ||= old.task;
          if (state.draft.phase !== "ready") state.draft = { phase: "ready", items: [] };
        }
        settle(null);
      }
    }
  } catch (error) {
    if (!active()) return;
    toastFailure(error);
    await Promise.all([options.refresh(), load()]);
  } finally {
    if (active()) { state.busy = false; draw(); }
  }
}

/** The column at the right that hands a session's work to someone else, and says afterwards how both sides stand. */
export function createSessionHandoff(options: Options) {
  const { paneEl, detailEl, control, refresh, mark, changed, signal } = options;
  const state: HandoffState = {
    row: null, record: null, known: false, unread: null, tools: [], takers: [], theirs: [],
    draft: { phase: "new", items: [] }, task: "", chosen: "", whole: true, shown: null,
    busy: false, reading: new AbortController(), sending: "", again: 0, uncopied: false, quote: "", dropped: new Set(),
  };
  const tool = () => state.row!.tool.display_name;
  const isOpen = () => !paneEl.hidden;
  const destinations = () => buildDestinations(state.takers, state.tools, mark);
  const picked = (list = destinations()) => list.find(one => one.key === state.chosen) ?? null;
  function receiver(to: ExternalSessionHandoffReceiver) {
    const local = destinations().find(one => one.key === keyOf(to));
    const name = local?.name ?? (to.kind === "plugin" ? state.theirs.find(one => pluginOf(one) === to.plugin_id)?.title : "") ?? "";
    return { name, available: !!local?.starts && !local.problem };
  }
  const kept = () => state.draft.phase === "ready" ? state.draft.items.filter((_, index) => !state.dropped.has(index)).map(item => item.text) : [];

  /* ── Drawing: the text field is made once, so painting around it never takes the person's place in it ── */
  function draw(): void {
    if (!state.row || !isOpen()) return;
    const mode = state.record ? "record" : state.known ? "form" : "unread", held = paneEl.contains(document.activeElement), body = paneEl.querySelector<HTMLElement>("[data-handoff-body]");
    if (!body || paneEl.dataset.mode !== mode) {
      paneEl.dataset.mode = mode;
      const closeBtn = renderButton({ variant: "ghost", size: "icon", icon: "x", iconOnly: true, label: uiText.text("common.control.close"), attrs: { "data-handoff": "close" } });
      paneEl.innerHTML = `<div class="sessions-handoff-card"><header><h2 id="sessions-handoff-title" tabindex="-1">${uiText("workbench.sessions.handoff.title")}</h2>${closeBtn}</header>
        <div class="sessions-handoff-body" data-handoff-body>${mode === "form" ? renderHandoffForm(state.task) : ""}</div><footer data-handoff-slot="end"></footer></div>`;
    }
    if (state.record) {
      const { name, available } = receiver(state.record.to);
      updateHandoffSlot(paneEl, "body", `<p class="sessions-handoff-task">${escapeHtml(state.record.task)}</p><p class="sessions-handoff-note">${escapeHtml(tool())}${name ? ` → ${escapeHtml(name)}` : ""}${state.record.carried.length || state.record.whole ? ` · ${uiText("workbench.sessions.handoff.count", { count: state.record.carried.length + Number(state.record.whole) })}` : ""}</p>`);
      updateHandoffSlot(paneEl, "end", renderHandoffProgress(state.record, control(), { tool: tool(), to: name }, available, state));
    } else if (!state.known) updateHandoffSlot(paneEl, "body", renderHandoffUnread(state.unread));
    else {
      const list = destinations();
      updateHandoffSlot(paneEl, "to", renderHandoffReceivers(list, state.chosen));
      updateHandoffSlot(paneEl, "items", renderHandoffItems(state));
      updateHandoffSlot(paneEl, "end", renderHandoffChoices(control(), picked(list), tool(), state));
    }
    if (held && !paneEl.contains(document.activeElement)) paneEl.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  }

  let returningTo: string | undefined;
  function settle(next: ExternalSessionHandoffView | null): void {
    if (next?.stage !== "ready" || (state.record && state.record.request_id !== next.request_id)) state.sending = "";
    state.record = next;
    if (returningTo && returningTo !== next?.handoff_id) close();
    returningTo = undefined;
    draw();
    changed();
    clearTimeout(state.again);
    // The Host goes on by itself while another tool starts; the page only has to look.
    if (next?.stage === "joining" || next?.stage === "stopping") state.again = window.setTimeout(() => { void load(); }, 1_000);
  }
  function open(id?: string): void {
    if (!state.row || (id && state.known && id !== state.record?.handoff_id)) return;
    returningTo = state.known ? undefined : id;
    paneEl.hidden = false;
    paneEl.parentElement!.dataset.handoffOpen = "true";
    draw();
    changed();
    paneEl.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    if (id) return; // The reader just requested both the handoff and control state.
    void refresh();
    if (state.unread) void load();
    offer();
  }
  /** What to carry is picked out once the form is on show, which it is only where no handoff stands. */
  function offer(): void { if (isOpen() && state.known && !state.record && state.draft.phase === "new" && !state.task) void prepare(); }
  function close(): void {
    returningTo = undefined;
    const held = paneEl.contains(document.activeElement);
    paneEl.hidden = true;
    delete paneEl.parentElement!.dataset.handoffOpen;
    if (state.shown !== null) { state.shown = null; state.sourceRead = undefined; state.quote = ""; void options.showEntry(null); }
    changed();
    if (held) detailEl.querySelector<HTMLElement>("[data-session-handoff]")?.focus({ preventScroll: true });
  }
  async function prepare(): Promise<void> {
    const mine = state.reading, session_key = state.row!.session_key;
    state.shown = null; state.sourceRead = undefined; state.quote = "";
    state.draft = { phase: "reading", items: [] };
    state.dropped.clear();
    draw();
    try {
      const next = await sessionsApi.handoffPrepare({ session_key }, mine.signal);
      if (mine !== state.reading || state.draft.phase !== "reading") return;
      state.draft = { phase: next.items.length || next.task ? "ready" : "failed", items: next.items };
      const field = paneEl.querySelector<HTMLTextAreaElement>("[data-handoff-task]");
      // What the person has already written stays theirs.
      if (!state.task.trim() && next.task) { state.task = next.task; if (field && !field.value.trim()) field.value = state.task; }
    } catch {
      if (mine !== state.reading || mine.signal.aborted || state.draft.phase !== "reading") return;
      state.draft = { phase: "failed", items: [] };
    }
    draw();
  }
  async function begin(original: ExternalSessionHandoffOriginal): Promise<void> {
    const to = picked(), session = state.row!, mine = state.reading;
    if (!state.known || !to || !state.task.trim()) return;
    const beginning = sessionsApi.handoffBegin({
      handoff_id: crypto.randomUUID(), session_key: session.session_key, ...(currentProjectId() ? { project_id: currentProjectId() } : {}), to: to.to, original, task: state.task, carried: kept(), whole: state.whole,
      headings: { carried: uiText.text("workbench.sessions.handoff.heading-carried"), whole: uiText.text("workbench.sessions.handoff.heading-whole") },
    });
    // Asked for in the press itself: once the Host has answered, the browser no longer counts it as the person's.
    const copying = to.starts ? null : copyHandoffText(beginning.then(next => next.message ?? "")).then(ok => { state.uncopied = !ok; });
    const next = await beginning;
    await copying;
    if (state.reading !== mine || mine.signal.aborted) return;
    settle(next);
    await advance();
  }
  /** The Assistant takes it through its own send, which names the plugin it is for, under the handoff's request id: a repeat gets the first answer. */
  async function advance(manual = false): Promise<void> {
    const at = state.record, pending = state.sending, mine = state.reading;
    if (at?.stage !== "ready" || at.to.kind === "tool" || pending === "busy" || (pending && !manual)) return;
    const current = () => !mine.signal.aborted && state.record?.request_id === at.request_id;
    state.sending = "busy";
    draw();
    let work_id: string | null | undefined, refused: unknown;
    if (typeof pending === "object") work_id = pending.work_id;
    else if (pending !== "unknown") {
      const body: AssistantSendInput = { text: at.task, request_id: at.request_id, ...(at.to.kind === "plugin" ? { hand_to: [{ id: `plugin:${at.to.plugin_id}`, title: receiver(at.to).name || at.to.plugin_id }] } : {}), session_handoff: { handoff_id: at.handoff_id, title: uiText.text("workbench.sessions.handoff.material", { tool: tool() }) } };
      try { work_id = (await sessionsApi.startWork(body, at.project_id)).work.work_id; }
      catch (error) { refused = error; }
    }
    if (work_id === undefined) {
      const receipt = await sessionsApi.startReceipt(at.request_id, at.project_id).catch(() => ({ state: "unknown" as const }));
      if (receipt.state === "unknown") {
        if (current()) { state.sending = "unknown"; draw(); }
        return;
      }
      work_id = receipt.state === "sent" ? receipt.result.work.work_id : null;
      if (work_id === null && refused && current()) toastFailure(refused);
    }
    // Complete the original record even after navigating away. Only its own pane can show the outcome.
    try {
      const settled = await sessionsApi.handoffSettle({ handoff_id: at.handoff_id, request_id: at.request_id, work_id });
      if (current()) settle(settled);
    } catch (error) {
      if (!current()) return;
      state.sending = { work_id };
      toastFailure(error);
      draw();
      if (manual) await load();
    }
  }
  async function load(): Promise<void> {
    if (!state.row) return;
    const mine = state.reading, project = currentProjectId(), before = state.record;
    const retrying = Boolean(state.unread);
    if (retrying) { state.unread = null; draw(); }
    try {
      const [at, takers] = await Promise.all([sessionsApi.handoff({ session_key: state.row.session_key }, mine.signal), project ? sessionsApi.takers(project, mine.signal) : []]);
      const elsewhere = at.handoff?.to.kind === "plugin" && !here(at.handoff) && at.handoff.project_id ? await sessionsApi.takers(at.handoff.project_id, mine.signal).catch(() => []) : [];
      if (mine !== state.reading || mine.signal.aborted || before !== state.record) return;
      state.theirs = elsewhere; state.tools = at.tools; state.takers = takers;
      state.chosen ||= destinations().find(one => !one.problem)?.key ?? "";
      const first = !state.known;
      state.known = true; state.unread = null;
      // A retry labelled as a read must not start a model call or send a handoff.
      if (retrying && at.handoff?.stage === "ready" && at.handoff.to.kind !== "tool") state.sending = "paused";
      settle(at.handoff);
      if (retrying) return;
      if (first) offer();
      await advance();
    } catch (error) {
      if (mine !== state.reading || mine.signal.aborted || before !== state.record) return;
      if (state.record) { if (isOpen()) toastFailure(error); return; }
      // Not read is not "never handed over": a start whose answer was lost may stand as well.
      state.known = false; state.unread = error;
      draw();
    }
  }

  const ops: ActionOps = { paneEl, state, options, close, draw, prepare, begin, canStart: to => receiver(to).available, advance, settle, load };
  paneEl.addEventListener("click", event => { const pressed = (event.target as Element).closest<HTMLElement>("[data-handoff]"); if (pressed) void runHandoffAction(pressed.dataset.handoff!, ops); }, { signal });
  paneEl.addEventListener("input", event => { if (!(event.target instanceof HTMLTextAreaElement)) return; state.task = event.target.value; updateHandoffSlot(paneEl, "end", renderHandoffChoices(control(), picked(), tool(), state)); }, { signal });
  paneEl.addEventListener("keydown", event => { if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); event.stopPropagation(); close(); } }, { signal });
  signal?.addEventListener("abort", () => { state.reading.abort(); clearTimeout(state.again); }, { once: true });

  return {
    showSaved(id: string): void { if (!isOpen()) open(id); },
    /** The reader was drawn, for this session or for none. */
    drawn(next: ExternalSessionRow | null): void {
      if (next?.session_key === state.row?.session_key) { state.row = next; return; }
      state.reading.abort(); state.reading = new AbortController(); clearTimeout(state.again);
      Object.assign(state, { row: next, record: null, known: false, unread: null, tools: [], draft: { phase: "new", items: [] }, task: "", chosen: "", whole: true, shown: null, quote: "", sourceRead: undefined, busy: false, sending: "", uncopied: false });
      state.dropped.clear(); paneEl.innerHTML = ""; delete paneEl.dataset.mode;
      if (isOpen()) close();
      if (next) void load();
    },
    /** The original's own state changed: it may have stopped, which is what a handoff can be waiting for. */
    controlled(): void { draw(); if (state.record?.stage === "stopping" && !live(control())) void load(); },
    button(): string {
      const to = state.record?.stage === "taken" ? receiver(state.record.to).name : "";
      return `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-session-handoff aria-expanded="${isOpen()}">${to ? escapeHtml(say("workbench.sessions.handoff.handed", { to })) : uiText("workbench.sessions.handoff.start")}</button>`;
    },
    toggle(): void { if (isOpen()) close(); else open(); },
  };
}

export type SessionHandoffPane = ReturnType<typeof createSessionHandoff>;
