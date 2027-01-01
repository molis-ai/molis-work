import { connectionSettingsPath } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { listArg, escapeHtml, icon, renderBadge, renderSwitch } from "@molis-ai/molis-work-plugin-sdk/ui";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { renderPermitNote, renderPermitRow, type MwPermitNote } from "@molis-ai/molis-work-design-system/session-sources";
import type { ExternalToolGap } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type { ExternalSessionDirectoryScope, ExternalSessionProjectAiRead, ExternalSessionScopeSource } from "@molis-ai/molis-work-contracts/services/sessions";
import { currentProjectId, nextRovingTab, sessionsApi, type SessionScopeWithMeta, type SessionToolMeta } from "./detail-view.js";
import { sessionMark } from "./mark.js";

const uiText = globalThis.t;

export type ScopeTabId = "tools" | "project_ai_read";

export interface ScopeSheetController {
  open(tab?: ScopeTabId, options?: { overlay?: boolean }): Promise<void>;
  onSaved(listener: (scope: SessionScopeWithMeta) => void, signal?: AbortSignal, permitChanged?: () => void): void;
  notify(scope: SessionScopeWithMeta): void;
}

/** What is certain of a tool: the versions read on a computer, or that none was. */
const triedText = (meta: SessionToolMeta) => [meta.does === "list" ? uiText.text("workbench.sessions.tool-list-only") : "",
  meta.tried ? uiText.text("workbench.sessions.tool-tried", { versions: meta.tried }) : uiText.text("workbench.sessions.tool-not-tried")].filter(Boolean).join(" · ");

function renderConnectedRow(meta: SessionToolMeta, src: ExternalSessionScopeSource | undefined, first = false): string {
  const id = escapeHtml(meta.id);
  const isCloud = meta.surface === "cloud";
  const conns = src?.connections ?? [];
  const noConn = isCloud && conns.length === 0;
  // A select without a matching option silently chooses the next account. A previous grant never covers it.
  const previous = conns.find(c => c.connection_id === src?.connection_id);
  const lost = !first && isCloud && src?.allowed && !previous;
  const checked = Boolean(src?.allowed) && !lost && !noConn;
  const chosenConn = previous?.connection_id ?? (lost ? "" : conns[0]?.connection_id);
  const prompt = lost ? `<option value="" selected disabled>${uiText("workbench.sessions.choose-account")}</option>` : "";
  const warning = lost ? `<small>${uiText(noConn ? "workbench.sessions.account-disconnected" : "workbench.sessions.account-unavailable")}</small>` : "";
  const side = isCloud
    ? noConn
      ? src?.connect_service_id
        ? `<a class="mw-btn mw-btn--secondary mw-btn--sm" href="${escapeHtml(connectionSettingsPath(src.connect_service_id))}" data-scope-go-connect>${uiText("workbench.sessions.go-connect-settings")}</a>`
        : `<span class="mw-badge">${uiText("workbench.sessions.no-connection")}</span>`
      : `<select class="mw-select" data-${first ? "first" : "scope"}-conn="${id}" aria-label="${escapeHtml(meta.display_name)}">${prompt}${conns.map((c) =>
        `<option value="${escapeHtml(c.connection_id)}"${c.connection_id === chosenConn ? " selected" : ""}>${escapeHtml(c.account_label ? `${c.display_name} (${c.account_label})` : c.display_name)}</option>`).join("")}</select>`
    : "";
  if (first) return `<div class="sessions-first-tool"><label>${sessionMark(meta)}<strong>${escapeHtml(meta.display_name)}</strong><small>${escapeHtml(meta.vendor)}</small>
    <input type="checkbox" class="mw-check" data-first-allow="${id}"${noConn ? " disabled" : ""}></label>${side}</div>`;
  return `<div class="sessions-tool-row" data-scope-tool="${id}"><label class="sessions-tool-main"><input class="mw-check" type="checkbox" data-scope-allow="${id}"${checked ? " checked" : ""}${noConn || lost ? " disabled" : ""}><span class="sessions-tool-copy"><strong>${escapeHtml(meta.display_name)}</strong><small>${escapeHtml(triedText(meta))}</small>${warning}</span></label><div class="sessions-tool-side">${side}</div></div>`;
}

