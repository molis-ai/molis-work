import { takeOverFromOpening } from "./opening.js";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/browser";
import { objectsOf, questionReferences } from "../reference-search.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { SKILL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { readClientPluginDirectory } from "../../client-directory.js";
import type { Host, Subject } from "../assistant/types.js";
import { createAssistant } from "../assistant/island.js";
import { mount as mountContext } from "../contextual/entry.js";
import { forgetFirstTask, readFirstTask } from "../first-task.js";
import { materialsReader } from "../materials/reader.js";
import { mountMaterialsStage } from "../materials/reader.js";
import type { FrameScope } from "../plugin-frame/types.js";
import { mountPersonalPublishing, type PersonalPublishing } from "../publishing/personal.js";
import type { DirectoryPublishing } from "../publishing/ports.js";
import { mountProjectReferences } from "../publishing/personal.js";
import { bindSync } from "../settings/sync/loader.js";
import { createSettingsReturn } from "../return-trips.js";
import { mountFiles } from "../side-tools/files/entry.js";
import {
  createBarMenus,
  createImmersiveNavigation,
  mountPluginPanel,
  trackWindowActive,
} from "./bar-menus.js";
import { createHomeOffers, mountDirectory } from "./directory.js";
import { createGlobalSearch } from "./global-search.js";
import {
  bindEvents,
  bindProjectReferenceDialog,
  bindSideMainOpen,
  createDocuments,
  createEditing,
  createNavigation,
} from "./navigation-surfaces.js";
import { bindNavigation, bindPluginNotifications, sideFrameFrom } from "./pane-messages.js";
import { createPlacement } from "./placement.js";
import { createDeferredClients } from "./plugin-clients.js";
import { workRecordsFactory } from "./plugin-event-recovery.js";
import { bindPluginRestart, createMembership, createOpenObject } from "./plugin-membership.js";
import { createPluginWorkbench } from "./plugin-workbench.js";
import { subscribeShellEvents } from "../shell-event-stream.js";
import { installVoicePort } from "../voice-port.js";
import type { DeferredHost, Records, Route, ShellUi } from "./ports.js";
import { createSettingsDirectory } from "./settings-directory.js";
import { installSpatialTransfer } from "./spatial-transfer.js";
import { restoreShellSession } from "./system-tabs.js";
import { createTabWorkspace } from "./tab-workspace.js";
import { createSuggestions } from "../suggestions/loader.js";
import { bindSetupSave } from "./setup-save.js";

export interface Shell {
  readonly navigation: ReturnType<typeof createNavigation>;
  readonly workRecords: Records | null;
  readonly editing: ReturnType<typeof createEditing>;
  readonly documents: ReturnType<typeof createDocuments>;
  readonly desktopDirectoryPanels: HTMLElement[];
  readonly desktopWorkSurfaces: HTMLElement[];
  activeDesktopSurface: string;
  tabWorkspace: ReturnType<typeof createTabWorkspace> | null;
  publishing: PersonalPublishing | null;
  readonly deferredClients: ReturnType<typeof createDeferredClients> | null;
  desktopSurfaceScroll: Record<string, number>;
  readonly immersiveNavigation: ReturnType<typeof createImmersiveNavigation> | null;
  readonly pluginWorkbench: ReturnType<typeof createPluginWorkbench> | null;
  readonly queueSave: () => void;
  readonly uiScope: string;
  readonly localPathname: () => string;
  readonly route: Route;
  readonly workspace: HTMLElement;
  readonly treePane: HTMLElement;
  readonly toast: HTMLElement;
  navigatorView: string;
  readonly materialsStage: ReturnType<typeof mountMaterialsStage> | null;
  readonly pageLifetime: FrameScope;
  readonly assistantIsland: ReturnType<typeof createAssistant>;
  readonly project: { project_id: string; display_name: string };
  readonly readText: typeof globalThis.t.text;
  readonly projectHome: ReturnType<typeof globalThis.molisWorkHomeView.mountHome> | null;
  readonly projectPositions: ReturnType<typeof globalThis.molisWorkHomeView.createPositionViews> | null;
  readonly treeResizer: HTMLElement;
  readonly storageKey: string;
}

