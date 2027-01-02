import type { ExternalSessionRow } from "@molis-ai/molis-work-contracts/services/sessions";
import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc, icon, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { runBusy } from "../browser-utils.js";
import { api, contextPath } from "../onboarding/state.js";
import { currentProjectId, sessionSelection, sessionsApi, supportsHistory } from "./detail-view.js";
import { editNote, noteInput, roundPath } from "./organize-draft.js";
import { button, eligible, pickChoices, pickLabel, pickRows, showNote, transcript, type SessionConfig, type SessionJourney } from "./organize-view.js";

interface Options {
  projectId: string;
  rows: () => readonly ExternalSessionRow[];
  more: () => (() => Promise<{ rows: ExternalSessionRow[]; more: boolean; revision: number }>) | undefined;
  reloadScope: () => Promise<void>;
  changed: () => void;
}

type Actions = Record<string, (btn: HTMLButtonElement) => void | Promise<void>>;

interface DialogCtx {
  readonly projectId: string;
  readonly query: string;
  readonly options: Options;
  readonly single?: ExternalSessionRow;
  readonly resumeId?: string;
  readonly dialog: HTMLDialogElement;
  readonly label: string;
  readonly available: Map<string, ExternalSessionRow>;
  more: (() => Promise<{ rows: ExternalSessionRow[]; more: boolean; revision: number }>) | undefined;
  dismiss: () => void;
  selection: Set<string> | undefined;
  project: string;
  reading: string | undefined;
  retry: SessionJourney | undefined;
  settings: SessionConfig;
  editor: ReturnType<typeof editNote> | undefined;
  timer: number;
  resumePoll: (() => void) | undefined;
  locked: boolean;
  readonly config: () => Promise<SessionConfig>;
  readonly alive: () => boolean;
  readonly finish: (update?: boolean) => void;
  readonly invalidateOwner: () => void;
  readonly refreshOwner: () => Promise<void>;
}

const t = globalThis.t;
const heading = () => t.text("workbench.sessions.organize");
const closeButton = () => button("close", t.text("common.control.close"));
const cancelButton = () => button("close", t.text("common.control.cancel"));
const errorMessage = (error: unknown) => molisWorkRequest.text(error, t.text("workbench.context-onboarding.request-failed-try-again"));
const loading = (label = t.text("workbench.sessions.source-reading")) => `<p class="mw-loading" role="status">${esc(label)}</p>`;
const readJourney = (ctx: DialogCtx, id: string) => api<SessionJourney>(roundPath(id) + ctx.query);
const reopenJourney = (id: string) => api<SessionJourney>(roundPath(id) + "/reopen", {});

function renderScreen(ctx: DialogCtx, title: string, body: string, footer: string, actions: Actions = {}, close: () => void = ctx.finish) {
  clearTimeout(ctx.timer);
  ctx.resumePoll = undefined;
  ctx.dismiss = close;
  const shell = document.createElement("div");
  shell.className = "mw-form mw-dialog__shell";
  const x = renderButton({
    variant: "ghost", size: "icon", icon: "x", iconOnly: true, label: t.text("common.control.close"),
    className: "mw-dialog__close", attrs: { "data-organize": "close" },
  });
  shell.innerHTML = `<header class="mw-form__header"><h2 id="${ctx.label}" tabindex="-1">${esc(title)}</h2>${x}</header>
    <div class="mw-form__body">${body}<p role="alert" class="so-error" hidden></p></div>
    <footer class="mw-form__footer">${footer}</footer>`;
  ctx.dialog.replaceChildren(shell);
  if (!ctx.dialog.open) ctx.dialog.showModal();
  shell.querySelector("h2")!.focus({ preventScroll: true });
  const visible = () => ctx.alive() && shell.isConnected;
  const problem = (message: string) => {
    if (!visible()) return;
    const line = shell.querySelector<HTMLElement>(".so-error")!;
    line.textContent = message;
    line.hidden = false;
    line.scrollIntoView({ block: "nearest" });
  };
  shell.onclick = async (event) => {
    const btn = (event.target as Element).closest<HTMLButtonElement>("button[data-organize]");
    if (!btn || btn.disabled || ctx.locked || !visible()) return;
    const key = btn.dataset.organize!;
    if (key === "close") return close();
    try { await actions[key]?.(btn); } catch (error) { problem(errorMessage(error)); }
  };
  return { shell, visible, problem };
}