function selectedToolSources(scope: SessionScopeWithMeta): Map<string, ExternalSessionScopeSource> {
  const selected = new Map<string, ExternalSessionScopeSource>();
  for (const source of scope.sources) {
    const previous = selected.get(source.entry_id);
    if (!previous?.allowed || source.allowed) selected.set(source.entry_id, source);
  }
  return selected;
}

export function firstTools(scope: SessionScopeWithMeta): string {
  const byId = selectedToolSources(scope);
  const connected = scope.tool_meta.filter(m => m.group === "connected");
  const primary = connected.filter(tool => tool.session_feature).sort((a, b) => a.session_feature!.rank - b.session_feature!.rank);
  const more = connected.filter(tool => !tool.session_feature);
  const rows = (tools: SessionToolMeta[]) => tools.map(meta => renderConnectedRow(meta, byId.get(meta.id), true)).join("");
  return rows(primary) + (more.length ? `<details class="sessions-more-tools"><summary>${uiText("workbench.sessions.more-tools", { count: more.length })}</summary>${rows(more)}</details>` : "");
}

const GAP_WORDS: Record<ExternalToolGap, string> = {
  private_store: "workbench.sessions.gap-private-store", interactive_only: "workbench.sessions.gap-interactive-only", not_offered: "workbench.sessions.gap-not-offered",
  needs_account: "workbench.sessions.gap-needs-account", unverified: "workbench.sessions.gap-unverified",
};

/** A tool that cannot be read: why, and what the person can do meanwhile. */
function renderGapRow(meta: SessionToolMeta): string {
  const command = meta.export_command, why = command ? uiText("workbench.sessions.gap-export-only") : meta.gap ? uiText(GAP_WORDS[meta.gap]) : "";
  const way = command
    ? `<p class="sessions-tool-export"><code>${escapeHtml(command)}</code><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-scope-copy="${escapeHtml(command)}">${icon("copy")}<span>${uiText("workbench.sessions.copy-command")}</span></button></p>`
    : `<p>${uiText("workbench.sessions.gap-way", { tool: meta.display_name })}</p>`;
  return `<details class="sessions-gap-row" data-scope-gap="${escapeHtml(meta.id)}"><summary><strong>${escapeHtml(meta.display_name)}</strong></summary><p>${why}</p>${way}</details>`;
}

function renderToolsPanel(scope: SessionScopeWithMeta, dirMode: ExternalSessionDirectoryScope["mode"] | null): string {
  const byId = selectedToolSources(scope);
  const rows = (tools: readonly SessionToolMeta[]) => tools.map(meta => renderConnectedRow(meta, byId.get(meta.id))).join("");
  const connected = scope.tool_meta.filter(({ group }) => group === "connected"), rest = scope.tool_meta.filter(({ group }) => group !== "connected");
  const work = connected.filter(({ does }) => does === "work"), read = connected.filter(({ does }) => does !== "work");
  // One the person lets be read stays in sight, wherever its program went.
  const gone = read.filter(({ id, here }) => !here && !byId.get(id)?.allowed), near = read.filter(tool => !gone.includes(tool));
  const terminal = rest.filter(({ surface }) => surface === "cli"), elsewhere = rest.filter(({ surface }) => surface !== "cli");
  const group = (title: string, body: string) => `<section class="sessions-scope-group"><h3>${title}</h3><div class="mw-permits">${body}</div></section>`;
  const fold = (title: string, body: string) => (body ? `<details class="sessions-tools-fold"><summary>${title}</summary>${body}</details>` : "");
  const mixed = dirMode === null
    ? `<p data-mixed-folders class="sessions-scope-hint">${uiText("workbench.sessions.dir-mixed", { tools: listArg(scope.sources.filter(s => s.allowed && s.directories.mode === "all").map(s => s.display_name)) })}</p>` : "";
  return `<section class="sessions-scope-group"><h3>${uiText("workbench.sessions.dir-scope-heading")}</h3>${mixed}<div class="mw-permits"><label class="sessions-tool-row"><span class="sessions-tool-main"><input type="radio" name="sessions-dir-mode" value="linked_projects"${dirMode === "linked_projects" ? " checked" : ""}><span class="sessions-tool-copy"><strong>${uiText("workbench.sessions.dir-linked-only")}</strong><small>${uiText("workbench.sessions.dir-linked-hint")}</small></span></span></label><label class="sessions-tool-row"><span class="sessions-tool-main"><input type="radio" name="sessions-dir-mode" value="all"${dirMode === "all" ? " checked" : ""}><span class="sessions-tool-copy"><strong>${uiText("workbench.sessions.dir-all")}</strong><small>${uiText("workbench.sessions.dir-all-hint")}</small></span></span></label></div><p class="sessions-scope-hint">${uiText("workbench.sessions.worktree-scope-note")}</p></section>${group(uiText("workbench.sessions.group-work"), rows(work))}${
    group(uiText("workbench.sessions.group-read"), rows(near) + fold(uiText("workbench.sessions.tools-gone", { count: gone.length }), rows(gone)))}${
    group(uiText("workbench.sessions.group-gap"), terminal.map(renderGapRow).join("") + fold(uiText("workbench.sessions.gaps-elsewhere", { count: elsewhere.length }), elsewhere.map(renderGapRow).join("")))}`;
}

