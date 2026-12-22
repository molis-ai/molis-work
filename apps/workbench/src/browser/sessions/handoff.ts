import type { AssistantExecutorOffer, AssistantSendInput } from "@molis-ai/molis-work-contracts/services/assistant";
import type {
  ExternalSessionControlView, ExternalSessionHandoffDraft, ExternalSessionHandoffOriginal, ExternalSessionHandoffReadOutput,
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
  /** Opens an object on the page of the plugin that owns it. */
  openItem(pluginId: string, id: string, title: string): void;
  mark(entryId: string, name: string): string;
  /** The bar's button says something else now. */
  changed(): void;
  readonly signal?: AbortSignal;
}

interface Destination { readonly key: string; readonly to: ExternalSessionHandoffReceiver; readonly name: string; readonly starts: boolean; readonly mark: string; readonly problem?: string }
/** `reading`: a model picks what to carry. `own`: the person writes the line themself. */
type Draft = { phase: "reading" | "ready" | "own" | "failed"; items: ExternalSessionHandoffDraft["items"] };

/** A sentence with a name in it. The space a Latin name takes in Chinese text is dropped beside a Chinese one (「交给助理」, 「交给 Codex」). */
const say = (key: Label, values: Record<string, string>) => uiText.text(key, values).replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, "");
const live = (view: ExternalSessionControlView | null) => view !== null && ["running", "asking", "stopping", "stuck"].includes(view.state);
const keyOf = (to: ExternalSessionHandoffReceiver) => to.kind === "assistant" ? "assistant" : to.kind === "plugin" ? `plugin:${to.plugin_id}` : `tool:${to.entry_id}`;
const button = (action: string, label: string, variant = "secondary", extra = "") => `<button class="mw-btn mw-btn--${variant} mw-btn--sm" type="button" data-handoff="${action}"${extra}>${label}</button>`;
const line = (tone: "quiet" | "progress" | "attention" | "done", key: Label, values: Record<string, string>) =>
  `<li>${renderStatusMark({ label: say(key, values), tone, plain: true, ...(tone === "progress" ? { state: "running" as const } : {}) })}</li>`;