// Keep the actual inputs, selection, scroll position and keyboard target while checking a source or permission.
function backTo(ctx: DialogCtx, btn: HTMLButtonElement) {
  const previous = ctx.dialog.firstElementChild!;
  const body = previous.querySelector(".mw-form__body")!;
  const top = body.scrollTop, close = ctx.dismiss;
  return () => {
    ctx.dialog.replaceChildren(previous);
    ctx.dismiss = close;
    body.scrollTop = top;
    btn.focus({ preventScroll: true });
  };
}

function showGrantScreen(ctx: DialogCtx, btn: HTMLButtonElement) {
  const back = backTo(ctx, btn);
  renderScreen(ctx, t.text("workbench.sessions.organize-permission"),
    `<p>${t("workbench.sessions.organize-scope", { project: ctx.project })}</p><p class="so-hint">${t("workbench.sessions.organize-permit-note")}</p>`,
    cancelButton() + button("permit", t.text("workbench.sessions.organize-permit"), true), {
      permit: async (target) => {
        ctx.locked = true;
        try {
          await runBusy(target, async () => {
            const updated = await sessionsApi.projectAiReadSet(ctx.projectId, { allowed: true });
            if (!ctx.alive()) return;
            if (updated.project.project_id === ctx.projectId && updated.allowed) await ctx.options.reloadScope();
            if (ctx.alive()) await pickSessions(ctx);
          });
        } finally { ctx.locked = false; }
      },
    }, back);
}

async function cancelReading(ctx: DialogCtx) {
  const id = ctx.reading;
  ctx.reading = undefined;
  if (!id) return pickSessions(ctx);
  const view = renderScreen(ctx, heading(), loading(), closeButton());
  try {
    await reopenJourney(id);
    if (view.visible()) await pickSessions(ctx);
  } catch (error) {
    if (!view.visible()) return;
    ctx.reading = id;
    renderScreen(ctx, heading(), esc(errorMessage(error)), closeButton() + button("abort", t.text("workbench.sessions.organize-stop")), { abort: () => cancelReading(ctx) });
  }
}

function showProgressScreen(ctx: DialogCtx, saving: boolean) {
  if (saving) return renderScreen(ctx, heading(), loading(t.text("workbench.sessions.organize-saving")), closeButton());
  return renderScreen(ctx, heading(), loading(t.text("workbench.sessions.organize-reading", { count: ctx.selection!.size })),
    button("abort", t.text("workbench.sessions.organize-stop")), { abort: () => cancelReading(ctx) }, () => void cancelReading(ctx));
}

function completeOrganize(ctx: DialogCtx) {
  ctx.finish(false);
  ctx.options.changed();
  window.molisToast?.(t.text("workbench.sessions.organize-done"), { tone: "success" });
}

