import { stringItems } from "@molis-ai/molis-work-contracts/platform/json";
import { pluginsOn } from "../browser-utils.js";
import { settingsPath } from "../settings/assets.js";
import { subscribeShellEvents } from "../shell-event-stream.js";
import type { MembershipHost, Route, ShowToast } from "./ports.js";
import { requestTransfer } from "./spatial-transfer.js";

interface ProjectPlugins {
  revision: string;
  plugins: string[];
  switched_off?: string[];
}
interface MembershipFailure {
  code: string;
  body?: { details?: { committed?: boolean; membership?: ProjectPlugins; committed_membership?: ProjectPlugins } };
}

const SETTINGS_LISTS = ["settings", "project-settings"];
// What the client owns on a tile (being asked, busy, retained-data badge) is left alone; everything else follows the server.
const TILE_CLIENT_CLASSES = ["is-confirming", "is-busy", "is-retained"];

const railOf = (root: Document = document) => root.querySelector<HTMLElement>(".plugin-rail-items");
const tilesOf = (root: Document = document) => [
  ...(railOf(root)?.querySelectorAll<HTMLElement>(".plugin-rail-tile") || []),
];
const tileOf = (id: string, root: Document = document) =>
  tilesOf(root).find((tile) => tile.dataset.pluginTile === id) || null;
const ownedPlugins = (root: Document = document) =>
  new Set(
    tilesOf(root)
      .filter((tile) => !tile.classList.contains("is-available"))
      .map((tile) => tile.dataset.pluginTile!),
  );
const pluginNameOf = (id: string) =>
  tileOf(id)?.querySelector<HTMLElement>(".plugin-rail-item > span")?.textContent || id;
// A stage is a surface not inside another one, on both sides: one a plugin's stage hosts sits in that stage, not directly in the pool.
const isTopLevelStage = (node: HTMLElement) => !node.parentElement?.closest<HTMLElement>("[data-work-surface]");
const poolStagesOf = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLElement>("[data-surface-pool] [data-work-surface]")].filter(isTopLevelStage);
const settingsRowsOf = (root: ParentNode, list: string) => [
  ...root.querySelectorAll<HTMLElement>('[data-directory-panel="' + list + '"] [data-settings-section]'),
];

function syncAttrs(live: Element, next: Element, keep: string[] = []) {
  for (const attr of [...live.attributes])
    if (!keep.includes(attr.name) && !next.hasAttribute(attr.name)) live.removeAttribute(attr.name);
  for (const attr of [...next.attributes])
    if (!keep.includes(attr.name) && live.getAttribute(attr.name) !== attr.value)
      live.setAttribute(attr.name, attr.value);
}

function patchTile(live: HTMLElement, next: HTMLElement) {
  const classes = new Set([...live.classList].filter((name) => TILE_CLIENT_CLASSES.includes(name)));
  next.classList.forEach((name) => {
    if (!TILE_CLIENT_CLASSES.includes(name)) classes.add(name);
  });
  live.className = [...classes].join(" ");
  syncAttrs(live, next, ["class"]);
  const entry = live.querySelector<HTMLElement>(":scope > .plugin-rail-item"),
    entryNext = next.querySelector<HTMLElement>(":scope > .plugin-rail-item");
  if (entry && entryNext) syncAttrs(entry, entryNext, ["class", "tabindex"]);
  const buttons = [...live.querySelectorAll<HTMLElement>(":scope > .plugin-rail-ops > button")],
    buttonsNext = [...next.querySelectorAll<HTMLElement>(":scope > .plugin-rail-ops > button")];
  buttons.forEach((button, index) => {
    const mate = buttonsNext[index];
    if (!mate) return;
    syncAttrs(button, mate, ["class"]);
    button.className = mate.className;
    const words = button.querySelector<HTMLElement>(".mw-sr-only"),
      wordsNext = mate.querySelector<HTMLElement>(".mw-sr-only");
    if (words && wordsNext) words.textContent = wordsNext.textContent;
  });
}

