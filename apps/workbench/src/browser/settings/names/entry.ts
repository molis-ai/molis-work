import type { AssistantColor, AssistantIdentity, AssistantManner, AssistantShape } from "@molis-ai/molis-work-contracts/services/assistant-identity";
import type { MemoryBoard, MemoryBoardRow } from "@molis-ai/molis-work-contracts/services/memory";
import { faceOfName, isAssistantName } from "@molis-ai/molis-work-contracts/services/assistant-identity";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderNamesBody } from "../../../settings-names.js";
import { NAMES_SETTINGS_STYLES } from "../../../styles/names.js";
import { openAssistantIdentity, squarePicture } from "../../assistant-identity.js";
import { ASSISTANT_SHOWN_EVENT, showAssistant } from "../../assistant-shown.js";
import type * as Meet from "../../meet/entry.js";
import { meetingContext } from "../../onboarding/meeting.js";
import { settingsPath } from "../assets.js";
import { ABOUT_YOU_CARD, keepAbout } from "../../about-you.js";
import { toastFailure } from "../../browser-utils.js";

/** 设置 › 名字和称呼: what is typed is kept on Enter or on leaving the field, what is pressed at once, and each with the way back. */
export function mount(root: HTMLElement): void {
  if (root.hasAttribute("data-bound")) return;
  root.dataset.bound = "";
  const style = document.createElement("style");
  style.textContent = NAMES_SETTINGS_STYLES; root.prepend(style);
  const body = root.querySelector<HTMLElement>("[data-names-body]")!, client = openAssistantIdentity(), memory = root.dataset.memoryHref!;
  let identity: AssistantIdentity | undefined, about: readonly MemoryBoardRow[] | null = null, drawing = false, telling = false;

  const draw = () => {
    if (!identity) return;
    const held = body.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const at = held && ["data-names", "data-look", "data-manner", "data-look-file", "name"].map(name => held.hasAttribute(name) ? `[${name}="${CSS.escape(held.getAttribute(name)!)}"]` : "").find(Boolean);
    // Written and not kept yet: a sentence they have not sent, what they are changing a name to, a name that is too long or could not be kept, unless another was kept since.
    const written = [...body.querySelectorAll<HTMLInputElement>("input.names-field")].filter(one => one.name === "said" || one.value !== one.defaultValue && (one === held || one.defaultValue === identity![one.dataset.names as "name" | "call"]))
      .map(({ dataset, value, ariaInvalid }) => ({ at: dataset.names ? `[data-names="${dataset.names}"]` : '[name="said"]', value, ariaInvalid }));
    // The field the person is in goes with the rest; that is not them leaving it.
    drawing = true; body.innerHTML = renderNamesBody(identity, about, memory); drawing = false;
    for (const { at: field, ...was } of written) Object.assign(body.querySelector<HTMLInputElement>(field)!, was);
    if (at) body.querySelector<HTMLElement>(at)?.focus({ preventScroll: true });
  };
  const readAbout = async () => {
    const board = await molisWorkRequest<MemoryBoard>("/api/memory/board").catch(() => null);
    about = board && board.rows.filter(row => row.state === "active" && row.cards.includes(ABOUT_YOU_CARD));
  };
  const tell = (now: AssistantIdentity) => { telling = true; showAssistant(now); telling = false; };
  const read = async () => { [identity] = await Promise.all([client.read(), readAbout()]); draw(); };
  const failed = (failure: unknown) => {
    if (identity) { draw(); toastFailure(failure); return; }
    const said = document.createElement("p"); said.className = "settings-form-error"; said.setAttribute("role", "alert");
    body.replaceChildren(said); molisWorkRequest.show(said, failure, undefined, { read_again: () => void read().catch(failed) });
  };
  /** `said`: what it is told as, with the way back to what stood before. */
  const save = (part: Partial<AssistantIdentity>, said?: string, typed?: "name" | "call") => {
    const before = identity!, back = Object.fromEntries(Object.keys(part).map(key => [key, before[key as keyof AssistantIdentity]])) as Partial<AssistantIdentity>;
    void client.save(part).then(now => {
      identity = now; draw(); tell(now);
      if (said) window.molisToast?.(said, { undo: () => save(back) });
    }, failure => { if (typed) body.querySelector<HTMLInputElement>(`[data-names="${typed}"]`)!.ariaInvalid = "true"; failed(failure); });
  };
  /** Before its first look is kept, the one the name in the field gives it: that name may be on its way. */
  const face = () => identity!.face ?? faceOfName(body.querySelector<HTMLInputElement>('[data-names="name"]')!.value.trim());

  const settle = (field: HTMLInputElement) => {
    const which = field.dataset.names as "name" | "call", value = field.value.trim(), fits = isAssistantName(value);
    field.ariaInvalid = fits ? null : "true";
    if (!fits) return void window.molisToast?.(t.text("workbench.names.too-long"), true);
    if (!identity || value === identity[which]) { field.value = identity?.[which] ?? ""; return; }
    if (which === "call") return save({ call: value }, t.text("workbench.names.kept"), which);
    // Its look comes from its first name; a later one leaves it as it is.
    save({ name: value, ...(value && !identity.face ? { face: faceOfName(value) } : {}) }, value ? t.text("workbench.names.named", { name: value }) : t.text("workbench.names.unnamed"), which);
  };
  root.addEventListener("focusout", event => { if (!drawing && event.target instanceof HTMLInputElement && event.target.dataset.names) settle(event.target); });
  root.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing && event.target instanceof HTMLInputElement && event.target.dataset.names) { event.preventDefault(); event.target.blur(); }
  });
  /** The 「记忆」 page and the block beside a conversation read again what is so now. */
  const tellMemory = () => document.dispatchEvent(new CustomEvent("molis-work:memory-changed", { detail: { from: "settings" } }));
  const aboutChanged = () => { tellMemory(); return readAbout(); };
  const meet = async () => {
    const [{ open }, context] = await Promise.all([import(settingsPath("meet")) as Promise<typeof Meet>, meetingContext()]);
    await open({ ...(context.account_name ? { accountName: context.account_name } : {}), taken: context.taken, back() { body.querySelector<HTMLElement>("[data-names-meet]")?.focus(); },
      done(now) { tell(now); tellMemory(); void read().catch(failed); } });
  };
  root.addEventListener("click", event => {
    if ((event.target as Element).closest("[data-names-meet]")) return void meet().catch(failed);
    const button = (event.target as Element).closest<HTMLElement>("button[data-look], button[data-manner]");
    if (!button || !identity) return;
    if (button.dataset.manner) return save({ manner: button.dataset.manner as AssistantManner });
    const [part, value] = button.dataset.look!.split(":") as ["shape" | "color", string];
    save(part === "shape" ? { face: { ...face(), shape: value as AssistantShape }, picture: null } : { face: { ...face(), color: value as AssistantColor }, picture: null });
  });
  root.addEventListener("change", event => {
    const file = event.target instanceof HTMLInputElement && event.target.hasAttribute("data-look-file") ? event.target.files?.[0] : undefined;
    if (file) void squarePicture(file).then(async picture => { await client.keepPicture(picture); save({ picture: picture.sha256, face: face() }); }).catch(failed);
  });
  root.addEventListener("submit", event => {
    const form = event.target as HTMLFormElement;
    if (!form.matches("[data-names-add]")) return;
    event.preventDefault();
    const said = String(new FormData(form).get("said") ?? "").trim();
    if (said) void keepAbout(said).then(async undo => {
      // The page may have been drawn anew since, and they may be writing the next one.
      const field = body.querySelector<HTMLInputElement>('[name="said"]'); if (field?.value.trim() === said) field.value = "";
      await aboutChanged(); draw();
      window.molisToast?.(t.text("workbench.names.kept"), { undo: () => void undo().then(aboutChanged).then(draw, failed) });
    }).catch(failed);
  });
  // Changed in a conversation while this page is open.
  const changed = () => { if (!root.isConnected) return document.removeEventListener(ASSISTANT_SHOWN_EVENT, changed); if (!telling) void read().catch(failed); };
  document.addEventListener(ASSISTANT_SHOWN_EVENT, changed);
  void read().catch(failed);
}
