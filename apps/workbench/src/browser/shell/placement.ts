import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type {
  PlacedObject,
  PlacementConvertResponse,
  PlacementConvertTarget,
  PlacementDescription,
  PlacementOpen,
  PlacementSpaceView,
} from "@molis-ai/molis-work-contracts/services/placement";
import type { ClientDirectoryEntry } from "../../plugin-directory.js";
import { platformSearchRows } from "../../client-directory.js";
import {
  addTargetInput,
  bindToTarget,
  chooseConversion,
  domNode,
  keepPersonally,
  moveOrCopy,
  namedVerb,
  titledNode,
  useInProject,
  type PlacementCtx,
  type PlacementFollowUp,
} from "./placement-dialogs.js";
import {
  createPlacementCards,
  createPlacementPanel,
  paintPlacementMaterials,
  paintPlacementRelated,
} from "./placement-panel.js";
import type { PlacementHost } from "./ports.js";
import { placeOfObject, requestTransfer } from "./spatial-transfer.js";

function verbLabel(readText: PlacementHost["translate"], verb: unknown) {
  switch (verb) {
    case "created":
      return readText("workbench.placement.created");
    case "imported":
      return readText("workbench.placement.imported");
    case "generated":
      return readText("workbench.placement.generated");
    case "converted":
      return readText("workbench.placement.turned-into");
    case "versioned":
      return readText("workbench.placement.saved-fixed-version");
    case "received":
      return readText("workbench.placement.added-shelf");
    default:
      return readText("workbench.placement.saved");
  }
}

interface PlacementResultDetail {
  verb?: string;
  title?: string;
  note?: string;
  file?: { name?: string; format?: string };
  object?: { kind: string; id: string; project_id?: string };
  open?: PlacementOpen;
  artifact?: { version_uuid: string };
}