function patchTiles(next: Document) {
  const container = railOf(),
    incoming = railOf(next);
  if (!container || !incoming) return;
  const live = new Map(tilesOf().map((tile) => [tile.dataset.pluginTile, tile]));
  const desired = [...incoming.children].map((mate) => {
    const tile = live.get((mate as HTMLElement).dataset.pluginTile);
    if (!tile) return document.importNode(mate, true);
    live.delete(tile.dataset.pluginTile);
    patchTile(tile, mate as HTMLElement);
    return tile;
  });
  for (const stale of live.values()) stale.remove();
  let cursor = container.firstElementChild;
  for (const node of desired) {
    if (cursor === node) cursor = cursor.nextElementSibling;
    else container.insertBefore(node, cursor);
  }
}

// The stage pages that came with a plugin are put in the pool (they load their client when first shown, as every deferred
// page does); the ones that went with a plugin are taken out. Pages the page already has are never replaced.
function patchStages(next: Document, came: string[], gone: string[], host: MembershipHost) {
  const livePool = document.querySelector<HTMLElement>("[data-surface-pool]");
  if (!livePool) return;
  const stageKey = (node: HTMLElement) =>
    node.dataset.pluginOwner && node.dataset.pluginContribution && node.dataset.pluginSurface
      ? [node.dataset.pluginOwner, node.dataset.pluginContribution, node.dataset.pluginSurface].join(":")
      : node.dataset.workSurface;
  const ownerStages = (root: ParentNode, id: string) =>
    [...root.querySelectorAll<HTMLElement>("[data-work-surface]")].filter((node) =>
      node.dataset.pluginSlot === "workbench.main"
        ? node.dataset.pluginOwner === id
        : isTopLevelStage(node) && (node.dataset.pluginOwner === id || node.dataset.installedPlugin === id),
    );
  for (const id of gone) {
    const keys = new Set(ownerStages(next, id).map(stageKey));
    ownerStages(document, id).forEach((node) => {
      if (!keys.has(stageKey(node))) {
        host.untrackSurface?.(node);
        node.remove();
      }
    });
  }
  for (const id of came) {
    const keys = new Set(ownerStages(document, id).map(stageKey));
    for (const theirs of ownerStages(next, id)) {
      if (keys.has(stageKey(theirs))) continue;
      const node = document.importNode(theirs, true);
      livePool.append(node);
      host.trackSurface?.(node);
      keys.add(stageKey(node));
    }
  }
}

/**
 * A plugin that stays, in another version of itself: its page is asked for by the installation it was drawn for, and the one before is gone.
 * What is not open takes the new page; what is open is told by its own frame, and asks for the new one the next time.
 */
function patchReplacedStages(next: Document, host: MembershipHost): string[] {
  const livePool = document.querySelector<HTMLElement>("[data-surface-pool]"),
    replaced: string[] = [];
  for (const theirs of poolStagesOf(next)) {
    const { workSurface: surface, pluginPageSource: source } = theirs.dataset;
    if (!surface || !source) continue;
    for (const mine of document.querySelectorAll<HTMLElement>(
      `[data-work-surface="${CSS.escape(surface)}"][data-plugin-page-source]:not([data-pane-clone])`,
    )) {
      if (mine.dataset.pluginPageSource === source) continue;
      if (!replaced.includes(surface)) replaced.push(surface);
      if (mine.parentElement !== livePool) {
        mine.dataset.pluginPageSource = source;
        continue;
      }
      const node = document.importNode(theirs, true);
      host.untrackSurface?.(mine);
      mine.replaceWith(node);
      host.trackSurface?.(node);
    }
  }
  return replaced;
}

