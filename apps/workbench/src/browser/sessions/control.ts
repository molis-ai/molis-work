import type { ExternalSessionControlView, ExternalSessionRow } from "@molis-ai/molis-work-contracts/services/sessions";
import type { ComposerHandle, ComposerOptions, ComposerOutcome, ComposerSubmission } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { escapeHtml, renderStatusMark } from "@molis-ai/molis-work-plugin-sdk/ui";
import { toastFailure } from "../browser-utils.js";
import { barReceivers } from "../plugin-frame/bar-receivers.js";
import type { BarReceiver } from "../plugin-frame/composer-bridge.js";
import { sessionsApi } from "./detail-view.js";
import { sessionName } from "./list-view.js";

const uiText = globalThis.t;

/** The sessions the person resumed in this window: the bar's words go to them until the person turns it back or stops the session. */
const resumed = new Set<string>();

type Label = Parameters<typeof uiText>[0];
type Tone = "quiet" | "progress" | "attention";
const STATES = {
  idle: ["workbench.sessions.control.idle", "quiet"], unknown: ["workbench.sessions.control.unknown", "quiet"], away: ["workbench.sessions.control.away", "progress"],
  running: ["workbench.sessions.control.running", "progress"], asking: ["workbench.sessions.control.asking", "attention"],
  stopping: ["workbench.sessions.control.stopping", "progress"], stuck: ["workbench.sessions.control.stuck", "attention"],
} as const satisfies Record<ExternalSessionControlView["state"], readonly [Label, Tone]>;
/** Why a run ended without doing its work, in words. */
export const FAILURES = {
  tool_missing: "workbench.sessions.error.control-tool-missing", folder_missing: "workbench.sessions.error.control-folder-missing",
  needs_login: "workbench.sessions.error.control-needs-login", tool_failed: "workbench.sessions.error.control-tool-failed",
} as const;
const ASKS = { command: "workbench.sessions.control.ask-command", file: "workbench.sessions.control.ask-file", other: "workbench.sessions.control.ask-other" } as const;

const live = (view: ExternalSessionControlView | null) => view !== null && ["running", "asking", "stopping", "stuck"].includes(view.state);
const button = (action: string, label: string, variant = "secondary", extra = "") =>
  `<button class="mw-btn mw-btn--${variant} mw-btn--sm" type="button" data-control="${action}"${extra}>${label}</button>`;

interface Options {
  readonly detailEl: HTMLElement;
  /** The session's record has something new at its end. */
  reload(sessionKey: string): Promise<void>;
  /** The handoff's button for the bar, and word that the session's state is another. */
  readonly handoff: { button(): string; controlled(): void; toggle(): void };
  readonly signal?: AbortSignal;
}

