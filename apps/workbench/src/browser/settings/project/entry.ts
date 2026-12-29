import { bindProjectSharing } from "../../project-sharing.js";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { element as el, findPage, type SettingsContainer } from "../elements.js";

interface Runtime {
  revision: string;
  selected: string;
  runtimes: { runtime_id: string; display_name: string }[];
  problem?: string;
}

const embeds = new WeakSet<HTMLDetailsElement>();
const embedSeq = new WeakMap<HTMLDetailsElement, number>();

// The workbench around these settings names the projects: the project circle's list and the project home's title. After a project is
// renamed, made or removed they are read from the page the server draws now and brought in line in place (no reload).
let projectRead = 0;
const followProjects = async () => {
  const list = document.querySelector<HTMLElement>("[data-project-panel] .project-panel-list");
  if (!list) return;
  const read = ++projectRead;
  const next = new DOMParser().parseFromString(
    await molisWorkRequest<string>((document.body.dataset.routePrefix || "") + "/", {
      as: "text",
      headers: { Accept: "text/html" },
    }),
    "text/html",
  );
  if (read !== projectRead || !list.isConnected) return;
  const rows = next.querySelector("[data-project-panel] .project-panel-list");
  if (rows) {
    const fresh = document.importNode(rows, true);
    const name = document.querySelector("[data-project-home] span"), nextName = next.querySelector("[data-project-home] span");
    if (name && nextName) name.textContent = nextName.textContent;
    const find = list.querySelector<HTMLInputElement>("[data-project-picker]:not([hidden]) [data-project-find]");
    const focused = find && list.contains(document.activeElement);
    for (const live of ["[data-project-matters]", "[data-project-waiting]"]) {
      const mine = list.querySelector(live);
      if (mine) fresh.querySelector(live)?.replaceWith(mine);
    }
    list.replaceChildren(...fresh.childNodes);
    // The editor stays mounted and hidden while its picker is open, even when a rename lands mid-search.
    if (find) {
      list.querySelector<HTMLElement>("[data-project-choose]")!.ariaExpanded = "true";
      list.querySelector<HTMLElement>("[data-project-picker]")!.hidden = false;
      const search = list.querySelector<HTMLInputElement>("[data-project-find]")!;
      search.value = find.value;
      search.dispatchEvent(new Event("input", { bubbles: true }));
      if (focused) search.focus({ preventScroll: true });
    }
  }
  const home = document.querySelector('[data-work-surface="home"]'),
    theirs = next.querySelector('[data-work-surface="home"]');
  if (home && theirs) {
    home.setAttribute("aria-label", theirs.getAttribute("aria-label") || "");
    const title = home.querySelector("h1"),
      now = theirs.querySelector("h1");
    if (title && now && title.textContent !== now.textContent) title.textContent = now.textContent;
  }
  if (next.body.dataset.projectTitle !== undefined) document.body.dataset.projectTitle = next.body.dataset.projectTitle;
};

const bindRename = (scope: SettingsContainer) => {
  (scope || document).querySelectorAll<HTMLFormElement>("[data-project-rename]").forEach((form) => {
    if (form.dataset.bound === "1") return;
    form.dataset.bound = "1";
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const submit = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
      if (submit.disabled) return;
      const name = form.querySelector<HTMLInputElement>('input[name="display_name"]')!;
      const submitted = name.value;
      const error = form.querySelector<HTMLElement>(".settings-form-error")!;
      submit.disabled = true;
      error.hidden = true;
      try {
        const { project } = await molisWorkRequest<{ project: { project_id: string; display_name: string } }>(
          "/api/settings/projects/" + encodeURIComponent(form.dataset.projectRename!) + "/rename",
          {
            body: {
              display_name: submitted.trim(),
              expected_display_name: form.dataset.projectObservedName,
            },
            fallback: globalThis.t.text("workbench.project-settings.could-not-rename-project"),
          },
        );
        // Replacing the manager here would discard later edits, including drafts on other projects.
        if (project.project_id !== form.dataset.projectRename) return;
        form.dataset.projectObservedName = project.display_name;
        name.defaultValue = project.display_name;
        if (name.value === submitted && name.value !== project.display_name) name.value = project.display_name;
        const page = form.closest("[data-project-manager]") ?? form.closest("[data-project-pane]") ?? scope;
        for (const label of page.querySelectorAll<HTMLElement>("[data-project-name-for]")) {
          if (label.dataset.projectNameFor === project.project_id) label.textContent = project.display_name;
        }
        void followProjects().catch(() => undefined);
      } catch (caught) {
        molisWorkRequest.show(error, caught);
        error.hidden = false;
      } finally {
        submit.disabled = false;
      }
    });
  });
};

