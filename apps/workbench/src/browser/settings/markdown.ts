import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";

/** Load the shared parser only for a text someone actually opened. The SDK sanitizes its output. */
function parser(): Promise<void> {
  if (typeof (globalThis as typeof globalThis & { molisFrameMarkdown?: unknown }).molisFrameMarkdown === "function") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-page-part="rich-text"]');
    const script = existing ?? document.createElement("script");
    script.addEventListener("load", () => { script.dataset.loaded = "true"; resolve(); }, { once: true });
    script.addEventListener("error", () => { script.remove(); reject(); }, { once: true });
    if (!existing) {
      script.dataset.pagePart = "rich-text";
      script.src = "/assets/molis-work-rich-text.js";
      document.head.append(script);
    }
  });
}

export async function readMarkdown(target: HTMLElement, source: string) {
  target.className = "mw-prose settings-markdown";
  target.textContent = source;
  try { await parser(); } catch { return; }
  if (target.isConnected && !target.firstElementChild && target.textContent === source) target.innerHTML = renderRichText(source);
}

/** Switching modes leaves the actual textarea, its cursor, and any unsaved draft intact. */
export function markdownToggle(area: HTMLTextAreaElement, editButton?: HTMLButtonElement) {
  const preview = document.createElement("article");
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "mw-btn mw-btn--secondary mw-btn--sm";
  toggle.dataset.markdownToggle = "";
  area.parentElement!.insertBefore(toggle, area);
  area.parentElement!.insertBefore(preview, area);
  const change = (reading: boolean) => {
    toggle.textContent = globalThis.t.text(reading ? editButton ? "workbench.settings-prompts.edit" : "workbench.kit.source" : "workbench.kit.preview");
    if (editButton) editButton.hidden = reading;
    area.hidden = reading;
    preview.hidden = !reading;
    if (reading) void readMarkdown(preview, area.value);
  };
  change(Boolean(editButton));
  toggle.addEventListener("click", () => { change(!area.hidden); if (!area.hidden) area.focus(); });
  return toggle;
}
