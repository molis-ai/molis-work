import {
  renderTextDirectory,
  type TextDirectoryGroup,
  type TextDirectoryRow,
} from "@molis-ai/molis-work-design-system/workspace-frame";
import { afterPress, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { directoryTools, ownerOf, type DirectoryGroup } from "./directory-tools.js";
import type { DirectoryListRow } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { readClientPluginDirectory, readClientPluginTitles } from "../../client-directory.js";
import { subscribeShellEvents } from "../shell-event-stream.js";
import type { DirectoryPublishing } from "../publishing/ports.js";
import type { Shell } from "./initialization.js";
import type { DirectoryListHost, DirectoryPlace, Records } from "./ports.js";

/** How many rows one plugin lists here before its own page is the better place for them; the rest is one line that opens it. */
const ROWS = 60;

function formatDirectoryRow(
  plugin: string,
  row: DirectoryListRow,
  current: boolean,
  publishing: DirectoryPublishing | null,
): TextDirectoryRow {
  const t = globalThis.t;
  const mark = row.state
    ? `<i class="mw-text-dir__state" data-state="${row.state === "waiting" ? "waiting" : "running"}" role="img" aria-label="${t.text(row.state === "waiting" ? "workbench.work-line.waiting-for-you" : "workbench.directory.under-way")}"></i>`
    : "";
  return {
    // A row's name is the owner's; one it left empty still reads as a row.
    label: row.title.trim() || t.text("workbench.index.untitled"),
    live: Boolean(row.state),
    current,
    mark,
    ...publishing?.row(row),
    attrs: {
      "data-directory-plugin": plugin,
      "data-directory-row": row.id,
      ...(row.view && !row.opens ? { "data-directory-view": row.view } : {}),
      ...(row.opens ? { "data-directory-opens": row.opens } : {}),
    },
  };
}

function buildDirectoryHtml(
  host: DirectoryListHost,
  known: Map<string, DirectoryGroup>,
  tools: ReturnType<typeof directoryTools>,
  publishing: DirectoryPublishing | null,
): string {
  const t = globalThis.t;
  const { home, personal, groups } = host.places(),
    front = host.front();
  const top: TextDirectoryRow[] = [home, ...personal].map((place) => ({
    label: place.name,
    icon: (place.icon ?? "package") as PluginIconName,
    current: front.plugin === place.surface && !front.item,
    attrs: { "data-directory-place": place.surface },
  }));
  const shown = groups.map(({ surface, name, icon }): TextDirectoryGroup => {
    const answer = known.get(surface), query = tools.queryFor(surface);
    const rows: TextDirectoryRow[] = [];
    if (answer?.unreadable || answer?.partial)
      rows.push({ label: t.text(answer.unreadable ? "workbench.directory.unreadable" : "workbench.directory.partial"),
        attrs: { "data-directory-retry": surface } });
    let total = answer?.more ?? 0;
    for (const section of answer?.sections ?? []) {
      const visible = section.rows.filter(row => !row.retained || query.input.opened === row.id);
      if (!visible.length) continue;
      if (section.title) rows.push({ label: section.title, as: "heading" });
      for (const row of visible) {
        if (!row.retained) total++;
        const current = front.plugin === surface && front.item === row.id && (!row.view || !front.view || row.view === front.view);
        rows.push(formatDirectoryRow(surface, row, current, publishing));
      }
    }
    // Old or incomplete rows remain readable but cannot establish the current count or an empty result.
    const current = answer?.requestKey === query.key && !answer.partial && !answer.unreadable;
    const controls = tools.controls(surface, current ? total : undefined);
    if (current && answer.more) rows.push({
      label: t.text("workbench.directory.more-n", { n: answer.more }),
      whole: true,
      attrs: { "data-directory-place": surface, "data-directory-more": "" },
    });
    if (current && !rows.length) rows.push({
      label: controls?.query?.trim() || controls?.selected.size
        ? t.text("workbench.directory.no-match") : t.text("workbench.directory.empty"), as: "note",
    });
    return { label: name, controls, icon: icon as PluginIconName, attrs: { "data-directory-place": surface }, rows };
  });
  return renderTextDirectory({
    label: t.text("workbench.directory.name"),
    top,
    groups: [...(publishing?.groups() ?? []), ...shown],
  });
}

function bindDirectoryInteractions(
  list: HTMLElement,
  host: DirectoryListHost,
  publishing: () => DirectoryPublishing | null,
  retry: (plugin: string) => void,
  openPage: (plugin: string) => boolean,
) {
  list.addEventListener("pointerdown", (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>("button");
    if (!button || button.disabled || button.hasAttribute("data-directory-more")) return;
    const { directoryPlace: place, directoryPlugin: plugin, directoryRow: id, directoryOpens } = button.dataset;
    if (place) host.drag?.(event, button, { plugin: place, title: button.title || button.textContent.trim() });
    else if (plugin && id)
      host.drag?.(event, button, {
        plugin,
        title: button.title,
        ...(directoryOpens === "collection" ? { view: id } : { itemId: id, view: button.dataset.directoryView }),
      });
  });
  const act = (event: MouseEvent) => {
    const target = (event.target as Element).closest<HTMLElement>("button");
    if (!target || target.closest("[data-dir-owner]")) return;
    const published = publishing()?.act(target);
    if (published === "goes") host.chosen();
    if (published) return;
    const { directoryPlace: place, directoryRow: id, directoryPlugin: plugin, directoryRetry } = target.dataset;
    if (directoryRetry) return retry(directoryRetry);
    const behind = event.metaKey || event.ctrlKey || event.button === 1;
    if (place) {
      if (event.altKey || !openPage(place)) host.openPlace(place, event.altKey);
    } else if (plugin && id) {
      event.preventDefault();
      host.openRow(
        plugin,
        { id, title: target.title, collection: target.dataset.directoryOpens === "collection", view: target.dataset.directoryView },
        event.altKey ? "beside" : behind ? "behind" : "here",
      );
      if (behind) return;
    }
    host.chosen();
  };
  list.addEventListener("click", act);
  list.addEventListener("auxclick", (event) => {
    if (event.button === 1) act(event);
  });
  list.addEventListener("keydown", (event) => {
    if ((event.target as Element).closest("[data-dir-owner]")) return;
    if (event.metaKey || event.ctrlKey || event.altKey || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
      return;
    const rows = [...list.querySelectorAll<HTMLElement>("button:not([disabled], [aria-pressed], [data-dir-owner] button)")],
      at = rows.indexOf(document.activeElement as HTMLElement);
    const to =
      event.key === "Home"
        ? rows[0]
        : event.key === "End"
          ? rows.at(-1)
          : rows[at + (event.key === "ArrowDown" ? 1 : -1)];
    event.preventDefault();
    to?.focus();
  });
}

/**
 * The directory's words (decisions 101, 104): the project's home and the person's own plugins, then one group for each plugin a page of
 * which is in front — every pane's, where the work is split. The rows are the plugin's answer to one read (`directory list`), drawn
 * here for all of them; nothing is read while the directory is closed.
 *
 * A row opens its object in the pane in use, or goes to where it is already open; ⌘ or the middle button opens it behind, ⌥
 * beside. A group's name lays that plugin's whole list on the sheet.
 */
export function mountDirectoryList(host: DirectoryListHost, publishing: () => DirectoryPublishing | null) {
  const list = document.querySelector<HTMLElement>("[data-directory-list]");
  if (!list) return null;
  const known = new Map<string, DirectoryGroup>();
  const pending = new Map<string, AbortController>();
  let drawn = "",
    asked = "",
    stale: ReturnType<typeof setTimeout> | undefined;

  // A row being pressed stays until its click has come: drawn again under it, the press would do nothing.
  const settled = afterPress((target) => list.contains(target));
  const draw = () => settled(paint);
  const paint = () => {
    if (tools.busy()) return;
    const html = buildDirectoryHtml(host, known, tools, publishing());
    if (html === drawn) return;
    const active = document.activeElement;
    const at = active instanceof HTMLElement && list.contains(active) ? active : null;
    const back =
      at &&
      [...Object.entries(at.dataset)]
        .map(
          ([key, value]) =>
            `[data-${key.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase())}="${CSS.escape(value!)}"]`,
        )
        .join("");
    const scope = ownerOf(at);
    const input = at?.matches("[data-dir-query]") ? at as HTMLInputElement : null;
    const range = input && [input.selectionStart, input.selectionEnd, input.selectionDirection ?? undefined] as const;
    const scroll = list.scrollTop;
    // Where it floats over the page its lines come clear one after another, in this order (workbench-frame.ts); a redraw while
    // it floats (the rows' read answering) stands still instead of playing that again, while the synchronous draw on opening keeps the stagger.
    const opening = "directoryOpening" in list.dataset;
    list.toggleAttribute(
      "data-redrawn",
      !opening && Boolean(drawn) && Boolean(list.closest('[data-directory="over"]')),
    );
    list.innerHTML = drawn = html;
    list
      .querySelectorAll<HTMLElement>(":is(button,p,a)")
      .forEach((line, at) => line.style.setProperty("--n", String(at)));
    list.scrollTop = scroll;
    if (back) {
      const node = tools.find(scope, back);
      node?.focus({ preventScroll: true });
      if (node && range) (node as HTMLInputElement).setSelectionRange(...range);
    }
  };
  const cancel = () => {
    for (const request of pending.values()) request.abort();
    pending.clear();
  };
  const read = async (requested: readonly string[]): Promise<boolean> => {
    const plugins = requested.filter(tools.canRead);
    if (!plugins.length || !host.open()) return false;
    const request = new AbortController();
    for (const plugin of plugins) {
      const previous = pending.get(plugin);
      pending.set(plugin, request);
      if (previous && ![...pending.values()].includes(previous)) previous.abort();
    }
    const queries = plugins.map(tools.queryFor);
    let replies: DirectoryGroup[] | undefined;
    try {
      const { groups } = await molisWorkRequest<{ groups: DirectoryGroup[] }>(host.route("/api/directory/list"), {
        body: { plugins, limit: ROWS, queries: queries.map(query => query.input) }, signal: request.signal,
      });
      replies = groups;
    } catch {
      if (request.signal.aborted) return false;
      // Keep previous rows only for a transport error on the very same query.
    }
    let applied = false;
    for (const { key: requestKey, input } of queries) {
      const { plugin } = input;
      // A new read of just one group leaves the other answers in an earlier batch usable.
      if (pending.get(plugin) !== request) continue;
      pending.delete(plugin);
      const current = tools.queryFor(plugin);
      if (requestKey !== current.key) continue;
      if (input.opened !== current.input.opened) { void read([plugin]); continue; }
      const answer = replies?.find(group => group.plugin === plugin);
      const prior = known.get(plugin);
      if (!replies || answer?.unreadable) {
        const kept = !replies && prior?.requestKey === requestKey ? prior : { plugin, tools: prior?.tools };
        known.set(plugin, { ...kept, unreadable: true });
      } else if (!answer) {
        known.delete(plugin);
        tools.forget(plugin);
      } else {
        known.set(plugin, { ...answer, requestKey });
        if (tools.reconcile(plugin, answer.tools)) void read([plugin]);
        else applied = true;
      }
    }
    if (host.open()) draw();
    return applied && host.open();
  };
  const readGroup = (plugin: string) =>
    host.places().groups.some(place => place.surface === plugin) ? read([plugin]) : Promise.resolve(false);
  const tools = directoryTools(list, host, plugin => known.get(plugin), draw, readGroup);
  /** What is in front, or whether the list shows, may have changed: what is known stands at once and is read again. */
  const refresh = (again = false) => {
    const left = tools.releaseDeparted();
    if (!host.open()) return;
    if (again) publishing()?.shown();
    const plugins = host.places().groups.map((place) => place.surface),
      key = plugins.join(" ");
    draw();
    if (!again && key === asked) {
      if (left && plugins.includes(left)) void read([left]);
      return;
    }
    asked = key;
    cancel();
    void read(plugins);
  };

  bindDirectoryInteractions(list, host, publishing, readGroup, plugin => {
    const page = known.get(plugin)?.tools?.page;
    if (!page) return false;
    const { search, filters } = tools.queryFor(plugin).input;
    host.openGroupView(plugin, page, undefined, { search, filters });
    return true;
  });
  const invalidateClosed = (plugin?: string) => {
    clearTimeout(stale);
    cancel();
    asked = "";
    if (plugin) known.delete(plugin);
    else known.clear();
  };
  // Something was written, here or by an agent: what shows is read again once things are quiet.
  const changed = () => {
    if (!host.open()) return;
    clearTimeout(stale);
    stale = setTimeout(() => refresh(true), 400);
  };
  subscribeShellEvents({
    frame(frame) {
      if (frame.kind === "reset") {
        if (!host.open()) invalidateClosed();
        else changed();
      } else if (frame.kind === "invalidate") {
        if (!host.open()) {
          if (asked.split(" ").includes(frame.plugin_uuid) || known.has(frame.plugin_uuid))
            invalidateClosed(frame.plugin_uuid);
        } else if (asked.split(" ").includes(frame.plugin_uuid)) {
          changed();
        }
      }
    },
  });
  // A read scope or filing changed. Clear that owner's cached titles even when the directory is closed.
  document.addEventListener("molis-work:directory-invalidated", event => {
    const surface = (event as CustomEvent<{surface: string}>).detail?.surface;
    if (!surface) return;
    invalidateClosed(surface);
    tools.forget(surface);
    drawn = "";
    list.querySelectorAll<HTMLElement>(`[data-directory-plugin="${CSS.escape(surface)}"]`).forEach(row => row.remove());
    refresh();
  });
  document.addEventListener("molis-work:place-changed", () => refresh());
  document.addEventListener("molis-work:plugins-changed", () => {
    if (!host.open()) invalidateClosed();
    else refresh(true);
  });
  return { refresh, draw: () => void (host.open() && draw()) };
}

/** The directory on this page: what is in front and where a row leads are the workspace's, names and marks the Host's directory's. */
export const mountDirectory = (
  page: Pick<Shell, "route" | "treePane" | "workspace" | "tabWorkspace" | "navigation" | "immersiveNavigation">,
  publishing: () => DirectoryPublishing | null,
) => {
  const entries = () => readClientPluginDirectory(document);
  const place = (surface: string): DirectoryPlace => {
    const entry = entries().find((one) => one.id === surface);
    return { surface, name: readClientPluginTitles(document)[surface] ?? surface, icon: entry?.icon };
  };
  // The person's own plugins of this space, by the group their view declares, in the plugin panel's order.
  const personal = () =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[data-plugin-tile][data-rail-group="personal"]:not(.is-available) [data-work-surface-open]',
      ),
    ].map((tile) => place(tile.dataset.workSurfaceOpen!));
  return mountDirectoryList(
    {
      route: page.route,
      open: () => page.workspace.dataset.directory !== "closed" && page.treePane.dataset.desktopDirectory === "root",
      places: () => ({
        home: { surface: "home", name: page.tabWorkspace?.homeName() ?? "", icon: "home" },
        personal: personal(),
        groups: (page.tabWorkspace?.shownPlugins() ?? []).filter((surface) => surface !== "home").map(place),
      }),
      front: () => page.tabWorkspace?.front() ?? { plugin: null, item: null },
      drag: (event, node, entry) => page.tabWorkspace?.dragFromDirectory?.(event, node, entry),
      openPlace: (surface, beside) =>
        beside ? page.tabWorkspace?.openBeside(surface) : page.navigation.openSurfaceEntry(surface),
      openGroupView: (plugin, view, panel, directory) => page.tabWorkspace?.openPlugin(plugin, view, panel, undefined, directory),
      openRow(plugin, row, how) {
        const workspace = page.tabWorkspace;
        if (!workspace) return;
        if (row.collection) workspace.openPlugin(plugin, row.id);
        else if (how === "beside") workspace.openBeside(plugin, row.id, row.title, row.view);
        else if (how === "behind") workspace.openBehind?.(plugin, row.id, row.title, undefined, row.view);
        else workspace.openItem(plugin, row.id, row.title, row.view);
      },
      chosen: () => page.immersiveNavigation?.hideDirectory(),
    },
    publishing,
  );
};