interface ShellRefs {
  workRecords: Records | null;
  navigation: ReturnType<typeof createNavigation> | null;
  editing: ReturnType<typeof createEditing> | null;
  documents: ReturnType<typeof createDocuments> | null;
  deferredClients: Shell["deferredClients"];
  immersiveNavigation: Shell["immersiveNavigation"];
  pluginWorkbench: Shell["pluginWorkbench"];
  materialsStage: Shell["materialsStage"];
  pageLifetime: Shell["pageLifetime"] | null;
  assistantIsland: Shell["assistantIsland"] | null;
  projectHome: Shell["projectHome"];
  projectPositions: Shell["projectPositions"];
  projectStarts: ReturnType<typeof globalThis.molisWorkHomeView.mountStartEntries> | null;
  globalSearchPalette: ReturnType<typeof createGlobalSearch> | null;
  settingsDirectory: ReturnType<typeof createSettingsDirectory> | null;
  directory: ReturnType<typeof mountDirectory> | null;
  references: DirectoryPublishing | null;
}

export const objectTabs = (doc: Document) => [
  "materials",
  ...readClientPluginDirectory(doc)
    .filter((entry) => entry.accepts_objects)
    .map((entry) => entry.id),
];

export function fileOpener(itemTabs: readonly string[], tabs: () => Shell["tabWorkspace"]) {
  return (plugin: string, id: string, title: string, page?: number) =>
    itemTabs.includes(plugin) ? tabs()?.openItem(plugin, id, title)
      : page ? tabs()?.openPluginRecord(plugin, id, page) : tabs()?.openPluginRecord(plugin, id);
}

function mountWorkLineAndSearch(
  page: Shell,
  refs: ShellRefs,
  ui: ShellUi,
  itemTabs: string[],
  openObject: (subject: { kind: string; id: string }, beside?: boolean) => Promise<boolean>,
) {
  const { route, readText, project, editing, navigation, documents, tabWorkspace: tw } = page;
  const { showToast } = editing;
  const ai = () => refs.assistantIsland;
  // What is in front in the focused pane: an object's tab, a surface's own page, or a system view; null under a cover.
  const front = () => {
    const tabs = tw?.state?.(),
      pane =
        tabs && !tabs.exclusive ? tabs.panes.find((entry) => entry.id === tabs.focusedPaneId) || tabs.panes[0] : null;
    if (!pane) return null;
    const tab = pane.tabs.find((entry) => entry.id === pane.activeTabId);
    return tab
      ? tab.kind === "system"
        ? { owner: tab.owner!, id: tab.itemId! }
        : { surface: tab.plugin, id: tab.itemId || "" }
      : { surface: pane.viewPlugin || "", id: "" };
  };
  const workLine = globalThis.molisWorkHomeView?.installWorkBar({
    route,
    suggestions: createSuggestions({
      route,
      surface: () => { const at = front(); return at && "surface" in at ? at.surface ?? null : null; },
      openObject,
      openWork: (id) => ai()?.openWork(id),
      toast: showToast,
    }),
    openObject,
    openEvent: (event, quiet) => ai()?.openEvent(event, quiet),
    toNow: (quiet) => ai()?.toNow(quiet),
    parked: (subject) => ai()?.parked(subject),
    dialog: (open) => ai()?.dialog(open),
    subtasks: () =>
      (ai()?.subtasks() || []) as ReturnType<
        NonNullable<Parameters<typeof globalThis.molisWorkHomeView.installWorkBar>[0]["subtasks"]>
      >,
    openSubtask: (key) => ai()?.openSubtask(key),
    attention: () => ai()?.attention() || [],
    openAttention: (from, only) => ai()?.openAttention(from, only as Subject[]),
    placeName: () => project.display_name || "",
    front,
    positions: () => refs.projectPositions,
    records: () => refs.workRecords ?? undefined,
    positionRead: (path, body, signal) => molisWorkRequest(route(path), { body, signal }),
    openItem: (plugin, id, title) => tw?.openItem(plugin, id, title),
    openSurface: (plugin) => navigation.openSurfaceEntry(plugin),
  });
  bindPluginNotifications({ projectId: project.project_id });
  // The main area's reader of the project's folders, where the side panel's 「在主区打开」 shows a file. Both places share one
  // copy of the design system's file preview and of the reader.
  const materialsKit = { renderFilePreview: ui.renderFilePreview, materialsReader };
  // The materials picker (its own bundle) previews a file with the same reader.
  globalThis.molisWorkMaterials = materialsKit;
  refs.materialsStage = mountMaterialsStage({ route, kit: materialsKit });
  // The side panel's file tab opens a file in its plugin the way system search does (specs/archive/side-panel P3): an
  // object's tab where the surface opens objects by id, else the record in the plugin's list.
  const openFileRecord = fileOpener(itemTabs, () => tw);
  mountFiles({
    readText, route, kit: materialsKit,
    openRecord(plugin, id, title, page) {
      openFileRecord(plugin, id, title, page);
      const at = front();
      if (at?.surface !== plugin || (itemTabs.includes(plugin) && at.id !== id)) return false;
      if (document.body.hasAttribute("data-assistant-max")) ai()?.dialog(false);
      return true;
    },
  });
  refs.workRecords = workRecordsFactory({
    route,
    current: () => {
      const tabs = tw?.state?.(),
        pane =
          tabs && !tabs.exclusive ? tabs.panes.find((entry) => entry.id === tabs.focusedPaneId) || tabs.panes[0] : null;
      const tab = pane?.tabs.find((entry) => entry.id === pane.activeTabId),
        surface = tab && (tab.plugin || (tab.owner && "system:" + tab.owner));
      return surface ? { surface, id: tab.itemId || tab.kind } : null;
    },
  });
  refs.globalSearchPalette = createGlobalSearch({
    translate: readText,
    itemTabs,
    records: refs.workRecords,
    recordRoot: () => tw?.recordRoot?.(),
    route,
    projectId: project.project_id,
    openPluginRecord: (plugin, id) => tw?.openPluginRecord(plugin, id),
    openPlugin: (plugin, view) => tw?.openPlugin(plugin, view),
    askAssistant: (words) => ai()?.ask(words),
    lookInPast: (words) => tw?.openPlugin("memory", "past", undefined, undefined, { search: words }),
    showToast,
    setMobileView: (...args) => editing.setMobileView(...args),
    noteSearchActivity: (...args) => documents.noteSearchActivity(...args),
    openTabItem: (plugin, id, title, mode) => tw?.openItem(plugin, id, title!, undefined, mode),
  });
  return workLine;
}

