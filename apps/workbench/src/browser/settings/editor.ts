import type { UiDraftFlushDetail, UiFailureView } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml, renderSettingRow, renderSettingsSection } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SettingsEditor } from "../../settings-view.js";
import type { FrameDown, FrameScope, FrameUp } from "../plugin-frame/types.js";
import type { TakeInteractionCredential } from "../plugin-frame/interaction-credential.js";

type Form = SettingsEditor["form"];
type Entry = Form["rows"][number];
type Change = Pick<Extract<FrameUp, { type: "setting-submit" }>, "key" | "value" | "revision">;
type Saved = Extract<FrameDown, { type: "setting-saved" }>["result"];

function settingRow({ title, key, hint, field }: Entry, form: Form) {
  if (!field) return renderSettingRow({ name: title, hint, attrs: { "data-plugin-setting-key": key },
    control: `<span data-plugin-setting-value>${escapeHtml(form.sources.unavailable)}</span>` });
  const label = `aria-label="${escapeHtml(title)}"`;
  const value = field.kind === "string" ? String(field.value) : JSON.stringify(field.value);
  // HTML strips the first newline and normalizes CR. Keep the original for an unchanged submission.
  const original = value.includes("\r") ? ` data-original="${escapeHtml(JSON.stringify(value))}"` : "";
  const control = field.options?.length ? `<select name="value" ${label} data-format="json">${field.options.map(option => {
    const encoded = JSON.stringify(option);
    return `<option value="${escapeHtml(encoded)}"${JSON.stringify(field.value) === encoded ? " selected" : ""}>${escapeHtml(typeof option === "string" ? option : encoded)}</option>`;
  }).join("")}</select>`
    : field.kind === "boolean" ? `<input name="value" ${label} type="checkbox"${field.value === true ? " checked" : ""}>`
    : `<textarea name="value" ${label} ${field.kind === "string" ? 'rows="2"' + original : 'data-format="json"'}>\n${escapeHtml(value)}</textarea>`;
  return `<form data-plugin-setting-editor data-plugin-setting-key="${escapeHtml(key)}" data-plugin-setting-revision="${escapeHtml(field.revision)}" ${label}>${renderSettingRow({
    name: title, hint,
    detail: `<span data-plugin-setting-source>${escapeHtml(form.sources[field.source])}</span><output aria-live="polite"></output>`,
    control: `${control}<button type="submit" class="mw-btn mw-btn--secondary">${escapeHtml(form.apply)}</button>`,
  })}</form>`;
}

export function mountSettingsForm(root: HTMLElement, data: Form, port: MessagePort, scope: FrameScope,
  take: TakeInteractionCredential, show: UiFailureView["show"]) {
  root.innerHTML = renderSettingsSection({ title: data.title, body: data.rows.map(entry => settingRow(entry, data)).join(""), className: "settings-section" });
  // The static settings frame has no HTTP client. Wait for the parent to return the value the form will display.
  const pending = new Map<string, { resolve(result: Saved): void; reply: Promise<Saved> }>();
  scope.listen(document, "molis-work:draft-flush", event => {
    const detail = (event as CustomEvent<UiDraftFlushDetail>).detail;
    if (detail?.quitting) for (const { reply } of pending.values()) {
      detail.waitUntil(reply.then(saved => { if ("error" in saved) throw new Error(saved.error); }));
    }
  });
  scope.listen(port, "message", event => {
    const message = (event as MessageEvent<FrameDown>).data;
    if (message.type !== "setting-saved") return;
    pending.get(message.key)?.resolve(message.result);
    pending.delete(message.key);
  });
  scope.own(() => pending.clear());
  scope.listen(root, "submit", event => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement)) return;
    void submitSetting(event.target, data, show, change => {
      let resolve!: (result: Saved) => void;
      const reply = new Promise<Saved>(accept => { resolve = accept; });
      pending.set(change.key, { resolve, reply });
      port.postMessage({ type: "setting-submit", ...change, credential: take() } satisfies FrameUp);
      return reply;
    });
  });
}

export async function submitSetting(form: HTMLFormElement, data: Pick<Form, "sources" | "saved" | "invalid">,
  show: (output: HTMLElement, error: Error) => void, save: (change: Change) => Promise<Saved>) {
  const field = form.elements.namedItem("value") as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
    button = form.querySelector<HTMLButtonElement>("[type=submit]")!,
    output = form.querySelector("output")!;
  if (button.disabled) return;
  button.disabled = true;
  try {
    const submitted = field.type === "checkbox" ? (field as HTMLInputElement).checked : field.value;
    const value =
      field.dataset.format === "json"
        ? JSON.parse(submitted as string)
        : field.dataset.original && submitted === (field as HTMLInputElement | HTMLTextAreaElement).defaultValue
          ? JSON.parse(field.dataset.original)
          : submitted;
    const saved = await save({ key: form.dataset.pluginSettingKey!, revision: form.dataset.pluginSettingRevision!, value });
    if ("error" in saved) { show(output, Object.assign(new Error(saved.error), { callId: saved.callId, recovery: saved.recovery })); return; }
    form.dataset.pluginSettingRevision = saved.revision;
    form.querySelector("[data-plugin-setting-source]")!.textContent = data.sources[saved.source];
    const unchanged = (field.type === "checkbox" ? (field as HTMLInputElement).checked : field.value) === submitted;
    if (field.type === "checkbox") {
      const checked = saved.value === true;
      (field as HTMLInputElement).defaultChecked = checked;
      if (!unchanged) {
        output.textContent = "";
        return;
      }
      (field as HTMLInputElement).checked = checked;
    } else {
      const formatted = field.dataset.format === "json" ? JSON.stringify(saved.value) : String(saved.value ?? "");
      const displayValue =
        field.tagName === "SELECT" || field.dataset.format === "json" ? formatted : formatted.replace(/\r\n?/g, "\n");
      if (field.tagName === "SELECT") {
        for (const option of (field as HTMLSelectElement).options || [])
          option.defaultSelected = option.value === formatted;
      } else {
        (field as HTMLInputElement | HTMLTextAreaElement).defaultValue = displayValue;
      }
      if (!field.dataset.format && typeof saved.value === "string" && saved.value.includes("\r"))
        field.dataset.original = JSON.stringify(saved.value);
      else delete field.dataset.original;
      if (!unchanged) {
        output.textContent = "";
        return;
      }
      field.value = displayValue;
    }
    output.textContent = data.saved;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    output.textContent = data.invalid;
  } finally {
    button.disabled = false;
  }
}
