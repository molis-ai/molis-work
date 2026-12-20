import type { FileEntry, FileEntriesPage } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ClientDirectoryEntry } from "../../plugin-directory.js";
import type {
  PlacedObject,
  PlacementOpen,
  PlacementDescription,
  PlacementSpaceView,
  PlacementConvertResponse,
  PlacementMoveResponse,
  PlacementRelatedItem,
  PlacementAttachKindView,
} from "@molis-ai/molis-work-contracts/services/placement";
import type { PlacementHost } from "./ports.js";
import { readSideFileSources } from "../side-tools/files/sources.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { platformSearchRows } from "../../search-rows.js";
import { anchorRect } from "./anchor.js";
import { openReference } from "../publishing/references.js";
import { PUSH_REFERENCE_KIND } from "@molis-ai/molis-work-contracts/platform/push-publication";
import { placeOfObject, requestTransfer } from "./spatial-transfer.js";

type FollowUp = { label: string; primary?: boolean; run(): void };
type Target = PlacementAttachKindView["targets"][number] & { project_id: string; kind: string; noun: string; open_view?: string };
type ReviewRef = { id: string; version: string };
interface ReviewResult {
  record: { reference: ReviewRef; decision: string; effect_settled: boolean; effect_error?: string };
  result: { binding_id: string; decision: string; snapshot_digest?: string };
}
/**
 * Where things are (specs/archive/work-placement §4, §7.3): the placement bar beside an open object, its panel (location, who can
 * see it, linked work; use in a project, move, copy), the “存到…” labels on create entries, and the completion card a
 * plugin asks for when it made, imported, converted or exported something. Everything is read from the placement service;
 * a plugin only declares its current object (`data-assistant-context`) and leaves a `data-placement-slot`.
 */

