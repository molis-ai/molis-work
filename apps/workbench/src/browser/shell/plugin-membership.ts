import type { MembershipHost } from "./ports.js";
import { subscribeShellEvents } from "../shell-event-stream.js";

interface ProjectPlugins {
  revision: string;
  plugins: string[];
}
interface MembershipFailure {
  code: string;
  body?: { details?: { committed?: boolean; membership?: ProjectPlugins; committed_membership?: ProjectPlugins } };
}

/**
 * Adding a plugin to the project, or taking it away, without bringing the page back (specs/archive/plugin-picker-dock).
 *
 * The request is the one the market makes. Then the page that follows the project's plugins is brought in line with what the
 * server renders now: each tile of the switcher in place (so its colour, glyphs and buttons change where they stand), the
 * stage pages a plugin brings or takes along, the sections it has in the directory (Feed's sources), the rows it has in the
 * settings lists (Coding's), the Dock. The page is fetched once and only read; nothing is swapped wholesale, so nothing a client
 * holds (open panes, focus, scroll) is lost. A plugin whose pages fill when the project has it (Feed's) is told what the server
 * renders (molis-work:plugins-changed carries the page) and fills them itself.
 *
 * A page that cannot be read (the Host did not answer) leaves the switcher showing what was saved and says why; nothing is reloaded.
 * Tiles, stage pages, directory sections, settings rows, non-context side tabs, and dialog choices are all reconciled in place, so
 * plugin membership changes never reload the shell.
 *
 * `restored(stage)`: a project plugin that did not run was started again (restart, release from quarantine) from its stage. The stage
 * becomes the one the server draws now, in place (the same element, so the pane holding it keeps it), with the directory sections and
 * settings rows it brings; its view loads as every deferred page does.
 */
