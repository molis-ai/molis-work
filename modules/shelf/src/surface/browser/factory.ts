import { installArrange, installControls, installMaterial, installResult } from "./controls.js";
import { installDirectory } from "./directory.js";
import { installDocument, installPageEvents } from "./document.js";
import { stageBusy, type ShelfHost, type ShelfPage } from "./model.js";
import { reading } from "./preview.js";
import { load } from "./rows.js";
import { shelfSettingsClient } from "./settings/factory.js";

function shelfClient(host: ShelfHost): void {
  const directory = document.querySelector<HTMLElement>("[data-shelf=directory]");
  const bench = document.querySelector<HTMLElement>("[data-shelf=workbench]");
  if (!directory || !bench) return;
  const lifetime = host.mountPluginClient(bench);
  if (!lifetime) return;
  const stage = bench.querySelector<HTMLElement>("[data-shelf-stage]");
  const preview = bench.querySelector<HTMLElement>("[data-shelf-preview]");
  const bar = bench.querySelector<HTMLElement>("[data-shelf-bar]");
  if (!stage || !preview || !bar) return;
  const page: ShelfPage = {
    host, lifetime, directory, bench, stage, preview, bar, reading, tab: "materials", slideNumbers: new Map(),
    stageWorkspace: bench.querySelector<HTMLElement>("[data-shelf-stage-workspace]"),
    fileInput: bench.querySelector<HTMLInputElement>("[data-shelf-file]"),
    search: bench.querySelector<HTMLInputElement>("[data-shelf-search]"),
    projectPrefix: document.body.dataset.routePrefix || "",
    api: host.pluginRoute(""),
    snapshot: { materials: [], results: [], clipboard: [], recipes: [], current_clip_id: null },
    selected: null, shownResult: null, selection: new Set(), pending: null, choices: {}, runningJob: null, selectedChild: null, openFolders: new Set(), runWatch: null,
    selClip: null, clipSelection: new Set(), clipExpanded: false, compare: false, compareSourceId: null,
    editing: false, editLoading: false, editDraft: "", textCache: new Map(), documents: new Map(), documentReads: new AbortController(), textVersion: 0, editTimer: 0, arranging: false,
    lastBarKind: "empty", stickyHint: "", zooms: [], materialPreview: null, materialTicket: 0, editWrites: Promise.resolve(),
    multiMode: false, loadVersion: 0, wantedId: null, findTimer: 0, dragSlot: "", dragOrder: null,
  };
  lifetime.signal.addEventListener("abort", () => page.zooms.splice(0).forEach(zoom => zoom.dispose()), { once: true });
  installDirectory(page);
  installControls(page);
  installArrange(page);
  installMaterial(page);
  installResult(page);
  installDocument(page);
  installPageEvents(page);
  lifetime.whenVisible((signal) => {
    if (!page.editing && !page.editLoading && !stageBusy(page)) void load(page, undefined, signal);
    return () => { page.loadVersion++; };
  });
}

/** The bundle's entry. It runs inside the factory `(host) => { … }` that src/surface/surface.ts wraps around it. */
declare const host: ShelfHost;
if (host.root.matches("[data-shelf-settings]") || host.root.querySelector("[data-shelf-settings]")) shelfSettingsClient(host);
else shelfClient(host);
