import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ProjectBriefSummary } from "../../arrival/project-brief.js";
import type { Host } from "../assistant/types.js";
import { createAssistant } from "../assistant/island.js";
import { mountAttention } from "../shell/attention.js";
import type { ShellUi } from "../shell/ports.js";

/** The arrival frame loads the design system's motion client before either page. */
export interface ArrivalMotion {
  still(): boolean;
  arrive(element: Element | null, frames: Keyframe[], options: KeyframeAnimationOptions): Animation | null;
  cascade(elements: Element[], options: { delay: number; step: number }): void;
  mountCaption(element: Element | null): void;
  typeWordmark(element: Element | null, options: { pace: "ritual" | "quick"; delay?: number; onDone?: () => void }): { skip(): void } | null;
  settleWordmark(element: Element | null): void;
  flyTo(from: Element, to: Element, options?: { duration: number }): Promise<unknown>;
}

declare global {
  interface Window {
    molisArrival?: ArrivalMotion;
  }
}

const PERSONAL = "personal";
/** Set for the rest of this window's session once the opening has played, or the person has gone in. */
const ARRIVED = "molis-work:arrived";
const CHOOSER_SEARCH_ASSET = "/assets/molis-work-chooser-search.js";
const SETTLE_MS = 160;

const $ = <E extends HTMLElement = HTMLElement>(selector: string, scope: ParentNode = document) => scope.querySelector<E>(selector)!;
const $$ = (selector: string, scope: ParentNode = document) => [...scope.querySelectorAll<HTMLElement>(selector)];

function readStorage(kind: "local" | "session", key: string): string | null {
  try {
    return (kind === "local" ? localStorage : sessionStorage).getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(kind: "local" | "session", key: string, value: string): void {
  try {
    (kind === "local" ? localStorage : sessionStorage).setItem(key, value);
  } catch {
    /* per-viewer convenience only */
  }
}

function currentLocale(): string {
  // The document's lang attribute is the page's language; a document without one (never a served workbench page) formats in the system language.
  return document.documentElement.lang || document.documentElement.dataset.uiLanguageTag || Intl.DateTimeFormat().resolvedOptions().locale;
}

const dayKey = (date: Date) => date.getFullYear() + "-" + date.getMonth() + "-" + date.getDate();

/* ───────── Time: “2 小时前”, kept true while the page is open ───────── */
function formatAgo(iso: string | null): string {
  const at = iso ? new Date(iso) : null;
  const now = new Date();
  if (!at || !Number.isFinite(at.getTime())) return "";
  const minutes = Math.max(0, Math.round((now.getTime() - at.getTime()) / 60000));
  if (minutes < 1) return globalThis.t.text("workbench.chooser-client.just-now");
  if (minutes < 60) return globalThis.t.text("workbench.chooser-client.n-min-ago", { n: minutes });
  if (minutes < 1440 && dayKey(at) === dayKey(now))
    return globalThis.t.text("workbench.chooser-client.n-h-ago", { n: Math.round(minutes / 60) });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(at) === dayKey(yesterday)) return globalThis.t.text("workbench.chooser-client.yesterday");
  if (minutes < 10080) return globalThis.t.text("workbench.chooser-client.n-n-ago", { n: Math.round(minutes / 1440) });
  return new Intl.DateTimeFormat(currentLocale(), { month: "short", day: "numeric" }).format(at);
}

/**
 * A name of the credits is set letter by letter, so it can open up as it comes into focus. A long one wraps, and stays as it is. So does
 * one with anything but separate letters in it: joined scripts, combining marks and emoji would come apart.
 */
const LONG_NAME = 24;
const SEPARATE_LETTERS = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}\p{P}ー ]+$/u;
function setLetters(words: HTMLElement, name: string): number {
  const letters = [...name];
  if (!SEPARATE_LETTERS.test(name) || letters.reduce((width, letter) => width + (letter.charCodeAt(0) > 0x2e7f ? 2 : 1), 0) > LONG_NAME) return 0;
  let at = 0;
  words.replaceChildren(...name.split(" ").flatMap((word, index) => {
    if (index) at += 1;
    const whole = document.createElement("span");
    whole.className = "credit-word";
    whole.append(...[...word].map((letter) => {
      const one = document.createElement("i");
      one.className = "credit-letter";
      one.style.setProperty("--i", String(at++));
      one.textContent = letter;
      return one;
    }));
    return index ? [" ", whole] : [whole];
  }));
  return letters.length;
}

