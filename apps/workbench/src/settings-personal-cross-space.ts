import { escapeHtml, icon, renderButton, renderSettingRow, renderSettingsSection, renderSwitch, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * Personal Space › Space Settings › 跨空间使用 (Decision 70 · approved U-design `crossPage`, wired to `GET/POST /api/settings/personal/cross-space` from #30).
 * Replaces the old 22-field `overview_grants` matrix in Assistant settings.
 */
export function renderPersonalCrossSpaceSection(): string {
  const ways = `<div class="up-ways" data-cross-space-ways data-off>
    <div class="up-way"><span class="up-way-icon">${icon("eye")}</span><div><strong>${escapeHtml(uiText.text("workbench.cross-space.way-in"))}</strong><span>${escapeHtml(uiText.text("workbench.cross-space.way-in-body"))}</span></div></div>
    <div class="up-ways-mid" aria-hidden="true">${icon("switch")}</div>
    <div class="up-way"><span class="up-way-icon">${icon("sparkles")}</span><div><strong>${escapeHtml(uiText.text("workbench.cross-space.way-out"))}</strong><span>${escapeHtml(uiText.text("workbench.cross-space.way-out-body"))}</span></div></div>
  </div>
  <div class="up-ways-safe">${icon("shield")}<span>${escapeHtml(uiText.text("workbench.cross-space.way-safe"))}</span></div>`;

  const listBody = `<div data-cross-space-list-wrap>
    <div class="up-list-head" data-cross-space-toolbar>
      <input class="mw-input" type="search" data-cross-space-search placeholder="${escapeHtml(uiText.text("workbench.cross-space.search-spaces"))}" aria-label="${escapeHtml(uiText.text("workbench.cross-space.search-spaces"))}" disabled>
      ${renderButton({ label: uiText.text("workbench.cross-space.select-all"), variant: "ghost", size: "sm", attrs: { "data-cross-space-select-all": true, disabled: true } })}
      <span class="up-count" data-cross-space-count></span>
    </div>
    <div class="up-pick-list" data-cross-space-projects aria-live="polite"><p class="mw-settings-section__note mw-loading">${uiText("workbench.settings-assistant.loading")}</p></div>
    <div class="mw-empty up-empty-dashed" data-cross-space-empty hidden>
      <strong class="mw-empty__title">${escapeHtml(uiText.text("workbench.cross-space.empty-title"))}</strong>
      <p class="mw-empty__body">${escapeHtml(uiText.text("workbench.cross-space.empty-body"))}</p>
      ${renderButton({ label: uiText.text("workbench.cross-space.new-project"), variant: "secondary", size: "sm", icon: "plus", href: "/onboarding?mode=new-project" })}
    </div>
    <div data-cross-space-auto-wrap>
      ${renderSettingRow({
        name: uiText.text("workbench.cross-space.auto-new"),
        hint: uiText.text("workbench.cross-space.auto-new-hint"),
        label: true,
        control: renderSwitch({ disabled: true, attrs: { "data-cross-space-all-projects": true } }),
      })}
    </div>
  </div>`;

  return `<section class="settings-document up-cross-space" data-personal-cross-space aria-labelledby="personal-cross-space-title">
    <header class="settings-heading">
      <h2 id="personal-cross-space-title">${escapeHtml(uiText.text("workbench.cross-space.title"))}</h2>
      <p>${escapeHtml(uiText.text("workbench.cross-space.lead"))}</p>
    </header>
    <p class="settings-form-error" data-cross-space-error role="alert" hidden></p>
    ${renderSettingsSection({
      body: renderSettingRow({
        name: uiText.text("workbench.cross-space.switch"),
        hint: uiText.text("workbench.cross-space.off-hint"),
        hintAttrs: { "data-cross-space-switch-hint": true },
        label: true,
        control: renderSwitch({ disabled: true, attrs: { "data-cross-space-master": true } }),
      }),
    })}
    ${renderSettingsSection({ title: uiText.text("workbench.cross-space.ways-title"), body: ways })}
    ${renderSettingsSection({ title: uiText.text("workbench.cross-space.list-title"), body: listBody })}
    <p class="up-foot-note">${icon("link")}<span>${escapeHtml(uiText.text("workbench.cross-space.refs-note"))}</span></p>
    <div class="mw-toast up-toast" data-cross-space-toast role="status" aria-live="polite" hidden>
      <span data-cross-space-toast-text></span>
      <button type="button" class="mw-toast__action" data-cross-space-toast-undo>${escapeHtml(uiText.text("workbench.cross-space.restore"))}</button>
    </div>
  </section>`;
}

export const PERSONAL_CROSS_SPACE_STYLES = `
.up-cross-space{margin-top:20px}
.up-ways{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:12px;padding:12px 14px;border-radius:var(--r-control);background:var(--surface-soft);transition:opacity var(--dur-hover) var(--ease-out)}
.up-ways[data-off]{opacity:.55}
.up-way{display:flex;align-items:flex-start;gap:10px;min-width:0}
.up-way-icon{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;border-radius:var(--r-control);background:var(--surface);border:1px solid var(--line);color:var(--ink)}
.up-way-icon svg,.up-ways-mid svg,.up-pick-tile svg{width:15px;height:15px;display:block}
.up-way strong{display:block;font-size:var(--type-control-size,13px);font-weight:var(--weight-control);color:var(--ink)}
.up-way span{display:block;margin-top:2px;font-size:var(--type-note-size,12px);line-height:var(--type-note-line-height,1.5);color:var(--muted)}
.up-ways-mid{color:var(--muted);display:inline-flex;align-items:center;justify-content:center}
.up-ways-safe{display:flex;align-items:center;gap:6px;margin-top:10px;font-size:var(--type-note-size,12px);line-height:var(--type-note-line-height,1.5);color:var(--muted)}
.up-ways-safe svg{width:14px;height:14px;flex:none;color:var(--accent)}
.up-list-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:10px}
.up-list-head .mw-input{flex:1 1 180px;min-width:0}
.up-count{margin-inline-start:auto;font-size:var(--type-note-size,12px);color:var(--muted);font-variant-numeric:tabular-nums}
.up-pick-list{display:grid;gap:6px;margin-bottom:10px}
.up-pick{display:flex;align-items:center;gap:10px;padding:9px 12px;border:1px solid var(--line);border-radius:var(--r-control);background:var(--paper);cursor:pointer;min-width:0;transition:opacity var(--dur-hover) var(--ease-out),border-color var(--dur-hover) var(--ease-out)}
.up-pick[data-off]{opacity:.55;cursor:default}
.up-pick-tile{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;border-radius:var(--r-control);background:var(--surface-soft);color:var(--muted)}
.up-pick-copy{flex:1 1 0;min-width:0}
.up-pick-copy strong{display:block;font-size:var(--type-control-size,13px);font-weight:var(--weight-control);color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.up-pick-state{flex:none;font-size:var(--type-note-size,12px);padding:2px 8px;border-radius:var(--r-tag,6px);background:var(--surface-soft);color:var(--accent)}
.up-foot-note{display:flex;align-items:flex-start;gap:6px;margin:14px 0 0;font-size:var(--type-note-size,12px);line-height:var(--type-note-line-height,1.55);color:var(--muted)}
.up-foot-note svg{width:14px;height:14px;flex:none;margin-top:2px}
.up-empty-dashed{border:1px dashed var(--line-strong,var(--line));border-radius:var(--r-card);padding:24px 18px;text-align:center;display:grid;justify-items:center;gap:6px}
.up-empty-dashed .mw-empty__title{font-size:var(--type-section-size,15px);color:var(--ink)}
.up-empty-dashed .mw-empty__body{margin:0;font-size:var(--type-note-size,12px);color:var(--muted);max-width:42ch}
.up-toast{margin-top:12px}
@media(max-width:640px){.up-ways{grid-template-columns:minmax(0,1fr)}.up-ways-mid{transform:rotate(90deg)}}
`;

export const PERSONAL_CROSS_SPACE_CLIENT_SCRIPT = String.raw`
globalThis.molisWorkBindPersonalCrossSpace = (container = document) => {
  const root = container.matches?.("[data-personal-cross-space]") ? container : container.querySelector?.("[data-personal-cross-space]");
  if (!root || root.dataset.bound === "1") return;
  root.dataset.bound = "1";
  const master = root.querySelector("[data-cross-space-master]");
  const masterHint = root.querySelector("[data-cross-space-switch-hint]");
  const ways = root.querySelector("[data-cross-space-ways]");
  const toolbar = root.querySelector("[data-cross-space-toolbar]");
  const search = root.querySelector("[data-cross-space-search]");
  const selectAllBtn = root.querySelector("[data-cross-space-select-all]");
  const countEl = root.querySelector("[data-cross-space-count]");
  const listEl = root.querySelector("[data-cross-space-projects]");
  const emptyEl = root.querySelector("[data-cross-space-empty]");
  const autoWrap = root.querySelector("[data-cross-space-auto-wrap]");
  const autoToggle = root.querySelector("[data-cross-space-all-projects]");
  const errorEl = root.querySelector("[data-cross-space-error]");
  const toastEl = root.querySelector("[data-cross-space-toast]");
  const toastText = root.querySelector("[data-cross-space-toast-text]");
  const toastUndo = root.querySelector("[data-cross-space-toast-undo]");
  const API = "/api/settings/personal/cross-space";
  let state = { enabled: false, all_projects: false, project_ids: [], projects: [] };
  let busy = false, undoAction = null;

  const showError = (failure) => {
    if (!failure) { errorEl.hidden = true; errorEl.textContent = ""; return; }
    molisWorkRequest.show(errorEl, failure);
    errorEl.hidden = false;
  };
  const showToast = (message, onUndo) => {
    if (!toastEl) return;
    undoAction = onUndo || null;
    toastText.textContent = message;
    toastUndo.hidden = !undoAction;
    toastEl.hidden = false;
  };
  toastUndo?.addEventListener("click", () => {
    const run = undoAction;
    toastEl.hidden = true;
    undoAction = null;
    if (run) void run();
  });

  const paint = () => {
    const on = Boolean(state.enabled);
    const projects = Array.isArray(state.projects) ? state.projects : [];
    const empty = projects.length === 0;
    master.checked = on;
    master.disabled = busy;
    masterHint.textContent = globalThis.t.text(on ? "workbench.cross-space.on-hint" : "workbench.cross-space.off-hint");
    if (on) ways.removeAttribute("data-off"); else ways.setAttribute("data-off", "");
    emptyEl.hidden = !empty;
    toolbar.hidden = empty;
    listEl.hidden = empty;
    autoWrap.hidden = empty;
    if (empty) return;
    search.disabled = !on || busy;
    selectAllBtn.disabled = !on || busy;
    autoToggle.checked = Boolean(state.all_projects);
    autoToggle.disabled = !on || busy;
    const checkedCount = on ? projects.filter((p) => p.enabled || state.all_projects).length : 0;
    countEl.textContent = globalThis.t.text("workbench.cross-space.count", { n: checkedCount, t: projects.length });
    const needle = String(search.value || "").trim().toLocaleLowerCase();
    const visible = projects.filter((p) => !needle || String(p.display_name || p.project_id).toLocaleLowerCase().includes(needle));
    listEl.replaceChildren(...visible.map((project) => {
      const label = document.createElement("label");
      label.className = "up-pick";
      label.dataset.crossSpaceProject = project.project_id;
      if (!on) label.setAttribute("data-off", "");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = on && Boolean(project.enabled || state.all_projects);
      box.disabled = !on || busy;
      box.addEventListener("change", () => {
        const nextChecked = box.checked;
        void save({ project_id: project.project_id, project_enabled: nextChecked }, () => {
          if (nextChecked) {
            toastEl.hidden = true;
          } else {
            const message = globalThis.t.text(state.enabled && state.all_projects ? "workbench.cross-space.still-allowed-space" : "workbench.cross-space.revoked-space", { name: project.display_name });
            const undo = project.enabled ? () => save({ project_id: project.project_id, project_enabled: true }) : null;
            showToast(message, undo);
          }
        });
      });
      const tile = document.createElement("span");
      tile.className = "up-pick-tile";
      tile.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-folder"></use></svg>';
      const copy = document.createElement("span");
      copy.className = "up-pick-copy";
      const strong = document.createElement("strong");
      strong.textContent = project.display_name;
      copy.append(strong);
      label.append(box, tile, copy);
      if (on && (project.enabled || state.all_projects)) {
        const badge = document.createElement("span");
        badge.className = "up-pick-state";
        badge.textContent = globalThis.t.text("workbench.cross-space.allowed");
        label.append(badge);
      }
      return label;
    }));
  };

  const save = async (body, onDone) => {
    if (busy) return;
    busy = true;
    showError(null);
    paint();
    try {
      state = await molisWorkRequest(API, { method: "POST", body });
      window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
      onDone?.();
    } catch (failure) {
      showError(failure);
    } finally {
      busy = false;
      paint();
    }
  };

  master.addEventListener("change", () => {
    const next = master.checked;
    void save({ enabled: next }, () => { if (!next) toastEl.hidden = true; });
  });
  autoToggle.addEventListener("change", () => {
    void save({ all_projects: autoToggle.checked });
  });
  selectAllBtn.addEventListener("click", () => {
    const allIds = (state.projects || []).map((p) => p.project_id);
    const everyChecked = allIds.length > 0 && (state.projects || []).every((p) => p.enabled);
    void save({ project_ids: everyChecked ? [] : allIds });
  });
  search.addEventListener("input", paint);

  const load = async () => {
    busy = true;
    showError(null);
    try {
      state = await molisWorkRequest(API, { method: "GET" });
    } catch (failure) {
      showError(failure);
    } finally {
      busy = false;
      paint();
    }
  };
  void load();
};
globalThis.molisWorkBindPersonalCrossSpace(document);
`;