// The sections a plugin has in the directory (Feed's, with its source directory), keyed by plugin; each goes where the server puts it.
function patchSections(next: Document) {
  const scroll = document.querySelector<HTMLElement>(".directory-content-scroll");
  if (!scroll) return;
  const sectionsOf = (root: ParentNode) =>
    [...(root.querySelector<HTMLElement>(".directory-content-scroll")?.children || [])].filter(
      (node): node is HTMLElement => !!(node as HTMLElement).dataset?.pluginSection,
    );
  const theirs = sectionsOf(next);
  const has = (list: HTMLElement[], key: string) => list.some((node) => node.dataset.pluginSection === key);
  sectionsOf(document).forEach((node) => {
    if (!has(theirs, node.dataset.pluginSection!)) node.remove();
  });
  theirs.forEach((node, index) => {
    if (has(sectionsOf(document), node.dataset.pluginSection!)) return;
    const later = theirs
      .slice(index + 1)
      .map((other) => sectionsOf(document).find((mine) => mine.dataset.pluginSection === other.dataset.pluginSection))
      .find(Boolean);
    scroll.insertBefore(document.importNode(node, true), later || null);
  });
}

// The rows of the settings lists a plugin brings (Coding's), per list and keyed by section; each goes where the server puts it,
// an in-place upgrade or title change updates the row and invalidates its cached panel, and a row that went falls back to its first.
function patchSettingsRows(next: Document, host: MembershipHost) {
  const rowStamp = (row: HTMLElement) =>
    [
      row.dataset.settingsGeneration || "",
      row.dataset.settingsDigest || "",
      row.dataset.settingsAddressQuery || "",
      row.dataset.settingsAddressHash || "",
    ].join("\0");
  const rowLabel = (row: HTMLElement) =>
    (row.querySelector<HTMLElement>(".mw-dir-row__headline strong")?.textContent ?? row.textContent ?? "").trim();
  const left = new Set<string>();
  for (const list of SETTINGS_LISTS) {
    const theirs = settingsRowsOf(next, list);
    const has = (rows: HTMLElement[], key: string) => rows.some((row) => row.dataset.settingsSection === key);
    settingsRowsOf(document, list).forEach((row) => {
      if (!has(theirs, row.dataset.settingsSection!)) {
        left.add(row.dataset.settingsSection!);
        row.remove();
      }
    });
    theirs.forEach((row, index) => {
      const mine = settingsRowsOf(document, list);
      const key = row.dataset.settingsSection;
      const existing = mine.find((other) => other.dataset.settingsSection === key);
      if (existing) {
        if (rowStamp(existing) !== rowStamp(row) || rowLabel(existing) !== rowLabel(row)) {
          const selected = existing.classList.contains("is-selected");
          const current = existing.getAttribute("aria-current");
          syncAttrs(existing, row, ["class", "aria-current"]);
          const classes = new Set([...row.classList]);
          if (selected) classes.add("is-selected");
          else classes.delete("is-selected");
          existing.className = [...classes].join(" ");
          if (current !== null) existing.setAttribute("aria-current", current);
          else existing.removeAttribute("aria-current");
          existing.replaceChildren(...[...row.childNodes].map((node) => document.importNode(node, true)));
          left.add(key!);
        }
        return;
      }
      const after = mine.find((other) => other.dataset.settingsSection === theirs[index - 1]?.dataset.settingsSection);
      const node = document.importNode(row, true);
      if (after) after.after(node);
      else mine[0]?.before(node);
    });
  }
  left.forEach((section) => host.leaveSettingsSection?.(section));
}

// A dialog's choices can say what a plugin makes possible (a plugin offers Codex natively only when Coding is here).
function patchDialogChoices(next: Document) {
  const liveDialogs = [...document.querySelectorAll("dialog")],
    nextDialogs = [...next.querySelectorAll("dialog")];
  if (liveDialogs.length !== nextDialogs.length) return;
  liveDialogs.forEach((dialog, index) => {
    const mine = [...dialog.querySelectorAll("option")],
      theirs = [...nextDialogs[index].querySelectorAll("option")];
    if (mine.length === theirs.length)
      mine.forEach((option, at) => {
        if (option.value === theirs[at].value) syncAttrs(option, theirs[at], ["selected"]);
      });
  });
}

function readRetainedPlugins(storageKey: string): Set<string> {
  if (!storageKey) return new Set<string>();
  try {
    const raw = JSON.parse(sessionStorage.getItem(storageKey) || "[]");
    return new Set(stringItems(raw));
  } catch {
    /* best-effort storage */ return new Set<string>();
  }
}