type Subject = { kind: string; id: string };
interface Offer {
  title: string;
  source: unknown;
  offer_id: string;
  action: unknown;
  input: unknown;
  recommendation_key: string;
  availability: { available: boolean; reason: string };
}
interface OfferState {
  recorded?: string;
  key: string;
  subject: Subject;
  requestId: string;
  pending: Omit<Offer, "availability"> | null;
  offers: Offer[];
  issues: string[];
  loading: boolean;
  busy: boolean;
  reloadRequested: boolean;
  loadedAt: number;
  error: unknown;
  result: { title: string; result: unknown } | null;
  confirming: Offer | null;
}

type HomeOfferHost = Parameters<Parameters<typeof import("../project-home.js").mountHome>[0]["offers"]>[0] & {
  records?: Records;
  confirm?: (message: string) => Promise<boolean>;
};

function orderOfferValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(orderOfferValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, orderOfferValue((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

const offerIdentity = (offer: Omit<Offer, "availability">) =>
  JSON.stringify(orderOfferValue([offer.source, offer.offer_id, offer.action, offer.input]));

function renderHomeOffersMarkup(state: OfferState, offers: { offer: Offer; index: number }[], hint: string): string {
  const esc = escapeHtml;
  const t = globalThis.t;
  return (
    '<div class="home-offers-controls">' +
    offers
      .map(
        ({ offer, index }) =>
          '<button type="button" class="mw-btn mw-btn--secondary" data-home-offer="' +
          index +
          '"' +
          (state.busy || state.loading || state.pending || !offer.availability.available ? " disabled" : "") +
          ">" +
          esc(offer.title) +
          "</button>",
      )
      .join("") +
    "</div>" +
    (state.confirming
      ? '<div class="home-offers-controls"><strong>' +
        esc(state.confirming.title) +
        '</strong><button type="button" class="mw-btn mw-btn--ghost" data-home-offer-cancel>' +
        t.text("common.control.cancel") +
        '</button><button type="button" class="mw-btn mw-btn--primary" data-home-offer-confirm>' +
        t.text("workbench.home-offers.confirm") +
        "</button></div>"
      : "") +
    (state.loading ? '<p role="status">' + t.text("workbench.home-offers.finding-available-actions") + "</p>" : "") +
    (state.busy ? '<p role="status">' + t.text("workbench.home-offers.running-please-wait") + "</p>" : "") +
    (!state.busy && state.pending
      ? '<p role="status">' + t.text("workbench.home-offers.result-isn-t-confirmed-yet-open-item-check") + "</p>"
      : "") +
    [
      ...state.issues,
      ...state.offers
        .filter((o) => !o.availability.available)
        .map((o) => t.text("common.punctuation.label-value", { label: o.title, value: o.availability.reason })),
    ]
      .map((message) => '<p class="home-offers-note">' + esc(message) + "</p>")
      .join("") +
    (state.error ? '<p role="alert">' + esc(typeof state.error === "string" ? state.error : "") + "</p>" : "") +
    (state.result
      ? '<details class="home-offers-result"><summary>' +
        esc(state.result.title) +
        " · " +
        t.text("workbench.home-offers.view-result") +
        "</summary><pre>" +
        esc(JSON.stringify(state.result.result, null, 2)) +
        "</pre></details>"
      : "") +
    (!state.busy && (state.error || state.pending || state.issues.length)
      ? '<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-home-offers-reload>' +
        t.text("workbench.home-offers.reload-item") +
        "</button>"
      : "") +
    hint
  );
}

function paintHomeOffers(
  host: HomeOfferHost,
  state: OfferState,
  rendered: WeakMap<HTMLElement, { html: string; key: string }>,
) {
  const node = host.root.querySelector<HTMLElement>("[data-home-offers]");
  if (!node) return;
  const recommended = (host.current() as { suggested_behavior_ids?: string[] } | null)?.suggested_behavior_ids || [];
  // R-65: without an automatic judgment result the panel says what automatic judgment can see; a result shows itself by its offers.
  const hint =
    recommended.length || !state.offers.some((o) => o.recommendation_key)
      ? ""
      : '<p class="home-offers-note">' +
        globalThis.t.text("workbench.home-offers.automatic-judgment-only-considers-granted-actions") +
        "</p>";
  if (
    !state.offers.length &&
    !state.issues.length &&
    !state.loading &&
    !state.busy &&
    !state.pending &&
    !state.error &&
    !state.result
  ) {
    if (hint) {
      node.innerHTML = hint;
      rendered.set(node, { html: hint, key: state.key });
    } else {
      node.replaceChildren();
      rendered.delete(node);
    }
    return;
  }
  const offers = state.offers
    .map((offer, index) => ({ offer, index }))
    .sort(
      (a, b) =>
        Number(recommended.includes(b.offer.recommendation_key)) -
        Number(recommended.includes(a.offer.recommendation_key)),
    );
  const html = renderHomeOffersMarkup(state, offers, hint);
  if (rendered.get(node)?.html !== html || rendered.get(node)?.key !== state.key) {
    const keepResultOpen =
      rendered.get(node)?.key === state.key && node.querySelector<HTMLDetailsElement>(".home-offers-result")?.open;
    node.innerHTML = html;
    rendered.set(node, { html, key: state.key });
    // The offers as shown, in order, for the subject in view (ui.candidates); running one is the Host's action, the exit's record.
    const shownOffers = offers.map(({ offer }) => offer.offer_id || offer.recommendation_key || offer.title).join("\n");
    if (
      host.records &&
      offers.length &&
      !state.loading &&
      state.recorded !== shownOffers &&
      (state.recorded = shownOffers)
    )
      host.records.record({
        fact: "ui.candidates",
        stage: "presented",
        work: { work_ref: "ui:home-offers:" + state.requestId },
        subjects: [
          host.records.subject(state.subject.kind, state.subject.id),
          ...offers
            .slice(0, 15)
            .map(({ offer }) =>
              host.records!.subject("home_offer", offer.offer_id || offer.recommendation_key || offer.title),
            ),
        ],
        detail: { list: "home_offers", count: offers.length },
      });
    if (keepResultOpen && node.querySelector<HTMLDetailsElement>(".home-offers-result"))
      node.querySelector<HTMLDetailsElement>(".home-offers-result")!.open = true;
  }
  if (state.error && typeof state.error !== "string")
    molisWorkRequest.show(
      node.querySelector<HTMLElement>("[role=alert]")!,
      state.error,
      stepOf(state.error) === "check_result"
        ? globalThis.t.text("workbench.home-offers.connection-dropped-before-result-arrived-check-item-s")
        : globalThis.t.text("common.request-client.can-t-do-that-right-now-try-again"),
    );
}

async function executeHomeOffer(
  host: HomeOfferHost,
  state: OfferState,
  offer: Offer,
  ops: {
    persist: (state: OfferState) => void;
    render: () => void;
    currentState: () => OfferState | null;
    load: (state: OfferState) => Promise<void>;
  },
) {
  state.confirming = null;
  const { availability: _availability, ...requestOffer } = offer;
  state.pending = requestOffer;
  state.busy = true;
  state.error = "";
  state.result = null;
  ops.persist(state);
  ops.render();
  let succeeded = false;
  try {
    state.result = (await host.api("/api/home/actions/execute", "POST", {
      subject: state.subject,
      request_id: state.requestId,
      offer: requestOffer,
    })) as OfferState["result"];
    state.pending = null;
    ops.persist(state);
    state.requestId = crypto.randomUUID();
    state.offers = [];
    state.busy = false;
    state.loading = true;
    succeeded = true;
    ops.render();
    await host.refresh();
  } catch (error) {
    const failure = error as { status: number; code: string } | null;
    if (failure?.status! >= 400 && failure!.status < 500) {
      state.pending = null;
      ops.persist(state);
      state.requestId = crypto.randomUUID();
    }
    state.error = error;
  } finally {
    state.busy = false;
    state.loading = false;
    if (ops.currentState() === state) ops.render();
  }
  if (succeeded) await ops.load(state);
}

export const createHomeOffers = (host: HomeOfferHost) => {
  const { root, current, projectKey, api, refresh, confirm } = host;
  const states = new Map<string, OfferState>();
  const rendered = new WeakMap<HTMLElement, { html: string; key: string }>();
  const keyOf = (subject: Subject) => JSON.stringify([projectKey, subject.kind, subject.id]);
  const currentState = () => {
    const event = current();
    if (!event?.subject) return null;
    const key = keyOf(event.subject);
    if (!states.has(key)) {
      let pending = null;
      try {
        pending = JSON.parse(sessionStorage.getItem("molis.home-action:" + key) || "null");
      } catch {
        /* Ignore unavailable or corrupt home-action draft. */
      }
      states.set(key, {
        key,
        subject: event.subject,
        requestId: pending?.request_id || crypto.randomUUID(),
        pending: pending?.offer || null,
        offers: [],
        issues: [],
        loading: false,
        busy: false,
        reloadRequested: false,
        loadedAt: 0,
        error: "",
        result: null,
        confirming: null,
      });
    }
    return states.get(key)!;
  };
  const persist = (state: OfferState) => {
    try {
      const key = "molis.home-action:" + state.key;
      if (state.pending)
        sessionStorage.setItem(key, JSON.stringify({ request_id: state.requestId, offer: state.pending }));
      else sessionStorage.removeItem(key);
    } catch {
      state.error = globalThis.t.text("workbench.home-offers.page-couldn-t-save-request-state-don-t");
    }
  };
  const render = () => {
    const state = currentState();
    if (state) paintHomeOffers(host, state, rendered);
  };
  const load = async (state: OfferState): Promise<void> => {
    if (state.loading || state.busy) return;
    state.reloadRequested = false;
    state.loading = true;
    state.error = "";
    render();
    try {
      const result = (await api("/api/home/actions/prepare", "POST", {
        subject: state.subject,
        request_id: state.requestId,
      })) as {
        offers: Offer[];
        issues: string[];
        sources: unknown[];
      };
      state.offers = result.offers;
      state.issues = result.issues;
      if (
        state.pending &&
        result.sources.some(
          (source) =>
            JSON.stringify(orderOfferValue(source)) === JSON.stringify(orderOfferValue(state.pending!.source)),
        ) &&
        !state.offers.some((offer) => offerIdentity(offer) === offerIdentity(state.pending!))
      ) {
        state.pending = null;
        persist(state);
      }
    } catch (error) {
      state.offers = [];
      state.error = error;
    } finally {
      state.loading = false;
      state.loadedAt = Date.now();
      if (currentState() === state) render();
    }
    if (state.reloadRequested && !state.busy) await load(state);
  };
  root.addEventListener("click", async (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>(
      "[data-home-offer], [data-home-offers-reload], [data-home-offer-confirm], [data-home-offer-cancel]",
    );
    if (!button || (confirm && !event.isTrusted)) return;
    const state = currentState();
    if (!state || state.busy || state.loading) return;
    if (button.hasAttribute("data-home-offers-reload")) {
      await refresh();
      await load(state);
      return;
    }
    if (button.hasAttribute("data-home-offer-cancel")) {
      state.confirming = null;
      render();
      root.querySelector<HTMLElement>("[data-home-offer]:not([disabled])")?.focus();
      return;
    }
    const accepted = button.hasAttribute("data-home-offer-confirm");
    const offer = accepted ? state.confirming : state.offers[Number(button.dataset.homeOffer)];
    if (!offer?.availability.available || state.pending) return;
    if (confirm && !accepted) {
      state.confirming = offer;
      render();
      root.querySelector<HTMLElement>("[data-home-offer-cancel]")?.focus();
      return;
    }
    await executeHomeOffer(host, state, offer, { persist, render, currentState, load });
  });
  return {
    clear() {
      const state = currentState();
      if (state) states.delete(state.key);
      root.querySelector<HTMLElement>("[data-home-offers]")?.replaceChildren();
    },
    refresh() {
      const state = currentState();
      if (!state) return;
      state.reloadRequested = true;
      if (!state.loading && !state.busy) void load(state);
    },
    render() {
      const state = currentState();
      if (!state) return;
      render();
      if (!state.loadedAt || Date.now() - state.loadedAt > 30000) void load(state);
    },
  };
};