const bindRuntime = (scope: SettingsContainer) => {
  (scope || document).querySelectorAll<HTMLElement>("[data-project-runtime]").forEach((root) => {
    if (root.dataset.bound === "1") return;
    root.dataset.bound = "1";
    const select = root.querySelector("select")!;
    const error = root.querySelector<HTMLElement>(".settings-form-error")!;
    const path = root.dataset.runtimePrefix + "/api/project-settings/runtime";
    let revision: string, confirmed = "";
    const show = (state: Runtime) => {
      revision = state.revision;
      const gone = state.selected && !state.runtimes.some((item) => item.runtime_id === state.selected);
      root.hidden = state.runtimes.length < 2 && !state.problem && !state.selected;
      select.replaceChildren(
        new Option(globalThis.t.text("workbench.project-settings.default-runtime"), ""),
        ...state.runtimes.map((item) => new Option(item.display_name, item.runtime_id)),
        ...(gone
          ? [new Option(globalThis.t.text("workbench.project-settings.unavailable", { name: state.selected }), state.selected)]
          : []),
      );
      confirmed = state.selected || "";
      select.value = confirmed;
      error.textContent = state.problem || "";
      error.hidden = !state.problem;
    };
    select.addEventListener("change", async () => {
      if (!revision || select.disabled) return;
      select.disabled = true;
      try {
        show(
          await molisWorkRequest<Runtime>(path, {
            body: { runtime_id: select.value || null, expected_revision: revision, request_id: crypto.randomUUID() },
            fallback: globalThis.t.text("workbench.project-settings.could-not-change-runtime"),
          }),
        );
      } catch (caught) {
        try {
          show(await molisWorkRequest<Runtime>(path));
        } catch {
          select.value = confirmed;
        }
        molisWorkRequest.show(error, caught);
        error.hidden = false;
      } finally {
        select.disabled = false;
      }
    });
    void molisWorkRequest<Runtime>(path).then(show, () => null);
  });
};

interface DeleteParts {
  dialog: HTMLDialogElement;
  form: HTMLFormElement;
  confirmation: HTMLInputElement;
  confirmRow: HTMLElement;
  submit: HTMLButtonElement;
  error: HTMLElement;
  cancel: HTMLButtonElement;
  names: Element;
  question: HTMLElement;
  options: HTMLButtonElement[];
  busyNotice: HTMLElement;
  title: Element;
  formBody: HTMLElement;
  kept: HTMLElement;
  actions: HTMLElement;
  done: HTMLElement;
  keepInstead: HTMLButtonElement;
}

interface DeleteState {
  busy: boolean;
  cleanupPending: boolean;
  unsure: boolean;
  deletionKey: string | null;
  asks: boolean | null;
  choice: string | null;
  scopeTurn: number;
}