function writeRetainedPlugins(storageKey: string, set: Set<string>) {
  if (!storageKey) return;
  try {
    if (set.size) sessionStorage.setItem(storageKey, JSON.stringify([...set]));
    else sessionStorage.removeItem(storageKey);
  } catch {
    /* best-effort storage */
  }
}

function paintRetainedTiles(storageKey: string, readText: MembershipHost["translate"]) {
  const retained = readRetainedPlugins(storageKey);
  const label = readText("workbench.plugin-membership.data-kept");
  for (const tile of tilesOf()) {
    const keep = tile.classList.contains("is-available") && retained.has(tile.dataset.pluginTile!);
    tile.classList.toggle("is-retained", keep);
    const item = tile.querySelector<HTMLElement>(":scope > .plugin-rail-item");
    let badge = item?.querySelector<HTMLElement>(":scope > .plugin-rail-retained") || null;
    if (!keep) {
      badge?.remove();
      continue;
    }
    if (item && !badge) {
      badge = document.createElement("span");
      badge.className = "mw-badge plugin-rail-retained";
      badge.dataset.pluginRetained = "";
      item.append(badge);
    }
    if (badge && badge.textContent !== label) badge.textContent = label;
  }
}

// Keep the saved selection visible even while the running pages still need a refresh.
function showSavedMembership(snapshot: ProjectPlugins, readText: MembershipHost["translate"]) {
  for (const tile of tilesOf()) {
    const toggle = tile.querySelector<HTMLElement>("[data-plugin-toggle]");
    if (!toggle) continue;
    const id = tile.dataset.pluginTile!;
    const added = snapshot.plugins.includes(id);
    tile.classList.toggle("is-available", !added);
    const state = added ? "added" : "available";
    if (toggle.dataset.state === state) continue;
    toggle.dataset.state = state;
    tile.querySelector<HTMLButtonElement>(".rail-beside")!.disabled = !added;
    toggle.title = readText(
      added
        ? "workbench.immersive-shell.turn-off-project-its-data-stays-comes-back"
        : "workbench.immersive-shell.add-project",
    );
    const label = readText(added ? "workbench.immersive-shell.remove-name" : "workbench.immersive-shell.add-name", {
      name: pluginNameOf(id),
    });
    toggle.setAttribute("aria-label", label);
    const words = toggle.querySelector<HTMLElement>(".mw-sr-only");
    if (words) words.textContent = label;
  }
}

async function saveProjectPlugin(
  target: string,
  pluginId: string,
  adding: boolean,
  expectedRevision: string | undefined,
  readText: MembershipHost["translate"],
) {
  if (!target || !expectedRevision)
    return {
      error: readText("workbench.plugin-membership.refresh-the-project-s-plugins-before-making-another"),
      readbackRequired: true,
    };
  try {
    return {
      result: pluginsOn(
        await molisWorkRequest<ProjectPlugins>("/api/settings/projects/" + encodeURIComponent(target) + "/plugins", {
          method: adding ? "POST" : "DELETE",
          body: { plugin_id: pluginId, expected_revision: expectedRevision },
          fallback: readText(
            adding
              ? "workbench.plugin-membership.could-not-add-plugin"
              : "workbench.plugin-membership.could-not-remove-plugin",
          ),
        }),
      ),
    };
  } catch (error) {
    const details = (error as MembershipFailure).body?.details;
    const committed = details?.membership ?? details?.committed_membership;
    if (details?.committed === true)
      return {
        error,
        result: committed && pluginsOn(committed),
        readbackRequired: !details.membership,
      };
    return { error, readbackRequired: (error as MembershipFailure).code === "actions.conflict" };
  }
}

interface MembershipReceipt {
  id: string | null;
  name: string;
  also: string[];
  kind: string;
}

const pageEventSeq = (page: Document) => {
  const seq = Number(
    page.querySelector<HTMLMetaElement>('meta[name="molis-work-event-cursor"]')?.content.split(":")[1],
  );
  return Number.isSafeInteger(seq) ? seq : -1;
};