async function handlePlacementResult(env: PlacementCtx, detail: PlacementResultDetail) {
  const { t: readText, here, title: hereTitle, desc: describe, open: openObject, card } = env;
  if (detail.verb === "exported") {
    const file = detail.file || {};
    card(
      readText("workbench.placement.exported-named", { name: file.name || detail.title || "" }),
      [(file.format ? file.format + " · " : "") + readText("workbench.placement.file-browser-s-downloads"), detail.note]
        .filter(Boolean)
        .join(" · "),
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
    card(
      namedVerb(readText, readText("workbench.placement.not-finished"), detail.title || ""),
      detail.note || "",
      [],
      "error",
    );
    return;
  }
  const partition = detail.object ? detail.object.project_id || here() : null;
  const object =
    detail.object && partition ? { kind: detail.object.kind, id: detail.object.id, project_id: partition } : null;
  let view = null;
  try {
    if (object) view = await describe(object, true);
  } catch {
    view = null;
  }
  const where = view && view.location ? view.location.title : hereTitle();
  const title = detail.title || (view && view.title) || "";
  const head = namedVerb(readText, verbLabel(readText, detail.verb), title);
  const lines = [
    detail.verb === "versioned"
      ? detail.note || ""
      : readText("workbench.placement.saved-place", { place: where }) +
        (view && view.location ? " · " + view.location.access_label : ""),
  ];
  if (detail.note && detail.verb !== "versioned") lines.push(detail.note);
  const actions: PlacementFollowUp[] = [];
  // A version just pinned opens in the 成果库, not the object it was pinned from (artifact-positioning walkthrough).
  const open =
    detail.open ||
    (detail.verb === "versioned" && detail.artifact
      ? {
          surface: "artifacts",
          id: "/artifacts/versions/" + encodeURIComponent(detail.artifact.version_uuid),
          project_id: here()!,
        }
      : null);
  if (open) actions.push({ label: readText("common.control.open"), primary: true, run: () => openObject(open, title) });
  else if (view && view.open && detail.verb !== "created")
    actions.push({ label: readText("common.control.open"), primary: true, run: () => openObject(view.open!, title) });
  if (detail.verb !== "versioned") actions.push(...env.follow(view));
  card(head, lines.filter(Boolean).join(" · "), actions.slice(0, 3), "done");
  // What went elsewhere flies there (spatial transfer): into the Shelf, into the 成果库, into what it was turned into.
  const went =
    detail.verb === "received"
      ? { kind: "shelf" as const }
      : detail.verb === "versioned" || detail.verb === "converted"
        ? placeOfObject(open ?? view?.open, here())
        : null;
  if (went) requestTransfer({ to: went });
}

/**
 * Whether a move goes to the personal space without asking where (S-30; the person agreed to this one case on 2026-12-21). Only for an
 * object of the plugin whose page was pressed, which its frame's own port names (`plugin_id`), that is in the project on show now, and
 * only there, where nobody but the person reads. Anything else keeps the dialog.
 */
export function goesStraightToPersonal(
  detail: { action?: unknown; to_project_id?: unknown; plugin_id?: unknown },
  view: Pick<PlacementDescription, "object" | "plugin" | "can">,
  here: string | null,
): boolean {
  return (
    detail.action === "move" &&
    detail.to_project_id === PERSONAL_SPACE_PROJECT_ID &&
    typeof detail.plugin_id === "string" &&
    detail.plugin_id !== "" &&
    view.plugin?.plugin_id === detail.plugin_id &&
    here !== null &&
    view.object.project_id === here &&
    here !== PERSONAL_SPACE_PROJECT_ID &&
    view.can.move
  );
}

function bindPlacementWindowEvents(env: PlacementCtx) {
  const { t: readText, here, desc: describe, card } = env;
  window.addEventListener("molis:placement-result", (event) => {
    void handlePlacementResult(env, (event as CustomEvent).detail || {});
  });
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
      if (goesStraightToPersonal(detail, view, here()))
        await keepPersonally(env, view, typeof detail.note === "string" ? detail.note : undefined);
      else if (detail.action === "publish") {
        const publish = env.pub(view);
        if (publish) publish();
        else card(readText("workbench.placement.couldn-t-do-that-right-now"), "", [], "error");
      } else if (detail.action === "use-in-project") await env.use(view);
      else if (detail.action === "move" || detail.action === "copy") await env.move(view, detail.action);
    } catch (error) {
      card(readText("workbench.placement.couldn-t-do-that-right-now"), error, [], "error");
    }
  });
  window.addEventListener("molis:placement-convert", async (event) => {
    const detail = (event as CustomEvent).detail || {};
    if (!detail.source || !detail.source.id) return;
    const asked = { ...detail, request_id: detail.request_id || crypto.randomUUID() };
    try {
      if (detail.attach_kind) await convertPlaced(env, asked, { attach_kind: String(detail.attach_kind) });
      else if (detail.station) await convertPlaced(env, asked, { station: detail.station });
      else
        // Pressing again after a failure is the same request, so what was made the first time is not made twice.
        await chooseConversion(env, Array.isArray(detail.except) ? detail.except : [], (target, signal) =>
          convertPlaced(env, asked, target, signal),
        );
    } catch (error) {
      card(readText("workbench.placement.couldn-t-convert"), error, [], "error");
    }
  });
}

interface PlacementConvertDetail {
  source: { kind: string; id: string; project_id?: string };
  to_project_id?: string;
  request_id: string;
  payload?: unknown;
  note?: string;
  page_id?: string;
}

async function convertPlaced(
  env: PlacementCtx,
  detail: PlacementConvertDetail,
  target: PlacementConvertTarget,
  signal?: AbortSignal,
) {
  const { t: readText, here, api, dirty: invalidate, draw: repaint, open: openObject, card } = env;
  const source = { kind: detail.source.kind, id: detail.source.id, project_id: detail.source.project_id || here() };
  const to = detail.to_project_id || source.project_id || here();
  if (!to) {
    card(
      readText("workbench.placement.nowhere-save"),
      readText("workbench.placement.do-personal-space-project"),
      [],
      "error",
    );
    return;
  }
  // Stopping does not hang up: something may have been made already, and only the conversion's own answer says so.
  const stop = () => void api("convert-stop", { request_id: detail.request_id }).catch(() => undefined);
  signal?.addEventListener("abort", stop, { once: true });
  const result = await api<PlacementConvertResponse>(
    "convert",
    {
      source,
      to: target,
      to_project_id: to,
      request_id: detail.request_id,
      ...(detail.payload ? { payload: detail.payload } : {}),
    },
    detail.page_id,
  ).finally(() => signal?.removeEventListener("abort", stop));
  invalidate();
  repaint();
  card(
    namedVerb(
      readText,
      result.noun
        ? readText("workbench.placement.made-into-noun", { noun: result.noun })
        : readText("workbench.placement.turned-into"),
      result.title,
    ),
    [
      readText("workbench.placement.saved-place", { place: result.location.title }),
      result.partial && readText("workbench.placement.converted-in-part"),
      detail.note || readText("workbench.placement.original-stays-new-item-records-where-came"),
    ]
      .filter(Boolean)
      .join(" · "),
    result.open
      ? [
          {
            label: readText("common.control.open"),
            primary: true,
            run: () => openObject(result.open!, result.title),
          },
        ]
      : [],
    "done",
  );
  window.dispatchEvent(
    new CustomEvent("molis:placement-changed", { detail: { mode: "convert", from: source, to: result.object } }),
  );
  const went = placeOfObject(result.open ?? result.location, here());
  if (went) requestTransfer({ to: went });
}