/** The column at the right that hands a session's work to someone else, and says afterwards how both sides stand. */
export function createSessionHandoff({ paneEl, detailEl, control, refresh, stop, resume, showEntry, openSession, openItem, mark, changed, signal }: Options) {
  let row: ExternalSessionRow | null = null, record: ExternalSessionHandoffView | null = null, tools: ExternalSessionHandoffReadOutput["tools"] = [], offers: AssistantExecutorOffer[] = [], theirs: AssistantExecutorOffer[] = [];
  let draft: Draft = { phase: "own", items: [] }, task = "", chosen = "", whole = true, shown: number | null = null, busy = false, reading = new AbortController(), sending = "", again = 0, uncopied = false, quote = "";
  const dropped = new Set<number>();
  const tool = () => row!.tool.display_name;
  const isOpen = () => !paneEl.hidden;

  const destinations = (): Destination[] => [
    ...offers.map(one => ({ key: `plugin:${one.plugin_id}`, to: { kind: "plugin" as const, plugin_id: one.plugin_id }, name: one.title, starts: true, mark: icon("package"), ...(one.problem ? { problem: one.problem } : {}) })),
    { key: "assistant", to: { kind: "assistant" }, name: uiText.text("workbench.sessions.handoff.assistant"), starts: true, mark: icon("sparkles") },
    ...tools.map(one => ({ key: `tool:${one.entry_id}`, to: { kind: "tool" as const, entry_id: one.entry_id }, name: one.display_name, starts: one.starts, mark: mark(one.entry_id, one.display_name) })),
  ];
  const picked = () => destinations().find(one => one.key === chosen) ?? null;
  const nameOf = (to: ExternalSessionHandoffReceiver) => destinations().find(one => one.key === keyOf(to))?.name ?? (to.kind === "plugin" ? theirs.find(one => one.plugin_id === to.plugin_id)?.title : "") ?? "";
  /** Whether a handoff was started in the project this page is in. */
  const here = (at: ExternalSessionHandoffView) => (at.project_id ?? "") === currentProjectId();
  const kept = () => draft.phase === "ready" ? draft.items.filter((_, index) => !dropped.has(index)).map(item => item.text) : [];

  /* ── What the person decides before anything moves ── */

  function form(): string {
    return `<div class="sessions-handoff-form"><h3>${uiText("workbench.sessions.handoff.to")}</h3><div class="sessions-handoff-to" data-handoff-slot="to"></div>
      <h3 id="sessions-handoff-next">${uiText("workbench.sessions.handoff.next")}</h3>
      <textarea class="mw-input" rows="2" data-fit data-handoff-task aria-labelledby="sessions-handoff-next" placeholder="${uiText("workbench.sessions.handoff.next-hint")}">${escapeHtml(task)}</textarea>
      <h3>${uiText("workbench.sessions.handoff.carry")}</h3><div data-handoff-slot="items"></div>
      <p class="sessions-handoff-note">${uiText("workbench.sessions.handoff.left-behind")}</p></div>`;
  }

  const check = (action: string, on: boolean, label: string, index?: number) => `<div class="sessions-handoff-item"><button type="button" role="checkbox" aria-checked="${on}" data-handoff="${action}">${on ? icon("check") : ""}<span>${label}</span></button>${
    index !== undefined ? `<button type="button" data-handoff="source:${index}" aria-pressed="${shown === index}" aria-label="${uiText("workbench.sessions.handoff.source-of", { text: label })}">${uiText("workbench.sessions.handoff.source")}</button>` : ""}</div>${index !== undefined && shown === index && quote ? `<blockquote class="sessions-handoff-quote">${escapeHtml(quote)}</blockquote>` : ""}`;

  function items(): string {
    const all = check("whole", whole, uiText("workbench.sessions.handoff.whole"));
    if (draft.phase === "reading") return `<p class="sessions-handoff-note" role="status">${uiText("workbench.sessions.handoff.reading")}</p><div class="sessions-handoff-waiting" aria-hidden="true"><i></i><i></i><i></i></div>${button("own", uiText("workbench.sessions.handoff.own"), "ghost")}`;
    if (draft.phase === "failed") return `<p class="sessions-handoff-note" data-tone="attention" role="status">${uiText("workbench.sessions.handoff.unprepared")} ${button("prepare", uiText("workbench.sessions.handoff.prepare-again"))}</p>${all}`;
    return (draft.phase === "ready" ? draft.items.map((item, index) => check(`item:${index}`, !dropped.has(index), escapeHtml(item.text), index)).join("") : "") + all;
  }

  const receivers = () => destinations().map(one => `<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-handoff="to:${escapeHtml(one.key)}" aria-pressed="${one.key === chosen}"${one.problem ? ` disabled title="${escapeHtml(one.problem)}"` : ""}>${one.mark}${escapeHtml(one.name)}</button>`).join("");

  function choices(): string {
    const view = control(), to = picked(), off = busy || !to || !task.trim() || draft.phase === "reading" ? " disabled" : "";
    const note = (key: Label) => `<p class="sessions-handoff-note">${escapeHtml(say(key, { tool: tool(), to: to?.name ?? "" }))}</p>`, row = (...buttons: string[]) => `<div class="sessions-handoff-actions">${buttons.join("")}</div>`;
    if (to && !to.starts) return note("workbench.sessions.handoff.paste-note") + row(button("begin:parallel", uiText("workbench.sessions.handoff.paste"), "primary", off));
    if (live(view)) return row(button("begin:parallel", uiText("workbench.sessions.handoff.parallel"), "secondary", off), button("begin:stop", uiText("workbench.sessions.handoff.stop-and"), "primary", off));
    if (view?.state === "away") return note("workbench.sessions.handoff.away-note") + row(button("begin:parallel", uiText("workbench.sessions.handoff.parallel"), "primary", off));
    if (!view || view.state === "unknown") return note("workbench.sessions.handoff.unknown-note") + row(button("begin:parallel", uiText("workbench.sessions.handoff.unknown-parallel"), "secondary", off), button("begin:stopped", uiText("workbench.sessions.handoff.unknown-stopped"), "primary", off));
    return row(button("begin:stopped", uiText("workbench.sessions.handoff.start"), "primary", off));
  }

  /* ── What has happened since, for each side by itself ── */

  function progress(at: ExternalSessionHandoffView): string {
    const view = control(), names = { tool: tool(), to: nameOf(at.to) }, off = busy ? " disabled" : "";
    const steps = (...lines: string[]) => `<ul class="sessions-handoff-steps" role="status">${lines.join("")}</ul>`, actions = (...buttons: string[]) => `<div class="sessions-handoff-actions">${buttons.join("")}</div>`;
    const original = live(view) || view?.state === "away" ? line("progress", "workbench.sessions.handoff.step-running", names)
      : at.original === "stop" ? line("done", "workbench.sessions.handoff.step-stopped", names)
        : !view || view.state === "unknown" ? line("quiet", "workbench.sessions.handoff.step-unknown", names) : line("quiet", "workbench.sessions.handoff.step-idle", names);
    switch (at.stage) {
      case "stopping":
        if (view?.state === "stuck") return steps(line("attention", "workbench.sessions.handoff.step-stuck", names), line("quiet", "workbench.sessions.handoff.step-not-yet", names))
          + `<p class="sessions-handoff-note">${uiText("workbench.sessions.control.stuck-body")}</p>` + actions(button("force", uiText("workbench.sessions.control.force"), "danger-outline", off), button("go-parallel", uiText("workbench.sessions.handoff.parallel"), "secondary", off), button("stop-again", uiText("workbench.sessions.handoff.stop-again"), "primary", off));
        return steps(line("progress", "workbench.sessions.handoff.step-stopping", names), line("quiet", "workbench.sessions.handoff.step-then", names));
      case "ready": case "joining":
        return steps(original, sending === "unknown" ? line("attention", "workbench.sessions.handoff.step-unsure", names) : line("progress", "workbench.sessions.handoff.step-waiting", names))
          + (sending === "unknown" ? actions(button("send", uiText("workbench.sessions.control.check"), "primary", off)) : "");
      case "failed":
        return steps(original, line("attention", "workbench.sessions.handoff.step-failed", names)) + (at.failure ? `<p class="sessions-handoff-note" data-tone="attention">${uiText(FAILURES[at.failure])}</p>` : "")
          + actions(view?.controllable && !live(view) && view.state !== "away" ? button("resume", uiText("workbench.sessions.handoff.resume", names), "secondary", off) : button("again", uiText("workbench.sessions.handoff.change"), "secondary", off), button("retry", uiText("workbench.sessions.handoff.retry"), "primary", off));
      case "copied":
        return `<p class="sessions-handoff-note"${uncopied ? ' data-tone="attention"' : ""} role="status">${uncopied ? uiText("workbench.sessions.handoff.copy-failed") : escapeHtml(say("workbench.sessions.handoff.pasted-note", names))}</p>` + actions(button("again", uiText("workbench.sessions.handoff.again"), "ghost", off), button("copy", uiText("workbench.sessions.handoff.paste-again"), "secondary", off));
      default:
        return steps(original, line("done", "workbench.sessions.handoff.step-taken", names)) + actions(button("again", uiText("workbench.sessions.handoff.again"), "ghost", off), button("open", escapeHtml(say("workbench.sessions.handoff.open", names)), "primary", off));
    }
  }

  /* ── Drawing: the text field is made once, so painting around it never takes the person's place in it ── */

  function draw(): void {
    if (!row || !isOpen()) return;
    const mode = record ? "record" : "form", body = paneEl.querySelector<HTMLElement>("[data-handoff-body]");
    if (!body || paneEl.dataset.mode !== mode) {
      paneEl.dataset.mode = mode;
      const close = renderButton({ variant: "ghost", size: "icon", icon: "x", iconOnly: true, label: uiText.text("common.control.close"), attrs: { "data-handoff": "close" } });
      paneEl.innerHTML = `<div class="sessions-handoff-card"><header><h2 id="sessions-handoff-title" tabindex="-1">${uiText("workbench.sessions.handoff.title")}</h2>${close}</header>
        <div class="sessions-handoff-body" data-handoff-body>${record ? "" : form()}</div><footer data-handoff-slot="end"></footer></div>`;
    }
    if (record) slot("body", `<p class="sessions-handoff-task">${escapeHtml(record.task)}</p><p class="sessions-handoff-note">${escapeHtml(tool())} → ${escapeHtml(nameOf(record.to))}${record.carried.length || record.whole ? ` · ${uiText("workbench.sessions.handoff.count", { count: record.carried.length + Number(record.whole) })}` : ""}</p>`);
    else { slot("to", receivers()); slot("items", items()); }
    slot("end", record ? progress(record) : choices());
  }

  function slot(name: string, html: string): void {
    const el = paneEl.querySelector<HTMLElement>(name === "body" ? "[data-handoff-body]" : `[data-handoff-slot="${name}"]`);
    if (!el || el.dataset.drawn === html) return;
    const focused = el.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset : null;
    el.innerHTML = html;
    el.dataset.drawn = html;
    if (!focused) return;
    const same = el.querySelector<HTMLElement>(`[data-handoff="${CSS.escape(focused.handoff ?? "")}"]:not(:disabled)`);
    (same ?? el.querySelector<HTMLElement>(".mw-btn--primary:not(:disabled)") ?? paneEl.querySelector<HTMLElement>("h2"))?.focus({ preventScroll: true });
  }

  function settle(next: ExternalSessionHandoffView | null): void {
    record = next;
    draw();
    changed();
    clearTimeout(again);
    // The Host goes on by itself while another tool starts; the page only has to look.
    if (next?.stage === "joining" || next?.stage === "stopping") again = window.setTimeout(() => { void load(); }, 1_000);
  }

  /** Where the work goes on: a session of another tool, a plugin's own page, or the Assistant. */
  async function openTarget(at: ExternalSessionHandoffView): Promise<void> {
    if (at.target?.kind === "session") { openSession(at.target.id, at.task); return; }
    if (!at.target) return;
    // Its work is in the project it was started in; the same session there leads on to it.
    if (!here(at)) { location.assign(`${at.project_id ? `/projects/${encodeURIComponent(at.project_id)}` : ""}/?${new URLSearchParams({ openPlugin: SESSIONS_SURFACE, openItem: at.session_key })}`); return; }
    const { executor } = at.to.kind === "plugin" ? await sessionsApi.work(at.target.id, at.project_id) : { executor: null };
    if (executor?.kind === "plugin" && executor.session_id) openItem(executor.plugin_id, executor.session_id, at.task);
    else document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: at.target.id } }));
  }

  /* ── The steps ── */

  async function open(): Promise<void> {
    if (!row) return;
    paneEl.hidden = false;
    paneEl.parentElement!.dataset.handoffOpen = "true";
    draw();
    changed();
    paneEl.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    void refresh();
    if (!record && draft.phase === "own" && !task) void prepare();
  }

  function close(): void {
    const held = paneEl.contains(document.activeElement);
    paneEl.hidden = true;
    delete paneEl.parentElement!.dataset.handoffOpen;
    if (shown !== null) { shown = null; void showEntry(null); }
    changed();
    if (held) detailEl.querySelector<HTMLElement>("[data-session-handoff]")?.focus({ preventScroll: true });
  }

  async function prepare(): Promise<void> {
    const mine = reading, session_key = row!.session_key;
    draft = { phase: "reading", items: [] };
    dropped.clear();
    draw();
    try {
      const next = await sessionsApi.handoffPrepare({ session_key }, mine.signal);
      if (mine !== reading || draft.phase !== "reading") return;
      draft = { phase: next.items.length || next.task ? "ready" : "failed", items: next.items };
      const field = paneEl.querySelector<HTMLTextAreaElement>("[data-handoff-task]");
      // What the person has already written stays theirs.
      if (!task.trim() && next.task) { task = next.task; if (field && !field.value.trim()) field.value = task; }
    } catch (error) {
      if (mine !== reading || mine.signal.aborted || draft.phase !== "reading") return;
      draft = { phase: "failed", items: [] };
    }
    draw();
  }

  async function begin(original: ExternalSessionHandoffOriginal): Promise<void> {
    const to = picked(), session = row!;
    if (!to || !task.trim()) return;
    const beginning = sessionsApi.handoffBegin({
      handoff_id: crypto.randomUUID(), session_key: session.session_key, ...(currentProjectId() ? { project_id: currentProjectId() } : {}), to: to.to, original, task, carried: kept(), whole,
      headings: { carried: uiText.text("workbench.sessions.handoff.heading-carried"), whole: uiText.text("workbench.sessions.handoff.heading-whole") },
    });
    // Asked for in the press itself: once the Host has answered, the browser no longer counts it as the person's.
    const copying = to.starts ? null : copy(beginning.then(next => next.message ?? ""));
    const next = await beginning;
    await copying;
    if (row?.session_key !== session.session_key) return;
    settle(next);
    await advance();
  }

  /** The Assistant and the plugins that carry work are started through the Assistant's own send, under the handoff's request id: a repeat gets the first answer. */
  async function advance(): Promise<void> {
    const at = record;
    if (at?.stage !== "ready" || at.to.kind === "tool" || sending === at.request_id) return;
    sending = at.request_id;
    draw();
    const body: AssistantSendInput = { text: at.task, request_id: at.request_id, executor: at.to, session_handoff: { handoff_id: at.handoff_id, title: uiText.text("workbench.sessions.handoff.material", { tool: tool() }) } };
    let work_id: string | null;
    try { work_id = (await sessionsApi.startWork(body, at.project_id)).work.work_id; } catch (error) {
      // A failure says too little: the receiver may have the work already. Its own receipt decides, and only "not sent" may be tried as a new start.
      const receipt = await sessionsApi.startReceipt(at.request_id, at.project_id).catch(() => ({ state: "unknown" as const }));
      if (receipt.state === "unknown") { sending = "unknown"; draw(); return; }
      work_id = receipt.state === "sent" ? receipt.result.work.work_id : null;
      if (work_id === null) toastFailure(error);
    }
    settleIf(at, await sessionsApi.handoffSettle({ handoff_id: at.handoff_id, request_id: at.request_id, work_id }));
    sending = "";
    draw();
  }

  function settleIf(at: ExternalSessionHandoffView, next: ExternalSessionHandoffView): void { if (record?.handoff_id === at.handoff_id) settle(next); }

  async function copy(text: Promise<string>): Promise<void> {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then(value => new Blob([value], { type: "text/plain" })) })]);
      uncopied = false;
    } catch { uncopied = true; }
  }

  async function act(action: string): Promise<void> {
    const [name, value = ""] = action.split(/:(.*)/su);
    switch (name) {
      case "close": close(); return;
      case "to": chosen = value; draw(); return;
      case "item": { const index = Number(value); if (!dropped.delete(index)) dropped.add(index); draw(); return; }
      case "whole": whole = !whole; draw(); return;
      case "own": draft = { phase: "own", items: [] }; draw(); paneEl.querySelector<HTMLElement>("[data-handoff-task]")?.focus(); return;
      case "prepare": await prepare(); return;
      case "source": {
        const at = shown = shown === Number(value) ? null : Number(value);
        quote = "";
        draw();
        const said = await showEntry(at === null ? null : draft.items[at]!.position).catch(() => "");
        if (at !== null && shown === at) { quote = said; draw(); }
        return;
      }
    }
    if (busy) return;
    busy = true;
    draw();
    try {
      switch (name) {
        case "begin": await begin(value as ExternalSessionHandoffOriginal); break;
        case "force": await stop(true); break;
        case "stop-again": await stop(false); break;
        case "send": sending = ""; await advance(); break;
        case "copy": await copy(Promise.resolve(record?.message ?? "")); break;
        case "open": if (record) await openTarget(record); break;
        case "resume": await resume(); break;
        case "retry": if (record) { settle(await sessionsApi.handoffRetry({ handoff_id: record.handoff_id })); await advance(); } break;
        case "again": case "go-parallel": {
          // A new choice about the same work: the old one goes, and what the person wrote and kept stays in the form.
          const old = record!;
          if (old.stage !== "taken") await sessionsApi.handoffCancel({ handoff_id: old.handoff_id });
          task ||= old.task;
          chosen = keyOf(old.to);
          if (draft.phase !== "ready") { draft = { phase: "ready", items: [] }; }
          settle(null);
          if (name === "go-parallel") await begin("parallel");
        }
      }
    } catch (error) {
      toastFailure(error);
      await Promise.all([refresh(), load()]);
    } finally {
      busy = false;
      draw();
    }
  }

  async function load(): Promise<void> {
    if (!row) return;
    const mine = reading, project = currentProjectId();
    try {
      const [at, executors] = await Promise.all([sessionsApi.handoff({ session_key: row.session_key }, mine.signal), project ? sessionsApi.executors(project, mine.signal).catch(() => []) : []]);
      const elsewhere = at.handoff?.to.kind === "plugin" && !here(at.handoff) && at.handoff.project_id ? await sessionsApi.executors(at.handoff.project_id, mine.signal).catch(() => []) : [];
      if (mine !== reading) return;
      theirs = elsewhere;
      tools = at.tools;
      offers = executors;
      chosen ||= destinations().find(one => !one.problem)?.key ?? "";
      settle(at.handoff);
      await advance();
    } catch (error) { if (mine === reading && !mine.signal.aborted && isOpen()) toastFailure(error); }
  }

  paneEl.addEventListener("click", event => {
    const pressed = (event.target as Element).closest<HTMLElement>("[data-handoff]");
    if (pressed) void act(pressed.dataset.handoff!);
  }, { signal });
  paneEl.addEventListener("input", event => {
    if (!(event.target instanceof HTMLTextAreaElement)) return;
    task = event.target.value;
    slot("end", choices());
  }, { signal });
  paneEl.addEventListener("keydown", event => { if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); event.stopPropagation(); close(); } }, { signal });
  signal?.addEventListener("abort", () => { reading.abort(); clearTimeout(again); }, { once: true });

  return {
    /** The reader was drawn, for this session or for none. */
    drawn(next: ExternalSessionRow | null): void {
      if (next?.session_key === row?.session_key) { row = next; return; }
      reading.abort();
      reading = new AbortController();
      clearTimeout(again);
      row = next; record = null; tools = []; draft = { phase: "own", items: [] }; task = ""; chosen = ""; whole = true; shown = null; busy = false; sending = ""; uncopied = false;
      dropped.clear();
      paneEl.innerHTML = "";
      delete paneEl.dataset.mode;
      if (isOpen()) close();
      if (next) void load();
    },
    /** The original's own state changed: it may have stopped, which is what a handoff can be waiting for. */
    controlled(): void {
      draw();
      if (record?.stage === "stopping" && !live(control())) void load();
    },
    button(): string {
      const to = record?.stage === "taken" ? nameOf(record.to) : "";
      return `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-session-handoff aria-expanded="${isOpen()}">${to ? escapeHtml(say("workbench.sessions.handoff.handed", { to })) : uiText("workbench.sessions.handoff.start")}</button>`;
    },
    toggle(): void { if (isOpen()) close(); else void open(); },
  };
}

export type SessionHandoffPane = ReturnType<typeof createSessionHandoff>;