function mountHomeAndDeferred(
  page: Shell,
  refs: ShellRefs,
  ui: ShellUi,
  barMenus: ReturnType<typeof createBarMenus>,
  api: DeferredHost["api"],
  openObject: (subject: { kind: string; id: string }, beside?: boolean) => Promise<boolean>,
) {
  const { route, readText, project, editing, tabWorkspace: tw } = page;
  const { showToast } = editing;
  // What each plugin lets a person begin, on its row of the start page (specs/screen-polish §八之二): the home's own read and click.
  const pluginPanel = document.querySelector<HTMLElement>("[data-plugin-panel]"),
    pluginCircle = document.querySelector<HTMLElement>('[data-bar-menu="plugins"]');
  refs.projectStarts =
    project.project_id && pluginPanel && pluginCircle
      ? globalThis.molisWorkHomeView?.mountStartEntries({
          root: pluginPanel,
          read: (suffix, body, signal, readOnly) =>
            molisWorkRequest(route("/api/host/surface-home" + suffix), { method: "POST", body, signal, readOnly }),
          navigationFrom: () => tw?.positionNavigationFrom!(pluginCircle) ?? (() => false),
          receipt: showToast,
          close: () => barMenus.close(),
        })
      : null;
  const positionChanged = () => {
    refs.projectHome?.sync();
    tw?.syncHomeClones?.();
    refs.projectPositions?.invalidate();
    document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"));
  };
  const keepWords: Parameters<typeof globalThis.molisWorkHomeView.createPositionViews>[0]["words"] = (text, signal) =>
    globalThis.molisWorkSurfaceText?.keep(route("/api/ui/locales"), text, signal) ?? Promise.resolve();
  refs.projectHome = globalThis.molisWorkHomeView?.mountHome({
    shown: () => refs.pageLifetime!.visible,
    read: (suffix, body, signal, readOnly) =>
      molisWorkRequest(route("/api/host/surface-home" + suffix), { method: "POST", body, signal, readOnly }),
    navigationFrom: (source) => tw?.homeNavigationFrom(source) ?? (() => false),
    market: () => tw?.setExclusive("market"),
    picker: () => setTimeout(() => barMenus.open("plugins")),
    openTask: (open) => { if (open.kind === "surface" || !open.id) page.navigation.openSurfaceEntry(open.surface); else tw?.openItem(open.surface, open.id, open.title); },
    settingsHref: (section) => route("/settings/" + section),
    ...(project.project_id && project.project_id !== PERSONAL_SPACE_PROJECT_ID ? { arrangeHref: "/onboarding?mode=new-project&project=" + encodeURIComponent(project.project_id) } : {}),
    offers: (offerHost) => createHomeOffers({ ...offerHost, records: refs.workRecords ?? undefined }),
    records: () => refs.workRecords ?? undefined,
    projectKey: project.project_id,
    translate: readText,
    receipt: showToast,
    changed: positionChanged,
    offerApi: (path, method, body, signal) => molisWorkRequest(route(path), { method, body, signal }),
    routePrefix: route(""),
    objects: (kind, query, signal) => objectsOf(route, kind, query, signal),
    positions: () => refs.projectPositions,
    keepPicture: (file, signal) => molisWorkRequest(route("/api/host/surface-home/picture"), { method: "POST", file, signal }),
    headers: () => molisWorkControlHeaders(),
    words: (text, signal) =>
      globalThis.molisWorkSurfaceText?.install(route("/api/ui/locales"), text, signal) ?? Promise.resolve(),
    keepWords,
  });
  const positions = (refs.projectPositions = globalThis.molisWorkHomeView?.createPositionViews({
    shown: () => refs.pageLifetime!.visible,
    navigationFrom: (source) => tw?.positionNavigationFrom!(source) ?? (() => false),
    openObject,
    changed: positionChanged,
    receipt: showToast,
    words: keepWords,
  }));
  document.addEventListener("molis-work:plugins-changed", () => positions?.invalidate());
  window.addEventListener("molis:assistant-effect", () => positions?.invalidate());
  // The question and action cards' shared client: one copy for the Assistant and every plugin that shows them (A1, A2).
  // The receipt under a supplement, the same way: one copy for the Assistant and every plugin that takes supplements (receipts 3c).
  const references = questionReferences(route, () => globalThis.t.text("workbench.initialization.search-not-available-right-now-try-again-later"));
  const interaction = (root: HTMLElement, host: Parameters<typeof ui.interaction>[1]) =>
    ui.interaction(root, { references, ...host });
  const receipts = ui.receipts(readText);
  const deferred = (refs.deferredClients = createDeferredClients(
    {
      openView: (root, selection) => tw?.openView!(root, selection),
      positionNavigationFrom: (source) => tw?.positionNavigationFrom!(source) ?? (() => false),
      positionChanged,
      openBehind: (...args) => tw?.openBehind!(...args),
      mountPluginClient: ui.mountPluginClient,
      interaction,
      receipts,
      scope: refs.pageLifetime!,
      translate: readText,
      projectId: () => project.project_id,
      projectTitle: () => project.display_name,
      api,
      route,
      headers: () => molisWorkControlHeaders(),
      openItem: (...args) => tw?.openItem(...args),
      openBeside: (...args) => tw?.openBeside(...args),
      closeItem: (...args) => tw?.closeItem!(...args),
      openPlugin: (...args) => tw?.openPlugin(...args),
      focusPane: (paneId) => tw?.focusPane?.(paneId),
      hideDirectory: () => refs.immersiveNavigation?.hideDirectory(),
      showToast,
    },
    ui.packs,
  ));
  document.addEventListener("click", (event) => {
    const btn = (event.target as HTMLElement)?.closest?.<HTMLElement>("[data-sessions-open-scope]");
    if (btn)
      void deferred
        .loadPlatformClient("sessions")
        .then(() =>
          globalThis.molisOpenSessionsScope?.(
            btn.dataset.sessionsOpenScope === "project_ai_read" ? "project_ai_read" : "tools",
            {
              overlay: !btn.closest<HTMLElement>('[data-work-surface="sessions"]'),
            },
          ),
        )
        .catch((error) => {
          if (!isAbortError(error)) showToast(error, true);
        });
  });
  return { interaction, receipts };
}