export const createPlacement = (host: PlacementHost) => {
  const { translate: readText, route, openItem, openPluginRecord, itemTabs: ITEM_TABS } = host;
  /* The same rule as search: some plugins open an object as a tab, others by its row in their own list (read dynamically from plugin directory, 113-B1). */
  const PLATFORM_SEARCH_ROWS = platformSearchRows().map(([plugin]) => plugin);
  const readRecordRows = (doc = document) => [
    ...new Set([
      ...PLATFORM_SEARCH_ROWS,
      ...(JSON.parse(doc?.querySelector<HTMLElement>("script[data-plugin-directory]")?.textContent || "[]") as ClientDirectoryEntry[])
        .filter((entry) => entry.search_row)
        .map((entry) => entry.id),
    ]),
  ];
  let RECORD_ROWS = readRecordRows();
  document.addEventListener("molis-work:plugins-changed", (event) => {
    RECORD_ROWS = readRecordRows((event as CustomEvent).detail?.next || document);
  });
  const personalProjectId = PERSONAL_SPACE_PROJECT_ID;
  const here = () => document.body.dataset.projectId || null;
  const hereTitle = () =>
    here() === personalProjectId
      ? readText("workbench.placement.personal-space")
      : host.projectTitle
        ? readText("workbench.placement.project-name", { name: host.projectTitle })
        : readText("workbench.placement.current-project");
  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) => {
    const value = document.createElement(tag);
    if (text !== undefined && text !== null) value.textContent = text;
    if (className) value.className = className;
    return value;
  };
  // A name that may be long: the row shortens it on screen only, and hovering shows it whole.
  const titled = <K extends keyof HTMLElementTagNameMap>(tag: K, text: string) => {
    const value = node(tag, text);
    value.title = text || "";
    return value;
  };
  const ghost = (text: string) => {
    const value = node("button", text, "mw-btn mw-btn--ghost mw-btn--sm");
    value.type = "button";
    return value;
  };

  const api = <T = unknown>(path: string, body?: unknown, page?: string | null, signal?: AbortSignal) =>
    molisWorkRequest<T>(route("/api/placement/" + path), {
      body,
      signal,
      ...(page ? { headers: { "x-molis-context-page": page } } : {}),
      fallback: readText("workbench.placement.couldn-t-do-that-right-now-try-again"),
    });
  let spaces: PlacementSpaceView[] | null = null;
  let mainlineSourceKinds = new Set<string>();
  document.addEventListener("molis-work:work-item-changed", (event) => {
    const sources = (event as CustomEvent)?.detail?.sources;
    if (Array.isArray(sources)) mainlineSourceKinds = new Set(sources.map((s) => s.kind));
  });
  document.addEventListener("molis-work:attention", (event) => {
    const kinds = (event as CustomEvent)?.detail?.mainline_summary?.source_kinds;
    if (Array.isArray(kinds)) mainlineSourceKinds = new Set(kinds);
  });
  const loadSpaces = async () => {
    if (!spaces) spaces = (await api<{ spaces: PlacementSpaceView[] }>("spaces")).spaces || [];
    return spaces;
  };
  const cache = new Map<string, { at: number; value: PlacementDescription }>();
  let painted = new WeakMap<HTMLElement, { signature: string; page: string | undefined }>();
  const keyOf = (object: PlacedObject) => object.kind + ":" + object.id + ":" + (object.project_id || "");
  const describe = async (object: PlacedObject, fresh: boolean, page?: string, current = () => true) => {
    const key = (page || "") + keyOf(object),
      held = cache.get(key);
    if (!fresh && held && Date.now() - held.at < 15000) return held.value;
    const value = page
      ? await molisWorkRequest<PlacementDescription>(route("/api/placement/describe"), {
          body: { object },
          readOnly: true,
          headers: { "x-molis-plugin-page": page },
        })
      : await api<PlacementDescription>("describe", { object });
    if (current()) cache.set(key, { at: Date.now(), value });
    return value;
  };
  let relatedAt = 0,
    relatedShown: boolean | null | undefined;
  const invalidate = () => {
    cache.clear();
    relatedAt = 0;
    painted = new WeakMap();
  };

  /* ---- The personal space is not a project: its home says so ---- */
  if (here() === personalProjectId) {
    const homeLabel = readText("workbench.placement.personal-home");
    document.querySelectorAll<HTMLElement>('[data-work-surface="home"]').forEach((surface) => {
      surface.dataset.workSurfaceLabel = homeLabel;
      surface.setAttribute("aria-label", readText("workbench.placement.personal-space") + " · " + homeLabel);
    });
  }

  /* ---- Opening an object wherever it lives ---- */
  const openObject = (open: PlacementOpen, title?: string) => {
    if (!open) return;
    const byRow = !ITEM_TABS!.includes(open.surface) && RECORD_ROWS.includes(open.surface);
    if (open.project_id === here()) {
      if (byRow && openPluginRecord) openPluginRecord(open.surface, open.id);
      else openItem(open.surface, open.id, title || "");
      return;
    }
    const url = new URL("/projects/" + encodeURIComponent(open.project_id) + "/", location.origin);
    url.searchParams.set("openPlugin", open.surface);
    if (byRow) url.searchParams.set("openRecord", open.id);
    else {
      url.searchParams.set("openItem", open.id);
      if (title) url.searchParams.set("openTitle", title);
    }
    location.assign(url.pathname + url.search);
  };

  /* ---- Completion card ---- */
  const region = node("div", undefined, "placement-toasts");
  region.setAttribute("role", "status");
  region.setAttribute("aria-live", "polite");
  document.body.append(region);
  // Cards sit over the bottom of the stage, where plugins keep their composers: once the person moves on (types somewhere,
  // or presses outside a card) the informational ones step aside. Errors stay until closed. A plugin focusing a field does not count.
  const settle = (event: Event) => {
    if (event.target && (event.target as HTMLElement).closest && (event.target as HTMLElement).closest<HTMLElement>(".placement-toasts"))
      return;
    region.querySelectorAll<HTMLElement>(".placement-toast:not(.placement-toast--error)").forEach((item) => item.remove());
  };
  window.addEventListener("molis:surface-interaction", settle);
  document.addEventListener("input", settle, true);
  document.addEventListener("pointerdown", settle, true);
  // A card's buttons never sit on the stage's own controls (a composer's send button on a phone): when one would cover a
  // button or field underneath, the cards rise above it; with no room left they go to the top. When neither keeps every
  // control clear (a phone whose text field fills the stage under its toolbar), the cards may cover the field but still
  // never a button: covering part of a field is a nuisance, covering a button takes its press.
  const INTERACTIVE = "button, a[href], input, textarea, select, [contenteditable=true], [role=button]";
  const PRESSABLE = "button, a[href], select, [role=button], input:is([type=button], [type=submit], [type=checkbox], [type=radio])";
  const coveredLift = (selector: string) => {
    let lift = 0;
    region.querySelectorAll("button").forEach((button) => {
      const rect = button.getBoundingClientRect();
      if (!rect.width) return;
      for (const [x, y] of [
        [rect.left + 2, rect.top + 2],
        [rect.right - 2, rect.top + 2],
        [rect.left + 2, rect.bottom - 2],
        [rect.right - 2, rect.bottom - 2],
      ]) {
        const under = document.elementsFromPoint(x, y).find((element) => !region.contains(element));
        const control = under && under.closest ? under.closest<HTMLElement>(selector) : null;
        if (control) lift = Math.max(lift, innerHeight - control.getBoundingClientRect().top + 8);
      }
    });
    return lift;
  };
  const place = (selector: string) => {
    region.style.bottom = "";
    region.classList.remove("is-top");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const lift = coveredLift(selector);
      if (!lift) return true;
      if (lift > innerHeight - 160) {
        region.style.bottom = "";
        region.classList.add("is-top");
        return !coveredLift(selector);
      }
      region.style.bottom = lift + "px";
    }
    return !coveredLift(selector);
  };
  const clearControls = () => {
    if (!region.children.length) {
      region.style.bottom = "";
      region.classList.remove("is-top");
      return;
    }
    if (!place(INTERACTIVE) && !place(PRESSABLE)) {
      region.style.bottom = "";
      region.classList.remove("is-top");
    }
  };
  const dismissals = new Map<HTMLElement, () => void>();
  const releaseCards = (leaving: boolean) => {
    for (const [item, release] of dismissals) {
      if (!leaving && region.contains(item)) continue;
      dismissals.delete(item);
      release();
    }
  };
  new MutationObserver(() => {
    releaseCards(false);
    clearControls();
  }).observe(region, { childList: true });
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) releaseCards(true);
  });
  window.addEventListener("resize", () => clearControls());
  const card = (title: string, detail: unknown, actions: FollowUp[] | null, tone: string, onDismiss?: () => void) => {
    // The one toast (.mw-toast), here with a title, a line and its follow-ups; done and failed carry their mark.
    const item = node(
      "div",
      undefined,
      "mw-toast placement-toast" + (tone ? " placement-toast--" + tone : "") + (tone === "error" ? " is-error" : ""),
    );
    if (tone) item.dataset.mwState = tone === "error" ? "failed" : "done";
    const text = node("div", undefined, "placement-toast-text");
    text.append(node("strong", title));
    if (detail) {
      const line = node("small");
      if (typeof detail === "string") line.textContent = detail;
      else molisWorkRequest.show(line, detail);
      text.append(line);
    }
    item.append(text);
    for (const action of actions || []) {
      const button = node("button", action.label, "mw-toast__action" + (action.primary ? " mw-toast__action--primary" : ""));
      button.type = "button";
      button.addEventListener("click", () => {
        item.remove();
        action.run();
      });
      item.append(button);
    }
    const close = node("button", "×", "mw-toast__action placement-toast-close");
    close.type = "button";
    close.setAttribute("aria-label", readText("workbench.placement.dismiss"));
    close.addEventListener("click", () => item.remove());
    item.append(close);
    if (onDismiss) dismissals.set(item, onDismiss);
    region.append(item);
    while (region.children.length > 3) region.firstElementChild!.remove();
    const timer = setTimeout(() => item.remove(), actions && actions.length ? 14000 : 7000);
    // Reaching for one of its buttons keeps the card (its text lets clicks through, so it gets no pointer events itself).
    item.querySelectorAll("button").forEach((button) => button.addEventListener("pointerenter", () => clearTimeout(timer), { once: true }));
    return item;
  };
  /** Puts it aside and opens the window that sends it (decision 105); null for what its owner does not publish. */
  const publishable = (view: PlacementDescription) => {
    const { kind, id, project_id } = view.object;
    return project_id === personalProjectId ? (host.publishing?.()?.publish({ kind, id, title: view.title }) ?? null) : null;
  };
  const followUps = (view?: PlacementDescription | null) => {
    const list: FollowUp[] = [];
    if (!view || view.state !== "ok") return list;
    if (view.location && view.location.kind === "personal") {
      const publish = publishable(view);
      if (publish) list.push({ label: readText("workbench.publishing.publish-to"), run: publish });
      else if (view.can.use_in_project) list.push({ label: readText("workbench.placement.use-project"), run: () => useInProject(view) });
      if (view.can.move) list.push({ label: readText("workbench.placement.move"), run: () => moveOrCopy(view, "move") });
    } else if (view.can.move) list.push({ label: readText("workbench.placement.move"), run: () => moveOrCopy(view, "move") });
    return list;
  };
  const named = (verb: string, title?: string) => (title ? readText("workbench.placement.verb-title", { verb, title }) : verb);
  const VERB = {
    created: "workbench.placement.created",
    imported: "workbench.placement.imported",
    generated: "workbench.placement.generated",
    converted: "workbench.placement.turned-into",
    versioned: "workbench.placement.saved-fixed-version",
    received: "workbench.placement.added-shelf",
  };
  window.addEventListener("molis:placement-result", async (event) => {
    const detail = (event as CustomEvent).detail || {};
    if (detail.verb === "exported") {
      const file = detail.file || {};
      card(
        readText("workbench.placement.exported-named", { name: file.name || detail.title || "" }),
        (file.format ? file.format + " · " : "") + readText("workbench.placement.file-browser-s-downloads"),
        [],
        "done",
      );
      return;
    }
    if (detail.verb === "printed") {
      card(
        readText("workbench.placement.print-dialog-opened"),
        readText("workbench.placement.choose-save-pdf-print-dialog-get-pdf-file"),
        [],
        "done",
      );
      return;
    }
    if (detail.verb === "failed") {
      card(named(readText("workbench.placement.not-finished"), detail.title || ""), detail.note || "", [], "error");
      return;
    }
    const partition = detail.object ? detail.object.project_id || here() : null;
    const object = partition ? { kind: detail.object.kind, id: detail.object.id, project_id: partition } : null;
    let view = null;
    try {
      if (object) view = await describe(object, true);
    } catch {
      view = null;
    }
    const where = view && view.location ? view.location.title : hereTitle();
    const title = detail.title || (view && view.title) || "";
    const head = named(
      readText(VERB[detail.verb as keyof typeof VERB] ? VERB[detail.verb as keyof typeof VERB] : "workbench.placement.saved"),
      title,
    );
    const lines = [
      detail.verb === "versioned"
        ? detail.note || ""
        : readText("workbench.placement.saved-place", { place: where }) + (view && view.location ? " · " + view.location.access_label : ""),
    ];
    if (detail.note && detail.verb !== "versioned") lines.push(detail.note);
    const actions = [];
    // A version just pinned opens in the 成果库, not the object it was pinned from (artifact-positioning walkthrough).
    const open =
      detail.open ||
      (detail.verb === "versioned" && detail.artifact
        ? { surface: "artifacts", id: "/artifacts/versions/" + encodeURIComponent(detail.artifact.version_uuid), project_id: here()! }
        : null);
    if (open) actions.push({ label: readText("common.control.open"), primary: true, run: () => openObject(open, title) });
    else if (view && view.open && detail.verb !== "created")
      actions.push({ label: readText("common.control.open"), primary: true, run: () => openObject(view.open!, title) });
    if (detail.verb !== "versioned") actions.push(...followUps(view));
    card(head, lines.filter(Boolean).join(" · "), actions.slice(0, 3), "done");
    // What went elsewhere flies there (spatial transfer): into the Shelf, into the 成果库, into what it was turned into.
    const went = detail.verb === "received" ? { kind: "shelf" as const } : detail.verb === "versioned" || detail.verb === "converted" ? placeOfObject(open ?? view?.open, here()) : null;
    if (went) requestTransfer({ to: went });
  });

  /* ---- A plugin asks for one of the shared dialogs about its object ---- */
  window.addEventListener("molis:placement-request", async (event) => {
    const detail = (event as CustomEvent).detail || {};
    if (!detail.object || !detail.object.id) return;
    const object = { kind: detail.object.kind, id: detail.object.id, project_id: detail.object.project_id || here() };
    try {
      const view = await describe(object, true);
      if (view.state !== "ok") {
        card(readText("workbench.placement.can-t-read-right-now"), view.reason || "", [], "error");
        return;
      }
      if (detail.action === "use-in-project") await useInProject(view);
      else if (detail.action === "move" || detail.action === "copy") await moveOrCopy(view, detail.action);
    } catch (error) {
      card(readText("workbench.placement.couldn-t-do-that-right-now"), error, [], "error");
    }
  });

  /* ---- Converting: a plugin hands content over, the placement service makes the new object and records where it came from ---- */
  window.addEventListener("molis:placement-convert", async (event) => {
    const detail = (event as CustomEvent).detail || {};
    if (!detail.source || !detail.source.id || !(detail.station || detail.attach_kind)) return;
    const source = { kind: detail.source.kind, id: detail.source.id, project_id: detail.source.project_id || here() };
    const to = detail.to_project_id || source.project_id || here();
    if (!to) {
      card(readText("workbench.placement.nowhere-save"), readText("workbench.placement.do-personal-space-project"), [], "error");
      return;
    }
    try {
      const result = await api<PlacementConvertResponse>(
        "convert",
        {
          source,
          to: detail.attach_kind ? { attach_kind: String(detail.attach_kind) } : { station: detail.station },
          to_project_id: to,
          request_id: detail.request_id || crypto.randomUUID(),
          ...(detail.payload ? { payload: detail.payload } : {}),
        },
        detail.page_id,
      );
      invalidate();
      repaint();
      card(
        named(
          result.noun ? readText("workbench.placement.made-into-noun", { noun: result.noun }) : readText("workbench.placement.turned-into"),
          result.title,
        ),
        [
          readText("workbench.placement.saved-place", { place: result.location.title }),
          detail.note || readText("workbench.placement.original-stays-new-item-records-where-came"),
        ]
          .filter(Boolean)
          .join(" · "),
        result.open ? [{ label: readText("common.control.open"), primary: true, run: () => openObject(result.open!, result.title) }] : [],
        "done",
      );
      window.dispatchEvent(new CustomEvent("molis:placement-changed", { detail: { mode: "convert", from: source, to: result.object } }));
      const went = placeOfObject(result.open ?? result.location, here());
      if (went) requestTransfer({ to: went });
    } catch (error) {
      card(readText("workbench.placement.couldn-t-convert"), error, [], "error");
    }
  });

  /* ---- “存到…” labels ---- */
  const paintTargets = (root?: HTMLElement) => {
    (root || document).querySelectorAll<HTMLElement>("[data-placement-target]").forEach((target) => {
      target.textContent = "";
      target.classList.add("placement-target");
      target.append(node("span", readText("workbench.placement.new-items-saved")), node("b", hereTitle()));
      target.title = target.textContent;
    });
  };

  /* ---- Bar and panel ---- */
  const contextOf = (slot: HTMLElement) => {
    const surface = slot.closest<HTMLElement>("[data-assistant-context]");
    if (!surface) return null;
    try {
      return JSON.parse(surface.getAttribute("data-assistant-context") || "null");
    } catch {
      return null;
    }
  };
  const objectOf = (context: { object?: { kind: string; id: string } } | null) =>
    context && context.object && context.object.id && here()
      ? { kind: context.object.kind, id: context.object.id, project_id: here()! }
      : null;
  const pageOf = (slot: HTMLElement) => slot.closest<HTMLElement>("[data-plugin-page]")?.dataset.pluginPage;
  const paintBar = async (slot: HTMLElement, fresh = false) => {
    const context = contextOf(slot),
      object = objectOf(context);
    const signature = object ? keyOf(object) + ":" + (context.object.version || "") + ":" + (context.unsaved ? 1 : 0) : "";
    const page = pageOf(slot);
    const previous = painted.get(slot);
    if (!fresh && previous?.signature === signature && previous.page === page) return;
    // Reopening the same version can give it a new page grant. Only the latest read may update this slot.
    const request = { signature, page };
    painted.set(slot, request);
    const current = () => slot.isConnected && painted.get(slot) === request && pageOf(slot) === page;
    slot.textContent = "";
    host.publishing?.()?.mark(slot, null);
    if (!object) return;
    const bar = node("button", undefined, "placement-bar");
    bar.type = "button";
    const where = node("span", "…", "placement-bar-where");
    const access = node("span", "", "placement-bar-access");
    const links = node("span", "", "placement-bar-links");
    // A plugin that shows its own save state leaves it out here (data-placement-saved="off").
    const saved = node(
      "span",
      slot.dataset.placementSaved === "off"
        ? ""
        : context.unsaved
          ? readText("workbench.placement.unsaved")
          : readText("workbench.placement.saved"),
      "placement-bar-saved" + (context.unsaved ? " is-unsaved" : ""),
    );
    if (saved.textContent) saved.dataset.mwState = context.unsaved ? "unsaved" : "saved";
    bar.append(where, access, links, saved);
    slot.append(bar);
    let view = null;
    try {
      view = await describe(object, fresh, page, current);
    } catch (error) {
      if (current()) {
        where.textContent = readText("workbench.placement.location-unavailable");
        bar.append(node("span", readText("common.control.retry"), "placement-bar-retry"));
        bar.onclick = (event) => {
          event.stopPropagation();
          if (current()) void paintBar(slot, true);
        };
        const note = node("p", undefined, "placement-read-error");
        note.setAttribute("role", "status");
        molisWorkRequest.show(note, error);
        slot.append(note);
      }
      return;
    }
    if (!current()) return;
    if (view.state === "ok") host.publishing?.()?.mark(slot, { kind: view.object.kind, id: view.object.id, title: view.title });
    const location = view.location;
    // A long place name is shortened on screen only: hovering shows it whole, the panel the bar opens names it in full.
    where.textContent = location ? location.title : readText("workbench.placement.location-unavailable");
    where.title = where.textContent;
    access.textContent = location ? location.access_label : "";
    const count = view.associations.length;
    links.textContent = count ? readText("workbench.placement.count-linked", { count }) : "";
    links.hidden = !count;
    bar.dataset.kind = location ? location.kind : "unknown";
    bar.setAttribute(
      "aria-label",
      readText("workbench.placement.location-links-named", { where: where.textContent, access: access.textContent }) +
        (count ? " · " + readText("workbench.placement.link-count", { n: count }) : "") +
        (saved.textContent ? " · " + saved.textContent : ""),
    );
    bar.onclick = (event) => {
      event.stopPropagation();
      void openPanel(bar, object);
    };
  };
  let panel: HTMLElement | null = null,
    panelAnchor: HTMLElement | null = null,
    lastPanelAnchor: HTMLElement | null = null,
    panelSeq = 0;
  const closePanel = (restore = false) => {
    panelSeq += 1;
    const back = restore ? panelAnchor : null;
    panelAnchor = null;
    if (panel) {
      const hadFocus = panel.contains(document.activeElement);
      panel.remove();
      panel = null;
      if (back && hadFocus && back.isConnected) back.focus({ preventScroll: true });
    }
  };
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (panel && !panel.contains(event.target as HTMLElement) && !(event.target as HTMLElement).closest<HTMLElement>(".placement-bar"))
        closePanel(false);
    },
    true,
  );
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && panel) {
      event.preventDefault();
      event.stopPropagation();
      closePanel(true);
    }
  });
  const openPanel = async (anchor: HTMLElement, object: PlacedObject) => {
    closePanel(false);
    panelAnchor = lastPanelAnchor = anchor;
    const seq = ++panelSeq;
    // Measured now: the bar may be repainted (and this node replaced) while the description loads.
    const { left, bottom } = anchorRect(anchor);
    let view;
    try {
      view = await describe(object, true);
    } catch (error) {
      if (seq === panelSeq) card(readText("workbench.placement.couldn-t-do-that-right-now"), error, [], "error");
      return;
    }
    if (seq !== panelSeq) return;
    panel = node("section", undefined, "placement-panel mw-menu");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", readText("workbench.placement.where-lives"));
    panel.style.left = Math.max(8, Math.min(left, innerWidth - 400)) + "px";
    // In a short window the panel ends at the window's edge and scrolls, so its last actions stay reachable.
    const top = Math.min(bottom + 8, innerHeight - 120);
    panel.style.top = top + "px";
    panel.style.maxHeight = innerHeight - Math.max(top + 8, 80) + "px";
    panel.append(node("h2", view.title, "placement-panel-title"));
    if (view.state !== "ok")
      panel.append(node("p", view.reason || readText("workbench.placement.can-t-read-right-now-2"), "placement-panel-warning"));
    const facts = node("dl", undefined, "placement-panel-facts");
    const fact = (label: string, value: string) => {
      facts.append(node("dt", label), node("dd", value));
    };
    if (view.location) {
      fact(readText("workbench.placement.where-lives-2"), view.location.title);
      fact(
        readText("workbench.placement.who-can-see"),
        view.location.kind === "personal"
          ? readText("workbench.placement.only-assistants-runtimes-workflows-projects-can-t-read")
          : readText("workbench.placement.assistants-runtimes-workflows-authorized-clients-project"),
      );
    }
    if (view.moved_from) fact(readText("workbench.placement.previously"), view.moved_from.title);
    panel.append(facts);
    panel.append(node("h3", readText("workbench.placement.linked-work")));
    const list = node("div", undefined, "placement-panel-links");
    if (!view.associations.length)
      list.append(node("p", readText("workbench.placement.none-yet-that-s-fine-can-organize-later"), "placement-panel-empty"));
    for (const link of view.associations) {
      const row = node("div", undefined, "placement-panel-link");
      row.append(node("span", link.label));
      const target = link.target;
      if (target.kind === "object" && target.object.kind === PUSH_REFERENCE_KIND && target.object.project_id === here()) {
        const open = ghost(readText("common.control.open"));
        open.onclick = () => {
          closePanel();
          openReference(target.object.id, target.title);
        };
        row.append(open);
      } else if (target.kind === "object" && target.state === "ok" && target.location) {
        const open = ghost(readText("common.control.open"));
        open.onclick = async () => {
          closePanel();
          try {
            const other = await describe(target.object, true);
            openObject(other.open!, other.title);
          } catch (error) {
            card(readText("workbench.placement.couldn-t-do-that-right-now"), error, [], "error");
          }
        };
        row.append(open);
      } else if (target.kind === "project") {
        const go = ghost(readText("workbench.placement.go-project"));
        go.onclick = () => {
          location.assign("/projects/" + encodeURIComponent(target.project_id) + "/");
        };
        row.append(go);
      } else if (target.kind === "attached" && (target.project_id || null) === here()) {
        const open = ghost(readText("common.control.open"));
        open.onclick = async () => {
          closePanel();
          try {
            const other = await describe({ ...target.object, project_id: target.project_id }, true);
            if (other.open) openObject(other.open, other.title || target.title);
          } catch (error) {
            card(readText("workbench.placement.couldn-t-do-that-right-now"), error, [], "error");
          }
        };
        row.append(open);
      }
      if (link.removable && link.key) {
        const remove = ghost(readText("workbench.placement.remove-link"));
        remove.onclick = async () => {
          try {
            await api("unlink", { key: link.key });
            invalidate();
            closePanel();
            repaint();
            card(
              readText("workbench.placement.link-removed"),
              readText("workbench.placement.only-link-was-removed-item-itself-its-copies"),
              [],
              "done",
            );
          } catch (error) {
            card(readText("workbench.placement.couldn-t-remove-link"), error, [], "error");
          }
        };
        row.append(remove);
      }
      list.append(row);
    }
    panel.append(list);
    const actions = node("div", undefined, "placement-panel-actions");
    const action = (name: string, label: string, run: () => void, enabled: boolean, why: string) => {
      const button = node("button", label, "mw-btn mw-btn--secondary mw-btn--sm");
      button.type = "button";
      button.dataset.placementAction = name;
      button.disabled = !enabled;
      if (why) button.title = why;
      button.onclick = () => {
        closePanel();
        run();
      };
      actions.append(button);
    };
    if (view.state === "ok") {
      // A plugin's object of the person's own reaches a project as a version they publish, or by moving there (publish-and-reference §1).
      const publish = publishable(view),
        own = view.location?.kind === "personal" && (view.can.move || publish);
      if (publish) action("publish", readText("workbench.publishing.publish-to"), publish, true, "");
      if (!own)
        action(
          "use-in-project",
          readText("workbench.placement.use-project"),
          () => useInProject(view),
          view.can.use_in_project,
          readText("workbench.placement.no-other-projects-yet"),
        );
      action(
        "move",
        readText("workbench.placement.move"),
        () => moveOrCopy(view, "move"),
        view.can.move,
        readText("workbench.placement.items-plugin-can-t-be-moved-yet"),
      );
      if (!own)
        action(
          "copy",
          readText("workbench.placement.copy"),
          () => moveOrCopy(view, "copy"),
          view.can.copy,
          readText("workbench.placement.items-plugin-can-t-be-copied-elsewhere-yet"),
        );
      action(
        "attach",
        readText("workbench.placement.attach-to"),
        () => bindToTarget(view),
        Boolean(view.object.project_id || here()),
        readText("workbench.placement.open-project-personal-space-first"),
      );
      if (here() && here() !== personalProjectId) {
        action(
          "put-in-item",
          readText("workbench.placement.put-in-item"),
          () => {
            document.dispatchEvent(
              new CustomEvent("molis-work:work-item-hold-open", {
                detail: { subject: { kind: view.object.kind, id: view.object.id }, title: view.title, mode: "hold" },
              }),
            );
          },
          true,
          "",
        );
        if (mainlineSourceKinds.has(view.object.kind)) {
          action(
            "make-work-item",
            readText("workbench.placement.make-work-item"),
            () => {
              document.dispatchEvent(
                new CustomEvent("molis-work:work-item-hold-open", {
                  detail: { subject: { kind: view.object.kind, id: view.object.id }, title: view.title, mode: "as-item" },
                }),
              );
            },
            true,
            "",
          );
        }
      }
    }
    panel.append(actions);
    document.body.append(panel);
    panel.querySelector("button")?.focus();
  };

  /* ---- Dialogs ---- */
  const dialog = (title: string, lede: string, body: HTMLElement[], confirm: string, run: (data: FormData) => void) => {
    const active = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    const opener = active && !panel?.contains(active) ? active : lastPanelAnchor;
    const shell = node("dialog", undefined, "mw-dialog placement-dialog");
    const form = node("form", undefined, "placement-dialog-form");
    form.method = "dialog";
    const header = node("header", undefined, "placement-dialog-head");
    header.append(node("h2", title));
    if (lede) header.append(node("p", lede));
    const content = node("div", undefined, "placement-dialog-body");
    content.append(...body);
    const error = node("p", "", "placement-dialog-error");
    error.setAttribute("role", "alert");
    const footer = node("footer", undefined, "placement-dialog-foot");
    const cancel = node("button", readText("common.control.cancel"), "mw-btn mw-btn--secondary");
    cancel.type = "button";
    cancel.onclick = () => shell.close();
    const ok = node("button", confirm, "mw-btn mw-btn--primary");
    ok.type = "submit";
    ok.dataset.placementConfirm = "";
    footer.append(cancel, ok);
    form.append(header, content, error, footer);
    shell.append(form);
    document.body.append(shell);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      ok.disabled = true;
      error.textContent = "";
      try {
        await run(new FormData(form));
        shell.close();
      } catch (failure) {
        molisWorkRequest.show(error, failure);
        ok.disabled = false;
      }
    });
    shell.addEventListener("close", () => {
      shell.remove();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    });
    shell.showModal();
    return shell;
  };
  // A place that went away while the dialog was open leaves the choices, so it cannot be picked again; the error still shows.
  const dropGone = async (name: string, error: unknown) => {
    spaces = null;
    try {
      const now = new Set((await loadSpaces()).map((space) => space.project_id));
      const inputs = [...document.querySelectorAll<HTMLInputElement>('dialog.placement-dialog input[name="' + name + '"]')];
      inputs.forEach((input) => {
        if (!now.has(input.value)) input.closest<HTMLElement>(".placement-choice")?.remove();
      });
      const left = inputs.filter((input) => input.isConnected);
      if (left.length && !left.some((input) => input.checked)) left[0].checked = true;
    } catch {
      /* Preserve original error even if stale-option cleanup fails. */
    }
    throw error;
  };
  const choice = (name: string, value: string, title: string, detail: string, checked: boolean) => {
    const label = node("label", undefined, "placement-choice");
    const input = node("input");
    input.type = "radio";
    input.name = name;
    input.value = value;
    input.checked = !!checked;
    const text = node("span");
    text.append(titled("strong", title), titled("small", detail));
    label.append(input, text);
    return label;
  };
  // A target takes an input one of two ways (specs/artifact-positioning 五.1, one entry): following the object as it changes, or
  // a version fixed now in the 成果库. A version that is already in the 成果库 is fixed by nature.
  const inputMode = () => {
    const set = node("fieldset", undefined, "placement-linked-mode");
    set.append(
      node("legend", readText("workbench.placement.which-version-target-uses")),
      choice("mode", "live", readText("workbench.placement.follow-original"), readText("workbench.placement.target-sees-now"), true),
      choice(
        "mode",
        "fixed",
        readText("workbench.placement.fix-version"),
        readText("workbench.placement.save-version-now-later-edits-original-don-t"),
        false,
      ),
    );
    return set;
  };
  // Both following an object and fixing its current version flow through the generic placement_relation attach contract.
  const takeAsInput = async (projectId: string, targetKind: string, targetId: string, object: PlacedObject, fixed: boolean) => {
    const base = "/projects/" + encodeURIComponent(projectId),
      ask = <T>(path: string, body: unknown) =>
        molisWorkRequest<T>(base + path, { body, fallback: readText("workbench.placement.input-was-not-recorded") });
    // A file of the project's folders is read first: followed, the target keeps what was read so it can tell later that the original changed; fixed, that exact snapshot is bound.
    const seen =
      object.kind === "workspace_file"
        ? (
            await ask<{ read_revision: string }>("/api/materials/read", {
              ref: { subject: { kind: object.kind, id: object.id }, pin: { mode: "current", read_revision: "size:0" } },
              mode: "head",
            })
          ).read_revision
        : "";
    if (!fixed && object.kind !== "artifact") {
      await api("attach", {
        object,
        project_id: projectId,
        target: { kind: targetKind, id: targetId },
        ...(seen ? { read_revision: seen } : {}),
      });
      return;
    }
    if (object.kind === "workspace_file") {
      const at = object.id.indexOf(":");
      if (!/^[0-9a-f]{64}$/.test(seen)) throw new Error(readText("workbench.placement.long-pin"));
      const { ref } = await ask<{ ref: unknown }>("/api/materials/capture", {
        workspace_id: object.id.slice(0, at),
        path: object.id.slice(at + 1).split("/"),
        fingerprint: seen,
      });
      await api("attach", { object, project_id: projectId, target: { kind: targetKind, id: targetId }, mode: "fixed", material_ref: ref });
      return;
    }
    await api("attach", { object, project_id: projectId, target: { kind: targetKind, id: targetId }, mode: "fixed" });
  };
  // 「加输入…」 on an attach target: anything this project lists among its files, chosen here and taken one of the two ways.
  const addTargetInput = async (targetId: string, targetKind: string) => {
    const read = <T = Awaited<ReturnType<Parameters<typeof readSideFileSources>[0]>>>(path: string) =>
      molisWorkRequest<T>(route(path), { fallback: readText("workbench.placement.couldn-t-read-project-s-items") });
    const rows = [];
    let selected = false;
    try {
      const { sources, pages } = await readSideFileSources(read);
      for (const source of sources) {
        const held = pages.get(source.id);
        const group = node("section");
        const append = (entries: FileEntry[]) => {
          for (const entry of entries) {
            if (!entry.subject) continue;
            group.append(choice("object", JSON.stringify(entry.subject), entry.title, source.title, !selected));
            selected = true;
          }
        };
        append(held!.items);
        const more = () => {
          if (!held!.next && held!.error === null) return;
          const reason = node("p", "");
          if (held!.error) molisWorkRequest.show(reason, held!.error.cause, readText("workbench.placement.couldn-t-read-project-s-items"));
          const button = node(
            "button",
            source.title + " · " + readText(held!.error === null ? "workbench.side-panel-files.load-more" : "common.control.retry"),
            "mw-btn mw-btn--secondary",
          );
          button.type = "button";
          button.onclick = async () => {
            if (button.disabled) return;
            button.disabled = true;
            try {
              const { page } = await read<{ page: FileEntriesPage }>(
                "/api/side/files/entries?source=" +
                  encodeURIComponent(source.id) +
                  (held!.next ? "&cursor=" + encodeURIComponent(held!.next) : ""),
              );
              if (!group.isConnected) return;
              append(page.entries);
              held!.next = page.next_cursor;
              held!.error = null;
            } catch (error) {
              held!.error = { cause: error };
            }
            reason.remove();
            button.remove();
            more();
          };
          if (held!.error) group.append(reason);
          group.append(button);
        };
        more();
        if (group.childElementCount) rows.push(group);
      }
    } catch (error) {
      card(readText("workbench.placement.couldn-t-read-project-s-items"), error, [], "error");
      return;
    }
    if (!rows.length) {
      card(
        readText("workbench.placement.nothing-here-can-be-used-input-yet"),
        readText("workbench.placement.create-one-first-import-into-results"),
        [],
        "error",
      );
      return;
    }
    dialog(
      readText("workbench.placement.add-input-target"),
      readText("workbench.placement.versions-results-already-fixed-anything-else-can-follow"),
      [...rows, inputMode()],
      readText("workbench.placement.add"),
      async (data) => {
        const subject = JSON.parse(String(data.get("object") || "null"));
        if (!subject) throw new Error(readText("workbench.placement.choose-one-first"));
        await takeAsInput(here()!, targetKind, targetId, { ...subject, project_id: here() }, data.get("mode") === "fixed");
        invalidate();
        card(
          readText("workbench.placement.added-to-inputs"),
          data.get("mode") === "fixed" || subject.kind === "artifact"
            ? readText("workbench.placement.uses-this-version")
            : readText("workbench.placement.follows-original"),
          [],
          "done",
        );
      },
    );
  };
  const useInProject = async (view?: PlacementDescription) => {
    let all;
    try {
      all = await loadSpaces();
    } catch (error) {
      card(readText("workbench.placement.couldn-t-do-that-right-now"), error, [], "error");
      return;
    }
    const used = new Set(
      view!.associations
        .filter((link): link is typeof link & { target: Extract<typeof link.target, { kind: "project" }> } => link.type === "used_in")
        .map((link) => link.target.project_id),
    );
    const projects = all.filter((space) => space.kind === "project" && space.project_id !== view!.object.project_id);
    if (!projects.length) {
      card(readText("workbench.placement.no-project-yet"), readText("workbench.placement.once-have-project-can-use"), [], "error");
      return;
    }
    const preferred = projects.find((space) => space.project_id === here()) || projects[0];
    const rows = projects.map((space) =>
      choice(
        "project",
        space.project_id,
        readText("workbench.placement.project-name", { name: space.title }),
        used.has(space.project_id)
          ? readText("workbench.placement.already-used-project")
          : space.project_id === here()
            ? readText("workbench.placement.re-project")
            : "",
        space.project_id === preferred.project_id,
      ),
    );
    const note = node("p", readText("workbench.placement.using-project-only-adds-link-project-home-lists-2"), "placement-dialog-note");
    dialog(
      readText("workbench.placement.use-title-project", { title: view!.title }),
      readText("workbench.placement.stays-place-project-only-gets-link", {
        place: view!.location ? view!.location.title : readText("workbench.placement.its-current-location"),
      }),
      [...rows, note],
      readText("workbench.placement.use-project-2"),
      async (data) => {
        const projectId = String(data.get("project") || "");
        await api("link", { object: view!.object, project_id: projectId }).catch((error) => dropGone("project", error));
        invalidate();
        repaint();
        const space = projects.find((entry) => entry.project_id === projectId);
        if (projectId !== here()) requestTransfer({ to: { kind: "project-switcher" } });
        card(
          readText("workbench.placement.used-project-project", { project: space ? space.title : "" }),
          readText("workbench.placement.title-stays-place", { title: view!.title, place: view!.location ? view!.location.title : "" }) +
            " · " +
            readText("workbench.placement.open-linked-materials-project-home"),
          projectId === here()
            ? []
            : [
                {
                  label: readText("workbench.placement.go-project-2"),
                  primary: true,
                  run: () => location.assign("/projects/" + encodeURIComponent(projectId) + "/"),
                },
              ],
          "done",
        );
      },
    );
  };
  const moveOrCopy = async (view: PlacementDescription, mode: "move" | "copy") => {
    let all;
    try {
      all = await loadSpaces();
    } catch (error) {
      card(readText("workbench.placement.couldn-t-do-that-right-now"), error, [], "error");
      return;
    }
    const current = view.location ? view.location.project_id : view.object.project_id;
    const targets = all.filter((space) => space.project_id !== current);
    if (!targets.length) {
      card(
        readText("workbench.placement.no-other-location"),
        readText("workbench.placement.create-project-first-then-move-copy"),
        [],
        "error",
      );
      return;
    }
    const links = view.associations.length;
    const rows = targets.map((space, index) =>
      choice(
        "to",
        space.project_id,
        space.kind === "personal"
          ? readText("workbench.placement.personal-space")
          : readText("workbench.placement.project-name", { name: space.title }),
        mode === "copy"
          ? readText("workbench.placement.new-copy-will-say-copied-place", { place: view.location ? view.location.title : "" })
          : space.kind === "personal"
            ? readText("workbench.placement.after-moves-personal-space-assistants-runtimes-workflows-origina")
            : readText("workbench.placement.after-moves-project-that-project-s-assistants-runtimes"),
        index === 0,
      ),
    );
    const body: HTMLElement[] = [...rows];
    if (mode === "move" && links)
      body.push(
        node("p", readText("workbench.placement.has-count-count-they-all-stay-after-move", { count: links }), "placement-dialog-note"),
      );
    dialog(
      mode === "move"
        ? readText("workbench.placement.move-title", { title: view.title })
        : readText("workbench.placement.copy-title", { title: view.title }),
      mode === "move"
        ? readText("workbench.placement.moving-only-changes-where-s-stored-s-same")
        : readText("workbench.placement.creates-new-separate-item-changing-one-later-won"),
      body,
      mode === "move" ? readText("workbench.placement.move-2") : readText("common.control.copy"),
      async (data) => {
        const to = String(data.get("to") || "");
        if (mode === "move") {
          const flushing = { mode, object: view.object, settle: [] };
          window.dispatchEvent(new CustomEvent("molis:placement-flush", { detail: flushing }));
          await Promise.all(flushing.settle);
        }
        const result = await api<PlacementMoveResponse>(
          mode,
          mode === "move"
            ? { object: view.object, to_project_id: to }
            : { object: view.object, to_project_id: to, request_id: crypto.randomUUID() },
        ).catch((error) => dropGone("to", error));
        invalidate();
        const where = result.location ? result.location.title : "";
        window.dispatchEvent(new CustomEvent("molis:placement-changed", { detail: { mode, from: view.object, to: result.object } }));
        const went = placeOfObject(result.open ?? result.location ?? result.object, here());
        if (went) requestTransfer({ to: went });
        if (mode === "move" && view.open && host.closeItem && result.object.project_id !== here())
          host.closeItem(view.open.surface, view.open.id);
        card(
          mode === "move"
            ? readText("workbench.placement.moved-place", { place: where })
            : readText("workbench.placement.copied-place", { place: where }),
          named("", view.title).trim() +
            " · " +
            (mode === "move"
              ? readText("workbench.placement.s-no-longer-listed-old-location-all-links")
              : readText("workbench.placement.copied-place-2", { place: view.location ? view.location.title : "" })),
          result.open
            ? [{ label: readText("workbench.placement.open-new-location"), primary: true, run: () => openObject(result.open!, view.title) }]
            : [],
          "done",
        );
        repaint();
      },
    );
  };

  /* ---- 「挂到…」: bind an object to a target its owner declares (placement_relation, M3), or create straight onto one ---- */
  const bindToTarget = async (view?: PlacementDescription) => {
    const home = view!.object.project_id || here();
    const places = [
      home,
      ...view!.associations
        .filter((link): link is typeof link & { target: Extract<typeof link.target, { kind: "project" }> } => link.type === "used_in")
        .map((link) => link.target.project_id),
      here(),
    ].filter((id, index, all) => id && all.indexOf(id) === index);
    let spaces: PlacementSpaceView[] = [];
    try {
      spaces = (await api<{ spaces: PlacementSpaceView[] }>("spaces")).spaces || [];
    } catch {
      spaces = [];
    }
    const nameOf = (projectId: string) => {
      const space = spaces.find((entry) => entry.project_id === projectId);
      return !space
        ? ""
        : space.kind === "personal"
          ? readText("workbench.placement.personal-space")
          : readText("workbench.placement.project-name", { name: space.title });
    };
    const found: Target[] = [],
      continuations: { project_id: string; target_kind: string; cursor: string }[] = [],
      lifetime = new AbortController();
    const add = (projectId: string, kinds: PlacementAttachKindView[]) => {
      const added = [];
      for (const kind of kinds) {
        if (kind.next_cursor != null) continuations.push({ project_id: projectId, target_kind: kind.kind, cursor: kind.next_cursor });
        for (const target of kind.targets)
          added.push({ ...target, kind: kind.kind, noun: kind.noun, open_view: kind.open_view, project_id: projectId });
      }
      for (const target of added) found.push(target);
      return added;
    };
    for (const projectId of places) {
      try {
        add(
          projectId!,
          (
            await api<{ kinds: PlacementAttachKindView[] }>(
              "attach-targets",
              { project_id: projectId, object: view!.object },
              null,
              lifetime.signal,
            )
          ).kinds,
        );
      } catch (error) {
        if (projectId === home) {
          card(readText("workbench.placement.couldn-t-read-targets"), error, [], "error");
          return;
        }
      }
    }
    if (!found.length && !continuations.length) {
      card(
        readText("workbench.placement.nothing-to-attach-yet"),
        readText("workbench.placement.create-target-first-then-link"),
        [],
        "error",
      );
      return;
    }
    const key = (target: Target) => [target.project_id, target.kind, target.id].join("|");
    const bound = new Set(
      view!.associations
        .filter((link): link is typeof link & { target: Extract<typeof link.target, { kind: "attached" }> } => link.type === "attached")
        .map((link) => [link.target.project_id, link.target.object.kind, link.target.object.id].join("|")),
    );
    const several = places.length > 1,
      kinds = new Set([...found.map((t) => t.kind), ...continuations.map((p) => p.target_kind)]).size > 1;
    const row = (target: Target) =>
      choice(
        "target",
        key(target),
        kinds ? target.noun + " · " + target.title : target.title,
        [several ? nameOf(target.project_id) : "", bound.has(key(target)) ? readText("workbench.placement.already-linked") : ""]
          .filter(Boolean)
          .join(" · "),
        target === found[0],
      );
    const more = ghost(readText("workbench.placement.load-more"));
    more.hidden = !continuations.length;
    const rows = [...found.map(row), more];
    more.onclick = async () => {
      more.disabled = true;
      const page = continuations.shift();
      try {
        const result = await api<{ kinds: PlacementAttachKindView[] }>(
          "attach-targets",
          { ...page, object: view!.object },
          null,
          lifetime.signal,
        );
        for (const target of add(page!.project_id, result.kinds)) more.before(row(target));
      } catch (error) {
        continuations.unshift(page!);
        if (!lifetime.signal.aborted) card(readText("workbench.placement.couldn-t-read-targets"), error, [], "error");
      } finally {
        more.disabled = false;
        more.hidden = !continuations.length;
      }
    };
    const where = home === personalProjectId ? readText("workbench.placement.personal-space") : readText("workbench.placement.project");
    const chooser = dialog(
      readText("workbench.placement.link-title-to", { title: view!.title }),
      readText("workbench.placement.listed-as-input-stays-place", { place: view!.location ? view!.location.title : where }),
      [...rows, inputMode()],
      readText("workbench.placement.link"),
      async (data) => {
        const target = found.find((entry) => key(entry) === String(data.get("target") || ""));
        if (!target) throw new Error(readText("workbench.placement.choose-one-first"));
        await takeAsInput(target.project_id, target.kind, target.id, view!.object, data.get("mode") === "fixed");
        invalidate();
        repaint();
        // The target opens where its owner shows what is attached to it (the list part's open_view), in its own project.
        const openTarget = async () => {
          try {
            const next = await describe({ kind: target.kind, id: target.id, project_id: target.project_id }, false),
              open = next?.open;
            if (!open) return;
            if (target.project_id === here()) {
              openItem(open.surface, open.id, target.title);
              if (target.open_view) host.openItemView?.(open.surface, target.open_view);
              return;
            }
            const u = new URL("/projects/" + encodeURIComponent(target.project_id) + "/", location.origin),
              q = u.searchParams;
            q.set("openPlugin", open.surface);
            q.set("openItem", open.id);
            q.set("openTitle", target.title);
            if (target.open_view) q.set("openView", target.open_view);
            location.assign(u.pathname + u.search);
          } catch {
            /* no-op */
          }
        };
        card(
          readText("workbench.placement.linked-to-target", { noun: target.noun, target: target.title }),
          readText("workbench.placement.open-from-inputs"),
          [
            {
              label: readText("workbench.placement.open-target", { noun: target.noun }),
              primary: true,
              run: () => {
                void openTarget();
              },
            },
          ],
          "done",
        );
      },
    );
    chooser.addEventListener("close", () => lifetime.abort(), { once: true });
  };
  const paintMaterials = (container = document) => {
    container.querySelectorAll<HTMLElement>("[data-placement-material]:not([data-placement-filled])").forEach((row) => {
      row.dataset.placementFilled = "1";
      const state = row.querySelector<HTMLElement>("[data-placement-material-state]")!,
        actions = row.querySelector<HTMLElement>(".placement-linked-material-actions")!;
      const object = { kind: row.dataset.placementKind!, id: row.dataset.placementId!, project_id: here()! };
      void describe(object, false)
        .then((view) => {
          const where = view.location ? view.location.title : "";
          state.textContent =
            view.state === "ok"
              ? (view.plugin ? view.plugin.title + " · " : "") +
                readText("workbench.placement.place", { place: where }) +
                (view.moved_from ? " · " + readText("workbench.placement.moved-place-2", { place: view.moved_from.title }) : "")
              : view.state === "missing"
                ? readText("workbench.placement.original-was-deleted")
                : view.reason || readText("workbench.placement.can-t-read-right-now-2");
          row.classList.toggle("is-gone", view.state !== "ok");
          // A project-folder file the Goal follows: what was read when it was taken is compared with the file now (SSC-28).
          const digest = row.dataset.placementInputDigest;
          if (view.state === "ok" && object.kind === "workspace_file" && digest !== undefined) {
            if (!digest) state.textContent += " · " + readText("workbench.placement.content-not-checked");
            else
              void molisWorkRequest<{ state: string; comparable: boolean; read_revision: string }>(route("/api/materials/read"), {
                body: {
                  ref: { subject: { kind: object.kind, id: object.id }, pin: { mode: "current", read_revision: digest.slice(7) } },
                  mode: "head",
                },
                fallback: "",
              })
                .then((read) => {
                  if (read.state !== "changed") return;
                  const bindingId = row.dataset.placementInputBinding,
                    reviewAction = row.dataset.placementSourceReviewAction;
                  if (!bindingId || !reviewAction || !read.comparable || !/^[0-9a-f]{64}$/.test(read.read_revision)) {
                    state.textContent += " · " + readText("workbench.placement.changed");
                    return;
                  }
                  const latestDigest = "sha256:" + read.read_revision,
                    normalState = state.textContent;
                  const pending = node("strong", readText("workbench.placement.changed-needs-review"));
                  const review = ghost(readText("workbench.placement.source-review"));
                  review.dataset.placementSourceReview = "";
                  row.dataset.sourceReviewPending = "1";
                  state.append(" · ", pending);
                  actions.prepend(review);
                  remove.remove();
                  review.onclick = () => {
                    const detail = node(
                      "p",
                      readText("workbench.placement.source-versions", {
                        previous: digest.slice(7, 15),
                        current: read.read_revision.slice(0, 8),
                      }),
                    );
                    const open = ghost(readText("workbench.placement.source-open")),
                      unlink = ghost(readText("common.source-review.remove"));
                    open.dataset.placementSourceOpen = "";
                    unlink.dataset.placementSourceRemove = "";
                    let decision = "adopt_latest",
                      reference: ReviewRef | undefined;
                    const requestKeys = new Map<string, string>();
                    const post = <T>(path: string, body: unknown) =>
                      molisWorkRequest<T>(route("/api/project-approvals/" + path), {
                        body,
                        fallback: readText("workbench.placement.source-review-failed"),
                      });
                    const shell = dialog(
                      readText("workbench.placement.source-review"),
                      readText("workbench.placement.source-review-hint"),
                      [detail, open],
                      readText("common.source-review.adopt"),
                      async () => {
                        unlink.disabled = true;
                        try {
                          if (!reference)
                            ({ reference } = await post<{ reference: ReviewRef }>("request", {
                              action: JSON.parse(reviewAction),
                              request_id: bindingId,
                              // The owner's own part of the draft (which of its objects) rides on the row; placement adds the two versions.
                              draft: {
                                ...JSON.parse(row.dataset.placementSourceReviewDraft || "{}"),
                                expected_old_digest: digest,
                                observed_new_digest: latestDigest,
                              },
                            }));
                          if (!requestKeys.has(decision)) requestKeys.set(decision, crypto.randomUUID());
                          if (!shell.isConnected || !shell.open || !row.isConnected) return;
                          const { record, result } = await post<ReviewResult>("decide", {
                            reference,
                            choice_id: decision,
                            request_key: requestKeys.get(decision),
                          });
                          if (
                            record?.reference?.id !== reference.id ||
                            record.reference.version !== reference.version ||
                            record.decision !== decision ||
                            record.effect_settled === false ||
                            record.effect_error ||
                            result?.binding_id !== bindingId ||
                            result.decision !== decision ||
                            (decision === "adopt_latest" && result.snapshot_digest !== latestDigest)
                          ) {
                            throw new Error(readText("workbench.placement.source-review-failed"));
                          }
                          invalidate();
                          if (decision === "remove") {
                            row.remove();
                            return;
                          }
                          row.dataset.placementInputDigest = latestDigest;
                          delete row.dataset.sourceReviewPending;
                          state.textContent = normalState + " · " + readText("workbench.placement.source-reviewed");
                          review.remove();
                          actions.append(remove);
                        } finally {
                          unlink.disabled = false;
                        }
                      },
                    );
                    open.onclick = () => {
                      shell.close();
                      document.dispatchEvent(
                        new CustomEvent("molis:side-open", {
                          cancelable: true,
                          detail: {
                            tab: "files",
                            target: { subject: { kind: object.kind, id: object.id }, title: view.title },
                            focus: true,
                          },
                        }),
                      );
                    };
                    const submit = shell.querySelector<HTMLButtonElement>("[data-placement-confirm]")!;
                    submit.onclick = () => {
                      decision = "adopt_latest";
                    };
                    unlink.onclick = () => {
                      decision = "remove";
                      submit.form!.requestSubmit();
                    };
                    submit.before(unlink);
                  };
                })
                .catch(() => {});
          }
          if (view.state === "ok" && view.open) {
            const open = ghost(readText("common.control.open"));
            open.onclick = () => openObject(view.open!, view.title);
            actions.append(open);
          }
          const remove = ghost(
            view.state === "ok" ? readText("workbench.placement.remove-link") : readText("workbench.placement.clean-up"),
          );
          remove.onclick = async () => {
            try {
              await api("unlink", {
                key: JSON.stringify([
                  "attached",
                  here(),
                  row.dataset.placementTargetKind,
                  row.dataset.placementTargetId,
                  row.dataset.placementKind,
                  row.dataset.placementId,
                ]),
              });
              row.remove();
              invalidate();
              card(readText("workbench.placement.link-removed"), readText("workbench.placement.only-entry-was-removed"), [], "done");
            } catch (error) {
              card(readText("workbench.placement.couldn-t-remove-link"), error, [], "error");
            }
          };
          actions.append(remove);
        })
        .catch((error) => {
          molisWorkRequest.show(state, error);
        });
    });
    // Versions the materials service fixed for a target: only whether the person can still read each is asked, never where it was.
    const fixed = [...container.querySelectorAll<HTMLElement>("[data-placement-snapshot]:not([data-placement-filled])")];
    if (!fixed.length) return;
    fixed.forEach((row) => {
      row.dataset.placementFilled = "1";
    });
    const versions = fixed.map((row) => (row.dataset.placementSnapshot ? { version_uuid: row.dataset.placementSnapshot } : null));
    void molisWorkRequest<{ items: { ref: unknown }[] }>(route("/api/materials/pinned"), {
      body: { versions: versions.filter(Boolean) },
      fallback: readText("workbench.placement.can-t-read-right-now-2"),
    })
      .then(({ items }) => {
        let at = 0;
        fixed.forEach((row, index) => {
          const found = versions[index] ? items[at++] : null,
            gone = !found || !found.ref;
          row.classList.toggle("is-gone", gone);
          row.querySelector<HTMLElement>("[data-placement-snapshot-state]")!.textContent = gone
            ? readText("workbench.placement.unreadable")
            : "";
        });
      })
      .catch((error) => {
        fixed.forEach((row) => molisWorkRequest.show(row.querySelector<HTMLElement>("[data-placement-snapshot-state]")!, error));
      });
  };
  document.addEventListener("click", (event) => {
    const add = (event.target as HTMLElement).closest && (event.target as HTMLElement).closest<HTMLElement>("[data-placement-input-add]");
    if (add && here() && add.dataset.placementTargetKind) {
      event.preventDefault();
      void addTargetInput(add.dataset.placementTargetId!, add.dataset.placementTargetKind);
    }
    // An input leaves its target, or a proposed one is accepted; the button carries the request and the words for a failure.
    const act =
      (event.target as HTMLElement).closest && (event.target as HTMLElement).closest<HTMLButtonElement>("[data-placement-input-post]");
    if (act && here()) {
      event.preventDefault();
      act.disabled = true;
      molisWorkRequest(route(act.dataset.placementInputPost!), {
        body: JSON.parse(act.dataset.placementInputBody!),
        fallback: readText("workbench.placement.couldn-t-do-that-right-now-try-again"),
      })
        .then(() => {
          const row = act.closest("article")!,
            done = act.dataset.placementInputDone;
          if (done) {
            row.querySelector<HTMLElement>("[data-placement-input-state]")!.textContent = done;
            (act.parentNode as HTMLElement).remove();
          } else row.remove();
        })
        .catch((error) => {
          act.disabled = false;
          card(act.dataset.placementInputFail!, error, [], "error");
        });
    }
  });
  const createAttached = async (station: string, kind: string, attachTo: { kind: string; id: string }) => {
    try {
      const result = await api<PlacementConvertResponse & { attached_key?: string }>("create", {
        station,
        project_id: here(),
        attach_to: attachTo,
        request_id: crypto.randomUUID(),
        title: readText("workbench.placement.untitled-kind", { kind }),
      });
      invalidate();
      let attached = null;
      if (result.attached_key) {
        const parts = JSON.parse(result.attached_key);
        attached = { kind: result.object.kind, id: result.object.id, title: result.title, targetKind: parts[2], targetId: parts[3] };
      }
      const went = placeOfObject(result.open ?? result.location, here());
      if (went) requestTransfer({ to: went });
      card(
        readText("workbench.placement.created-kind-title", { kind, title: result.title }),
        readText("workbench.placement.saved-place", { place: result.location.title }) +
          (attachTo ? " · " + readText("workbench.placement.linked-goal") : ""),
        result.open ? [{ label: readText("common.control.open"), primary: true, run: () => openObject(result.open!, result.title) }] : [],
        "done",
      );
      return attached;
    } catch (error) {
      card(readText("workbench.placement.couldn-t-create"), error, [], "error");
      return null;
    }
  };
  document.addEventListener("click", async (event) => {
    const button =
      (event.target as HTMLElement).closest && (event.target as HTMLElement).closest<HTMLButtonElement>("[data-placement-create]");
    if (!button || !here()) return;
    event.preventDefault();
    button.disabled = true;
    const station = button.dataset.placementCreate,
      attachTo =
        button.dataset.placementTargetKind && button.dataset.placementTargetId
          ? { kind: button.dataset.placementTargetKind, id: button.dataset.placementTargetId }
          : null;
    // What this kind is called is the title its plugin's view declares; the button carries it (goal-inputs-html.ts), worded with that plugin's words.
    const kind = (button.textContent || "").trim() || button.dataset.placementCreateTitle || "";
    try {
      const attached = await createAttached(station!, kind, attachTo!);
      const section = button.closest<HTMLElement>("[data-placement-linked-materials]");
      if (section && attached) {
        const row = node("article", undefined, "placement-linked-material");
        row.dataset.placementMaterial = "";
        row.dataset.placementKind = attached.kind;
        row.dataset.placementId = attached.id;
        row.dataset.placementTargetKind = attached.targetKind;
        row.dataset.placementTargetId = attached.targetId;
        const text = node("div");
        text.append(titled("strong", attached.title));
        const state = node("small", readText("workbench.placement.loading"));
        state.dataset.placementMaterialState = "";
        text.append(state);
        row.append(text, node("span", undefined, "placement-linked-material-actions"));
        let list = section.querySelector<HTMLElement>(".bound-list");
        if (!list) {
          list = node("div", undefined, "bound-list");
          section.querySelector<HTMLElement>(".empty-row")?.replaceWith(list);
        }
        list.prepend(row);
        paintMaterials();
      }
    } finally {
      button.disabled = false;
    }
  });

  /* ---- Project home: what from elsewhere is used here ---- */
  const paintRelated = async (attempt = 0) => {
    const box = document.querySelector<HTMLElement>("[data-placement-related]");
    if (!box || !here() || here() === personalProjectId) return;
    relatedAt = Date.now();
    let items: PlacementRelatedItem[] = [];
    try {
      items = (await api<{ items: PlacementRelatedItem[] }>("related?project_id=" + encodeURIComponent(here()!))).items || [];
    } catch {
      // The project may still be starting up; one later read settles it.
      if (attempt < 2)
        setTimeout(() => {
          void paintRelated(attempt + 1);
        }, 1500);
      return;
    }
    box.textContent = "";
    box.hidden = !items.length;
    if (!items.length) return;
    box.append(node("h3", readText("workbench.placement.linked-materials-used-project-still-stored-where-they")));
    for (const item of items) {
      const row = node("div", undefined, "placement-related-row" + (item.state === "ok" ? "" : " is-gone"));
      const text = node("div");
      text.append(titled("strong", item.title));
      const where = item.location ? item.location.title : "";
      const source =
        (item.plugin ? item.plugin.title + " · " : "") +
        (item.state === "ok"
          ? (where ? readText("workbench.placement.place", { place: where }) : "") +
            (item.location && item.location.kind === "personal" ? " · " + readText("workbench.placement.only-can-open") : "")
          : item.reason || readText("workbench.placement.can-t-read-right-now-2"));
      text.append(titled("small", source));
      const actions = node("span", undefined, "placement-related-actions");
      if (item.state === "ok" && item.open) {
        const open = ghost(readText("common.control.open"));
        open.dataset.placementOpen = item.object.id;
        open.onclick = () => openObject(item.open!, item.title);
        actions.append(open);
      } else {
        actions.append(
          node(
            "span",
            item.state === "missing"
              ? readText("workbench.placement.original-was-deleted")
              : readText("workbench.placement.can-t-read-right-now-2"),
            "mw-status mw-status--" + (item.state === "missing" ? "blocked" : "attention"),
          ),
        );
      }
      const remove = ghost(item.state === "ok" ? readText("workbench.placement.remove-link") : readText("workbench.placement.clean-up"));
      remove.onclick = async () => {
        try {
          await api("unlink", { key: item.key });
          row.remove();
          if (!box.querySelector<HTMLElement>(".placement-related-row")) box.hidden = true;
          card(
            item.state === "ok" ? readText("workbench.placement.link-removed") : readText("workbench.placement.link-cleaned-up"),
            readText("workbench.placement.only-link-record-was-removed-item-itself-unaffected"),
            [],
            "done",
          );
        } catch (error) {
          card(readText("workbench.placement.couldn-t-remove-link"), error, [], "error");
        }
      };
      actions.append(remove);
      row.append(text, actions);
      box.append(row);
    }
  };
  // Moving focus into a plugin frame blurs the window while the document still has focus.
  let leftWindow = false;
  window.addEventListener("blur", () => {
    leftWindow = !document.hasFocus();
  });
  window.addEventListener("focus", () => {
    if (!leftWindow) return;
    leftWindow = false;
    void paintRelated();
  });

  /* ---- Keep bars and labels current ---- */
  let queued = false;
  const repaint = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      document.querySelectorAll<HTMLElement>("[data-placement-slot]").forEach((slot) => {
        if (!slot.closest<HTMLElement>("[hidden]")) void paintBar(slot);
      });
      paintTargets();
      paintMaterials();
      // The stage changed under the cards (a toolbar shown once its record exists): keep their buttons off its controls.
      if (region.children.length) clearControls();
      // Read as the home comes into view or after invalidate, not on every repaint (W4-10).
      const home = document.querySelector<HTMLElement>('[data-work-surface="home"]'),
        shown = home && !home.hidden;
      if (shown && (!relatedShown || !relatedAt)) void paintRelated();
      relatedShown = shown;
    });
  };
  // One repaint per frame, whatever woke it: a plugin naming its object, a stage showing its detail (hidden, data-expanded), new slots.
  let repaintQueued = false;
  const scheduleRepaint = () => {
    if (repaintQueued) return;
    repaintQueued = true;
    requestAnimationFrame(() => {
      repaintQueued = false;
      repaint();
    });
  };
  const placementObserver = new MutationObserver((records) => {
    for (const record of records) {
      if (
        record.type === "attributes" ||
        [...record.addedNodes].some(
          (added) =>
            added.nodeType === 1 &&
            ((added as HTMLElement).matches?.(
              "[data-placement-slot],[data-placement-target],[data-placement-material],[data-placement-snapshot]",
            ) ||
              (added as HTMLElement).querySelector?.<HTMLElement>(
                "[data-placement-slot],[data-placement-target],[data-placement-material],[data-placement-snapshot]",
              )),
        )
      ) {
        scheduleRepaint();
        return;
      }
    }
  });
  const placementTargets = [
    document.querySelector("main") || document.querySelector<HTMLElement>("[data-tab-panes]"),
    document.getElementById("side-panel"),
    document.querySelector<HTMLElement>("[data-assistant-panel]"),
  ].filter(Boolean);
  for (const target of placementTargets.filter((node, i, list) => !list.some((other, j) => j !== i && other!.contains(node)))) {
    placementObserver.observe(target!, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-assistant-context", "data-plugin-page", "hidden", "data-expanded"],
    });
  }
  document.addEventListener("molis-work:place-changed", scheduleRepaint);
  // The workbench selects an item on a plugin's surface when a tab is applied; the plugin shows it a moment later.
  document.addEventListener(
    "molis-work:select-item",
    () => {
      scheduleRepaint();
      setTimeout(scheduleRepaint, 300);
    },
    true,
  );
  window.addEventListener("molis:assistant-effect", () => {
    invalidate();
    repaint();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      invalidate();
      repaint();
    }
  });
  repaint();
  return { describe, openObject, repaint, card, paintBar, paintTargets, paintMaterials, addTargetInput, createAttached };
};
