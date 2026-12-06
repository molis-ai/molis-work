import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";

/**
 * The bundle's entry (dist/settings-update-client.js): 设置 › 运行与更新, bound wherever the page is placed (`molisWorkBindUpdateSettings`,
 * called by the settings area for each page it shows, and once for a page opened on its own).
 *
 * 运行 (resident-runtime-design §5): with the desktop's commands at hand the section shows its two switches, read from the desktop each time
 * (`runtime_settings_get`; login at start is the system's own answer), and a change goes back the same way (`runtime_settings_set`); a
 * refusal puts the switch back and says why. Without them the section stays hidden.
 *
 * 更新 (U3 §5.4): the confirm dialog asks the desktop to go back (`rollback_to_previous`, granted only to this page in the main window);
 * while it runs the page says so, and when it is done the page reloads from whichever program is serving then. A refusal comes back into
 * the dialog. 「重新装上」 lifts the hold through the Host.
 */
interface RunningSettings { launch_at_login: boolean; keep_running: boolean }
interface TauriBridge { core: { invoke(command: string, args?: Record<string, unknown>): Promise<unknown> } }
const page = globalThis as typeof globalThis & { molisWorkRequest: UiRequest; __TAURI__?: TauriBridge; molisWorkBindUpdateSettings?: (container?: ParentNode) => void };

function bindRunning(root: HTMLElement, bridge: TauriBridge): void {
  root.querySelector<HTMLElement>("[data-running-switches]")?.removeAttribute("hidden");
  const error = root.querySelector<HTMLElement>("[data-running-error]");
  const switches = [...root.querySelectorAll<HTMLInputElement>("[data-running-setting]")];
  const show = (failure: unknown) => {
    if (!error) return;
    error.textContent = String(failure);
    error.hidden = false;
  };
  const apply = (settings: RunningSettings) => {
    for (const control of switches) {
      control.checked = settings[control.dataset.runningSetting as keyof RunningSettings] === true;
      control.disabled = false;
    }
  };
  bridge.core.invoke("runtime_settings_get").then(value => apply(value as RunningSettings)).catch(show);
  for (const control of switches) {
    control.addEventListener("change", async () => {
      const wanted = control.checked;
      control.disabled = true;
      if (error) error.hidden = true;
      try {
        apply(await bridge.core.invoke("runtime_settings_set", { key: control.dataset.runningSetting, value: wanted }) as RunningSettings);
      } catch (failure) {
        control.checked = !wanted;
        control.disabled = false;
        show(failure);
      }
    });
  }
}

function bindRollback(root: HTMLElement, bridge: TauriBridge | undefined): void {
  // The desktop goes back itself; a browser keeps the command that does the same.
  if (bridge) {
    root.querySelector<HTMLElement>("[data-rollback-open]")?.removeAttribute("hidden");
    for (const node of root.querySelectorAll<HTMLElement>("[data-rollback-command]")) node.hidden = true;
  }
  const dialog = root.querySelector<HTMLDialogElement>("[data-rollback-dialog]");
  const error = root.querySelector<HTMLElement>("[data-rollback-error]"), progress = root.querySelector<HTMLElement>("[data-rollback-progress]");
  const confirm = root.querySelector<HTMLButtonElement>("[data-rollback-confirm]"), save = root.querySelector<HTMLInputElement>("[data-rollback-save]");
  root.querySelector("[data-rollback-open]")?.addEventListener("click", () => dialog?.showModal());
  confirm?.addEventListener("click", async () => {
    if (!dialog || !error || !progress || !bridge) return;
    confirm.disabled = true; error.hidden = true; dialog.close(); progress.hidden = false;
    try {
      await bridge.core.invoke("rollback_to_previous", { saveCurrent: save?.checked ?? true });
      location.reload();
    } catch (failure) {
      progress.hidden = true; confirm.disabled = false;
      error.textContent = String(failure); error.hidden = false; dialog.showModal();
    }
  });
  const lift = root.querySelector<HTMLButtonElement>("[data-rollback-lift]");
  const liftError = (): HTMLElement => {
    const existing = root.querySelector<HTMLElement>("[data-rollback-lift-error]");
    if (existing) return existing;
    const node = document.createElement("p");
    node.className = "settings-form-error";
    node.setAttribute("role", "alert");
    node.dataset.rollbackLiftError = "";
    (lift?.closest("[data-rollback-held]") ?? root).after(node);
    return node;
  };
  lift?.addEventListener("click", async () => {
    lift.disabled = true;
    const note = root.querySelector<HTMLElement>("[data-rollback-lift-error]");
    if (note) note.hidden = true;
    try { await page.molisWorkRequest("/api/update/hold/lift", { method: "POST", body: {} }); location.reload(); }
    catch (failure) {
      lift.disabled = false;
      const target = liftError();
      page.molisWorkRequest.show(target, failure);
      target.hidden = false;
    }
  });
}

page.molisWorkBindUpdateSettings = (container: ParentNode = document) => {
  const roots = [...(container instanceof HTMLElement && container.matches("[data-update-settings]") ? [container] : []),
    ...container.querySelectorAll<HTMLElement>("[data-update-settings]")];
  for (const root of roots) {
    if (root.dataset.updateBound) continue;
    root.dataset.updateBound = "1";
    if (page.__TAURI__) bindRunning(root, page.__TAURI__);
    bindRollback(root, page.__TAURI__);
  }
};
page.molisWorkBindUpdateSettings(document);

export {};