function permitDescription({ counts, allowed }: ExternalSessionProjectAiRead): string {
  if (!counts) return uiText.text("workbench.sessions.permit-default-desc");
  const blocked = counts.blocked.reduce((sum, item) => sum + item.count, 0);
  return uiText.text(allowed ? "workbench.sessions.permit-counts" : "workbench.sessions.permit-counts-off",
    { filed: counts.filed, readable: counts.ai_readable, reported: counts.reported, blocked });
}

function renderAiPermitRows(
  rows: readonly ExternalSessionProjectAiRead[],
  filter: string,
  notes: ReadonlyMap<string, MwPermitNote>,
  pendingPermits?: ReadonlySet<string>,
): string {
  const needle = filter.trim().toLowerCase();
  const visible = needle ? rows.filter((r) => r.project.display_name.toLowerCase().includes(needle)) : rows;
  return visible.map((row) => {
    const pid = row.project.project_id;
    const descId = `permit-desc-${pid}`;
    const desc = permitDescription(row);
    const blocked = row.counts && row.counts.blocked.length > 0
      ? `<p class="sessions-scope-hint">${escapeHtml(uiText.text("workbench.sessions.permit-blocked-tools", { tools: listArg(row.counts.blocked.map(item => `${item.display_name} ${item.count}`)) }))}</p>`
      : "";
    const badges = row.current ? renderBadge({ label: uiText.text("workbench.sessions.current-project-badge") }) : "";
    const control = renderSwitch({ checked: row.allowed, disabled: Boolean(pendingPermits?.has(pid)), label: row.project.display_name, attrs: { "data-permit-switch": pid, "aria-describedby": descId } });
    return renderPermitRow({ project: { id: pid, name: row.project.display_name }, badges, description: desc, descriptionId: descId, control, current: row.current, note: notes.get(pid), attrs: { "data-permit-project": pid } }) + blocked;
  }).join("");
}

function renderAiPanel(
  rows: readonly ExternalSessionProjectAiRead[],
  filter: string,
  notes: ReadonlyMap<string, MwPermitNote>,
  pendingPermits?: ReadonlySet<string>,
): string {
  const search = rows.length > 8
    ? `<label class="mw-input-group">${icon("search")}<input class="mw-input" type="search" data-permit-filter value="${escapeHtml(filter)}" placeholder="${uiText("workbench.sessions.filter-projects")}" aria-label="${uiText("workbench.sessions.filter-projects")}"></label>`
    : "";
  return `<p class="sessions-scope-hint">${uiText("workbench.sessions.ai-panel-intro")}</p>${search}<div class="mw-permits">${renderAiPermitRows(rows, filter, notes, pendingPermits)}</div>`;
}

interface ScopeInternalState {
  scope: SessionScopeWithMeta | null;
  activeTab: ScopeTabId;
  dirMode: ExternalSessionDirectoryScope["mode"] | null;
  dirDirty: boolean;
  permitFilter: string;
  overlayMode: boolean;
  loading: boolean;
  loadFailed: boolean;
  openSeq: number;
  readonly writes: Set<Promise<unknown>>;
  readonly notes: Map<string, MwPermitNote>;
  readonly pendingPermits: Set<string>;
  readonly listeners: Map<(next: SessionScopeWithMeta) => void, (() => void) | undefined>;
}

async function writing<T>(st: ScopeInternalState, request: Promise<T>): Promise<T> {
  st.writes.add(request);
  try { return await request; } finally { st.writes.delete(request); }
}

