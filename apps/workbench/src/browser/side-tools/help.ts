import { isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { SideShown } from "./reviews.js";

interface HelpTopic {
  title?: string;
  context?: string;
  focusId?: string;
  sections?: { id?: string; heading: string; body?: string; items?: string[]; collapsible?: boolean; summary?: string }[];
}

function mountHelp() {
  const root = document.querySelector<HTMLElement>("[data-side-help]");
  if (!root) return;
  const titleEl = root.querySelector<HTMLElement>("[data-side-help-title]");
  const ctxEl = root.querySelector<HTMLElement>("[data-side-help-ctx]");
  const bodyEl = root.querySelector<HTMLElement>("[data-side-help-body]");

  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const mk = (tag: string, cls: string, text?: string) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  };

  function paint(target: HelpTopic, back?: HelpTopic) {
    if (!target || typeof target !== "object") return;
    const topicTitle = str(target.title);
    if (titleEl) {
      titleEl.textContent = topicTitle;
      titleEl.hidden = !topicTitle;
    }
    const ctx = str(target.context);
    if (ctxEl) {
      ctxEl.textContent = ctx;
      ctxEl.hidden = !ctx;
    }
    if (!bodyEl) return;
    bodyEl.replaceChildren();
    bodyEl.scrollTop = 0;
    const wrap = mk("div", "mw-help-content");
    wrap.dataset.slot = "help-content";
    const sections = Array.isArray(target.sections) ? target.sections : [];
    const focusId = str(target.focusId);
    for (const raw of sections) {
      if (!raw || typeof raw !== "object") continue;
      const id = str(raw.id);
      const sec = mk("section", "mw-help-section" + (focusId && id === focusId ? " is-highlighted" : ""));
      if (id) sec.dataset.helpSection = id;
      const fill = (parent: HTMLElement) => {
        const body = str(raw.body);
        if (body) parent.append(mk("p", "mw-help-section__body", body));
        const items = Array.isArray(raw.items) ? raw.items.map(str).filter(Boolean) : [];
        if (items.length) {
          const ul = mk("ul", "mw-help-section__list");
          for (const item of items) ul.append(mk("li", "", item));
          parent.append(ul);
        }
      };
      const intro = id === "what" && !raw.collapsible && !raw.summary;
      if (intro) fill(sec);
      else {
        const det = document.createElement("details");
        det.open = focusId ? id === focusId : !raw.collapsible && !wrap.querySelector("details");
        det.append(mk("summary", "", str(raw.summary) || str(raw.heading)));
        const box = mk("div", "");
        fill(box);
        det.append(box);
        sec.append(det);
      }
      wrap.append(sec);
    }
    const link = document.createElement("button");
    link.type = "button";
    link.className = "mw-btn mw-btn--ghost mw-btn--sm";
    link.textContent = back ? str(back.title) : globalThis.t.text("workbench.rail-help.link");
    link.addEventListener("click", () => {
      if (back) paint(back);
      else paint({ title: globalThis.t.text("workbench.rail-help.title"), sections: [
        { id: "what", heading: "", body: globalThis.t.text("workbench.rail-help.intro") },
        { heading: globalThis.t.text("workbench.rail-help.switch"), body: globalThis.t.text("workbench.rail-help.switch-how") },
        { heading: globalThis.t.text("workbench.rail-help.width"), body: globalThis.t.text("workbench.rail-help.width-how") },
        { heading: globalThis.t.text("workbench.rail-help.read"), body: globalThis.t.text("workbench.rail-help.read-why") },
      ] }, target);
      root?.focus({ preventScroll: true });
    });
    if (!back || back.title) wrap.append(link);
    bodyEl.append(wrap);
    if (focusId) {
      const targetSec = bodyEl.querySelector('[data-help-section="' + CSS.escape(focusId) + '"]');
      targetSec?.scrollIntoView({ block: "start", behavior: isCraftStill() ? "auto" : "smooth" });
    }
  }

  document.addEventListener("molis:side-shown", (event) => {
    const { detail } = event as SideShown<HelpTopic>;
    if (detail?.tab !== "help" || !detail.open) return;
    if (detail.target) paint(detail.target);
    root.focus({ preventScroll: true });
  });
}

mountHelp();
