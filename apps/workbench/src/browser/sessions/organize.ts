import type { ExternalSessionRow } from "@molis-ai/molis-work-contracts/services/sessions";
import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc, icon, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { api, contextPath } from "../onboarding/api.js";
import { runBusy } from "../busy.js";
import { currentProjectId, sessionsApi } from "./api.js";
import { editNote, noteInput, roundPath } from "./organize-draft.js";
import { button, eligible, pickLabel, pickRows, pickChoices, showNote, transcript, type SessionConfig, type SessionJourney } from "./organize-view.js";

interface Options {
  projectId: string;
  rows: () => readonly ExternalSessionRow[];
  more: () => (() => Promise<{ rows: ExternalSessionRow[]; more: boolean; revision: number }>) | undefined;
  reloadScope: () => Promise<void>;
  changed: () => void;
}

const t = globalThis.t;
const heading = () => t.text("workbench.sessions.organize");
const closeButton = () => button("close", t.text("common.control.close"));
const cancelButton = () => button("close", t.text("common.control.cancel"));
const errorMessage = (error: unknown) => molisWorkRequest.text(error, t.text("workbench.context-onboarding.request-failed-try-again"));
const loading = (label = t.text("workbench.sessions.source-reading")) => `<p class="mw-loading" role="status">${esc(label)}</p>`;

