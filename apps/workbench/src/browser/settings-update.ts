/**
 * The bundle's entry (dist/settings-update-client.js): 设置 › 运行与更新, bound wherever the page is placed (`molisWorkBindUpdateSettings`,
 * called by the settings area for each page it shows, and once for a page opened on its own).
 *
 * 运行 (resident-runtime-design §5): with the desktop's commands at hand the section shows its two switches, read from the desktop each time
 * (`runtime_settings_get`; login at start is the system's own answer), and a change goes back the same way (`runtime_settings_set`); a
 * refusal puts the switch back and says why. Without them the section stays hidden.
 */
import { confirmUnsavedLeave } from "./page-dialog.js";

interface RunningSettings { launch_at_login: boolean; keep_running: boolean }
interface TauriBridge { core: { invoke(command: string, args?: Record<string, unknown>): Promise<unknown> } }
const page = globalThis as typeof globalThis & { __TAURI__?: TauriBridge; molisWorkBindUpdateSettings?: (container?: ParentNode) => void };

function bindRunning(root: HTMLElement, bridge: TauriBridge): void {
  // An embedded settings panel has the workbench's URL. Only the main update document may invoke these commands.
  if (window !== window.top) return;
  if (location.pathname !== "/settings/update") {
    const open = root.querySelector<HTMLElement>("[data-running-open]");
    if (!open) return;
    open.hidden = false;
    const button = open.querySelector("button")!, error = open.querySelector<HTMLElement>("[role=alert]")!;
    button.addEventListener("click", async () => {
      const transition = globalThis.molisWorkAccountTransition;
      if (transition?.preparing || button.disabled) return;
      error.hidden = true;
      button.disabled = true;
      button.ariaBusy = "true";
      const target = new URL("/settings/update?desktop=running", location.origin);
      const project = document.body.dataset.projectId;
      if (project) target.searchParams.set("project", project);
      try {
        const go = await confirmUnsavedLeave({ transition, purpose: "reload",
          prompt: () => ({ title: globalThis.t.text("workbench.settings-running.leave") }) });
        if (go) return location.assign(target);
      } catch (failure) {
        if (!(failure instanceof DOMException && failure.name === "AbortError")) {
          error.textContent = globalThis.t.text("workbench.settings-running.open-failed");
          error.hidden = false;
        }
      } finally {
        button.disabled = false;
        button.ariaBusy = null;
      }
      transition?.resume();
    });
    return;
  }
  root.querySelector<HTMLElement>("[data-running-switches]")?.removeAttribute("hidden");
  const error = root.querySelector<HTMLElement>("[data-running-error]");
  const switches = [...root.querySelectorAll<HTMLInputElement>("[data-running-setting]")];
  const show = (failure: unknown) => {
    if (!error) return;
    // The desktop answers a refusal with its own words; anything else is not words for the person.
    error.textContent = typeof failure === "string" && failure.trim() ? failure : globalThis.t.text("common.error.internal");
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
      for (const item of switches) item.disabled = true;
      if (error) error.hidden = true;
      try {
        apply(await bridge.core.invoke("runtime_settings_set", { key: control.dataset.runningSetting, value: wanted }) as RunningSettings);
      } catch (failure) {
        control.checked = !wanted;
        for (const item of switches) item.disabled = false;
        show(failure);
      }
    });
  }
}

page.molisWorkBindUpdateSettings = (container: ParentNode = document) => {
  const roots = [...(container instanceof HTMLElement && container.matches("[data-update-settings]") ? [container] : []),
    ...container.querySelectorAll<HTMLElement>("[data-update-settings]")];
  for (const root of roots) {
    if (root.dataset.updateBound) continue;
    root.dataset.updateBound = "1";
    if (page.__TAURI__) bindRunning(root, page.__TAURI__);
  }
};
page.molisWorkBindUpdateSettings(document);

export {};
