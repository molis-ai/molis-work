import type { PushPublished, PushReference } from "@molis-ai/molis-work-contracts/platform/push-publication";
import type { PlacementOpen } from "@molis-ai/molis-work-contracts/services/placement";
import { icon, renderSpinner } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ShellUi } from "../shell/ports.js";
import {
  createToPublish,
  latestRead,
  loadPublishing,
  onPublishingChanged,
  publishingRequest,
  sameSubject,
  type DirectoryPublishing,
  type PublishSubject,
  type PublishingHost,
  type ToPublishItem,
} from "./ports.js";

/** What a publishing under way, or its result still on show, tells the circle. */
export interface PublishingFlow {
  readonly state: "choosing" | "sending" | "sent" | "unknown";
  /** How many did not arrive. */
  readonly missing: number;
}
export interface PersonalPublishing {
  readonly directory: DirectoryPublishing;
  /** Beside an open object's place, in the header its plugin leaves the platform: where it went, and putting it aside to publish. */
  mark(slot: HTMLElement, item: ToPublishItem | null): void;
  /** Puts it aside and opens the window; null when the personal space does not publish its kind. */
  publish(item: ToPublishItem): (() => void) | null;
  /** The same from an open page's own menu, for an object whose plugin leaves no header of its own; null for what is not published. */
  offer(plugin: string, id: string, title: string): { readonly put: boolean; toggle(): void } | null;
  /** Where each version of it went, from the words that say how many projects have it. */
  openSent(anchor: HTMLElement, item: ToPublishItem): void;
  published(): readonly PushPublished[] | null;
}

const MENU = "publish";
/** The owner name of a reference's page among the tabs (`[data-system-view-owner]`, drawn by the server in a project). */
const PAGES = "reference";

function part(name: "put" | "sent", label: string, glyph: "plus" | "check" | "upload"): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "placement-mark";
  button.dataset.placementPart = name;
  button.innerHTML = `${icon(glyph)}<span></span>`;
  button.querySelector("span")!.textContent = button.ariaLabel = label;
  return button;
}

function circleLabel(state: PublishingFlow["state"], waiting: number, missing: number): string {
  const t = globalThis.t;
  if (state === "sending") return t.text("workbench.publishing.sending");
  if (state === "unknown") return t.text("workbench.publishing.no-answer");
  if (state === "sent") return missing ? t.text("workbench.publishing.missing-n", { n: missing }) : t.text("workbench.publishing.sent-all");
  if (waiting && missing) return t.text("workbench.publishing.waiting-and-unfinished", { n: waiting, unfinished: missing });
  return missing ? t.text("workbench.publishing.unfinished-n", { n: missing }) : t.text("workbench.publishing.waiting-n", { n: waiting });
}

function drawPublishedHome(
  home: HTMLElement | null,
  sent: readonly PushPublished[] | null,
  unread: boolean,
  goneTo: (subject: PublishSubject) => number,
  sentPart: (item: ToPublishItem) => HTMLButtonElement,
  onRetry: () => void,
  openObject: PublishingHost["openObject"],
): void {
  const t = globalThis.t;
  const out = (sent ?? []).flatMap(({ subject, latest, projects }) => (subject && projects.length ? [{ kind: subject.kind, id: subject.id, title: latest.version.snapshot.title }] : []));
  const says = JSON.stringify([out.map((item) => [item, goneTo(item)]), unread]);
  if (!home || home.dataset.says === says) return;
  home.dataset.says = says;
  home.hidden = !out.length && !unread;
  home.innerHTML = home.hidden ? "" : `<h3>${t("workbench.publishing.published")}</h3>${unread ? `<button type="button" class="home-published__name" role="alert">${t("workbench.publishing.could-not-read")}</button>` : ""}`;
  if (unread) home.querySelector("button")!.onclick = onRetry;
  for (const item of out) {
    const row = document.createElement("div"), name = document.createElement("button");
    row.className = "placement-related-row";
    name.type = "button";
    name.className = "home-published__name";
    name.textContent = name.title = item.title;
    name.onclick = () => void openObject({ kind: item.kind, id: item.id });
    row.append(name, sentPart(item));
    home.append(row);
  }
}