function showScopeAlert(target: HTMLElement, error: unknown, fallback: string, retry: () => void, steps?: { retry_save?: () => void }): void {
  target.setAttribute?.("role", "alert");
  molisWorkRequest.show(target, error, fallback, { retry, ...steps });
  if (!stepOf(error)) {
    const btn = target.ownerDocument.createElement("button");
    btn.type = "button";
    btn.className = "mw-btn mw-btn--secondary mw-btn--sm";
    btn.textContent = uiText.text("common.control.retry");
    btn.addEventListener("click", retry);
    target.append(" ", btn);
  }
}

async function runPermitToggle(dlg: HTMLDialogElement, st: ScopeInternalState, pid: string, nextAllowed: boolean, syncTabs: () => void): Promise<void> {
  const scope = st.scope;
  const row = scope?.project_ai_reads.find((r) => r.project.project_id === pid);
  if (!dlg.open || !scope || !row || st.loading || st.loadFailed) return;
  const seq = st.openSeq;
  const current = () => dlg.open && seq === st.openSeq && scope === st.scope;
  const switchEl = () => dlg.querySelector<HTMLInputElement>(`[data-permit-switch="${CSS.escape(pid)}"]`);
  if (st.pendingPermits.has(pid)) {
    const sw = switchEl();
    if (sw) sw.checked = row.allowed;
    return;
  }
  st.pendingPermits.add(pid);
  syncTabs();
  const initialSw = switchEl();
  if (initialSw) {
    initialSw.checked = nextAllowed;
    initialSw.disabled = true;
  }
  const setNote = (note: MwPermitNote) => {
    st.notes.set(pid, note);
    const noteEl = dlg.querySelector<HTMLElement>(`[data-permit-project="${CSS.escape(pid)}"] .mw-permit__note`);
    if (noteEl) {
      noteEl.setAttribute?.("role", "status");
      noteEl.dataset.kind = note.kind;
      noteEl.innerHTML = renderPermitNote(note);
    }
  };
  setNote({ kind: "saving", label: uiText.text("workbench.sessions.permit-saving") });
  try {
    const updated = await writing(st, sessionsApi.projectAiReadSet(pid, { allowed: nextAllowed }));
    if (updated.project.project_id !== pid || updated.allowed !== nextAllowed) throw new Error("Unexpected project permission response");
    if (pid === currentProjectId()) {
      for (const permitChanged of st.listeners.values()) permitChanged?.();
    }
    if (!current()) return;
    const saved = { ...row, ...updated, current: row.current, counts: row.counts };
    (scope.project_ai_reads as ExternalSessionProjectAiRead[])[scope.project_ai_reads.indexOf(row)] = saved;
    const description = dlg.querySelector<HTMLElement>(`#permit-desc-${CSS.escape(pid)}`);
    if (description) description.textContent = permitDescription(saved);
    const currentSw = switchEl();
    if (currentSw) currentSw.checked = updated.allowed;
    setNote(updated.allowed
      ? { kind: "on", status: uiText.text("workbench.sessions.permit-on"), text: uiText.text("workbench.sessions.permit-on-note") }
      : { kind: "off", status: uiText.text("workbench.sessions.permit-off"), text: uiText.text("workbench.sessions.permit-off-note") });
    const retBtn = dlg.querySelector<HTMLButtonElement>("[data-sessions-scope-return]");
    if (retBtn && st.overlayMode && pid === currentProjectId()) retBtn.hidden = !updated.allowed;
  } catch (err) {
    if (!current()) return;
    const currentSw = switchEl();
    if (currentSw) currentSw.checked = row.allowed;
    const fallback = uiText.text("workbench.sessions.permit-failed");
    const text = typeof molisWorkRequest.text === "function" ? molisWorkRequest.text(err, fallback) : fallback;
    st.notes.set(pid, { kind: "failed", text, retry: uiText.text("common.control.retry"), retryAttrs: { "data-permit-retry": pid, "data-permit-want": String(nextAllowed) } });
    const noteEl = dlg.querySelector<HTMLElement>(`[data-permit-project="${CSS.escape(pid)}"] .mw-permit__note`);
    if (noteEl) {
      noteEl.dataset.kind = "failed";
      noteEl.setAttribute?.("role", "alert");
      const retry = () => { if (current()) void runPermitToggle(dlg, st, pid, nextAllowed, syncTabs); };
      molisWorkRequest.show(noteEl, err, uiText.text("workbench.sessions.permit-failed"), { retry });
      if (!stepOf(err)) {
        const btn = dlg.ownerDocument.createElement("button");
        btn.type = "button";
        btn.className = "mw-btn mw-btn--ghost mw-btn--sm";
        btn.dataset.permitRetry = pid;
        btn.dataset.permitWant = String(nextAllowed);
        btn.textContent = uiText.text("common.control.retry");
        noteEl.append(" ", btn);
      }
    }
  } finally {
    st.pendingPermits.delete(pid);
    const currentSw = current() && switchEl();
    if (currentSw) currentSw.disabled = false;
    if (current()) syncTabs();
  }
}