function queryDeleteParts(dialog: HTMLDialogElement): DeleteParts {
  const form = dialog.querySelector("form")!;
  const question = dialog.querySelector<HTMLElement>("[data-project-delete-output]")!;
  return {
    dialog,
    form,
    confirmation: form.elements.namedItem("delete_confirmed") as HTMLInputElement,
    confirmRow: dialog.querySelector<HTMLElement>("[data-project-delete-confirm]")!,
    submit: form.querySelector<HTMLButtonElement>("button[type=submit]")!,
    error: dialog.querySelector<HTMLElement>("[data-project-delete-error]")!,
    cancel: dialog.querySelector<HTMLButtonElement>("[data-project-delete-cancel]")!,
    names: dialog.querySelector("[data-project-delete-scope] span")!,
    question,
    options: [...question.querySelectorAll<HTMLButtonElement>("[data-ix-option]")],
    busyNotice: dialog.querySelector<HTMLElement>("[data-project-delete-busy]")!,
    title: dialog.querySelector("header h2")!,
    formBody: dialog.querySelector<HTMLElement>(".runtime-plan-body:not([data-project-delete-kept])")!,
    kept: dialog.querySelector<HTMLElement>("[data-project-delete-kept]")!,
    actions: dialog.querySelector<HTMLElement>("[data-project-delete-actions]")!,
    done: dialog.querySelector<HTMLElement>("[data-project-delete-done]")!,
    keepInstead: dialog.querySelector<HTMLButtonElement>("[data-project-delete-keep-instead]")!,
  };
}

function canDelete(parts: DeleteParts, state: DeleteState): boolean {
  return !state.busy && state.asks !== null && (state.cleanupPending || (state.asks ? state.choice !== null : parts.confirmation.checked));
}

function paintDeleteDialog(parts: DeleteParts, state: DeleteState) {
  const locked = state.cleanupPending || state.unsure;
  const ready = canDelete(parts, state);
  parts.question.hidden = !state.asks;
  parts.confirmRow.hidden = state.asks !== false;
  parts.options.forEach((option) => {
    const on = option.dataset.ixOption === state.choice;
    option.setAttribute("aria-checked", on ? "true" : "false");
    option.tabIndex = on || (state.choice === null && option === parts.options[0]) ? 0 : -1;
    option.disabled = state.busy || locked;
  });
  parts.confirmation.disabled = state.asks !== false || state.busy || locked;
  parts.keepInstead.disabled = state.busy || locked;
  if (state.cleanupPending) parts.busyNotice.hidden = true;
  parts.submit.disabled = !ready;
  const label = state.cleanupPending
    ? globalThis.t.text("workbench.project-settings.retry-cleanup")
    : state.asks && state.choice === "delete"
      ? globalThis.t.text("workbench.project-settings-folds.delete-project-files")
      : state.asks && state.choice === "keep"
        ? globalThis.t.text("workbench.project-settings-folds.delete-project-keep-files")
        : globalThis.t.text("workbench.project-settings-folds.confirm-project-deletion");
  const action = state.busy ? globalThis.t.text("workbench.project-settings.deleting")
    : state.asks === null && parts.error.hidden ? globalThis.t.text("common.reading.checking") : label;
  if (parts.submit.textContent !== action) parts.submit.textContent = action;
}

