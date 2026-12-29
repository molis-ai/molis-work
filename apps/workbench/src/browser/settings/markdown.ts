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

export async function readMarkdown(target: HTMLElement, source: string, pageTitle?: string) {
  target.className = "mw-prose settings-markdown";
  target.textContent = source;
  try { await parser(); } catch { return; }
  if (!target.isConnected || target.childElementCount || target.textContent !== source) return;
  target.innerHTML = renderRichText(source);
  // Keep linked, formatted and standalone headings. The raw source is always complete.
  const first = target.firstElementChild;
  if (first?.matches("h1") && first.nextElementSibling && !first.childElementCount && first.textContent === pageTitle) first.remove();
}

/** Give a single long paragraph room to breathe. Only the spacing changes, never the text or structured Markdown. */
function spacePrompt(preview: HTMLElement) {
  const paragraph = preview.querySelector(":scope > p:only-child");
  if (!paragraph || paragraph.childElementCount || paragraph.textContent.length < 480) return;
  const text = paragraph.textContent;
  const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });
  const parts: HTMLSpanElement[] = [];
  let start = 0;
  for (const { index } of sentences.segment(text)) {
    // About three lines between breaks, without leaving a short tail by itself.
    if (index - start < 200 || text.length - index < 120) continue;
    const part = document.createElement("span");
    part.textContent = text.slice(start, index);
    parts.push(part);
    start = index;
  }
  if (!parts.length) return;
  paragraph.classList.add("prompt-passage");
  paragraph.replaceChildren(...parts, text.slice(start));
}

/** Switching modes leaves the actual textarea, its cursor, and any unsaved draft intact. */
export function markdownToggle(area: HTMLTextAreaElement, editButton?: HTMLButtonElement, pageTitle?: string, continued = false) {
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
    if (reading) {
      const rendered = readMarkdown(preview, area.value, pageTitle);
      if (editButton) void rendered.then(() => spacePrompt(preview));
    }
  };
  // Assigning the prompt's value leaves the caret at the end. Start at the top only once.
  if (editButton && !continued) area.setSelectionRange(0, 0);
  change(continued ? area.hidden : Boolean(editButton));
  toggle.addEventListener("click", () => { change(!area.hidden); if (!area.hidden) area.focus(); });
  return toggle;
}
