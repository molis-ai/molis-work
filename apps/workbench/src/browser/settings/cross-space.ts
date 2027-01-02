import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";

interface CrossSpace {
  enabled: boolean;
  all_projects: boolean;
  projects: { project_id: string; display_name: string; enabled: boolean }[];
}
type Change =
  | { enabled: boolean }
  | { all_projects: boolean }
  | { project_ids: string[]; project_enabled: boolean }
  | { project_id: string; project_enabled: boolean };

interface CrossSpaceCtx {
  root: HTMLElement;
  master: HTMLInputElement;
  masterHint: HTMLElement;
  ways: HTMLElement;
  toolbar: HTMLElement;
  search: HTMLInputElement;
  selectAllBtn: HTMLButtonElement;
  countEl: HTMLElement;
  listEl: HTMLElement;
  emptyEl: HTMLElement;
  autoWrap: HTMLElement;
  autoToggle: HTMLInputElement;
  errorEl: HTMLElement;
  state: CrossSpace;
  phase: "loading" | "error" | "ready";
  busy: boolean;
  save(body: Change, onDone?: () => void): Promise<void>;
}

function checkedSettings(value: CrossSpace | null): CrossSpace {
  if (!value || typeof value.enabled !== "boolean" || typeof value.all_projects !== "boolean"
    || !Array.isArray(value.projects) || !value.projects.every(project => project && typeof project.project_id === "string"
      && project.project_id.trim() && typeof project.display_name === "string" && typeof project.enabled === "boolean")) {
    throw new Error(globalThis.t.text("workbench.cross-space.incomplete"));
  }
  return value;
}

function showCrossSpaceError(errorEl: HTMLElement, failure: unknown, retry?: () => void) {
  if (!failure) {
    errorEl.hidden = true;
    errorEl.replaceChildren();
    return;
  }
  molisWorkRequest.show(errorEl, failure, undefined, retry ? { retry } : undefined);
  if (retry && !stepOf(failure)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mw-btn mw-btn--secondary mw-btn--sm";
    btn.textContent = globalThis.t.text("common.control.retry");
    btn.addEventListener("click", retry);
    errorEl.append(" ", btn);
  }
  errorEl.hidden = false;
}