function mountMainlineWidgets(
  page: Shell,
  refs: ShellRefs,
  barMenus: ReturnType<typeof createBarMenus>,
  openObject: (subject: { kind: string; id: string }, beside?: boolean) => Promise<boolean>,
  workLine: ReturnType<typeof globalThis.molisWorkHomeView.installWorkBar> | undefined,
) {
  const { route, project, editing, navigation, tabWorkspace: tw } = page;
  const { showToast } = editing;
  if (!project.project_id) return;
  let mainlineSwitcherHandle: ReturnType<typeof globalThis.molisWorkMainline.mountMainlineSwitcher> | null = null;
  const workItemContentsHandle = globalThis.molisWorkMainline?.mountWorkItemContents?.({
    route,
    showToast,
    openItem: (plugin, id, title) => tw?.openItem(plugin, id, title),
    openBeside: (plugin, id, title) => tw?.openBeside(plugin, id!, title),
    openObject,
    refreshMainline: () => mainlineSwitcherHandle?.refresh?.(true) ?? Promise.resolve(null),
  });
  mainlineSwitcherHandle = globalThis.molisWorkMainline?.mountMainlineSwitcher?.({
    projectId: project.project_id,
    route,
    showToast,
    openHome: () => navigation.openSurfaceEntry("home"),
    menus: barMenus,
    openObject,
    ...(workLine
      ? {
          matters: {
            line: workLine.matters,
            openPlace: (place) => {
              // A message is read in the discussion and a conversation in the Assistant, each in its own place beside the page.
              if (place.surface === "discussion") void globalThis.molisWorkDiscussion?.openPlace(place.id ?? "");
              else if (place.surface === "assistant" && place.id) refs.assistantIsland?.openEvent({ subject: { kind: "assistant_work", id: place.id }, title: place.title, mark: "", owner: "" });
              else if (place.kind === "surface" || !place.id) navigation.openSurfaceEntry(place.surface);
              else tw?.openItem(place.surface, place.id, place.title);
            },
            pluginTitle: (surface) => tw?.pluginTitle(surface) ?? "",
            front: () => {
              const { plugin, item } = tw?.front() ?? { plugin: null, item: null };
              return plugin ? { surface: plugin, id: item } : null;
            },
            ask: async (words, itemId) => refs.assistantIsland?.matter(words, itemId) ?? false,
            putIn: (itemId, entries) => workItemContentsHandle?.openPickObject?.(itemId, entries),
            heard: (run) =>
              void subscribeShellEvents({
                frame(frame) {
                  if (
                    frame.kind === "reset" ||
                    (frame.kind === "invalidate" &&
                      (frame.partition_id === null || frame.partition_id === page.project.project_id))
                  )
                    run();
                },
              }),
            heardElsewhere: (run) =>
              void subscribeShellEvents({
                frame(frame) {
                  if (frame.kind === "reset") run(null);
                  // A late answer is for the project that asked, and no change of its own.
                  else if (
                    frame.partition_id !== null &&
                    frame.partition_id !== page.project.project_id &&
                    (frame.kind === "attention" ||
                      (frame.kind === "invalidate" &&
                        frame.topics.includes("mainline") &&
                        frame.reader_partition_id === undefined))
                  )
                    run(frame.partition_id);
                },
              }),
            column: {
              list: document.querySelector<HTMLElement>("[data-directory-list]"),
              isOpen: () => page.workspace.dataset.directory === "open" && page.treePane.dataset.desktopDirectory === "root",
              lend: (on) => page.immersiveNavigation?.lendDirectory(on),
              changed: (run) => new MutationObserver(run).observe(page.workspace, { attributeFilter: ["data-directory"] }),
            },
          },
        }
      : {}),
  });
}