export function toolChoices(container: HTMLElement, scope: SessionScopeWithMeta, mode: ExternalSessionDirectoryScope["mode"] | null, group: "scope" | "first") {
  const forNewSource = mode ?? directoryMode(scope) ?? "linked_projects";
  return [...selectedToolSources(scope).values()].filter(s => s.adapter === "available").map(src => {
    const id = CSS.escape(src.entry_id);
    const check = container.querySelector<HTMLInputElement>(`[data-${group}-allow="${id}"]`);
    const rawConn = container.querySelector<HTMLSelectElement>(`[data-${group}-conn="${id}"]`)?.value;
    const conn = src.connections.some(c => c.connection_id === rawConn) ? rawConn : undefined;
    const allowed = Boolean(check?.checked && !check.disabled);
    const newGrant = allowed && (!src.allowed || (conn ?? null) !== src.connection_id);
    const directories = newGrant ? { mode: forNewSource } : mode ? { mode } : src.directories;
    return { entry_id: src.entry_id, ...(conn ? { connection_id: conn } : {}), allowed, directories };
  });
}

async function runSaveToolsScope(dlg: HTMLDialogElement, st: ScopeInternalState, syncTabs: () => void, repaint: () => void): Promise<void> {
  if (!dlg.open || !st.scope || st.loading || st.loadFailed || st.pendingPermits.size) return;
  const seq = st.openSeq;
  const current = () => dlg.open && seq === st.openSeq;
  const retry = () => { if (current()) void runSaveToolsScope(dlg, st, syncTabs, repaint); };
  const notice = dlg.querySelector<HTMLElement>("[data-sessions-scope-notice]");
  const payload = toolChoices(dlg, st.scope, st.dirDirty ? st.dirMode : null, "scope");
  st.loading = true;
  syncTabs();
  try {
    const saved = await writing(st, sessionsApi.scopeSet({ sources: payload }));
    for (const fn of st.listeners.keys()) fn(saved);
    document.dispatchEvent(new CustomEvent("molis-work:sessions-scope-saved"));
    if (!current()) return;
    st.scope = saved;
    if (notice) {
      notice.setAttribute?.("role", "status");
      notice.textContent = uiText.text("workbench.sessions.scope-saved");
    }
    dlg.close();
  } catch (err) {
    if (!current()) return;
    if ((err as { code?: string })?.code === "sessions.scope_conflict") {
      const reloadAfterConflict = async (): Promise<void> => {
        try {
          const loaded = await sessionsApi.scopeRead(true);
          if (!current()) return;
          st.scope = loaded;
          st.dirDirty = false;
          st.dirMode = directoryMode(loaded);
          st.loadFailed = false;
          repaint();
          if (notice) {
            notice.setAttribute?.("role", "status");
            notice.textContent = uiText.text("workbench.sessions.scope-conflict-reloaded");
          }
        } catch (reloadErr) {
          if (!current()) return;
          st.loadFailed = true;
          const saveBtn = dlg.querySelector<HTMLButtonElement>("[data-sessions-scope-save]");
          if (saveBtn) saveBtn.disabled = true;
          if (notice) {
            showScopeAlert(notice, reloadErr, uiText.text("common.request-client.can-t-do-that-right-now-try-again"), () => void reloadAfterConflict());
          }
        }
      };
      await reloadAfterConflict();
    } else if (notice) {
      showScopeAlert(notice, err, uiText.text("workbench.sessions.scope-save-failed"), retry, { retry_save: retry });
    }
  } finally {
    if (current()) {
      st.loading = false;
      syncTabs();
    }
  }
}