function showMembershipReceipt(
  receipt: MembershipReceipt | null,
  readText: MembershipHost["translate"],
  showToast: MembershipHost["showToast"],
  onUndo: (pluginId: string) => void,
) {
  if (!receipt) return;
  const list = receipt.also?.length ? globalThis.listArg(receipt.also) : null;
  if (receipt.kind === "removed") {
    const base = readText("workbench.plugin-membership.removed-data-stays", { name: receipt.name });
    showToast?.(list ? base + " " + readText("workbench.plugin-membership.also-removed-list", { list }) : base, false, {
      label: readText("workbench.plugin-membership.undo"),
      onClick: () => onUndo(receipt.id!),
    });
  } else if (receipt.kind === "readded") {
    const base = readText("workbench.plugin-membership.readded-data-back", { name: receipt.name });
    showToast?.(list ? base + " " + readText("workbench.plugin-membership.also-added-list", { list }) : base, false);
  } else if (list) {
    showToast?.(
      readText(
        receipt.kind === "ar"
          ? "workbench.plugin-membership.also-removed-list"
          : "workbench.plugin-membership.also-added-list",
        { list },
      ),
    );
  }
}

function buildMembershipReceipt(
  pluginId: string | null,
  adding: boolean,
  quiet: boolean | undefined,
  wasRetained: boolean,
  came: string[],
  gone: string[],
): MembershipReceipt | null {
  const also = [...came, ...gone].filter((id) => id !== pluginId).map(pluginNameOf);
  const kind = quiet
    ? also.length
      ? adding
        ? "aa"
        : "ar"
      : ""
    : adding
      ? wasRetained
        ? "readded"
        : also.length
          ? "aa"
          : ""
      : gone.includes(pluginId!)
        ? "removed"
        : also.length
          ? "ar"
          : "";
  return kind ? { kind, id: pluginId, name: pluginNameOf(pluginId!), also } : null;
}

function reconcileMembershipDocument(
  next: Document,
  came: string[],
  gone: string[],
  retainedKey: string,
  host: MembershipHost,
) {
  // What leaves is left first: a pane showing it goes back to where it was.
  gone.forEach((id) => {
    const surface = tileOf(id)?.querySelector<HTMLElement>("[data-work-surface-open]")?.dataset.workSurfaceOpen;
    if (surface) host.leavePlugin?.(surface);
  });
  for (const selector of ["script[data-plugin-directory]", "#workbench-plugin-titles"]) {
    const live = document.querySelector<HTMLElement>(selector),
      updated = next.querySelector<HTMLElement>(selector);
    if (live && updated) live.textContent = updated.textContent;
  }
  patchTiles(next);
  paintRetainedTiles(retainedKey, host.translate);
  patchStages(next, came, gone, host);
  const replaced = patchReplacedStages(next, host);
  patchSections(next);
  patchSettingsRows(next, host);
  patchDialogChoices(next);
  host.directoryChanged?.();
  const detail = { came, gone, replaced, next, failed: false };
  document.dispatchEvent(new CustomEvent("molis-work:plugins-changed", { detail }));
  return detail;
}

/**
 * Adding a plugin to the project, or taking it away, without bringing the page back (specs/archive/plugin-picker-dock).
 * Tiles, stage pages, directory sections, settings rows, non-context side tabs, and dialog choices are all reconciled in place.
 */