function bindDeleteDialog(dialog: HTMLDialogElement, scope: SettingsContainer) {
  const root = dialog.closest("[data-project-pane], .project-settings-page") || scope || document;
  const parts = queryDeleteParts(dialog);
  const state: DeleteState = {
    busy: false,
    cleanupPending: false,
    unsure: false,
    deletionKey: null,
    asks: null,
    choice: null,
    scopeTurn: 0,
  };
  const paint = () => paintDeleteDialog(parts, state);
  const choose = (value: string, focus: boolean) => {
    if (state.busy || state.cleanupPending || state.unsure) return;
    state.choice = value;
    parts.busyNotice.hidden = true;
    paint();
    if (focus) parts.options.find((option) => option.dataset.ixOption === value)?.focus();
  };
  parts.options.forEach((option, index) => {
    option.addEventListener("click", () => choose(option.dataset.ixOption!, false));
    option.addEventListener("keydown", (event) => {
      const step =
        event.key === "ArrowDown" || event.key === "ArrowRight"
          ? 1
          : event.key === "ArrowUp" || event.key === "ArrowLeft"
            ? -1
            : 0;
      if (!step) return;
      event.preventDefault();
      choose(parts.options[(index + step + parts.options.length) % parts.options.length].dataset.ixOption!, true);
    });
  });
  parts.keepInstead.addEventListener("click", () => choose("keep", true));
  const loadScope = () => {
    const turn = ++state.scopeTurn;
    const language = document.documentElement.dataset.uiLanguageTag;
    return molisWorkRequest<{ owners: { label: string }[]; default_output: string }>(
      "/api/settings/projects/" + encodeURIComponent(parts.form.dataset.projectDelete!) + "/delete-scope",
    )
      .then((result) => {
        if (turn !== state.scopeTurn || !dialog.open || !dialog.isConnected) return;
        if (document.documentElement.dataset.uiLanguageTag === language)
          parts.names.textContent = globalThis.format.list.text(result.owners.map((owner) => owner.label));
        if (!state.deletionKey) {
          state.asks = result.default_output === "has_files";
          paint();
        }
      })
      .catch(() => {
        if (turn !== state.scopeTurn || !dialog.open || !dialog.isConnected || state.deletionKey) return;
        parts.error.textContent = globalThis.t.text("workbench.project-settings.scope-failed");
        parts.error.hidden = false;
        paint();
      });
  };
  const showKept = (path: string) => {
    parts.title.textContent = globalThis.t.text("workbench.project-settings.project-deleted");
    parts.formBody.hidden = parts.actions.hidden = true;
    parts.kept.hidden = parts.done.hidden = false;
    parts.kept.querySelector<HTMLElement>("[data-project-delete-kept-path]")!.textContent = path;
    state.busy = true;
    requestAnimationFrame(() => parts.done.querySelector("a")?.focus({ preventScroll: true }));
  };
  parts.kept.querySelector<HTMLElement>("[data-project-delete-copy]")!.addEventListener("click", async (event) => {
    const path = parts.kept.querySelector<HTMLElement>("[data-project-delete-kept-path]")!.textContent!;
    if (window.molisCopy) {
      await window.molisCopy(event.currentTarget as HTMLButtonElement, () => path, {
        done: globalThis.t.text("workbench.project-settings.copied"),
        failed: globalThis.t.text("workbench.project-settings.couldn-t-copy"),
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(path);
    } catch (caught) {
      molisWorkRequest.show(parts.error, caught);
    }
  });
  parts.done.querySelector("a")!.addEventListener("click", (event) => {
    event.preventDefault();
    location.assign(parts.form.dataset.projectDirectoryHref!);
  });
  root.querySelector<HTMLElement>("[data-project-delete-open]")!?.addEventListener("click", () => {
    if (!state.deletionKey) {
      parts.confirmation.checked = false;
      state.choice = null;
      state.asks = null;
      parts.error.hidden = parts.busyNotice.hidden = true;
      parts.title.textContent = globalThis.t.text("workbench.project-settings-folds.delete-project");
    }
    paint();
    dialog.showModal();
    if (!state.deletionKey) void loadScope();
  });
  parts.cancel.addEventListener("click", () => {
    if (!state.busy) dialog.close();
  });
  dialog.addEventListener("cancel", (event) => {
    if (state.busy && parts.kept.hidden) event.preventDefault();
  });
  parts.confirmation.addEventListener("change", paint);
  parts.form.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitDelete(parts, state, showKept, paint);
  });
}

