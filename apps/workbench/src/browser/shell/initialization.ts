import type { SearchReferencesResponse } from "@molis-ai/molis-work-contracts/services/search";
import type { Host, Subject } from "../assistant/types.js";
import { readClientPluginDirectory } from "../../client-directory.js";
import type { FrameScope } from "../plugin-frame/types.js";
import type { DeferredHost, Records, Route, ShellUi } from "./ports.js";
import { mountAttention } from "./attention.js";
import { createDeferredClients } from "./deferred-plugin-client.js";
import { createMembership } from "./plugin-membership.js";
import { createImmersiveNavigation } from "./immersive-navigation.js";
import { bindPluginNotifications } from "./plugin-notifications.js";
import { createSettingsDirectory } from "./settings-directory.js";
import { createGlobalSearch } from "./global-search.js";
import { createHomeOffers } from "./home-offers.js";
import { createPlacement } from "./placement.js";
import { createPluginWorkbench } from "./plugin-workbench.js";
import { bindNavigation } from "./navigation-presentation.js";
import { createBarMenus } from "./bar-menus.js";
import { mountPersonalPublishing, type PersonalPublishing } from "../publishing/personal.js";
import type { DirectoryPublishing } from "../publishing/ports.js";
import { mountProjectReferences } from "../publishing/references.js";
import { mountPluginPanel } from "./plugin-panel.js";
import { trackWindowActive } from "./window-active.js";
import { createBarTools } from "./bar-tools.js";
import { installSpatialTransfer } from "./spatial-transfer.js";
import { mountDirectory } from "./directory-entry.js";
import { mount as mountContext } from "../contextual/entry.js";
import { sideFrameFrom } from "./pane-messages.js";
import { createAssistant } from "../assistant/island.js";
import { createSettingsReturn } from "../settings-return.js";
import { workRecordsFactory } from "./work-records.js";
import { bindSync } from "../settings/sync/loader.js";
import { mountFiles } from "../side-tools/files/entry.js";
import { mountMaterialsStage } from "../materials/stage.js";
import { materialsReader } from "../materials/reader.js";
import { SKILL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { WORK_SURFACE } from "@molis-ai/molis-work-contracts/platform/object-link";
import { createNavigation } from "./navigation-surfaces.js";
import { createEditing } from "./editing-graph.js";
import { createDocuments } from "./documents-state.js";
import { bindEvents } from "./events.js";

export interface Shell {
  readonly navigation: ReturnType<typeof createNavigation>;
  readonly workRecords: Records | null;
  readonly editing: ReturnType<typeof createEditing>;
  readonly documents: ReturnType<typeof createDocuments>;
  readonly desktopDirectoryPanels: HTMLElement[];
  readonly desktopWorkSurfaces: HTMLElement[];
  activeDesktopSurface: string;
  tabWorkspace: ReturnType<typeof import("./tab-workspace.js").createTabWorkspace> | null;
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

export const objectTabs = (doc: Document) => [
  "materials",
  ...readClientPluginDirectory(doc)
    .filter((entry) => entry.accepts_objects)
    .map((entry) => entry.id),
];

export function fileOpener(itemTabs: readonly string[], tabs: () => Shell["tabWorkspace"]) {
  return (plugin: string, id: string, title: string) =>
    itemTabs.includes(plugin) ? tabs()?.openItem(plugin, id, title) : tabs()?.openPluginRecord(plugin, id);
}

export function mountShell(ui: ShellUi) {
  const readText = globalThis.t.text;
  const q = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  const project = { project_id: document.body.dataset.projectId || "", display_name: document.body.dataset.projectTitle || "" };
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
    routePrefix && location.pathname.startsWith(routePrefix) ? location.pathname.slice(routePrefix.length) || "/" : location.pathname;
  const uiStorageKey = "molis-work-ui:" + project.project_id;
  let immersiveNavigation: Shell["immersiveNavigation"] = null;
  // A side view's own frame cannot reach the tab workspace: its "open on the stage" (expand, review grants) posts here,
  // from the side frame only, with the asking plugin as the origin so the workbench does not send it back to the side.
  addEventListener("message", (event) => {
    if (event.origin !== location.origin || event.data?.type !== "molis:side-main-open") return;
    const from = event.data.from,
      plugin = event.data.plugin,
      itemId = event.data.itemId,
      title = event.data.title;
    if (
      typeof from !== "string" ||
      !WORK_SURFACE.test(from) ||
      typeof plugin !== "string" ||
      !WORK_SURFACE.test(plugin) ||
      typeof itemId !== "string" ||
      !itemId ||
      itemId.length > 1000 ||
      (title !== undefined && (typeof title !== "string" || title.length > 1000))
    )
      return;
    const source = event.source;
    if (
      !source ||
      ![...document.querySelectorAll<HTMLIFrameElement>("#side-panel iframe[data-side-frame]")].some(
        (frame) => frame.contentWindow === source,
      )
    )
      return;
    page.tabWorkspace?.openItem(plugin, itemId, title, undefined, { from });
  });
  const settingsReturn = createSettingsReturn({
    projectId: project.project_id,
    prefix: routePrefix,
    tabWorkspace: () => page.tabWorkspace,
    showToast: (...args) => editing.showToast(...args),
    setDirectory: (...args) => navigation.setDesktopDirectory(...args),
  });
  let projectHome: Shell["projectHome"] = null,
    projectPositions: Shell["projectPositions"] = null,
    projectStarts: ReturnType<typeof globalThis.molisWorkHomeView.mountStartEntries> | null = null,
    materialsStage: Shell["materialsStage"] = null;
  let pluginWorkbench: Shell["pluginWorkbench"] = null;
  let globalSearchPalette: ReturnType<typeof createGlobalSearch> = null;
  let assistantIsland: Shell["assistantIsland"] = null;
  let deferredClients: Shell["deferredClients"] = null;
  let pageLifetime: Shell["pageLifetime"];
  let saveTimer: ReturnType<typeof setTimeout>;
  const queueSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveUiState(), 120);
  };

  let desktopCompanionActive = document.body.dataset.desktopShell === "true" && matchMedia("(max-width: 760px)").matches;
  const uiScope = document.body.dataset.boardView || "current";
  const storageKey = uiStorageKey + ":" + uiScope;

  // Navigation, editing and persistence call one another after mounting. Resolve their
  // ports on use so the page can install its listeners in the same order as before.
  let workRecords: Records | null = null;
  const page: Shell = {
    get workRecords() {
      return workRecords;
    },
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
    get navigation() {
      return navigation;
    },
    get editing() {
      return editing;
    },
    get documents() {
      return documents;
    },
    tabWorkspace: null,
    publishing: null,
    get deferredClients() {
      return deferredClients;
    },
    get immersiveNavigation() {
      return immersiveNavigation;
    },
    get pluginWorkbench() {
      return pluginWorkbench;
    },
    get materialsStage() {
      return materialsStage;
    },
    get pageLifetime() {
      return pageLifetime;
    },
    get assistantIsland() {
      return assistantIsland;
    },
    get projectHome() {
      return projectHome;
    },
    get projectPositions() {
      return projectPositions;
    },
  };
  const navigation = createNavigation(page);
  const editing = createEditing(page);
  const documents = createDocuments(page);
  const { saveUiState } = documents;
  bindEvents(page);
  const itemTabs = objectTabs(document);
  const { mountPluginClient, renderFilePreview } = ui;
  ui.relay();
  pageLifetime = mountPluginClient(document.body)!;

  immersiveNavigation = createImmersiveNavigation({
    workspace,
    treePane,
    canonicalSurface: navigation.canonicalSurface,
    getSurface: () => page.activeDesktopSurface,
    setMobileView: (...args) => editing.setMobileView(...args),
    saveUiState: () => saveUiState(),
    directoryShown: () => directory?.refresh(true),
  });
  // Adding a plugin to the project or taking it away changes the page in place (the switcher's buttons and the market's both).
  const pluginMembership = createMembership({
    route,
    translate: readText,
    projectId: project.project_id,
    saveUiState,
    showToast: editing.showToast,
    leavePlugin: (plugin) => page.tabWorkspace?.leavePlugin?.(plugin) === true,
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
      desktopDirectoryPanels.splice(0, desktopDirectoryPanels.length, ...document.querySelectorAll<HTMLElement>("[data-directory-panel]"));
      navigation.setDesktopDirectory(treePane?.dataset.desktopDirectory || "root", false, false);
    },
    leaveSettingsSection: (section) => settingsDirectory?.leave?.(section),
  });
  pluginWorkbench = createPluginWorkbench({
    mountPluginClient,
    membership: pluginMembership,
    route,
    translate: readText,
    projectId: project.project_id,
    setSurface: (surface) => {
      navigation.setDesktopDirectory("artifacts", false, false);
      navigation.setDesktopWorkSurface(surface);
    },
    openTabItem: (plugin, id, title, mode) => page.tabWorkspace?.openItem(plugin, id, title!, undefined, mode),
    saveUiState,
    setMobileView: editing.setMobileView,
    openPlugin: (plugin) => page.tabWorkspace?.openPlugin(plugin),
    executors: () => assistantIsland?.executors?.() ?? null,
  });
  bindNavigation();
  const barMenus = createBarMenus(document.querySelector<HTMLElement>("[data-work-bar]")!);
  mountPluginPanel(barMenus, {
    membership: pluginMembership,
    openBeside: (plugin) => page.tabWorkspace?.openBeside(plugin),
    startEntries: () => projectStarts,
  });
  globalThis.molisWorkHomeView?.mountJotPanel(barMenus);
  createBarTools();
  trackWindowActive();
  installSpatialTransfer();
  let references: DirectoryPublishing | null = null;
  const directory = mountDirectory(page, () => page.publishing?.directory ?? references);
  // An object named by reference (an address written by objectLink, a result named on a card): its owner's reader says where it opens (the object-open action).
  const openObject = (subject: { kind: string; id: string }) =>
    molisWorkRequest<{ target?: { kind: string; surface: string; id?: string; title: string } }>(route("/api/mainline/open"), {
      body: { subject },
    })
      .then((found) => {
        const to = found && found.target;
        if (!to) {
          editing.showToast(readText("workbench.initialization.object-has-no-page"));
          return false;
        }
        if (to.kind === "surface" || !to.id) navigation.openSurfaceEntry(to.surface);
        else page.tabWorkspace?.openItem(to.surface, to.id, to.title);
        return true;
      })
      .catch((error) => {
        editing.showToast(error, true);
        return false;
      });
  {
    const asked = new URL(location.href),
      kind = asked.searchParams.get("openObject"),
      id = asked.searchParams.get("openItem");
    if (kind && id && !asked.searchParams.has("openPlugin")) {
      asked.searchParams.delete("openObject");
      asked.searchParams.delete("openItem");
      history.replaceState(history.state, "", asked);
      void openObject({ kind, id });
    }
  }
  const workLine = globalThis.molisWorkHomeView?.installWorkBar({
    route,
    openObject,
    openEvent: (event, quiet) => assistantIsland?.openEvent(event, quiet),
    toNow: (quiet) => assistantIsland?.toNow(quiet),
    parked: (subject) => assistantIsland?.parked(subject),
    dialog: (open) => assistantIsland?.dialog(open),
    subtasks: () =>
      (assistantIsland?.subtasks() || []) as ReturnType<
        NonNullable<Parameters<typeof globalThis.molisWorkHomeView.installWorkBar>[0]["subtasks"]>
      >,
    openSubtask: (key) => assistantIsland?.openSubtask(key),
    attention: () => assistantIsland?.attention() || [],
    openAttention: (from, only) => assistantIsland?.openAttention(from, only as Subject[]),
    placeName: () => project.display_name || "",
    // What is in front in the focused pane: an object's tab, a surface's own page, or a system view; null under a cover.
    front: () => {
      const tabs = page.tabWorkspace?.state?.(),
        pane = tabs && !tabs.exclusive ? tabs.panes.find((entry) => entry.id === tabs.focusedPaneId) || tabs.panes[0] : null;
      if (!pane) return null;
      const tab = pane.tabs.find((entry) => entry.id === pane.activeTabId);
      return tab
        ? tab.kind === "system"
          ? { owner: tab.owner!, id: tab.itemId! }
          : { surface: tab.plugin, id: tab.itemId || "" }
        : { surface: pane.viewPlugin || "", id: "" };
    },
    positions: () => projectPositions,
    positionRead: (path, body, signal) => molisWorkRequest(route(path), { body, signal }),
    openItem: (plugin, id, title) => page.tabWorkspace?.openItem(plugin, id, title),
    openSurface: (plugin) => navigation.openSurfaceEntry(plugin),
  });
  bindPluginNotifications({ projectId: project.project_id });
  // The main area's reader of the project's folders, where the side panel's 「在主区打开」 shows a file. Both places share one
  // copy of the design system's file preview and of the reader.
  const materialsKit = { renderFilePreview, materialsReader };
  // The materials picker (its own bundle) previews a file with the same reader.
  globalThis.molisWorkMaterials = materialsKit;
  materialsStage = mountMaterialsStage({ route, kit: materialsKit });
  // The side panel's file tab opens a file in its plugin the way system search does (specs/archive/side-panel P3): an
  // object's tab where the surface opens objects by id, else the record in the plugin's list.
  mountFiles({ readText, route, kit: materialsKit, openRecord: fileOpener(itemTabs, () => page.tabWorkspace) });
  workRecords = workRecordsFactory({
    route,
    current: () => {
      const tabs = page.tabWorkspace?.state?.(),
        pane = tabs && !tabs.exclusive ? tabs.panes.find((entry) => entry.id === tabs.focusedPaneId) || tabs.panes[0] : null;
      const tab = pane?.tabs.find((entry) => entry.id === pane.activeTabId),
        surface = tab && (tab.plugin || (tab.owner && "system:" + tab.owner));
      return surface ? { surface, id: tab.itemId || tab.kind } : null;
    },
  });
  globalSearchPalette = createGlobalSearch({
    translate: readText,
    itemTabs,
    records: workRecords,
    recordRoot: () => page.tabWorkspace?.recordRoot?.(),
    route,
    projectId: project.project_id,
    openPluginRecord: (plugin, id) => page.tabWorkspace?.openPluginRecord(plugin, id),
    openPlugin: (plugin, view) => page.tabWorkspace?.openPlugin(plugin, view),
    askAssistant: (words) => assistantIsland?.ask(words),
    showToast: editing.showToast,
    setMobileView: (...args) => editing.setMobileView(...args),
    noteSearchActivity: (...args) => documents.noteSearchActivity(...args),
    openTabItem: (plugin, id, title, mode) => page.tabWorkspace?.openItem(plugin, id, title!, undefined, mode),
  });
  const positionOffers = createHomeOffers;
  // What each plugin lets a person begin, on its row of the start page (specs/screen-polish §八之二): the home's own read and click.
  const pluginPanel = document.querySelector<HTMLElement>("[data-plugin-panel]"),
    pluginCircle = document.querySelector<HTMLElement>('[data-bar-menu="plugins"]');
  projectStarts =
    project.project_id && pluginPanel && pluginCircle
      ? globalThis.molisWorkHomeView?.mountStartEntries({
          root: pluginPanel,
          read: (suffix, body, signal) => molisWorkRequest(route("/api/host/surface-home" + suffix), { method: "POST", body, signal }),
          navigationFrom: () => page.tabWorkspace?.positionNavigationFrom!(pluginCircle) ?? (() => false),
          receipt: editing.showToast,
          close: () => barMenus.close(),
        })
      : null;
  projectHome = globalThis.molisWorkHomeView?.mountHome({
    shown: () => pageLifetime.visible,
    read: (suffix, body, signal) => molisWorkRequest(route("/api/host/surface-home" + suffix), { method: "POST", body, signal }),
    navigationFrom: (source) => page.tabWorkspace?.homeNavigationFrom(source) ?? (() => false),
    market: () => page.tabWorkspace?.setExclusive("market"),
    picker: () => setTimeout(() => barMenus.open("plugins")),
    write: () => assistantIsland?.toNow(),
    settingsHref: (section) => route("/settings/" + section),
    offers: (offerHost) => positionOffers({ ...offerHost, records: workRecords }),
    projectKey: project.project_id,
    translate: readText,
    receipt: editing.showToast,
    changed: () => positionChanged(),
    offerApi: (path, method, body, signal) => molisWorkRequest(route(path), { method, body, signal }),
    routePrefix: route(""),
    headers: () => molisWorkControlHeaders(),
    words: (text, signal) => globalThis.molisWorkSurfaceText?.install(route("/api/ui/locales"), text, signal) ?? Promise.resolve(),
  });
  const positionChanged = () => {
    projectHome?.sync();
    page.tabWorkspace?.syncHomeClones?.();
    projectPositions?.invalidate();
    document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"));
  };
  {
    projectPositions = globalThis.molisWorkHomeView?.createPositionViews({
      shown: () => pageLifetime.visible,
      navigationFrom: (source) => page.tabWorkspace?.positionNavigationFrom!(source) ?? (() => false),
      changed: positionChanged,
      receipt: editing.showToast,
    });
    document.addEventListener("molis-work:plugins-changed", () => projectPositions?.invalidate());
    window.addEventListener("molis:assistant-effect", () => projectPositions?.invalidate());
  }
  const positionRead: NonNullable<Host["positionRead"]> = (path, body, signal) => molisWorkRequest(route(path), { body, signal });
  // The question and action cards' shared client: one copy for the Assistant and every plugin that shows them (A1, A2).
  // A reference field searches this project through search.references (T2); a pick is <kind> <id> for the SDK's questionAnswer.
  // The receipt under a supplement, the same way: one copy for the Assistant and every plugin that takes supplements (receipts 3c).
  const interaction = (
      (client) => (root: HTMLElement, host: Parameters<typeof client>[1]) =>
        client(root, {
          references: (source, query) =>
            molisWorkRequest<SearchReferencesResponse>(route("/api/search/references"), {
              body: { kinds: source.split(","), query },
              fallback: globalThis.t.text("workbench.initialization.search-not-available-right-now-try-again-later"),
            }).then((found) => ({
              items: found.candidates.map((item) => ({ value: item.kind + " " + item.id, label: item.label, meta: item.plugin_title })),
            })),
          ...host,
        })
    )(ui.interaction),
    receipts = ui.receipts(readText);
  deferredClients = createDeferredClients(
    {
      openView: (root, selection) => page.tabWorkspace?.openView!(root, selection),
      positionNavigationFrom: (source) => page.tabWorkspace?.positionNavigationFrom!(source) ?? (() => false),
      positionChanged,
      openBehind: (...args) => page.tabWorkspace?.openBehind!(...args),
      mountPluginClient,
      interaction,
      receipts,
      scope: pageLifetime,
      translate: readText,
      projectId: () => project.project_id,
      projectTitle: () => project.display_name,
      api,
      route,
      headers: () => molisWorkControlHeaders(),
      openItem: (...args) => page.tabWorkspace?.openItem(...args),
      openBeside: (...args) => page.tabWorkspace?.openBeside(...args),
      openPlugin: (...args) => page.tabWorkspace?.openPlugin(...args),
      setItemView: (plugin, view, paneId) => page.tabWorkspace?.setItemView!(plugin, view!, paneId),
      focusPane: (paneId) => page.tabWorkspace?.focusPane?.(paneId),
      hideDirectory: () => immersiveNavigation?.hideDirectory(),
      showToast: editing.showToast,
    },
    ui.packs,
  );
  document.addEventListener("click", (event) => {
    const btn = (event.target as HTMLElement)?.closest?.<HTMLElement>("[data-sessions-open-scope]");
    if (btn)
      void deferredClients
        .loadPlatformClient("sessions")
        .then(() =>
          globalThis.molisOpenSessionsScope?.(btn.dataset.sessionsOpenScope === "project_ai_read" ? "project_ai_read" : "tools", {
            overlay: !btn.closest<HTMLElement>('[data-work-surface="sessions"]'),
          }),
        )
        .catch((error) => {
          if ((error as { name?: string } | null)?.name !== "AbortError") editing.showToast(error, true);
        });
  });
  assistantIsland = createAssistant({
    translate: readText,
    showToast: editing.showToast,
    route,
    headers: () => molisWorkControlHeaders(),
    interaction,
    receipts,
    records: workRecords,
    positions: projectPositions,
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
    lineAttention: () => workLine?.conversation({ unread: false }),
    openBeside: (plugin, id, title) => page.tabWorkspace?.openBeside(plugin, id, title),
    openItem: (plugin, id, title) => page.tabWorkspace?.openItem(plugin, id, title),
    pluginTitle: (plugin) => page.tabWorkspace?.pluginTitle(plugin)!,
    project: { id: project.project_id, title: project.display_name },
    onExecutors: (partitionId, offers) => pluginWorkbench?.syncExecutors?.(partitionId, offers),
    teamComposerDrafts: document.body.hasAttribute("data-team-composer-drafts"),
  });
  mountContext(
    {
      translate: readText,
      showToast: editing.showToast,
      route,
      records: workRecords,
      openSearch: (query) => globalSearchPalette?.open(document.activeElement! as HTMLElement, query),
    },
    ui.toolbar,
    sideFrameFrom,
  );
  // Publishing (decision 105): from the personal space it is sent, in a project what was sent there is read.
  page.publishing = mountPersonalPublishing({
    route,
    menus: barMenus,
    showToast: editing.showToast,
    openObject,
    kinds: (plugin) => readClientPluginDirectory(document).flatMap((entry) => (!plugin || entry.id === plugin ? (entry.publishes ?? []) : [])),
    changed: () => directory?.draw(),
  });
  const placement = createPlacement({
    publishing: () => page.publishing,
    translate: readText,
    route,
    headers: () => molisWorkControlHeaders(),
    itemTabs,
    openItem: (plugin, id, title) => page.tabWorkspace?.openItem(plugin, id, title!),
    openPluginRecord: (plugin, id) => page.tabWorkspace?.openPluginRecord(plugin, id),
    openItemView: (plugin, view) => page.tabWorkspace?.setItemView!(plugin, view!),
    closeItem: (plugin, id) => page.tabWorkspace?.closeItem!(plugin, id),
    projectTitle: project.display_name,
  });
  globalThis.molisPlacement = placement;
  references = mountProjectReferences({
    route,
    projectId: project.project_id,
    showToast: editing.showToast,
    renderFilePreview,
    changed: () => directory?.draw(),
    openCopy: (open, title) => placement.openObject(open, title),
  });
  // The 「依据」 panel of a round's Skills (browser/skill-picks.ts): asked for by the Assistant's line and by Coding's through its frame.
  globalThis.molisWorkHomeView?.mountSkillPicks({ project: project.project_id || null, card: (...args) => placement.card(...args) });
  // Batch 37-2 mainline switcher, lightweight item First Page, and right-sidebar 「这件事的东西」.
  if (project.project_id && project.project_id !== "personal") {
    let mainlineSwitcherHandle: ReturnType<typeof globalThis.molisWorkMainline.mountMainlineSwitcher> | null = null;
    const workItemContentsHandle = globalThis.molisWorkMainline?.mountWorkItemContents?.({
      route,
      showToast: editing.showToast,
      openItem: (plugin, id, title) => page.tabWorkspace?.openItem(plugin, id, title),
      openBeside: (plugin, id, title) => page.tabWorkspace?.openBeside(plugin, id!, title),
      openObject,
      refreshMainline: () => mainlineSwitcherHandle?.refresh?.(true) ?? Promise.resolve(null),
    });
    globalThis.molisWorkMainline?.mountWorkItemPage?.({
      route,
      showToast: editing.showToast,
      openSurface: (surface) => navigation.openSurfaceEntry(surface),
      openItem: (plugin, id, title) => page.tabWorkspace?.openItem(plugin, id, title),
      startAssistant: () => assistantIsland?.toNow(),
      openContents: () =>
        document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "item-contents", focus: true }, cancelable: true })),
      refreshMainline: () => mainlineSwitcherHandle?.refresh?.(true) ?? Promise.resolve(null),
      openPickObject: (itemId) => workItemContentsHandle?.openPickObject?.(itemId),
    });
    mainlineSwitcherHandle = globalThis.molisWorkMainline?.mountMainlineSwitcher?.({
      projectId: project.project_id,
      route,
      showToast: editing.showToast,
      openHome: () => navigation.openSurfaceEntry("home"),
      menus: barMenus,
      openObject,
    });
  }
  ui.connectors();
  bindSync();
  const settingsDirectory = createSettingsDirectory({
    translate: readText,
    setDirectory: (...args) => navigation.setDesktopDirectory(...args),
    setExclusive: (surface) => page.tabWorkspace?.setExclusive(surface),
    closeCover: () => page.tabWorkspace?.closeCover?.(),
    openCover: (kind) => page.tabWorkspace?.openCover?.(kind),
    noteCover: (kind, place, replace) => page.tabWorkspace?.noteCover?.(kind, place, replace),
    registerCover: (kind, open) => page.tabWorkspace?.registerCover?.(kind, open),
    hideDirectory: () => immersiveNavigation?.hideDirectory(),
    showToast: editing.showToast,
    projectId: project.project_id,
    returns: settingsReturn,
    coverKind: () => page.tabWorkspace?.exclusive?.() || null,
  });
  addEventListener("popstate", () => {
    if (localPathname() === "/") {
      navigation.setDesktopDirectory("root", false, false);
      if (!navigation.openWorkbenchSurface("home")) navigation.setDesktopWorkSurface("home");
    }
  });
  addEventListener("pagehide", saveUiState);
  addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (globalSearchPalette?.handleKeyboard(event)) return;
  });
  addEventListener("resize", () => {
    const nextCompanionActive = document.body.dataset.desktopShell === "true" && matchMedia("(max-width: 760px)").matches;
    if (nextCompanionActive && !desktopCompanionActive) {
      if (workspace.dataset.workspaceMode === "graph") editing.setMobileView("document");
    }
    desktopCompanionActive = nextCompanionActive;
    editing.applyMobilePanePresence();
    documents.setTreeWidth(parseFloat(workspace.style.getPropertyValue("--tree-width")) || treePane.getBoundingClientRect().width, false);
  });

  documents.setTreeWidth(treePane.getBoundingClientRect().width, false);
  let restoredUi = false;
  let restoredMobileView = "";
  let resetTabLayout = false;
  for (const key of [uiStorageKey, ...["current", "archive", "trash"].map((view) => uiStorageKey + ":" + view)]) {
    try {
      const ui = JSON.parse(sessionStorage.getItem(key) || "null");
      if (
        ui &&
        (Object.hasOwn(ui, "feedTask") || Object.values(ui.feedPresets || {}).some((preset) => preset && Object.hasOwn(preset, "task")))
      ) {
        sessionStorage.removeItem(key);
        resetTabLayout = true;
      }
    } catch {
      /* Unreadable caches are ignored by the existing restore below. */
    }
  }
  try {
    const stored = JSON.parse(
      sessionStorage.getItem(storageKey) || (uiScope === "current" ? sessionStorage.getItem(uiStorageKey) : null) || "null",
    );
    if (stored) {
      documents.applyUiState(stored);
      restoredUi = true;
      restoredMobileView = stored.mobileView === "document" || stored.mobileView === "tree" ? stored.mobileView : "";
      sessionStorage.setItem(storageKey, JSON.stringify(stored));
    }
  } catch {
    /* Fall back to default view when persisted UI state is unreadable. */
  }
  if (!restoredUi) documents.openDefaultView();
  immersiveNavigation?.sync();
  const restoredNavigation =
    restoredUi && ["reload", "back_forward"].includes((performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming)?.type);
  const pageOwner = document.body.dataset.pageOwner || "";
  const pageAddressItem = document.body.dataset.pageAddressItem || "";
  const addressItem =
    pageOwner && pageAddressItem
      ? {
          plugin: pageOwner,
          itemId: pageAddressItem,
          title: document.body.dataset.pageAddressTitle || undefined,
          view: document.body.dataset.pageAddressView || undefined,
        }
      : null;
  const pageAddressed = Boolean(addressItem);
  const pageOwnsAddress = document.body.dataset.pageOwnsAddress === "true";
  page.tabWorkspace?.restore(addressItem && !restoredNavigation ? addressItem : null, resetTabLayout);
  const restoredExclusive = page.tabWorkspace?.state?.()?.exclusive;
  const settingsKind =
    restoredExclusive === "settings" || restoredExclusive === "project-settings"
      ? restoredExclusive
      : treePane?.dataset.desktopDirectory === "settings" || treePane?.dataset.desktopDirectory === "project-settings"
        ? treePane.dataset.desktopDirectory
        : "";
  if (settingsKind) {
    // A reload stays on the category (and the page inside it) the person was on: "<section>" or "<section> <address>".
    const [section, ...address] = (page.tabWorkspace?.coverPlace?.(settingsKind) || "").split(" ");
    const fetchPath = address.join(" ") || undefined;
    navigation.setDesktopDirectory(settingsKind, false, false);
    page.tabWorkspace?.setExclusive(settingsKind);
    if (settingsKind === "project-settings")
      void settingsDirectory?.loadProjectSection?.(section || settingsDirectory?.getProjectActive?.() || "general", fetchPath!);
    else void settingsDirectory?.loadSection?.(section || settingsDirectory?.getActive?.() || "appearance", fetchPath!);
  }
  if (!page.tabWorkspace && !pageOwnsAddress && !restoredNavigation) {
    navigation.setDesktopDirectory("root", false, false);
    navigation.setDesktopWorkSurface("home", false, false);
    saveUiState();
  }
  let initialHashTargetId = "";
  try {
    initialHashTargetId = decodeURIComponent(location.hash.slice(1));
  } catch {
    /* Ignore malformed URL hash fragment. */
  }
  if (!restoredUi && initialHashTargetId) void documents.revealDeepLinkFromId(initialHashTargetId);
  immersiveNavigation?.sync();
  page.tabWorkspace?.apply();
  if (addressItem && !restoredNavigation && page.tabWorkspace) {
    page.tabWorkspace.openItem(addressItem.plugin, addressItem.itemId, addressItem.title, addressItem.view);
  } else if (pageOwnsAddress && pageOwner && !restoredNavigation && page.tabWorkspace) {
    page.tabWorkspace.openPlugin(pageOwner);
  } else if (page.tabWorkspace && !pageOwnsAddress) {
    const navigationType = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming)?.type;
    if (navigationType !== "reload" && navigationType !== "back_forward") page.tabWorkspace.landAtProjectRoot!();
  }
  // The restored tab selects the plugin whose notices the shared attention read should include.
  mountAttention({
    translate: readText,
    route,
    projectId: project.project_id,
    openItem: (plugin, id, title) => page.tabWorkspace?.openItem(plugin, id, title!),
  });
  if (
    !(pageAddressed && !restoredNavigation) &&
    matchMedia("(max-width: 760px)").matches &&
    (restoredMobileView === "tree" || restoredMobileView === "document")
  ) {
    editing.setMobileView(restoredMobileView);
  }
  // An address the project does not have opens here (the server sends it with ?missing=): say so, then forget it.
  // An installed plugin opens only if this workbench actually rendered its stage.
  const askedSurface = new URLSearchParams(location.search).get("openSurface");
  if (
    askedSurface &&
    desktopWorkSurfaces.some(
      (stage) =>
        stage.dataset.workSurface === askedSurface &&
        (stage.dataset.installedPlugin || stage.querySelector<HTMLFormElement>("form[data-package-repair]")),
    )
  ) {
    const cleaned = new URL(location.href);
    cleaned.searchParams.delete("openSurface");
    history.replaceState(history.state, "", cleaned);
    setTimeout(() => {
      const entry = [...document.querySelectorAll<HTMLElement>("[data-work-surface-open]")].find(
        (el) => el.dataset.workSurfaceOpen === navigation.canonicalSurface(askedSurface),
      );
      if (entry) navigation.openSurfaceEntry(askedSurface, entry);
    }, 0);
  }
  const missingPage = new URLSearchParams(location.search).get("missing");
  if (missingPage) {
    editing.showToast(globalThis.t.text("workbench.initialization.page-does-not-exist-path", { path: missingPage }), true);
    const cleaned = new URL(location.href);
    cleaned.searchParams.delete("missing");
    history.replaceState(history.state, "", cleaned);
  }
  // A project reference (a file in the project that evidence points to) opens in an overlay here, never a new tab.
  const referenceDialog = document.querySelector<HTMLDialogElement>("[data-project-reference-dialog]");
  let referenceRequest: AbortController | null = null;
  referenceDialog?.addEventListener("close", () => {
    if (!referenceDialog.open) {
      referenceRequest?.abort();
      referenceRequest = null;
    }
  });
  pageLifetime.own(() => referenceRequest?.abort());
  referenceDialog?.addEventListener("click", (event) => {
    if ((event.target as HTMLElement)?.closest?.<HTMLElement>("[data-dialog-close]")) referenceDialog.close();
  });
  document.addEventListener("click", async (event) => {
    const link = (event.target as HTMLElement)?.closest?.<HTMLAnchorElement>("a[data-project-reference]");
    if (!link || !referenceDialog || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const href = link.getAttribute("href") || "";
    const url = href.startsWith("/api/") ? route(href) : href;
    referenceRequest?.abort();
    const request = new AbortController();
    referenceRequest = request;
    const body = referenceDialog.querySelector<HTMLElement>("[data-project-reference-body]")!;
    referenceDialog.querySelector<HTMLElement>("#project-reference-title")!.textContent =
      link.textContent.trim() || globalThis.t.text("workbench.initialization.project-reference");
    referenceDialog.querySelector<HTMLAnchorElement>("[data-project-reference-download]")!.href = url;
    body.textContent = globalThis.t.text("workbench.initialization.loading");
    if (!referenceDialog.open) referenceDialog.showModal();
    try {
      const text = await molisWorkRequest<string>(url, {
        as: "text",
        signal: request.signal,
        fallback: globalThis.t.text("workbench.initialization.project-reference-could-not-be-opened"),
      });
      if (referenceRequest === request && referenceDialog.open) body.textContent = text;
    } catch (error) {
      if (referenceRequest === request && referenceDialog.open && !request.signal.aborted)
        molisWorkRequest.show(body, error, globalThis.t.text("workbench.initialization.project-reference-could-not-be-opened"));
    }
  });
  const restartWorkspace = document.querySelector<HTMLElement>("[data-tab-workspace]");
  document.addEventListener("click", async (event) => {
    const button = (event.target as HTMLElement)?.closest?.<HTMLButtonElement>("button[data-project-plugin-restart]");
    const stage = button?.closest<HTMLElement>("[data-work-surface]"),
      parent = stage?.parentElement;
    const holder = parent?.matches("[data-tab-pane-body]") ? parent.parentElement?.parentElement : parent;
    const operation = button?.dataset.projectPluginRestart,
      pluginId = button?.dataset.restartPlugin;
    if (
      !button ||
      button.disabled ||
      !pluginId ||
      !["restart", "release-quarantine"].includes(operation!) ||
      !stage?.matches('[data-project-plugin-unavailable="workbench"]') ||
      button.parentElement !== stage.firstElementChild ||
      parent?.closest<HTMLElement>("[data-work-surface]") ||
      holder?.parentElement !== restartWorkspace ||
      !holder?.matches("[data-surface-pool], [data-tab-panes], [data-tab-exclusive]")
    )
      return;
    button.disabled = true;
    // Started again, the plugin's stage becomes what the server draws now, in place (no page reload).
    try {
      await molisWorkRequest(route("/api/plugins/" + encodeURIComponent(pluginId) + "/" + operation), {
        body: {},
        fallback: globalThis.t.text("workbench.initialization.couldn-t-change-plugin-state"),
      });
      await pluginMembership.restored(stage);
    } catch (reason) {
      const note = button.nextElementSibling;
      // A refused restart answers with the plugin's state, whose `message` the Host read from its dictionary in this reader's language.
      const answer = reason as { status?: number; callId?: unknown; recovery?: unknown; body?: { state?: { message?: unknown } } };
      const refused = answer.status === 409 && typeof answer.body?.state?.message === "string" && answer.body.state.message
        ? Object.assign(new Error(answer.body.state.message), typeof answer.callId === "string" ? { callId: answer.callId } : {},
          typeof answer.recovery === "string" ? { recovery: answer.recovery } : {}) : reason;
      molisWorkRequest.show(note!, refused, globalThis.t.text("workbench.initialization.couldn-t-change-plugin-state"));
      (note as HTMLElement).hidden = false;
      button.disabled = false;
    }
  });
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
      const file = ((form as HTMLFormElement).elements as HTMLFormControlsCollection & { bundle: HTMLInputElement }).bundle?.files?.[0];
      if (file) {
        // [L5-02] Repair bundle travels inside the JSON request body and shares `SKILL_LIMITS.packageBytes` (64 MiB).
        if (file.size > SKILL_LIMITS.packageBytes) {
          throw Object.assign(
            new Error(globalThis.t.text("workbench.plugin-cli.error.bundle-invalid", { limit: SKILL_LIMITS.packageBytes / (1024 * 1024) })),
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