async function pickSessions(ctx: DialogCtx, previous?: SessionJourney, warning = "") {
  const view = renderScreen(ctx, heading(), loading(), closeButton());
  try {
    const [scope, configResult] = await Promise.all([sessionsApi.scopeRead(false), ctx.config()]);
    if (!view.visible()) return;
    ctx.settings = configResult;
    const permit = scope.project_ai_reads.find((p) => p.current && p.project.project_id === ctx.projectId);
    if (!permit) {
      renderScreen(ctx, heading(), t("workbench.sessions.organize-changed"), closeButton());
      return;
    }
    ctx.project = permit.project.display_name;
    const inScope = (row: ExternalSessionRow) => eligible(row, ctx.projectId)
      && scope.sources.some((s) => s.allowed && s.entry_id === row.identity.entry_id && s.location_key === row.identity.location_key);
    const rows = new Map([...ctx.available].filter(([, row]) => inScope(row)));
    // On resume the previous selection may be outside today's search or list page. Read only project metadata.
    if (ctx.resumeId && !ctx.single && ctx.selection?.size) {
      const missing = new Set([...ctx.selection].filter((key) => !rows.has(key)));
      let cursor: string | null = null;
      while (missing.size) {
        const page = await sessionsApi.list({ view: "project", cursor });
        if (!view.visible()) return;
        for (const row of page.sessions) if (missing.delete(row.session_key) && inScope(row)) rows.set(row.session_key, row);
        if (!page.next_cursor || cursor === page.next_cursor) break;
        cursor = page.next_cursor;
      }
    }
    if (!rows.size) {
      renderScreen(ctx, heading(), esc(warning || t.text("workbench.sessions.organize-none")), closeButton());
      return;
    }
    ctx.selection ??= new Set(ctx.single ? [ctx.single.session_key] : []);
    for (const key of ctx.selection) if (!rows.has(key)) {
      ctx.selection.delete(key);
      warning = t.text("workbench.sessions.organize-changed");
    }
    ctx.retry = previous;
    const chosen = ctx.selection;
    // Keep a failed selection intact until the person unchecks the session that has no transcript.
    const ready = () => !!chosen.size && permit.allowed && ctx.settings.ai_available && [...chosen].every(key => supportsHistory(rows.get(key)!));
    const form = renderScreen(ctx, heading(), pickRows([...rows.values()], chosen, ctx.project, permit.allowed, ctx.settings.ai_available)
      + (ctx.more ? button("more", t.text("workbench.sessions.load-more")) : ""),
    cancelButton() + button("run", pickLabel(chosen.size), true, !ready()), {
      grant: (btn) => showGrantScreen(ctx, btn),
      run: () => { if (ready()) return startOrganize(ctx, permit.revision, scope.scope_revision, rows); },
      refresh: () => pickSessions(ctx, previous),
      more: (btn) => runBusy(btn, async () => {
        if (!ctx.more) return;
        const page = await ctx.more();
        if (!form.visible()) return;
        if (page.revision !== scope.scope_revision) {
          ctx.invalidateOwner();
          void ctx.refreshOwner();
          return;
        }
        const extra = page.rows.filter((row) => !ctx.available.has(row.session_key) && inScope(row));
        for (const row of extra) { rows.set(row.session_key, row); ctx.available.set(row.session_key, row); }
        const list = form.shell.querySelector<HTMLElement>("[data-org-list]")!;
        const first = list.children.length;
        list.insertAdjacentHTML("beforeend", pickChoices(extra, chosen));
        list.querySelector<HTMLInputElement>(`label:nth-child(n+${first + 1}) input:enabled`)?.focus();
        if (!page.more) { ctx.more = undefined; btn.remove(); }
      }),
    });
    if (warning) form.problem(warning);
    form.shell.onchange = (event) => {
      const box = event.target;
      if (!(box instanceof HTMLInputElement) || !box.dataset.org) return;
      const row = rows.get(box.dataset.org);
      if (!row || box.disabled) return;
      if (box.checked) chosen.add(box.dataset.org); else chosen.delete(box.dataset.org);
      if (!box.checked && !supportsHistory(row)) box.disabled = true;
      const run = form.shell.querySelector<HTMLButtonElement>('[data-organize="run"]')!;
      run.disabled = !ready();
      run.querySelector('[data-slot="button-label"]')!.textContent = pickLabel(chosen.size);
    };
  } catch (error) {
    if (view.visible()) renderScreen(ctx, heading(), esc(errorMessage(error)), closeButton() + button("retry", t.text("common.control.retry")), { retry: () => pickSessions(ctx, previous) });
  }
}