function bindPlacementObservers(c: PlacementCtx) {
  // Moving focus into a plugin frame blurs the window while the document still has focus.
  let leftWindow = false;
  window.addEventListener("blur", () => {
    leftWindow = !document.hasFocus();
  });
  window.addEventListener("focus", () => {
    if (!leftWindow) return;
    leftWindow = false;
    void c.rel();
  });
  // One repaint per frame, whatever woke it: a plugin naming its object, a stage showing its detail (hidden, data-expanded), new slots.
  let repaintQueued = false;
  const scheduleRepaint = () => {
    if (repaintQueued) return;
    repaintQueued = true;
    requestAnimationFrame(() => {
      repaintQueued = false;
      c.draw();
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
  for (const target of placementTargets.filter(
    (item, i, list) => !list.some((other, j) => j !== i && other!.contains(item)),
  )) {
    placementObserver.observe(target!, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-assistant-context", "data-plugin-page", "hidden", "data-expanded"],
    });
  }
  document.addEventListener("molis-work:place-changed", scheduleRepaint);
  document.addEventListener(
    "molis-work:select-item",
    () => {
      scheduleRepaint();
      setTimeout(scheduleRepaint, 300);
    },
    true,
  );
  window.addEventListener("molis:assistant-effect", () => {
    c.dirty();
    c.draw();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      c.dirty();
      c.draw();
    }
  });
}

function bindPlacementDomHandlers(c: PlacementCtx) {
  const { route, t: readText, here, card } = c;
  document.addEventListener("click", (event) => {
    const add = (event.target as HTMLElement).closest?.<HTMLElement>("[data-placement-input-add]");
    if (add && here() && add.dataset.placementTargetKind) {
      event.preventDefault();
      void c.addIn(add.dataset.placementTargetId!, add.dataset.placementTargetKind);
    }
    // An input leaves its target, or a proposed one is accepted; the button carries the request and the words for a failure.
    const act = (event.target as HTMLElement).closest?.<HTMLButtonElement>("[data-placement-input-post]");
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
  document.addEventListener("click", async (event) => {
    const button = (event.target as HTMLElement).closest?.<HTMLButtonElement>("[data-placement-create]");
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
      const attached = await c.create(station!, kind, attachTo!);
      const section = button.closest<HTMLElement>("[data-placement-linked-materials]");
      if (section && attached) {
        const row = domNode("article", undefined, "placement-linked-material");
        row.dataset.placementMaterial = "";
        row.dataset.placementKind = attached.kind;
        row.dataset.placementId = attached.id;
        row.dataset.placementTargetKind = attached.targetKind;
        row.dataset.placementTargetId = attached.targetId;
        const text = domNode("div");
        text.append(titledNode("strong", attached.title));
        const state = domNode("small", readText("workbench.placement.loading"));
        state.dataset.placementMaterialState = "";
        text.append(state);
        row.append(text, domNode("span", undefined, "placement-linked-material-actions"));
        let list = section.querySelector<HTMLElement>(".bound-list");
        if (!list) {
          list = domNode("div", undefined, "bound-list");
          section.querySelector<HTMLElement>(".empty-row")?.replaceWith(list);
        }
        list.prepend(row);
        c.mats();
      }
    } finally {
      button.disabled = false;
    }
  });
  bindPlacementObservers(c);
}

const placementKeyOf = (object: PlacedObject) => object.kind + ":" + object.id + ":" + (object.project_id || "");
const placementPageOf = (slot: HTMLElement) => slot.closest<HTMLElement>("[data-plugin-page]")?.dataset.pluginPage;

async function paintPlacementBar(env: PlacementCtx, slot: HTMLElement, fresh = false) {
  const { host, t: readText, here, desc: describe } = env;
  const surface = slot.closest<HTMLElement>("[data-assistant-context]");
  let context: { object?: { kind: string; id: string; version?: string }; unsaved?: boolean } | null = null;
  if (surface) {
    try {
      context = JSON.parse(surface.getAttribute("data-assistant-context") || "null");
    } catch {
      context = null;
    }
  }
  const object =
    context?.object?.id && here() ? { kind: context.object.kind, id: context.object.id, project_id: here()! } : null;
  const signature = object
    ? placementKeyOf(object) + ":" + (context!.object!.version || "") + ":" + (context!.unsaved ? 1 : 0)
    : "";
  const page = placementPageOf(slot);
  const painted = env.painted;
  const previous = painted.get(slot);
  if (!fresh && previous?.signature === signature && previous.page === page) return;
  const request = { signature, page };
  painted.set(slot, request);
  const current = () => slot.isConnected && env.painted.get(slot) === request && placementPageOf(slot) === page;
  slot.textContent = "";
  host.publishing?.()?.mark(slot, null);
  if (!object) return;
  const bar = domNode("button", undefined, "placement-bar");
  bar.type = "button";
  const where = domNode("span", "…", "placement-bar-where"),
    access = domNode("span", "", "placement-bar-access"),
    links = domNode("span", "", "placement-bar-links");
  const saved = domNode(
    "span",
    slot.dataset.placementSaved === "off"
      ? ""
      : context!.unsaved
        ? readText("workbench.placement.unsaved")
        : readText("workbench.placement.saved"),
    "placement-bar-saved" + (context!.unsaved ? " is-unsaved" : ""),
  );
  if (saved.textContent) saved.dataset.mwState = context!.unsaved ? "unsaved" : "saved";
  bar.append(where, access, links, saved);
  slot.append(bar);
  let view = null;
  try {
    view = await describe(object, fresh, page, current);
  } catch (error) {
    if (current()) {
      where.textContent = readText("workbench.placement.location-unavailable");
      bar.append(domNode("span", readText("common.control.retry"), "placement-bar-retry"));
      bar.onclick = (event) => {
        event.stopPropagation();
        if (current()) void paintPlacementBar(env, slot, true);
      };
      const note = domNode("p", undefined, "placement-read-error");
      note.setAttribute("role", "status");
      molisWorkRequest.show(note, error);
      slot.append(note);
    }
    return;
  }
  if (!current()) return;
  if (view.state === "ok")
    host.publishing?.()?.mark(slot, { kind: view.object.kind, id: view.object.id, title: view.title });
  const loc = view.location;
  where.textContent = loc ? loc.title : readText("workbench.placement.location-unavailable");
  where.title = where.textContent;
  access.textContent = loc ? loc.access_label : "";
  const count = view.associations.length;
  links.textContent = count ? readText("workbench.placement.count-linked", { count }) : "";
  links.hidden = !count;
  bar.dataset.kind = loc ? loc.kind : "unknown";
  bar.setAttribute(
    "aria-label",
    readText("workbench.placement.location-links-named", { where: where.textContent, access: access.textContent }) +
      (count ? " · " + readText("workbench.placement.link-count", { n: count }) : "") +
      (saved.textContent ? " · " + saved.textContent : ""),
  );
  bar.onclick = (event) => {
    event.stopPropagation();
    void env.openPanel(bar, object);
  };
}

async function createAttachedPlacement(
  env: PlacementCtx,
  station: string,
  kind: string,
  attachTo: { kind: string; id: string },
) {
  const { t: readText, here, api, dirty: invalidate, open: openObject, card } = env;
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
      attached = {
        kind: result.object.kind,
        id: result.object.id,
        title: result.title,
        targetKind: parts[2],
        targetId: parts[3],
      };
    }
    const went = placeOfObject(result.open ?? result.location, here());
    if (went) requestTransfer({ to: went });
    card(
      readText("workbench.placement.created-kind-title", { kind, title: result.title }),
      readText("workbench.placement.saved-place", { place: result.location.title }) +
        (attachTo ? " · " + readText("workbench.placement.linked-goal") : ""),
      result.open
        ? [{ label: readText("common.control.open"), primary: true, run: () => openObject(result.open!, result.title) }]
        : [],
      "done",
    );
    return attached;
  } catch (error) {
    card(readText("workbench.placement.couldn-t-create"), error, [], "error");
    return null;
  }
}

