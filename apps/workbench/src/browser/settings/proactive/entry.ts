import { ASSISTANT_PROACTIVE_SETTING, type AssistantProactive, type ProactiveChange, type ProactiveStatus } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import type { EffectiveSetting } from "@molis-ai/molis-work-contracts/platform/settings";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { toastFailure } from "../../browser-utils.js";
import { renderProactiveBody } from "../../../settings-proactive.js";
import { PROACTIVE_SETTINGS_STYLES } from "../../../styles/proactive-settings.js";

type Snapshot = Extract<EffectiveSetting, { state: "ok" }>;

/** 设置 › 主动帮手: each choice is kept as it is made, and the page is drawn again from what was kept. */
export function mount(root: HTMLElement): void {
  if (root.hasAttribute("data-bound")) return;
  root.dataset.bound = "";
  const style = document.createElement("style");
  style.textContent = PROACTIVE_SETTINGS_STYLES; root.prepend(style);
  const body = root.querySelector<HTMLElement>("[data-proactive-body]")!, href = root.dataset.notificationsHref!;
  let preference: Snapshot | undefined, status: ProactiveStatus | undefined, limitOpen = false, busy = Promise.resolve();
  const value = () => preference!.value as unknown as AssistantProactive;

  const draw = () => {
    if (!preference || !status) return;
    const held = body.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.proactive : undefined;
    body.innerHTML = renderProactiveBody(value(), status, href, limitOpen);
    // Turned on or off, the page is another one: its first control has the focus.
    if (held) (body.querySelector<HTMLElement>(`[data-proactive="${CSS.escape(held)}"]`) ?? body.querySelector<HTMLElement>("[data-proactive]"))?.focus({ preventScroll: true });
  };
  const read = async () => {
    const [settings, now] = await Promise.all([molisWorkRequest<{ values: EffectiveSetting[] }>("/api/assistant/preferences"), molisWorkRequest<ProactiveStatus>("/api/assistant/proactive/status")]);
    const found = settings.values.find(one => one.key === ASSISTANT_PROACTIVE_SETTING);
    if (found?.state !== "ok") throw new Error(found?.reason ?? t.text("workbench.settings-directory.try-again-moment"));
    preference = found; status = now; draw();
  };
  const failed = (failure: unknown) => {
    if (preference && status) { draw(); toastFailure(failure); return; }
    const said = document.createElement("p"); said.className = "settings-form-error"; said.setAttribute("role", "alert");
    body.replaceChildren(said); molisWorkRequest.show(said, failure, undefined, { read_again: () => void read().catch(failed) });
  };
  /** One after another: each is told from what the one before left. `done`: what is said once it was kept. */
  const then = (run: () => Promise<unknown>, done?: () => void) => { busy = busy.then(run).then(read).then(() => { done?.(); document.dispatchEvent(new CustomEvent("molis-work:proactive-changed")); }).catch(async failure => { await read().catch(() => {}); failed(failure); }); };
  const prefer = (part: Partial<AssistantProactive>, done?: () => void) => then(() => molisWorkRequest("/api/assistant/preferences", { body: {
    key: ASSISTANT_PROACTIVE_SETTING, layer: "personal", expected_revision: preference!.revision, change: { set: { ...value(), ...part } }, request_id: crypto.randomUUID() } }), done);
  const change = (body: ProactiveChange) => then(() => molisWorkRequest("/api/assistant/proactive/change", { body }));
  const went = (words: string, undo: () => void) => window.molisToast?.(words, { undo });

  root.addEventListener("click", event => {
    const [what, given] = ((event.target as Element).closest<HTMLElement>("button[data-proactive]")?.dataset.proactive ?? "").split(/:(.*)/su);
    if (what === "on") prefer({ enabled: true });
    else if (what === "resume") change({ do: "pause", on: false });
    else if (what === "pause") change({ do: "pause", on: true });
    else if (what === "models") location.assign(href.replace("/notifications", "/models"));
    else if (what === "take-in") change({ do: "leave-out", project_id: given!, out: false });
    else if (what === "limit" && given) { limitOpen = false; prefer({ daily_tokens: given === "none" ? null : Number(given) }); }
    else if (what === "limit") { limitOpen = true; draw(); body.querySelector<HTMLElement>("[data-proactive-limit] summary")?.focus(); }
  });
  root.addEventListener("change", event => {
    const field = event.target as HTMLInputElement | HTMLSelectElement, [what, given] = (field.dataset.proactive ?? "").split(":"), on = field instanceof HTMLInputElement && field.checked;
    if (what === "off") prefer({ enabled: false }, () => went(t.text("workbench.proactive.turned-off"), () => prefer({ enabled: true })));
    else if (what === "speak-up") prefer({ speak_up: on });
    else if (what === "a-day") prefer({ daily_suggestions: Number(field.value) });
    else if (what === "kind") { const { install_id, skill_id } = status!.kinds[Number(given)]!; change({ do: "kind", install_id, skill_id, on }); }
    else if (what === "leave-out" && field.value) change({ do: "leave-out", project_id: field.value, out: true });
  });
  root.addEventListener("toggle", event => { if ((event.target as Element).matches("[data-proactive-limit]")) limitOpen = (event.target as HTMLDetailsElement).open; }, true);
  root.addEventListener("submit", event => {
    event.preventDefault();
    const typed = Number(new FormData(event.target as HTMLFormElement).get("tokens"));
    if (Number.isSafeInteger(typed) && typed > 0) { limitOpen = false; prefer({ daily_tokens: typed }); }
  });
  void read().catch(failed);
}