async function startOrganize(ctx: DialogCtx, revision: number, scopeRevision: number, rows: ReadonlyMap<string, ExternalSessionRow>) {
  const keys = [...ctx.selection!];
  if (!keys.length || !ctx.settings.ai_available) return;
  const view = showProgressScreen(ctx, false);
  try {
    const scope = await sessionsApi.scopeRead(false);
    if (!view.visible()) return;
    if (scope.scope_revision !== scopeRevision || !scope.project_ai_reads.some((p) => p.current && p.project.project_id === ctx.projectId && p.allowed && p.revision === revision)) {
      return pickSessions(ctx, undefined, t.text("workbench.sessions.organize-changed"));
    }
    const retry = ctx.retry;
    const resume = retry?.phase === "failed" && !retry.adoption && !retry.requires_reselection && !retry.failure?.code.startsWith("sessions.")
      && retry.session_keys.length === keys.length && retry.session_keys.every((key) => ctx.selection!.has(key)) ? retry.id : undefined;
    const id = resume ?? crypto.randomUUID();
    if (!resume) {
      await api(contextPath, { id, project_id: ctx.projectId });
      if (!view.visible()) return;
      await api(roundPath(id) + "/selection", sessionSelection(keys, {
        scope_revision: scopeRevision, permit_revision: revision,
        attribution_revisions: keys.map((key) => rows.get(key)!.attribution_revision),
      }));
      if (!view.visible()) return;
    }
    ctx.reading = id;
    await api(roundPath(id) + "/start", {});
    if (view.visible()) await checkJourney(ctx, id);
  } catch (error) {
    if (!view.visible()) return;
    if (ctx.reading) await checkJourney(ctx, ctx.reading, false, errorMessage(error));
    else await pickSessions(ctx, undefined, errorMessage(error));
  }
}

async function checkJourney(ctx: DialogCtx, id: string, saving = false, warning = "") {
  ctx.resumePoll = undefined;
  const shell = ctx.dialog.firstElementChild!;
  const visible = () => ctx.alive() && shell.isConnected;
  try {
    const journey = await readJourney(ctx, id);
    if (!visible()) return;
    if (journey.id !== id || journey.project_id !== ctx.projectId || !journey.session_keys?.length) {
      renderScreen(ctx, heading(), esc(t.text("workbench.sessions.organize-changed")), closeButton());
      return;
    }
    ctx.selection = new Set(journey.session_keys);
    ctx.project = journey.project_title || ctx.project;
    const adopting = journey.phase === "adopting";
    if (journey.phase === "reading" || adopting) {
      ctx.reading = adopting ? undefined : id;
      if (adopting ? !shell.hasAttribute("data-saving") : !shell.querySelector('[data-organize="abort"]')) {
        const view = showProgressScreen(ctx, adopting);
        if (adopting) view.shell.dataset.saving = "";
      }
      ctx.resumePoll = () => { clearTimeout(ctx.timer); void checkJourney(ctx, id, adopting); };
      if (!document.hidden) ctx.timer = window.setTimeout(ctx.resumePoll, 1200);
      return;
    }
    ctx.reading = undefined;
    if (journey.phase === "complete" && saving) return completeOrganize(ctx);
    if (journey.phase === "selecting" || (journey.phase === "failed" && !journey.adoption)) {
      await pickSessions(ctx, journey, journey.error || warning);
      return;
    }
    reviewJourney(ctx, journey, warning);
  } catch (error) {
    if (!visible()) return;
    const message = saving ? t("workbench.sessions.organize-unknown") : esc(errorMessage(error));
    const label = saving ? t.text("workbench.sessions.organize-check-save") : t.text("workbench.sessions.organize-check");
    renderScreen(ctx, heading(), `<p role="alert">${message}</p>`, (ctx.reading ? button("abort", t.text("workbench.sessions.organize-stop")) : closeButton())
      + button("check", label, true), { abort: () => cancelReading(ctx), check: () => checkJourney(ctx, id, saving, warning) });
  }
}