function mountAssistantAndSurfaces(
  page: Shell,
  refs: ShellRefs,
  ui: ShellUi,
  barMenus: ReturnType<typeof createBarMenus>,
  itemTabs: string[],
  openObject: (subject: { kind: string; id: string }, beside?: boolean) => Promise<boolean>,
  workLine: ReturnType<typeof globalThis.molisWorkHomeView.installWorkBar> | undefined,
  shared: {
    interaction: ReturnType<typeof mountHomeAndDeferred>["interaction"];
    receipts: ReturnType<typeof mountHomeAndDeferred>["receipts"];
  },
) {
  const { route, readText, project, editing, tabWorkspace: tw } = page;
  const { showToast } = editing;
  const positionRead: NonNullable<Host["positionRead"]> = (path, body, signal) =>
    molisWorkRequest(route(path), { body, signal });
  refs.assistantIsland = createAssistant({
    translate: readText,
    showToast,
    route,
    headers: () => molisWorkControlHeaders(),
    interaction: shared.interaction,
    receipts: shared.receipts,
    records: refs.workRecords ?? undefined,
    positions: refs.projectPositions ?? undefined,
    positionRead,
    lineFocus: (subject) => workLine?.focus(subject),
    lineEvent: (subject) => workLine?.event(subject) || null,
    lineEvents: workLine ? () => workLine.events() : undefined,
    linePlaced: (task) => workLine?.placed(task) || "",
    lineWaiting: () => workLine?.waiting() || [],
    lineWaitingGo: (key) => workLine?.goWaiting(key),
    linePlace: (subject) => workLine?.place(subject),
    lineCard: workLine ? (slot, card) => workLine.card(slot, card as Parameters<typeof workLine.card>[1]) : undefined,
    lineConversation: (now) => workLine?.conversation(now),
    goHome: (block) => { refs.navigation?.openSurfaceEntry("home"); refs.projectHome?.show(block); },
    lineAttention: () => workLine?.conversation({}),
    openBeside: (plugin, id, title) => tw?.openBeside(plugin, id, title),
    openItem: (plugin, id, title, opened) => tw?.openItem(plugin, id, title, undefined, opened),
    pluginTitle: (plugin) => tw?.pluginTitle(plugin)!,
    project: { id: project.project_id, title: project.display_name },
    teamComposerDrafts: document.body.hasAttribute("data-team-composer-drafts"),
  });
  // A space that was just set up opens with its first task written in the input. Sending it stays the person's.
  const firstTask = readFirstTask(project.project_id);
  if (firstTask) void refs.assistantIsland?.offer(firstTask).then((settled) => { if (settled) forgetFirstTask(); });
  mountContext(
    {
      translate: readText,
      showToast,
      route,
      records: refs.workRecords ?? undefined,
      openSearch: (query) => refs.globalSearchPalette?.open(document.activeElement! as HTMLElement, query),
      publish: (item) => page.publishing?.publish(item) ?? null,
    },
    ui.toolbar,
    sideFrameFrom,
  );
  // Publishing (decision 105): from the personal space it is sent, in a project what was sent there is read.
  page.publishing = mountPersonalPublishing({
    route,
    menus: barMenus,
    showToast,
    openObject,
    kinds: (plugin) =>
      readClientPluginDirectory(document).flatMap((entry) =>
        !plugin || entry.id === plugin ? (entry.publishes ?? []) : [],
      ),
    changed: () => refs.directory?.draw(),
  });
  const placement = createPlacement({
    publishing: () => page.publishing,
    translate: readText,
    route,
    headers: () => molisWorkControlHeaders(),
    itemTabs,
    openItem: (plugin, id, title) => tw?.openItem(plugin, id, title!),
    openPluginRecord: (plugin, id) => tw?.openPluginRecord(plugin, id),
    openItemView: (plugin, view) => tw?.setItemView!(plugin, view!),
    closeItem: (...args) => tw?.closeItem!(...args),
    projectTitle: project.display_name,
  });
  globalThis.molisPlacement = placement;
  refs.references = mountProjectReferences({
    route,
    projectId: project.project_id,
    showToast,
    renderFilePreview: ui.renderFilePreview,
    changed: () => refs.directory?.draw(),
    openCopy: (open, title) => placement.openObject(open, title),
  });
  // The 「依据」 panel of a round's Skills (browser/skill-picks.ts): asked for by the Assistant's line and by Coding's through its frame.
  globalThis.molisWorkHomeView?.mountSkillPicks({
    project: project.project_id || null,
    card: (...args) => placement.card(...args),
  });
  // The mainline switcher, the shared Matters page and the optional contents sidebar.
  mountMainlineWidgets(page, refs, barMenus, openObject, workLine);
}