export const createMembership = (host: MembershipHost) => {
  const { route, translate: readText, projectId, saveUiState, showToast } = host;
  const RETAINED_KEY = projectId ? "molis-work:plugin-retained:" + projectId : "";
  let rendered = ownedPlugins(),
    revision = document.body.dataset.projectPluginRevision,
    followedSeq = pageEventSeq(document),
    resetGeneration = 0;
  const fetchPage = async () => {
    const html = await molisWorkRequest<string>(route("/"), { as: "text", headers: { accept: "text/html" } });
    return new DOMParser().parseFromString(html, "text/html");
  };
  const follow = async (pluginId: string | null, adding: boolean, quiet?: boolean) => {
    const generation = resetGeneration;
    const next = await fetchPage();
    const after = ownedPlugins(next);
    const came = [...after].filter((id) => !rendered.has(id)),
      gone = [...rendered].filter((id) => !after.has(id));
    const retained = readRetainedPlugins(RETAINED_KEY);
    const wasRetained = retained.has(pluginId!);
    gone.forEach((id) => retained.add(id));
    came.forEach((id) => retained.delete(id));
    writeRetainedPlugins(RETAINED_KEY, retained);
    const receipt = buildMembershipReceipt(pluginId, adding, quiet, wasRetained, came, gone);
    const detail = reconcileMembershipDocument(next, came, gone, RETAINED_KEY, host);
    // A plugin the person added here flies to where plugins are chosen (spatial transfer, T-30); one added elsewhere does not.
    if (!quiet && pluginId && came.length) requestTransfer({ to: { kind: "plugin-launcher" }, count: came.length });
    rendered = ownedPlugins();
    revision = next.body.dataset.projectPluginRevision;
    try {
      saveUiState?.();
    } catch {
      /* Best-effort UI snapshot after membership refresh. */
    }
    if (!detail.failed && generation === resetGeneration) followedSeq = pageEventSeq(next);
    if (detail.failed) {
      if (!quiet)
        showToast?.(readText("workbench.plugin-membership.refresh-the-project-s-plugins-before-making-another"), true);
      return;
    }
    if (pluginId) showMembershipReceipt(receipt, readText, showToast, (id) => void change(id, "add"));
  };
  const save = (target: string, pluginId: string, adding: boolean, expectedRevision?: string) =>
    saveProjectPlugin(target, pluginId, adding, expectedRevision, readText);
  const run = async (pluginId: string, action: string, quiet?: boolean, expectedRevision?: string) => {
    const adding = action === "add";
    const tile = tileOf(pluginId);
    const available = tile?.classList.contains("is-available");
    tile?.classList.add("is-busy");
    // The tile answers at once; the server confirms, or the tile goes back.
    tile?.classList.toggle("is-available", !adding);
    try {
      const outcome = await save(projectId, pluginId, adding, expectedRevision);
      if (outcome.result) {
        revision = outcome.readbackRequired ? undefined : outcome.result.revision;
        if (outcome.error) showSavedMembership(outcome.result, readText);
        else {
          try {
            await follow(pluginId, adding, quiet);
          } catch (error) {
            if (Array.isArray(outcome.result?.plugins)) showSavedMembership(outcome.result, readText);
            if (!quiet) showToast?.(error, true);
          }
        }
      } else {
        tile?.classList.toggle("is-available", available);
        if (outcome.readbackRequired && revision === expectedRevision) revision = undefined;
      }
      if (outcome.error && !quiet) showToast?.(outcome.error, true);
      return outcome;
    } finally {
      tile?.classList.remove("is-busy");
    }
  };
  // A queued click keeps the observation it was drawn from. The market has its own project list observation.
  let chain: Promise<unknown> = Promise.resolve();
  const change = (
    pluginId: string,
    action: string,
    { quiet, expectedRevision = revision }: { quiet?: boolean; expectedRevision?: string } = {},
  ) => {
    const operation = chain.then(() => run(pluginId, action, quiet, expectedRevision));
    chain = operation.catch(() => undefined);
    return operation;
  };
  let scheduled = false,
    wanted = -1;
  const refresh = (seq: number) => {
    wanted = Math.max(wanted, seq);
    if (scheduled) return;
    scheduled = true;
    chain = chain
      .then(async () => {
        scheduled = false;
        const due = wanted > followedSeq;
        wanted = -1;
        if (due) await follow(null, false, true);
      })
      .catch((error) => showToast?.(error, true));
  };
  if (projectId && document.querySelector<HTMLMetaElement>('meta[name="molis-work-event-cursor"]')) {
    subscribeShellEvents(
      {
        frame(event) {
          if (event.kind === "reset") {
            resetGeneration += 1;
            followedSeq = -1;
            refresh(Number.POSITIVE_INFINITY);
          } else if (event.kind === "directory" && (event.partition_id === null || event.partition_id === projectId))
            refresh(event.seq);
        },
      },
      true,
    );
  }
  const restored = async (stage: HTMLElement) => {
    const next = await fetchPage();
    const mate = poolStagesOf(next).find((node) => node.dataset.workSurface === stage.dataset.workSurface);
    if (mate) {
      stage.removeAttribute("data-project-plugin-unavailable");
      for (const attr of [...mate.attributes])
        if (attr.name !== "hidden" && attr.name !== "class" && stage.getAttribute(attr.name) !== attr.value)
          stage.setAttribute(attr.name, attr.value);
      stage.classList.add(...mate.classList);
      stage.replaceChildren(...[...mate.childNodes].map((node) => document.importNode(node, true)));
    }
    patchSections(next);
    patchSettingsRows(next, host);
    host.directoryChanged?.();
  };
  paintRetainedTiles(RETAINED_KEY, readText);
  return { change, save, restored };
};

