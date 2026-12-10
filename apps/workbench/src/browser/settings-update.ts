/**
 * The bundle's entry (dist/settings-update-client.js): 设置 › 运行与更新, bound wherever the page is placed (`molisWorkBindUpdateSettings`,
 * called by the settings area for each page it shows, and once for a page opened on its own).
 *
 * 运行 (resident-runtime-design §5): with the desktop's commands at hand the section shows its two switches, read from the desktop each time
 * (`runtime_settings_get`; login at start is the system's own answer), and a change goes back the same way (`runtime_settings_set`); a
 * refusal puts the switch back and says why. Without them the section stays hidden.
 */
interface RunningSettings { launch_at_login: boolean; keep_running: boolean }
interface TauriBridge { core: { invoke(command: string, args?: Record<string, unknown>): Promise<unknown> } }
const page = globalThis as typeof globalThis & { __TAURI__?: TauriBridge; molisWorkBindUpdateSettings?: (container?: ParentNode) => void };

function bindRunning(root: HTMLElement, bridge: TauriBridge): void {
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