interface Brief {
  html: string;
  summary: ProjectBriefSummary;
}
interface CreditsHost {
  line: HTMLElement;
  arrival: ArrivalMotion;
  rows(): HTMLAnchorElement[];
  rowOf(id: string): HTMLAnchorElement | null;
  shown(): string;
}

/** The small column (when each was opened, kept true), the counts of what waits, and the one line under the names. */
function createCredits({ line, arrival, rows, rowOf, shown }: CreditsHost) {
  let pending: AbortController | null = null;
  const cacheKey = (id: string) => "molis-work:brief:v2:" + currentLocale() + ":" + id;
  const readCache = (id: string): (Brief & { at: number }) | null => {
    try {
      return JSON.parse(readStorage("local", cacheKey(id)) || "null");
    } catch {
      return null;
    }
  };
  /** Set letter by letter, a name is read out as the words it is. */
  const speak = (row: HTMLElement) => {
    const name = row.dataset.name!, when = $(".credit-when", row).textContent!, n = Number($("[data-waiting]", row).textContent);
    row.setAttribute("aria-label", n ? globalThis.t.text("workbench.chooser-client.name-when-waiting", { name, when, n }) : globalThis.t.text("workbench.chooser-client.name-when", { name, when }));
  };
  const refreshTimes = () => rows().forEach((row) => {
    if (row.dataset.openedAt) $(".credit-when", row).textContent = formatAgo(row.dataset.openedAt);
    speak(row);
  });
  const paintCount = (summary: ProjectBriefSummary) => {
    const row = rowOf(summary.project_id);
    if (!row) return;
    const count = $("[data-waiting]", row);
    count.hidden = !summary.waiting;
    count.textContent = summary.waiting ? String(summary.waiting) : "";
    speak(row);
  };
  const say = (content: DocumentFragment) => {
    // Someone on a control here stays on the same one, or goes to the name it is about; never to nowhere.
    const held = line.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    line.replaceChildren(content);
    if (held) ([...line.querySelectorAll<HTMLElement>("a, button")].find((one) => one.dataset.act === held.dataset.act && one.getAttribute("href") === held.getAttribute("href")) ?? rowOf(shown()))?.focus({ preventScroll: true });
    [...line.children].forEach((part, index) => arrival.arrive(part, [{ opacity: 0 }, { opacity: 1 }], { duration: 420, delay: 70 + index * 90, easing: "ease-out" }));
  };
  const fragment = (html: string) => {
    const holder = document.createElement("template");
    holder.innerHTML = html;
    return holder.content;
  };
  const template = (name: "loading" | "error") => document.importNode($<HTMLTemplateElement>('template[data-tpl="' + name + '"]').content, true);
  const load = async (id: string, { force = false, immediate = false } = {}) => {
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    const fixed = rowOf(id)?.dataset.line;
    if (fixed !== undefined) {
      const words = document.createElement("span"), sentence = document.createElement("p"), holder = document.createDocumentFragment();
      sentence.className = "credits-say"; words.textContent = fixed; sentence.append(words); holder.append(sentence);
      say(holder);
      return;
    }
    const cached = readCache(id);
    if (cached?.html) {
      say(fragment(cached.html));
      paintCount(cached.summary);
    } else say(template("loading"));
    // Moving down the names asks the Host for nothing until the person stops on one (it opens the project to read it).
    // What was read before shows at once; the first look and a retry do not wait.
    if (!immediate && !force) {
      await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      if (controller.signal.aborted || shown() !== id) return;
    }
    // What was read before stays, and says how old it is.
    const sayOlder = (at: number, failed: DocumentFragment, sentence: HTMLElement, words: HTMLElement) => {
      const note = document.createElement("span");
      note.dataset.briefCachedAt = "";
      note.textContent = globalThis.t.text("workbench.chooser-client.cached-at", { time: new Date(at).toLocaleString(currentLocale()) });
      words.after(note);
      sentence.dataset.aside = "";
      line.querySelector("[data-aside]")?.remove();
      line.append(failed);
    };
    try {
      const result = await molisWorkRequest<Brief>("/api/projects/" + encodeURIComponent(id) + "/brief", { signal: controller.signal });
      if (controller.signal.aborted || shown() !== id) return;
      if (result.summary.partial && cached?.html && !cached.summary.partial) {
        // Part of it could not be read: a count from the rest would say fewer things wait than there are.
        const failed = template("error"), sentence = $(".credits-say", failed), words = $("span", sentence);
        words.textContent = "";
        sayOlder(cached.at, failed, sentence, words);
        return;
      }
      paintCount(result.summary);
      if (!result.summary.partial) writeStorage("local", cacheKey(id), JSON.stringify({ html: result.html, summary: result.summary, at: Date.now() }));
      // The line that is already there is left alone when nothing changed.
      if (cached?.html !== result.html) say(fragment(result.html));
    } catch (error) {
      if (controller.signal.aborted || shown() !== id) return;
      const failed = template("error"), sentence = $(".credits-say", failed), words = $("span", sentence);
      molisWorkRequest.show(words, error, words.textContent!);
      if (cached?.html) {
        sayOlder(cached.at, failed, sentence, words);
      } else say(failed);
    }
  };
  return {
    load,
    refreshTimes,
    /** What was read before says how many wait, until the person stops there and it is read again. */
    restoreCounts: () => rows().forEach((row) => { const summary = readCache(row.dataset.id!)?.summary; if (summary) paintCount(summary); }),
  };
}