export function createOpenObject(page: {
  route: Route;
  readText: typeof globalThis.t.text;
  editing: { showToast: ShowToast };
  navigation: { openSurfaceEntry(surface: string): void };
  tabWorkspace: { openItem(plugin: string, id: string, title?: string): void; openBeside(plugin: string, id?: string, title?: string): void } | null;
}) {
  // An object named by reference (an address written by objectLink, a result named on a card): its owner's reader says where it opens (the object-open action).
  const openObject = (subject: { kind: string; id: string }, beside = false) =>
    molisWorkRequest<{ target?: { kind: string; surface: string; id?: string; title: string } }>(
      page.route("/api/mainline/open"),
      { body: { subject } },
    )
      .then((found) => {
        const to = found && found.target;
        if (!to) {
          page.editing.showToast(page.readText("workbench.initialization.object-has-no-page"));
          return false;
        }
        // The 成果库 names a version by its path, and its tabs by that path in this project.
        const id = to.kind === "surface" || !to.id ? undefined : to.surface === "artifacts" ? page.route(to.id) : to.id;
        if (beside) page.tabWorkspace?.openBeside(to.surface, id, to.title);
        else if (id === undefined) page.navigation.openSurfaceEntry(to.surface);
        else page.tabWorkspace?.openItem(to.surface, id, to.title);
        return true;
      })
      .catch((error) => {
        page.editing.showToast(error, true);
        return false;
      });
  const asked = new URL(location.href),
    kind = asked.searchParams.get("openObject"),
    id = asked.searchParams.get("openItem");
  if (kind && id && !asked.searchParams.has("openPlugin")) {
    asked.searchParams.delete("openObject");
    asked.searchParams.delete("openItem");
    history.replaceState(history.state, "", asked);
    void openObject({ kind, id });
  }
  return openObject;
}

export function bindPluginRestart(route: Route, pluginMembership: { restored(stage: HTMLElement): Promise<void> }) {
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
      const answer = reason as {
        status?: number;
        callId?: unknown;
        recovery?: unknown;
        body?: { state?: { message?: unknown } };
      };
      const refused =
        answer.status === 409 && typeof answer.body?.state?.message === "string" && answer.body.state.message
          ? Object.assign(
              new Error(answer.body.state.message),
              typeof answer.callId === "string" ? { callId: answer.callId } : {},
              typeof answer.recovery === "string" ? { recovery: answer.recovery } : {},
            )
          : reason;
      molisWorkRequest.show(note!, refused, globalThis.t.text("workbench.initialization.couldn-t-change-plugin-state"));
      (note as HTMLElement).hidden = false;
      button.disabled = false;
    }
  });
}