/**
 * Publishing from the personal space (decision 105): an object is put aside where it is seen, in the directory or on its own page, and
 * only then is there one more circle beside the input, with how many wait. Choosing the projects, sending and what came of it are all in
 * the panel that rises from it.
 */
export function mountPersonalPublishing(host: PublishingHost): PersonalPublishing | null {
  const circle = document.querySelector<HTMLButtonElement>(`[data-bar-menu="${MENU}"]`);
  const panel = document.querySelector<HTMLElement>(`[data-bar-panel="${MENU}"]`);
  if (!circle || !panel) return null;
  const t = globalThis.t, ask = publishingRequest(host.route);
  const home = document.querySelector<HTMLElement>("[data-home-published]");
  let sent: readonly PushPublished[] | null = null, unread = false, flow: PublishingFlow = { state: "choosing", missing: 0 };
  let open = false, view: ReturnType<typeof load> | null = null;
  const marks = new Map<HTMLElement, ToPublishItem>();

  const toPublish = createToPublish(() => redraw());
  const goneTo = (subject: PublishSubject) => sent?.find((one) => one.subject && sameSubject(one.subject, subject))?.projects.length ?? 0;
  const unfinished = () => sent?.filter((one) => one.unfinished && one.subject).length ?? 0;

  const drawCircle = () => {
    const { state } = flow, waiting = toPublish.items().length, missing = state === "choosing" ? unfinished() : flow.missing;
    circle.hidden = state === "choosing" && !waiting && !missing;
    circle.innerHTML = state === "sending" ? renderSpinner() : icon(state === "sent" && !missing ? "check" : "upload");
    circle.ariaLabel = circle.title = circleLabel(state, waiting, missing);
    const badge = state === "sending" ? "" : state === "unknown" ? "?" : state === "choosing" && waiting ? String(waiting) : missing ? String(missing) : "";
    if (badge) circle.dataset.badge = badge; else delete circle.dataset.badge;
    if (missing || state === "unknown") circle.dataset.badgeTone = "wait"; else delete circle.dataset.badgeTone;
    if (circle.hidden && host.menus.isOpen(MENU)) host.menus.close();
  };
  const openSent = (anchor: HTMLElement, item: ToPublishItem) =>
    void loadPublishing().then(
      (client) => client.openSent(anchor, item, { ask, changed: read, showToast: host.showToast }),
      () => host.showToast(t.text("workbench.publishing.could-not-open"), true),
    );
  const sentPart = (item: ToPublishItem) => {
    const where = part("sent", t.text("workbench.publishing.in-projects", { n: goneTo(item) }), "upload");
    where.ariaHasPopup = "dialog";
    where.onclick = () => openSent(where, item);
    return where;
  };
  const drawMark = (slot: HTMLElement, item: ToPublishItem) => {
    const says = [goneTo(item), toPublish.has(item), item.kind, item.id, item.title].join(" ");
    if (slot.querySelector<HTMLElement>('[data-placement-part="put"]')?.dataset.says === says) return;
    const held = (slot.contains(document.activeElement) && (document.activeElement as HTMLElement).dataset.placementPart) || "";
    slot.querySelectorAll("[data-placement-part]").forEach((p) => p.remove());
    const went = goneTo(item), put = toPublish.has(item);
    if (went) slot.append(sentPart(item));
    const add = part("put", t.text(put ? "workbench.publishing.is-put" : "workbench.publishing.put"), put ? "check" : "plus");
    add.ariaPressed = String(put); add.dataset.says = says; add.onclick = () => toggle(item);
    slot.append(add);
    if (held) slot.querySelector<HTMLElement>(`[data-placement-part="${held}"]`)?.focus({ preventScroll: true });
  };
  const redraw = () => {
    drawCircle();
    drawPublishedHome(home, sent, unread, goneTo, sentPart, () => void read(), host.openObject);
    for (const [slot, item] of marks) if (slot.isConnected) drawMark(slot, item); else marks.delete(slot);
    void (open && window_()?.then((v) => v.draw()));
    host.changed();
  };
  const toggle = (item: ToPublishItem) => {
    if (flow.state === "sending") return host.showToast(t.text("workbench.publishing.wait-until-sent"));
    if (toPublish.has(item)) toPublish.take(item); else toPublish.put(item);
  };
  const sentReads = latestRead();
  const read = async () => {
    const { signal, isCurrent } = sentReads.begin();
    try {
      const next = (await ask<{ published: PushPublished[] }>("published", {}, { signal, look: true })).published;
      if (!isCurrent()) return;
      sent = next; unread = false;
    } catch {
      if (!isCurrent()) return;
      unread = true; // Putting aside and publishing do not wait for it.
    }
    redraw();
  };
  const load = async () => (await loadPublishing()).mountPublishWindow(panel, {
    ask, toPublish, sent: () => sent, flow(next) { flow = next; drawCircle(); },
    isOpen: () => open, reopen: () => host.menus.open(MENU), close: () => host.menus.close(true),
    route: host.route, kinds: host.kinds, openObject: host.openObject, changed: read, showToast: host.showToast,
  });
  const window_ = () => (view ??= load().catch((error) => ((view = null), Promise.reject(error))));
  host.menus.on(MENU, {
    opened() {
      open = true;
      window_().then((shown) => open && shown.opened(), () => { panel.innerHTML = `<p class="publish-note" role="alert">${t("workbench.publishing.could-not-open")}</p>`; });
    },
    closed() { open = false; void view?.then((shown) => shown.closed()); },
  });
  onPublishingChanged(() => void read());
  if (toPublish.items().length) drawCircle();
  setTimeout(() => void read(), 800);

  return {
    published: () => sent,
    openSent,
    publish: (item) => host.kinds().includes(item.kind) ? () => { if (!toPublish.has(item)) toggle(item); host.menus.open(MENU); } : null,
    offer(plugin, id, title) {
      const [kind, ...others] = host.kinds(plugin);
      if (!kind || others.length) return null;
      const item = { kind, id, title };
      return { put: toPublish.has(item), toggle: () => toggle(item) };
    },
    mark(slot, item) {
      marks.delete(slot);
      if (!item || !host.kinds().includes(item.kind)) return;
      marks.set(slot, item); drawMark(slot, item);
    },
    directory: {
      groups: () => [],
      row(row) {
        if (!row.kind || !host.kinds().includes(row.kind)) return {};
        const item = { kind: row.kind, id: row.id, title: row.title }, put = toPublish.has(item), went = goneTo(item);
        return {
          ...(went ? { note: t.text("workbench.publishing.in-projects", { n: went }) } : {}),
          key: {
            icon: put ? "check" : "plus", pressed: put,
            label: t.text(put ? "workbench.publishing.take-named" : "workbench.publishing.put-named", { title: row.title }),
            attrs: { "data-directory-put": JSON.stringify(item), "data-bar-keeps": MENU },
          },
        };
      },
      act(target) {
        const put = target.dataset.directoryPut;
        if (!put) return null;
        toggle(JSON.parse(put) as ToPublishItem);
        return "stays"; // For the next one.
      },
      shown: () => undefined,
    },
  };
}

