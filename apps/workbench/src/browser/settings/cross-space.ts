interface CrossSpace {
  enabled: boolean;
  all_projects: boolean;
  project_ids: string[];
  projects: { project_id: string; display_name: string; enabled: boolean }[];
}
type Change =
  | { enabled: boolean }
  | { all_projects: boolean }
  | { project_ids: string[] }
  | { project_id: string; project_enabled: boolean };

export function mount(root: HTMLElement) {
  if (!root || root.dataset.bound === "1") return;
  root.dataset.bound = "1";
  const master = root.querySelector<HTMLInputElement>("[data-cross-space-master]")!;
  const masterHint = root.querySelector<HTMLElement>("[data-cross-space-switch-hint]")!;
  const ways = root.querySelector<HTMLElement>("[data-cross-space-ways]")!;
  const toolbar = root.querySelector<HTMLElement>("[data-cross-space-toolbar]")!;
  const search = root.querySelector<HTMLInputElement>("[data-cross-space-search]")!;
  const selectAllBtn = root.querySelector<HTMLInputElement>("[data-cross-space-select-all]")!;
  const countEl = root.querySelector<HTMLElement>("[data-cross-space-count]")!;
  const listEl = root.querySelector<HTMLElement>("[data-cross-space-projects]")!;
  const emptyEl = root.querySelector<HTMLElement>("[data-cross-space-empty]")!;
  const autoWrap = root.querySelector<HTMLElement>("[data-cross-space-auto-wrap]")!;
  const autoToggle = root.querySelector<HTMLInputElement>("[data-cross-space-all-projects]")!;
  const errorEl = root.querySelector<HTMLElement>("[data-cross-space-error]")!;
  const toastEl = root.querySelector<HTMLElement>("[data-cross-space-toast]")!;
  const toastText = root.querySelector<HTMLElement>("[data-cross-space-toast-text]")!;
  const toastUndo = root.querySelector<HTMLElement>("[data-cross-space-toast-undo]")!;
  const API = "/api/settings/personal/cross-space";
  let state: CrossSpace = { enabled: false, all_projects: false, project_ids: [], projects: [] };
  let busy = false,
    undoAction: (() => Promise<void>) | null = null;

  const showError = (failure: unknown) => {
    if (!failure) {
      errorEl.hidden = true;
      errorEl.textContent = "";
      return;
    }
    molisWorkRequest.show(errorEl, failure);
    errorEl.hidden = false;
  };
  const showToast = (message: string, onUndo: (() => Promise<void>) | null) => {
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
    if (on) ways.removeAttribute("data-off");
    else ways.setAttribute("data-off", "");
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
    const needle = String(search.value || "")
      .trim()
      .toLocaleLowerCase();
    const visible = projects.filter(
      (p) =>
        !needle ||
        String(p.display_name || p.project_id)
          .toLocaleLowerCase()
          .includes(needle),
    );
    listEl.replaceChildren(
      ...visible.map((project) => {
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
              const message = globalThis.t.text(
                state.enabled && state.all_projects
                  ? "workbench.cross-space.still-allowed-space"
                  : "workbench.cross-space.revoked-space",
                { name: project.display_name },
              );
              const undo = project.enabled
                ? () => save({ project_id: project.project_id, project_enabled: true })
                : null;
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
      }),
    );
  };

  const save = async (body: Change, onDone?: () => void): Promise<void> => {
    if (busy) return;
    busy = true;
    showError(null);
    paint();
    try {
      state = await molisWorkRequest<CrossSpace>(API, { method: "POST", body });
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
    void save({ enabled: next }, () => {
      if (!next) toastEl.hidden = true;
    });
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
      state = await molisWorkRequest<CrossSpace>(API, { method: "GET" });
    } catch (failure) {
      showError(failure);
    } finally {
      busy = false;
      paint();
    }
  };
  void load();
}