/** The installed version does not start, and the one before is kept: asked in the place of the page, which then is the one the person had. */
export function bindPluginGoBack(route: Route, pluginMembership: { restored(stage: HTMLElement): Promise<void> }) {
  document.addEventListener("click", async (event) => {
    const button = (event.target as HTMLElement)?.closest?.<HTMLButtonElement>("[data-go-back] > button"), place = button?.parentElement;
    const stage = button?.closest<HTMLElement>("[data-work-surface]");
    if (!button || button.disabled || !place || !stage?.matches('[data-project-plugin-unavailable="workbench"]')) return;
    const { plugin_id, target } = JSON.parse(place.dataset.goBack!), said = place.innerHTML, note = place.querySelector<HTMLElement>('[role="alert"]')!;
    button.disabled = true;
    try {
      const { askGoBack }: typeof import("../plugin-frame/version-entry.js") = await import(settingsPath("version"));
      place.replaceChildren(await askGoBack({ route, plugin_id, target, done: () => pluginMembership.restored(stage), leave: () => { place.innerHTML = said; place.querySelector("button")?.focus(); } }));
      place.querySelector<HTMLElement>("strong")?.focus();
    } catch (reason) {
      button.disabled = false;
      molisWorkRequest.show(note, reason);
      note.hidden = false;
    }
  });
}

/** What they keep in a plugin that does not open is theirs to take out all the same, in the place of its page. */
export function bindPluginDataOut(route: Route) {
  document.addEventListener("click", async (event) => {
    const button = (event.target as HTMLElement)?.closest?.<HTMLButtonElement>("[data-take-out] > button"), place = button?.parentElement;
    if (!button || button.disabled || !place) return;
    const note = place.querySelector<HTMLElement>('[role="alert"]')!;
    button.disabled = true;
    try {
      const { dataOut }: typeof import("../plugin-frame/version-entry.js") = await import(settingsPath("version"));
      const box = dataOut({ route, plugin_id: place.dataset.takeOut!, first: true });
      place.replaceChildren(box);
      // One that was under way goes on as it was.
      box.querySelector<HTMLButtonElement>("button[data-begin]")?.click();
    } catch (reason) {
      button.disabled = false;
      molisWorkRequest.show(note, reason);
      note.hidden = false;
    }
  });
}

export function syncMarketProjectMenu(
  selector: HTMLSelectElement,
  projectLabel: HTMLElement,
  trigger: HTMLButtonElement,
  popover: HTMLElement,
  projectOptions: HTMLElement,
  projectCheck: HTMLTemplateElement,
) {
  const current = selector.value;
  projectLabel.textContent = selector.selectedOptions[0] ? selector.selectedOptions[0].text : "";
  trigger.disabled = selector.disabled;
  if (selector.disabled && popover.matches(":popover-open")) popover.hidePopover();
  const options = [...selector.options];
  const buttons = [...projectOptions.querySelectorAll<HTMLElement>("[data-market-project-option]")];
  const same =
    buttons.length === options.length &&
    buttons.every(
      (button, index) =>
        button.dataset.marketProjectOption === options[index].value &&
        button.querySelector("strong")!.textContent === options[index].text,
    );
  if (!same) {
    projectOptions.replaceChildren(
      ...options.map((option) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "plugin-market-project-option" + (option.value === current ? " is-current" : "");
        button.dataset.marketProjectOption = option.value;
        button.setAttribute("role", "option");
        button.setAttribute("aria-selected", String(option.value === current));
        const name = document.createElement("strong");
        name.textContent = option.text;
        button.append(name);
        if (option.value === current) button.append(projectCheck.content.cloneNode(true));
        return button;
      }),
    );
    return;
  }
  buttons.forEach((button) => {
    const selected = button.dataset.marketProjectOption === current;
    button.classList.toggle("is-current", selected);
    button.setAttribute("aria-selected", String(selected));
    const mark = button.querySelector("svg");
    if (selected && !mark) button.append(projectCheck.content.cloneNode(true));
    if (!selected && mark) mark.remove();
  });
}

export function paintMarketUpdateCount(
  marketLink: HTMLElement | null,
  updateCount: HTMLElement | null,
  updates: { plugin_id: string }[] | null | undefined,
) {
  const count = updates?.length ?? 0;
  if (updateCount) {
    updateCount.hidden = count === 0;
    updateCount.textContent = count ? String(count) : "";
  }
  if (marketLink)
    marketLink.setAttribute(
      "aria-label",
      count
        ? globalThis.t.text("workbench.plugin-workbench.plugin-market-updates", { n: count })
        : globalThis.t.text("workbench.plugin-workbench.plugin-market"),
    );
}
