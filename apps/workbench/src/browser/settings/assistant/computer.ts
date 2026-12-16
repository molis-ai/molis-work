import { element as el } from "../elements.js";
import { assistantRows } from "./rows.js";

interface App {
  name: string;
  bundle_id: string;
  built_in?: boolean;
}
interface Replies {
  "/settings": { enabled: boolean; forbidden: App[] };
  "/apps": { apps: App[] };
  "/forbidden": { forbidden: App[] };
  "/permissions": { permissions?: Record<string, boolean>; problem?: string };
}
export function bindComputer(root: HTMLElement) {
  const { settingRow, note, problem } = assistantRows(root);
  // 使用电脑: the master switch (off by default), the helper's system-permission status, and the forbidden apps the person added.
  const computer = root.querySelector<HTMLElement>("[data-assistant-computer]")!;
  if (computer) {
    const enable = computer.querySelector<HTMLInputElement>("[data-computer-enable]")!;
    const permsEl = computer.querySelector<HTMLElement>("[data-computer-perms]")!;
    const forbiddenEl = computer.querySelector<HTMLElement>("[data-computer-forbidden]")!;
    const forbidForm = computer.querySelector<HTMLFormElement>("[data-computer-forbid-form]")!;
    const forbidId = computer.querySelector<HTMLInputElement>("[data-computer-forbid-id]")!;
    const computerError = computer.querySelector<HTMLElement>("[data-computer-error]")!;
    const appSearch = computer.querySelector<HTMLInputElement>("[data-computer-app-search]")!;
    const appPicker = computer.querySelector<HTMLElement>("[data-computer-app-picker]")!;
    let currentForbidden: App[] = [];
    let discoveredApps: App[] = [];
    let appsError: unknown = null;
    const PERM: Record<string, string> = {
      accessibility: globalThis.t.text("workbench.settings-assistant.accessibility"),
      screen_recording: globalThis.t.text("workbench.settings-assistant.screen-recording"),
      input_monitoring: globalThis.t.text("workbench.settings-assistant.input-monitoring"),
    };
    const computerApi = <K extends keyof Replies>(path: K, payload?: object) =>
      molisWorkRequest<Replies[K]>("/api/computer" + path, {
        body: payload,
        fallback: globalThis.t.text("workbench.settings-assistant.not-done-please-try-again"),
      });
    const paintAppPicker = () => {
      if (!appPicker) return;
      appPicker.replaceChildren();
      if (appsError) {
        appPicker.append(problem(appsError));
        return;
      }
      if (!discoveredApps.length) {
        appPicker.append(note(globalThis.t.text("workbench.settings-assistant.no-local-apps-found")));
        return;
      }
      const query = String(appSearch?.value || "")
        .trim()
        .toLowerCase();
      const filtered = discoveredApps.filter(
        (app) => !query || app.name.toLowerCase().includes(query) || app.bundle_id.toLowerCase().includes(query),
      );
      if (!filtered.length) {
        appPicker.append(note(globalThis.t.text("workbench.settings-assistant.no-local-apps-match")));
        return;
      }
      const userSet = new Set(currentForbidden.map((app) => app.bundle_id));
      const list = el("ul", "mw-setting-list");
      filtered.slice(0, 60).forEach((app) => {
        const item = el("li");
        item.dataset.computerAppId = app.bundle_id;
        const isUserForbidden = userSet.has(app.bundle_id);
        const isBuiltinForbidden = Boolean(app.built_in);
        let control;
        if (isBuiltinForbidden) {
          control = el(
            "span",
            "mw-status mw-status--quiet",
            globalThis.t.text("workbench.settings-assistant.builtin-forbidden-tag"),
          );
        } else if (isUserForbidden) {
          control = el(
            "button",
            "mw-btn mw-btn--ghost mw-btn--sm",
            globalThis.t.text("workbench.settings-assistant.remove"),
          );
          control.type = "button";
          control.dataset.computerAppToggle = "remove";
          control.addEventListener("click", () =>
            runComputer(() =>
              computerApi("/forbidden", { remove: app.bundle_id }).then((data) => paintForbidden(data.forbidden)),
            ),
          );
        } else {
          control = el(
            "button",
            "mw-btn mw-btn--secondary mw-btn--sm",
            globalThis.t.text("workbench.settings-assistant.add-off-limits"),
          );
          control.type = "button";
          control.dataset.computerAppToggle = "add";
          control.addEventListener("click", () =>
            runComputer(() =>
              computerApi("/forbidden", { bundle_id: app.bundle_id, name: app.name }).then((data) =>
                paintForbidden(data.forbidden),
              ),
            ),
          );
        }
        item.append(settingRow(app.name, app.bundle_id, [control]));
        list.append(item);
      });
      appPicker.append(list);
    };
    const paintForbidden = (forbidden: App[]) => {
      currentForbidden = forbidden || [];
      forbiddenEl.replaceChildren();
      if (currentForbidden.length) {
        const list = el("ul", "mw-setting-list");
        currentForbidden.forEach((app) => {
          const item = el("li");
          const remove = el(
            "button",
            "mw-btn mw-btn--ghost mw-btn--sm",
            globalThis.t.text("workbench.settings-assistant.remove"),
          );
          remove.type = "button";
          remove.addEventListener("click", () =>
            runComputer(() =>
              computerApi("/forbidden", { remove: app.bundle_id }).then((data) => paintForbidden(data.forbidden)),
            ),
          );
          item.append(
            settingRow(app.name || app.bundle_id, app.name && app.name !== app.bundle_id ? app.bundle_id : "", [
              remove,
            ]),
          );
          list.append(item);
        });
        forbiddenEl.append(list);
      }
      paintAppPicker();
    };
    appSearch?.addEventListener("input", paintAppPicker);
    const paintPerms = async () => {
      if (!enable.checked) {
        permsEl.textContent = "";
        return;
      }
      try {
        const data = await computerApi("/permissions");
        if (!data.permissions) {
          permsEl.textContent = data.problem
            ? globalThis.t.text("workbench.settings-assistant.computer-helper", { reason: data.problem })
            : globalThis.t.text("workbench.settings-assistant.computer-helper-not-ready-yet");
          return;
        }
        const missing = Object.keys(data.permissions)
          .filter((key) => !data.permissions![key])
          .map((key) => PERM[key] || key);
        permsEl.textContent = missing.length
          ? globalThis.t.text("workbench.settings-assistant.still-missing-system-permissions", {
              permissions: globalThis.listArg(missing),
            })
          : globalThis.t.text("workbench.settings-assistant.all-system-permissions-granted");
      } catch (failure) {
        molisWorkRequest.show(permsEl, failure);
      }
    };
    const runComputer = async (work: () => Promise<void>) => {
      computerError.hidden = true;
      try {
        await work();
      } catch (failure) {
        molisWorkRequest.show(computerError, failure);
        computerError.hidden = false;
      }
    };
    enable.addEventListener("change", () => {
      const wanted = enable.checked;
      enable.disabled = true;
      void runComputer(async () => {
        try {
          const data = await computerApi("/settings", { enabled: wanted });
          enable.checked = data.enabled;
          await paintPerms();
        } catch (failure) {
          enable.checked = !wanted;
          throw failure;
        } finally {
          enable.disabled = false;
        }
      });
    });
    forbidForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const id = String(forbidId.value || "").trim();
      if (!id) return;
      void runComputer(async () => {
        const data = await computerApi("/forbidden", { bundle_id: id, name: id });
        forbidId.value = "";
        paintForbidden(data.forbidden);
      });
    });
    void runComputer(async () => {
      const [settingsRes, appsRes] = await Promise.allSettled([computerApi("/settings"), computerApi("/apps")]);
      if (appsRes.status === "fulfilled") {
        appsError = null;
        discoveredApps = Array.isArray(appsRes.value?.apps) ? appsRes.value.apps : [];
      } else {
        appsError = appsRes.reason;
        discoveredApps = [];
      }
      if (settingsRes.status === "rejected") {
        paintAppPicker();
        throw settingsRes.reason;
      }
      const data = settingsRes.value;
      enable.checked = data.enabled;
      paintForbidden(data.forbidden);
      await paintPerms();
    });
  }
}