function bindPluginRepair(route: Route) {
  const restartWorkspace = document.querySelector<HTMLElement>("[data-tab-workspace]");
  document.addEventListener("submit", async (event) => {
    const form = event.target;
    const scope = (form as HTMLElement)?.dataset?.packageRepair;
    const stage = (form as HTMLElement)?.closest?.<HTMLElement>("[data-work-surface]");
    if (
      scope !== "project" ||
      !restartWorkspace?.contains(stage) ||
      !stage?.matches("[data-" + scope + '-plugin-unavailable="workbench"]') ||
      (form as HTMLElement).parentElement !== stage.firstElementChild
    )
      return;
    event.preventDefault();
    const button = (form as HTMLElement).querySelector<HTMLButtonElement>('button[type="submit"]')!,
      note = (form as HTMLElement).querySelector<HTMLElement>('[role="status"]')!;
    if (button.disabled) return;
    button.disabled = true;
    note.hidden = true;
    try {
      const body = JSON.parse((form as HTMLElement).dataset.installation!);
      const file = ((form as HTMLFormElement).elements as HTMLFormControlsCollection & { bundle: HTMLInputElement })
        .bundle?.files?.[0];
      if (file) {
        // [L5-02] Repair bundle travels inside the JSON request body and shares `SKILL_LIMITS.packageBytes` (64 MiB).
        if (file.size > SKILL_LIMITS.packageBytes) {
          throw Object.assign(
            new Error(
              globalThis.t.text("workbench.plugin-cli.error.bundle-invalid", {
                limit: SKILL_LIMITS.packageBytes / (1024 * 1024),
              }),
            ),
            { code: "plugin.package_too_large" },
          );
        }
        body.bundle = JSON.parse(await file.text());
      }
      // A package is installed in a partition (batch 109-3): its repair is that partition's door alone.
      const door = route("/api/plugin-trust/installed/repair");
      await molisWorkRequest(door, { body });
      const here = new URL(location.href);
      here.searchParams.set("openSurface", stage.dataset.workSurface!);
      location.assign(here.href);
    } catch (error) {
      const answer = (error && typeof error === "object" ? error : {}) as {
        code?: unknown;
        callId?: unknown;
        recovery?: unknown;
      };
      const fallback = globalThis.t.text("workbench.unavailable-plugin-stage.restore-failed");
      const shown =
        answer.code === "plugin.install_replaced"
          ? Object.assign(
              new Error(globalThis.t.text("workbench.unavailable-plugin-stage.installation-changed")),
              typeof answer.callId === "string" ? { callId: answer.callId } : {},
              typeof answer.recovery === "string" ? { recovery: answer.recovery } : {},
            )
          : error;
      molisWorkRequest.show(note, shown, fallback);
      note.hidden = false;
      button.disabled = false;
    }
  });
}