function buildProjectPick(ctx: CrossSpaceCtx, project: CrossSpace["projects"][number], on: boolean) {
  const { root, state, busy, save } = ctx;
  const label = document.createElement("label");
  label.className = "up-pick";
  label.dataset.crossSpaceProject = project.project_id;
  if (!on) label.setAttribute("data-off", "");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = project.enabled || state.all_projects;
  box.disabled = !on || busy || state.all_projects;
  box.addEventListener("change", () => {
    const nextChecked = box.checked;
    void save({ project_id: project.project_id, project_enabled: nextChecked }, () => {
      if (nextChecked) return;
      const message = globalThis.t.text(
        ctx.state.enabled && ctx.state.all_projects
          ? "workbench.cross-space.still-allowed-space"
          : "workbench.cross-space.revoked-space",
        { name: project.display_name },
      );
      // Restore only the explicit choice the person just removed, in the same access mode.
      const canRestore = project.enabled && ctx.state.enabled && state.all_projects === ctx.state.all_projects;
      window.molisToast?.(message, canRestore ? {
        undoLabel: globalThis.t.text("workbench.cross-space.restore"),
        undo: () => {
          if (root.isConnected && ctx.state.enabled && ctx.state.all_projects === state.all_projects && ctx.state.projects.some((p) => p.project_id === project.project_id && !p.enabled))
            void save({ project_id: project.project_id, project_enabled: true });
        },
      } : {});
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
}

function selection(ctx: CrossSpaceCtx) {
  const needle = ctx.search.value.trim().toLocaleLowerCase();
  const visible = ctx.state.projects.filter(
    (p) => !needle || (p.display_name || p.project_id).toLocaleLowerCase().includes(needle),
  );
  const clear = visible.length > 0 && visible.every((p) => p.enabled || ctx.state.all_projects);
  return { visible, clear, filtered: Boolean(needle) };
}

function paintCrossSpace(ctx: CrossSpaceCtx) {
  const { master, masterHint, ways, toolbar, search, selectAllBtn, countEl, listEl, emptyEl, autoWrap, autoToggle, state, phase, busy } = ctx;
  master.indeterminate = phase !== "ready";
  masterHint.hidden = phase !== "ready";
  if (phase !== "ready") {
    master.disabled = search.disabled = selectAllBtn.disabled = autoToggle.disabled = true;
    emptyEl.hidden = toolbar.hidden = autoWrap.hidden = true;
    listEl.hidden = phase === "error";
    if (phase === "loading") {
      const loading = document.createElement("p");
      loading.className = "mw-settings-section__note mw-loading";
      loading.setAttribute("role", "status");
      loading.textContent = globalThis.t.text("workbench.settings-assistant.loading");
      listEl.replaceChildren(loading);
    }
    return;
  }
  const on = Boolean(state.enabled);
  const projects = state.projects;
  const empty = projects.length === 0;
  master.checked = on;
  master.disabled = busy;
  masterHint.textContent = !on ? globalThis.t.text("workbench.cross-space.off-hint")
    : globalThis.t.text(state.all_projects ? "workbench.cross-space.all-hint" : "workbench.cross-space.on-hint");
  if (on) ways.removeAttribute("data-off");
  else ways.setAttribute("data-off", "");
  emptyEl.hidden = !empty;
  toolbar.hidden = listEl.hidden = empty;
  autoWrap.hidden = false;
  search.disabled = busy;
  autoToggle.disabled = !on || busy;
  autoToggle.checked = state.all_projects;
  if (empty) return;
  const checkedCount = projects.filter((p) => p.enabled || state.all_projects).length;
  countEl.textContent = globalThis.t.text("workbench.cross-space.count", { n: checkedCount, t: projects.length });
  const { visible, clear, filtered } = selection(ctx);
  selectAllBtn.disabled = !on || busy || state.all_projects || !visible.length;
  selectAllBtn.textContent = filtered
    ? globalThis.t.text(clear ? "workbench.cross-space.clear-results" : "workbench.cross-space.select-results")
    : globalThis.t.text(clear ? "workbench.cross-space.clear-all" : "workbench.cross-space.select-all");
  if (!visible.length) {
    const none = document.createElement("p");
    none.className = "mw-settings-section__note";
    none.textContent = globalThis.t.text("workbench.cross-space.no-results");
    listEl.replaceChildren(none);
  } else listEl.replaceChildren(...visible.map((project) => buildProjectPick(ctx, project, on)));
}

export function mount(root: HTMLElement) {
  if (!root || root.dataset.bound === "1") return;
  root.dataset.bound = "1";
  const API = "/api/settings/personal/cross-space";
  const ctx: CrossSpaceCtx = {
    root,
    master: root.querySelector<HTMLInputElement>("[data-cross-space-master]")!,
    masterHint: root.querySelector<HTMLElement>("[data-cross-space-switch-hint]")!,
    ways: root.querySelector<HTMLElement>("[data-cross-space-ways]")!,
    toolbar: root.querySelector<HTMLElement>("[data-cross-space-toolbar]")!,
    search: root.querySelector<HTMLInputElement>("[data-cross-space-search]")!,
    selectAllBtn: root.querySelector<HTMLButtonElement>("[data-cross-space-select-all]")!,
    countEl: root.querySelector<HTMLElement>("[data-cross-space-count]")!,
    listEl: root.querySelector<HTMLElement>("[data-cross-space-projects]")!,
    emptyEl: root.querySelector<HTMLElement>("[data-cross-space-empty]")!,
    autoWrap: root.querySelector<HTMLElement>("[data-cross-space-auto-wrap]")!,
    autoToggle: root.querySelector<HTMLInputElement>("[data-cross-space-all-projects]")!,
    errorEl: root.querySelector<HTMLElement>("[data-cross-space-error]")!,
    state: { enabled: false, all_projects: false, projects: [] },
    phase: "loading",
    busy: false,
    save: async (body, onDone) => {
      if (ctx.busy || ctx.phase !== "ready") return;
      ctx.busy = true;
      showCrossSpaceError(ctx.errorEl, null);
      paintCrossSpace(ctx);
      try {
        ctx.state = checkedSettings(await molisWorkRequest<CrossSpace>(API, { method: "POST", body }));
        window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
        onDone?.();
      } catch (failure) {
        // An interrupted batch can have committed some changes. Read back before allowing another edit.
        await load(failure);
      } finally {
        ctx.busy = false;
        paintCrossSpace(ctx);
      }
    },
  };
  ctx.master.addEventListener("change", () => void ctx.save({ enabled: ctx.master.checked }));
  ctx.autoToggle.addEventListener("change", () => void ctx.save({ all_projects: ctx.autoToggle.checked }));
  ctx.selectAllBtn.addEventListener("click", () => {
    if (ctx.selectAllBtn.disabled) return;
    const { visible, clear } = selection(ctx);
    const ids = visible.filter((p) => p.enabled === clear).map((p) => p.project_id);
    if (ids.length) void ctx.save({ project_ids: ids, project_enabled: !clear });
  });
  ctx.search.addEventListener("input", () => paintCrossSpace(ctx));
  const load = async (saveFailure?: unknown) => {
    ctx.busy = true;
    ctx.phase = "loading";
    showCrossSpaceError(ctx.errorEl, null);
    paintCrossSpace(ctx);
    try {
      ctx.state = checkedSettings(await molisWorkRequest<CrossSpace>(API, { method: "GET" }));
      ctx.phase = "ready";
      if (saveFailure) {
        showCrossSpaceError(ctx.errorEl, saveFailure);
        ctx.errorEl.append(" ", globalThis.t.text("workbench.cross-space.reloaded"));
        window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
      }
    } catch (failure) {
      ctx.phase = "error";
      showCrossSpaceError(ctx.errorEl, failure, () => void load(saveFailure));
    } finally {
      ctx.busy = false;
      paintCrossSpace(ctx);
    }
  };
  void load();
}