export const openReference = (id: string, title: string) =>
  void document.dispatchEvent(new CustomEvent("molis-work:system-view-open", { detail: { owner: PAGES, id, title } }));

/**
 * What the person published to this project (decision 105): its own group in the directory whatever plugin is in front, and a dot on the
 * directory's switch while a newer version waits to be looked at. A project with nothing published to it has no group; one that could not
 * be read says so.
 */
export function mountProjectReferences(
  host: Pick<PublishingHost, "route" | "changed" | "showToast"> & {
    readonly projectId: string;
    readonly renderFilePreview: ShellUi["renderFilePreview"];
    openCopy(open: PlacementOpen, title: string): void;
  },
): DirectoryPublishing | null {
  if (!document.querySelector(`[data-system-view-owner="${PAGES}"]`)) return null;
  const t = globalThis.t, ask = publishingRequest(host.route);
  const toggle = document.querySelector<HTMLElement>("[data-directory-toggle]");
  type ReferencePages = ReturnType<Awaited<ReturnType<typeof loadPublishing>>["mountReferencePages"]>;
  let references: readonly PushReference[] | null = null, unreadable = false, front = "";
  let pages: ReferencePages | null = null, mounting: Promise<ReferencePages> | null = null;

  const referenceReads = latestRead();
  const read = async () => {
    const { signal, isCurrent } = referenceReads.begin();
    try {
      const next = await ask<{ references: PushReference[] }>("references", { project_id: host.projectId }, { signal, look: true });
      if (!isCurrent()) return;
      references = next.references; unreadable = false;
    } catch {
      if (!isCurrent()) return;
      unreadable = true;
    }
    toggle?.toggleAttribute("data-news", references?.some(({ state }) => state === "newer_available") ?? false);
    document.querySelector("[data-workspace]")?.toggleAttribute("data-has-references", Boolean(references?.length));
    host.changed();
  };
  const open = (reference: PushReference) => openReference(reference.reference_id, reference.version.snapshot.title);
  const currentTabs = () => [...document.querySelectorAll<HTMLElement>(`[data-system-owner="${PAGES}"]`)].map((root) => ({ id: root.dataset.systemItem!, root }));
  const mount = () => (mounting ??= loadPublishing().then((client) => {
    pages = client.mountReferencePages({ ask, projectId: host.projectId, renderFilePreview: host.renderFilePreview, showToast: host.showToast, openCopy: host.openCopy, open, changed: () => void read() });
    return pages;
  }).catch((error) => { mounting = null; throw error; }));
  const show = async () => {
    let mounted = pages;
    if (!mounted) {
      if (!mounting && !currentTabs().length) return;
      try { mounted = await mount(); }
      catch { for (const { root } of currentTabs()) root.innerHTML = `<p class="publish-failed" role="alert">${t("workbench.publishing.could-not-open")}</p>`; return; }
    }
    mounted.sync(currentTabs());
  };

  document.addEventListener("molis-work:system-view-changed", (event) => {
    const { active } = (event as CustomEvent<{ active: { owner: string; id: string } | null }>).detail;
    front = active?.owner === PAGES ? active.id : "";
    host.changed();
    void show();
  });
  void show();
  onPublishingChanged(() => { void read(); pages?.read(); });
  setTimeout(() => void read(), 800);

  return {
    groups: () => references?.length || unreadable ? [{
      label: t.text("workbench.publishing.from-personal"), icon: "home", attrs: { "data-directory-references": "" },
      rows: [
        ...(unreadable ? [{ label: t.text("workbench.directory.unreadable"), attrs: { "data-directory-references-retry": "" } }] : []),
        ...[...(references ?? [])].sort((one, other) => Number(other.state === "newer_available") - Number(one.state === "newer_available"))
          .map(({ reference_id, state, version }) => ({
            label: version.snapshot.title.trim() || t.text("workbench.index.untitled"), current: reference_id === front,
            ...(state === "current" ? {} : { note: t.text(state === "withdrawn" ? "workbench.publishing.withdrawn" : "workbench.publishing.newer-short"), news: state === "newer_available" }),
            attrs: { "data-directory-reference": reference_id },
          })),
      ],
    }] : [],
    row: () => ({}),
    act(target) {
      const { directoryReference: id } = target.dataset;
      if (target.hasAttribute("data-directory-references-retry")) { void read(); return "stays"; }
      if (!id && !target.hasAttribute("data-directory-references")) return null;
      const reference = id ? references?.find((one) => one.reference_id === id) : references?.[0];
      if (reference) open(reference);
      return "goes";
    },
    shown: () => void read(),
  };
}