/**
 * What the project list carries instead: on the first press it fetches the program and opens the dialog; from then on the dialog's own
 * listener answers the button. A fetch that fails says so and leaves the next press to try again. Returned is the way in by its key:
 * closed again, the dialog gives the focus back to where it was opened from.
 */
function bindSearch(): (from: HTMLElement) => void {
  const load = (from: HTMLElement) => {
    const trigger = $("[data-global-search-open]");
    if (trigger.getAttribute("aria-busy") === "true") return;
    const error = document.querySelector<HTMLElement>("[data-chooser-search-error]");
    if (error) {
      error.hidden = true;
      error.textContent = "";
    }
    trigger.setAttribute("aria-busy", "true");
    const script = document.createElement("script");
    script.src = CHOOSER_SEARCH_ASSET;
    script.onload = () => {
      trigger.removeAttribute("aria-busy");
      globalThis.__CHOOSER_SEARCH__?.open(from);
    };
    script.onerror = () => {
      trigger.removeAttribute("aria-busy");
      script.remove();
      if (error) {
        error.textContent = globalThis.t.text("workbench.chooser.search-not-available-right-now-try-again-later");
        error.hidden = false;
      }
    };
    document.head.append(script);
  };
  document.addEventListener("click", (event) => {
    const trigger = (event.target as Element).closest?.<HTMLElement>("[data-global-search-open]");
    if (!trigger || globalThis.__CHOOSER_SEARCH__) return;
    event.preventDefault();
    load(trigger);
  });
  return load;
}

export function startChooser(ui: Pick<ShellUi, "interaction" | "receipts">) {
  const route = (path: string) => {
    const id = document.querySelector<HTMLElement>(".chooser")?.dataset.selected;
    return id && id !== "personal" ? "/projects/" + encodeURIComponent(id) + path : path;
  };
  mountAttention({ translate: globalThis.t.text, route, projectId: null, home: true, openItem: () => {} });
  mountChooser(chooserAssistantHost(ui, route), bindSearch());
  // The Host sends an address with no page here (its fragment, which no server sees): say so once, and keep the projects' own address.
  if (location.hash === "#page-not-found") {
    history.replaceState(history.state, "", location.pathname + location.search);
    window.molisToast?.(globalThis.t.text("workbench.chooser.page-not-found"), { duration: "long" });
  }
}

