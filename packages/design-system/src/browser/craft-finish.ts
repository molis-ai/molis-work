/**
 * Behaviour for the craft layer (`styles/craft-finish.ts`). Everything here is presentation: it never writes Goal state, never
 * moves focus and never cancels another handler. Without it the pages look the same, only without tooltips, landing washes and
 * the completion moment. It also publishes `window.molisCraft` (`celebrate`, `land`, `turn`, `ask`, `carry`) for plugins to mark
 * their own moments.
 */
import type { MolisCraft } from "@molis-ai/molis-work-plugin-sdk/page-globals";

const flags = globalThis as typeof globalThis & { __molisCraftFinish?: boolean };

function craftFinish(): void {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", craftFinish, { once: true });
    return;
  }
  if (flags.__molisCraftFinish) return;
  flags.__molisCraftFinish = true;
  const root = document.documentElement;
  const body = document.body;
  if (!body) return;
  const still = navigator.webdriver === true;
  if (still) root.setAttribute("data-craft-still", "");
  const reduced = () => still || matchMedia("(prefers-reduced-motion: reduce)").matches;
  const embedded = body.hasAttribute("data-pane-embedded");
  const workbench = body.classList.contains("immersive-workbench");

  /* Opening a project: the sheet and the bar settle in. Once per page. */
  if (workbench && !embedded && !reduced()) {
    body.classList.add("is-craft-opening");
    setTimeout(() => body.classList.remove("is-craft-opening"), 1400);
  }

  /* Arrival plays once per surface: the first time a work surface is revealed it carries `is-arriving` for one
   * arrival's length; showing it again later (a tab switch, a return) never replays the cascade. */
  const arrived = new WeakSet<HTMLElement>();
  const arrive = (surface: HTMLElement) => {
    if (arrived.has(surface) || surface.hidden || reduced()) {
      arrived.add(surface);
      return;
    }
    arrived.add(surface);
    surface.classList.add("is-arriving");
    setTimeout(() => surface.classList.remove("is-arriving"), 900);
  };
  if (workbench) {
    document.querySelectorAll<HTMLElement>("[data-work-surface]").forEach((surface) => {
      if (!surface.hidden) arrive(surface);
    });
    new MutationObserver((records) => {
      for (const record of records) {
        const node = record.target;
        if (node instanceof HTMLElement && node.hasAttribute("data-work-surface") && !node.hidden) arrive(node);
      }
    }).observe(body, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
  }

  /* A disclosure lets its content settle in only when a person opened it; rendering one already open stays still. */
  let userToggleAt = 0;
  const noteToggle = (event: Event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("summary, [data-home-open-event]")) userToggleAt = Date.now();
  };
  document.addEventListener("click", noteToggle, true);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") noteToggle(event);
  }, true);
  const settleOpened = (node: Element | null) => {
    if (reduced() || !node) return;
    node.setAttribute("data-just-opened", "");
    setTimeout(() => node.removeAttribute("data-just-opened"), 420);
  };
  document.addEventListener("toggle", (event) => {
    const details = event.target;
    if (details instanceof HTMLDetailsElement && details.open && Date.now() - userToggleAt < 400) settleOpened(details);
  }, true);
  document.addEventListener("click", (event) => {
    const row = event.target instanceof Element ? event.target.closest("[data-home-open-event]") : null;
    if (row) requestAnimationFrame(() => settleOpened(document.querySelector(".immersive-home .home-erow-wrap.is-open .home-erow__slot")));
  });

  /* Tools zone: the three used last stay on the rail; 全部工具 opens the rest in place and closes
   * again once one is chosen. Presentation only — opening a tool is still the rail's own click. */
  const RECENT_KEY = "molis-work:rail-recent-tools";
  const railList = document.querySelector<HTMLElement>(".plugin-rail-items");
  if (railList) {
    const readRecent = (): string[] => {
      try {
        const value: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
        return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
      } catch {
        return [];
      }
    };
    const paintRecent = () => {
      const recent = new Set(readRecent().slice(0, 3));
      railList.querySelectorAll<HTMLElement>('[data-rail-zone="tool"][data-plugin-id]').forEach((node) => node.classList.toggle("is-recent", recent.has(node.dataset.pluginId ?? "")));
    };
    const remember = (id: string | undefined) => {
      if (!id) return;
      const list = readRecent();
      if (list[0] === id) return;
      try {
        localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...list.filter((item) => item !== id)].slice(0, 8)));
      } catch {
        /* Ignore localStorage write failure for recent plugin list. */
      }
      paintRecent();
    };
    const toggle = railList.querySelector<HTMLElement>("[data-rail-tools-toggle]");
    const toggleLabel = toggle?.querySelector<HTMLElement>("span") ?? null;
    const openText = toggleLabel?.textContent ?? "";
    const closeText = toggleLabel?.dataset.railToggleLabel || openText;
    const setOpen = (open: boolean) => {
      railList.classList.toggle("is-tools-open", open);
      if (!toggle) return;
      const text = open ? closeText : openText;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", text);
      toggle.title = text;
      if (toggleLabel) toggleLabel.textContent = text;
    };
    if (toggle) toggle.addEventListener("click", () => setOpen(!railList.classList.contains("is-tools-open")));
    railList.addEventListener("click", (event) => {
      const chosen = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-rail-zone="tool"][data-plugin-id], [data-rail-zone="extend"]') : null;
      if (!chosen) return;
      if (chosen.matches("[data-plugin-id]") && chosen.dataset.railZone === "tool") remember(chosen.dataset.pluginId);
      if (railList.classList.contains("is-tools-open")) requestAnimationFrame(() => setOpen(false));
    });
    // A tool opened any other way — search, a link, a restored tab — counts as used too.
    new MutationObserver((records) => {
      for (const record of records) {
        const node = record.target;
        if (node instanceof HTMLElement && node.matches('[data-rail-zone="tool"][data-plugin-id][aria-current]')) remember(node.dataset.pluginId);
      }
    }).observe(railList, { subtree: true, attributes: true, attributeFilter: ["aria-current"] });
    paintRecent();
  }

  /* Presentation of drag: the source leaves a faded hole; drop areas become visible. */
  const endDrag = () => {
    document.querySelectorAll("[data-craft-drag-source]").forEach((node) => node.removeAttribute("data-craft-drag-source"));
    body.removeAttribute("data-craft-dragging");
  };
  document.addEventListener("dragstart", (event) => {
    const source = event.target instanceof Element ? event.target.closest("[draggable='true']") : null;
    if (!source) return;
    requestAnimationFrame(() => {
      if (!source.matches(".tab-item, .tab-item *")) source.setAttribute("data-craft-drag-source", "");
      body.setAttribute("data-craft-dragging", "");
    });
  }, true);
  document.addEventListener("dragend", endDrag, true);
  document.addEventListener("drop", () => setTimeout(endDrag, 0), true);

  /* The completion moment: a ring and a handful of sparks from the mark that just turned done. */
  const celebrate = (mark: Element) => {
    mark.setAttribute("data-craft-celebrate", "");
    setTimeout(() => mark.removeAttribute("data-craft-celebrate"), 900);
    if (reduced()) return;
    const box = (mark.querySelector(".mw-object-status--completed svg") || mark).getBoundingClientRect();
    if (!box.width) return;
    const burst = document.createElement("div");
    burst.className = "craft-burst";
    burst.setAttribute("aria-hidden", "true");
    burst.style.left = `${Math.round(box.left + box.width / 2)}px`;
    burst.style.top = `${Math.round(box.top + box.height / 2)}px`;
    const colours = ["var(--celebrate-a)", "var(--celebrate-b)", "var(--celebrate-c)", "var(--celebrate-a)"];
    const sparks: HTMLElement[] = [document.createElement("b")];
    for (let index = 0; index < 18; index += 1) {
      const angle = (index / 18) * Math.PI * 2 + Math.random() * .35;
      const distance = 26 + Math.random() * 34;
      const spark = document.createElement("i");
      spark.style.setProperty("--x", `${Math.round(Math.cos(angle) * distance)}px`);
      spark.style.setProperty("--y", `${Math.round(Math.sin(angle) * distance - 8)}px`);
      spark.style.setProperty("--r", `${Math.round(Math.random() * 320 - 160)}deg`);
      spark.style.setProperty("--c", colours[index % colours.length]!);
      spark.style.setProperty("--d", `${Math.round(640 + Math.random() * 360)}ms`);
      sparks.push(spark);
    }
    burst.append(...sparks);
    body.append(burst);
    setTimeout(() => burst.remove(), 1200);
  };
  /* Something that just arrived: one wash from its leading edge. A field whose content changed passes "field": the wash is
     translucent so its words stay readable, and it reaches a little past the field's edge. */
  const land = (node: Element | null, variant?: "field") => {
    if (!node || reduced()) return;
    node.setAttribute("data-craft-new", variant === "field" ? "field" : "");
    setTimeout(() => node.removeAttribute("data-craft-new"), 1700);
  };
  /* A page reached by going forward or back arrives from that side. */
  const turn = (node: Element | null, back?: boolean) => {
    if (!node || reduced()) return;
    node.setAttribute("data-craft-turn", back ? "back" : "forward");
    setTimeout(() => node.removeAttribute("data-craft-turn"), 600);
  };
  /* It became the person's turn on this thing: one ring, once. */
  const ask = (node: Element | null) => {
    if (!node || reduced()) return;
    node.setAttribute("data-craft-ask", "");
    setTimeout(() => node.removeAttribute("data-craft-ask"), 900);
  };
  /* The same object in a new place: "from" is the element that leaves, "change" redraws the page (it may return a promise),
     and the element the new page marks data-craft-carried is where the object went. Without the browser's view transitions,
     or with reduced motion, the change simply happens. */
  const carry = <T,>(from: Element | null, change: () => T): T | void => {
    if (!(from instanceof HTMLElement) || reduced() || typeof document.startViewTransition !== "function") return change();
    const name = (node: HTMLElement | null, value: string) => {
      if (node) node.style.viewTransitionName = value;
    };
    const carried = () => document.querySelector<HTMLElement>("[data-craft-carried]");
    const clear = () => {
      name(from, "");
      name(carried(), "");
    };
    name(from, "craft-carried");
    document.startViewTransition(() => Promise.resolve(change()).then(() => {
      name(from, "");
      name(carried(), "craft-carried");
    })).finished.then(clear, clear);
  };
  /* Plugins may mark their own moments; all of them are presentation only. */
  const craft: MolisCraft = { celebrate, land, turn, ask, carry };
  window.molisCraft = Object.freeze(craft);

  if (!workbench) return;

  /* Something new lands once: any row carrying data-craft-land="<key>" washes when it first appears after initial settle. */
  const known = new Set([...document.querySelectorAll<HTMLElement>("[data-craft-land]")].map((node) => node.dataset.craftLand).filter((id): id is string => !!id));
  const settledAt = Date.now() + 2500;
  const landed = (id: string) => document.querySelectorAll(`[data-craft-land="${CSS.escape(id)}"]`).forEach((node) => land(node));

  /* An object that finishes gets its moment where you are looking at it: any status host carrying data-craft-focal="<key>". */
  const finished = new Map<string, boolean>();
  const readFocal = () => {
    document.querySelectorAll<HTMLElement>("[data-craft-focal]").forEach((mark) => {
      const key = mark.dataset.craftFocal || "";
      if (!key) return;
      const done = mark.classList.contains("mw-object-status--completed") || !!mark.querySelector(".mw-object-status--completed");
      const before = finished.get(key);
      finished.set(key, done);
      if (done && before === false) celebrate(mark);
    });
  };

  let queued: ReturnType<typeof setTimeout> | 0 = 0;
  const settle = () => {
    queued = 0;
    readFocal();
    const fresh: string[] = [];
    document.querySelectorAll<HTMLElement>("[data-craft-land]").forEach((node) => {
      const id = node.dataset.craftLand;
      if (id && !known.has(id)) {
        known.add(id);
        fresh.push(id);
      }
    });
    if (Date.now() > settledAt && fresh.length && fresh.length <= 3) fresh.forEach(landed);
  };
  const QUIET = ".xterm, .terminal, .craft-burst, .craft-tip";
  new MutationObserver((records) => {
    if (queued) return;
    const relevant = records.some((record) => {
      const node = record.target.nodeType === 1 ? record.target as Element : record.target.parentElement;
      return node && !node.closest(QUIET);
    });
    if (relevant) queued = setTimeout(settle, 160);
  }).observe(body, { childList: true, subtree: true });
  readFocal();
}

craftFinish();
