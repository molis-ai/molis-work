import type { MarketHost } from "./ports.js";
import { readRefusedResponse } from "@molis-ai/molis-work-ui-host";
import { toastFailure } from "../failure-toast.js";
import { downloadPageBlob, responseFileName } from "../plugin-frame/links.js";
import { createEventRecovery } from "./plugin-event-recovery.js";
import { bindAttachTarget } from "./attach-target-client.js";
import { createWorks } from "./works-client.js";
import { createHandoff } from "./handoff-client.js";
import { bindPortInput } from "./port-input-ui.js";

interface MarketProject {
  project_id: string;
  display_name: string;
  revision?: string;
  plugins: string[];
  canManagePlugins?: boolean;
}
interface MarketUpdate {
  plugin_id: string;
}

/** Workbench composes bundled project entries and exact Artifact contributions. */
export const createPluginWorkbench = (host: MarketHost) => {
  const { route, translate: readText, projectId, setSurface, setMobileView, openTabItem, openPlugin } = host;
  const market = document.querySelector<HTMLElement>('[data-work-surface="market"]')!;
  const selector = market.querySelector<HTMLSelectElement>("[data-market-project]")!;
  const eventRecovery = createEventRecovery(host, market);
  const trigger = market.querySelector<HTMLButtonElement>("[data-market-project-trigger]")!;
  const popover = market.querySelector<HTMLElement>("[data-market-project-popover]")!;
  const projectLabel = market.querySelector<HTMLElement>("[data-market-project-label]")!;
  const projectOptions = market.querySelector<HTMLElement>("[data-market-project-options]")!;
  const projectCheck = market.querySelector<HTMLTemplateElement>("[data-market-project-check]")!;
  const status = market.querySelector<HTMLElement>("[data-market-status]")!;
  const retry = market.querySelector<HTMLButtonElement>("[data-market-retry]")!;
  // The market's way in stands in the plugins' panel and carries the count.
  const marketLink = document.querySelector<HTMLElement>('[data-global-menu] [data-plugin-id="market"]');
  const updateCount = marketLink?.querySelector<HTMLElement>("[data-market-update-count]");
  let projects: MarketProject[] | null = null,
    updates: MarketUpdate[] | null | undefined = null,
    marketRequest: Promise<void> | null = null,
    updatesRequest: Promise<void> | null = null,
    pending = false,
    marketDirty = true,
    marketRevision = 0,
    sayingReading = false;
  let conflictIntent = "";
  // What a market card brings or takes, from the Host's own marks on the cards (W5-02 B1): the same data the Projects service applies.
  const listOf = (value: string) => (value || "").split(" ").filter(Boolean);
  const marketName = (id: string) => {
    const card = market.querySelector<HTMLElement>('[data-market-plugin="' + id + '"]');
    const heading = card && card.querySelector("h3");
    return heading ? heading.textContent : id;
  };
  // One sentence with the names filled in; no sentence when the list is empty (so a button has no empty title).
  const relation = (ids: string[], template: string) =>
    ids.length ? globalThis.t.text(template, { list: globalThis.listArg(ids.map(marketName)) }) : "";
  const paintUpdateCount = () => {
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
  };
  const refreshUpdates = () => {
    if (updatesRequest) return updatesRequest;
    updatesRequest = (async () => {
      try {
        if (!projectId) {
          updates = [];
          return;
        }
        const response = await molisWorkRequest<{ updates: MarketUpdate[] }>(route("/api/plugins/runtime/updates"), {
          fallback: globalThis.t.text("workbench.plugin-workbench.could-not-check-plugin-updates"),
        });
        if (!Array.isArray(response.updates))
          throw new Error(globalThis.t.text("workbench.plugin-workbench.could-not-check-plugin-updates"));
        updates = response.updates;
      } catch (error) {
        updates = null;
        throw error;
      } finally {
        paintUpdateCount();
      }
    })().finally(() => {
      updatesRequest = null;
    });
    return updatesRequest;
  };
  const syncProjectMenu = () => {
    const current = selector.value;
    const currentText = selector.selectedOptions[0] ? selector.selectedOptions[0].text : "";
    projectLabel.textContent = currentText;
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
  };
  const placeProjectMenu = () => {
    const box = trigger.getBoundingClientRect();
    const width = Math.max(box.width, 220);
    popover.style.top = box.bottom + 6 + "px";
    popover.style.left = Math.max(12, Math.min(box.right - width, innerWidth - width - 12)) + "px";
    popover.style.right = "auto";
    popover.style.bottom = "auto";
    popover.style.width = width + "px";
  };
  const filter = () => {
    eventRecovery.scope(Boolean(projectId) && selector.value === projectId);
    const current = projects?.find((project) => project.project_id === selector.value);
    const query = market.querySelector<HTMLInputElement>("[data-market-search]")!.value.trim().toLocaleLowerCase();
    const onlyAdded = market.querySelector<HTMLElement>('[data-market-scope][aria-pressed="true"]')?.dataset.marketScope === "added";
    const addedIds = current?.plugins ?? [];
    paintUpdateCount();
    const installed = market.querySelector<HTMLElement>("[data-market-installed-row]")!;
    installed.replaceChildren(
      ...addedIds.flatMap((id) => {
        const card = market.querySelector<HTMLElement>('[data-market-plugin="' + id + '"]');
        if (!card) return [];
        const item = document.createElement("button");
        const name = card.querySelector("h3")!.textContent;
        item.type = "button";
        item.className = "plugin-market-installed-item";
        item.dataset.marketFocus = id;
        item.title = name;
        item.setAttribute("aria-label", name);
        item.append(card.querySelector<HTMLElement>(".plugin-market-icon")!.cloneNode(true));
        return [item];
      }),
    );
    market.querySelector<HTMLElement>("[data-market-installed]")!.hidden = installed.childElementCount === 0 || Boolean(query);
    let count = 0;
    market.querySelectorAll<HTMLElement>("[data-market-plugin]").forEach((card) => {
      const added = addedIds.includes(card.dataset.marketPlugin!);
      card.hidden =
        (onlyAdded && !added) ||
        !(card.querySelector("h3")!.textContent + " " + card.querySelector("p")!.textContent).toLocaleLowerCase().includes(query);
      if (!card.hidden) count++;
      const button = card.querySelector<HTMLButtonElement>("[data-market-add]")!;
      button.disabled = !current?.revision || current.canManagePlugins !== true || pending || marketDirty;
      button.dataset.marketMembership = added ? "added" : "available";
      const action = added ? globalThis.t.text("workbench.plugin-workbench.remove") : globalThis.t.text("workbench.plugin-workbench.add");
      button.textContent = action;
      const currentProject = selector.value === projectId;
      const openButton = card.querySelector<HTMLButtonElement>("[data-market-open]")!;
      openButton.hidden = !added || !currentProject;
      openButton.disabled = pending;
      button.classList.toggle("mw-btn--ghost", added);
      button.classList.toggle("mw-btn--secondary", !added);
      button.setAttribute(
        "aria-label",
        globalThis.t.text(added ? "workbench.plugin-workbench.remove-named" : "workbench.plugin-workbench.add-named", {
          name: card.querySelector("h3")!.textContent || "",
        }),
      );
      // What the operation brings or takes: said on the button before it is pressed, and only when there is something to say.
      const needs = listOf(card.dataset.marketNeeds!),
        neededBy = listOf(card.dataset.marketNeededBy!);
      const title = added
        ? relation(
            neededBy.filter((id) => addedIds.includes(id)),
            "workbench.plugin-workbench.removing-also-removes-list",
          )
        : [
            relation(
              needs.filter((id) => !addedIds.includes(id)),
              "workbench.plugin-workbench.also-adds-list",
            ),
            relation(
              neededBy.filter((id) => !addedIds.includes(id)),
              "workbench.plugin-workbench.plugins-that-depend-not-added-list",
            ),
          ]
            .filter(Boolean)
            .join(" · ");
      if (current?.canManagePlugins === false) button.title = readText("common.error.team-policy-denied");
      else if (title) button.title = title;
      else button.removeAttribute("title");
      const update = added && currentProject ? updates?.find((item) => item.plugin_id === card.dataset.marketPlugin) : null;
      const upgradeButton = card.querySelector<HTMLButtonElement>("[data-market-upgrade]")!;
      upgradeButton.dataset.marketUpgrade = update?.plugin_id || "";
      upgradeButton.hidden = !update;
      upgradeButton.disabled = !current || pending || marketDirty || !update;
      const version = card.querySelector<HTMLElement>("[data-market-version]")!;
      if (update) {
        version.hidden = false;
        version.textContent = globalThis.t.text("workbench.plugin-workbench.upgrade-available");
        upgradeButton.textContent = globalThis.t.text("workbench.plugin-workbench.upgrade");
        upgradeButton.title = globalThis.t.text("workbench.plugin-workbench.existing-data-granted-permissions-will-be-preserved");
      } else {
        version.hidden = true;
        version.textContent = "";
      }
    });
    market.querySelector<HTMLElement>("[data-market-empty]")!.hidden = count > 0;
    market.querySelector<HTMLElement>("[data-market-catalog]")!.hidden = count === 0;
    syncProjectMenu();
  };
  const loadMarket = async () => {
    if (marketRequest || pending) return marketRequest;
    const revision = marketRevision,
      selectedProject = selector.value;
    // The first read and a retry say they are reading. Following a change in the background leaves the line alone: it may be
    // the receipt of what the person just did, and clearing it moves every card under the pointer.
    sayingReading ||= !projects || !retry.hidden;
    marketDirty = true;
    selector.disabled = true;
    retry.hidden = true;
    if (sayingReading) status.textContent = globalThis.t.text("workbench.plugin-workbench.loading-projects");
    marketRequest = (async () => {
      try {
        const latest = (
          await molisWorkRequest<{ projects: MarketProject[] }>("/api/settings/project-plugins", {
            fallback: globalThis.t.text("workbench.plugin-workbench.could-not-load-project-plugins"),
          })
        ).projects;
        let updateError;
        try {
          await refreshUpdates();
        } catch (error) {
          updateError = error;
        }
        if (revision !== marketRevision) return;
        projects = latest;
        marketDirty = false;
        selector.replaceChildren(...projects.map((project) => new Option(project.display_name, project.project_id)));
        if (projects.some((project) => project.project_id === selectedProject)) selector.value = selectedProject;
        else if (projects.some((project) => project.project_id === projectId)) selector.value = projectId;
        selector.disabled = !projects.length;
        if (conflictIntent)
          status.textContent = readText("workbench.plugin-workbench.review-the-current-plugins-before-trying-again-intent", {
            intent: conflictIntent,
          });
        else if (!projects.length) status.textContent = readText("workbench.plugin-workbench.create-project-before-adding-plugins");
        else if (sayingReading) status.textContent = "";
        sayingReading = false;
        if (updateError) {
          molisWorkRequest.show(status, updateError);
          retry.hidden = false;
        }
        filter();
      } catch (error) {
        if (revision === marketRevision) {
          molisWorkRequest.show(status, error);
          retry.hidden = false;
        }
      }
    })().finally(() => {
      marketRequest = null;
      selector.disabled = pending || !projects?.length;
      filter();
      if (revision !== marketRevision && !pending) void loadMarket();
    });
    filter();
    return marketRequest;
  };
  document.addEventListener("molis-work:plugins-changed", () => {
    marketRevision++;
    marketDirty = true;
    filter();
    if (!pending) void loadMarket();
  });
  market.addEventListener("input", filter);
  market.addEventListener("change", filter);
  // The dock bell opens this project's notifications, and the list only shows them for the current project.
  document.addEventListener("molis-work:plugin-events-reveal", () => {
    if (pending || !projectId || selector.value === projectId || !projects?.some((project) => project.project_id === projectId)) return;
    selector.value = projectId;
    filter();
  });
  popover.addEventListener("toggle", () => {
    requestAnimationFrame(() => {
      const open = popover.matches(":popover-open");
      trigger.setAttribute("aria-expanded", String(open));
      if (open) placeProjectMenu();
    });
  });
  popover.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = [...projectOptions.querySelectorAll("button")];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? index + 1 : index - 1;
    const target = buttons[Math.max(0, Math.min(buttons.length - 1, next < 0 ? 0 : next))];
    if (target) {
      event.preventDefault();
      target.focus();
    }
  });
  market.querySelector<HTMLElement>(".plugin-market-body")!.addEventListener("scroll", placeProjectMenu, { passive: true });
  addEventListener("resize", placeProjectMenu);
  market.addEventListener("click", async (event) => {
    const open = (event.target as HTMLElement).closest<HTMLElement>("[data-market-open]");
    if (open) {
      openPlugin?.(open.dataset.marketOpen!);
      if (matchMedia("(max-width: 600px)").matches) setMobileView("document");
      return;
    }
    const chosen = (event.target as HTMLElement).closest<HTMLElement>("[data-market-project-option]");
    if (chosen) {
      selector.value = chosen.dataset.marketProjectOption!;
      selector.dispatchEvent(new Event("change", { bubbles: true }));
      popover.hidePopover();
      return;
    }
    if ((event.target as HTMLElement).closest<HTMLButtonElement>("[data-market-retry]")) {
      void loadMarket();
      return;
    }
    const scope = (event.target as HTMLElement).closest<HTMLElement>("[data-market-scope]");
    if (scope) {
      market.querySelectorAll<HTMLElement>("[data-market-scope]").forEach((button) => {
        button.setAttribute("aria-pressed", String(button === scope));
        button.classList.toggle("is-current", button === scope);
      });
      filter();
      return;
    }
    const installedItem = (event.target as HTMLElement).closest<HTMLElement>("[data-market-focus]");
    if (installedItem) {
      const row = market.querySelector<HTMLElement>('[data-market-plugin="' + installedItem.dataset.marketFocus + '"]');
      row?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      return;
    }
    const upgrade = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-market-upgrade]");
    if (upgrade?.dataset.marketUpgrade && !upgrade.disabled && !pending) {
      const pluginId = upgrade.dataset.marketUpgrade;
      pending = true;
      selector.disabled = true;
      filter();
      status.textContent = globalThis.t.text("workbench.plugin-workbench.upgrading-plugin");
      try {
        await molisWorkRequest(route("/api/plugins/" + encodeURIComponent(pluginId) + "/upgrade"), {
          body: {},
          fallback: globalThis.t.text("workbench.plugin-workbench.plugin-upgrade-failed"),
        });
        updates = updates?.filter((item) => item.plugin_id !== pluginId);
        status.textContent = globalThis.t.text("workbench.plugin-workbench.upgraded");
        filter();
      } catch (error) {
        molisWorkRequest.show(status, error);
      } finally {
        pending = false;
        selector.disabled = !projects?.length;
        filter();
        if (marketDirty) void loadMarket();
      }
      return;
    }
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-market-add]");
    if (!button || button.disabled || pending) return;
    const project = projects!.find((row) => row.project_id === selector.value)!;
    const targetProject = project.project_id,
      expectedRevision = project.revision,
      pluginId = button.dataset.marketAdd;
    const removing = button.dataset.marketMembership === "added";
    const beforeIds = project.plugins;
    const clickedCard = button.closest<HTMLElement>("[data-market-plugin]");
    const clickedNeededBy = clickedCard ? listOf(clickedCard.dataset.marketNeededBy!) : [];
    conflictIntent = "";
    retry.hidden = true;
    pending = true;
    selector.disabled = true;
    filter();
    status.textContent = removing
      ? globalThis.t.text("workbench.plugin-workbench.removing")
      : globalThis.t.text("workbench.plugin-workbench.adding");
    try {
      const { result, error, readbackRequired } =
        targetProject === projectId
          ? await host.membership.change(pluginId!, removing ? "remove" : "add", { quiet: true, expectedRevision })
          : await host.membership.save(targetProject, pluginId!, !removing, expectedRevision);
      if (result) Object.assign(project, { plugins: result.plugins, revision: result.revision });
      if (error) {
        if ((error as { code?: string }).code === "TEAM_POLICY_DENIED") project.canManagePlugins = false;
        if (readbackRequired) {
          project.revision = undefined;
          marketDirty = true;
          retry.hidden = false;
        }
        if ((error as { code?: string }).code === "actions.conflict")
          conflictIntent = readText(
            removing ? "workbench.plugin-workbench.conflict-remove-intent" : "workbench.plugin-workbench.conflict-add-intent",
            { name: marketName(pluginId!), project: project.display_name },
          );
        molisWorkRequest.show(status, error);
        if (conflictIntent) status.prepend(conflictIntent + " · ");
        if (readbackRequired || result) status.parentElement!.scrollIntoView({ block: "nearest" });
        return;
      }
      // What went or came with it, from the plugin list before and after (not from the directory: the service decides); a plugin
      // that depends on it is not added with it, and the line says so when it happened.
      const also = (
        removing ? beforeIds.filter((id) => !result!.plugins.includes(id)) : result!.plugins.filter((id) => !beforeIds.includes(id))
      ).filter((id) => id !== pluginId);
      const came =
        targetProject === projectId
          ? ""
          : relation(also, removing ? "workbench.plugin-workbench.also-removed-list" : "workbench.plugin-workbench.also-added-list");
      const missing = removing
        ? ""
        : relation(
            clickedNeededBy.filter((id) => !result!.plugins.includes(id)),
            "workbench.plugin-workbench.plugins-that-depend-not-added-list",
          );
      const note = [came, missing]
        .filter(Boolean)
        .map((part) => readText("workbench.plugin-workbench.relation-note", { note: part }))
        .join("");
      status.textContent =
        globalThis.t.text(
          removing ? "workbench.plugin-workbench.removed-from-project" : "workbench.plugin-workbench.added-to-project",
          { project: project.display_name },
        ) + note;
      if (!removing) window.molisCraft?.land(clickedCard);
    } catch (error) {
      molisWorkRequest.show(status, error);
    } finally {
      pending = false;
      selector.disabled = !projects?.length;
      filter();
      if (marketDirty && retry.hidden) void loadMarket();
    }
  });
  const shell = document.querySelector<HTMLElement>("[data-artifact-stage-shell]");
  const directory = shell?.querySelector<HTMLElement>("[data-artifact-directory]")!;
  const detail = shell?.querySelector<HTMLElement>("[data-artifact-detail]")!;
  const workspace = detail?.parentElement,
    selection = detail?.dataset;
  const artifactBase = route("/artifacts"),
    artifactKey = "molis-work-artifact-selection:" + route("/");
  const inArtifactStage = (path: string) => path === artifactBase || path?.startsWith(artifactBase + "/");
  let artifactPath: string | null = null,
    artifactRequest: AbortController | null = null;
  // A write belongs to the fragment that submitted it, including in a cloned workspace pane.
  const refreshArtifactAfterWrite = (source: HTMLElement) => {
    const holder = source.closest<HTMLElement>("[data-artifact-detail]");
    const path = holder?.dataset.artifactFragmentPath,
      reference = source.dataset.artifactReference;
    return () => {
      if (
        !path ||
        !inArtifactStage(path) ||
        !source.isConnected ||
        source.closest<HTMLElement>("[data-artifact-detail]") !== holder ||
        holder.dataset.artifactFragmentPath !== path ||
        source.dataset.artifactReference !== reference
      )
        return;
      if (holder === detail) void loadArtifacts(path, true);
      else holder.dispatchEvent(new CustomEvent("molis-work:refresh-artifact-pane", { bubbles: true }));
    };
  };
  try {
    const storedPath = sessionStorage.getItem(artifactKey);
    if (inArtifactStage(storedPath!)) artifactPath = storedPath;
  } catch {
    /* Ignore unavailable sessionStorage for last artifact path. */
  }
  const artifactFileTargetOf = (node: HTMLElement) => {
    if (!node) return null;
    const name = (node.dataset.artifactFileName || "").trim();
    const path = (node.dataset.artifactFileUrl || "").trim();
    const mime = (node.dataset.artifactFileMime || "").trim();
    if (!name && !path && !mime) return null;
    return { ...(name ? { name } : {}), ...(path ? { path } : {}), ...(mime ? { mime_type: mime } : {}) };
  };
  const showArtifactFileHandlers = () => {
    const hostNode = detail?.querySelector<HTMLElement>("[data-artifact-file-name]");
    const slot = hostNode?.querySelector<HTMLElement>("[data-artifact-file-handlers]");
    if (!hostNode || !slot) return;
    const target: (ReturnType<typeof artifactFileTargetOf> & { content_base64?: string; size_bytes?: number }) | null =
      artifactFileTargetOf(hostNode);
    const matches = target ? globalThis.molisFileHandlers?.match?.(target, "any") || [] : [];
    const seen = new Set<string>();
    const nodes = [];
    for (const entry of matches) {
      const plugin = entry.plugin_name || entry.surface_id;
      const modes = [
        ...(entry.handler.preview_view ? ["preview"] : []),
        ...(entry.handler.import_action ? ["import"] : []),
        ...(entry.handler.export_action ? ["export"] : []),
      ];
      for (const mode of modes) {
        const key = entry.surface_id + "\x00" + mode;
        if (seen.has(key)) continue;
        seen.add(key);
        const button = document.createElement("button");
        button.type = "button";
        button.className = "mw-btn mw-btn--secondary";
        button.dataset.artifactFileOpen = "";
        button.dataset.handlerSurface = entry.surface_id;
        button.dataset.handlerMode = mode;
        button.textContent = globalThis.t.text(
          mode === "import"
            ? "workbench.file-handlers.import-with-plugin"
            : mode === "export"
              ? "workbench.file-handlers.export-with-plugin"
              : "workbench.file-handlers.open-in-plugin",
          { plugin },
        );
        nodes.push(button);
      }
    }
    slot.replaceChildren(...nodes);
    slot.hidden = !nodes.length;
  };
  const showArtifacts = () => {
    const selected = Boolean(detail.querySelector<HTMLElement>("[data-artifact-id]"));
    shell?.setAttribute("data-expanded", String(selected));
    if (workspace) workspace.hidden = !selected;
    void loadArtifactWorks();
    showHandoff();
    showArtifactFileHandlers();
  };
  const loadArtifacts = async (path = artifactPath || artifactBase, refresh = false) => {
    if (!refresh && !artifactRequest && selection.artifactFragmentPath === path) {
      showArtifacts();
      return;
    }
    artifactRequest?.abort();
    const controller = (artifactRequest = new AbortController());
    delete selection.artifactFragmentPath;
    const message = document.createElement("p");
    message.textContent = readText("workbench.plugin-workbench.loading-artifacts");
    message.role = "status";
    if (workspace?.hidden && directory && directory.querySelector<HTMLButtonElement>("[data-artifact-retry]")) {
      directory.replaceChildren(message);
    } else {
      detail.replaceChildren(message);
    }
    try {
      const options = {
        as: "text" as const,
        accept: [404],
        headers: { "x-molis-work-fragment": "artifact-workbench" },
        signal: controller.signal,
      };
      const template = document.createElement("template");
      const fallback = readText("workbench.plugin-workbench.could-not-load-artifacts");
      template.innerHTML = await molisWorkRequest<string>(path, { ...options, fallback });
      if (controller !== artifactRequest) return;
      const nextDirectory = template.content.querySelector<HTMLElement>("[data-artifact-directory]");
      const nextDetail = template.content.querySelector<HTMLElement>("[data-artifact-detail]");
      const language = nextDetail?.dataset.artifactFragmentLanguage;
      if (!nextDirectory || !language) throw new Error(fallback);
      // The page keeps its language for its whole life; a fragment in another one means another window switched, and this page reloads.
      const current = document.documentElement.dataset.uiLanguageTag;
      if (current && language !== current) throw new Error(readText("workbench.language.window-failed"));
      directory.replaceChildren(...nextDirectory.childNodes);
      detail.replaceChildren(...nextDetail.childNodes);
      selection.artifactFragmentPath = path;
      artifactPath = path;
      try {
        sessionStorage.setItem(artifactKey, path);
      } catch {
        /* Ignore sessionStorage write failure for last artifact path. */
      }
      showArtifacts();
    } catch (error) {
      if (controller.signal.aborted) return;
      delete selection.artifactFragmentPath;
      const box = document.createElement("div");
      box.className = "mw-empty mw-empty--error";
      box.setAttribute("role", "alert");
      molisWorkRequest.show(message, error);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mw-btn mw-btn--secondary mw-btn--sm";
      button.dataset.artifactRetry = path;
      button.textContent = readText("common.control.retry");
      box.append(message, button);
      if (workspace?.hidden && directory) directory.replaceChildren(box);
      else detail.replaceChildren(box);
    } finally {
      if (controller === artifactRequest) artifactRequest = null;
    }
  };
  bindAttachTarget(route, refreshArtifactAfterWrite);
  const loadArtifactWorks = createWorks(detail, route);
  const showHandoff = createHandoff(detail, host);
  bindPortInput(route, refreshArtifactAfterWrite);
  // 「从这一版继续」 (A4b): the chosen plugin starts a new object from this version and it opens here.
  const continueFrom = async (button: HTMLButtonElement) => {
    if (button.disabled) return;
    button.disabled = true;
    let status = button.parentElement!.querySelector<HTMLElement>("[data-artifact-continue-status]");
    if (!status) {
      status = document.createElement("span");
      status.dataset.artifactContinueStatus = "";
      status.role = "status";
      button.parentElement!.append(status);
    }
    status.textContent = "";
    try {
      const payload = await molisWorkRequest<{ open?: { surface: string; id: string; title: string } }>(route("/api/artifacts/continue"), {
        body: { reference: JSON.parse(button.dataset.artifactReference!), plugin_id: button.dataset.artifactContinue },
        fallback: globalThis.t.text("workbench.plugin-workbench.could-not-continue-version"),
      });
      if (!payload?.open?.id) throw new Error(globalThis.t.text("workbench.plugin-workbench.could-not-continue-version"));
      openTabItem?.(payload.open.surface, payload.open.id, payload.open.title);
    } catch (error) {
      molisWorkRequest.show(status, error);
    } finally {
      button.disabled = false;
    }
  };
  const openArtifactFileWithHandler = async (button: HTMLElement) => {
    const hostNode = button.closest<HTMLElement>("[data-artifact-file-name]")!;
    const target: (ReturnType<typeof artifactFileTargetOf> & { content_base64?: string; size_bytes?: number }) | null =
      artifactFileTargetOf(hostNode);
    if (!target) return;
    const mode = button.dataset.handlerMode || "any";
    const surfaceId = button.dataset.handlerSurface || undefined;
    const fileUrl = hostNode?.dataset.artifactFileUrl;
    if ((mode === "import" || mode === "export") && fileUrl) {
      try {
        const response = await molisWorkRequest<Response>(fileUrl, { as: "response" });
        if (!response.ok) throw await readRefusedResponse(response, molisWorkRequest.text(null));
        const bytes = new Uint8Array(await response.arrayBuffer());
        let binary = "";
        for (let index = 0; index < bytes.length; index += 0x8000)
          binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
        target.content_base64 = btoa(binary);
        target.size_bytes = bytes.length;
      } catch (error) {
        if ((error as { name?: string } | null)?.name !== "AbortError") {
          toastFailure(error, undefined, { retry: () => void openArtifactFileWithHandler(button) });
        }
        return;
      }
    }
    document.dispatchEvent(new CustomEvent("molis-work:open-file", { detail: { file: target, mode, surfaceId } }));
  };
  // A version's file is fetched here, so its button shows the wait, the save is confirmed, and a failure offers the same save again.
  const pageOwner = { own: (release: () => void) => (addEventListener("pagehide", release, { once: true }), () => removeEventListener("pagehide", release)) };
  const saveArtifactFile = (link: HTMLAnchorElement): Promise<void> =>
    globalThis.molisBusy(link, async () => {
      try {
        const response = await molisWorkRequest<Response>(link.href, { as: "response" });
        if (!response.ok) throw await readRefusedResponse(response, molisWorkRequest.text(null));
        downloadPageBlob(await response.blob(), responseFileName(response), pageOwner);
        window.molisToast?.(readText("workbench.browser-ui.download-started"), { duration: "short" });
      } catch (error) {
        toastFailure(error, undefined, { retry: () => void saveArtifactFile(link) });
      }
    });
  document.addEventListener("molis-work:plugins-changed", () => {
    showArtifactFileHandlers();
  });
  document.addEventListener("click", (event) => {
    const fileHandlerButton = (event.target as HTMLElement).closest<HTMLElement>("[data-artifact-file-open]");
    if (fileHandlerButton) {
      void openArtifactFileWithHandler(fileHandlerButton);
      return;
    }
    const continueButton = (event.target as HTMLElement).closest<HTMLElement>("[data-artifact-continue]");
    if (continueButton) {
      void continueFrom(continueButton as HTMLButtonElement);
      return;
    }
    const retryButton = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-artifact-retry]");
    if (retryButton) {
      void loadArtifacts(retryButton.dataset.artifactRetry);
      return;
    }
    const download = (event.target as HTMLElement).closest<HTMLAnchorElement>("a[data-artifact-download]");
    if (download && event.button === 0 && !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) {
      event.preventDefault();
      if (download.getAttribute("aria-busy") !== "true") void saveArtifactFile(download);
      return;
    }
    const collapse = (event.target as HTMLElement).closest<HTMLElement>("[data-artifact-collapse]");
    if (collapse) {
      event.preventDefault();
      openPlugin?.("artifacts");
      void loadArtifacts(artifactBase);
      return;
    }
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>("a[href]");
    if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.download || link.target)
      return;
    const url = new URL(link.href);
    if (url.origin !== location.origin || !inArtifactStage(url.pathname)) return;
    event.preventDefault();
    if (link.closest<HTMLElement>("[data-frame-block]")) return;
    if (event.detail > 1) return;
    setSurface("artifacts");
    openTabItem?.("artifacts", url.pathname, link.dataset.tabTitle || link.textContent?.trim());
    void loadArtifacts(url.pathname);
    if (matchMedia("(max-width: 600px)").matches) setMobileView(url.pathname === artifactBase ? "tree" : "document");
  });
  shell?.addEventListener("molis-work:select-item", (event) => {
    // A version's own path (/artifacts/versions/UUID, as search, the side panel and toasts give it) opens in this project.
    const raw = (event as CustomEvent).detail.itemId || artifactBase,
      path = !inArtifactStage(raw) && raw.startsWith("/artifacts") ? route(raw) : raw;
    if (!inArtifactStage(path)) return;
    void loadArtifacts(path);
  });
  void refreshUpdates().catch((error) => {
    molisWorkRequest.show(status, error);
    retry.hidden = false;
  });
  // Opening the library reads its last place only after the opening that showed it: a restore names its version in the same turn, and that read wins.
  return {
    open: (surface: string) => {
      if (surface === "market") void loadMarket();
      if (surface === "artifacts" && !artifactRequest)
        setTimeout(() => {
          if (!artifactRequest) void loadArtifacts();
        }, 0);
    },
    syncExecutors: (partitionId: string, offers: ReturnType<typeof host.executors>) => {
      if (partitionId === projectId) showHandoff(offers);
    },
  };
};
