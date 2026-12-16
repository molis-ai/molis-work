import type { SettingsContainer } from "../elements.js";
import { bindDelete } from "./delete.js";
interface Runtime {
  revision: string;
  selected: string;
  runtimes: { runtime_id: string; display_name: string }[];
  problem?: string;
}
declare global {
  var molisWorkRereadSettings: ((node: HTMLElement) => Promise<void>) | undefined;
}
// The workbench around these settings names the projects: the corner's list, the project menu, the project home's title. After a
// project is renamed, made or removed they are read from the page the server draws now and brought in line in place (no reload).
const followProjects = async () => {
  if (
    !document.querySelector<HTMLElement>("[data-top-corner]")! &&
    !document.querySelector<HTMLElement>("[data-project-menu]")!
  )
    return;
  const address = (document.body.dataset.routePrefix || "") + "/";
  const next = new DOMParser().parseFromString(
    await molisWorkRequest<string>(address, { as: "text", headers: { Accept: "text/html" } }),
    "text/html",
  );
  const pair = (selector: string) => [document.querySelector(selector), next.querySelector(selector)];
  const children = (selector: string) => {
    const [mine, theirs] = pair(selector);
    if (mine && theirs) mine.replaceChildren(...[...theirs.childNodes].map((node) => document.importNode(node, true)));
  };
  const words = (selector: string) => {
    const [mine, theirs] = pair(selector);
    if (mine && theirs && mine.textContent !== theirs.textContent) mine.textContent = theirs.textContent;
  };
  children("[data-top-corner] .top-corner-rows");
  children("[data-project-menu] > summary");
  children("[data-project-menu] nav");
  words("[data-top-corner] .top-corner-project-name");
  words('[data-work-surface="home"] h1');
  const [home, theirHome] = pair('[data-work-surface="home"]');
  if (home && theirHome) home.setAttribute("aria-label", theirHome.getAttribute("aria-label") || "");
  // A project's pages on the corner's right: a group per project, its own rows (the current work items) kept.
  const [right, theirRight] = pair("[data-top-corner] .top-corner-right");
  if (right && theirRight) {
    const groups = (root: Element) => [...root.querySelectorAll<HTMLElement>(":scope > [data-corner-pages]")];
    const theirs = groups(theirRight),
      ids = new Set(theirs.map((group) => group.dataset.cornerPages));
    groups(right).forEach((group) => {
      if (!ids.has(group.dataset.cornerPages)) group.remove();
    });
    for (const group of theirs) {
      const mine = groups(right).find((node) => node.dataset.cornerPages === group.dataset.cornerPages);
      if (!mine) {
        right.append(document.importNode(group, true));
        continue;
      }
      const head = mine.querySelector(".top-corner-head > strong"),
        theirHead = group.querySelector(".top-corner-head > strong");
      if (head && theirHead) head.textContent = theirHead.textContent;
    }
  }
  if (next.body.dataset.projectTitle !== undefined) document.body.dataset.projectTitle = next.body.dataset.projectTitle;
};
// The settings page that asked is read again in place, then the names the workbench shows around it.
const followChange = async (node: HTMLElement) => {
  await globalThis.molisWorkRereadSettings?.(node);
  // The change is saved and the page shows it; names around it that could not be read now are right when the project opens next.
  await followProjects().catch(() => undefined);
};
const bindRename = (scope: SettingsContainer) => {
  (scope || document).querySelectorAll<HTMLFormElement>("[data-project-rename]").forEach((form) => {
    if (form.dataset.bound === "1") return;
    form.dataset.bound = "1";
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const submit = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
      if (submit.disabled) return;
      const error = form.querySelector<HTMLElement>(".settings-form-error")!;
      submit.disabled = true;
      error.hidden = true;
      try {
        await molisWorkRequest(
          "/api/settings/projects/" + encodeURIComponent(form.dataset.projectRename!) + "/rename",
          {
            body: {
              display_name: String(new FormData(form).get("display_name") || "").trim(),
              expected_display_name: form.dataset.projectObservedName,
            },
            fallback: globalThis.t.text("workbench.project-settings.could-not-rename-project"),
          },
        );
        await followChange(form);
      } catch (caught) {
        molisWorkRequest.show(error, caught);
        error.hidden = false;
        submit.disabled = false;
      }
    });
  });
};
const bindRuntime = (scope: SettingsContainer) => {
  (scope || document).querySelectorAll<HTMLElement>("[data-project-runtime]").forEach((root) => {
    if (root.dataset.bound === "1") return;
    root.dataset.bound = "1";
    const select = root.querySelector("select")!,
      error = root.querySelector<HTMLElement>(".settings-form-error")!,
      path = root.dataset.runtimePrefix + "/api/project-settings/runtime";
    let revision: string;
    const show = (state: Runtime) => {
      revision = state.revision;
      const gone = state.selected && !state.runtimes.some((item) => item.runtime_id === state.selected);
      root.hidden = state.runtimes.length < 2 && !state.problem && !state.selected;
      select.replaceChildren(
        new Option(globalThis.t.text("workbench.project-settings.default-runtime"), ""),
        ...state.runtimes.map((item) => new Option(item.display_name, item.runtime_id)),
        ...(gone
          ? [
              new Option(
                globalThis.t.text("workbench.project-settings.unavailable", { name: state.selected }),
                state.selected,
              ),
            ]
          : []),
      );
      select.value = state.selected || "";
      error.textContent = state.problem || "";
      error.hidden = !state.problem;
    };
    select.addEventListener("change", async () => {
      if (!revision) return;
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
          /* Keep the last displayed revision and report the original save failure. */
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

export function bindIdentity(scope: SettingsContainer) {
  bindRename(scope);
  bindRuntime(scope);
  bindDelete(scope);
}