function createShellPage(refs: ShellRefs) {
  const readText = globalThis.t.text;
  const q = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  const project = {
    project_id: document.body.dataset.projectId || "",
    display_name: document.body.dataset.projectTitle || "",
  };
  const workspace = q("[data-workspace]");
  const treePane = q("[data-directory-pane]");
  const treeResizer = q("[data-tree-resizer]");
  const desktopDirectoryPanels = [...document.querySelectorAll<HTMLElement>("[data-directory-panel]")];
  const desktopWorkSurfaces = [...document.querySelectorAll<HTMLElement>("[data-work-surface]")];
  const toast = q("[data-toast]");
  const routePrefix = document.body.dataset.routePrefix || "";
  const route = (pathname: string) => routePrefix + pathname;
  const api: DeferredHost["api"] = (pathname, method, body, fallback) =>
    molisWorkRequest(route(pathname), { method, body: body ?? undefined, fallback });
  const localPathname = () =>
    routePrefix && location.pathname.startsWith(routePrefix)
      ? location.pathname.slice(routePrefix.length) || "/"
      : location.pathname;
  const uiScope = document.body.dataset.boardView || "current";
  const storageKey = "molis-work-ui:" + project.project_id + ":" + uiScope;
  let saveTimer: ReturnType<typeof setTimeout>;
  const queueSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => refs.documents?.saveUiState(), 120);
  };
  // Navigation, editing and persistence call one another after mounting. Resolve their
  // ports on use so the page can install its listeners in the same order as before.
  const page: Shell = {
    desktopDirectoryPanels,
    desktopWorkSurfaces,
    queueSave,
    uiScope,
    localPathname,
    route,
    workspace,
    treePane,
    toast,
    project,
    readText,
    treeResizer,
    storageKey,
    activeDesktopSurface: document.body.dataset.desktopSurface || "home",
    desktopSurfaceScroll: {},
    navigatorView: "list",
    tabWorkspace: null,
    publishing: null,
    get workRecords() {
      return refs.workRecords;
    },
    get navigation() {
      return refs.navigation!;
    },
    get editing() {
      return refs.editing!;
    },
    get documents() {
      return refs.documents!;
    },
    get deferredClients() {
      return refs.deferredClients;
    },
    get immersiveNavigation() {
      return refs.immersiveNavigation;
    },
    get pluginWorkbench() {
      return refs.pluginWorkbench;
    },
    get materialsStage() {
      return refs.materialsStage;
    },
    get pageLifetime() {
      return refs.pageLifetime!;
    },
    get assistantIsland() {
      return refs.assistantIsland!;
    },
    get projectHome() {
      return refs.projectHome;
    },
    get projectPositions() {
      return refs.projectPositions;
    },
  };
  return { page, api, routePrefix };
}