function openPlacedObject(
  host: PlacementHost,
  here: () => string | null,
  recordRows: () => string[],
  open: PlacementOpen,
  title?: string,
) {
  if (!open) return;
  const byRow = !host.itemTabs!.includes(open.surface) && recordRows().includes(open.surface);
  if (open.project_id === here()) {
    if (byRow && host.openPluginRecord) host.openPluginRecord(open.surface, open.id);
    else host.openItem(open.surface, open.id, title || "");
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
}

function buildPlacementFollowUps(c: PlacementCtx, view?: PlacementDescription | null) {
  const list: PlacementFollowUp[] = [];
  if (!view || view.state !== "ok") return list;
  if (view.location && view.location.kind === "personal") {
    const publish = c.pub(view);
    if (publish) list.push({ label: c.t("workbench.publishing.publish-to"), run: publish });
    else if (view.can.use_in_project)
      list.push({ label: c.t("workbench.placement.use-project"), run: () => void c.use(view) });
    if (view.can.move) list.push({ label: c.t("workbench.placement.move"), run: () => void c.move(view, "move") });
  } else if (view.can.move) list.push({ label: c.t("workbench.placement.move"), run: () => void c.move(view, "move") });
  return list;
}

function createPlacementMetadataState(host: PlacementHost) {
  const { translate: readText, route } = host;
  const platformRows = platformSearchRows().map(([plugin]) => plugin);
  const readRecordRows = (doc = document) => [
    ...new Set([
      ...platformRows,
      ...(
        JSON.parse(
          doc?.querySelector<HTMLElement>("script[data-plugin-directory]")?.textContent || "[]",
        ) as ClientDirectoryEntry[]
      )
        .filter((entry) => entry.search_row)
        .map((entry) => entry.id),
    ]),
  ];
  let recordRows = readRecordRows();
  let mainlineSourceKinds = new Set<string>();
  document.addEventListener("molis-work:plugins-changed", (event) => {
    recordRows = readRecordRows((event as CustomEvent).detail?.next || document);
  });
  document.addEventListener("molis-work:work-item-changed", (event) => {
    const sources = (event as CustomEvent)?.detail?.sources;
    if (Array.isArray(sources)) mainlineSourceKinds = new Set(sources.map((s) => s.kind));
  });
  document.addEventListener("molis-work:attention", (event) => {
    const kinds = (event as CustomEvent)?.detail?.mainline_summary?.source_kinds;
    if (Array.isArray(kinds)) mainlineSourceKinds = new Set(kinds);
  });
  const here = () => document.body.dataset.projectId || null;
  const hereTitle = () =>
    here() === PERSONAL_SPACE_PROJECT_ID
      ? readText("workbench.placement.personal-space")
      : host.projectTitle
        ? readText("workbench.placement.project-name", { name: host.projectTitle })
        : readText("workbench.placement.current-project");
  const api = <T = unknown>(path: string, body?: unknown, page?: string | null, signal?: AbortSignal) =>
    molisWorkRequest<T>(route("/api/placement/" + path), {
      body,
      signal,
      ...(page ? { headers: { "x-molis-context-page": page } } : {}),
      fallback: readText("workbench.placement.couldn-t-do-that-right-now-try-again"),
    });
  let spaces: PlacementSpaceView[] | null = null;
  let spacesRead = 0;
  const loadSpaces = async () => {
    if (spaces) return spaces;
    const read = ++spacesRead;
    const rows = (await api<{ spaces: PlacementSpaceView[] }>("spaces")).spaces || [];
    if (read === spacesRead) spaces = rows;
    return rows;
  };
  const cache = new Map<string, { at: number; value: PlacementDescription }>();
  const describe = async (object: PlacedObject, fresh: boolean, page?: string, current = () => true) => {
    const key = (page || "") + placementKeyOf(object),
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
  return {
    here,
    hereTitle,
    api,
    loadSpaces,
    clearSpaces: () => {
      spaces = null;
      spacesRead++;
    },
    describe,
    clearCache: () => cache.clear(),
    getRecordRows: () => recordRows,
    hasMainlineSourceKind: (kind: string) => mainlineSourceKinds.has(kind),
  };
}

/**
 * Where things are (specs/archive/work-placement §4, §7.3): the placement bar beside an open object, its panel (location, who can
 * see it, linked work; use in a project, move, copy), the “存到…” labels on create entries, and the completion card a
 * plugin asks for when it made, imported, converted or exported something. Everything is read from the placement service;
 * a plugin only declares its current object (`data-assistant-context`) and leaves a `data-placement-slot`.
 */
export const createPlacement = (host: PlacementHost) => {
  const { translate: readText, route } = host;
  const meta = createPlacementMetadataState(host);
  const { here, hereTitle, api, describe } = meta;
  let relatedAt = 0,
    relatedShown: boolean | null | undefined;
  if (here() === PERSONAL_SPACE_PROJECT_ID) {
    const homeLabel = readText("workbench.placement.personal-home");
    document.querySelectorAll<HTMLElement>('[data-work-surface="home"]').forEach((surface) => {
      surface.dataset.workSurfaceLabel = homeLabel;
      surface.setAttribute("aria-label", readText("workbench.placement.personal-space") + " · " + homeLabel);
    });
  }
  const openObject = (open: PlacementOpen, title?: string) =>
    openPlacedObject(host, here, meta.getRecordRows, open, title);
  const { region, card, clearControls } = createPlacementCards(readText);
  let panelCtrl: ReturnType<typeof createPlacementPanel>;
  let queued = false;
  const paintTargets = (root?: HTMLElement) => {
    (root || document).querySelectorAll<HTMLElement>("[data-placement-target]").forEach((target) => {
      target.textContent = "";
      target.classList.add("placement-target");
      target.append(domNode("span", readText("workbench.placement.new-items-saved")), domNode("b", hereTitle()));
      target.title = target.textContent;
    });
  };
  const c: PlacementCtx = {
    host,
    t: readText,
    route,
    here,
    title: hereTitle,
    api,
    spaces: meta.loadSpaces,
    clearSpaces: meta.clearSpaces,
    desc: describe,
    dirty() {
      meta.clearCache();
      relatedAt = 0;
      c.painted = new WeakMap();
    },
    draw() {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        document.querySelectorAll<HTMLElement>("[data-placement-slot]").forEach((slot) => {
          if (!slot.closest<HTMLElement>("[hidden]")) void paintPlacementBar(c, slot);
        });
        paintTargets();
        paintPlacementMaterials(c);
        if (region.children.length) clearControls();
        const home = document.querySelector<HTMLElement>('[data-work-surface="home"]'),
          shown = home && !home.hidden;
        if (shown && (!relatedShown || !relatedAt)) void c.rel();
        relatedShown = shown;
      });
    },
    open: openObject,
    card,
    pub(view) {
      const { kind, id, project_id } = view.object;
      return project_id === PERSONAL_SPACE_PROJECT_ID
        ? (host.publishing?.()?.publish({ kind, id, title: view.title }) ?? null)
        : null;
    },
    hasKind: meta.hasMainlineSourceKind,
    panel: () => panelCtrl.getState(),
    openPanel: (bar, object) => panelCtrl.openPanel(bar, object),
    painted: new WeakMap(),
    follow: (view) => buildPlacementFollowUps(c, view),
    use: (view) => useInProject(c, view),
    move: (view, mode) => moveOrCopy(c, view, mode),
    bind: (view) => bindToTarget(c, view),
    addIn: (targetId, targetKind) => addTargetInput(c, targetId, targetKind),
    create: (station, kind, attachTo) => createAttachedPlacement(c, station, kind, attachTo),
    mats: (container) => paintPlacementMaterials(c, container),
    rel: (attempt = 0) =>
      paintPlacementRelated(
        c,
        (at) => {
          relatedAt = at;
        },
        attempt,
      ),
  };
  panelCtrl = createPlacementPanel(c);
  bindPlacementWindowEvents(c);
  bindPlacementDomHandlers(c);
  c.draw();
  return {
    describe,
    openObject,
    repaint: c.draw,
    card,
    paintBar: (slot: HTMLElement, fresh = false) => paintPlacementBar(c, slot, fresh),
    paintTargets,
    paintMaterials: c.mats,
    addTargetInput: c.addIn,
    createAttached: c.create,
  };
};