export function createSessionOrganizer(root: HTMLElement, options: Options) {
  const { projectId } = options;
  const query = "?project=" + encodeURIComponent(projectId);
  const config = () => api<SessionConfig>(contextPath + query + "&sessions=1");
  const current = () => !disposed && !!projectId && currentProjectId() === projectId && root.isConnected;
  const notes = () => root.querySelector<HTMLElement>("[data-sessions-notes]");
  let disposed = false, stamp = 0;
  let active: ReturnType<typeof openDialog> | undefined;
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
      renderLinks((result.resume ? link("resume", t("workbench.sessions.organize-resume")) : "") +
        (result.saved ? link("saved", t("workbench.sessions.organize-saved")) : ""));
    } catch (error) {
      if (current() && request === stamp) renderLinks(`<span role="alert">${esc(errorMessage(error))}</span> ${button("refresh", t.text("common.control.retry"))}`);
    }
  }

  function onClick(event: Event) {
    const target = (event.target as Element).closest<HTMLElement>("[data-sessions-notes] [data-organize]");
    if (!target || !current() || active) return;
    const key = target.dataset.organize;
    if (key === "refresh") return void refresh();
    const id = key === "resume" || key === "saved" ? pointers?.[key]?.id : undefined;
    if (id) active = openDialog(undefined, id);
  }
  root.addEventListener("click", onClick);

  function openDialog(single?: ExternalSessionRow, resumeId?: string) {
    const trigger = document.activeElement;
    const available = new Map((single ? [single] : options.rows()).map(row => [row.session_key, row]));
    let more = single ? undefined : options.more();
    const dialog = document.createElement("dialog");
    dialog.className = "mw-dialog mw-dialog--form sessions-organizer";
    dialog.dataset.sessionsOrganizer = "";
    const label = "so-" + crypto.randomUUID();
    dialog.setAttribute("aria-labelledby", label);
    document.body.append(dialog);
    const alive = () => dialog.open && current();
    let dismiss: () => void = finish;
    let selection: Set<string> | undefined;
    let project = "", reading: string | undefined, retry: SessionJourney | undefined;
    let settings: SessionConfig;
    let editor: ReturnType<typeof editNote> | undefined;
    let timer = 0, resumePoll: (() => void) | undefined;
    let locked = false;

    function onVisibility() {
      if (document.hidden) {
        clearTimeout(timer);
        if (editor && !locked) void editor.flush();
      } else if (alive()) resumePoll?.();
    }
    document.addEventListener("visibilitychange", onVisibility);

    function finish(update = true) {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      editor?.dispose();
      dialog.close();
      dialog.remove();
      active = undefined;
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
      if (update && current()) void refresh();
    }
    dialog.oncancel = event => { event.preventDefault(); if (!locked) dismiss(); };
    dialog.onkeydown = event => {
      event.stopPropagation();
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !composing(event)) {
        event.preventDefault();
        dialog.querySelector<HTMLButtonElement>('[data-organize="save"], [data-organize="run"]')?.click();
      }
    };

    type Actions = Record<string, (btn: HTMLButtonElement) => void | Promise<void>>;
    function screen(title: string, body: string, footer: string, actions: Actions = {}, close: () => void = finish) {
      clearTimeout(timer);
      resumePoll = undefined;
      dismiss = close;
      const shell = document.createElement("div");
      shell.className = "mw-form mw-dialog__shell";
      const x = renderButton({ variant: "ghost", size: "icon", icon: "x", iconOnly: true, label: t.text("common.control.close"),
        className: "mw-dialog__close", attrs: { "data-organize": "close" } });
      shell.innerHTML = `<header class="mw-form__header"><h2 id="${label}" tabindex="-1">${esc(title)}</h2>${x}</header>
        <div class="mw-form__body">${body}<p role="alert" class="so-error" hidden></p></div>
        <footer class="mw-form__footer">${footer}</footer>`;
      dialog.replaceChildren(shell);
      if (!dialog.open) dialog.showModal();
      shell.querySelector("h2")!.focus({ preventScroll: true });
      const visible = () => alive() && shell.isConnected;
      const problem = (message: string) => {
        if (!visible()) return;
        const line = shell.querySelector<HTMLElement>(".so-error")!;
        line.textContent = message;
        line.hidden = false;
        line.scrollIntoView({ block: "nearest" });
      };
      shell.onclick = async event => {
        const btn = (event.target as Element).closest<HTMLButtonElement>("button[data-organize]");
        if (!btn || btn.disabled || locked || !visible()) return;
        const key = btn.dataset.organize!;
        if (key === "close") return close();
        try { await actions[key]?.(btn); } catch (error) { problem(errorMessage(error)); }
      };
      return { shell, visible, problem };
    }

    // Keep the actual inputs, selection, scroll position and keyboard target while checking a source or permission.
    function backTo(btn: HTMLButtonElement) {
      const previous = dialog.firstElementChild!;
      const body = previous.querySelector(".mw-form__body")!;
      const top = body.scrollTop, close = dismiss;
      return () => {
        dialog.replaceChildren(previous);
        dismiss = close;
        body.scrollTop = top;
        btn.focus({ preventScroll: true });
      };
    }

    function grant(btn: HTMLButtonElement) {
      const back = backTo(btn);
      screen(t.text("workbench.sessions.organize-permission"),
        `<p>${t("workbench.sessions.organize-scope", { project })}</p><p class="so-hint">${t("workbench.sessions.organize-permit-note")}</p>`,
        cancelButton() + button("permit", t.text("workbench.sessions.organize-permit"), true), {
          permit: async target => {
            locked = true;
            try {
              await runBusy(target, async () => {
                const updated = await sessionsApi.projectAiReadSet(projectId, { allowed: true });
                if (!alive()) return;
                if (updated.project.project_id === projectId && updated.allowed) await options.reloadScope();
                if (alive()) await pick();
              });
            } finally { locked = false; }
          },
        }, back);
    }

    async function pick(previous?: SessionJourney, warning = "") {
      const view = screen(heading(), loading(), closeButton());
      try {
        const [scope, configResult] = await Promise.all([sessionsApi.scopeRead(false), config()]);
        if (!view.visible()) return;
        settings = configResult;
        const permit = scope.project_ai_reads.find(p => p.current && p.project.project_id === projectId);
        if (!permit) {
          screen(heading(), t("workbench.sessions.organize-changed"), closeButton());
          return;
        }
        project = permit.project.display_name;
        const inScope = (row: ExternalSessionRow) => eligible(row, projectId) &&
          scope.sources.some(s => s.allowed && s.entry_id === row.identity.entry_id && s.location_key === row.identity.location_key);
        const rows = new Map([...available].filter(([, row]) => inScope(row)));
        // On resume the previous selection may be outside today's search or list page. Read only project metadata.
        if (resumeId && !single && selection?.size) {
          const missing = new Set([...selection].filter(key => !rows.has(key)));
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
          screen(heading(), esc(warning || t.text("workbench.sessions.organize-none")), closeButton());
          return;
        }
        selection ??= new Set(single ? [single.session_key] : []);
        for (const key of selection) if (!rows.has(key)) {
          selection.delete(key);
          warning = t.text("workbench.sessions.organize-changed");
        }
        retry = previous;
        const chosen = selection;
        const ready = () => !!chosen.size && permit.allowed && settings.ai_available;
        const form = screen(heading(), pickRows([...rows.values()], chosen, project, permit.allowed, settings.ai_available) +
          (more ? button("more", t.text("workbench.sessions.load-more")) : ""),
          cancelButton() + button("run", pickLabel(chosen.size), true, !ready()), {
            grant, run: () => start(permit.revision, scope.scope_revision, rows),
            refresh: () => pick(previous),
            more: btn => runBusy(btn, async () => {
              if (!more) return;
              const page = await more();
              if (!form.visible()) return;
              if (page.revision !== scope.scope_revision) {
                invalidate();
                void refresh();
                return;
              }
              const extra = page.rows.filter(row => !available.has(row.session_key) && inScope(row));
              for (const row of extra) {
                rows.set(row.session_key, row);
                available.set(row.session_key, row);
              }
              const list = form.shell.querySelector<HTMLElement>("[data-org-list]")!;
              const first = list.children.length;
              list.insertAdjacentHTML("beforeend", pickChoices(extra, chosen));
              list.children[first]?.querySelector("input")?.focus();
              if (!page.more) { more = undefined; btn.remove(); }
            }),
          });
        if (warning) form.problem(warning);
        form.shell.onchange = event => {
          const box = event.target;
          if (!(box instanceof HTMLInputElement) || !box.dataset.org) return;
          if (box.checked) chosen.add(box.dataset.org); else chosen.delete(box.dataset.org);
          const run = form.shell.querySelector<HTMLButtonElement>('[data-organize="run"]')!;
          run.disabled = !ready();
          run.querySelector('[data-slot="button-label"]')!.textContent = pickLabel(chosen.size);
        };
      } catch (error) {
        if (view.visible()) screen(heading(), esc(errorMessage(error)), closeButton() + button("retry", t.text("common.control.retry")), { retry: () => pick(previous) });
      }
    }

    const read = (id: string) => api<SessionJourney>(roundPath(id) + query);
    const reopen = (id: string) => api<SessionJourney>(roundPath(id) + "/reopen", {});

    async function cancel() {
      const id = reading;
      reading = undefined;
      if (!id) return pick();
      const view = screen(heading(), loading(), closeButton());
      try {
        await reopen(id);
        if (view.visible()) await pick();
      } catch (error) {
        if (!view.visible()) return;
        reading = id;
        screen(heading(), esc(errorMessage(error)), closeButton() + button("abort", t.text("workbench.sessions.organize-stop")), { abort: cancel });
      }
    }

    function progress(saving: boolean) {
      if (saving) return screen(heading(), loading(t.text("workbench.sessions.organize-saving")), closeButton());
      return screen(heading(), loading(t.text("workbench.sessions.organize-reading", { count: selection!.size })),
        button("abort", t.text("workbench.sessions.organize-stop")), { abort: cancel }, () => void cancel());
    }

    async function start(revision: number, scopeRevision: number, rows: ReadonlyMap<string, ExternalSessionRow>) {
      const keys = [...selection!];
      if (!keys.length || !settings.ai_available) return;
      const view = progress(false);
      try {
        const scope = await sessionsApi.scopeRead(false);
        if (!view.visible()) return;
        if (scope.scope_revision !== scopeRevision || !scope.project_ai_reads.some(p => p.current && p.project.project_id === projectId && p.allowed && p.revision === revision)) {
          return pick(undefined, t.text("workbench.sessions.organize-changed"));
        }
        const resume = retry?.phase === "failed" && !retry.adoption && !retry.requires_reselection && !retry.failure?.code.startsWith("sessions.") &&
          retry.session_keys.length === keys.length && retry.session_keys.every(key => selection!.has(key)) ? retry.id : undefined;
        const id = resume ?? crypto.randomUUID();
        if (!resume) {
          await api(contextPath, { id, project_id: projectId });
          if (!view.visible()) return;
          await api(roundPath(id) + "/selection", {
            sources: [{ kind: "sessions", selected: true }], session_keys: keys,
            session_selection: { scope_revision: scopeRevision, permit_revision: revision,
              attribution_revisions: keys.map(key => rows.get(key)!.attribution_revision) },
          });
          if (!view.visible()) return;
        }
        reading = id;
        await api(roundPath(id) + "/start", {});
        if (view.visible()) await check(id);
      } catch (error) {
        if (!view.visible()) return;
        if (reading) await check(reading, false, errorMessage(error));
        else await pick(undefined, errorMessage(error));
      }
    }

    function completed() {
      finish(false);
      options.changed();
      window.molisToast?.(t.text("workbench.sessions.organize-done"), { tone: "success" });
    }

    async function check(id: string, saving = false, warning = "") {
      resumePoll = undefined;
      const shell = dialog.firstElementChild!;
      const visible = () => alive() && shell.isConnected;
      try {
        const journey = await read(id);
        if (!visible()) return;
        if (journey.id !== id || journey.project_id !== projectId || !journey.session_keys?.length) {
          screen(heading(), esc(t.text("workbench.sessions.organize-changed")), closeButton());
          return;
        }
        selection = new Set(journey.session_keys);
        project = journey.project_title || project;
        const adopting = journey.phase === "adopting";
        if (journey.phase === "reading" || adopting) {
          reading = adopting ? undefined : id;
          if (adopting ? !shell.hasAttribute("data-saving") : !shell.querySelector('[data-organize="abort"]')) {
            const view = progress(adopting);
            if (adopting) view.shell.dataset.saving = "";
          }
          resumePoll = () => { clearTimeout(timer); void check(id, adopting); };
          if (!document.hidden) timer = window.setTimeout(resumePoll, 1200);
          return;
        }
        reading = undefined;
        if (journey.phase === "complete" && saving) return completed();
        if (journey.phase === "selecting" || (journey.phase === "failed" && !journey.adoption)) {
          await pick(journey, journey.error || warning);
          return;
        }
        review(journey, warning);
      } catch (error) {
        if (!visible()) return;
        const message = saving ? t("workbench.sessions.organize-unknown") : esc(errorMessage(error));
        const label = saving ? t.text("workbench.sessions.organize-check-save") : t.text("workbench.sessions.organize-check");
        screen(heading(), `<p role="alert">${message}</p>`, (reading ? button("abort", t.text("workbench.sessions.organize-stop")) : closeButton()) +
          button("check", label, true), { abort: cancel, check: () => check(id, saving, warning) });
      }
    }

    async function save(journey: SessionJourney, btn: HTMLButtonElement) {
      const shell = dialog.firstElementChild as HTMLElement;
      const body = shell.querySelector<HTMLElement>(".mw-form__body")!;
      locked = body.inert = true;
      try {
        await runBusy(btn, async () => {
          if (editor && !await editor.flush()) return;
          if (!alive() || !shell.isConnected) return;
          const input = editor?.payload() ?? noteInput(journey.summary!, journey.documents_taker || "");
          editor?.dispose();
          editor = undefined;
          let warning = "";
          try {
            const reply = await api<SessionJourney>(roundPath(journey.id) + "/adopt", input);
            if (!alive()) return;
            if (reply.phase === "complete" && reply.id === journey.id && reply.project_id === projectId) return completed();
            warning = reply.error || "";
          } catch (error) { warning = errorMessage(error); }
          // Lost acknowledgements and partial adoption both require reading the original round before another write.
          if (alive()) await check(journey.id, true, warning);
        });
      } finally { locked = body.inert = false; }
    }

    function review(journey: SessionJourney, warning: string) {
      const note = journey.summary;
      const complete = journey.phase === "complete";
      const editable = journey.phase === "review" && !journey.adoption;
      const reselect = async () => {
        await reopen(journey.id);
        if (alive()) await pick();
      };
      if (!note?.items?.length || note.items.some(i => !note.references.some(r => r.label === i.label && journey.session_keys.includes(r.session_key)))) {
        const message = journey.error || (note?.kept === "truncated" ? t.text("common.model.answer-truncated")
          : note?.kept || note?.items?.length ? t.text("workbench.sessions.organize-unverified") : t.text("workbench.sessions.organize-empty"));
        const raw = note?.kept ? `<details><summary>${t("workbench.sessions.organize-raw")}</summary><p class="so-content">${esc(note.body)}</p></details>` : "";
        screen(heading(), `<p role="status">${esc(message)}</p>${raw}`, closeButton() + (editable ? button("pick", t.text("workbench.sessions.organize-reselect")) : ""), { pick: reselect });
        return;
      }
      const takers = settings.document_takers;
      const receiver = takers.length === 1 ? takers[0]!.plugin_id : journey.documents_taker || "";
      const title = complete ? t.text("workbench.sessions.organize-saved") : t.text("workbench.sessions.organize-review");
      const footer = complete ? closeButton() : editable
        ? button("discard", t.text("workbench.sessions.organize-discard")) + button("save", t.text("workbench.sessions.organize-save"), true)
        : closeButton() + button("save", t.text("workbench.sessions.organize-retry-save"), true);
      const view = screen(title, showNote(note, project, editable, takers, receiver), footer, {
        proof: async btn => {
          const item = note.items[Number(btn.dataset.index)]!;
          const ref = note.references.find(r => r.label === item.label)!;
          const back = backTo(btn);
          const proof = screen(ref.title, loading(), button("back", t.text("workbench.sessions.organize-return"), true), { back }, back);
          const body = proof.shell.querySelector<HTMLElement>(".mw-form__body")!;
          try {
            const history = await sessionsApi.history({ session_key: ref.session_key, from: { around: item.position } });
            if (!proof.visible()) return;
            if (history.session_key !== ref.session_key || !eligible(history.session, projectId)) {
              body.textContent = t.text("workbench.sessions.organize-changed");
              return;
            }
            body.innerHTML = transcript(history, item);
            const entry = body.querySelector(".mw-transcript__log")?.children[history.entries.findIndex(e => e.position === item.position)];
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
        },
        discard: btn => {
          const back = backTo(btn);
          screen(t.text("workbench.sessions.organize-discard"), t("workbench.sessions.organize-discard-note"),
            cancelButton() + renderButton({ label: t.text("workbench.sessions.organize-discard"), variant: "danger", size: "md", attrs: { "data-organize": "discard" } }), {
              discard: async target => {
                locked = true;
                try {
                  await runBusy(target, async () => {
                    editor?.dispose();
                    await reopen(journey.id);
                    if (alive()) finish();
                  });
                } finally { locked = false; }
              },
            }, back);
        },
        draft: async btn => { await runBusy(btn, () => editor!.flush()); },
        save: btn => save(journey, btn),
      }, async () => {
        locked = view.shell.inert = true;
        try {
          if ((!editor || await editor.flush()) && view.visible()) finish();
        } finally { locked = view.shell.inert = false; }
      });
      if (editable) editor = editNote(view.shell, journey, takers, receiver, alive, () => {
        editor?.dispose();
        editor = undefined;
        screen(heading(), t("workbench.sessions.organize-changed"), closeButton());
      });
      if (journey.error || warning) view.problem(journey.error || warning);
    }

    async function resume(id: string) {
      const view = screen(heading(), loading(), closeButton());
      try {
        settings = await config();
        if (view.visible()) await check(id);
      } catch (error) {
        if (view.visible()) screen(heading(), esc(errorMessage(error)), closeButton() + button("retry", t.text("common.control.retry")), { retry: () => resume(id) });
      }
    }
    if (resumeId) void resume(resumeId);
    else void pick();

    return { invalidate() {
      const id = reading;
      finish(false);
      if (id) void reopen(id).catch(() => { /* A revoked or switched project cannot receive a late result. */ });
    } };
  }

  function invalidate() {
    active?.invalidate();
    stamp++;
    pointers = undefined;
    renderLinks("");
  }

  return {
    refresh,
    open(row?: ExternalSessionRow) { if (current() && !active) active = openDialog(row); },
    invalidate,
    dispose() {
      disposed = true;
      root.removeEventListener("click", onClick);
      invalidate();
    },
  };
}