export function mountShell(ui: ShellUi) {
  takeOverFromOpening();
  const refs: ShellRefs = {
    workRecords: null,
    navigation: null,
    editing: null,
    documents: null,
    deferredClients: null,
    immersiveNavigation: null,
    pluginWorkbench: null,
    materialsStage: null,
    pageLifetime: null,
    assistantIsland: null,
    projectHome: null,
    projectPositions: null,
    projectStarts: null,
    globalSearchPalette: null,
    settingsDirectory: null,
    directory: null,
    references: null,
  };
  const { page, api, routePrefix } = createShellPage(refs);
  const { workspace, treePane, desktopDirectoryPanels, desktopWorkSurfaces, route, readText, project } = page;
  bindSideMainOpen(() => page.tabWorkspace);
  const settingsReturn = createSettingsReturn({
    projectId: project.project_id,
    prefix: routePrefix,
    tabWorkspace: () => page.tabWorkspace,
    showToast: (...args) => refs.editing!.showToast(...args),
    setDirectory: (...args) => refs.navigation!.setDesktopDirectory(...args),
  });
  const nav = (refs.navigation = createNavigation(page));
  const editing = (refs.editing = createEditing(page, createTabWorkspace));
  const docs = (refs.documents = createDocuments(page));
  const tw = page.tabWorkspace;
  bindEvents(page);
  const itemTabs = objectTabs(document);
  ui.relay();
  const pageLifetime = (refs.pageLifetime = ui.mountPluginClient(document.body)!);

  const immNav = (refs.immersiveNavigation = createImmersiveNavigation({
    workspace,
    treePane,
    canonicalSurface: nav.canonicalSurface,
    getSurface: () => page.activeDesktopSurface,
    setMobileView: (...args) => editing.setMobileView(...args),
    saveUiState: () => docs.saveUiState(),
    directoryShown: () => refs.directory?.refresh(true),
  }));
  // Adding a plugin to the project or taking it away changes the page in place (the switcher's buttons and the market's both).
  const pluginMembership = createMembership({
    route,
    translate: readText,
    projectId: project.project_id,
    saveUiState: docs.saveUiState,
    showToast: editing.showToast,
    leavePlugin: (plugin) => tw?.leavePlugin?.(plugin) === true,
    trackSurface: (node) => {
      if (!desktopWorkSurfaces.includes(node)) desktopWorkSurfaces.push(node);
    },
    untrackSurface: (node) => {
      const at = desktopWorkSurfaces.indexOf(node);
      if (at >= 0) desktopWorkSurfaces.splice(at, 1);
    },
    // A plugin's section of the directory came or went: the page's list of panels is what is there now, and where the directory
    // stands is checked against it (a directory that went falls back to the root).
    directoryChanged: () => {
      desktopDirectoryPanels.splice(
        0,
        desktopDirectoryPanels.length,
        ...document.querySelectorAll<HTMLElement>("[data-directory-panel]"),
      );
      nav.setDesktopDirectory(treePane?.dataset.desktopDirectory || "root", false, false);
    },
    leaveSettingsSection: (section) => refs.settingsDirectory?.leave?.(section),
  });
  refs.pluginWorkbench = createPluginWorkbench({
    mountPluginClient: ui.mountPluginClient,
    membership: pluginMembership,
    route,
    translate: readText,
    projectId: project.project_id,
    setSurface: (surface) => {
      nav.setDesktopDirectory("artifacts", false, false);
      nav.setDesktopWorkSurface(surface);
    },
    openTabItem: (plugin, id, title, mode) => tw?.openItem(plugin, id, title!, undefined, mode),
    saveUiState: docs.saveUiState,
    setMobileView: editing.setMobileView,
    openPlugin: (plugin) => tw?.openPlugin(plugin),
  });
  bindNavigation();
  installVoicePort();
  const barMenus = createBarMenus(document.querySelector<HTMLElement>("[data-work-bar]")!);
  mountPluginPanel(barMenus, {
    membership: pluginMembership,
    openBeside: (plugin) => tw?.openBeside(plugin),
    startEntries: () => refs.projectStarts,
  });
  globalThis.molisWorkHomeView?.mountJotPanel(barMenus);
  trackWindowActive();
  installSpatialTransfer();
  refs.directory = mountDirectory(page, () => page.publishing?.directory ?? refs.references);
  const openObject = createOpenObject(page);
  const workLine = mountWorkLineAndSearch(page, refs, ui, itemTabs, openObject);
  const shared = mountHomeAndDeferred(page, refs, ui, barMenus, api, openObject);
  mountAssistantAndSurfaces(page, refs, ui, barMenus, itemTabs, openObject, workLine, shared);
  ui.connectors();
  bindSync();
  refs.settingsDirectory = createSettingsDirectory({
    translate: readText,
    setDirectory: (...args) => nav.setDesktopDirectory(...args),
    setExclusive: (surface) => tw?.setExclusive(surface),
    closeCover: () => tw?.closeCover?.(),
    openCover: (kind) => tw?.openCover?.(kind),
    noteCover: (kind, place, replace) => tw?.noteCover?.(kind, place, replace),
    registerCover: (kind, open) => tw?.registerCover?.(kind, open),
    hideDirectory: () => immNav?.hideDirectory(),
    showToast: editing.showToast,
    projectId: project.project_id,
    returns: settingsReturn,
    coverKind: () => tw?.exclusive?.() || null,
  });
  restoreShellSession(page, refs);
  bindSetupSave({
    route,
    title: project.display_name ?? "",
    state: () => tw?.state?.() ?? null,
    titleOf: (plugin) => tw?.pluginTitle?.(plugin) ?? "",
    close: () => barMenus.close(false),
    failed: (problem) => editing.showToast(molisWorkRequest.text(problem), true),
  });
  bindProjectReferenceDialog(route, pageLifetime);
  bindPluginRestart(route, pluginMembership);
  bindPluginRepair(route);
}