function directoryMode(scope: SessionScopeWithMeta) {
  const active = scope.sources.filter(s => s.allowed);
  const mode = active[0]?.directories.mode ?? "linked_projects";
  return active.every(s => s.directories.mode === mode) ? mode : null;
}

function bindScopeDialogEvents(dlg: HTMLDialogElement, st: ScopeInternalState, syncTabs: () => void, paint: () => void): void {
  dlg.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.closest("[data-sessions-scope-close], [data-sessions-scope-return], [data-scope-go-connect]")) { dlg.close(); return; }
    const tabBtn = target.closest<HTMLElement>("[data-sessions-scope-tab]");
    if (tabBtn?.dataset.sessionsScopeTab) { st.activeTab = tabBtn.dataset.sessionsScopeTab as ScopeTabId; syncTabs(); return; }
    if (target.closest("[data-sessions-scope-save]")) { void runSaveToolsScope(dlg, st, syncTabs, paint); return; }
    const copyBtn = target.closest<HTMLElement>("[data-scope-copy]");
    if (copyBtn?.dataset.scopeCopy) { void window.molisCopy!(copyBtn, copyBtn.dataset.scopeCopy, { done: uiText.text("workbench.sessions.copied-command") }); return; }
    const retry = target.closest<HTMLElement>("[data-permit-retry]");
    if (retry?.dataset.permitRetry) void runPermitToggle(dlg, st, retry.dataset.permitRetry, retry.dataset.permitWant === "true", syncTabs);
  });
  dlg.addEventListener("keydown", (event) => {
    const tabBtn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>("[data-sessions-scope-tab]");
    const next = tabBtn && nextRovingTab([...dlg.querySelectorAll<HTMLButtonElement>("[data-sessions-scope-tab]")], tabBtn, event.key);
    if (next?.dataset.sessionsScopeTab) { event.preventDefault(); st.activeTab = next.dataset.sessionsScopeTab as ScopeTabId; syncTabs(); next.focus(); }
  });
  dlg.addEventListener("change", (e) => {
    const inp = e.target as HTMLInputElement | null;
    if (!inp) return;
    if (inp.name === "sessions-dir-mode") {
      st.dirMode = inp.value === "all" ? "all" : "linked_projects";
      st.dirDirty = true;
      dlg.querySelector("[data-mixed-folders]")?.remove();
      return;
    }
    if (inp.dataset.scopeConn) {
      const box = dlg.querySelector<HTMLInputElement>(`[data-scope-allow="${CSS.escape(inp.dataset.scopeConn)}"]`);
      if (box) box.disabled = !inp.value;
      return;
    }
    if (inp.dataset.permitSwitch) void runPermitToggle(dlg, st, inp.dataset.permitSwitch, inp.checked, syncTabs);
  });
  dlg.addEventListener("input", (e) => {
    const inp = e.target as HTMLInputElement | null;
    if (inp?.hasAttribute("data-permit-filter") && st.scope) {
      st.permitFilter = inp.value;
      const listEl = dlg.querySelector<HTMLElement>('[data-sessions-scope-panel="project_ai_read"] .mw-permits');
      if (listEl) listEl.innerHTML = renderAiPermitRows(st.scope.project_ai_reads, st.permitFilter, st.notes, st.pendingPermits);
    }
  });
}