async function saveJourney(ctx: DialogCtx, journey: SessionJourney, btn: HTMLButtonElement) {
  const shell = ctx.dialog.firstElementChild as HTMLElement;
  const body = shell.querySelector<HTMLElement>(".mw-form__body")!;
  ctx.locked = body.inert = true;
  try {
    await runBusy(btn, async () => {
      if (ctx.editor && !await ctx.editor.flush()) return;
      if (!ctx.alive() || !shell.isConnected) return;
      const input = ctx.editor?.payload() ?? noteInput(journey.summary!, journey.documents_taker || "");
      ctx.editor?.dispose();
      ctx.editor = undefined;
      let warning = "";
      try {
        const reply = await api<SessionJourney>(roundPath(journey.id) + "/adopt", input);
        if (!ctx.alive()) return;
        if (reply.phase === "complete" && reply.id === journey.id && reply.project_id === ctx.projectId) return completeOrganize(ctx);
        warning = reply.error || "";
      } catch (error) { warning = errorMessage(error); }
      // Lost acknowledgements and partial adoption both require reading the original round before another write.
      if (ctx.alive()) await checkJourney(ctx, journey.id, true, warning);
    });
  } finally { ctx.locked = body.inert = false; }
}

async function openProofScreen(ctx: DialogCtx, note: NonNullable<SessionJourney["summary"]>, btn: HTMLButtonElement) {
  const item = note.items[Number(btn.dataset.index)]!;
  const ref = note.references.find((r) => r.label === item.label)!;
  const back = backTo(ctx, btn);
  const proof = renderScreen(ctx, ref.title, loading(), button("back", t.text("workbench.sessions.organize-return"), true), { back }, back);
  const body = proof.shell.querySelector<HTMLElement>(".mw-form__body")!;
  try {
    const history = await sessionsApi.history({ session_key: ref.session_key, from: { around: item.position } });
    if (!proof.visible()) return;
    if (history.session_key !== ref.session_key || !eligible(history.session, ctx.projectId)) {
      body.textContent = t.text("workbench.sessions.organize-changed");
      return;
    }
    body.innerHTML = transcript(history, item);
    const entry = body.querySelector(".mw-transcript__log")?.children[history.entries.findIndex((e) => e.position === item.position)];
    if (!entry) return;
    const text = entry.querySelector(".mw-turn__text, code") ?? entry;
    const words = text.textContent ?? "";
    const at = words.indexOf(item.quote);
    if (at < 0) return;
    const mark = document.createElement("mark");
    mark.className = "mw-transcript__hit";
    mark.textContent = item.quote;
    text.replaceChildren(words.slice(0, at), mark, words.slice(at + item.quote.length));
    mark.scrollIntoView({ block: "center" });
  } catch (error) { if (proof.visible()) body.textContent = errorMessage(error); }
}