/** The session's bar, what it needs from the person at the end of the conversation, and the bar's input while the session is resumed. */
export function createSessionControl({ detailEl, reload, handoff, signal }: Options) {
  let row: ExternalSessionRow | null = null, view: ExternalSessionControlView | null = null, error: unknown;
  let reading = new AbortController(), offer: (() => void) | null = null, handle: ComposerHandle | null = null, focusInput = false, busy = "", halted = false, stopped = false, following: AbortController | null = null;
  /** Messages whose record this page has looked at on its own; after that, looking again is the person's to ask for. */
  const looked = new Set<string>();
  const key = () => row!.session_key, name = () => row!.tool.display_name;
  const slot = (part: "bar" | "tail") => detailEl.querySelector<HTMLElement>(`[data-session-${part}]`);

  function bar(): string {
    if (!view) return error ? `<span role="status">${uiText("workbench.sessions.control.unreadable")}</span>${button("reload", uiText("common.control.retry"))}${handoff.button()}` : "";
    const [label, tone] = resumed.has(key()) && !live(view) ? ["workbench.sessions.control.linked", "quiet"] as const : STATES[view.state];
    const held = busy || view.state === "stopping" ? " disabled" : "";
    const act = !view.controllable ? "" : live(view)
      ? view.state === "stuck" ? "" : button("stop", uiText("workbench.sessions.control.stop"), "secondary", held)
      : view.state === "away" || resumed.has(key()) ? "" : button("resume", uiText("workbench.sessions.control.resume"), "secondary", held);
    return `<span role="status">${renderStatusMark({ label: uiText.text(label), tone, plain: true, ...(tone === "progress" ? { state: "running" as const } : {}) })}</span>${act}${handoff.button()}`;
  }

  function messages(): string {
    return view!.messages.map(message => {
      const checking = busy === "check" && message.state === "unconfirmed";
      const note = message.state === "sending" ? uiText("workbench.sessions.control.sending")
        : checking ? uiText("workbench.sessions.control.checking")
        : message.state === "unconfirmed" ? `${uiText("workbench.sessions.control.unconfirmed")} ${button("check", uiText("workbench.sessions.control.check"), "secondary", ` data-message="${message.message_id}"${busy ? " disabled" : ""}`)}`
          : `${uiText("workbench.sessions.control.missing")} ${button("resend", uiText("workbench.sessions.control.resend"), "secondary", ` data-message="${message.message_id}"${busy || view!.state === "away" ? " disabled" : ""}`)}`;
      return `<div class="mw-turn" data-who="you"><div class="mw-turn__body"><p class="mw-turn__text">${escapeHtml(message.text)}</p></div></div>
        <p class="sessions-receipt"${message.state === "sending" || checking ? "" : ' data-tone="attention"'}>${note}</p>`;
    }).join("");
  }

  function tail(): string {
    if (!view) return "";
    const parts = [messages()], tool = name();
    if (view.delivered && live(view) && !view.messages.length) parts.push(`<p class="sessions-receipt">${uiText("workbench.sessions.control.delivered")}</p>`);
    if (view.ask) {
      const { ask } = view;
      parts.push(`<section class="sessions-ask" tabindex="-1" data-control-card><h3>${uiText(ASKS[ask.kind], { tool, name: ask.tool })}</h3><pre>${escapeHtml(ask.detail)}</pre>
        <p>${ask.directory ? `<code>${escapeHtml(ask.directory)}</code> ` : ""}${uiText("workbench.sessions.control.ask-once")}</p>
        <div>${button("deny", uiText("workbench.sessions.control.deny"))}${button("allow", uiText("workbench.sessions.control.allow"), "primary")}</div></section>`);
    } else if (view.state === "stuck") {
      parts.push(`<section class="sessions-ask" tabindex="-1" data-control-card><h3>${uiText("workbench.sessions.control.stuck-title", { tool })}</h3><p>${uiText("workbench.sessions.control.stuck-body")}</p>
        <div>${button("stop", uiText("workbench.sessions.control.keep-waiting"))}${button("kill", uiText("workbench.sessions.control.force"), "danger-outline")}</div></section>`);
    } else if (live(view)) {
      parts.push(`<p class="sessions-tail-note">${view.state === "stopping" ? uiText("workbench.sessions.control.wrapping-up")
        : view.working_on ? uiText("workbench.sessions.control.working-on", { name: view.working_on }) : uiText("workbench.sessions.control.working")}</p>`);
    } else if (view.failure) parts.push(`<p class="sessions-tail-note" data-tone="attention" role="alert">${uiText(FAILURES[view.failure])}</p>`);
    else if (view.state === "away") parts.push(`<p class="sessions-tail-note">${uiText("workbench.sessions.control.away-note")}</p>`);
    else if (stopped) parts.push(`<p class="sessions-tail-note">${uiText("workbench.sessions.control.stopped-note")}</p>`);
    else if (!view.controllable) parts.push(`<p class="sessions-tail-note">${uiText("workbench.sessions.control.read-only-note", { tool })}</p>`);
    return parts.join("");
  }

  /** Only the two slots are drawn, and only when they say something else, so the reader keeps its place, its selection and its focus. */
  function paint(): void {
    if (!row) return;
    for (const [part, html] of [["bar", bar()], ["tail", tail()]] as const) {
      const el = slot(part);
      if (!el || el.dataset.drawn === html) continue;
      const focused = el.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.control : undefined;
      const low = detailEl.scrollHeight - detailEl.scrollTop - detailEl.clientHeight < 80;
      el.innerHTML = html;
      el.dataset.drawn = html;
      if (focused) (el.querySelector<HTMLElement>(`[data-control="${focused}"]:not(:disabled)`) ?? slot("bar")?.querySelector<HTMLElement>("button:not(:disabled)") ?? detailEl).focus({ preventScroll: true });
      if (part === "tail" && low && live(view)) detailEl.scrollTop = detailEl.scrollHeight;
    }
    const readOnly = detailEl.querySelector<HTMLElement>("[data-session-read-only]");
    if (readOnly) readOnly.hidden = view?.controllable !== false;
  }

  /** Resuming and sending both happen at the end of the conversation, wherever the person was reading. */
  function toEnd(): void { detailEl.scrollTop = detailEl.scrollHeight; }

  function options(session: ExternalSessionRow): ComposerOptions {
    return {
      kind: "ai", entry: "external-session", labels: {} as Extract<ComposerOptions, { kind: "ai" }>["labels"], draft: { conversation: session.session_key }, sources: false,
      receiver: () => ({ label: session.tool.display_name, icon: "terminal", detail: sessionName(session) }),
      stop: async () => { await act("stop"); },
      submit: sent => send(session.session_key, sent),
    };
  }

  function receive(): void {
    const wanted = row !== null && view?.controllable === true && resumed.has(row.session_key);
    if (!wanted) { offer?.(); offer = null; return; }
    if (offer) return;
    const session = row!;
    offer = barReceivers.offer({
      key: `external-session:${session.session_key}`, itemTabId: () => null, root: detailEl, options: options(session),
      placeholder: uiText.text("workbench.sessions.control.reply-to", { tool: session.tool.display_name }),
      visible: () => !detailEl.closest("[hidden], [data-surface-pool]"),
      bind(bound: ComposerHandle | null) {
        handle = bound;
        bound?.setRunning(live(view));
        if (bound && focusInput) { focusInput = false; void bound.ready().then(() => { if (handle === bound) bound.focus(); }, () => { /* the bar says why it did not load */ }); }
      },
    } as BarReceiver);
  }

  /** `read`: asked for just now. An action's own answer may be older than what following the run has brought since; then the page looks again. */
  function take(next: ExternalSessionControlView, read = false): void {
    if (next.session_key !== row?.session_key) return;
    if (!read && view && next.revision < view.revision) { void load(); return; }
    const before = view, ended = live(before) && !live(next);
    view = next;
    error = undefined;
    if (live(next)) stopped = false;
    // The person's own press, not the state in between: a run can be over before the page has seen it stopping.
    if (ended && halted && !next.failure) { stopped = true; resumed.delete(next.session_key); }
    if (ended) halted = false;
    if (next.failure || next.state === "away") resumed.delete(next.session_key);
    handle?.setRunning(live(next));
    receive();
    paint();
    handoff.controlled();
    if (next.ask && next.ask.ask_id !== before?.ask?.ask_id && detailEl.contains(document.activeElement)) detailEl.querySelector<HTMLElement>("[data-control-card]")?.focus({ preventScroll: true });
    if (ended || (before !== null && next.delivered !== before.delivered)) void reload(next.session_key).then(paint);
    if (live(next) && !live(before)) void follow();
    look();
  }

  /** A message that got no receipt is looked for in the tool's own record at once; the person is asked only when that settles nothing. */
  function look(): void {
    if (busy || !view || live(view)) return;
    const message = view.messages.find(one => one.state === "unconfirmed" && !looked.has(one.message_id));
    if (!message) return;
    looked.add(message.message_id);
    void act("check", message.message_id, true);
  }

  /** Each read waits on the Host for the run's next change, so a running session is followed without asking over and over. */
  async function follow(): Promise<void> {
    const mine = reading;
    if (following === mine) return;
    following = mine;
    try { await followed(mine); } finally { if (following === mine) following = null; }
  }

  async function followed(mine: AbortController): Promise<void> {
    while (row && view && live(view) && mine === reading && !signal?.aborted) {
      try {
        const next = await sessionsApi.control({ session_key: key(), after_revision: view.revision }, mine.signal);
        if (mine !== reading) return;
        take(next, true);
      } catch (failure) {
        if (mine !== reading || mine.signal.aborted) return;
        lost(failure);
        return;
      }
    }
  }

  function lost(failure: unknown): void { view = null; error = failure; handle?.setRunning(false); receive(); paint(); }

  async function load(): Promise<void> {
    const mine = reading;
    try {
      const next = await sessionsApi.control({ session_key: key() }, mine.signal);
      if (mine === reading) take(next, true);
    } catch (failure) { if (mine === reading && !mine.signal.aborted) lost(failure); }
  }

  async function send(sessionKey: string, sent: Pick<ComposerSubmission, "text" | "request_id">, replaces?: string): Promise<ComposerOutcome> {
    const message = { session_key: sessionKey, message_id: sent.request_id, text: sent.text };
    try {
      take(await sessionsApi.controlSend({ ...message, ...(replaces ? { replaces } : {}) }));
      if (sessionKey === row?.session_key) toEnd();
      return { state: "sent" };
    } catch (failure) {
      // An answer from the Host is a refusal: nothing was sent. Without one, the Host is asked whether it has the message.
      if ((failure as { status?: number }).status) { void load(); return { state: "failed", message: (failure as Error).message }; }
      return { state: "unknown", check: async () => {
        try {
          const now = await sessionsApi.control({ session_key: sessionKey });
          take(now, true);
          return now.delivered === sent.request_id || now.messages.some(one => one.message_id === sent.request_id) ? "sent" : "not-sent";
        } catch { return "unknown"; }
      } };
    }
  }

  async function act(action: string, messageId?: string, unasked = false): Promise<void> {
    if (!row || busy) return;
    const session_key = key();
    busy = action;
    paint();
    try {
      switch (action) {
        case "reload": await load(); break;
        case "resume": {
          const next = await sessionsApi.controlOpen({ session_key });
          if (!next.failure && next.state !== "away") { resumed.add(session_key); focusInput = true; stopped = false; }
          take(next);
          if (resumed.has(session_key)) toEnd();
          break;
        }
        case "stop": case "kill": halted = true; take(await sessionsApi.controlStop({ session_key, ...(action === "kill" ? { force: true } : {}) })); break;
        case "allow": case "deny": if (view?.ask) take(await sessionsApi.controlAnswer({ session_key, ask_id: view.ask.ask_id, decision: action })); break;
        case "check": if (messageId) take(await sessionsApi.controlCheck({ session_key, message_id: messageId })); break;
        case "resend": {
          const lostMessage = view?.messages.find(message => message.message_id === messageId);
          if (!lostMessage) break;
          const outcome = await send(session_key, { text: lostMessage.text, request_id: crypto.randomUUID() }, lostMessage.message_id);
          if (outcome.state === "failed") toastFailure(new Error(outcome.message), outcome.message);
          else resumed.add(session_key);
          receive();
        }
      }
    } catch (failure) {
      if (!unasked) { toastFailure(failure); await load(); }
    } finally {
      busy = "";
      paint();
      look();
    }
  }

  detailEl.addEventListener("click", event => {
    if ((event.target as Element).closest("[data-session-handoff]")) { handoff.toggle(); return; }
    const pressed = (event.target as Element).closest<HTMLButtonElement>("[data-control]");
    if (pressed) void act(pressed.dataset.control!, pressed.dataset.message);
  }, { signal });
  signal?.addEventListener("abort", () => { reading.abort(); offer?.(); offer = null; }, { once: true });

  return {
    view: () => view,
    /** Looks again: another window may have started or stopped it. */
    refresh: load,
    act,
    paint,
    /** The reader was drawn, for this session or for none; its slots are empty again. */
    drawn(next: ExternalSessionRow | null): void {
      if (next?.session_key === row?.session_key) { row = next; paint(); return; }
      reading.abort();
      reading = new AbortController();
      offer?.();
      offer = null;
      row = next; view = null; error = undefined; busy = ""; halted = false; stopped = false; focusInput = false;
      if (next) { paint(); void load(); }
    },
  };
}

export type SessionControlPane = ReturnType<typeof createSessionControl>;
