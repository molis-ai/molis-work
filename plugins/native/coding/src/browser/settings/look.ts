import { showFailure } from "../dom.js";
import { codingRequest, type CodingSettingsHost } from "./mcp.js";

const uiText = globalThis.t;

/** The switch for having each piece of work looked over (115-8), the same one that stands beside what a look found. */
export function mountLookSetting(host: CodingSettingsHost, root: HTMLElement): void {
  const control = root.querySelector<HTMLInputElement>("[data-coding-look-setting]"), note = root.querySelector<HTMLElement>("[data-coding-look-status]");
  if (!control || !note) return;
  const words = (saving: boolean) => uiText.text(saving ? "coding.settings.look.failed" : "coding.settings.look.unread");
  const ask = (body?: { on: boolean }) => codingRequest<{ on: boolean }>(host.pluginRoute, "/look-setting", body, words(body !== undefined), { scope: host.scope, signal: host.scope.signal });
  const show = ({ on }: { on: boolean }) => { control.checked = on; control.disabled = false; note.textContent = ""; };
  const failed = (error: unknown, saving: boolean) => { if (host.scope.alive) showFailure(note, error, words(saving)); };
  const read = () => void ask().then(show, error => failed(error, false));
  control.addEventListener("change", () => {
    const on = control.checked;
    control.disabled = true;
    void ask({ on }).then(show, error => { show({ on: !on }); failed(error, true); });
  }, { signal: host.scope.signal });
  const off = host.onRefresh(read);
  if (typeof off === "function") host.scope.own(off);
  read();
}
