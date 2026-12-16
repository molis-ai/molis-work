import { findPage, type SettingsContainer } from "../elements.js";
import { bindIdentity } from "./identity.js";
const embeds = new WeakSet<HTMLDetailsElement>();
// Every project on this machine (/settings/projects): a list to pick one, its settings beside it, and 新建项目. On its
// own page the picked project is the address's #fragment; in the workbench's settings it is the address the cover loaded.
function manager(scope: SettingsContainer, address = { hash: location.hash }) {
  const projectManager = findPage(scope, "[data-project-manager]");
  if (projectManager && projectManager.dataset.bound !== "1") {
    projectManager.dataset.bound = "1";
    // The settings page's own document, or its content read again in place (settings-reread.ts).
    const ownPage = scope === document || scope === document.querySelector("body.settings-page .settings-content");
    const radios = [...projectManager.querySelectorAll<HTMLInputElement>('input[name="project-focus"]')];
    const panes = projectManager.querySelectorAll<HTMLElement>("[data-project-pane]");
    const showPane = (value: string) => {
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
  createForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = new FormData(createForm);
    const error = createForm.querySelector<HTMLElement>(".settings-form-error")!;
    const submit = createForm.querySelector<HTMLButtonElement>("button[type=submit]")!;
    submit.disabled = true;
    error.hidden = true;
    try {
      const result = await molisWorkRequest<{ project_path: string }>("/api/settings/projects", {
        body: { display_name: String(values.get("display_name") || "").trim() },
        fallback: globalThis.t.text("workbench.project-settings.could-not-create-project"),
      });
      location.assign(result.project_path);
    } catch (caught) {
      molisWorkRequest.show(error, caught);
      error.hidden = false;
      submit.disabled = false;
    }
  });
}
const bindEmbedded = (root: HTMLElement) => {
  globalThis.molisWorkBindProjectIdentity(root);
  globalThis.molisWorkBindProjectGuidance?.(root);
};
const embedSeq = new WeakMap<HTMLDetailsElement, number>();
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
  const pendingNote = document.createElement("p");
  pendingNote.className = "project-settings-embed-pending";
  pendingNote.textContent = globalThis.t.text("workbench.project-settings.opening");
  target.replaceChildren(pendingNote);
  try {
    const html = await molisWorkRequest<string>(details.dataset.settingsEmbed, {
      as: "text",
      headers: { Accept: "text/html" },
    });
    if (embedSeq.get(details) !== seq || !details.isConnected || !details.open) return;
    target.innerHTML = html;
    details.dataset.loaded = "1";
    bindEmbedded(details);
  } catch (caught) {
    if (embedSeq.get(details) !== seq || !details.isConnected) return;
    delete details.dataset.loaded;
    const err = document.createElement("p");
    err.className = "settings-form-error";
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
export { bindIdentity };
export function bindManager(scope: SettingsContainer, address?: { hash: string }) {
  manager(scope, address);
  bindEmbeds(scope);
}
