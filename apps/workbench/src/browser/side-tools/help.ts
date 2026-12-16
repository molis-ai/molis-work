import type { SideShown } from "./events.js";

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
  const closeBtn = root.querySelector<HTMLElement>("[data-side-help-close]");
  const helpTab = () => document.querySelector<HTMLElement>('[data-side-tab="help"]');
  let openedSideForHelp = false;
  let previousTab: string | null = null;

  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const mk = (tag: string, cls: string, text?: string) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  };

  function paint(target: HelpTopic) {
    if (!target || typeof target !== "object") return;
    const baseTitle = globalThis.t?.text("workbench.side-panel-tab.help") || "Help";
    const topicTitle = str(target.title);
    if (titleEl) titleEl.textContent = topicTitle ? baseTitle + " · " + topicTitle : baseTitle;
    const ctx = str(target.context);
    if (ctxEl) {
      ctxEl.textContent = ctx;
      ctxEl.hidden = !ctx;
    }
    if (!bodyEl) return;
    bodyEl.replaceChildren();
    const wrap = mk("div", "mw-help-content");
    wrap.dataset.slot = "help-content";
    const sections = Array.isArray(target.sections) ? target.sections : [];
    const focusId = str(target.focusId);
    for (const raw of sections) {
      if (!raw || typeof raw !== "object") continue;
      const id = str(raw.id);
      const sec = mk("section", "mw-help-section" + (focusId && id === focusId ? " is-highlighted" : ""));
      if (id) sec.dataset.helpSection = id;
      sec.append(mk("h4", "mw-help-section__heading", str(raw.heading)));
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
      if (raw.collapsible === true) {
        const det = mk("details", "mw-collapsible");
        det.dataset.slot = "collapsible";
        det.append(mk("summary", "", str(raw.summary) || str(raw.heading)));
        const box = mk("div", "mw-collapsible__body");
        fill(box);
        det.append(box);
        sec.append(det);
      } else {
        fill(sec);
      }
      wrap.append(sec);
    }
    bodyEl.append(wrap);
    if (focusId) {
      const targetSec = bodyEl.querySelector('[data-help-section="' + CSS.escape(focusId) + '"]');
      targetSec?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
  }

  function closeHelpSide() {
    const tab = helpTab();
    if (tab) tab.hidden = true;
    if (openedSideForHelp) {
      openedSideForHelp = false;
      previousTab = null;
      document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "help", close: true } }));
    } else if (previousTab) {
      const back = previousTab;
      previousTab = null;
      document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: back, focus: false } }));
    } else {
      document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "help", close: true } }));
    }
  }

  document.addEventListener(
    "molis:side-open",
    (event) => {
      const detail = (event as CustomEvent<{ tab: string; close?: boolean }>).detail;
      if (!detail || detail.tab !== "help" || detail.close === true) return;
      const wasOpen = document.body.dataset.sideOpen === "true";
      if (!wasOpen) {
        openedSideForHelp = true;
        previousTab = null;
      } else {
        const active = document.querySelector<HTMLElement>('[data-side-tab][aria-selected="true"]');
        if (active && active.dataset.sideTab !== "help") previousTab = active.dataset.sideTab!;
      }
      const tab = helpTab();
      if (tab) tab.hidden = false;
    },
    true,
  );

  document.addEventListener("molis:side-shown", (event) => {
    const detail = (event as SideShown<HelpTopic>).detail;
    if (!detail) return;
    if (detail.open && detail.tab === "help") {
      if (detail.target) paint(detail.target);
      root.focus({ preventScroll: true });
    } else {
      const tab = helpTab();
      if (tab) tab.hidden = true;
      openedSideForHelp = false;
      previousTab = null;
    }
  });

  closeBtn?.addEventListener("click", (event) => {
    event.stopPropagation();
    closeHelpSide();
  });
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeHelpSide();
    }
  });
}

mountHelp();