export function createSessionsScopeSheet(): ScopeSheetController {
  const st: ScopeInternalState = { scope: null, activeTab: "tools", dirMode: "linked_projects", dirDirty: false, permitFilter: "", overlayMode: false, loading: false, loadFailed: false, openSeq: 0, writes: new Set(), notes: new Map(), pendingPermits: new Set(), listeners: new Map() };
  let wired = false;
  const dialog = () => document.querySelector<HTMLDialogElement>("[data-sessions-scope-sheet]");

  const syncTabs = () => {
    const dlg = dialog();
    if (!dlg) return;
    if (st.loading) dlg.setAttribute?.("aria-busy", "true");
    else dlg.removeAttribute?.("aria-busy");
    dlg.querySelectorAll<HTMLButtonElement>("[data-sessions-scope-tab]").forEach((btn) => {
      const on = btn.dataset.sessionsScopeTab === st.activeTab;
      btn.classList.toggle("is-current", on);
      btn.setAttribute("aria-selected", String(on));
      btn.tabIndex = on ? 0 : -1;
    });
    dlg.querySelectorAll<HTMLElement>("[data-sessions-scope-panel]").forEach((p) => {
      p.hidden = p.dataset.sessionsScopePanel !== st.activeTab;
      p.inert = st.loading || st.loadFailed;
    });
    const saveBtn = dlg.querySelector<HTMLButtonElement>("[data-sessions-scope-save]");
    if (saveBtn) {
      saveBtn.hidden = st.activeTab !== "tools";
      saveBtn.disabled = !st.scope || st.loading || st.loadFailed || st.pendingPermits.size > 0;
    }
  };

  const paint = () => {
    const dlg = dialog();
    if (!dlg || !st.scope) return;
    const toolsEl = dlg.querySelector<HTMLElement>('[data-sessions-scope-panel="tools"]');
    const aiEl = dlg.querySelector<HTMLElement>('[data-sessions-scope-panel="project_ai_read"]');
    if (toolsEl) toolsEl.innerHTML = renderToolsPanel(st.scope, st.dirMode);
    if (aiEl) aiEl.innerHTML = renderAiPanel(st.scope.project_ai_reads, st.permitFilter, st.notes, st.pendingPermits);
    syncTabs();
  };

  const open = async (tab: ScopeTabId = "tools", options: { overlay?: boolean } = {}) => {
    const dlg = dialog();
    if (!dlg) return;
    if (!wired) {
      wired = true;
      bindScopeDialogEvents(dlg, st, syncTabs, paint);
      dlg.addEventListener("close", () => {
        if (!dlg.open) {
          st.openSeq++;
          st.loading = false;
          dlg.removeAttribute?.("aria-busy");
          dlg.querySelectorAll<HTMLElement>("[data-sessions-scope-panel]").forEach((p) => { p.inert = false; });
        }
      });
    }
    const seq = ++st.openSeq;
    st.scope = null;
    st.notes.clear();
    st.permitFilter = "";
    st.activeTab = tab;
    st.overlayMode = Boolean(options.overlay);
    st.dirDirty = false;
    st.loading = true;
    st.loadFailed = false;
    dlg.querySelector<HTMLButtonElement>("[data-sessions-scope-return]")?.setAttribute("hidden", "");
    const notice = dlg.querySelector<HTMLElement>("[data-sessions-scope-notice]");
    const toolsEl = dlg.querySelector<HTMLElement>('[data-sessions-scope-panel="tools"]');
    const aiEl = dlg.querySelector<HTMLElement>('[data-sessions-scope-panel="project_ai_read"]');
    const loadingHtml = `<p class="mw-loading" role="status">${uiText("workbench.assistant-tabs.loading")}</p>`;
    if (toolsEl) toolsEl.innerHTML = loadingHtml;
    if (aiEl) aiEl.innerHTML = loadingHtml;
    if (notice) { notice.setAttribute?.("role", "status"); notice.textContent = ""; }
    syncTabs();
    if (!dlg.open) dlg.showModal();
    try {
      // A dismissed dialog may still have a write in flight. Read back its result before enabling a new one.
      if (st.writes.size) await Promise.allSettled(st.writes);
      if (seq !== st.openSeq || !dlg.open) return;
      const loaded = await sessionsApi.scopeRead(true);
      if (seq !== st.openSeq || !dlg.open) return;
      st.scope = loaded;
      st.loading = false;
      st.loadFailed = false;
      st.dirMode = directoryMode(loaded);
      if (notice) { notice.setAttribute?.("role", "status"); notice.textContent = ""; }
      paint();
      if (tab === "project_ai_read") requestAnimationFrame(() => dlg.querySelector<HTMLElement>(".mw-permit.is-current [data-permit-switch]")?.focus());
    } catch (err) {
      if (seq !== st.openSeq || !dlg.open) return;
      st.loading = false;
      st.loadFailed = true;
      toolsEl?.replaceChildren();
      aiEl?.replaceChildren();
      syncTabs();
      if (notice) {
        showScopeAlert(notice, err, uiText.text("common.request-client.can-t-do-that-right-now-try-again"), () => void open(st.activeTab, { overlay: st.overlayMode }));
      }
    }
  };

  return {
    open,
    notify(scope) { for (const listener of st.listeners.keys()) listener(scope); },
    onSaved(listener, signal, permitChanged) {
      st.listeners.set(listener, permitChanged);
      signal?.addEventListener("abort", () => st.listeners.delete(listener), { once: true });
    },
  };
}