export function chooserAssistantHost(ui: Pick<ShellUi, "interaction" | "receipts">, route: Host["route"]): Host {
  return {
    translate: globalThis.t.text, route, headers: () => molisWorkControlHeaders(), project: null,
    showToast: (message, failed = false) => {
      const text = typeof message === "string" ? message : molisWorkRequest.text(message);
      if (text) window.molisToast?.(text, { tone: failed || typeof message !== "string" ? "error" : "default" });
    },
    interaction: (root, host) => ui.interaction(root, {
      references: (source, query) => molisWorkRequest<import("@molis-ai/molis-work-contracts/services/search").SearchReferencesResponse>(
        route("/api/search/references"), { body: { kinds: source.split(","), query },
          fallback: globalThis.t.text("workbench.chooser.search-not-available-right-now-try-again-later") },
      ).then(found => ({ items: found.candidates.map(item => ({ value: item.kind + " " + item.id, label: item.label, meta: item.plugin_title })) })),
      ...host,
    }),
    receipts: ui.receipts(globalThis.t.text),
    placeholder: project => project?.title ? globalThis.t.text("workbench.chooser.ask-about-name-give-assistant-task", { name: project.title })
      : globalThis.t.text("workbench.chooser.ask-assistant-do-something-personal-space"),
  };
}

/** How the pointer is told to have stopped on a name rather than to be passing over it, on its way down to the line under them. */
const PASSING_SPEED = 0.35;
const REST_MS = 80;

/** Follow the pointer: a name comes into focus once the pointer slows down on it. A finger has no such thing; it opens the name it taps. */
function followPointer(list: HTMLElement, show: (id: string) => void): void {
  let timer: ReturnType<typeof setTimeout> | undefined, last: { x: number; y: number; at: number } | null = null, over: HTMLElement | null = null;
  document.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch") return;
    const row = (event.target as Element).closest?.<HTMLElement>(".credit") ?? null, at = performance.now();
    const speed = last ? Math.hypot(event.clientX - last.x, event.clientY - last.y) / Math.max(1, at - last.at) : 0;
    last = { x: event.clientX, y: event.clientY, at };
    if (!row || !list.contains(row)) { clearTimeout(timer); over = null; return; }
    if (row === over && speed < PASSING_SPEED) return;
    clearTimeout(timer);
    over = row;
    timer = setTimeout(() => { if (row.isConnected) show(row.dataset.id!); }, REST_MS);
  });
}

/** The opening, once per launch: the name last opened comes up alone and settles, the others follow it, the line last. Everything works meanwhile. */
function playOpening(rows: HTMLElement[], line: HTMLElement, arrival: ArrivalMotion): void {
  const soft = "cubic-bezier(.16,.7,.2,1)";
  rows.forEach((row, index) => {
    if (index) { arrival.arrive(row, [{ opacity: 0 }, { opacity: 1 }], { duration: 800, delay: 380 + Math.min(6, index) * 90, easing: "ease-out" }); return; }
    arrival.arrive($(".credit-name", row), [{ opacity: 0, filter: "blur(7px)" }, { opacity: 1, filter: "blur(0)" }], { duration: 1000, easing: soft });
    $$(".credit-letter, .credit-tail", row).forEach((part) => {
      const i = Number(part.style.getPropertyValue("--i"));
      arrival.arrive(part, [{ transform: `translateX(${i * 0.24}em)` }, { transform: `translateX(${i * 0.07}em)` }], { duration: 1300, easing: soft });
    });
    arrival.arrive($(".credit-when", row), [{ opacity: 0 }, { opacity: 1 }], { duration: 700, delay: 420 });
  });
  arrival.arrive(line, [{ opacity: 0 }, { opacity: 1 }], { duration: 700, delay: 820 });
}

/** Longer than a page takes to answer: the names come back if the next one never does. */
const LEAVING_MS = 8000;

/**
 * The project list, in the browser: names set like a film's credits, one of them in focus. This program brings a name into focus (the
 * pointer resting on it, the arrows, the keyboard's focus) and reads the line for it; opens it; finds one (⌘K); and keeps who the
 * input is talking to, which only the person changes, on the input itself. A name is a link: it opens before anything has been read,
 * and in a new tab when asked to.
 */