async function submitDelete(parts: DeleteParts, state: DeleteState, showKept: (path: string) => void, paint: () => void) {
  const ready = canDelete(parts, state);
  if (!ready) return;
  state.deletionKey ||= crypto.randomUUID();
  state.busy = true;
  parts.cancel.disabled = true;
  parts.error.hidden = true;
  paint();
  try {
    const result = await molisWorkRequest<{ deletion: { cleanup_state: string }; kept_output_directory?: string }>(
      "/api/settings/projects/" + encodeURIComponent(parts.form.dataset.projectDelete!) + "/delete",
      {
        body: {
          delete_confirmed: true,
          idempotency_key: state.deletionKey,
          ...(state.asks && state.choice ? { output_files: state.choice } : {}),
        },
        fallback: globalThis.t.text("workbench.project-settings.could-not-delete-project"),
      },
    );
    state.unsure = false;
    state.cleanupPending = result.deletion.cleanup_state !== "complete";
    if (state.cleanupPending) throw new Error(globalThis.t.text("workbench.project-settings.removed-project-data-pending"));
    parts.busyNotice.hidden = true;
    if (result.kept_output_directory) {
      showKept(result.kept_output_directory);
      return;
    }
    location.assign(parts.form.dataset.projectDirectoryHref!);
  } catch (caught) {
    state.busy = false;
    parts.cancel.disabled = false;
    if ((caught as UiRequestFailure)?.code === "catalog.project_task_live") {
      state.deletionKey = null;
      state.unsure = false;
      const shown = !parts.busyNotice.hidden;
      parts.busyNotice.hidden = false;
      parts.busyNotice.classList.remove("is-nudged", "mw-alert--rise");
      void parts.busyNotice.offsetWidth;
      parts.busyNotice.classList.add(shown ? "is-nudged" : "mw-alert--rise");
      parts.busyNotice.scrollIntoView({ block: "nearest" });
    } else {
      if (!state.cleanupPending) {
        state.unsure = stepOf(caught) === "check_result";
        if (!state.unsure) state.deletionKey = null;
      }
      molisWorkRequest.show(parts.error, caught);
      parts.error.hidden = false;
      parts.error.scrollIntoView({ block: "nearest" });
    }
    paint();
  }
}

const bindDelete = (scope: SettingsContainer) => {
  (scope || document).querySelectorAll<HTMLDialogElement>("[data-project-delete-dialog]").forEach((dialog) => {
    if (dialog.dataset.bound === "1") return;
    dialog.dataset.bound = "1";
    bindDeleteDialog(dialog, scope);
  });
};

export function bindIdentity(scope: SettingsContainer) {
  bindRename(scope);
  bindRuntime(scope);
  bindDelete(scope);
}

// Every project on this machine (/settings/projects): a list to pick one, its settings beside it, and 新建项目.
function manager(scope: SettingsContainer, address = { hash: location.hash }) {
  const projectManager = findPage(scope, "[data-project-manager]");
  let selection = 0;
  if (projectManager && projectManager.dataset.bound !== "1") {
    projectManager.dataset.bound = "1";
    const ownPage = scope === document || scope === document.querySelector("body.settings-page .settings-content");
    const radios = [...projectManager.querySelectorAll<HTMLInputElement>('input[name="project-focus"]')];
    const panes = projectManager.querySelectorAll<HTMLElement>("[data-project-pane]");
    const showPane = (value: string) => {
      selection++;
      panes.forEach((pane) => {
        const hide = pane.dataset.projectPane !== value;
        if (hide && !pane.hidden) resetEmbeds(pane);
        pane.hidden = hide;
      });
    };
    const applyHash = (hash: string) => {
      let raw = "";
      try {
        raw = decodeURIComponent(String(hash || "").replace(/^#/, ""));
      } catch {
        return;
      }
      const match = raw && radios.find((radio) => radio.value === raw);
      if (!match) return;
      match.checked = true;
      showPane(match.value);
    };
    radios.forEach((radio) => {
      radio.addEventListener("change", () => {
        if (!radio.checked) return;
        showPane(radio.value);
        const next = "#" + encodeURIComponent(radio.value);
        if (ownPage && location.hash !== next) history.replaceState(null, "", next);
      });
    });
    if (ownPage) window.addEventListener("hashchange", () => applyHash(location.hash));
    applyHash(address.hash);
  }
  const createForm = scope.querySelector<HTMLFormElement>("[data-project-create]")!;
  if (!createForm || createForm.dataset.bound === "1") return;
  createForm.dataset.bound = "1";
  const name = createForm.querySelector<HTMLInputElement>('input[name="display_name"]')!;
  let edits = 0;
  name.addEventListener("input", () => { edits++; });
  createForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = createForm.querySelector<HTMLElement>(".settings-form-error")!;
    const submit = createForm.querySelector<HTMLButtonElement>("button[type=submit]")!;
    if (submit.disabled) return;
    const selected = selection, edited = edits, submitted = name.value;
    const visible = () => name.isConnected && name.checkVisibility({ visibilityProperty: true });
    submit.disabled = true;
    error.hidden = true;
    let result: { project_path: string; project: { display_name: string } };
    try {
      result = await molisWorkRequest<typeof result>("/api/settings/projects", {
        body: { display_name: submitted.trim() },
        fallback: globalThis.t.text("workbench.project-settings.could-not-create-project"),
      });
    } catch (caught) {
      molisWorkRequest.show(error, caught);
      error.hidden = false;
      submit.disabled = false;
      if (!visible()) window.molisToast?.(molisWorkRequest.text(caught), { tone: "error" });
      return;
    }
    const open = () => location.assign(result.project_path);
    const unchanged = edited === edits && name.value === submitted;
    if (unchanged && selection === selected && visible()) return open();
    if (unchanged) name.value = "";
    submit.disabled = false;
    void followProjects().catch(() => undefined);
    window.molisToast?.(globalThis.t.text("workbench.project-settings.created", { name: result.project.display_name }), {
      tone: "success", action: { label: globalThis.t.text("common.control.open"), onClick: open },
    });
  });
}