function reviewJourney(ctx: DialogCtx, journey: SessionJourney, warning: string) {
  const note = journey.summary;
  const complete = journey.phase === "complete";
  const editable = journey.phase === "review" && !journey.adoption;
  const reselect = async () => {
    await reopenJourney(journey.id);
    if (ctx.alive()) await pickSessions(ctx);
  };
  if (!note?.items?.length || note.items.some((i) => !note.references.some((r) => r.label === i.label && journey.session_keys.includes(r.session_key)))) {
    const message = journey.error || (note?.kept === "truncated" ? t.text("common.model.answer-truncated")
      : note?.kept || note?.items?.length ? t.text("workbench.sessions.organize-unverified") : t.text("workbench.sessions.organize-empty"));
    const raw = note?.kept ? `<details><summary>${t("workbench.sessions.organize-raw")}</summary><p class="so-content">${esc(note.body)}</p></details>` : "";
    renderScreen(ctx, heading(), `<p role="status">${esc(message)}</p>${raw}`, closeButton() + (editable ? button("pick", t.text("workbench.sessions.organize-reselect")) : ""), { pick: reselect });
    return;
  }
  const takers = ctx.settings.document_takers;
  const receiver = takers.length === 1 ? takers[0]!.plugin_id : journey.documents_taker || "";
  const title = complete ? t.text("workbench.sessions.organize-saved") : t.text("workbench.sessions.organize-review");
  const footer = complete ? closeButton() : editable
    ? button("discard", t.text("workbench.sessions.organize-discard")) + button("save", t.text("workbench.sessions.organize-save"), true)
    : closeButton() + button("save", t.text("workbench.sessions.organize-retry-save"), true);
  const view = renderScreen(ctx, title, showNote(note, ctx.project, editable, takers, receiver), footer, {
    proof: (btn) => openProofScreen(ctx, note, btn),
    discard: (btn) => {
      const back = backTo(ctx, btn);
      renderScreen(ctx, t.text("workbench.sessions.organize-discard"), t("workbench.sessions.organize-discard-note"),
        cancelButton() + renderButton({ label: t.text("workbench.sessions.organize-discard"), variant: "danger", size: "md", attrs: { "data-organize": "discard" } }), {
          discard: async (target) => {
            ctx.locked = true;
            try {
              await runBusy(target, async () => {
                ctx.editor?.dispose();
                await reopenJourney(journey.id);
                if (ctx.alive()) ctx.finish();
              });
            } finally { ctx.locked = false; }
          },
        }, back);
    },
    draft: async (btn) => { await runBusy(btn, () => ctx.editor!.flush()); },
    "close-unsaved": () => ctx.finish(),
    save: (btn) => saveJourney(ctx, journey, btn),
  }, async () => {
    ctx.locked = view.shell.inert = true;
    let saved = false;
    try {
      saved = !ctx.editor || await ctx.editor.flush();
      if (saved && view.visible()) ctx.finish();
    } finally {
      ctx.locked = view.shell.inert = false;
      if (!saved && view.visible()) {
        view.shell.querySelector<HTMLButtonElement>('[data-draft-error] [data-organize="draft"], [data-draft-error] [data-organize="close-unsaved"]')?.focus({ preventScroll: true });
      }
    }
  });
  if (editable) ctx.editor = editNote(view.shell, journey, takers, receiver, ctx.alive, () => {
    ctx.editor?.dispose();
    ctx.editor = undefined;
    renderScreen(ctx, heading(), t("workbench.sessions.organize-changed"), closeButton());
  });
  if (journey.error || warning) view.problem(journey.error || warning);
}

async function resumeOrganize(ctx: DialogCtx, id: string) {
  const view = renderScreen(ctx, heading(), loading(), closeButton());
  try {
    ctx.settings = await ctx.config();
    if (view.visible()) await checkJourney(ctx, id);
  } catch (error) {
    if (view.visible()) renderScreen(ctx, heading(), esc(errorMessage(error)), closeButton() + button("retry", t.text("common.control.retry")), { retry: () => resumeOrganize(ctx, id) });
  }
}