export const createMembership = (host: MembershipHost) => {
  const { route, translate: readText, projectId, saveUiState, showToast } = host;
  const rail = (root = document) => root.querySelector<HTMLElement>(".plugin-rail-items");
  const tiles = (root = document) => [...(rail(root)?.querySelectorAll<HTMLElement>(".plugin-rail-tile") || [])];
  const tileOf = (id: string, root = document) => tiles(root).find((tile) => tile.dataset.pluginTile === id) || null;
  const owned = (root = document) =>
    new Set(
      tiles(root)
        .filter((tile) => !tile.classList.contains("is-available"))
        .map((tile) => tile.dataset.pluginTile!),
    );
  let rendered = owned(),
    revision = document.body.dataset.projectPluginRevision;
  const nameOf = (id: string) => tileOf(id)?.querySelector<HTMLElement>(".plugin-rail-item > span")?.textContent || id;
  const RETAINED_KEY = projectId ? "molis-work:plugin-retained:" + projectId : "";
  const readRetained = (): Set<string> => {
    if (!RETAINED_KEY) return new Set<string>();
    try {
      const raw = JSON.parse(sessionStorage.getItem(RETAINED_KEY) || "[]");
      return new Set(Array.isArray(raw) ? raw.filter((id) => typeof id === "string") : []);
    } catch {
      /* best-effort storage */ return new Set<string>();
    }
  };
  const writeRetained = (set: Set<string>) => {
    if (!RETAINED_KEY) return;
    try {
      if (set.size) sessionStorage.setItem(RETAINED_KEY, JSON.stringify([...set]));
      else sessionStorage.removeItem(RETAINED_KEY);
    } catch {
      /* best-effort storage */
    }
  };
  const paintRetained = () => {
    const retained = readRetained();
    const label = readText("workbench.plugin-membership.data-kept");
    for (const tile of tiles()) {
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
  };
  const showReceipt = (r: { id: string | null; name: string; also: string[]; kind: string } | null) => {
    if (!r) return;
    const list = r.also?.length ? globalThis.listArg(r.also) : null,
      k = r.kind;
    if (k === "removed") {
      const base = readText("workbench.plugin-membership.removed-data-stays", { name: r.name });
      showToast?.(list ? base + " " + readText("workbench.plugin-membership.also-removed-list", { list }) : base, false, {
        label: readText("workbench.plugin-membership.undo"),
        onClick: () => void change(r.id!, "add"),
      });
    } else if (k === "readded") {
      const base = readText("workbench.plugin-membership.readded-data-back", { name: r.name });
      showToast?.(list ? base + " " + readText("workbench.plugin-membership.also-added-list", { list }) : base, false);
    } else if (list) {
      showToast?.(
        readText(k === "ar" ? "workbench.plugin-membership.also-removed-list" : "workbench.plugin-membership.also-added-list", { list }),
      );
    }
  };
  // The settings lists (global, and the project's) and their rows: what is loaded into the pages beside them is not theirs.
  const LISTS = ["settings", "project-settings"];
  const rowsOf = (root: ParentNode, list: string) => [
    ...root.querySelectorAll<HTMLElement>('[data-directory-panel="' + list + '"] [data-settings-section]'),
  ];
  // A plugin's stage page. The workbench moves the pages it shows out of the pool, so "there" means anywhere on the page.
  // A stage is a surface not inside another one, on both sides: one a plugin's stage hosts sits in that stage, not directly in the pool.
  const topLevel = (node: HTMLElement) => !node.parentElement?.closest<HTMLElement>("[data-work-surface]");
  const poolOf = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>("[data-surface-pool] [data-work-surface]")].filter(topLevel);

  const attrs = (live: Element, next: Element, keep: string[] = []) => {
    for (const attr of [...live.attributes])
      if (!keep.includes(attr.name) && !next.hasAttribute(attr.name)) live.removeAttribute(attr.name);
    for (const attr of [...next.attributes])
      if (!keep.includes(attr.name) && live.getAttribute(attr.name) !== attr.value) live.setAttribute(attr.name, attr.value);
  };
  // What the client owns on a tile (being asked, busy, retained-data badge) is left alone; everything else follows the server.
  const OWN = ["is-confirming", "is-busy", "is-retained"];
  const patchTile = (live: HTMLElement, next: HTMLElement) => {
    const classes = new Set([...live.classList].filter((name) => OWN.includes(name)));
    next.classList.forEach((name) => {
      if (!OWN.includes(name)) classes.add(name);
    });
    live.className = [...classes].join(" ");
    attrs(live, next, ["class"]);
    const entry = live.querySelector<HTMLElement>(":scope > .plugin-rail-item"),
      entryNext = next.querySelector<HTMLElement>(":scope > .plugin-rail-item");
    if (entry && entryNext) attrs(entry, entryNext, ["class", "tabindex"]);
    const buttons = [...live.querySelectorAll<HTMLElement>(":scope > .plugin-rail-ops > button")],
      buttonsNext = [...next.querySelectorAll<HTMLElement>(":scope > .plugin-rail-ops > button")];
    buttons.forEach((button, index) => {
      const mate = buttonsNext[index];
      if (!mate) return;
      attrs(button, mate, ["class"]);
      button.className = mate.className;
      const words = button.querySelector<HTMLElement>(".mw-sr-only"),
        wordsNext = mate.querySelector<HTMLElement>(".mw-sr-only");
      if (words && wordsNext) words.textContent = wordsNext.textContent;
    });
  };
  const patchTiles = (next: Document) => {
    const container = rail(),
      incoming = rail(next);
    if (!container || !incoming) return;
    const isRailItem = (node: Element): node is HTMLElement =>
      Boolean(node?.classList?.contains("plugin-rail-tile") || node?.classList?.contains("plugin-rail-subgroup"));
    const liveTiles = new Map(tiles().map((tile) => [tile.dataset.pluginTile, tile]));
    const liveSubgroups = [...container.querySelectorAll<HTMLElement>(":scope > .plugin-rail-subgroup")];
    const desired = [...incoming.children].filter(isRailItem).map((mate) => {
      if (mate.classList.contains("plugin-rail-tile")) {
        const id = mate.dataset.pluginTile;
        const live = liveTiles.get(id);
        if (live) {
          liveTiles.delete(id);
          patchTile(live, mate);
          return live;
        }
        return document.importNode(mate, true);
      }
      const matchIndex = liveSubgroups.findIndex((node) => node.textContent === mate.textContent);
      if (matchIndex >= 0) {
        const [live] = liveSubgroups.splice(matchIndex, 1);
        attrs(live, mate);
        return live;
      }
      return document.importNode(mate, true);
    });
    for (const stale of liveTiles.values()) stale.remove();
    for (const stale of liveSubgroups) stale.remove();
    const anchor = container.querySelector<HTMLElement>(":scope > [data-rail-tools-toggle]") || null;
    let cursor = container.querySelector<HTMLElement>(":scope > .plugin-rail-group")?.nextElementSibling || container.firstElementChild;
    for (const node of desired) {
      while (cursor && cursor !== anchor && !isRailItem(cursor as HTMLElement)) cursor = cursor.nextElementSibling;
      if (cursor === node) {
        cursor = cursor.nextElementSibling;
        continue;
      }
      container.insertBefore(node, cursor && cursor !== anchor ? cursor : anchor);
    }
  };
  // Plugin-contributed side tabs (non-context-owner; context-owner tabs are reconciled by side-panel-context.ts).
  const patchSideTabs = (next: Document) => {
    const strip = document.querySelector<HTMLElement>("[data-side-tabs]"),
      panel = document.querySelector<HTMLElement>("[data-side-panel]");
    if (!strip || !panel) return;
    const allNext = [...next.querySelectorAll<HTMLElement>("[data-side-tabs] [data-side-tab]")];
    const nextPluginTabs = allNext.filter((tab) => tab.hasAttribute("data-side-plugin") && !tab.hasAttribute("data-side-context-owner"));
    const nextIds = new Set(nextPluginTabs.map((tab) => tab.dataset.sideTab));
    const itemOf = (tab: HTMLElement) => tab.closest<HTMLElement>(".tab-item") || tab;
    const bodyOf = (root: ParentNode, id: string) =>
      [...root.querySelectorAll<HTMLElement>("[data-side-body]")].find(
        (node) => node.dataset.sideBody === id && !node.hasAttribute("data-side-removed-body"),
      );
    for (const live of [
      ...strip.querySelectorAll<HTMLElement>(
        "[data-side-tab][data-side-plugin]:not([data-side-context-owner]):not([data-side-removed]):not([data-side-pane])",
      ),
    ]) {
      const id = live.dataset.sideTab;
      if (nextIds.has(id)) continue;
      bodyOf(panel, id!)?.remove();
      itemOf(live).remove();
    }
    const liveTabs = () => [...strip.querySelectorAll<HTMLElement>("[data-side-tab]:not([data-side-removed])")];
    for (const tab of nextPluginTabs) {
      const id = tab.dataset.sideTab;
      if (liveTabs().some((live) => live.dataset.sideTab === id)) continue;
      const following = allNext
        .slice(allNext.indexOf(tab) + 1)
        .map((node) => liveTabs().find((live) => live.dataset.sideTab === node.dataset.sideTab))
        .find(Boolean);
      strip.insertBefore(document.importNode(itemOf(tab), true), following ? itemOf(following) : null);
      const view = bodyOf(next, id!);
      if (view && !bodyOf(panel, id!)) panel.append(document.importNode(view, true));
    }
  };
  // The stage pages that came with a plugin are put in the pool (they load their client when first shown, as every deferred
  // page does); the ones that went with a plugin are taken out. Pages the page already has are never replaced.
  const stageKey = (node: HTMLElement) =>
    node.dataset.pluginOwner && node.dataset.pluginContribution && node.dataset.pluginSurface
      ? [node.dataset.pluginOwner, node.dataset.pluginContribution, node.dataset.pluginSurface].join(":")
      : node.dataset.workSurface;
  const ownerStages = (root: ParentNode, id: string) =>
    [...root.querySelectorAll<HTMLElement>("[data-work-surface]")].filter((node) =>
      node.dataset.pluginSlot === "workbench.main"
        ? node.dataset.pluginOwner === id
        : topLevel(node) && (node.dataset.pluginOwner === id || node.dataset.installedPlugin === id),
    );
  const patchStages = (next: Document, came: string[], gone: string[]) => {
    const livePool = document.querySelector<HTMLElement>("[data-surface-pool]");
    if (!livePool) return;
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
  };
  // The sections a plugin has in the directory (Feed's, with its source directory), keyed by plugin; each goes where the server puts it.
  const sectionsOf = (root: ParentNode) =>
    [...(root.querySelector<HTMLElement>(".directory-content-scroll")?.children || [])].filter(
      (node): node is HTMLElement => !!(node as HTMLElement).dataset?.pluginSection,
    );
  const patchSections = (next: Document) => {
    const scroll = document.querySelector<HTMLElement>(".directory-content-scroll");
    if (!scroll) return;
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
  };
  // The rows of the settings lists a plugin brings (Coding's), per list and keyed by section; each goes where the server puts it,
  // an in-place upgrade or title change updates the row and invalidates its cached panel, and a row that went falls back to its first.
  const rowStamp = (row: HTMLElement) =>
    [
      row.dataset.settingsGeneration || "",
      row.dataset.settingsDigest || "",
      row.dataset.settingsAddressQuery || "",
      row.dataset.settingsAddressHash || "",
    ].join("\0");
  const rowLabel = (row: HTMLElement) =>
    (row.querySelector<HTMLElement>(".mw-dir-row__headline strong")?.textContent ?? row.textContent ?? "").trim();
  const patchRows = (next: Document) => {
    const left = new Set<string>();
    for (const list of LISTS) {
      const theirs = rowsOf(next, list);
      const has = (rows: HTMLElement[], key: string) => rows.some((row) => row.dataset.settingsSection === key);
      rowsOf(document, list).forEach((row) => {
        if (!has(theirs, row.dataset.settingsSection!)) {
          left.add(row.dataset.settingsSection!);
          row.remove();
        }
      });
      theirs.forEach((row, index) => {
        const mine = rowsOf(document, list);
        const key = row.dataset.settingsSection;
        const existing = mine.find((other) => other.dataset.settingsSection === key);
        if (existing) {
          if (rowStamp(existing) !== rowStamp(row) || rowLabel(existing) !== rowLabel(row)) {
            const selected = existing.classList.contains("is-selected");
            const current = existing.getAttribute("aria-current");
            attrs(existing, row, ["class", "aria-current"]);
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
  };
  // A dialog's choices can say what a plugin makes possible (a plugin offers Codex natively only when Coding is here).
  const patchChoices = (next: Document) => {
    const liveDialogs = [...document.querySelectorAll("dialog")],
      nextDialogs = [...next.querySelectorAll("dialog")];
    if (liveDialogs.length !== nextDialogs.length) return;
    liveDialogs.forEach((dialog, index) => {
      const mine = [...dialog.querySelectorAll("option")],
        theirs = [...nextDialogs[index].querySelectorAll("option")];
      if (mine.length === theirs.length)
        mine.forEach((option, at) => {
          if (option.value === theirs[at].value) attrs(option, theirs[at], ["selected"]);
        });
    });
  };
  const fetchPage = async () => {
    const html = await molisWorkRequest<string>(route("/"), { as: "text", headers: { accept: "text/html" } });
    return new DOMParser().parseFromString(html, "text/html");
  };

  const follow = async (pluginId: string | null, adding: boolean, quiet?: boolean) => {
    const next = await fetchPage();
    const after = owned(next);
    const came = [...after].filter((id) => !rendered.has(id)),
      gone = [...rendered].filter((id) => !after.has(id));
    const name = nameOf(pluginId!);
    const retained = readRetained();
    const wasRetained = retained.has(pluginId!);
    gone.forEach((id) => retained.add(id));
    came.forEach((id) => retained.delete(id));
    writeRetained(retained);
    const also = [...came, ...gone].filter((id) => id !== pluginId).map(nameOf);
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
    const receipt = kind ? { kind, id: pluginId, name, also } : null;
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
    paintRetained();
    patchStages(next, came, gone);
    patchSections(next);
    patchRows(next);
    patchSideTabs(next);
    patchChoices(next);
    host.directoryChanged?.();
    // The plugins whose pages fill when the project has them fill them now (they are given the page the server renders).
    const detail = { came, gone, next, failed: false };
    document.dispatchEvent(new CustomEvent("molis-work:plugins-changed", { detail }));
    rendered = owned();
    revision = next.body.dataset.projectPluginRevision;
    try {
      saveUiState?.();
    } catch {
      /* Best-effort UI snapshot after membership refresh. */
    }
    if (detail.failed) {
      if (!quiet) showToast?.(readText("workbench.plugin-membership.refresh-the-project-s-plugins-before-making-another"), true);
      return;
    }
    if (pluginId) showReceipt(receipt);
  };

  const save = async (target: string, pluginId: string, adding: boolean, expectedRevision?: string) => {
    if (!target || !expectedRevision)
      return { error: readText("workbench.plugin-membership.refresh-the-project-s-plugins-before-making-another"), readbackRequired: true };
    try {
      return {
        result: await molisWorkRequest<ProjectPlugins>("/api/settings/projects/" + encodeURIComponent(target) + "/plugins", {
          method: adding ? "POST" : "DELETE",
          body: { plugin_id: pluginId, expected_revision: expectedRevision },
          fallback: readText(
            adding ? "workbench.plugin-membership.could-not-add-plugin" : "workbench.plugin-membership.could-not-remove-plugin",
          ),
        }),
      };
    } catch (error) {
      const details = (error as MembershipFailure).body?.details;
      if (details?.committed === true)
        return { error, result: details.membership ?? details.committed_membership, readbackRequired: !details.membership };
      return { error, readbackRequired: (error as MembershipFailure).code === "actions.conflict" };
    }
  };
  // Keep the saved selection visible even while the running pages still need a refresh.
  const showSaved = (snapshot: ProjectPlugins) => {
    for (const tile of tiles()) {
      const toggle = tile.querySelector<HTMLElement>("[data-plugin-toggle]");
      if (!toggle) continue;
      const id = tile.dataset.pluginTile;
      const added = snapshot.plugins.includes(id!);
      tile.classList.toggle("is-available", !added);
      const state = added ? "added" : "available";
      if (toggle.dataset.state === state) continue;
      toggle.dataset.state = state;
      tile.querySelector<HTMLButtonElement>(".rail-beside")!.disabled = !added;
      toggle.title = readText(
        added ? "workbench.immersive-shell.turn-off-project-its-data-stays-comes-back" : "workbench.immersive-shell.add-project",
      );
      const label = readText(added ? "workbench.immersive-shell.remove-name" : "workbench.immersive-shell.add-name", { name: nameOf(id!) });
      toggle.setAttribute("aria-label", label);
      const words = toggle.querySelector<HTMLElement>(".mw-sr-only");
      if (words) words.textContent = label;
    }
  };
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
        if (outcome.error) showSaved(outcome.result);
        else {
          try {
            await follow(pluginId, adding, quiet);
          } catch (error) {
            if (Array.isArray(outcome.result?.plugins)) showSaved(outcome.result);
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
  // The same queue handles an installation in another window and a membership edit made here.
  let scheduled = false;
  const refresh = () => {
    if (scheduled) return;
    scheduled = true;
    chain = chain
      .then(async () => {
        scheduled = false;
        await follow(null, false, true);
      })
      .catch((error) => showToast?.(error, true));
  };
  if (projectId && document.querySelector<HTMLMetaElement>('meta[name="molis-work-event-cursor"]')) {
    subscribeShellEvents(
      {
        frame(event) {
          if (event.kind === "reset" || (event.kind === "directory" && (event.partition_id === null || event.partition_id === projectId)))
            refresh();
        },
      },
      true,
    );
  }
  const restored = async (stage: HTMLElement) => {
    const next = await fetchPage();
    const mate = poolOf(next).find((node) => node.dataset.workSurface === stage.dataset.workSurface);
    if (mate) {
      // What the workspace set on the stage where it shows it stays; what the server draws now is added, the placeholder's mark goes.
      stage.removeAttribute("data-project-plugin-unavailable");
      for (const attr of [...mate.attributes])
        if (attr.name !== "hidden" && attr.name !== "class" && stage.getAttribute(attr.name) !== attr.value)
          stage.setAttribute(attr.name, attr.value);
      stage.classList.add(...mate.classList);
      stage.replaceChildren(...[...mate.childNodes].map((node) => document.importNode(node, true)));
    }
    patchSections(next);
    patchRows(next);
    host.directoryChanged?.();
  };
  paintRetained();
  return { change, save, restored };
};