function mountChooser(host: Host, openSearch: (from: HTMLElement) => void): void {
  const arrival = window.molisArrival;
  const root = document.querySelector<HTMLElement>('.arrival[data-screen="chooser"]');
  const dataNode = document.getElementById("arrival-data");
  if (!root || !dataNode || !arrival) return;
  const data: { loadError: boolean } = JSON.parse(dataNode.textContent || "{}");
  const stage = $(".chooser"), list = $("#chooser-dir"), line = $("#chooser-line");
  const rows = () => [...list.querySelectorAll<HTMLAnchorElement>(".credit")];
  const rowOf = (id: string) => rows().find((row) => row.dataset.id === id) ?? null;
  let shown = rows()[0]!.dataset.id!;
  const credits = createCredits({ line, arrival, rows, rowOf, shown: () => shown });

  const settle = () => {
    rows().forEach((row) => {
      if ($(".credit-letter", row)) return;
      const letters = setLetters($(".credit-words", row), row.dataset.name!);
      $(".credit-tail", row).style.setProperty("--i", String(letters));
    });
    credits.restoreCounts();
    credits.refreshTimes();
  };
  const show = (id: string, { focus = false } = {}) => {
    const all = rows(), at = all.findIndex((row) => row.dataset.id === id), row = all[at];
    if (!row) return;
    if (id !== shown) {
      shown = id;
      all.forEach((other, index) => {
        other.style.setProperty("--d", String(Math.min(3, Math.abs(index - at))));
        if (index === at) other.setAttribute("aria-current", "true"); else other.removeAttribute("aria-current");
        other.tabIndex = index === at ? 0 : -1;
      });
      arrival.arrive($(".credit-words", row), [{ filter: "blur(2.5px)", opacity: 0.7 }, { filter: "blur(0)", opacity: 1 }], { duration: 480, easing: "cubic-bezier(.2,.7,.2,1)" });
      // A list that could not be read says so until it is read again.
      if (!data.loadError) void credits.load(id);
    }
    // The keyboard's place goes with the name in focus, so Enter opens the one that says ↵.
    if (!focus && !list.contains(document.activeElement)) return;
    row.focus({ preventScroll: true });
    if (!focus) return;
    if (list.scrollHeight > list.clientHeight) row.scrollIntoView({ block: "center", behavior: arrival.still() ? "auto" : "smooth" });
  };

  /* ───────── The Assistant in the bar speaks for one space, and only the person changes which ───────── */
  const spaces = () => rows().filter((row) => row.dataset.id !== "new");
  const target = () => {
    const id = stage.dataset.selected === PERSONAL ? "" : stage.dataset.selected!, title = id && rowOf(id)?.dataset.name || "";
    document.body.dataset.routePrefix = id ? "/projects/" + encodeURIComponent(id) : "";
    document.body.dataset.projectId = id;
    document.body.dataset.projectTitle = title;
    return id ? { id, title } : null;
  };
  // Resolve the initial partition before reading its drafts, material kinds and executors.
  const assistant = createAssistant({ ...host, project: target(),
    spaces: () => spaces().map((row) => ({ id: row.dataset.id!, label: row.dataset.name!, current: row.dataset.id === stage.dataset.selected })),
    moveTo: (id) => {
      stage.dataset.selected = id;
      assistant?.setProject(target());
      show(id);
    } });

  // A conversation that opens (a message just sent, one gone back to) is about one of the names: that one comes into focus with it.
  const conversation = document.querySelector<HTMLElement>("[data-assistant-panel]");
  if (conversation) new MutationObserver(() => { if (!conversation.hidden) show(stage.dataset.selected!); }).observe(conversation, { attributes: true, attributeFilter: ["hidden"] });

  /* ───────── Going in: the other names leave first, and the one that was opened stays until its page is there ───────── */
  let back: ReturnType<typeof setTimeout> | undefined;
  const stay = () => { clearTimeout(back); delete stage.dataset.leaving; list.querySelector("[data-opening]")?.removeAttribute("data-opening"); };
  const leave = (link: HTMLElement) => {
    writeStorage("session", ARRIVED, "1");
    link.closest(".credit")?.setAttribute("data-opening", "");
    stage.dataset.leaving = "";
    back = setTimeout(stay, LEAVING_MS);
  };
  const readListAgain = async (button: HTMLButtonElement) => {
    button.disabled = true;
    try {
      const html = await molisWorkRequest<string>(location.pathname + location.search, { as: "text", headers: { Accept: "text/html" } });
      const fresh = new DOMParser().parseFromString(html, "text/html"), names = fresh.getElementById("chooser-dir"), found = fresh.getElementById("arrival-data");
      const freshStage = fresh.querySelector<HTMLElement>(".chooser"), freshLine = fresh.getElementById("chooser-line");
      if (!names || !found || !freshStage || !freshLine || JSON.parse(found.textContent || "{}").loadError) { button.disabled = false; return; }
      data.loadError = false;
      dataNode.textContent = found.textContent;
      stage.dataset.selected = freshStage.dataset.selected ?? PERSONAL;
      stage.dataset.projects = freshStage.dataset.projects ?? "0";
      list.replaceChildren(...[...names.children].map((node) => document.importNode(node, true)));
      line.replaceChildren(...[...freshLine.children].map((node) => document.importNode(node, true)));
      const freshTools = fresh.querySelector(".arrival-tools"), currentTools = root.querySelector(".arrival-tools");
      if (freshTools && currentTools) currentTools.replaceChildren(...[...freshTools.children].map((node) => document.importNode(node, true)));
      shown = rows()[0]!.dataset.id!;
      settle();
      assistant?.setProject(target());
      fade();
      void credits.load(shown, { immediate: true });
    } catch {
      button.disabled = false;
    }
  };

  root.addEventListener("click", (event) => {
    const link = (event.target as Element).closest<HTMLElement>('.credit, [data-act="enter-item"], [data-act="new"]');
    if (link && !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { leave(link); return; }
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-act]");
    if (button?.dataset.act === "retry-brief") void credits.load(shown, { force: true });
    else if (button?.dataset.act === "reload-list") void readListAgain(button);
  });
  followPointer(list, show);
  list.addEventListener("focusin", (event) => {
    const row = (event.target as Element).closest<HTMLElement>(".credit");
    if (row?.matches(":focus-visible")) show(row.dataset.id!);
  });
  const ime = createImeGuard();
  ime.bind(root);
  // Words pressed in the conversation or in a block at the right leave the focus on the page: its keys are not the names' then.
  let reading = false;
  document.addEventListener("pointerdown", (event) => { reading = (event.target as Element).closest?.("[data-assistant-panel], [data-side-panel]") != null; }, true);
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || ime.isActive(event)) return;
    const search = globalThis.__CHOOSER_SEARCH__;
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k") {
      // The search's program arrives with the first press of its button; from then on it answers its own key.
      if (search) search.handleKeyboard(event);
      else { event.preventDefault(); openSearch(document.activeElement as HTMLElement); }
      return;
    }
    if (search?.isOpen()) { search.handleKeyboard(event); return; }
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || document.querySelector("dialog[open], [popover]:popover-open")) return;
    const active = document.activeElement;
    if (active && active !== document.body && !list.contains(active)) return;
    if (reading && !list.contains(active)) return;
    const all = rows(), at = all.findIndex((row) => row.dataset.id === shown);
    const next = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? all.length - 1 : null;
    if (next !== null) {
      event.preventDefault();
      show(all[Math.max(0, Math.min(all.length - 1, next))]!.dataset.id!, { focus: true });
    } else if (event.key === "Enter" && !list.contains(active)) {
      event.preventDefault();
      rowOf(shown)?.click();
    }
  });
  window.addEventListener("focus", credits.refreshTimes);
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    stay();
    credits.refreshTimes();
    if (!data.loadError) void credits.load(shown);
  });
  // A list longer than its place fades at its ends.
  const fade = () => {
    const above = list.scrollTop > 1, below = list.scrollHeight - list.clientHeight - list.scrollTop > 1;
    if (above || below) list.dataset.more = above && below ? "both" : above ? "start" : "end";
    else delete list.dataset.more;
  };
  list.addEventListener("scroll", fade, { passive: true });
  if ("ResizeObserver" in window) new ResizeObserver(fade).observe(list);

  settle();
  arrival.settleWordmark($(".arrival-titlebar .mw-wordmark"));
  const cold = !readStorage("session", ARRIVED);
  writeStorage("session", ARRIVED, "1");
  delete document.documentElement.dataset.arriving;
  if (cold) playOpening(rows(), line, arrival);
  else arrival.arrive(stage, [{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: "ease-out" });
  if (!data.loadError) void credits.load(shown, { immediate: true });
}