const resetEmbed = (details: HTMLDetailsElement) => {
  const target = details.querySelector<HTMLElement>("[data-settings-embed-target]")!;
  if (!target || !details.dataset.settingsEmbed) return;
  embedSeq.set(details, (embedSeq.get(details) || 0) + 1);
  details.open = false;
  target.replaceChildren();
  delete details.dataset.loaded;
};
function resetEmbeds(root: HTMLElement) {
  root?.querySelectorAll<HTMLDetailsElement>("[data-settings-embed][data-loaded]").forEach(resetEmbed);
}
const loadEmbed = async (details: HTMLDetailsElement) => {
  if (
    !details.open ||
    details.dataset.loaded === "1" ||
    details.dataset.loaded === "pending" ||
    !details.dataset.settingsEmbed
  )
    return;
  const target = details.querySelector<HTMLElement>("[data-settings-embed-target]")!;
  if (!target) return;
  const seq = (embedSeq.get(details) || 0) + 1;
  embedSeq.set(details, seq);
  details.dataset.loaded = "pending";
  target.replaceChildren(el("p", "project-settings-embed-pending", globalThis.t.text("workbench.project-settings.opening")));
  try {
    const html = await molisWorkRequest<string>(details.dataset.settingsEmbed, {
      as: "text",
      headers: { Accept: "text/html" },
    });
    if (embedSeq.get(details) !== seq || !details.isConnected || !details.open) return;
    target.innerHTML = html;
    details.dataset.loaded = "1";
    globalThis.molisWorkBindProjectIdentity(details);
    globalThis.molisWorkBindProjectGuidance?.(details);
  } catch (caught) {
    if (embedSeq.get(details) !== seq || !details.isConnected) return;
    delete details.dataset.loaded;
    const err = el("p", "settings-form-error");
    err.setAttribute("role", "alert");
    molisWorkRequest.show(err, caught, globalThis.t.text("workbench.project-settings.could-not-open-settings-section"));
    target.replaceChildren(err);
  }
};
function bindEmbeds(scope: SettingsContainer) {
  scope.querySelectorAll<HTMLDetailsElement>("[data-settings-embed]").forEach((details) => {
    if (embeds.has(details)) return;
    embeds.add(details);
    details.addEventListener("toggle", () => {
      if (details.open) void loadEmbed(details);
    });
    if (details.open) void loadEmbed(details);
  });
}

export function bindManager(scope: SettingsContainer, address?: { hash: string }) {
  manager(scope, address);
  for (const details of scope.querySelectorAll<HTMLDetailsElement>("[data-project-sharing]")) bindProjectSharing(details);
  bindEmbeds(scope);
}