function openOrganizerDialog(owner: {
  projectId: string;
  query: string;
  options: Options;
  config: () => Promise<SessionConfig>;
  current: () => boolean;
  clearActive: () => void;
  invalidateOwner: () => void;
  refreshOwner: () => Promise<void>;
}, single?: ExternalSessionRow, resumeId?: string) {
  const trigger = document.activeElement;
  const dialog = document.createElement("dialog");
  dialog.className = "mw-dialog mw-dialog--form sessions-organizer";
  dialog.dataset.sessionsOrganizer = "";
  const label = "so-" + crypto.randomUUID();
  dialog.setAttribute("aria-labelledby", label);
  document.body.append(dialog);
  const finish = (update = true) => {
    clearTimeout(ctx.timer);
    document.removeEventListener("visibilitychange", onVisibility);
    ctx.editor?.dispose();
    dialog.close();
    dialog.remove();
    owner.clearActive();
    if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    if (update && owner.current()) void owner.refreshOwner();
  };
  const ctx: DialogCtx = {
    projectId: owner.projectId, query: owner.query, options: owner.options, single, resumeId, dialog, label,
    available: new Map((single ? [single] : owner.options.rows()).map((row) => [row.session_key, row])),
    more: single ? undefined : owner.options.more(),
    dismiss: finish, selection: undefined, project: "", reading: undefined, retry: undefined,
    settings: undefined as unknown as SessionConfig, editor: undefined, timer: 0, resumePoll: undefined, locked: false,
    config: owner.config, alive: () => dialog.open && owner.current(), finish,
    invalidateOwner: owner.invalidateOwner, refreshOwner: owner.refreshOwner,
  };
  function onVisibility() {
    if (document.hidden) {
      clearTimeout(ctx.timer);
      if (ctx.editor && !ctx.locked) void ctx.editor.flush();
    } else if (ctx.alive()) ctx.resumePoll?.();
  }
  document.addEventListener("visibilitychange", onVisibility);
  dialog.oncancel = (event) => { event.preventDefault(); if (!ctx.locked) ctx.dismiss(); };
  dialog.onkeydown = (event) => {
    event.stopPropagation();
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !composing(event)) {
      event.preventDefault();
      dialog.querySelector<HTMLButtonElement>('[data-organize="save"], [data-organize="run"]')?.click();
    }
  };
  if (resumeId) void resumeOrganize(ctx, resumeId);
  else void pickSessions(ctx);
  return {
    invalidate() {
      const id = ctx.reading;
      finish(false);
      if (id) void reopenJourney(id).catch(() => { /* A revoked or switched project cannot receive a late result. */ });
    },
  };
}

export function createSessionOrganizer(root: HTMLElement, options: Options) {
  const { projectId } = options;
  const query = "?project=" + encodeURIComponent(projectId);
  const config = () => api<SessionConfig>(contextPath + query + "&sessions=1");
  const current = () => !disposed && !!projectId && currentProjectId() === projectId && root.isConnected;
  const notes = () => root.querySelector<HTMLElement>("[data-sessions-notes]");
  let disposed = false, stamp = 0;
  let active: ReturnType<typeof openOrganizerDialog> | undefined;
  let pointers: SessionConfig | undefined;

  function renderLinks(words: string) {
    const el = notes();
    if (!el) return;
    el.hidden = !words;
    if (el.innerHTML !== words) el.innerHTML = words;
  }
  async function refresh() {
    const request = ++stamp;
    if (!current()) return renderLinks("");
    try {
      const result = await config();
      if (!current() || request !== stamp) return;
      pointers = result;
      const link = (key: string, label: string) => `<button type="button" class="mw-btn mw-btn--link so-open" data-organize="${key}">${icon("note")}<span>${label}</span>${icon("chevron-right")}</button>`;
      renderLinks((result.resume ? link("resume", t("workbench.sessions.organize-resume")) : "")
        + (result.saved ? link("saved", t("workbench.sessions.organize-saved")) : ""));
    } catch (error) {
      if (current() && request === stamp) renderLinks(`<span role="alert">${esc(errorMessage(error))}</span> ${button("refresh", t.text("common.control.retry"))}`);
    }
  }
  const owner = {
    projectId, query, options, config, current,
    clearActive: () => { active = undefined; },
    invalidateOwner: () => invalidate(),
    refreshOwner: refresh,
  };
  function onClick(event: Event) {
    const target = (event.target as Element).closest<HTMLElement>("[data-sessions-notes] [data-organize]");
    if (!target || !current() || active) return;
    const key = target.dataset.organize;
    if (key === "refresh") return void refresh();
    const id = key === "resume" || key === "saved" ? pointers?.[key]?.id : undefined;
    if (id) active = openOrganizerDialog(owner, undefined, id);
  }
  root.addEventListener("click", onClick);

  function invalidate() {
    active?.invalidate();
    stamp++;
    pointers = undefined;
    renderLinks("");
  }

  return {
    refresh,
    open(row?: ExternalSessionRow) { if (current() && !active) active = openOrganizerDialog(owner, row); },
    invalidate,
    dispose() {
      disposed = true;
      root.removeEventListener("click", onClick);
      invalidate();
    },
  };
}
